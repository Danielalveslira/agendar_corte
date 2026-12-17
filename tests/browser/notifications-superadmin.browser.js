/**
 * Superadmin → Configurações → Notificações por e-mail no navegador real: layout sem overflow, contraste AA, interação e estados.
 * Somente google.script.run é simulado. Testes locais, não testes no Apps Script implantado.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, fail, unavailableReason} = require('./harness');
const {CONTRAST} = require('./a11y-shared');

const skip = unavailableReason() || false;
const overview = (extra = {}) => ({
  config: {enabled: true, revision: 3, activated_at: '2026-12-14T09:00:00', updated_at: '2026-12-14T09:00:00',
    types: {confirmed: {on: true}, rescheduled: {on: true}, cancelled: {on: true}, review: {on: true}}},
  can_enable: true, enable_blockers: [],
  diagnostics: {state: 'active', enabled: true, paused: false, last_run: {finished_at: '2026-12-14T10:00:00', duration_ms: 420, sent: 3, suppressed: 0, failed: 0, uncertain: 0, retried: 0},
    minutes_since_last_run: 1, last_ok_at: '2026-12-14T10:00:00', trigger: {status: 'installed'}, quota: {known: true, remaining: 58, at: '2026-12-14T10:00:00', reserve: 30},
    backlog: {queued: 3, oldest_open_age_minutes: 2}, link_base_configured: true, environment: {name: 'Produção (padrão)', production: true}, alerts: []},
  metrics: {sent_today: 42, queued: 3, failed: 0, uncertain: 0, suppressed: 1}, quota: {known: true, remaining: 58, at: '2026-12-14T10:00:00', reserve: 30},
  generated_at: '2026-12-14T10:00:01', ...extra});
const issueItem = (id, status, extra = {}) => ({id: 'ntf_' + id.repeat(24).slice(0, 24), type: 'appointment_confirmed', type_label: 'Confirmação de agendamento', status, attempts: 1,
  created_at: '2026-12-14T09:00:00', event_at: '2026-12-14T09:00:00', reason: status === 'uncertain' ? 'Falha ambígua do provedor (envio pode ter ocorrido)' : 'Destinatário recusado pelo provedor',
  recipient: {name: 'Maria', email_masked: 'ma•••@e•••.com'}, can_reprocess: true, needs_decision: status === 'uncertain', ...extra});

function handlers(state = {}) {
  return async (name, args) => {
    (state.calls = state.calls || []).push({name, args});
    switch (name) {
      case 'apiAdminSettings': return ok({commercial_active: false, advertising_active: false, ai_operations: {}, app_identity: {}});
      case 'apiAdminNotificationsOverview': return ok(state.overview || overview());
      case 'apiAdminNotificationsHistory': return ok({items: [issueItem('a', 'sent'), issueItem('b', 'suppressed')].map(i => ({...i, can_reprocess: false})), page: 1, pages: 1, total: 2});
      case 'apiAdminNotificationsIssues': return ok({items: state.issues || [issueItem('c', 'uncertain'), issueItem('d', 'failed')], page: 1, pages: 1, total: 2});
      case 'apiAdminNotificationsPreview': return ok({type: args[2], label: 'x', example: true, subject: 'Agendamento confirmado — Agenda de Cortes',
        html: '<!DOCTYPE html><html><body><p style="font-family:sans-serif">Pré-visualização de exemplo</p></body></html>', text: 'Texto do exemplo'});
      case 'apiAdminNotificationsSave': return state.saveError ? fail(state.saveError.code, state.saveError.message) : ok({config: {}, replayed: false, suppressed: 0});
      case 'apiAdminNotificationsReprocess': return ok({id: args[3], replayed: false});
      case 'apiAdminNotificationsTest': return ok({mode: 'real', delivered_to_provider: true, note: 'Aceito pelo provedor. Isso não garante a chegada à caixa de entrada.'});
      default: return ok({items: [], page: 1, pages: 1, total: 0});
    }
  };
}
async function launch({width = 390, theme = 'light', state = {}} = {}) {
  const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, theme, viewport: {width, height: 900}, touch: width < 768,
    session: {agenda_superadmin_account: 't', agenda_superadmin_session: 'a'}, rpc: handlers(state)});
  await app.page.waitForSelector('text=Visão geral');
  if (width <= 760) await app.page.click('[data-action="toggle-nav"]');
  await app.page.locator('[data-tab="settings"]:visible').first().click();
  await app.page.waitForSelector('[data-action="notif-open"][data-sub="home"]');
  await app.page.click('[data-action="notif-open"][data-sub="home"]');
  await app.page.waitForSelector('#sa-notif-config');
  return app;
}
const overflow = page => page.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: innerWidth}));

for (const theme of ['light', 'dark']) {
  for (const width of [320, 390, 768, 1280]) {
    test(`NB01 tela de notificações cabe na viewport e passa no contraste AA (${width}px, ${theme})`, {skip}, async () => {
      const app = await launch({width, theme});
      try {
        const {page} = app;
        const text = await page.innerText('#sa-main');
        for (const needle of ['Enviados hoje', 'Na fila', 'Com falha', 'Cota restante', 'Notificações automáticas', 'Ferramentas', 'Enviar e-mail de teste']) assert.ok(text.includes(needle), needle);
        const m = await overflow(page); assert.ok(m.sw <= m.iw, `overflow horizontal ${m.sw} > ${m.iw}`);
        const bad = await page.evaluate(CONTRAST, '.sa-content *');
        assert.deepEqual(bad, [], 'contraste');
        if (theme === 'light' && [390, 1280].includes(width)) await page.screenshot({path: path.join(__dirname, 'evidence', `notificacoes-superadmin-${width}.png`), fullPage: true});
        assert.deepEqual(app.errors, []);
      } finally { await app.close(); }
    });
  }
}

test('NB02 interruptores são acessíveis por teclado e salvar envia o payload esperado', {skip}, async () => {
  const state = {};
  const app = await launch({state});
  try {
    const {page} = app;
    const switches = await page.$$eval('#sa-notif-config input[role="switch"]', els => els.map(el => ({name: el.name, label: el.closest('label').innerText.split('\n')[0]})));
    assert.equal(switches.length, 12); // módulo + 4 tipos de agendamento + 5 e-mails comerciais do profissional + 2 (lista de espera e fidelidade)
    assert.ok(!(await page.innerText('#sa-main')).match(/Lembrete/i));
    await page.focus('input[name="type_review"]'); await page.keyboard.press('Space');
    await page.click('#sa-notif-config [type="submit"]');
    await page.waitForFunction(() => /Configurações salvas/.test(document.body.innerText));
    const save = state.calls.find(c => c.name === 'apiAdminNotificationsSave');
    assert.deepEqual(save.args.slice(3)[0], {enabled: true, types: {confirmed: true, rescheduled: true, cancelled: true, review: false, pro_welcome: false, pro_approved: false, promo_granted: false, trial_started: false, payment_confirmed: false, waitlist_slot: false, loyalty_reward: false}, expected_revision: 3});
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('NB03 ferramentas navegam: histórico, falhas (reprocessar), diagnóstico, prévia e teste — com voltar', {skip}, async () => {
  const state = {};
  const app = await launch({state});
  try {
    const {page} = app;
    await page.click('[data-action="notif-open"][data-sub="history"]');
    await page.waitForSelector('text=Histórico de notificações'); assert.match(await page.innerText('#sa-main'), /ma•••@e•••\.com/);
    await page.click('[data-action="notif-back"]'); await page.waitForSelector('#sa-notif-config');
    await page.click('[data-action="notif-open"][data-sub="issues"]');
    await page.waitForSelector('[data-action="notif-reprocess"]');
    assert.match(await page.innerText('#sa-main'), /pode já ter chegado ao cliente/);
    page.once('dialog', () => {});
    await page.locator('[data-action="notif-reprocess"][data-uncertain="0"]').click();
    await page.waitForFunction(() => /reaberta para envio/.test(document.body.innerText));
    await page.locator('[data-action="notif-reprocess"][data-uncertain="1"]').first().click();
    await page.waitForSelector('dialog[open] textarea');
    await page.fill('dialog[open] textarea', 'cliente informou que nao recebeu');
    await page.check('dialog[open] input[name="risk"]');
    await page.click('dialog[open] button[value="confirm"]');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    for (let i = 0; i < 40 && state.calls.filter(c => c.name === 'apiAdminNotificationsReprocess').length < 2; i++) await page.waitForTimeout(50);
    const reprocess = state.calls.filter(c => c.name === 'apiAdminNotificationsReprocess');
    assert.equal(reprocess.length, 2);
    assert.deepEqual(reprocess[1].args[4], {confirm_duplicate_risk: true, reason: 'cliente informou que nao recebeu'});
    await page.click('[data-action="notif-back"]'); await page.waitForSelector('#sa-notif-config');
    await page.click('[data-action="notif-open"][data-sub="diagnostics"]'); await page.waitForSelector('text=Diagnóstico do processador');
    await page.click('[data-action="notif-back"]'); await page.waitForSelector('#sa-notif-config');
    await page.click('[data-action="notif-open"][data-sub="preview"]'); await page.waitForSelector('iframe.sa-mail-frame');
    assert.equal(await page.getAttribute('iframe.sa-mail-frame', 'sandbox'), '');
    await page.click('[data-action="notif-back"]'); await page.waitForSelector('#sa-notif-config');
    await page.click('[data-action="notif-open"][data-sub="test"]'); await page.waitForSelector('#sa-notif-test');
    assert.equal(await page.$('#sa-notif-test input[type="email"], #sa-notif-test input[name="to"]'), null, 'sem campo de destinatário');
    await page.click('#sa-notif-test [type="submit"]');
    await page.waitForFunction(() => /não garante a chegada/.test(document.body.innerText));
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('NB04 estados: revisão desatualizada mostra erro e recarrega; ativação bloqueada explica o motivo', {skip}, async () => {
  const state = {saveError: {code: 'STALE_CONFIG', message: 'As configurações foram alteradas por outra sessão. Recarregue antes de salvar.'}};
  const app = await launch({state});
  try {
    await app.page.click('#sa-notif-config [type="submit"]');
    await app.page.waitForFunction(() => /alteradas por outra sessão/.test(document.body.innerText));
    assert.ok(state.calls.filter(c => c.name === 'apiAdminNotificationsOverview').length >= 2, 'recarregou');
  } finally { await app.close(); }
  const blocked = {overview: overview({can_enable: false, enable_blockers: ['WORKER_NOT_VERIFIED'], config: {...overview().config, enabled: false}})};
  const app2 = await launch({state: blocked});
  try {
    assert.match(await app2.page.innerText('#sa-main'), /prepararNotificacoesEmail/);
    assert.equal(await app2.page.isDisabled('input[name="enabled"]'), true);
  } finally { await app2.close(); }
});
