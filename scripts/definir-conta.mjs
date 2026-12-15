// Grava o account_id da SUA conta Cloudflare em wrangler.jsonc (identificador público, não é segredo). Sem ele a publicação é recusada.
//   node scripts/definir-conta.mjs <account_id>      (o id aparece em: npx wrangler whoami)
// Recusa ids malformados e não sobrescreve um account_id diferente já gravado (use --substituir de propósito).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'wrangler.jsonc');
const id = String(process.argv[2] || '').trim().toLowerCase();
const replace = process.argv.includes('--substituir');
if (!/^[0-9a-f]{32}$/.test(id)) { console.error('Uso: node scripts/definir-conta.mjs <account_id com 32 caracteres hexadecimais>'); process.exit(1); }
let text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const eol = text.includes('\r\n') ? '\r\n' : '\n';
const existing = /^(\s*)"account_id"\s*:\s*"([^"]*)",?\s*$/m.exec(text);
if (existing) {
  if (existing[2] === id) { console.log('account_id já está gravado com este valor. Nada a fazer.'); process.exit(0); }
  if (!replace) { console.error('Já existe um account_id diferente em wrangler.jsonc. Se tem certeza, repita com --substituir.'); process.exit(1); }
  text = text.replace(existing[0], existing[1] + '"account_id": "' + id + '",');
} else {
  const anchor = /^(\s*)"name"\s*:\s*"agenda-de-cortes",\s*$/m.exec(text);
  if (!anchor) { console.error('Linha "name": "agenda-de-cortes" não encontrada em wrangler.jsonc.'); process.exit(1); }
  text = text.replace(anchor[0], anchor[0] + eol + anchor[1] + '"account_id": "' + id + '",');
}
fs.writeFileSync(file, text);
console.log('account_id gravado em wrangler.jsonc. Confira com: npm run deploy:verificar');
