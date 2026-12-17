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

// Os pacotes só existem na página do cliente. Quem precisa de um pede por AgendaLazy.ensure(nome); o Service Worker não os pré-cacheia
// (só entram no cache quando usados) e os arquivos têm hash no nome, então cada versão do app só mistura arquivos da mesma versão.
// Pacotes sob demanda do cliente (nome do pacote → includes do template que o formam). O CSS de cada pacote chega junto com o JS (AgendaLazy).
//   pro        painel profissional (JS + CSS exclusivo + TV)
//   md         analisador Markdown
//   account    cadastro, recuperação de senha, confirmação de e-mail, edição de dados, minhas avaliações
//   public     detalhes do profissional e página pública de avaliações
//   assistant  conversa com o assistente
//   proeng     painel profissional: Clientes, Lista de espera da agenda, Fidelidade e resgate no recebimento
//   engage     lista de espera e fidelidade do cliente (janela "Avise-me", Minhas listas de espera, Minha fidelidade)
const LAZY_CHUNKS = {
  pro: ['StylesPro', 'TvStyles', 'Analytic', 'ProfileUI', 'TvQr', 'TvView', 'ProPanel', 'ProController'],
  md: ['MarkdownVendor'],
  account: ['StylesAccount', 'ComponentsAccount'],
  public: ['StylesPublic', 'ComponentsPublic'],
  assistant: ['StylesAssistant', 'ComponentsAssistant'],
  engage: ['StylesEngage', 'ComponentsEngage'],
  proeng: ['StylesProEngage', 'ProEngage']
};
// Gestão: antes do login só SuperadminLogin + Transport + base de tokens; o painel inteiro (CSS + JS + analisador de texto) vem depois do acesso.
const SUPERADMIN_CHUNKS = { sa: ['SuperadminStyles', 'MarkdownRenderer', 'SuperadminClient'], 'sa-people': ['SuperadminPeople'] };
const chunksOfPage = id => (id === 'client' ? LAZY_CHUNKS : id === 'superadmin' ? SUPERADMIN_CHUNKS : {});
const chunkOf = (pageId, label) => Object.keys(chunksOfPage(pageId)).find(name => chunksOfPage(pageId)[name].includes(label)) || '';
const built = [];
for (const page of PAGES) {
  const { html: shell, blocks } = await expand(page.template, page.id);
  const styles = [], staticScripts = [], appScripts = [], lazy = {};   // lazy[pacote] = { styles: [], scripts: [] }
  const counters = {};
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    // O analisador Markdown da gestão é o mesmo pacote 'md' do cliente (config.chunks.md): fora do HTML inicial, baixado só quando um texto formatado aparece.
    if (page.id === 'superadmin' && b.label === 'MarkdownVendor') continue;
    counters[b.label + b.kind] = (counters[b.label + b.kind] || 0) + 1;
    const label = b.label + (counters[b.label + b.kind] > 1 ? '-' + counters[b.label + b.kind] : '');
    const chunk = chunkOf(page.id, b.label);
    const bucket = chunk ? (lazy[chunk] = lazy[chunk] || { styles: [], scripts: [] }) : null;
    const where = chunk ? (page.id === 'client' ? 'client-' : page.id + '-') + chunk : page.id;
    if (b.kind === 'style') {
      const url = emit(label, 'css', await minifyCss(b.code), where);
      (bucket ? bucket.styles : styles).push(url);
    } else {
      const url = emit(label, 'js', await minifyJs(b.code, page.target), where);
      (b.label === 'Transport' ? staticScripts : bucket ? bucket.scripts : appScripts).push(url);
    }
  }
  built.push({ page, shell, styles, staticScripts, appScripts, lazy });
}

/* ---------- arquivos da PWA (config, loader, pwa.js/css) ---------- */
const pwaJs = emit('pwa', 'js', await minifyJs(read('frontend/pwa.js'), 'es2020'), 'client');
const pwaCss = emit('pwa', 'css', await minifyCss(read('frontend/pwa.css')), 'client');
const contentHash = sha(assets.map(a => a.url).sort().join('|'), 12);
const BUILD_ID = contentHash;
const clientLazy = built.find(b => b.page.id === 'client').lazy, adminLazy = built.find(b => b.page.id === 'superadmin').lazy;
const allLazy = Object.assign({}, clientLazy, adminLazy);
const chunks = Object.fromEntries(Object.keys(Object.assign({}, LAZY_CHUNKS, SUPERADMIN_CHUNKS)).map(name => [name, (allLazy[name] ? allLazy[name].styles.concat(allLazy[name].scripts) : [])]));   // CSS primeiro: AgendaLazy o carrega como <link>
for (const [name, list] of Object.entries(chunks)) if (!list.length) throw new Error('pacote sob demanda vazio: ' + name);
const configUrl = emit('config', 'js', 'window.__AGENDA_CONFIG__=' + JSON.stringify({ transport: 'http', apiBase: '/api/v1', build: BUILD_ID, chunks }) + ';', 'all');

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
const LAZY_NOTES = { pro: 'só quando um profissional abre o painel', md: 'só quando um texto formatado aparece', account: 'só ao cadastrar, recuperar senha, editar dados ou ver avaliações', public: 'só ao abrir um perfil público', assistant: 'só ao abrir o assistente', engage: 'só ao entrar na lista de espera ou abrir fidelidade/listas no perfil', proeng: 'só ao abrir Clientes, Lista de espera, Fidelidade ou o recebimento com benefício' };
console.log('  ' + 'sa-people (lazy)'.padEnd(16) + (assets.filter(a => a.page === 'superadmin-sa-people').reduce((n, a) => n + a.bytes, 0) / 1024).toFixed(1) + ' KB (Usuários e Avaliações: só ao abrir essas seções)');
console.log('  ' + 'sa (lazy)'.padEnd(16) + (assets.filter(a => a.page === 'superadmin-sa').reduce((n, a) => n + a.bytes, 0) / 1024).toFixed(1) + ' KB (painel de gestão: só depois do login)');
for (const name of Object.keys(LAZY_CHUNKS)) console.log('  ' + (name + ' (lazy)').padEnd(16) + (assets.filter(a => a.page === 'client-' + name).reduce((n, a) => n + a.bytes, 0) / 1024).toFixed(1) + ' KB (' + LAZY_NOTES[name] + ')');
