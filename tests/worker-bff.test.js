'use strict';
// Worker (BFF) ↔ Apps Script real: CSRF, cookies de sessão, isolamento, limites, falhas do backend, redirecionamento e logs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGatewayWorld, SECRET, ORIGIN, esm, makeEnv, gasFetch, browser } = require('./helpers/worker-world');
const { mailbox } = require('./helpers/auth');

const PASSWORD = 'senhasegura123';
const person = (email, extra) => Object.assign({ role: 'client', name: 'Maria Teste', email, phone: '(84) 99888-7766', birth_date: '1998-06-15',
  state: 'RN', city: 'Natal', ibge_city_code: '2408102', password: PASSWORD }, extra || {});
const lastCode = () => (/(\d{6})/.exec(mailbox[mailbox.length - 1].body) || [])[1];

async function setup(opts) {
  opts = opts || {};
  const { createRouter } = await esm('router.mjs');
  const world = loadGatewayWorld();
  const spy = { calls: [] };
  const router = createRouter({ fetch: gasFetch(world, spy), retryDelayMs: 0, limiter: opts.limiter });
  const env = makeEnv(opts.env);
  const handle = (request, e) => router.handle(request, e);
  const mk = (o) => browser(handle, env, o);
  return { world, spy, router, env, mk, handle, createRouter };
}
async function signUp(b, email) {
  await b.open();
  assert.equal((await b.rpc('apiRegister', [person(email)])).status, 200);
  const verified = await b.rpc('apiVerifyEmail', [{ email, code: lastCode() }]);
  assert.equal(verified.status, 200);
  return verified;
}
const logCapture = () => { const lines = []; const original = console.log; console.log = (...a) => lines.push(a.join(' ')); return { lines, stop: () => { console.log = original; } }; };

test('W01 rotas: health, 404 JSON para API desconhecida, 405 com Allow, cabeçalhos de segurança em toda resposta da API', async () => {
  const { mk } = await setup(); const b = mk();
  const health = await b.get('/api/v1/health');
  assert.equal(health.status, 200); assert.equal(health.body.ok, true); assert.equal(health.body.data.environment, 'producao');
  assert.ok(health.body.requestId);
  const unknown = await b.get('/api/v1/nao-existe');
  assert.equal(unknown.status, 404); assert.equal(unknown.body.ok, false); assert.equal(unknown.body.error.code, 'NOT_FOUND');
  assert.match(unknown.headers.get('content-type'), /application\/json/);
  const wrong = await b.send('/api/v1/health', { method: 'POST' });
  assert.equal(wrong.status, 405); assert.equal(wrong.headers.get('allow'), 'GET');
  const rpcGet = await b.rpc('apiLogin', [], { method: 'GET', raw: undefined }).catch(() => null);
  const rpcGet2 = await b.send('/api/v1/rpc/apiLogin', { method: 'GET' });
  assert.equal(rpcGet2.status, 405, 'nenhuma operação por GET: sem escrita por GET');
  for (const r of [health, unknown]) {
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(r.headers.get('strict-transport-security'), /max-age=/);
    assert.ok(r.headers.get('x-request-id'));
  }
});

