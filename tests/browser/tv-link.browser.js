const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const fx = require('./tv-fixtures');
const {KEY, board, person, clock, dash} = fx;

/** Credencial no fragmento (#tv=) e limite de requisições da Tela de TV.
 *  Simulado em Chrome headless com um stub de google.script.url.getLocation: NÃO prova o comportamento do iframe real do Apps Script
 *  (pendente de homologação — ver docs/TESTES.md). */
const skip = unavailableReason() || false;
const OTHER = 'a'.repeat(128), THIRD = 'b'.repeat(128);
const controls = () => { Math.random = () => 0.5; };
// init roda no navegador (serializado): vira texto
const withInit = (...parts) => parts.filter(Boolean).map(p => (typeof p === 'function' ? '(' + p + ')();' : p)).join('\n');
const apiHash = hash => 'window.google.script.url.getLocation = function (cb) { cb({hash: ' + JSON.stringify(hash) + ', parameter: {}}); };';
const noApi = 'delete window.google.script.url;';
const blockLocal = "Object.defineProperty(window, 'localStorage', {get() { throw new DOMException('Access is denied', 'SecurityError'); }, configurable: true});";
const blockBoth = blockLocal + "Object.defineProperty(window, 'sessionStorage', {get() { throw new DOMException('Access is denied', 'SecurityError'); }, configurable: true});";

async function openTv({handler, local = {}, init = '', hash = '', clk = false, slug = 'rafael', wait = true} = {}) {
  clock.reset();
  const app = await open({template: 'TvIndex', variables: {slugJson: JSON.stringify(slug)}, theme: 'dark', viewport: {width: 1280, height: 720}, clock: clk, local, hash,
    init: withInit(controls, init), rpc: async (name, args) => name === 'apiGetTvDashboardData' ? (handler ? handler(args) : dash(board({current: person('08:40', '09:20', 'Lucas S.')}))) : ok(null)});
  if (wait) await app.page.waitForSelector('.tv-main:not([hidden]), .tv-notice:not([hidden])', {timeout: 6000});
  return app;
}
const keysSent = app => app.calls.filter(c => c.name === 'apiGetTvDashboardData').map(c => c.args[1]);
const text = page => page.locator('#tv').innerText();

