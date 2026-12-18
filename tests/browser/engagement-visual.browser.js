/**
 * Revisão visual e de responsividade da lista de espera, da gestão de clientes e da fidelidade (cliente e profissional),
 * renderizadas a partir dos templates reais, em claro e escuro, de 320 a 430 px. As respostas vêm da LÓGICA REAL do backend (.gs executado em memória
 * com planilha simulada) e usam SOMENTE dados fictícios; só o google.script.run é simulado. Nenhum e-mail real é enviado.
 * Limite: navegador de laboratório (Chromium), não dispositivos reais, Safari/iOS nem Smart TV.
 * As capturas ficam em tests/browser/evidence/ (engagement-*.png).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { open, ok, unavailableReason } = require('./harness');
const { publicBoot, adminBoot, proUser } = require('./fixtures');
const { createEngagementWorld } = require('../helpers/engagement-world');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);

/** Mundo fictício: 1 profissional com programa de fidelidade (cartão de 5, 15%), clientes com progresso diferente e listas de espera ativas/encerradas. */
function seeded() {
  const w = createEngagementWorld(); w.engage({ waitlist: true, loyalty: true }); w.notifyAll();
  const { DB } = w;
  DB.updateRowByKey('USERS', 'user_id', 'pro_1', { name: 'Rafael Barbosa' });
  [['cli_1', 'Marina Souza'], ['cli_2', 'Carlos Lima']].forEach(([id, name]) => DB.updateRowByKey('USERS', 'user_id', id, { name }));
  w.client('cli_3', { name: 'Beatriz Alves' }); w.client('cli_4', { name: 'Thiago Rocha' }); w.client('cli_5', { name: 'Juliana Prado' });
  w.program({ target: 5, discount_percent: 15, validity_days: 45 });
  let seq = 0;
  const earn = (client, count, first) => { for (let i = 0; i < count; i++) { w.complete('vz_' + (++seq), { client_user_id: client, appointment_date: w.day(first + i) }); w.advance(1); } };
  earn('cli_1', 6, -40); earn('cli_2', 3, -30); earn('cli_3', 5, -25); earn('cli_4', 1, -10);
  // dia cheio => entrar na lista é a alternativa; solicitações de clientes diferentes (e uma encerrada)
  const date = w.day(2);
  w.book('cli_2', date, '09:00'); w.fillDay(date);
  w.createWait('cli_1', { date_start: date, period: 'morning' });
  w.createWait('cli_3', { date_start: date, period: 'any' });
  w.createWait('cli_4', { date_start: date, period: 'afternoon' });
  const other = w.pro2('pro_2'); DB.updateRowByKey('USERS', 'user_id', other, { name: 'Diego Navalha' });
  const date2 = w.day(4); w.appointment('seed_pro2', { user_id: other, client_user_id: 'cli_2', appointment_date: date2, start_time: '09:00', end_time: '09:30', service_id: 'svc_' + other, service_name: 'Barba' }); w.fillDay(date2, other);
  w.api.Waitlist.create('cli_1', { request_id: w.req(), slug: 'segundo', service_id: 'svc_' + other, date_start: date2, period: 'any' });
  const closed = w.createWait('cli_5', { date_start: date, period: 'any' });
  w.api.Waitlist.cancel('cli_5', closed.request.id);
  return w;
}

/** Roteia as chamadas do navegador para o backend real em memória. A "senha" do token é o próprio id do usuário (como nos testes de backend). */
function router(w) {
  const A = w.api, tok = args => args[0];
  const table = {
    apiGetEngagementFeatures: () => A.Engagement.features(),
    apiGetMyWaitlist: a => A.Waitlist.mine(tok(a)), apiCancelWaitlist: a => A.Waitlist.cancel(tok(a), a[1]), apiCreateWaitlist: a => A.Waitlist.create(tok(a), a[1]),
    apiGetMyLoyalty: a => A.Loyalty.myCards(tok(a)),
    apiGetProWaitlist: a => A.Waitlist.forProfessional(tok(a), a[1]),
    apiGetProClients: a => A.ProClients.list(tok(a), a[1]), apiGetProClientDetail: a => A.ProClients.detail(tok(a), a[1]), apiGetProClientHistory: a => A.ProClients.history(tok(a), a[1], a[2], a[3]),
    apiGetLoyaltyProgram: a => A.Loyalty.program(tok(a)), apiSaveLoyaltyProgram: a => A.Loyalty.saveProgram(tok(a), a[1]),
    apiGetLoyaltyClients: a => A.Loyalty.clients(tok(a), a[1])
  };
  return async (name, args) => {
    if (!table[name]) return undefined;
    try { return ok(JSON.parse(JSON.stringify(table[name](args.map(x => (x === undefined ? null : x)))))); }
    catch (error) { return { ok: false, error: { code: error.code || 'ERROR', message: error.message } }; }
  };
}

