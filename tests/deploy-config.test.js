/**
 * deploy-config.test.js — consistência da publicação: nome do Worker, conta, segredos, scripts e arquivos fora do Apps Script.
 * Nada aqui fala com a Cloudflare nem lê segredos reais.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'deploy-checks.mjs')).href);
const URL_OK = 'https://script.google.com/macros/s/AKfycbx0123456789abcdefghijklmnopqrstuvwxyz/exec';

test('D01 wrangler.jsonc: nome definitivo, produção, sem rotas/cron e sem segredos; a única pendência é o account_id da conta do responsável', async () => {
  const { readWranglerConfig, checkWranglerConfig, WORKER_NAME } = await load();
  const config = readWranglerConfig(path.join(ROOT, 'wrangler.jsonc'));
  assert.equal(WORKER_NAME, 'agenda-de-cortes');
  const problems = checkWranglerConfig(config).filter(p => !/account_id/.test(p));
  assert.deepEqual(problems, []);
  assert.equal(config.name, 'agenda-de-cortes');
  assert.equal(config.vars.APP_ENVIRONMENT, 'producao');
});

test('D02 account_id: ausente ou malformado é recusado; válido libera; a confirmação digitada amarra Worker + conta', async () => {
  const { checkWranglerConfig, expectedConfirmation } = await load();
  const base = { name: 'agenda-de-cortes', secrets: { required: ['GAS_API_URL', 'GAS_API_KEY_ID', 'GAS_API_SIGNING_SECRET'] }, workers_dev: true, preview_urls: false, vars: { APP_ENVIRONMENT: 'producao' }, assets: { binding: 'ASSETS', run_worker_first: ['/api', '/api/*'] } };
  assert.ok(checkWranglerConfig(base).some(p => /account_id/.test(p)));
  assert.ok(checkWranglerConfig(Object.assign({ account_id: 'zzz' }, base)).some(p => /account_id/.test(p)));
  const good = Object.assign({ account_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' }, base);
  assert.deepEqual(checkWranglerConfig(good), []);
  assert.equal(expectedConfirmation(good), 'agenda-de-cortes@a1b2c3d4');
  assert.ok(checkWranglerConfig(Object.assign({}, good, { name: 'agenda-de-cortes-homologacao' })).some(p => /name/.test(p)));
  assert.ok(checkWranglerConfig(Object.assign({}, good, { routes: ['x.com/*'] })).some(p => /routes/.test(p)));
  assert.ok(checkWranglerConfig(Object.assign({}, good, { vars: { APP_ENVIRONMENT: 'producao', GAS_API_SIGNING_SECRET: 'x' } })).some(p => /segredo/.test(p)));
  assert.ok(checkWranglerConfig(Object.assign({}, good, { vars: { APP_ENVIRONMENT: 'homologacao' } })).some(p => /producao/.test(p)));
  assert.ok(checkWranglerConfig(Object.assign({}, good, { secrets: { required: ['GAS_API_URL'] } })).some(p => /secrets\.required/.test(p)), 'segredos obrigatórios incompletos');
  assert.ok(checkWranglerConfig(Object.assign({}, good, { secrets: undefined })).some(p => /secrets\.required/.test(p)), 'sem segredos obrigatórios');
});

test('D03 arquivo de segredos: fora do projeto, JSON com exatamente 3 chaves, URL do Apps Script, segredo ≥ 32, id válido; nunca ecoa valores', async () => {
  const { checkSecretsFile } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-seg-'));
  const write = (name, obj) => { const f = path.join(dir, name); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); return f; };
  try {
    const SECRET = 'segredo-de-teste-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789';
    const good = { GAS_API_URL: URL_OK, GAS_API_SIGNING_SECRET: SECRET, GAS_API_KEY_ID: 'k1' };
    assert.deepEqual(checkSecretsFile(write('ok.json', good), ROOT), []);
    assert.ok(checkSecretsFile('', ROOT).length);
    assert.ok(checkSecretsFile(path.join(dir, 'nao-existe.json'), ROOT).some(p => /não encontrado/.test(p)));
    assert.ok(checkSecretsFile(write('x.json', '{oops'), ROOT).some(p => /JSON/.test(p)));
    assert.ok(checkSecretsFile(write('curto.json', Object.assign({}, good, { GAS_API_SIGNING_SECRET: 'curto' })), ROOT).some(p => /32/.test(p)));
    assert.ok(checkSecretsFile(write('url.json', Object.assign({}, good, { GAS_API_URL: 'http://script.google.com/macros/s/abc/exec' })), ROOT).some(p => /GAS_API_URL/.test(p)));
    assert.ok(checkSecretsFile(write('url2.json', Object.assign({}, good, { GAS_API_URL: 'https://evil.example/macros/s/' + 'a'.repeat(30) + '/exec' })), ROOT).some(p => /GAS_API_URL/.test(p)));
    assert.ok(checkSecretsFile(write('kid.json', Object.assign({}, good, { GAS_API_KEY_ID: 'k 1!' })), ROOT).some(p => /KEY_ID/.test(p)));
    assert.ok(checkSecretsFile(write('extra.json', Object.assign({}, good, { OUTRO: '1' })), ROOT).some(p => /exatamente/.test(p)));
    // dentro da pasta do projeto: recusado (iria para o clasp/Git)
    const inside = path.join(ROOT, 'tests', 'fixtures', '__segredos_teste__.json'); fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, JSON.stringify(good));
    try { assert.ok(checkSecretsFile(inside, ROOT).some(p => /FORA da pasta/.test(p))); } finally { fs.rmSync(inside, { force: true }); }
    // nenhuma mensagem contém valores
    const all = [].concat(checkSecretsFile(write('curto2.json', Object.assign({}, good, { GAS_API_SIGNING_SECRET: 'curto' })), ROOT), checkSecretsFile(write('url3.json', Object.assign({}, good, { GAS_API_URL: 'x' })), ROOT)).join('\n');
    assert.equal(all.includes('curto\n') || all.includes(SECRET) || all.includes('AKfycb'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D04 scripts: o deploy usa --secrets-file numa única versão (nunca "secret put"), exige confirmação, e não existe script de homologação', () => {
  const pkg = JSON.parse(read('package.json')), deploy = read('scripts/deploy.mjs');
  assert.equal(Object.keys(pkg.scripts).some(k => /homolog/i.test(k)), false);
  for (const script of Object.values(pkg.scripts)) assert.equal(/secret put|wrangler deploy(?! --dry-run)|wrangler secret/.test(script), false, 'script npm não pode publicar nem gravar segredos direto: ' + script);
  assert.match(deploy, /'--secrets-file'/);
  assert.match(deploy, /CONFIRMO_DEPLOY/);
  assert.equal(/'secret',\s*'put'|secret put"/.test(deploy.replace(/\/\/.*$/gm, '')), false);
  assert.equal(pkg.scripts['deploy:producao'], 'node scripts/deploy.mjs');
  assert.equal(pkg.scripts['deploy:verificar'], 'node scripts/deploy.mjs --check');
});

test('D05 sem o nome antigo nem URLs fixas: nada fora de docs/ cita o Worker de homologação; o build não embute endereço do Worker', () => {
  const skip = new Set(['node_modules', 'dist', 'dist-meta', '.wrangler', '.wrangler-dry-run', 'backups', 'pacotes', 'docs', 'prompts', 'backup_pre_reformulacao_mobile', 'entrega_modo_tv', 'evidence']);
  const hits = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|gs|html|json|jsonc|md|css|webmanifest|example)$/.test(entry.name) && entry.name !== 'deploy-config.test.js' && fs.readFileSync(full, 'utf8').includes('agenda-de-cortes-homologacao')) hits.push(path.relative(ROOT, full));
    }
  })(ROOT);
  assert.deepEqual(hits, []);
  const manifest = JSON.parse(read('frontend/manifest.webmanifest'));
  assert.equal(JSON.stringify(manifest).includes('http'), false, 'manifest só com caminhos relativos');
  for (const f of ['frontend/pwa.js', 'frontend/loader.js', 'frontend/sw.js', 'Transport.html']) assert.equal(/workers\.dev/.test(read(f)), false, f + ' não pode ter endereço fixo do Worker');
});

test('D06 links de e-mail/TV/perfil vêm de APP_PUBLIC_BASE_URL (uma só fonte) e o arquivo de segredos nunca entra no Apps Script nem no Git', () => {
  assert.match(read('Notifications.gs'), /Utils\.publicBaseUrl\(\)/);
  assert.match(read('Utils.gs'), /function publicBaseUrl\(/);
  const clasp = read('.claspignore'), git = read('.gitignore');
  for (const pattern of ['scripts/**', 'worker/**', 'frontend/**', 'wrangler.jsonc', '.dev.vars', 'backups/**']) assert.ok(clasp.includes(pattern), '.claspignore sem ' + pattern);
  for (const pattern of ['.dev.vars', 'backups/', 'dist/']) assert.ok(git.includes(pattern), '.gitignore sem ' + pattern);
  assert.ok(clasp.includes('*.mjs'));
});

test('D07 documentação: nenhuma instrução manda usar "wrangler secret put"; o guia único cobre as 15 etapas e o modo kill switch existe', () => {
  const docs = fs.readdirSync(path.join(ROOT, 'docs')).filter(f => f.endsWith('.md'));
  for (const file of docs) {
    read('docs/' + file).split('\n').forEach((line, i) => {
      if (/wrangler (versions )?secret put/.test(line)) assert.match(line, /não|NÃO|Não|nunca|cria e|publica uma versão|deploy imediato|implanta/i, file + ':' + (i + 1) + ' manda usar secret put');
    });
  }
  const guide = read('docs/GUIA_PUBLICACAO_PRODUCAO.md');
  for (const heading of ['Parte 1 —', 'Parte 2 —', 'Parte 3 —', 'Parte 4 —', 'Parte 5 —', 'Parte 6 —', 'Parte 7 —', 'Parte 8 —', 'Parte 9 —', 'Parte 10 —', 'Parte 11 —', 'Parte 12 —']) assert.ok(guide.includes('## ' + heading), heading);
  for (const needle of ['npm run segredos', 'npm run deploy:producao', 'npm run deploy:dry-run', 'node scripts/smoke.mjs', 'clasp redeploy', 'wrangler rollback', 'Android', 'iPhone', 'LEGACY_WEB_ACCESS', 'APP_PUBLIC_BASE_URL', 'Set-Location']) assert.ok(guide.includes(needle), 'guia sem: ' + needle);
  assert.match(read('scripts/deploy.mjs'), /--kill-sw/);
});
