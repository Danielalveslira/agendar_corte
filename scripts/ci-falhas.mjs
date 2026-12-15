// Auxiliar do CI: lê o log do `node --test` e publica cada teste que falhou como anotação do GitHub (aparece na tela da execução
// sem precisar baixar o log). Uso: node scripts/ci-falhas.mjs navegador.log
import fs from 'node:fs';

const log = fs.readFileSync(process.argv[2], 'utf8').replace(/\r/g, '');
const start = log.indexOf('failing tests:');
const text = start >= 0 ? log.slice(start) : log;
const blocks = text.split(/\n(?=test at )/).filter(b => /^test at /.test(b));
const esc = value => value.replace(/%/g, '%25').replace(/\n/g, '%0A').replace(/:/g, '%3A').replace(/,/g, '%2C');
let shown = 0;
for (const block of blocks) {
  if (shown >= 9) break;
  const lines = block.split('\n');
  const where = lines[0].replace(/^test at /, '').replace(/^.*[\\/]tests/, 'tests');
  const body = lines.slice(1).filter(line => !/^\s+at /.test(line)).join('\n').trim().slice(0, 900);
  console.log('::error title=' + esc(where) + '::' + esc(body));
  shown++;
}
if (!blocks.length) console.log('::error title=Testes de navegador::' + esc(log.slice(-900)));
console.log('Falhas resumidas: ' + blocks.length);