test('W02 bootstrap: uma chamada traz a abertura do app + estado da sessão + CSRF; cookie CSRF legível, sem HttpOnly', async () => {
  const { mk, spy } = await setup(); const b = mk();
  const r = await b.open('?p=nao-existe');
  assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  assert.equal(r.body.data.page, 'client');
  assert.equal(r.body.data.boot.initialSlug, 'nao-existe');
  assert.deepEqual(r.body.data.session, { hasSession: false, hasAdminSession: false, marker: '', adminMarker: '' });
  assert.ok(r.body.data.csrfToken);
  const csrf = b.state.lastCookies.find(c => c.startsWith('__Host-csrf='));
  assert.ok(csrf && !/HttpOnly/i.test(csrf) && /Secure/.test(csrf) && /SameSite=Strict/.test(csrf) && /Path=\//.test(csrf) && !/Domain=/i.test(csrf));
  assert.equal(spy.calls.filter(c => c.method === 'POST').length, 1, 'uma única chamada ao Apps Script');
  const again = await b.open();   // com cookie válido não gera outro
  assert.equal(b.state.lastCookies.length, 0);
  assert.equal(again.body.data.csrfToken, r.body.data.csrfToken);
});

test('W03 CSRF: sem token, token errado, outra origem, cross-site e Content-Type errado são barrados ANTES do backend', async () => {
  const { mk, spy } = await setup(); const b = mk(); await b.open();
  const other = mk({ ip: '198.51.100.9' }); await other.open();   // token válido de OUTRO navegador não vale aqui
  const before = spy.calls.length;
  assert.equal((await b.rpc('apiLogin', [{}], { csrf: null })).body.error.code, 'CSRF_INVALID');
  assert.equal((await b.rpc('apiLogin', [{}], { csrf: 'abc.def' })).status, 403);
  assert.equal((await b.rpc('apiLogin', [{}], { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await b.rpc('apiLogin', [{}], { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await b.rpc('apiLogin', [{}], { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  assert.equal((await b.rpc('apiLogin', [{}], { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  const csrfOnly = b.state.csrf;
  assert.equal((await b.rpc('apiLogin', [{}], { csrf: other.state.csrf })).status, 403);
  assert.equal(spy.calls.length, before, 'nenhuma chamada ao Apps Script para pedidos barrados');
  assert.ok(csrfOnly);
});

test('W04 cadastro → verificação → sessão em cookie HttpOnly; token nunca chega ao JavaScript; CSRF rotaciona; logout limpa', async () => {
  const { mk } = await setup(); const b = mk();
  const v = await signUp(b, 'maria@example.com');
  assert.match(v.body.data.authToken, /^@cookie\.[0-9a-f]{8}$/);
  assert.equal(v.body.session.hasSession, true);
  const setCookie = b.state.lastCookies;
  const sid = setCookie.find(c => c.startsWith('__Host-sid='));
  assert.ok(sid && /HttpOnly/.test(sid) && /Secure/.test(sid) && /SameSite=Lax/.test(sid) && /Path=\//.test(sid) && !/Domain=/i.test(sid), sid);
  const token = sid.split(';')[0].split('=')[1];
  assert.ok(token.length > 20);
  assert.equal(v.text.includes(token), false, 'o token real não aparece no corpo');
  assert.ok(setCookie.some(c => c.startsWith('__Host-csrf=')), 'novo CSRF após mudar de sessão');
  const boot = await b.rpc('apiGetSessionBoot', ['TOKEN-FALSO-DO-CLIENTE', null, null]);
  assert.equal(boot.status, 200); assert.ok(boot.body.data.user, 'usa o cookie, ignora o argumento do cliente');
  assert.equal(boot.text.includes(token), false);
  const out = await b.rpc('apiLogout', ['qualquer']);
  assert.equal(out.status, 200);
  assert.equal(b.jar.has('__Host-sid'), false, 'cookie de sessão apagado');
  const after = await b.rpc('apiGetSessionBoot', [null, null, null]);
  assert.equal(after.body.data.user || null, null);
});

test('W05 isolamento: token de outra conta enviado pelo cliente é ignorado; sem cookie a operação é anônima', async () => {
  const { mk } = await setup();
  const victim = mk(); await signUp(victim, 'vitima@example.com');
  const victimToken = victim.jar.get('__Host-sid');
  const attacker = mk({ ip: '198.51.100.20' }); await attacker.open();
  const r = await attacker.rpc('apiGetSessionBoot', [victimToken, null, null]);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.user || null, null, 'o token informado pelo cliente nunca é usado');
  const forged = attacker.send('/api/v1/rpc/apiGetSessionBoot', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': attacker.state.csrf, Cookie: '__Host-sid=' + victimToken + '; __Host-csrf=' + attacker.jar.get('__Host-csrf') }, body: JSON.stringify({ args: [] }) });
  const f = await forged;
  assert.equal(f.status, 403, 'cookie roubado sem o CSRF amarrado à sessão não passa (token CSRF é por sessão)');
});

test('W06 troca de conta e várias abas: o CSRF antigo é recusado, o novo vale; a aba antiga se recupera sem perder dados', async () => {
  const { mk } = await setup(); const b = mk();
  await signUp(b, 'a1@example.com');
  const staleCsrf = b.state.csrf;
  await b.rpc('apiLogout', [null]);
  assert.equal((await b.rpc('apiGetSessionBoot', [null, null, null], { csrf: staleCsrf })).status, 403, 'token da sessão anterior');
  const refreshed = await b.get('/api/v1/session');
  assert.equal(refreshed.body.data.session.hasSession, false);
  const retry = await b.rpc('apiGetSessionBoot', [null, null, null], { csrf: refreshed.body.data.csrfToken });
  assert.equal(retry.status, 200);
  const login = await b.rpc('apiLogin', [{ email: 'a1@example.com', password: PASSWORD }], { csrf: refreshed.body.data.csrfToken });
  assert.equal(login.status, 200); assert.match(login.body.data.authToken, /^@cookie\./);
  assert.ok(login.body.csrfToken && login.body.csrfToken !== refreshed.body.data.csrfToken);
});

test('W07 sessão inválida/expirada: backend responde UNAUTHORIZED → HTTP 401 e cookies de sessão são limpos', async () => {
  const { mk } = await setup(); const b = mk(); await b.open();
  b.jar.set('__Host-sid', 'usr_inexistente.assinatura-invalida');
  const csrfNow = await b.get('/api/v1/session'); b.state.csrf = csrfNow.body.data.csrfToken;
  const r = await b.rpc('apiGetMyActiveAppointment', []);
  assert.equal(r.status, 401); assert.equal(r.body.error.code, 'UNAUTHORIZED');
  assert.equal(b.jar.has('__Host-sid'), false);
  assert.ok(r.body.csrfToken, 'novo CSRF entregue junto');
});

test('W08 falhas do backend: escrita nunca é reenviada; leitura segura tem 1 nova tentativa; tempo esgotado, HTML e rejeição do gateway são tratados', async () => {
  const { mk, spy } = await setup(); const b = mk(); await b.open();
  spy.calls.length = 0; spy.fail = () => Object.assign(new Error('rede'), { name: 'TypeError' });
  const write = await b.rpc('apiLogin', [{ email: 'a@b.co', password: 'x' }]);
  assert.equal(write.status, 502); assert.equal(write.body.error.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(spy.calls.length, 1, 'escrita de resultado incerto não é repetida');
  spy.calls.length = 0;
  const read = await b.rpc('apiGetSessionBoot', [null, null, null]);
  assert.equal(read.status, 502); assert.equal(spy.calls.length, 2, 'leitura: 1 + 1 nova tentativa');
  assert.equal(read.headers.get('retry-after'), '5');
  spy.fail = () => Object.assign(new Error('t'), { name: 'TimeoutError' });
  assert.equal((await b.rpc('apiLogin', [{}])).body.error.code, 'UPSTREAM_TIMEOUT');
  spy.fail = null;
  spy.respond = () => new Response('<html>Quota exceeded</html>', { status: 200 });
  const html = await b.rpc('apiLogin', [{}]);
  assert.equal(html.status, 502); assert.equal(html.body.error.code, 'UPSTREAM_INVALID_RESPONSE');
  assert.equal(html.text.includes('Quota'), false, 'conteúdo do upstream não vaza');
  spy.respond = () => new Response('{"ok":false,"error":{"code":"INVALID_SIGNATURE","message":"x"}}', { status: 200 });
  const rej = await b.rpc('apiLogin', [{}]);
  assert.equal(rej.body.error.code, 'UPSTREAM_REJECTED'); assert.equal(rej.text.includes('INVALID_SIGNATURE'), false);
  spy.respond = () => new Response('', { status: 503 });
  assert.equal((await b.rpc('apiLogin', [{}])).body.error.code, 'UPSTREAM_UNAVAILABLE');
});

test('W09 redirecionamento: só script.googleusercontent.com, via GET sem corpo/cookies; destino estranho é recusado sem ser chamado', async () => {
  const { mk, spy } = await setup(); const b = mk(); await b.open();
  const login = await b.rpc('apiLogin', [{ email: 'a@b.co', password: 'x' }]);
  assert.equal(login.body.error.code, 'INVALID_CREDENTIALS');
  const hop = spy.calls.filter(c => c.url.includes('googleusercontent'));
  assert.ok(hop.length >= 1 && hop.every(h => h.method === 'GET' && !h.body && !h.headers));
  assert.equal(spy.calls.some(c => c.headers && (c.headers.Cookie || c.headers.cookie)), false, 'cookie do navegador nunca vai ao Apps Script');
  spy.calls.length = 0;
  for (const location of ['https://evil.example/x', 'http://script.googleusercontent.com/x', 'https://script.googleusercontent.com.evil.example/x', 'https://user:pw@script.googleusercontent.com/x']) {
    spy.respond = () => new Response('', { status: 302, headers: { Location: location } });
    const r = await b.rpc('apiLogin', [{}]);
    assert.equal(r.status, 502, location);
  }
  assert.equal(spy.calls.every(c => c.url.startsWith('https://script.google.com/')), true, 'nenhum host estranho foi contatado');
});

test('W10 limites: payload, quantidade de argumentos, operação desconhecida e nomes especiais', async () => {
  const { mk, spy } = await setup(); const b = mk(); await b.open(); spy.calls.length = 0;
  assert.equal((await b.rpc('apiLogin', null, { raw: JSON.stringify({ args: [{ x: 'a'.repeat(120000) }] }) })).status, 413);
  const photo = 'data:image/jpeg;base64,' + 'A'.repeat(140000);
  assert.equal((await b.rpc('apiUpdateProfile', null, { raw: JSON.stringify({ args: [null, { photo_data: 'A'.repeat(250000) }] }) })).status, 413);
  assert.equal((await b.rpc('apiLogin', null, { raw: 'nao json' })).status, 400);
  assert.equal((await b.rpc('apiLogin', null, { raw: '{"args":"x"}' })).status, 400);
  assert.equal((await b.rpc('apiLogin', [1, 2, 3])).status, 400, 'apiLogin aceita 1 argumento');
  for (const op of ['apiNaoExiste', 'constructor', '__proto__', 'hasOwnProperty', 'toString', 'executeApi_']) {
    const r = await b.rpc(op, []);
    assert.ok([404].includes(r.status), op + ' → ' + r.status);
  }
  assert.equal(spy.calls.length, 0, 'nada disso chegou ao Apps Script');
  assert.notEqual((await b.rpc('apiUpdateProfile', null, { raw: JSON.stringify({ args: [null, { photo_data: photo }] }) })).status, 413, 'a foto de perfil cabe no limite próprio da operação');
});

test('W11 limitação de taxa: auth 10/min por origem → 429 com Retry-After; leituras têm teto maior; outra origem não é afetada', async () => {
  const { mk } = await setup(); const b = mk(); await b.open();
  let last;
  for (let i = 0; i < 11; i++) last = await b.rpc('apiLogin', [{ email: 'x' + i + '@y.co', password: 'x' }]);
  assert.equal(last.status, 429); assert.equal(last.body.error.code, 'RATE_LIMIT'); assert.ok(Number(last.headers.get('retry-after')) >= 1);
  const other = mk({ ip: '198.51.100.99' }); await other.open();
  assert.equal((await other.rpc('apiLogin', [{ email: 'z@y.co', password: 'x' }])).status, 401);
  for (let i = 0; i < 20; i++) assert.equal((await other.rpc('apiGetSessionBoot', [null, null, null])).status, 200);
});

test('W12 logs: estruturados, com request id, operação, resultado e duração — sem argumentos, e-mails, senhas, tokens ou cookies', async () => {
  const { mk } = await setup(); const b = mk();
  const cap = logCapture();
  try {
    await signUp(b, 'privada@example.com');
    await b.rpc('apiLogin', [{ email: 'privada@example.com', password: PASSWORD }]);
  } finally { cap.stop(); }
  const text = cap.lines.join('\n');
  assert.ok(cap.lines.some(l => /"event":"api"/.test(l) && /"op":"apiLogin"/.test(l) && /"rid":"/.test(l) && /"ms":\d+/.test(l)));
  for (const secret of ['privada@example.com', PASSWORD, b.jar.get('__Host-sid'), b.jar.get('__Host-csrf'), SECRET, 'Maria Teste']) assert.equal(text.includes(secret), false, 'vazou: ' + String(secret).slice(0, 12));
});

test('W13 configuração: segredo/URL ausentes ou fora do padrão → CONFIG_ERROR genérico, sem chamar o backend', async () => {
  const cases = [{ GAS_API_URL: '' }, { GAS_API_URL: 'http://script.google.com/macros/s/AKfycbx_test_deployment_id_0123456789/exec' },
    { GAS_API_URL: 'https://evil.example/macros/s/AKfycbx_test_deployment_id_0123456789/exec' }, { GAS_API_URL: 'https://script.google.com/macros/s/x/exec?y=1' },
    { GAS_API_KEY_ID: '' }, { APP_ENVIRONMENT: '' }];
  for (const env of cases) {
    const { mk, spy } = await setup({ env }); const b = mk(); await b.refresh();
    const r = await b.rpc('apiLogin', [{}]);
    assert.equal(r.status, 500, JSON.stringify(env)); assert.equal(r.body.error.code, 'CONFIG_ERROR');
    assert.equal(r.text.includes('GAS_API'), false); assert.equal(spy.calls.length, 0);
  }
  const { createRouter } = await esm('router.mjs');
  const noSecret = createRouter({ fetch: async () => { throw new Error('não deveria chamar'); } });
  const b2 = browser((rq, e) => noSecret.handle(rq, e), makeEnv({ GAS_API_SIGNING_SECRET: '' }));
  const boot = await b2.get('/api/v1/bootstrap');
  assert.ok(boot.status >= 500 || boot.body.ok === false);
});

test('W14 vetor de teste: WebCrypto do Worker produz a mesma assinatura do Apps Script (interoperabilidade byte a byte)', async () => {
  const { canonicalString, hmacHex } = await esm('security.mjs');
  const crypto = require('node:crypto');
  const a = '[{"p":"joao"}]';
  const canonical = await canonicalString({ env: 'producao', kid: 'k1', op: 'apiGetBootstrap', ts: 1700000000000, nonce: 'AAAAAAAAAAAAAAAAAAAAAAAA', rid: 'req_12345678', argsText: a });
  const expected = crypto.createHmac('sha256', 'segredo-de-teste-com-mais-de-32-caracteres!!').update(canonical).digest('hex');
  assert.equal(await hmacHex('segredo-de-teste-com-mais-de-32-caracteres!!', canonical), expected);
  const w = loadGatewayWorld();
  assert.equal(w.run(`ApiGateway.canonical('producao','k1','apiGetBootstrap',1700000000000,'AAAAAAAAAAAAAAAAAAAAAAAA','req_12345678',${JSON.stringify(a)})`), canonical);
});

test('W15 admin: cookie próprio (HttpOnly, SameSite=Strict, vida = absolute_hours), token nunca no corpo; expiração limpa o cookie', async () => {
  const { createRouter } = await esm('router.mjs');
  const spy = { calls: [] };
  const answers = [];
  const fakeFetch = async (url, init) => {
    spy.calls.push({ url, init });
    const next = answers.shift();
    return new Response(JSON.stringify(next), { status: 200 });
  };
  const router = createRouter({ fetch: fakeFetch, retryDelayMs: 0 });
  const env = makeEnv(); const b = browser((rq, e) => router.handle(rq, e), env); await b.refresh();
  answers.push({ ok: true, data: { admin_token: 'ADMIN-TOKEN-SECRETO-0123456789', idle_minutes: 15, absolute_hours: 2 }, correlation_id: 'c1' });
  const r = await b.rpc('apiAdminLogin', ['tok', '123456']);
  assert.equal(r.status, 200); assert.match(r.body.data.admin_token, /^@cookie\.[0-9a-f]{8}$/); assert.equal(r.text.includes('ADMIN-TOKEN-SECRETO'), false);
  const c = b.state.lastCookies.find(x => x.startsWith('__Host-asid='));
  assert.ok(/HttpOnly/.test(c) && /SameSite=Strict/.test(c) && /Max-Age=7200/.test(c) && /Secure/.test(c), c);
  const sent = JSON.parse(JSON.parse(spy.calls[0].init.body).a);
  assert.deepEqual(sent, ['', '123456'], 'argumento de sessão vem do cookie (ausente), nunca do cliente');
  answers.push({ ok: true, data: { done: true }, correlation_id: 'c2' });
  await b.rpc('apiAdminSettings', ['lixo-do-cliente']);
  const payload = JSON.parse(JSON.parse(spy.calls[1].init.body).a);
  assert.equal(payload[payload.length - 1], 'ADMIN-TOKEN-SECRETO-0123456789', 'o token do cookie é injetado na posição administrativa');
  answers.push({ ok: false, error: { code: 'ADMIN_SESSION_EXPIRED', message: 'Sessão administrativa expirada.', correlation_id: 'c3' } });
  const exp = await b.rpc('apiAdminSettings', []);
  assert.equal(exp.status, 401); assert.equal(b.jar.has('__Host-asid'), false);
});

test('W16 desenvolvimento local em http://localhost: cookies sem prefixo __Host- e sem Secure (nunca assim em HTTPS)', async () => {
  const { createRouter } = await esm('router.mjs');
  const world = loadGatewayWorld();
  const router = createRouter({ fetch: gasFetch(world), retryDelayMs: 0 });
  const b = browser((rq, e) => router.handle(rq, e), makeEnv(), { origin: 'http://localhost:8787' });
  await b.open();
  const c = b.state.lastCookies.find(x => x.startsWith('csrf='));
  assert.ok(c && !/Secure/.test(c) && !/__Host-/.test(c), c);
  assert.equal(b.state.lastCookies.some(x => x.startsWith('__Host-')), false);
});

test('W17 index.mjs: /api* vai ao roteador (JSON), o resto ao binding ASSETS; API desconhecida nunca devolve HTML do app', async () => {
  const worker = (await esm('index.mjs')).default;
  const env = makeEnv({ ASSETS: { fetch: async req => new Response('<html>app</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }) } });
  const api = await worker.fetch(new Request(ORIGIN + '/api/v1/inexistente'), env);
  assert.equal(api.status, 404); assert.match(api.headers.get('content-type'), /json/); assert.equal((await api.json()).ok, false);
  const root = await worker.fetch(new Request(ORIGIN + '/api'), env);
  assert.equal(root.status, 404); assert.match(root.headers.get('content-type'), /json/);
  const page = await worker.fetch(new Request(ORIGIN + '/perfil', { headers: { 'Sec-Fetch-Mode': 'navigate' } }), env);
  assert.match(await page.text(), /app/);
  const nav = await worker.fetch(new Request(ORIGIN + '/qualquer', { headers: { 'Sec-Fetch-Mode': 'navigate' } }), env);
  assert.match(await nav.text(), /app/, 'navegação desconhecida → index.html (SPA)');
  const missing = await worker.fetch(new Request(ORIGIN + '/assets/inexistente.js', { headers: { 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script' } }), env);
  assert.equal(missing.status, 404); assert.doesNotMatch(missing.headers.get('content-type'), /html/); assert.equal(missing.headers.get('x-content-type-options'), 'nosniff');
  const noAssets = await worker.fetch(new Request(ORIGIN + '/qualquer', { headers: { 'Sec-Fetch-Mode': 'navigate' } }), makeEnv());
  assert.equal(noAssets.status, 404);
});

test('W-timing: bootstrap e operações devolvem Server-Timing do tempo no Apps Script (sem dados pessoais) e o request ID correlacionável', async () => {
  const { mk } = await setup(); const b = mk();
  const boot = await b.open();
  assert.match(boot.headers.get('server-timing'), /^upstream;desc="Apps Script";dur=\d+$/);
  assert.ok(boot.headers.get('x-request-id'));
  const call = await b.rpc('apiGetSessionBoot', ['', '', '']);
  assert.match(call.headers.get('server-timing'), /^upstream;desc="Apps Script";dur=\d+$/);
  assert.equal(call.headers.get('x-request-id'), call.body.requestId);
  assert.equal(/@|senha|cookie/i.test(call.headers.get('server-timing')), false);
});
