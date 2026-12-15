/**
 * E-mails comerciais do profissional (boas-vindas, aprovação, promoção, período gratuito, pagamento) sobre a fila de notificações existente.
 * Mundo simulado: o MailApp só registra mensagens; nenhum e-mail real é enviado.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotificationsWorld } = require('./helpers/notifications-world');

let seq = 0;
const OFFER = { regular_amount_cents: 7990, promo_enabled: true, promo_price_cents: 3999, promo_months: 3, promo_limit: 10, trial_days: 7, trial_enabled: true, pix_key: 'pix@agenda.test' };

function setup(options = {}) {
  const w = createNotificationsWorld({ commerce: true });
  const { api } = w;
  const op = (action, id, payload = {}) => api.PlatformCommerce.run('adm', 'reauth', 'op_' + action + '_' + String(++seq).padStart(12, '0'), action, id, payload);
  op('settings', '', Object.assign({}, api.PlatformCommerce.settings(), OFFER));
  w.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { approval_status: 'pending', commercial_cohort: 'new' });
  if (options.enable !== false) w.enable({ pro_welcome: true, pro_approved: true, promo_granted: true, trial_started: true, payment_confirmed: true }, options.since || '2000-01-01T00:00:00');
  const pay = { amount_cents: 7990, method: 'pix', modality: 'period', start_date: w.today, end_date: w.day(29), reference: 'ASSIN-PRO001-1' };
  const rows = type => w.queue().filter(row => row.type === type);
  const send = () => w.run();
  return Object.assign(w, { op, pay, rows, send });
}
const lastMail = w => w.mail.sent[w.mail.sent.length - 1];

test('CN01 desligado por padrão: operações comerciais seguem normais e nada entra na fila', () => {
  const w = setup({ enable: false });
  assert.equal(w.api.Notifications.config().types.pro_welcome.on, false);
  assert.equal(w.api.Notifications.enqueueCommercial('pro_welcome', 'pro_1', 'pro_1').reason, 'DISABLED');
  w.op('approve', 'pro_1');
  assert.equal(w.DB.readByKey('USERS', 'user_id', 'pro_1').approval_status, 'approved');
  assert.equal(w.queue().length, 0);
  w.enable({ confirmed: true }); // módulo ligado, mas tipos comerciais continuam desligados
  w.op('reserve_promotion', 'pro_1');
  assert.equal(w.queue().length, 0, 'tipo comercial desligado não enfileira');
});

test('CN02 cada evento vira UM e-mail com os valores reais do banco (centavos → reais), enviado só pelo worker', () => {
  const w = setup();
  assert.equal(w.api.Notifications.enqueueCommercial('pro_welcome', 'pro_1', 'pro_1').queued, true);
  w.op('confirm_and_approve', 'pro_1', w.pay);
  assert.equal(w.rows('professional_approved').length, 1);
  assert.equal(w.rows('subscription_payment_confirmed').length, 0, 'aprovação com pagamento = um e-mail só');
  w.op('reserve_promotion', 'pro_1');
  w.op('grant_trial', 'pro_1');
  w.op('renew', 'pro_1', Object.assign({}, w.pay, { amount_cents: 3999, start_date: w.day(30), end_date: w.day(59), reference: 'ASSIN-PRO001-2' }));
  assert.equal(w.rows('promotion_granted').length, 1); assert.equal(w.rows('trial_started').length, 1); assert.equal(w.rows('subscription_payment_confirmed').length, 1);
  assert.equal(w.mail.sent.length, 0, 'nada é enviado dentro da operação');
  w.send();
  const bySubject = Object.fromEntries(w.mail.sent.map(m => [m.subject, m]));
  assert.ok(bySubject['Bem-vindo à Agenda de Cortes!']);
  assert.match(bySubject['Seu cadastro foi aprovado — Agenda de Cortes'].body, /Pagamento da assinatura confirmado/);
  const promo = bySubject['Sua condição promocional foi concedida!'];
  assert.match(promo.body, /R\$ 39,99\/mês — nos primeiros 3 meses/); assert.match(promo.body, /Depois: R\$ 79,90\/mês/);
  assert.match(bySubject['Seu período gratuito começou — Agenda de Cortes'].body, /Término: \d{2}\/\d{2}\/\d{4}/);
  const paid = bySubject['Pagamento confirmado — Agenda de Cortes'];
  assert.match(paid.body, /R\$ 39,99/, 'valor da 1ª mensalidade promocional, lido do pagamento gravado'); assert.match(paid.body, /Vigência até \d{2}\/\d{2}\/\d{4}/);
  for (const m of w.mail.sent) { assert.doesNotMatch(m.body + m.htmlBody, /R\$ 0,00|undefined|NaN|null/); assert.equal(m.to, 'pro_1@example.test'); }
});

test('CN03 idempotência: repetir a mesma operação ou o mesmo evento não duplica o e-mail', () => {
  const w = setup();
  const id = 'op_same_' + String(++seq).padStart(12, '0');
  const run = () => w.api.PlatformCommerce.run('adm', 'reauth', id, 'reserve_promotion', 'pro_1', {});
  w.op('approve', 'pro_1');
  const first = JSON.parse(JSON.stringify(run())), again = JSON.parse(JSON.stringify(run()));
  assert.deepEqual(again, first);
  assert.equal(w.rows('promotion_granted').length, 1);
  assert.equal(w.api.Notifications.enqueueCommercial('pro_welcome', 'pro_1', 'pro_1').queued, true);
  assert.equal(w.api.Notifications.enqueueCommercial('pro_welcome', 'pro_1', 'pro_1').queued, false);
  assert.equal(w.rows('professional_welcome').length, 1);
  w.send(); w.send();
  assert.equal(w.mail.sent.filter(m => /Bem-vindo/.test(m.subject)).length, 1);
});

test('CN04 nunca retroativo: eventos anteriores à ativação do tipo não geram e-mail', () => {
  const w = setup({ enable: false });
  w.op('approve', 'pro_1'); w.op('reserve_promotion', 'pro_1');
  w.advance(5);
  w.enable({ pro_approved: true, promo_granted: true }, w.Utils.nowIso());
  w.send();
  assert.equal(w.mail.sent.length, 0);
  assert.equal(w.queue().length, 0, 'o passado não é reprocessado');
  w.op('grant_trial', 'pro_1');
  assert.equal(w.rows('trial_started').length, 0, 'tipo ainda desligado');
});

test('CN05 revalida antes de enviar: estorno, e-mail não verificado, contrato alterado e destinatário trocado suprimem o envio', () => {
  const w = setup();
  w.op('confirm_and_approve', 'pro_1', w.pay);
  w.op('renew', 'pro_1', Object.assign({}, w.pay, { start_date: w.day(30), end_date: w.day(59) }));
  const payment = w.DB.readAll('PLATFORM_PAYMENTS').filter(p => p.kind === 'receipt').pop();
  w.op('reverse', 'pro_1', { payment_id: payment.id, reason: 'Pagamento lançado por engano' });
  w.send();
  assert.equal(w.mail.sent.some(m => /Pagamento confirmado/.test(m.subject)), false, 'pagamento estornado não é anunciado');
  assert.ok(w.queue().some(row => row.type === 'subscription_payment_confirmed' && row.status === 'suppressed' && row.last_error === 'SUPERSEDED'));

  const w2 = setup();
  w2.op('approve', 'pro_1'); w2.api.Notifications.enqueueCommercial('pro_welcome', 'pro_1', 'pro_1');
  w2.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { email_verified: 'pending' });
  w2.send();
  assert.equal(w2.mail.sent.length, 0);
  assert.deepEqual(w2.queue().map(r => r.last_error).sort(), ['EMAIL_NOT_VERIFIED', 'EMAIL_NOT_VERIFIED']);

  const w3 = setup();
  w3.op('approve', 'pro_1'); w3.op('reserve_promotion', 'pro_1');
  w3.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { email: 'novo@example.test' });
  w3.send();
  assert.equal(w3.mail.sent.length, 0, 'e-mail trocado depois do evento: não envia ao endereço novo');
});

test('CN06 falha na fila nunca desfaz a operação comercial já gravada', () => {
  const w = setup();
  w.api.NotificationQueue.materialize = () => { throw new Error('SIMULATED_QUEUE_FAILURE'); };
  const result = w.op('confirm_and_approve', 'pro_1', w.pay);
  assert.ok(result.contract_id && result.payment_id);
  assert.equal(w.DB.readByKey('USERS', 'user_id', 'pro_1').approval_status, 'approved');
  assert.ok(w.DB.readByKey('PLATFORM_PAYMENTS', 'id', result.payment_id));
  assert.ok(w.logs.some(line => /notification_commercial_enqueue_failed/.test(line)));
});

test('CN07 só profissional recebe, e-mails e dados pessoais não aparecem nos logs', () => {
  const w = setup();
  assert.equal(w.api.Notifications.enqueueCommercial('pro_welcome', 'cli_1', 'cli_1').reason, 'NO_RECIPIENT');
  assert.equal(w.api.Notifications.enqueueCommercial('pro_welcome', 'ghost', 'ghost').reason, 'NO_RECIPIENT');
  assert.equal(w.api.Notifications.enqueueCommercial('tipo_invalido', 'pro_1', 'x').reason, 'INVALID');
  w.op('confirm_and_approve', 'pro_1', w.pay); w.send();
  const logs = w.logs.join('\n');
  assert.equal(/example\.test|pix@agenda|Pedro Pessoa/.test(logs), false, 'sem PII nos logs');
});

test('CN08 modelos: texto e HTML, escape de nome malicioso, campos ausentes somem (nunca R$ 0,00) e CTA só https', () => {
  const { EmailTemplates } = setup().api;
  for (const type of ['pro_welcome', 'pro_approved', 'promo_granted', 'trial_started', 'payment_confirmed']) {
    const out = EmailTemplates.render(type, EmailTemplates.sampleModel(type));
    assert.ok(out.subject && out.html.includes('<!DOCTYPE html>') && out.text.length > 20, type);
    assert.match(out.html, /EXEMPLO com dados fictícios/);
  }
  const evil = EmailTemplates.render('promo_granted', { first_name: '<script>alert(1)</script>', promo_cents: 0, promo_months: 0, regular_cents: -5, cta_url: 'javascript:alert(1)' });
  assert.equal(/<script>/.test(evil.html), false); assert.doesNotMatch(evil.html + evil.text, /R\$ 0,00|NaN|javascript:/);
  assert.equal(EmailTemplates.render('pro_welcome', { first_name: 'Ana', cta_url: 'https://script.google.com/macros/s/X/exec' }).html.includes('https://script.google.com/macros/s/X/exec'), true);
  assert.equal(EmailTemplates.render('payment_confirmed', { first_name: 'Ana' }).html.includes('R$'), false);
});

test('CN09 configuração: tipos comerciais existem, começam desligados, salvar sem eles os preserva e valores inválidos são recusados', () => {
  const w = setup({ enable: false });
  const cfg = w.api.Notifications.config();
  for (const key of w.api.Notifications.COMMERCIAL) assert.equal(cfg.types[key].on, false, key);
  for (const key of w.api.Notifications.SHORT) assert.equal(cfg.types[key].on, true, key);
  w.heartbeat();
  const base = { enabled: true, expected_revision: 0, types: { confirmed: true, rescheduled: true, cancelled: true, review: true } };
  const save = payload => w.api.Notifications.saveConfig('adm', 'reauth', 'op_save_' + String(++seq).padStart(12, '0'), payload);
  assert.throws(() => save(Object.assign({}, base, { types: Object.assign({}, base.types, { pro_welcome: 'sim' }) })), e => e.code === 'INVALID_INPUT');
  const first = save(Object.assign({}, base, { types: Object.assign({}, base.types, { payment_confirmed: true }) }));
  assert.equal(first.config.types.payment_confirmed.on, true); assert.ok(first.config.types.payment_confirmed.since);
  const second = save({ enabled: true, expected_revision: first.config.revision, types: base.types });
  assert.equal(second.config.types.payment_confirmed.on, true, 'tipo omitido mantém o estado');
  assert.equal(second.config.types.pro_welcome.on, false);
  assert.ok(w.api.Notifications.preview('adm', 'reauth', 'trial_started').subject.includes('período gratuito'));
});

test('CN10 boas-vindas só pelo endpoint de verificação (Code.gs), nunca dentro de Auth.gs, e sem poder quebrar o acesso', () => {
  const fs = require('node:fs'), path = require('node:path');
  const auth = fs.readFileSync(path.join(__dirname, '..', 'Auth.gs'), 'utf8'), code = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
  assert.doesNotMatch(auth, /Notifications\.|NotificationQueue\./, 'Auth continua independente do módulo');
  const block = code.slice(code.indexOf('function apiVerifyEmail'), code.indexOf('function apiResendVerification'));
  assert.match(block, /enqueueCommercial\('pro_welcome'/); assert.match(block, /try \{[\s\S]*catch/, 'falha engolida');
  assert.match(block, /role === 'professional'/, 'cliente não recebe');
});
