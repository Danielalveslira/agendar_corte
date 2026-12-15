// Validação geral em um comando: npm run verificar
//   1. manifesto da API em dia      2. testes de backend       3. build da PWA      4. pacote do Apps Script gerado e coerente
//   --navegador  também roda os testes de navegador (Chrome; mais lento)      --dry-run  também roda o dry-run do Worker (wrangler, sem publicar)
// Não publica nada, não usa credenciais e não fala com Google nem Cloudflare (o dry-run só empacota localmente).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const withBrowser = process.argv.includes('--navegador'), withDryRun = process.argv.includes('--dry-run');
const node = (...args) => ['node', [...args]];
const steps = [
  ['Manifesto da API em dia', ...node('scripts/api-manifest.mjs', '--check')],
  ['Testes de backend', ...node('--test', 'tests/*.test.js')],
  ['Build da PWA', ...node('scripts/build.mjs')],
  ['Pacote do Apps Script', ...node('scripts/empacotar-apps-script.mjs')],
];
if (withBrowser) steps.push(['Testes de navegador', ...node('--test', '--test-concurrency=2', 'tests/browser/*.browser.js')]);
if (withDryRun) steps.push(['Dry-run do Worker (sem publicar)', 'npm', ['run', 'deploy:dry-run']]);

const failed = [];
for (const [title, cmd, args] of steps) {
  process.stdout.write('\n▶ ' + title + '\n');
  const isNode = cmd === 'node';
  // "tests/*.test.js" é expandido pelo próprio Node (--test aceita glob) — por isso shell só para npm no Windows.
  const result = spawnSync(isNode ? process.execPath : cmd, args, { cwd: root, stdio: 'inherit', shell: !isNode && process.platform === 'win32', env: Object.assign({}, process.env, { WRANGLER_SEND_METRICS: 'false' }) });
  if (result.status !== 0) { failed.push(title); break; }
}
console.log('\n' + (failed.length ? '✖ FALHOU: ' + failed.join(', ') : '✔ Tudo certo (' + steps.length + ' etapas).'));
process.exit(failed.length ? 1 : 0);