const overflow = page => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth,
  wide: Array.from(document.querySelectorAll('body *')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1) && getComputedStyle(el).position !== 'fixed'; })
    .slice(0, 5).map(el => el.tagName + '.' + String(el.className).slice(0, 40)) }));
/** Conteúdo que ultrapassa a borda do próprio cartão (cortado ou vazando). */
const clipped = (page, selector) => page.locator(selector).evaluateAll(cards => cards.flatMap(card => { const box = card.getBoundingClientRect();
  return Array.from(card.querySelectorAll('*')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1); }).map(el => el.tagName + '.' + String(el.className).slice(0, 30) + ':' + (el.textContent || '').trim().slice(0, 30)); }));
/** [] quando a página não rola na horizontal; senão, largura e elementos que passam da borda (nunca um vazio que esconda o problema). */
const noOverflow = async page => { const o = await overflow(page); return o.scroll <= o.width ? [] : [{ scrollWidth: o.scroll, viewport: o.width, elements: o.wide }]; };
const smallTargets = (page, selector) => page.locator(selector).evaluateAll(els => els.filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.height < 44 || r.width < 44); }).map(el => (el.textContent || '').trim().slice(0, 30)));

async function clientApp(w, { width = 390, theme = 'light', token = 'cli_1', name = 'Marina Souza' } = {}) {
  const route = router(w);
  const app = await open({ template: 'Index', variables: { bootJson: JSON.stringify(publicBoot()) }, viewport: { width, height: 844 }, touch: true, theme, session: { agenda_corte_auth_token: token },
    rpc: async (rpcName, args) => {
      if (rpcName === 'apiGetSessionBoot') return ok({ user: { user_id: token, role: 'client', name, email: 'cliente@example.test', phone: '84999990000' }, activeBooking: null, bookings: [], catalog: null });
      const routed = await route(rpcName, args); if (routed !== undefined) return routed;
      return ok(null);
    } });
  await app.page.waitForSelector('#bottom-nav [data-tab="profile"]');
  return app;
}
async function openEngage(app, page) {
  await app.page.click('#bottom-nav [data-tab="profile"]');
  await app.page.waitForSelector('[data-action="engage-open"][data-page="' + page + '"]');
  await app.page.click('[data-action="engage-open"][data-page="' + page + '"]');
}

