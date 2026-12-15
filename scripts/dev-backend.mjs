// Backend SIMULADO para desenvolvimento local: executa os arquivos .gs REAIS num ambiente em memória (planilhas, cache e e-mails
// simulados; nenhum e-mail real, nenhuma planilha real) e o expõe como o Web App do Apps Script (POST → 302 → eco).
//   node scripts/dev-backend.mjs [--port=8788]      (usado por `npm run dev`)
// Dados sintéticos: começa vazio; cadastre contas pela própria interface. Tudo se perde ao encerrar.
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { loadGatewayWorld } = require(path.join(root, 'tests/helpers/gateway-world.js'));
const port = Number((process.argv.find(a => a.startsWith('--port=')) || '--port=8788').slice(7));
const secret = process.env.GAS_API_SIGNING_SECRET || '';
const kid = process.env.GAS_API_KEY_ID || 'local1';
if (secret.length < 32) { console.error('Defina GAS_API_SIGNING_SECRET (32+ caracteres) para o backend simulado.'); process.exit(1); }

const world = loadGatewayWorld({ secret });
world.propsStore.GAS_API_KEY_ID = kid;
world.propsStore.APP_ENVIRONMENT = 'local';
const id = 'AKfycbx_local_simulated_deployment_id_0123456789';
const outputs = new Map();

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:' + port);
  if (req.method === 'POST' && url.pathname === '/macros/s/' + id + '/exec') {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const text = world.context.doPost({ postData: { contents: Buffer.concat(chunks).toString('utf8') } }).getContent();
      const key = crypto.randomBytes(12).toString('hex'); outputs.set(key, text);
      setTimeout(() => outputs.delete(key), 60000).unref();
      res.writeHead(302, { Location: '/macros/echo?user_content_key=' + key }); res.end();
    });
  } else if (req.method === 'GET' && url.pathname === '/macros/echo') {
    const text = outputs.get(url.searchParams.get('user_content_key')) || '';
    res.writeHead(text ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(text);
  } else { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1', () => console.log('Backend simulado em http://127.0.0.1:' + port + '/macros/s/' + id + '/exec'));
