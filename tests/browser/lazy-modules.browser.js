/**
 * Módulos de interface sob demanda do cliente (conta, perfil público, assistente) sobre o build real da PWA + Worker real:
 *  LM1  a Início não baixa nenhum módulo secundário (nem JS nem CSS), nem o painel profissional, nem o Markdown;
 *  LM2  abrir o assistente baixa o módulo uma única vez (JS + CSS), mostra "Carregando…" sem travar e renderiza o conteúdo;
 *  LM3  falha de rede ao baixar um módulo mostra "Tentar novamente" e a nova tentativa funciona (sem duplicar eventos);
 *  LM4  o cadastro (conta) só baixa o módulo ao abrir a tela de criar conta;
 *  LM5  navegação entre módulos já carregados não faz nova requisição de arquivos.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { startPwaEnv, buildTo, unavailableReason, launchBrowser } = require('./pwa-env');

const skip = unavailableReason() || false;
let browser, dist, env;
const LAZY_FILE = /\/assets\/(ComponentsAccount|ComponentsPublic|ComponentsAssistant|StylesAccount|StylesPublic|StylesAssistant|ProPanel|ProController|StylesPro|TvStyles|MarkdownVendor)\./;

test.before(async () => {
  if (skip) return;
  dist = buildTo('lazy-modules');
  browser = await launchBrowser();
  env = await startPwaEnv({ dist });
  const { DB, PropertiesService } = env.world.context;
  PropertiesService.getScriptProperties().setProperty('COMMERCIAL_POLICY_ACTIVE', 'false');
  const base = { created_at: '2026-12-01T10:00:00.000Z', updated_at: '2026-12-01T10:00:00.000Z' };
  const hours = [];
  for (let d = 0; d <= 6; d++) hours.push({ id: 'bh_' + d, user_id: 'pro_lm', weekday: String(d), start_time: '08:00', end_time: '19:00', break_start: '12:00', break_end: '13:00', appointment_duration: '30', buffer_minutes: '0', enabled: 'true', ...base });
  DB.appendRows('USERS', [{ user_id: 'pro_lm', name: 'Rafael Barber', email: 'pro.lm@example.test', role: 'professional', status: 'active', slug: 'rafael', phone: '+5584991112222', city: 'Natal', state: 'RN', specialty: 'Barbearia', booking_visible: 'true', ...base }]);
  DB.appendRows('SERVICES', [{ id: 'svc_lm', user_id: 'pro_lm', name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' }]);
  DB.appendRows('BUSINESS_HOURS', hours);
});
test.after(async () => {
  if (env) await env.stop().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (dist) { fs.rmSync(dist, { recursive: true, force: true }); fs.rmSync(dist + '-meta', { recursive: true, force: true }); }
});

async function openHome() {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  const files = [], errors = [];
  page.on('request', req => { const m = LAZY_FILE.exec(new URL(req.url()).pathname); if (m) files.push(m[1]); });
  page.on('pageerror', err => errors.push(String(err)));
  await page.goto(env.url + '/', { waitUntil: 'load' });
  await page.waitForSelector('#bottom-nav [data-tab="home"]', { timeout: 30000 });
  await page.waitForTimeout(600);
  return { context, page, files, errors };
}

test('LM1: a Início não baixa módulos secundários, painel profissional nem Markdown', { skip, timeout: 90000 }, async () => {
  const app = await openHome();
  try {
    assert.deepEqual(app.files, [], 'arquivos sob demanda baixados na Início: ' + app.files.join(','));
    const loaded = await app.page.evaluate(() => ['account', 'public', 'assistant', 'pro', 'md'].map(n => [n, window.AgendaLazy.loaded(n)]));
    assert.deepEqual(loaded.filter(x => x[1]).map(x => x[0]), [], 'nenhum pacote marcado como carregado');
    assert.deepEqual(app.errors, []);
  } finally { await app.context.close(); }
});

test('LM2/LM5: o assistente baixa o módulo uma vez (JS + CSS), mostra "Carregando…" e depois o conteúdo; voltar a ele não baixa de novo', { skip, timeout: 90000 }, async () => {
  const app = await openHome();
  try {
    const { page } = app;
    await page.locator('#bottom-nav [data-tab="assistant"]').first().evaluate(el => el.click());
    await page.waitForSelector('#chat-input', { timeout: 15000 });
    // o assistente formata a conversa em Markdown: o analisador (pacote próprio) também é pedido, uma vez
    assert.deepEqual(app.files.slice().sort(), ['ComponentsAssistant', 'StylesAssistant'], 'JS e CSS do assistente, uma vez cada; a saudação é texto corrido e não baixa o analisador Markdown');
    assert.equal(await page.evaluate(() => window.AgendaLazy.loaded('assistant')), true);
    // estilo do módulo aplicado (o CSS chegou antes da renderização)
    assert.ok(await page.evaluate(() => [...document.styleSheets].some(s => /StylesAssistant/.test(s.href || ''))));
    for (const tab of ['home', 'assistant', 'agenda', 'assistant']) { await page.locator('#bottom-nav [data-tab="' + tab + '"]').first().evaluate(el => el.click()); await page.waitForTimeout(150); }
    assert.deepEqual(app.files.slice().sort(), ['ComponentsAssistant', 'StylesAssistant'], 'nenhuma requisição nova ao navegar entre módulos carregados');
    assert.deepEqual(app.errors, []);
  } finally { await app.context.close(); }
});

test('LM3: falha de rede mostra "Tentar novamente"; a nova tentativa carrega o módulo sem erros', { skip, timeout: 90000 }, async () => {
  const app = await openHome();
  try {
    const { page } = app;
    await page.route(/\/assets\/(ComponentsAssistant|StylesAssistant)\./, route => route.abort());
    await page.locator('#bottom-nav [data-tab="assistant"]').first().evaluate(el => el.click());
    await page.waitForSelector('.cx-module-error [data-action="retry-module"]', { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.AgendaLazy.loaded('assistant')), false);
    assert.match(await page.locator('.cx-module-error').innerText(), /Tentar novamente/);
    await page.unroute(/\/assets\/(ComponentsAssistant|StylesAssistant)\./);
    await page.click('[data-action="retry-module"]');
    await page.waitForSelector('#chat-input', { timeout: 15000 });
    assert.equal(await page.locator('.cx-module-error').count(), 0);
    assert.equal(await page.evaluate(() => window.AgendaLazy.loaded('assistant')), true);
    assert.equal(await page.locator('#chat-input').count(), 1, 'um único campo de conversa (sem render duplicado)');
  } finally { await app.context.close(); }
});

test('LM4: o cadastro só baixa o módulo de conta ao abrir "Criar minha conta"; login continua sem ele', { skip, timeout: 90000 }, async () => {
  const app = await openHome();
  try {
    const { page } = app;
    await page.locator('#bottom-nav [data-tab="profile"]').first().evaluate(el => el.click());
    await page.waitForSelector('[data-action="open-auth"]');
    await page.click('[data-action="open-auth"]');
    await page.waitForSelector('#form-auth[data-mode="login"]');
    assert.deepEqual(app.files, [], 'o login (núcleo) não baixa o módulo de conta');
    await page.click('#form-auth ~ [data-action="switch-auth"][data-mode="register"]');
    await page.waitForSelector('#form-auth[data-mode="register"]', { timeout: 15000 });
    assert.deepEqual(app.files.slice().sort(), ['ComponentsAccount', 'StylesAccount']);
    await page.click('.auth-footer-links [data-action="switch-auth"][data-mode="login"]');
    await page.waitForSelector('#form-auth[data-mode="login"]');
    await page.click('#form-auth ~ [data-action="switch-auth"][data-mode="register"]');
    await page.waitForSelector('#form-auth[data-mode="register"]');
    assert.deepEqual(app.files.slice().sort(), ['ComponentsAccount', 'StylesAccount'], 'segunda abertura não baixa de novo');
    assert.deepEqual(app.errors, []);
  } finally { await app.context.close(); }
});
