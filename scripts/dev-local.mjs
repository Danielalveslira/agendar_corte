// Ambiente LOCAL completo: backend Apps Script SIMULADO + Worker (wrangler dev) em http://127.0.0.1:8787.
//   npm run dev
// Nada aqui toca a Cloudflare, o Google, a planilha real ou envia e-mails. O segredo é aleatório, gerado a cada execução,
// e só existe na memória destes processos locais (e na linha de comando deles, na sua máquina).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const secret = crypto.randomBytes(36).toString('base64url');
const backendPort = 8788;
const gasUrl = 'http://127.0.0.1:' + backendPort + '/macros/s/AKfycbx_local_simulated_deployment_id_0123456789/exec';
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', GAS_API_SIGNING_SECRET: secret, GAS_API_KEY_ID: 'local1' };
const children = [];

function start(cmd, args, opts) {
  const child = spawn(cmd, args, { cwd: root, env, stdio: 'inherit', shell: false, ...opts });
  children.push(child);
  child.on('exit', code => { if (!stopping) { console.log('\nProcesso encerrado (' + args[0] + ', código ' + code + '). Encerrando o restante…'); stop(code || 0); } });
  return child;
}
let stopping = false;
function stop(code) {
  if (stopping) return; stopping = true;
  for (const c of children) { try { c.kill(); } catch { /* já encerrado */ } }
  setTimeout(() => process.exit(code), 500).unref();
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

await new Promise((resolve, reject) => {
  const b = spawn(process.execPath, ['scripts/build.mjs'], { cwd: root, env, stdio: 'inherit' });
  b.on('exit', c => c === 0 ? resolve() : reject(new Error('build falhou')));
});
start(process.execPath, ['scripts/dev-backend.mjs', '--port=' + backendPort]);
const wrangler = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
start(process.execPath, [wrangler, 'dev', '--ip', '127.0.0.1', '--port', '8787',
  '--var', 'APP_ENVIRONMENT:local', '--var', 'GAS_API_URL:' + gasUrl,
  '--var', 'GAS_API_KEY_ID:local1', '--var', 'GAS_API_SIGNING_SECRET:' + secret]);
console.log('\nAbra http://127.0.0.1:8787/  (Ctrl+C encerra tudo)\n');