test('fragmento: primeiro acesso sem localStorage lê #tv= via google.script.url.getLocation, guarda e limpa o endereço', {skip}, async () => {
  const app = await openTv({init: apiHash('#tv=' + KEY)});
  try {
    const {page} = app;
    assert.match(await text(page), /Lucas S\./);
    assert.equal(keysSent(app)[0], KEY);
    assert.equal(await page.evaluate(() => localStorage.getItem('agenda_tv_rafael')), KEY, 'guardada neste aparelho');
    assert.equal((await page.evaluate(() => window.__TV_DIAG__())).keySource, 'link');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('fragmento: o link recebido vence a credencial guardada e a substitui (conflito guardada × nova)', {skip}, async () => {
  const app = await openTv({init: apiHash('tv=' + OTHER), local: {agenda_tv_rafael: KEY}});
  try {
    assert.equal(keysSent(app)[0], OTHER, 'usa o fragmento, nunca a guardada');
    assert.equal(await app.page.evaluate(() => localStorage.getItem('agenda_tv_rafael')), OTHER);
  } finally { await app.close(); }
});

test('fragmento: atualizar a página (sem fragmento) reutiliza a credencial guardada', {skip}, async () => {
  const app = await openTv({init: apiHash('#tv=' + KEY)});
  try {
    const {page} = app;
    await page.addInitScript(apiHash('')); // após a limpeza do endereço o Apps Script entrega hash vazio
    await page.reload(); await page.waitForSelector('.tv-main:not([hidden])', {timeout: 6000});
    assert.equal(keysSent(app).at(-1), KEY);
    assert.equal((await page.evaluate(() => window.__TV_DIAG__())).keySource, 'stored');
  } finally { await app.close(); }
});

test('fragmento: navegador de Smart TV sem google.script.url usa location.hash', {skip}, async () => {
  const app = await openTv({init: noApi, hash: '#tv=' + KEY});
  try {
    assert.equal(keysSent(app)[0], KEY);
    assert.match(await text(app.page), /Lucas S\./);
    assert.equal(await app.page.evaluate(() => location.hash), '', 'fragmento removido do endereço depois de guardado');
  } finally { await app.close(); }
});

test('fragmento: getLocation que nunca responde não trava — segue após 4 s com a credencial guardada', {skip}, async () => {
  const app = await openTv({clk: true, wait: false, init: 'window.google.script.url.getLocation = function () {};', local: {agenda_tv_rafael: KEY}});
  try {
    const {page} = app;
    await page.clock.runFor(3500); assert.equal(keysSent(app).length, 0, 'ainda esperando a resposta');
    await page.clock.runFor(1000); await page.waitForTimeout(100);
    assert.equal(keysSent(app)[0], KEY);
  } finally { await app.close(); }
});

test('fragmento: localStorage indisponível → sessionStorage; sem nenhum armazenamento o fragmento fica no endereço e a atualização continua funcionando', {skip}, async () => {
  const a = await openTv({init: blockLocal, hash: '#tv=' + KEY});
  try {
    assert.equal(keysSent(a)[0], KEY);
    assert.equal(await a.page.evaluate(() => sessionStorage.getItem('agenda_tv_rafael')), KEY, 'plano B: sessionStorage');
    assert.equal(await a.page.evaluate(() => location.hash), '');
  } finally { await a.close(); }
  const b = await openTv({init: noApi + blockBoth, hash: '#tv=' + KEY});
  try {
    assert.match(await text(b.page), /Lucas S\./, 'funciona sem armazenar nada');
    assert.equal(await b.page.evaluate(() => location.hash), '#tv=' + KEY, 'sem onde guardar, o fragmento é mantido para sobreviver à atualização');
    await b.page.reload(); await b.page.waitForSelector('.tv-main:not([hidden])', {timeout: 6000});
    assert.equal(keysSent(b).at(-1), KEY);
  } finally { await b.close(); }
});

test('fragmento: link malformado mostra aviso, não consulta o servidor e NÃO volta à credencial antiga', {skip}, async () => {
  for (const bad of ['#tv=abc', '#tv=' + 'Z'.repeat(128), '#tv=' + KEY + 'f']) {
    const app = await openTv({init: apiHash(bad), local: {agenda_tv_rafael: KEY}});
    try {
      assert.equal(app.calls.filter(c => c.name === 'apiGetTvDashboardData').length, 0, bad.slice(0, 12));
      assert.match(await text(app.page), /Peça um novo link|indispon/i);
      assert.equal((await app.page.evaluate(() => window.__TV_DIAG__())).keySource, 'invalid');
      assert.equal(await app.page.evaluate(() => localStorage.getItem('agenda_tv_rafael')), KEY, 'a guardada não é apagada nem usada');
    } finally { await app.close(); }
  }
});

test('fragmento: sem fragmento e sem credencial guardada pede um novo link e não consulta o servidor', {skip}, async () => {
  const app = await openTv({});
  try { assert.match(await text(app.page), /Peça um novo link/); assert.equal(app.calls.length, 0); assert.equal((await app.page.evaluate(() => window.__TV_DIAG__())).keySource, 'none'); } finally { await app.close(); }
});

test('fragmento: credencial recusada pelo servidor (revogada/inválida) apaga a guardada e para tudo', {skip}, async () => {
  const app = await openTv({init: apiHash('#tv=' + OTHER), handler: () => ({ok: false, error: {code: 'FORBIDDEN', message: 'Chave inválida'}})});
  try {
    const {page} = app;
    assert.match(await text(page), /Acesso à TV indisponível/);
    assert.equal(await page.evaluate(() => localStorage.getItem('agenda_tv_rafael')), null);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('agenda_tv_rafael')), null);
    assert.equal((await page.evaluate(() => window.__TV_DIAG__())).timers, 0);
  } finally { await app.close(); }
});

test('fragmento: trocar de profissional remove as credenciais dos outros profissionais deste aparelho', {skip}, async () => {
  const app = await openTv({slug: 'carla', init: apiHash('#tv=' + THIRD), local: {agenda_tv_rafael: KEY, agenda_tv_joao: OTHER, unrelated: 'x'}});
  try {
    const left = await app.page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('agenda_tv_') || k === 'unrelated').sort());
    assert.deepEqual(left, ['agenda_tv_carla', 'unrelated']);
  } finally { await app.close(); }
});

