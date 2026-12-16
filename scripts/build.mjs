// Build da PWA: transforma os templates do Apps Script (Index/SuperadminIndex/TvIndex + includes) em arquivos estáticos em dist/.
//   node scripts/build.mjs [--no-minify] [--kill-sw] [--out=dist]
// - extrai os <style>/<script> inline para arquivos com hash no nome (cache imutável; CSP sem 'unsafe-inline' em scripts);
// - gera loader por página (bootstrap por API no lugar dos dados injetados), manifest, Service Worker, página offline e _headers;
// - NUNCA copia código do backend (.gs), segredos, testes ou documentação: o dist/ é montado por lista de permissão.
// Os templates .html continuam sendo a fonte única: a versão legada (Apps Script) e a PWA usam exatamente os mesmos arquivos.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const MINIFY = !args.includes('--no-minify');
const KILL_SW = args.includes('--kill-sw');
const OUT = path.resolve(ROOT, (args.find(a => a.startsWith('--out=')) || '--out=dist').slice(6));
const META_DIR = OUT + '-meta';

const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const sha = (data, n = 10) => crypto.createHash('sha256').update(data).digest('hex').slice(0, n);

let esbuild = null;
if (MINIFY) { try { esbuild = await import('esbuild'); } catch (_) { console.warn('esbuild indisponível: gerando sem minificar.'); } }

async function minifyJs(code, target) {
  if (!esbuild) return code;
  return (await esbuild.transform(code, { minify: true, target, charset: 'utf8', legalComments: 'none' })).code;
}
async function minifyCss(code) {
  if (!esbuild) return code;
  return (await esbuild.transform(code, { loader: 'css', minify: true, charset: 'utf8', legalComments: 'none' })).code;
}

/* ---------- limpeza ---------- */
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
fs.mkdirSync(META_DIR, { recursive: true });

const assets = [];   // { url, bytes, page }
function emit(label, ext, code, page) {
  const name = label + '.' + sha(code) + '.' + ext;
  fs.writeFileSync(path.join(OUT, 'assets', name), code);
  assets.push({ url: '/assets/' + name, bytes: Buffer.byteLength(code), page });
  return '/assets/' + name;
}

/* ---------- extração dos blocos inline de cada include ---------- */
const MARK = i => '<!--@@asset:' + i + '-->';
async function expand(template, page) {
  // Scriptlets de dados injetados (bootJson/identityJson/slugJson) saem junto com seu <script>: o loader os substitui.
  let html = read(template + '.html')
    .replace(/<base target="_top">\s*/g, '')
    .replace(/<script>[^]*?<\?!=\s*[A-Za-z]+\s*\?>[^]*?<\/script>\s*/g, '');
  const blocks = [];
  async function collect(source, label) {
    return source.replace(/<(style|script)\b[^>]*>([^]*?)<\/\1>/g, (_, kind, code) => { blocks.push({ kind, code, label }); return MARK(blocks.length - 1); });
  }
  const parts = [];
  const re = /<\?!=\s*include_\('([A-Za-z]+)'\)\s*\?>/g;
  let last = 0, m;
  while ((m = re.exec(html))) { parts.push(html.slice(last, m.index)); parts.push(await collect(read(m[1] + '.html'), m[1])); last = m.index + m[0].length; }
  parts.push(html.slice(last));
  html = parts.join('');
  if (/<\?!?=?/.test(html)) throw new Error(template + ': scriptlet do Apps Script não resolvido no build');
  return { html, blocks };
}