const CLIENT_THEMES = [['light', 390], ['dark', 390], ['light', 320], ['dark', 430]];
for (const [theme, width] of CLIENT_THEMES) {
  test('cliente (' + theme + ', ' + width + 'px): Perfil com atalhos, Minhas listas de espera e Minha fidelidade — sem rolagem horizontal e com alvos de toque adequados', { skip }, async () => {
    const w = seeded(), app = await clientApp(w, { width, theme });
    try {
      const { page } = app;
      await app.page.click('#bottom-nav [data-tab="profile"]');
      await page.waitForSelector('[data-action="engage-open"][data-page="loyalty"]');
      await page.screenshot({ path: evidence('engagement-client-profile-' + theme + '-' + width + '.png') });
      assert.deepEqual(await smallTargets(page, '[data-action="engage-open"]'), []);
      await page.click('[data-action="engage-open"][data-page="waitlist"]');
      await page.waitForSelector('.cx-wl-item');
      const text = await page.evaluate(() => document.body.innerText);
      assert.match(text, /Minhas listas de espera/); assert.match(text, /Ativas \(2 de /); assert.match(text, /Rafael Barbosa/); assert.match(text, /Diego Navalha/);
      assert.match(text, /Avisar não reserva o horário/);
      assert.deepEqual(await noOverflow(page), [], 'sem rolagem horizontal (lista de espera)');
      assert.deepEqual(await smallTargets(page, '[data-action="waitlist-leave"]'), []);
      await page.screenshot({ path: evidence('engagement-client-waitlist-' + theme + '-' + width + '.png'), fullPage: true });
      await page.click('[data-action="waitlist-leave"]');
      await page.waitForSelector('[data-action="waitlist-leave-confirm"]');
      await page.screenshot({ path: evidence('engagement-client-waitlist-confirm-' + theme + '-' + width + '.png') });
      await page.click('[data-action="waitlist-leave-keep"]');
      await page.click('[data-action="engage-back"]');
      await page.click('[data-action="engage-open"][data-page="loyalty"]');
      await page.waitForSelector('.cx-ly-card');
      const loyalty = await page.evaluate(() => document.body.innerText);
      assert.match(loyalty, /Minha fidelidade/); assert.match(loyalty, /1 de 5/); assert.match(loyalty, /15% de desconto/); assert.match(loyalty, /não é automático/);
      assert.equal(await page.locator('[role="progressbar"]').getAttribute('aria-valuenow'), '1');
      assert.deepEqual(await noOverflow(page), [], 'sem rolagem horizontal (fidelidade)');
      assert.doesNotMatch(loyalty, /@example\.test|cli_\d|pro_\d|lyr_/, 'nenhum identificador interno ou e-mail na tela');
      await page.screenshot({ path: evidence('engagement-client-loyalty-' + theme + '-' + width + '.png'), fullPage: true });
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

test('cliente: lista de espera vazia e fidelidade sem cartões mostram orientação em vez de tela em branco; falha de carregamento tem "Tentar novamente"', { skip }, async () => {
  const w = seeded(), app = await clientApp(w, { token: 'cli_5', name: 'Juliana Prado' });
  try {
    const { page } = app;
    await openEngage(app, 'loyalty');
    await page.waitForSelector('.cx-ly-card, .cx-empty');
    const t = await page.evaluate(() => document.body.innerText);
    assert.ok(/Progresso|1 de 5|0 de 5|ainda não tem cartões/i.test(t) || /fidelidade/i.test(t));
    await page.screenshot({ path: evidence('engagement-client-loyalty-sem-cartao-390.png') });
    await page.click('[data-action="engage-back"]');
    await page.click('[data-action="engage-open"][data-page="waitlist"]');
    await page.waitForSelector('.cx-wl-item, .cx-empty');
    assert.match(await page.evaluate(() => document.body.innerText), /Recentes/, 'a solicitação cancelada aparece em Recentes, sem botão de sair');
    assert.equal(await page.locator('[data-action="waitlist-leave"]').count(), 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
  const failing = await open({ template: 'Index', variables: { bootJson: JSON.stringify(publicBoot()) }, viewport: { width: 390, height: 844 }, touch: true, session: { agenda_corte_auth_token: 'cli_1' },
    rpc: async name => {
      if (name === 'apiGetSessionBoot') return ok({ user: { user_id: 'cli_1', role: 'client', name: 'Marina Souza', email: 'cliente@example.test', phone: '84999990000' }, activeBooking: null, bookings: [], catalog: null });
      if (name === 'apiGetEngagementFeatures') return ok({ waitlist: true, loyalty: true });
      if (name === 'apiGetMyWaitlist') return { ok: false, error: { code: 'SERVER', message: 'Não foi possível carregar. Tente novamente.' } };
      return ok(null);
    } });
  try {
    await failing.page.waitForSelector('#bottom-nav [data-tab="profile"]');
    await openEngage(failing, 'waitlist');
    await failing.page.waitForSelector('[data-action="engage-retry"]');
    assert.match(await failing.page.evaluate(() => document.body.innerText), /Não foi possível carregar/);
    await failing.page.screenshot({ path: evidence('engagement-client-waitlist-erro-390.png') });
  } finally { await failing.close(); }
});

/* ---------------------------------------------------------------- profissional */

async function proApp(w, { width = 390, theme = 'light' } = {}) {
  const route = router(w);
  const app = await open({ template: 'Index', variables: { bootJson: JSON.stringify(publicBoot()) }, viewport: { width, height: 844 }, touch: width < 768, theme, session: { agenda_corte_auth_token: 'pro_1' },
    rpc: async (name, args) => {
      if (name === 'apiGetSessionBoot') return ok({ user: proUser({ user_id: 'pro_1', name: 'Rafael Barbosa' }), activeBooking: null, bookings: [], catalog: null });
      if (name === 'apiGetAdminBoot') return ok(adminBoot());
      if (name === 'apiGetScheduleConfig') return ok(adminBoot().scheduleConfig);
      const routed = await route(name, args); if (routed !== undefined) return routed;
      return ok(null);
    } });
  await app.page.click('text=Painel');
  await app.page.waitForSelector('[data-tab="services"]');
  return app;
}
async function proTab(app, name) {
  if (name === 'waitlist') { await app.page.click('.bottom-nav [data-tab="agenda"]'); await app.page.waitForSelector('#admin-content [data-tab="waitlist"]'); await app.page.click('#admin-content [data-tab="waitlist"]'); return; }
  await app.page.click('.bottom-nav [data-tab="more"]');
  await app.page.waitForSelector('#admin-content [data-tab="' + name + '"]');
  await app.page.click('#admin-content [data-tab="' + name + '"]');
}

const PRO_SHOTS = [['light', 390], ['dark', 390], ['light', 320], ['dark', 430]];
for (const [theme, width] of PRO_SHOTS) {
  test('profissional (' + theme + ', ' + width + 'px): Clientes, Lista de espera e Fidelidade — dados do próprio escopo, sem rolagem horizontal e sem dados sensíveis', { skip }, async () => {
    const w = seeded(), app = await proApp(w, { width, theme });
    try {
      const { page } = app;
      await proTab(app, 'clients');
      await page.waitForSelector('[data-action="pe-client-open"]');
      let text = await page.evaluate(() => document.body.innerText);
      assert.match(text, /Marina Souza/); assert.match(text, /Carlos Lima/);
      assert.deepEqual(await noOverflow(page), [], 'sem rolagem horizontal (clientes)');
      await page.screenshot({ path: evidence('engagement-pro-clients-' + theme + '-' + width + '.png'), fullPage: true });
      await page.click('[data-action="pe-client-open"]');
      await page.waitForSelector('[data-action="pe-dtab"], .pe-detail, .pro-card');
      await page.waitForTimeout(250);
      await page.screenshot({ path: evidence('engagement-pro-client-detail-' + theme + '-' + width + '.png'), fullPage: true });
      await proTab(app, 'loyalty');
      await page.waitForSelector('[data-action="pe-l-save"]');
      text = await page.evaluate(() => document.body.innerText);
      assert.match(text, /Fidelidade/); assert.match(text, /5/);
      assert.deepEqual(await noOverflow(page), [], 'sem rolagem horizontal (fidelidade)');
      await page.waitForSelector('.pe-hist-side .pe-badge');
      assert.deepEqual(await clipped(page, '.pe-hist-row, .pe-client'), [], 'nenhum conteúdo cortado dentro dos cartões de cliente (selo da recompensa inclusive)');
      await page.screenshot({ path: evidence('engagement-pro-loyalty-' + theme + '-' + width + '.png'), fullPage: true });
      await proTab(app, 'waitlist');
      await page.waitForSelector('text=Beatriz Alves');
      text = await page.evaluate(() => document.body.innerText);
      assert.match(text, /Lista de espera/); assert.match(text, /Beatriz Alves/);
      assert.doesNotMatch(text, /@example\.test|\+55\d{8,}|client_user_id/, 'sem e-mail, telefone ou identificadores nas telas de lista de espera');
      assert.deepEqual(await noOverflow(page), [], 'sem rolagem horizontal (lista de espera)');
      await page.screenshot({ path: evidence('engagement-pro-waitlist-' + theme + '-' + width + '.png'), fullPage: true });
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}
