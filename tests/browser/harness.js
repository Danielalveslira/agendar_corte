/**
 * Browser harness: renders the real Apps Script templates (Index.html / SuperadminIndex.html and their includes)
 * in a real Chromium-based browser. Only google.script.run is simulated; the backend is a handler per test.
 * These are LOCAL browser tests, not deployed Apps Script tests: HtmlService iframe sandboxing and real
 * server latency are not reproduced here.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const ORIGIN = 'https://agenda.test';
const BROWSER_CANDIDATES = [
  process.env.BROWSER_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

function loadPlaywright() {
  try { return require('playwright-core'); } catch (_) { return null; }
}
function browserPath() {
  return BROWSER_CANDIDATES.find(candidate => fs.existsSync(candidate)) || null;
}
/** Returns a human readable reason when browser tests cannot run, or '' when they can. */
function unavailableReason() {
  const reason = !loadPlaywright() ? 'playwright-core não instalado (npm ci)' : !browserPath() ? 'nenhum Chrome/Edge/Chromium encontrado (defina BROWSER_PATH)' : '';
  // Na automação (GitHub Actions) EXIGIR_NAVEGADOR=1: sem navegador a execução FALHA em vez de pular os testes em silêncio.
  if (reason && process.env.EXIGIR_NAVEGADOR === '1') throw new Error('EXIGIR_NAVEGADOR=1 mas os testes de navegador não podem rodar: ' + reason);
  return reason;
}

