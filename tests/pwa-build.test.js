'use strict';
// Saída do build da PWA (dist/): conteúdo público seguro, referências íntegras, cabeçalhos e arquivos do Cloudflare.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(os.tmpdir(), 'agenda-build-test-' + process.pid);
const list = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? list(path.join(dir, e.name)).map(f => path.join(e.name, f)) : [e.name]);
let files;
test.before(() => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--out=' + OUT], { stdio: 'pipe' });
  files = list(OUT).map(f => f.replace(/\\/g, '/'));
});
test.after(() => { fs.rmSync(OUT, { recursive: true, force: true }); fs.rmSync(OUT + '-meta', { recursive: true, force: true }); });
const read = f => fs.readFileSync(path.join(OUT, f), 'utf8');
const pages = ['index.html', 'superadmin/index.html', 'tv/index.html'];

test('B01 o dist contém só o que é público: nada de backend, testes, docs, segredos ou configuração', () => {
  for (const f of files) assert.equal(/\.(gs|md|mjs|jsonc)$|^(worker|tests|docs|scripts|backups|node_modules)\/|\.dev\.vars|package(-lock)?\.json|\.clasp/.test(f), false, f);
  const everything = files.map(read).join('\n');
  for (const secret of ['GAS_API_SIGNING_SECRET', 'GAS_API_KEY_ID', 'AUTH_HMAC_SECRET', 'script.google.com/macros', 'SPREADSHEET_ID', 'ApiOperations', 'PROXY_IA_KEY']) {
    assert.equal(everything.includes(secret), false, 'vazou: ' + secret);
  }
});

test('B02 HTML sem script/estilo inline, sem scriptlet do Apps Script, com manifest, ícones e viewport', () => {
  for (const page of pages) {
    const html = read(page);
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/.test(html), false, page + ': script inline');
    assert.equal(/<style[\s>]/.test(html), false, page + ': style inline');
    assert.equal(/<\?!?=|google\.script|<base /.test(html), false, page);
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    assert.match(html, /rel="apple-touch-icon"/); assert.match(html, /name="viewport"/); assert.match(html, /<html lang="pt-BR"/);
    assert.equal(/ on[a-z]+="/i.test(html), false, page + ': handler inline');
  }
});

test('B03 toda referência dos HTML, do loader, do manifest e do pré-cache existe no dist e tem hash no nome (cache imutável)', () => {
  const refs = new Set();
  for (const page of pages) for (const m of read(page).matchAll(/(?:href|src)="(\/[^"]+)"/g)) refs.add(m[1]);
  for (const f of files.filter(f => /^assets\/boot-/.test(f))) for (const m of read(f).matchAll(/"(\/assets\/[^"]+)"/g)) refs.add(m[1]);
  for (const icon of JSON.parse(read('manifest.webmanifest')).icons) refs.add(icon.src);
  const sw = read('sw.js'); for (const m of sw.matchAll(/"(\/[^"]+)"/g)) refs.add(m[1]);
  for (const ref of refs) assert.ok(ref === '/' ? true : files.includes(ref.slice(1)) || ref === '/offline' && files.includes('offline.html'), 'referência quebrada: ' + ref);
  for (const f of files.filter(f => f.startsWith('assets/'))) assert.match(f, /\.[0-9a-f]{10}\.(js|css)$/, f);
});

