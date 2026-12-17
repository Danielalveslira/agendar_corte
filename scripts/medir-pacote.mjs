// Mede os bytes entregues por página (bruto, gzip e brotli) a partir do dist/ + dist-meta/build-manifest.json.
//   node scripts/medir-pacote.mjs [--dist=dist] [--json]
// "inicial" = tudo que a página baixa antes de ficar utilizável (JS+CSS da página, loader, PWA, config); "adiado" = pacotes sob demanda
// (profissional e analisador Markdown). Serve para comparar versões do build com a mesma régua (relatório de desempenho).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const DIST = path.resolve(ROOT, (args.find(a => a.startsWith('--dist=')) || '--dist=dist').slice(7));
const meta = JSON.parse(fs.readFileSync(DIST + '-meta/build-manifest.json', 'utf8'));
const size = url => {
  const buf = fs.readFileSync(path.join(DIST, url));
  return { raw: buf.length, gzip: zlib.gzipSync(buf, { level: 9 }).length, brotli: zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length };
};
const sum = list => list.reduce((a, s) => ({ raw: a.raw + s.raw, gzip: a.gzip + s.gzip, brotli: a.brotli + s.brotli }), { raw: 0, gzip: 0, brotli: 0 });
const html = p => size(p);
const groups = {
  'cliente (inicial)': meta.assets.filter(a => a.page === 'client' || a.page === 'all'),
  'cliente (adiado: analisador Markdown)': meta.assets.filter(a => a.page === 'client-md'),
  'cliente (adiado: painel profissional)': meta.assets.filter(a => a.page === 'client-pro'),
  'cliente (adiado: conta e cadastro)': meta.assets.filter(a => a.page === 'client-account'),
  'cliente (adiado: perfil público)': meta.assets.filter(a => a.page === 'client-public'),
  'cliente (adiado: assistente)': meta.assets.filter(a => a.page === 'client-assistant'),
  'cliente (adiado: lista de espera e fidelidade)': meta.assets.filter(a => a.page === 'client-engage'),
  'cliente (adiado: Clientes e Fidelidade do painel)': meta.assets.filter(a => a.page === 'client-proeng'),
  'superadmin (antes do login)': meta.assets.filter(a => a.page === 'superadmin' || a.page === 'all'),
  'superadmin (adiado: painel após o login)': meta.assets.filter(a => a.page === 'superadmin-sa'),
  'superadmin (adiado: Usuários e Avaliações)': meta.assets.filter(a => a.page === 'superadmin-sa-people'),
  'tv': meta.assets.filter(a => a.page === 'tv' || a.page === 'all')
};
const result = {};
for (const [name, list] of Object.entries(groups)) {
  const total = sum(list.map(a => size(a.url)));
  if (name === 'cliente (inicial)') { const idx = html('index.html'); total.raw += idx.raw; total.gzip += idx.gzip; total.brotli += idx.brotli; }
  result[name] = { arquivos: list.length, ...total };
}
if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
else {
  const kb = n => (n / 1024).toFixed(1).padStart(7) + ' KB';
  console.log('build ' + meta.build);
  console.log('grupo'.padEnd(40) + 'bruto'.padStart(11) + 'gzip'.padStart(11) + 'brotli'.padStart(11));
  for (const [name, r] of Object.entries(result)) console.log(name.padEnd(40) + kb(r.raw) + ' ' + kb(r.gzip) + ' ' + kb(r.brotli));
}