/* ---------- páginas ---------- */
const viewportOf = file => (read(file).match(/addMetaTag\('viewport',\s*'([^']+)'\)/) || [])[1];
const CLIENT_VIEWPORT = 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content';
const PAGES = [
  { id: 'client', template: 'Index', out: 'index.html', title: 'Agenda de Cortes', viewport: CLIENT_VIEWPORT, pwa: true, target: 'es2020' },
  { id: 'superadmin', template: 'SuperadminIndex', out: 'superadmin/index.html', title: 'Gestão da plataforma', viewport: CLIENT_VIEWPORT, pwa: false, target: 'es2020' },
  { id: 'tv', template: 'TvIndex', out: 'tv/index.html', title: 'Modo TV', viewport: 'width=device-width, initial-scale=1', pwa: false, target: 'es2015' }
];
// o viewport do Apps Script fica em Code.gs: se alguém mudar lá, o build avisa em vez de divergir em silêncio
if (!read('Code.gs').includes(CLIENT_VIEWPORT)) console.warn('AVISO: viewport do cliente em Code.gs difere do build.');
void viewportOf;

// Pacote profissional (só na página do cliente): baixado sob demanda por AgendaLazy.ensure('pro') quando um profissional abre o painel.
// Clientes e visitantes nunca o baixam; o Service Worker também não o pré-cacheia (só entra no cache quando é usado).
const PRO_LABELS = ['StylesPro', 'TvStyles', 'Analytic', 'ProfileUI', 'TvQr', 'TvView', 'ProPanel', 'ProController'];   // StylesPro/TvStyles: só CSS (o painel os carrega junto com o JS)
// Analisador Markdown (só o cliente): baixado quando o primeiro texto formatado aparece (assistente/painel); MarkdownRenderer mostra texto simples até lá.
const MD_LABELS = ['MarkdownVendor'];
const built = [];
for (const page of PAGES) {
  const { html: shell, blocks } = await expand(page.template, page.id);
  const styles = [], proStyles = [], staticScripts = [], appScripts = [], proScripts = [], mdScripts = [];
  const counters = {};
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    counters[b.label + b.kind] = (counters[b.label + b.kind] || 0) + 1;
    const label = b.label + (counters[b.label + b.kind] > 1 ? '-' + counters[b.label + b.kind] : '');
    if (b.kind === 'style') {
      const lazyCss = page.id === 'client' && PRO_LABELS.includes(b.label);
      const url = emit(label, 'css', await minifyCss(b.code), lazyCss ? 'client-pro' : page.id);
      (lazyCss ? proStyles : styles).push(url);
    } else {
      const lazyPro = page.id === 'client' && PRO_LABELS.includes(b.label);
      const lazyMd = page.id === 'client' && MD_LABELS.includes(b.label);
      const url = emit(label, 'js', await minifyJs(b.code, page.target), lazyPro ? 'client-pro' : lazyMd ? 'client-md' : page.id);
      (b.label === 'Transport' ? staticScripts : lazyPro ? proScripts : lazyMd ? mdScripts : appScripts).push(url);
    }
  }
  built.push({ page, shell, styles, proStyles, staticScripts, appScripts, proScripts, mdScripts });
}

/* ---------- arquivos da PWA (config, loader, pwa.js/css) ---------- */
const pwaJs = emit('pwa', 'js', await minifyJs(read('frontend/pwa.js'), 'es2020'), 'client');
const pwaCss = emit('pwa', 'css', await minifyCss(read('frontend/pwa.css')), 'client');
const contentHash = sha(assets.map(a => a.url).sort().join('|'), 12);
const BUILD_ID = contentHash;
const proChunk = built.find(b => b.page.id === 'client').proStyles.concat(built.find(b => b.page.id === 'client').proScripts);   // CSS primeiro: AgendaLazy o carrega como <link>
const mdChunk = built.find(b => b.page.id === 'client').mdScripts;
const configUrl = emit('config', 'js', 'window.__AGENDA_CONFIG__=' + JSON.stringify({ transport: 'http', apiBase: '/api/v1', build: BUILD_ID, chunks: { pro: proChunk, md: mdChunk } }) + ';', 'all');

for (const item of built) {
  const loaderSrc = read('frontend/loader.js').replace('__PAGE__', item.page.id).replace('__SCRIPTS__', JSON.stringify(item.appScripts.concat(item.page.pwa ? [pwaJs] : [])));
  item.loader = emit('boot-' + item.page.id, 'js', await minifyJs(loaderSrc, 'es2020'), item.page.id);
}

/* ---------- HTML final ---------- */
function headFor(item) {
  const p = item.page;
  const lines = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="' + p.viewport + '">',
    '<title>' + p.title + '</title>',
    '<meta name="theme-color" content="#0B1019">',
    '<meta name="referrer" content="no-referrer">',
    '<link rel="manifest" href="/manifest.webmanifest">',
    '<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">',
    '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-title" content="Agenda">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">'
  ];
  item.styles.concat(p.pwa ? [pwaCss] : []).forEach(href => lines.push('<link rel="stylesheet" href="' + href + '">'));
  item.appScripts.concat(p.pwa ? [pwaJs] : []).forEach(href => lines.push('<link rel="preload" as="script" href="' + href + '">'));
  return lines.join('\n  ');
}
function pageHtml(item) {
  let body = item.shell;
  const headMatch = /<head>[^]*?<\/head>/.exec(body);
  body = body.replace(headMatch[0], '<head>\n  ' + headFor(item) + '\n</head>');
  body = body.replace(/<!--@@asset:\d+-->/g, '');                       // blocos já extraídos para arquivos
  const scripts = [configUrl].concat(item.staticScripts, [item.loader]).map(src => '<script src="' + src + '"></script>').join('\n  ');
  const noscript = '<noscript>Este aplicativo precisa de JavaScript para funcionar.</noscript>';
  return body.replace('</body>', '  ' + noscript + '\n  ' + scripts + '\n</body>').replace(/\n{3,}/g, '\n\n');
}
for (const item of built) {
  const file = path.join(OUT, item.page.out);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, pageHtml(item));
}