test('B04 _headers: CSP restritiva, nosniff, HSTS, cache imutável só nos arquivos com hash, sw.js sem cache; limites do Cloudflare', () => {
  const headers = read('_headers'), lines = headers.split('\n');
  assert.ok(lines.every(l => l.length <= 2000)); assert.ok(lines.filter(l => l && !/^\s/.test(l)).length <= 100);
  const csp = /Content-Security-Policy: (.*)/.exec(headers)[1];
  for (const directive of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'", "worker-src 'self'", "manifest-src 'self'"]) assert.ok(csp.includes(directive), directive);
  assert.equal(/script-src[^;]*('unsafe-inline'|'unsafe-eval'|\*)/.test(csp), false);
  assert.match(headers, /X-Content-Type-Options: nosniff/); assert.match(headers, /Strict-Transport-Security: max-age=\d+/); assert.match(headers, /Referrer-Policy: no-referrer/);
  assert.match(headers, /\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/); assert.match(headers, /\/sw\.js\n\s+Cache-Control: no-cache/);
});

test('B05 manifest e ícones: campos exigidos, PNG com as dimensões declaradas, ícone maskable com zona segura', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.id, '/'); assert.equal(m.display, 'standalone'); assert.equal(m.lang, 'pt-BR'); assert.equal(m.start_url, '/'); assert.equal(m.scope, '/');
  const png = f => { const b = fs.readFileSync(path.join(OUT, f)); assert.equal(b.toString('latin1', 1, 4), 'PNG'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  for (const icon of m.icons) assert.deepEqual(png(icon.src.slice(1)), icon.sizes.split('x').map(Number), icon.src);
  assert.ok(m.icons.some(i => i.purpose === 'maskable' && i.sizes === '512x512') && m.icons.some(i => i.sizes === '192x192') && m.icons.some(i => i.sizes === '512x512' && i.purpose === 'any'));
  assert.deepEqual(png('icons/apple-touch-icon.png'), [180, 180]);
});

test('B06 Service Worker: sem skipWaiting automático, API fora do cache, GET apenas, só caches com prefixo próprio', () => {
  const sw = read('sw.js');
  assert.equal(/self\.skipWaiting\(\)/.test(sw.replace(/addEventListener\('message'[^]*?\}\);/, '')), false, 'skipWaiting só por mensagem do usuário');
  assert.match(sw, /\/api\//); assert.match(sw, /request\.method !== 'GET'/); assert.match(sw, /startsWith\(PREFIX\)/); assert.match(sw, /no-store\|private/);
  assert.equal(/localStorage|indexedDB|sync\.register|BackgroundSync|periodicSync/.test(sw), false, 'sem filas nem fila de escrita offline');
  assert.equal(/\/api\//.test(JSON.stringify(sw.match(/const PRECACHE = (\[[^]*?\]);/)[1])), false);
  assert.match(sw, /const BUILD = '[0-9a-f]{12}'/);
});

test('B07 build determinístico e kill switch', () => {
  const again = path.join(os.tmpdir(), 'agenda-build-test2-' + process.pid), kill = path.join(os.tmpdir(), 'agenda-build-test3-' + process.pid);
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--out=' + again], { stdio: 'pipe' });
    assert.deepEqual(list(again).sort(), list(OUT).sort(), 'mesmos arquivos (hash por conteúdo)');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--out=' + kill, '--kill-sw'], { stdio: 'pipe' });
    const swKill = fs.readFileSync(path.join(kill, 'sw.js'), 'utf8');
    assert.match(swKill, /unregister\(\)/); assert.match(swKill, /caches\.delete/);
  } finally { for (const d of [again, kill]) { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(d + '-meta', { recursive: true, force: true }); } }
});

test('B08 os templates do Apps Script continuam a fonte única e funcionando no modo legado', () => {
  for (const t of ['Index', 'SuperadminIndex', 'TvIndex']) assert.match(fs.readFileSync(path.join(ROOT, t + '.html'), 'utf8'), /include_\('Transport'\)/, t);
  const transport = fs.readFileSync(path.join(ROOT, 'Transport.html'), 'utf8');
  assert.match(transport, /google\.script\.run/); assert.match(transport, /mode: http \? 'http' : 'gas'/);
  // fora do Transport, só o TvClient e o ClientServices conhecem o legado (fragmento #tv= / history), nunca chamam google.script.run
  for (const f of fs.readdirSync(ROOT).filter(f => f.endsWith('.html') && f !== 'Transport.html')) assert.equal(/google\.script\.run/.test(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[^]*?\*\/|\/\/.*$/gm, '')), false, f);
});