function render(template, variables = {}) {
  const read = name => fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8');
  let html = read(template);
  html = html.replace(/<\?!=\s*include_\('([A-Za-z]+)'\)\s*\?>/g, (_, name) => read(name));
  // Apps Script adds this tag server-side (Code.gs); read it from there so the page is laid out like the deployed one.
  const viewport = (fs.readFileSync(path.join(ROOT, 'Code.gs'), 'utf8').match(/addMetaTag\('viewport',\s*'([^']+)'\)/) || [])[1];
  if (viewport) html = html.replace('<head>', '<head><meta name="viewport" content="' + viewport + '">');
  return html.replace(/<\?!=\s*([A-Za-z]+)\s*\?>/g, (_, name) => variables[name] === undefined ? '{}' : variables[name]);
}

const RPC_STUB = `
(() => {
  const make = (ok, fail) => new Proxy({}, {get: (_, name) => {
    if (name === 'withSuccessHandler') return handler => make(handler, fail);
    if (name === 'withFailureHandler') return handler => make(ok, handler);
    return (...args) => { window.__rpc(String(name), args).then(
      value => ok && ok(JSON.parse(value)), error => fail && fail(error)); };
  }});
  window.google = {script: {run: make(null, null), history: {replace() {}, push() {}}, url: {getLocation: cb => cb({hash: '', parameter: {}})}}};
})();`;

/**
 * @param {object} options
 *  - template: 'Index' | 'SuperadminIndex'
 *  - variables: values for <?!= name ?> printed scriptlets (already JSON strings)
 *  - viewport: {width, height}
 *  - theme: 'light' | 'dark'
 *  - session: {key: value} written to sessionStorage before load
 *  - local: {key: value} written to localStorage before load
 *  - rpc: async (name, args) => {ok:true,data}|{ok:false,error}
 */
/**
 * One browser per test file (process), one isolated context per test. Launching a full browser per test (100+ launches, many
 * files in parallel) exhausted the managed-Chrome startup and memory; contexts keep storage, cookies and routes isolated.
 * The browser is closed once no test uses it for a moment, so the process can exit. There is no retry: a failed launch fails.
 */
let sharedBrowser = null, activeContexts = 0, idleTimer = null;
function acquireBrowser() {
  clearTimeout(idleTimer);
  if (!sharedBrowser) {
    const {chromium} = loadPlaywright();
    const launching = chromium.launch({executablePath: browserPath(), headless: true, args: process.env.BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox'] : []});
    sharedBrowser = launching;
    launching.catch(() => { if (sharedBrowser === launching) sharedBrowser = null; });
  }
  activeContexts++;
  return sharedBrowser;
}
function releaseBrowser() {
  activeContexts = Math.max(0, activeContexts - 1);
  if (activeContexts > 0) return;
  idleTimer = setTimeout(async () => {
    if (activeContexts > 0 || !sharedBrowser) return;
    const closing = sharedBrowser; sharedBrowser = null;
    try { await (await closing).close(); } catch (_) { /* already closed */ }
  }, 1500);
}

async function open(options) {
  const browser = await acquireBrowser().catch(error => { activeContexts = Math.max(0, activeContexts - 1); throw error; });
  const context = await browser.newContext({viewport: options.viewport || {width: 390, height: 800}, hasTouch: !!options.touch,
    isMobile: !!options.touch, deviceScaleFactor: 1, colorScheme: options.theme === 'dark' ? 'dark' : 'light'});
  if (options.clock) await context.clock.install({time: new Date('2026-12-14T12:00:00Z')}); // relógio controlável (timers/intervalos) para medir sondagens
  const page = await context.newPage();
  const calls = [], errors = [];
  let inlineFallback = false; // in-place rendering has an opaque origin: storage access is denied by the browser, not by the app
  const record = text => { if (!(inlineFallback && /Access is denied for this document/.test(text))) errors.push(text); };
  page.on('pageerror', error => record(error.message));
  page.on('console', message => { if (message.type() === 'error') record(message.text()); });
  await page.exposeFunction('__rpc', async (name, args) => {
    calls.push({name, args});
    const result = await options.rpc(name, args);
    return JSON.stringify(result === undefined ? {ok: true, data: null} : result);
  });
  await page.addInitScript(RPC_STUB);
  if (options.init) await page.addInitScript(options.init);
  // A introdução animada cobre a tela por alguns segundos: os testes a tratam como já vista, salvo `intro: true`.
  const sessionSeed = Object.assign({}, options.session || {});
  const localSeed = Object.assign({}, options.local || {});
  await page.addInitScript(({session, local, theme}) => {
    try { for (const [key, value] of Object.entries(session || {})) sessionStorage.setItem(key, value); } catch (_) { /* armazenamento bloqueado de propósito */ }
    try { for (const [key, value] of Object.entries(local || {})) localStorage.setItem(key, value); if (theme) localStorage.setItem('agenda_corte_theme', theme); } catch (_) {}
  }, {session: sessionSeed, local: localSeed, theme: options.theme});
  // A introdução cobre o app a cada carga (comportamento do produto). Os testes a ocultam por CSS, salvo `intro: true`; ela continua rodando por baixo.
  const html0 = render(options.template, options.variables);
  const html = options.intro ? html0 : html0.replace('<head>', '<head><style id="__test_hide_intro">#app-intro{display:none!important}</style>');
  await page.route(ORIGIN + '/**', route => route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: html}));
  try {
    await page.goto(ORIGIN + '/' + (options.hash || ''));
  } catch (error) {
    // Corporate browser policies can block every navigation (ERR_BLOCKED_BY_ADMINISTRATOR). Fall back to rendering the same
    // document in-place with the RPC stub and storage seeds inlined (no policy is bypassed; storage may be unavailable).
    if (!/ERR_BLOCKED_BY_ADMINISTRATOR/.test(String(error && error.message))) { await context.close().catch(() => {}); releaseBrowser(); throw error; }
    inlineFallback = true;
    const seeds = `(() => {
      const memory = seed => { const data = new Map(Object.entries(seed)); return {getItem: k => data.has(k) ? data.get(k) : null, setItem: (k, v) => { data.set(k, String(v)); },
        removeItem: k => { data.delete(k); }, clear: () => data.clear(), key: i => Array.from(data.keys())[i] || null, get length() { return data.size; }}; };
      const local = ${JSON.stringify(Object.assign({}, localSeed, options.theme ? {agenda_corte_theme: options.theme} : {}))}, session = ${JSON.stringify(sessionSeed)};
      try { Object.defineProperty(window, 'localStorage', {value: memory(local), configurable: true}); Object.defineProperty(window, 'sessionStorage', {value: memory(session), configurable: true}); } catch (_) {}
    })();`;
    await page.waitForLoadState('load').catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 300));
    await page.setContent(html.replace('<head>', '<head><script>' + RPC_STUB + seeds + '</script>'), {waitUntil: 'load'});
  }
  let closed = false;
  return {browser, context, page, calls, errors, close: async () => {
    if (closed) return; closed = true;
    try { await context.close(); } finally { releaseBrowser(); }
  }};
}

const ok = data => ({ok: true, data});
const fail = (code, message) => ({ok: false, error: {code, message}});

module.exports = {open, ok, fail, unavailableReason, render, ROOT};