/* ---------- estáticos fixos ---------- */
function copy(from, to) { fs.mkdirSync(path.dirname(path.join(OUT, to)), { recursive: true }); fs.copyFileSync(path.join(ROOT, from), path.join(OUT, to)); }
['apple-touch-icon.png', 'favicon-32.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'logo.svg'].forEach(f => copy('frontend/icons/' + f, 'icons/' + f));
['manifest.webmanifest', 'offline.html', 'offline.css', 'offline.js'].forEach(f => copy('frontend/' + f, f));
JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.webmanifest'), 'utf8'));   // falha o build se o manifest não for JSON válido

/* ---------- Service Worker (lista de pré-cache = arquivos do app cliente + offline + ícones) ---------- */
const precache = ['/offline', '/offline.css', '/offline.js', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/icons/favicon-32.png']
  .concat(assets.filter(a => a.page === 'client' || a.page === 'all').map(a => a.url)).sort();
const swSource = KILL_SW ? read('frontend/sw-kill.js')
  : read('frontend/sw.js').replace("const BUILD = '__BUILD_ID__';", "const BUILD = '" + BUILD_ID + "';").replace('const PRECACHE = __PRECACHE__;', 'const PRECACHE = ' + JSON.stringify(precache, null, 2) + ';');
fs.writeFileSync(path.join(OUT, 'sw.js'), swSource);

/* ---------- cabeçalhos de segurança dos arquivos estáticos (Cloudflare Static Assets: _headers) ---------- */
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob: https:", "font-src 'self'", "connect-src 'self' https://servicodados.ibge.gov.br",
  "manifest-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
].join('; ');
fs.writeFileSync(path.join(OUT, '_headers'), [
  '/*',
  '  Content-Security-Policy: ' + CSP,
  '  X-Content-Type-Options: nosniff',
  '  X-Frame-Options: DENY',
  '  Referrer-Policy: no-referrer',
  '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  '  Strict-Transport-Security: max-age=31536000',
  '  Cross-Origin-Opener-Policy: same-origin',
  '/assets/*',
  '  Cache-Control: public, max-age=31536000, immutable',
  '/icons/*',
  '  Cache-Control: public, max-age=86400',
  '/sw.js',
  '  Cache-Control: no-cache',
  '/manifest.webmanifest',
  '  Cache-Control: no-cache',
  ''
].join('\n'));

/* ---------- relatório do build (fora do dist: não é publicado) ---------- */
const report = {
  build: BUILD_ID, minified: !!esbuild, killSw: KILL_SW,
  pages: built.map(b => ({ id: b.page.id, out: b.page.out, scripts: b.appScripts.length, styles: b.styles.length })),
  assets: assets.map(a => ({ url: a.url, bytes: a.bytes, page: a.page })),
  precache
};
fs.writeFileSync(path.join(META_DIR, 'build-manifest.json'), JSON.stringify(report, null, 2));
const total = page => assets.filter(a => a.page === page || a.page === 'all').reduce((n, a) => n + a.bytes, 0);
console.log('Build ' + BUILD_ID + (KILL_SW ? ' (KILL-SW)' : '') + ' → ' + path.relative(ROOT, OUT) + (esbuild ? ' (minificado)' : ' (sem minificar)'));
['client', 'superadmin', 'tv'].forEach(id => console.log('  ' + id.padEnd(11) + (total(id) / 1024).toFixed(1) + ' KB de JS+CSS' + (id === 'client' ? ' (inicial)' : '')));
console.log('  ' + 'md (lazy)'.padEnd(11) + (assets.filter(a => a.page === 'client-md').reduce((n, a) => n + a.bytes, 0) / 1024).toFixed(1) + ' KB (só quando um texto formatado aparece)');
console.log('  ' + 'pro (lazy)'.padEnd(11) + (assets.filter(a => a.page === 'client-pro').reduce((n, a) => n + a.bytes, 0) / 1024).toFixed(1) + ' KB (só quando um profissional abre o painel)');
