// Publicação DEFINITIVA do Worker `agenda-de-cortes` (plano gratuito, workers.dev). Nada é publicado sem confirmação explícita.
//   npm run deploy:verificar      só confere configuração e arquivo de segredos (não chama a Cloudflare, não publica)
//   npm run deploy:producao       roda os testes, gera o build e publica UMA versão completa (código + arquivos + segredos juntos)
//
// Por que `wrangler deploy --secrets-file` e NÃO `wrangler secret put`: `secret put` cria e implanta IMEDIATAMENTE uma versão nova a cada
// segredo (três versões intermediárias no ar). Com --secrets-file o código, os arquivos estáticos e os três segredos entram na MESMA versão.
//
// Travas: (1) wrangler.jsonc com name correto e account_id da sua conta; (2) CONFIRMO_DEPLOY=agenda-de-cortes@<8 primeiros do account_id>;
// (3) arquivo de segredos fora do projeto, com os 3 valores no formato esperado; (4) testes e build sem falhas.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKER_NAME, checkSecretsFile, checkWranglerConfig, expectedConfirmation, readWranglerConfig } from './deploy-checks.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const checkOnly = process.argv.includes('--check');
// Emergência: publica o site com o Service Worker "kill switch" (apaga caches e se remove nos navegadores). Sem testes longos e sem arquivo de
// segredos: os segredos já gravados no Worker são preservados ("secrets are never deleted by deployments"). Mesmas travas de conta/confirmação.
const kill = process.argv.includes('--kill-sw');
const stop = (lines, code) => { lines.forEach(l => console.error(l)); process.exit(code); };

const config = readWranglerConfig(path.join(root, 'wrangler.jsonc'));
const secretsFile = process.env.AGENDA_SEGREDOS || path.join(os.homedir(), 'agenda-de-cortes-segredos', 'segredos.json');   // o mesmo local criado por: npm run segredos
const problems = checkWranglerConfig(config).concat(kill ? [] : checkSecretsFile(secretsFile, root));
if (problems.length) stop(['Publicação NÃO executada. Corrija:'].concat(problems.map(p => ' - ' + p)), 2);
console.log(kill ? '✔ Configuração confere (modo kill switch: sem arquivo de segredos).' : '✔ Configuração e arquivo de segredos conferem (valores não são exibidos).');
if (checkOnly) { console.log('Nada foi enviado à Cloudflare. Para publicar: defina CONFIRMO_DEPLOY=' + expectedConfirmation(config) + ' e rode npm run deploy:producao'); process.exit(0); }

if (process.env.CONFIRMO_DEPLOY !== expectedConfirmation(config)) {
  stop(['Publicação NÃO executada: falta a confirmação explícita.',
    'Defina CONFIRMO_DEPLOY=' + expectedConfirmation(config) + ' (veja docs/GUIA_PUBLICACAO_PRODUCAO.md). Para só validar: npm run deploy:dry-run'], 2);
}

const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
function run(label, args) {
  console.log('\n▶ ' + label);
  const r = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  if (r.status !== 0) stop(['\n✖ Falhou: ' + label + '. Nada foi publicado' + (label.startsWith('Publicação') ? ' (confira o painel antes de repetir)' : '') + '.'], r.status || 1);
}
const wrangler = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
if (kill) {
  run('Build com kill switch do Service Worker', ['scripts/build.mjs', '--kill-sw']);
  run('Publicação do kill switch (Worker ' + WORKER_NAME + ')', [wrangler, 'deploy', '--name', WORKER_NAME, '--message', 'KILL SW ' + new Date().toISOString().slice(0, 10)]);
  console.log('\n✔ Kill switch publicado. Quando o problema for corrigido, publique a versão normal (npm run deploy:producao).');
  process.exit(0);
}
run('Testes automatizados', ['--test', 'tests/*.test.js']);
run('Build', ['scripts/build.mjs']);
run('Publicação no Cloudflare (Worker ' + WORKER_NAME + ', uma versão completa)', [wrangler, 'deploy', '--name', WORKER_NAME, '--secrets-file', path.resolve(secretsFile), '--message', 'PWA ' + new Date().toISOString().slice(0, 10)]);
try { fs.rmSync(path.resolve(secretsFile), { force: true }); console.log('\n✔ Arquivo de segredos apagado deste computador (os valores ficam guardados no Cloudflare e no seu gerenciador de senhas).'); } catch (_) { console.warn('Apague manualmente o arquivo de segredos.'); }
run('Conferência: nomes dos segredos no Worker (valores nunca são exibidos)', [wrangler, 'secret', 'list', '--name', WORKER_NAME]);
console.log('\n✔ Publicado. Próximo passo: node scripts/smoke.mjs https://' + WORKER_NAME + '.<seu-subdominio>.workers.dev');
