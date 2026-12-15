'use strict';
// Worker real (worker/*.mjs) ligado ao Apps Script real (todos os .gs em vm) por um fetch simulado que imita o redirecionamento
// 302 → script.googleusercontent.com do Web App. Mais um "navegador" com jar de cookies.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { loadGatewayWorld, SECRET } = require('./gateway-world');

const ORIGIN = 'https://agenda-de-cortes.exemplo.workers.dev';
const GAS_URL = 'https://script.google.com/macros/s/AKfycbx_test_deployment_id_0123456789/exec';
const esm = f => import(pathToFileURL(path.join(__dirname, '..', '..', 'worker', f)).href);

function makeEnv(extra) {
  return Object.assign({ GAS_API_URL: GAS_URL, GAS_API_SIGNING_SECRET: SECRET, GAS_API_KEY_ID: 'k1', APP_ENVIRONMENT: 'producao' }, extra || {});
}

/** fetch simulado do Apps Script: POST executa o doPost real e responde 302; o GET do redirecionamento devolve a saída. */
function gasFetch(world, spy) {
  const outputs = new Map();
  let seq = 0;
  const log = spy || { calls: [] };
  async function fetchImpl(url, init) {
    init = init || {};
    log.calls.push({ url: String(url), method: init.method || 'GET', body: init.body, headers: init.headers });
    if (log.fail) throw log.fail(String(url), init);
    const u = new URL(url);
    if (u.hostname === 'script.google.com' && init.method === 'POST') {
      if (log.respond) return log.respond(init);
      const text = world.context.doPost({ postData: { contents: init.body } }).getContent();
      const key = 'k' + (++seq);
      outputs.set(key, text);
      return new Response('', { status: 302, headers: { Location: 'https://script.googleusercontent.com/macros/echo?user_content_key=' + key } });
    }
    if (u.hostname === 'script.googleusercontent.com' && (init.method || 'GET') === 'GET') {
      const key = u.searchParams.get('user_content_key');
      return new Response(outputs.get(key) || '', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('inesperado', { status: 500 });
  }
  fetchImpl.log = log;
  return fetchImpl;
}

/** Navegador mínimo: jar de cookies + cabeçalhos de origem. */
function browser(handle, env, options) {
  const opts = options || {};
  const jar = new Map();
  const base = opts.origin || ORIGIN;
  function cookieHeader() { return Array.from(jar.entries()).map(([k, v]) => k + '=' + v).join('; '); }
  function absorb(response) {
    const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    list.forEach(line => {
      const first = line.split(';')[0], i = first.indexOf('=');
      const name = first.slice(0, i), value = first.slice(i + 1);
      if (/Max-Age=0/i.test(line)) jar.delete(name); else jar.set(name, value);
    });
    return list;
  }
  const state = { csrf: '', lastCookies: [] };
  async function send(pathname, init) {
    init = Object.assign({ headers: {} }, init);
    const headers = Object.assign({ Cookie: cookieHeader(), Origin: base, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': opts.ip || '203.0.113.7' }, init.headers);
    if (!headers.Cookie) delete headers.Cookie;
    const request = new Request(base + pathname, Object.assign({}, init, { headers }));
    const response = await handle(request, env);
    state.lastCookies = absorb(response);
    return response;
  }
  async function get(pathname, headers) { const r = await send(pathname, { method: 'GET', headers }); return { status: r.status, headers: r.headers, body: await r.json() }; }
  async function rpc(op, args, over) {
    over = over || {};
    const headers = Object.assign({ 'Content-Type': 'application/json' }, over.csrf === null ? {} : { 'X-CSRF-Token': over.csrf === undefined ? state.csrf : over.csrf }, over.headers || {});
    const r = await send('/api/v1/rpc/' + op, { method: over.method || 'POST', headers, body: over.raw !== undefined ? over.raw : JSON.stringify({ args }) });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch (_) { body = null; }
    if (body && body.csrfToken) state.csrf = body.csrfToken;
    return { status: r.status, headers: r.headers, body, text };
  }
  async function open(query) { const r = await get('/api/v1/bootstrap' + (query || '')); if (r.body && r.body.data && r.body.data.csrfToken) state.csrf = r.body.data.csrfToken; return r; }
  async function refresh() { const r = await get('/api/v1/session'); if (r.body && r.body.data) state.csrf = r.body.data.csrfToken; return r; }
  return { jar, state, get, rpc, open, send, cookieHeader, refresh };
}

module.exports = { loadGatewayWorld, SECRET, ORIGIN, GAS_URL, esm, makeEnv, gasFetch, browser };
