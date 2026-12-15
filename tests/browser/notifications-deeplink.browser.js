/**
 * Links dos e-mails transacionais (?view=booking|review&appointment=<id>) no app real do cliente.
 * Somente google.script.run é simulado. Testes locais de navegador, não testes no Apps Script implantado.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, fail, unavailableReason} = require('./harness');
const {publicBoot, professional} = require('./fixtures');

const skip = unavailableReason() || false;
const TODAY = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const PRO = professional();
const client = {user_id: 'u1', role: 'client', name: 'João Silva', email: 'joao@example.com', phone: '84999990000'};
const ID = 'apt_deeplink01';
const booking = (extra = {}) => ({appointment_id: ID, appointment_date: addDays(TODAY, 2), start_time: '10:00', end_time: '10:40', status: 'confirmed', revision: 3,
  service_id: 's1', service_name: 'Corte tradicional', service_price: 50, professional: {slug: PRO.slug, name: PRO.name, phone: '84999999999', specialty: 'Cabeleireira'}, ...extra});
const card = (extra = {}) => ({appointment_id: ID, service_name: 'Corte tradicional', date: addDays(TODAY, -1), professional: {name: PRO.name, photo_url: '', slug: PRO.slug}, eligible: true, review: null, ...extra});

function boot(deepLink) {
  const base = publicBoot({today: TODAY, maxDate: addDays(TODAY, 40), selectedDate: TODAY});
  base.today = TODAY; base.deepLink = deepLink;
  return base;
}
async function launch({deepLink, logged = true, handlers = {}, user = client} = {}) {
  const calls = [];
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(boot(deepLink))}, viewport: {width: 390, height: 800}, touch: true,
    session: logged ? {agenda_corte_auth_token: 'tok'} : undefined,
    rpc: async (name, args) => {
      calls.push(name);
      if (handlers[name]) return handlers[name](args);
      switch (name) {
        case 'apiGetSessionBoot': return ok({user, activeBooking: null, bookings: [], catalog: null, reviewSummary: {pending: 0, history: 0}});
        case 'apiGetMyReviews': return ok({kind: 'pending', items: [], page: 1, has_more: false, total: 0, summary: {pending: 0, history: 0}});
        default: return ok(null);
      }
    }});
  return {app, calls};
}
const text = page => page.evaluate(() => document.body.innerText);

test('DL01 sem sessão: abre o login (destino interno) e não consulta dados de terceiros', {skip}, async () => {
  const {app, calls} = await launch({deepLink: {view: 'review', appointment: ID}, logged: false});
  try {
    await app.page.waitForSelector('#form-auth[data-mode="login"]');
    assert.ok(!calls.includes('apiGetMyReviewDetail'));
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('DL02 avaliação: atendimento concluído do próprio cliente abre o formulário existente', {skip}, async () => {
  const {app, calls} = await launch({deepLink: {view: 'review', appointment: ID}, handlers: {apiGetMyReviewDetail: args => { assert.equal(args[1], ID); return ok(card()); }}});
  try {
    await app.page.waitForSelector('.client-reviews');
    const t = await text(app.page);
    assert.match(t, /Minhas avaliações/); assert.match(t, /Corte tradicional/);
    assert.ok(calls.includes('apiGetMyReviewDetail'));
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('DL03 avaliação já enviada: mostra o histórico somente leitura, sem novo formulário', {skip}, async () => {
  const review = {id: 'rev1', appointment_id: ID, scores: {technical: 5, expectation: null, service: 4, environment: null, hygiene: null, punctuality: null, value: null}, average: 4.5,
    comment: 'Ótimo', comment_status: 'private', review_status: 'valid', comment_public_opt_in: false};
  const {app} = await launch({deepLink: {view: 'review', appointment: ID}, handlers: {apiGetMyReviewDetail: () => ok(card({review}))}});
  try {
    await app.page.waitForSelector('.review-readonly');
    assert.match(await text(app.page), /Esta avaliação é definitiva/);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('DL04 atendimento de terceiros (NOT_FOUND) ou ainda não concluído: mensagem segura, sem vazar dados', {skip}, async () => {
  const other = await launch({deepLink: {view: 'review', appointment: ID}, handlers: {apiGetMyReviewDetail: () => fail('NOT_FOUND', 'Atendimento não encontrado.')}});
  try {
    await other.app.page.waitForFunction(() => /Não encontramos este atendimento na sua conta/.test(document.body.innerText));
    assert.doesNotMatch(await text(other.app.page), /Corte tradicional/);
  } finally { await other.app.close(); }
  const early = await launch({deepLink: {view: 'review', appointment: ID}, handlers: {apiGetMyReviewDetail: () => ok(card({eligible: false}))}});
  try {
    await early.app.page.waitForFunction(() => /ainda não pode ser avaliado/.test(document.body.innerText));
  } finally { await early.app.close(); }
});

test('DL05 agendamento: abre "Meu agendamento"; se não estiver ativo, avisa', {skip}, async () => {
  const active = await launch({deepLink: {view: 'booking', appointment: ID}, handlers: {
    apiGetSessionBoot: () => ok({user: client, activeBooking: booking(), bookings: [booking()], catalog: null, reviewSummary: {pending: 0, history: 0}})}});
  try {
    await active.app.page.waitForFunction(() => /meu agendamento/i.test(document.body.innerText));
    assert.deepEqual(active.app.errors, []);
  } finally { await active.app.close(); }
  const gone = await launch({deepLink: {view: 'booking', appointment: ID}});
  try {
    await gone.app.page.waitForFunction(() => /não está mais ativo na sua conta/.test(document.body.innerText));
  } finally { await gone.app.close(); }
});

test('DL06 conta profissional: aviso e nenhuma consulta de avaliação', {skip}, async () => {
  const {app, calls} = await launch({deepLink: {view: 'review', appointment: ID}, user: {...client, role: 'professional', slug: PRO.slug}});
  try {
    await app.page.waitForFunction(() => /conta de cliente usada no agendamento/.test(document.body.innerText));
    assert.ok(!calls.includes('apiGetMyReviewDetail'));
  } finally { await app.close(); }
});

test('DL07 parâmetros inválidos do servidor são ignorados (sem navegação e sem chamada)', {skip}, async () => {
  for (const deepLink of [{view: 'admin', appointment: ID}, {view: 'review', appointment: 'x'}, {view: 'review', appointment: '../../etc'}, null]) {
    const {app, calls} = await launch({deepLink});
    try {
      await app.page.waitForSelector('#bottom-nav [data-tab="home"]');
      assert.ok(!calls.includes('apiGetMyReviewDetail'), JSON.stringify(deepLink));
    } finally { await app.close(); }
  }
});

test('DL08 depois do login, o destino do e-mail é retomado e o link não é perdido', {skip}, async () => {
  const {app, calls} = await launch({deepLink: {view: 'review', appointment: ID}, logged: false, handlers: {
    apiLogin: () => ok({authToken: 'tok.sig', user: client}), apiGetMyReviewDetail: () => ok(card())}});
  try {
    const {page} = app;
    await page.waitForSelector('#form-auth[data-mode="login"]');
    await page.fill('#login-email', 'joao@example.com');
    await page.fill('#login-password', 'senhasegura123');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('.client-reviews');
    assert.ok(calls.indexOf('apiLogin') < calls.indexOf('apiGetMyReviewDetail'), 'o detalhe só é consultado depois do login');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