test('fragmento: a chave nunca aparece no diagnóstico, no console, na tela nem em mensagens de erro', {skip}, async () => {
  const logs = [];
  const app = await openTv({init: apiHash('#tv=' + KEY), handler: () => ({ok: false, error: {code: 'INTERNAL', message: 'falha'}}), wait: false});
  app.page.on('console', m => logs.push(m.text()));
  try {
    const {page} = app;
    await page.waitForSelector('.tv-notice:not([hidden]), #tv-sync', {timeout: 6000}); await page.waitForTimeout(300);
    const diag = JSON.stringify(await page.evaluate(() => window.__TV_DIAG__()));
    assert.ok(!diag.includes(KEY.slice(0, 16)), 'diagnóstico');
    assert.ok(!(await page.content()).includes(KEY.slice(0, 16)), 'DOM');
    assert.ok(!logs.concat(app.errors).join('\n').includes(KEY.slice(0, 16)), 'console');
    assert.ok(!(await page.evaluate(() => location.href)).includes(KEY.slice(0, 16)), 'endereço');
  } finally { await app.close(); }
});

/* ---------------------------------- limite de requisições ---------------------------------- */
async function advance(page, ms) { for (let left = ms; left > 0;) { const step = Math.min(10000, left); clock.now += step; await page.clock.runFor(step); await page.waitForTimeout(15); left -= step; } }

test('limite: RATE_LIMIT/BUSY espera uma janela inteira (≥ 54 s), cresce com as falhas, não duplica timers e se recupera sozinho', {skip}, async () => {
  let mode = 'limited', code = 'RATE_LIMIT';
  const app = await openTv({clk: true, init: apiHash('#tv=' + KEY), handler: () => mode === 'limited' ? ({ok: false, error: {code, message: 'Muitas consultas. Aguarde um instante.'}}) : dash(board({current: person('08:40', '09:20', 'Lucas S.')})), wait: false});
  try {
    const {page} = app;
    await page.waitForSelector('#tv-sync', {timeout: 6000}); await page.waitForTimeout(100);
    const n = () => app.calls.filter(c => c.name === 'apiGetTvDashboardData').length;
    assert.equal(n(), 1);
    await advance(page, 50000); assert.equal(n(), 1, 'nenhuma nova tentativa antes de ~54 s (jitter −10% do mínimo de 60 s)');
    await advance(page, 20000); assert.equal(n(), 2, 'tenta de novo após a janela');
    assert.equal((await page.evaluate(() => window.__TV_DIAG__())).limited, true);
    code = 'BUSY';
    await advance(page, 5 * 60000); assert.ok(n() <= 2 + 6, 'backoff progressivo: no máximo 1 tentativa por minuto (' + n() + ')');
    const d = await page.evaluate(() => window.__TV_DIAG__()); assert.ok(d.timers <= 4 && d.inflight === false, 'sem timers duplicados: ' + JSON.stringify(d));
    mode = 'ok'; await advance(page, 5 * 60000);
    assert.match(await text(page), /Lucas S\./, 'recupera sozinho');
    assert.equal((await page.evaluate(() => window.__TV_DIAG__())).limited, false);
    assert.equal(await page.evaluate(() => localStorage.getItem('agenda_tv_rafael')), KEY, 'limite nunca apaga a credencial');
  } finally { await app.close(); }
});
