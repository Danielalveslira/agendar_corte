'use strict';
// Ambiente local de ponta a ponta da PWA: servidor HTTP que imita o Cloudflare (arquivos estáticos do build + _headers + fallback SPA)
// e entrega /api/* ao Worker REAL (worker/*.mjs), que fala com o Apps Script REAL (todos os .gs em vm, planilhas/e-mail simulados).
// Limitações assumidas: não é o runtime workerd/Cloudflare (esse é validado à parte com `wrangler dev`) e roda em http://127.0.0.1
// (contexto seguro para Service Worker), logo os cookies aparecem SEM o prefixo __Host-/Secure (esse caminho é coberto em worker-bff.test.js).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { loadGatewayWorld } = require('../helpers/gateway-world');
const { gasFetch, makeEnv } = require('../helpers/worker-world');

const ROOT = path.join(__dirname, '..', '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

function buildTo(name, flags) {
  const out = path.join(os.tmpdir(), 'agenda-pwa-' + process.pid + '-' + name);
  fs.rmSync(out, { recursive: true, force: true });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs'), '--out=' + out].concat(flags || []), { stdio: 'pipe' });
  return out;
}

function parseHeaders(file) {
  const rules = []; let current = null;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(line => {
    if (!line.trim() || line.startsWith('#')) return;
    if (!/^\s/.test(line)) { current = { pattern: line.trim(), headers: [] }; rules.push(current); }
    else if (current) { const i = line.indexOf(':'); current.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]); }
  });
  return rules;
}
const matches = (pattern, p) => pattern.endsWith('/*') ? p.startsWith(pattern.slice(0, -1)) || p === pattern.slice(0, -2) : pattern === '/*' ? true : pattern === p;

async function startPwaEnv(options) {
  options = options || {};
  const { createWorker } = await import(pathToFileURL(path.join(ROOT, 'worker', 'index.mjs')).href);
  const world = loadGatewayWorld();
  const spy = { calls: [] };
  const worker = createWorker({ fetch: gasFetch(world, spy), retryDelayMs: 0 });
  const env = makeEnv(options.env);
  const state = { dist: options.dist, hits: [], online: true, apiDelayMs: 0, compress: !!options.compress };

  function serveStatic(req, res, url) {
    const dist = state.dist;
    let p = decodeURIComponent(url.pathname), file = null;
    if (p.endsWith('/')) p += 'index.html';
    const candidates = [p, p + '.html', p + '/index.html'];
    for (const c of candidates) { const f = path.join(dist, c); if (f.startsWith(dist) && fs.existsSync(f) && fs.statSync(f).isFile()) { file = f; break; } }
    if (/\.html$/.test(url.pathname) && file && url.pathname !== '/index.html') { res.writeHead(307, { Location: url.pathname.replace(/\.html$/, '') }); res.end(); return; }
    if (!file && fs.existsSync(path.join(dist, p.replace(/\/index\.html$/, ''), 'index.html')) === false && !p.endsWith('index.html')) file = null;
    const isDir = !url.pathname.endsWith('/') && fs.existsSync(path.join(dist, url.pathname, 'index.html'));
    if (isDir) { res.writeHead(307, { Location: url.pathname + '/' + url.search }); res.end(); return; }
    const navigation = req.headers['sec-fetch-mode'] === 'navigate';
    if (!file) {
      if (!navigation) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }); res.end('Não encontrado.'); return; }
      file = path.join(dist, 'index.html');
    }
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' };
    parseHeaders(path.join(dist, '_headers')).forEach(rule => { if (matches(rule.pattern, url.pathname)) rule.headers.forEach(([k, v]) => { headers[k] = v; }); });
    if (!headers['Cache-Control']) headers['Cache-Control'] = 'public, max-age=0, must-revalidate';
    let body = req.method === 'HEAD' ? undefined : fs.readFileSync(file);
    // Opcional (medição de desempenho): comprime como a Cloudflare faria, para que os bytes transferidos sejam realistas.
    if (state.compress && body && /text|javascript|json|svg/.test(headers['Content-Type']) && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      body = zlib.gzipSync(body, { level: 9 }); headers['Content-Encoding'] = 'gzip'; headers['Vary'] = 'Accept-Encoding';
    }
    res.writeHead(200, headers); res.end(body);
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      const url = new URL(req.url, 'http://' + req.headers.host);
      state.hits.push(req.method + ' ' + url.pathname);
      if (!state.online) { req.socket.destroy(); return; }
      try {
        if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
          if (state.apiDelayMs) await new Promise(r => setTimeout(r, state.apiDelayMs));
          const headers = new Headers(); Object.entries(req.headers).forEach(([k, v]) => headers.set(k, Array.isArray(v) ? v.join(', ') : v));
          headers.set('CF-Connecting-IP', '127.0.0.1');
          const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
          const response = await worker.fetch(new Request(url.href, { method: req.method, headers, body }), env);
          const out = {}; response.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
          const cookies = response.headers.getSetCookie(); if (cookies.length) out['set-cookie'] = cookies;
          res.writeHead(response.status, out); res.end(Buffer.from(await response.arrayBuffer()));
        } else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url);
        else { res.writeHead(404); res.end(); }
      } catch (error) { res.writeHead(500); res.end(String(error && error.message)); }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { url: 'http://127.0.0.1:' + port, port, world, spy, state, setDist(dir) { state.dist = dir; },
    stop: () => new Promise(resolve => { server.closeAllConnections && server.closeAllConnections(); server.close(resolve); }) };
}

const BROWSERS = [process.env.BROWSER_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
function unavailableReason() {
  try { require('playwright-core'); } catch (_) { return 'playwright-core não instalado'; }
  return BROWSERS.some(b => fs.existsSync(b)) ? '' : 'nenhum Chrome/Edge encontrado (defina BROWSER_PATH)';
}
async function launchBrowser() {
  const { chromium } = require('playwright-core');
  return chromium.launch({ executablePath: BROWSERS.find(b => fs.existsSync(b)), headless: true });
}

module.exports = { startPwaEnv, buildTo, unavailableReason, launchBrowser };
