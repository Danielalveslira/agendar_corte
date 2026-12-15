'use strict';
// Automação do GitHub: CI só verifica (nunca publica); publicação do Apps Script é separada, manual e por pacote; a Cloudflare publica o Worker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const exists = f => fs.existsSync(path.join(root, f));

test('CI: verifica tudo (dependências, manifesto, backend, navegador, build, dry-run, pacote) e jamais publica', () => {
  const ci = read('.github/workflows/ci.yml');
  for (const step of ['npm ci', 'npm audit --omit=dev', 'node scripts/api-manifest.mjs --check', 'npm test', 'npm run test:browser', 'npm run build', 'npm run deploy:dry-run', 'npm run pacote:apps-script'])
    assert.ok(ci.includes(step), 'CI sem: ' + step);
  assert.equal(/wrangler deploy(?! --dry-run)|clasp (push|deploy|update-deployment)|secret put|CLASP/.test(ci.replace(/^\s*#.*$/gm, '')), false, 'o CI não pode publicar');
  assert.match(ci, /node-version-file: \.node-version/);
  assert.match(ci, /EXIGIR_NAVEGADOR: '1'/, 'sem Chrome os testes de navegador devem falhar, não ser pulados');
  assert.equal(/continue-on-error/.test(ci), false, 'nenhuma etapa pode falhar em silêncio');
});

test('só existe UM mecanismo de publicação do Worker: a Cloudflare (Workers Builds); o GitHub Actions nunca roda wrangler deploy', () => {
  const dir = path.join(root, '.github', 'workflows');
  for (const file of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\s*#.*$/gm, '');
    assert.equal(/wrangler deploy(?! --dry-run)|wrangler publish|CLOUDFLARE_API_TOKEN/.test(text), false, file + ' publicaria o Worker');
  }
  assert.equal(exists('.github/workflows/deploy.yml'), false, 'o antigo deploy.yml (clasp push --force) foi removido');
});

test('o navegador exigido: o harness falha quando EXIGIR_NAVEGADOR=1 e não há Chrome', () => {
  const harness = read('tests/browser/harness.js');
  assert.match(harness, /EXIGIR_NAVEGADOR === '1'/);
  assert.match(harness, /throw new Error\('EXIGIR_NAVEGADOR=1/);
});

test('publicação do Apps Script: manual, com confirmação digitada, ambiente protegido, por PACOTE e sem --force', () => {
  const yml = read('.github/workflows/apps-script-publicar.yml');
  const code = yml.replace(/^\s*#.*$/gm, '');
  assert.match(yml, /on:\s+workflow_dispatch:/);
  assert.equal(/pull_request|push:/.test(code), false, 'nunca automática');
  assert.match(yml, /github\.event\.inputs\.publicar == 'PUBLICAR'/);
  assert.match(yml, /environment: production/);
  assert.match(yml, /needs: verificar/);
  assert.match(yml, /npm run pacote:apps-script/, 'publica o pacote gerado (inclui Diagnostico.gs), não os arquivos brutos');
  assert.match(yml, /rootDir='pacotes\/apps-script'/);
  assert.equal(/clasp push (-f|--force)|clasp (create|deploy)\b/.test(code), false);
  assert.match(yml, /update-deployment "\$DEPLOYMENT_ID"/, 'a implantação existente (URL) é atualizada, nunca recriada');
  assert.match(yml, /test -f appsscript\.json \|\|/, 'bloqueado sem o manifesto oficial (nunca inventado)');
  assert.equal(/echo[^\n]*(\$\{?(CLASPRC_JSON|CLASP_JSON)|secrets\.)/.test(code), false, 'credenciais nunca são impressas');
  assert.match(yml, /rm -f ~\/\.clasprc\.json \.clasp\.json/);
});

test('credenciais nunca são versionadas e o manifesto oficial do Apps Script não é ignorado pelo clasp', () => {
  const git = read('.gitignore'), ignore = read('.claspignore');
  for (const entry of ['.clasprc.json', '.clasp.json', '.dev.vars', 'node_modules/', 'dist/', 'dist-meta/', 'dist-test/', '.wrangler/', 'pacotes/', 'backups/']) assert.ok(git.includes(entry), '.gitignore sem ' + entry);
  assert.equal(exists('.clasprc.json'), false);
  for (const entry of ['tests/**', 'node_modules/**', '.github/**', 'package.json']) assert.ok(ignore.includes(entry), entry);
  assert.equal(ignore.includes('appsscript.json'), false, 'o manifesto oficial deve ser enviado');
});

test('Cloudflare Workers Builds: Node fixado, lockfile presente e build/segredos coerentes com o guia', () => {
  assert.match(read('.node-version'), /^\d+/);
  assert.ok(exists('package-lock.json'));
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.build, /api-manifest\.mjs --check/, 'o build confere o manifesto da API');
  const wrangler = read('wrangler.jsonc');
  assert.match(wrangler, /"secrets":\s*\{\s*"required":/);
  assert.match(wrangler, /"directory": "\.\/dist"/);
  assert.match(wrangler, /"main": "worker\/index\.mjs"/);
});
