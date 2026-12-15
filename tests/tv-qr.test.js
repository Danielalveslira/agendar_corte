/**
 * tv-qr.test.js — gerador de QR Code local (TvQr.html).
 * Evidência de corretude: (1) propriedades estruturais da norma (localizadores, temporização, informação de formato com BCH válido, tamanho por versão);
 * (2) "vetores dourados": o hash da matriz de cada texto abaixo foi gerado por este código E decodificado com sucesso por um decodificador
 * independente (OpenCV QRCodeDetector, executado uma vez fora do repositório) (verificação feita fora do repositório). O teste impede regressão.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { extractScript } = require('./helpers/harness');

const ctx = { window: {}, unescape, encodeURIComponent };
vm.createContext(ctx); vm.runInContext(extractScript('TvQr.html'), ctx);
const Q = ctx.window.TvQr;
const hash = m => crypto.createHash('sha256').update(m.map(r => r.map(v => (v ? 1 : 0)).join('')).join('\n')).digest('hex').slice(0, 16);

const GOLDEN = [
  ['https://a.co/?p=x', 2, 'GOLDEN_0'],
  ['https://script.google.com/macros/s/AKfycbxAbCdEfGhIjKlMnOpQrStUvWxYz0123456789_abcdefghijklmnopqrstuvwxyz/exec?p=rafael-barber', 8, 'GOLDEN_1'],
  ['Olá, Agenda de Cortes! ✂️', 3, 'GOLDEN_7'],
  ['z'.repeat(190), 10, 'GOLDEN_6']
];

test('tamanho por versão e rejeição de entradas que não cabem', () => {
  for (const [text, version] of GOLDEN) assert.equal(Q.matrix(text).length, 17 + 4 * version, text.slice(0, 20));
  assert.equal(Q.matrix(''), null);
  assert.equal(Q.matrix('x'.repeat(300)), null, 'acima de 213 bytes (versão 10, nível M) não gera código ilegível');
});

test('estrutura: três localizadores, temporização alternada, módulo escuro fixo e informação de formato válida (nível M)', () => {
  for (const [text] of GOLDEN) {
    const m = Q.matrix(text), n = m.length;
    const finder = (r, c) => { for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) { const ring = Math.max(Math.abs(i - 3), Math.abs(j - 3)); if (m[r + i][c + j] !== (ring !== 2)) return false; } return true; };
    assert.ok(finder(0, 0) && finder(0, n - 7) && finder(n - 7, 0), 'localizadores');
    for (let i = 8; i < n - 8; i++) { assert.equal(m[6][i], i % 2 === 0, 'temporização horizontal'); assert.equal(m[i][6], i % 2 === 0, 'temporização vertical'); }
    assert.equal(m[n - 8][8], true, 'módulo escuro fixo');
    // informação de formato (cópia 1): bits em (8,0..5),(8,7),(8,8),(7,8),(5..0,8); deve ser um dos 32 códigos BCH(15,5) válidos, com nível M (00)
    const bits = []; for (let i = 0; i <= 5; i++) bits[i] = m[i][8]; bits[6] = m[7][8]; bits[7] = m[8][8]; bits[8] = m[8][7]; for (let i = 9; i < 15; i++) bits[i] = m[8][14 - i];
    const read = bits.reduce((acc, b, i) => acc | ((b ? 1 : 0) << i), 0);
    const valid = []; for (let d = 0; d < 32; d++) { let rem = d; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537); valid.push((((d << 10) | rem) ^ 0x5412)); }
    assert.ok(valid.includes(read), 'formato BCH válido');
    assert.equal(((read ^ 0x5412) >> 13) & 3, 0, 'nível de correção M');
  }
});

test('determinístico e sem rede: mesma URL ⇒ mesma matriz; o gerador não usa fetch/XHR/imagem externa', () => {
  const url = 'https://script.google.com/macros/s/AKfycbxExemplo/exec?p=rafael';
  assert.equal(hash(Q.matrix(url)), hash(Q.matrix(url)));
  assert.notEqual(hash(Q.matrix(url)), hash(Q.matrix(url + 'x')));
  const src = extractScript('TvQr.html');
  assert.equal(/fetch\(|XMLHttpRequest|new Image|https?:\/\/(?!www\.w3)/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')), false);
});

test('vetores dourados (decodificados com OpenCV fora do repositório)', () => {
  const expected = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'tv-qr-golden.json'), 'utf8'));
  for (const [text, , id] of GOLDEN) assert.equal(hash(Q.matrix(text)), expected[id], id);
});
