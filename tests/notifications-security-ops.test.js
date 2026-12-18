'use strict';
/** Notificações por e-mail — segurança, privacidade, templates, administração, ambiente de homologação e migração. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createNotificationsWorld } = require('./helpers/notifications-world');

const ROOT = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
function world(options) { const w = createNotificationsWorld(options); w.enable(); return w; }
function seed(w, id, type, extra) {
  const row = w.appointment(id, Object.assign({ client_user_id: 'cli_1', status: type === 'cancelled' ? 'cancelled' : (type === 'review' ? 'completed' : 'confirmed'),
    appointment_date: type === 'review' ? w.day(-1) : w.day(3) }, extra || {}));
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', id, w.api.Notifications.recordIntent(row, type, { revision: type === 'cancelled' ? 'req_cancel_' + id : row.last_request_id, at: w.Utils.nowIso() }));
  return row;
}
const ALL_TYPES = { confirmed: true, rescheduled: true, cancelled: true, review: true };
const save = (w, enabled, op, rev, types) => w.api.Notifications.saveConfig('adm', 'reauth', op, { enabled, types: types || ALL_TYPES, expected_revision: rev });

/* ------------------------------------------------------------------------------------------------ privacidade / segredos */

test('S01 a fila não guarda HTML, token, telefone nem e-mail do destinatário', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id); w.run();
  const text = JSON.stringify(w.queue());
  assert.doesNotMatch(text, /@/); assert.doesNotMatch(text, /</); assert.doesNotMatch(text, /TOK-|confirmation_token/); assert.doesNotMatch(text, /\+55\d{8,}/);
  assert.doesNotMatch(text, /Wellington|Pedro/);                                         // nem nomes
  const journalText = JSON.stringify(w.apt(b.appointment_id).notify_journal);
  assert.doesNotMatch(journalText, /@|<|TOK-/);
});

test('S02 logs operacionais não contêm e-mail, nome, telefone nem conteúdo da mensagem', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id); w.run();
  w.mail.failWith = 'boom cliente.um@example.test'; seed(w, 'apt_s2', 'confirmed', { client_user_id: 'cli_2' }); w.run();
  const logs = w.logs.join('\n');
  assert.doesNotMatch(logs, /example\.test|Wellington|Maria|\+55\d{6,}|Agendamento confirmado/);
  assert.ok(!JSON.stringify(w.props.get('NOTIF_LAST_RUN')).includes('example.test'));
});

test('S03 funções do worker e de envio não são RPC públicas (terminam em "_" e não há apiXxx para elas)', () => {
  const notifications = read('Notifications.gs');
  const top = [...notifications.matchAll(/^function (\w+)\(/gm)].map(m => m[1]);
  assert.ok(top.length >= 5); assert.ok(top.every(name => name.endsWith('_')), top.join(','));
  for (const file of ['EmailService.gs', 'EmailTemplates.gs', 'NotificationQueue.gs']) assert.equal([...read(file).matchAll(/^function (\w+)\(/gm)].length, 0, file);
  const code = read('Code.gs');
  assert.doesNotMatch(code, /function api\w*(runWorker|Worker|processar|MailApp|sendEmail)\w*\(/i);
  const apis = [...code.matchAll(/^function (apiAdminNotifications\w+)\(/gm)].map(m => m[1]).sort();
  assert.deepEqual(apis, ['apiAdminNotificationsHistory', 'apiAdminNotificationsIssues', 'apiAdminNotificationsOverview', 'apiAdminNotificationsPreview', 'apiAdminNotificationsReprocess', 'apiAdminNotificationsSave', 'apiAdminNotificationsTest']);
});

test('S04 endpoints administrativos exigem superadmin; mutações exigem reautenticação e registram auditoria', () => {
  const w = world(); const N = w.api.Notifications;
  for (const call of [() => N.overview('cli_1', ''), () => N.history('cli_1', ''), () => N.issues('cli_1', ''), () => N.preview('cli_1', '', 'confirmed'),
    () => N.saveConfig('cli_1', 'reauth', 'op_nope_0000000001', { enabled: false, types: ALL_TYPES, expected_revision: 0 }),
    () => N.reprocess('cli_1', 'reauth', 'op_nope_0000000002', 'ntf_' + 'a'.repeat(24), {}), () => N.sendTest('cli_1', 'reauth', 'op_nope_0000000003', 'confirmed')]) {
    assert.throws(call, e => e.code === 'FORBIDDEN');
  }
  assert.throws(() => save(w, false, 'op_sem_reauth_00001', 1) && N.saveConfig('adm', '', 'op_sem_reauth_00002', { enabled: false, types: ALL_TYPES, expected_revision: 2 }), e => e.code === 'REAUTH_REQUIRED');
  assert.ok(w.AdminAuth.calls.some(c => c.sensitive === true));
  assert.ok(w.api.DB.readAll('ADMIN_AUDIT').some(a => a.action === 'notifications_config'));
});

test('S05 ativação exige processador verificado e URL pública válida; revisão otimista e idempotência por operação', () => {
  const w = createNotificationsWorld();
  assert.throws(() => save(w, true, 'op_activate_000001', 0), e => e.code === 'WORKER_NOT_VERIFIED');
  w.heartbeat();
  const dev = createNotificationsWorld({ serviceUrl: 'https://script.google.com/macros/s/X/dev' }); dev.heartbeat();
  assert.throws(() => save(dev, true, 'op_activate_000001', 0), e => e.code === 'LINK_BASE_MISSING');
  const ok = save(w, true, 'op_activate_000002', 0);
  assert.equal(ok.config.enabled, true); assert.equal(ok.config.revision, 1);
  assert.equal(save(w, true, 'op_activate_000002', 0).replayed, true);                       // reenvio da mesma operação
  assert.throws(() => save(w, false, 'op_activate_000003', 0), e => e.code === 'STALE_CONFIG'); // revisão velha
  assert.throws(() => w.api.Notifications.saveConfig('adm', 'reauth', 'op_activate_000004', { enabled: 'sim', types: {}, expected_revision: 1 }), e => e.code === 'INVALID_INPUT');
  assert.throws(() => w.api.Notifications.saveConfig('adm', 'reauth', 'curto', { enabled: true, types: ALL_TYPES, expected_revision: 1 }), e => e.code === 'INVALID_INPUT');
});

test('S06 e-mail de teste só vai para a caixa verificada do próprio admin; sem destinatário informado; respeita a reserva', () => {
  const w = world(); const N = w.api.Notifications;
  const result = N.sendTest('adm', 'reauth', 'op_test_mail_000001', 'confirmed', 'vitima@example.test');   // 5º argumento extra é ignorado
  assert.equal(result.mode, 'real'); assert.equal(w.mail.sent.length, 1);
  assert.equal(w.mail.sent[0].to, 'admin@example.test'); assert.match(w.mail.sent[0].subject, /^\[EXEMPLO\] /);
  assert.equal(N.sendTest.length, 4);
  w.api.DB.updateRowByKey('USERS', 'user_id', 'adm', { email_verified: 'pending' }); w.api.AppCache.remove(w.api.AppCache.keys.userById('adm'));
  assert.throws(() => N.sendTest('adm', 'reauth', 'op_test_mail_000002', 'confirmed'), e => e.code === 'INVALID_STATE');
  w.api.DB.updateRowByKey('USERS', 'user_id', 'adm', { email_verified: 'verified' }); w.api.AppCache.remove(w.api.AppCache.keys.userById('adm'));
  w.mail.quota = 30;
  assert.throws(() => N.sendTest('adm', 'reauth', 'op_test_mail_000003', 'confirmed'), e => e.code === 'QUOTA_RESERVE');
});

test('S07 histórico: paginado, e-mail mascarado, sem telefone/HTML; filtros validados', () => {
  const w = world({ quota: 500 });
  for (let i = 0; i < 23; i++) seed(w, 'apt_s7_' + i, 'confirmed');
  w.run(); w.run();
  const page = w.api.Notifications.history('adm', '', { page: 1 });
  assert.equal(page.items.length, 20); assert.equal(page.total, 23); assert.equal(page.pages, 2);
  assert.equal(w.api.Notifications.history('adm', '', { page: 2 }).items.length, 3);
  const dump = JSON.stringify(page);
  assert.doesNotMatch(dump, /cliente\.um@example\.test|\+55|</); assert.match(page.items[0].recipient.email_masked, /•••/);
  assert.throws(() => w.api.Notifications.history('adm', '', { type: 'x' }), e => e.code === 'INVALID_INPUT');
  assert.throws(() => w.api.Notifications.history('adm', '', { status: 'x' }), e => e.code === 'INVALID_INPUT');
  assert.equal(w.api.Notifications.history('adm', '', { status: 'sent', type: 'appointment_confirmed' }).total, 23);
  assert.equal(w.api.Notifications.issues('adm', '', {}).total, 0);
});

test('S08 pré-visualização: 4 tipos, dados fictícios, sem destinatário real', () => {
  const w = world();
  for (const type of ['confirmed', 'rescheduled', 'cancelled', 'review']) {
    const p = w.api.Notifications.preview('adm', '', type);
    assert.equal(p.example, true); assert.ok(p.html.includes('<html') && p.text.length > 40); assert.doesNotMatch(p.html + p.text, /example\.test/);
  }
  assert.throws(() => w.api.Notifications.preview('adm', '', 'lembrete'), e => e.code === 'INVALID_INPUT');
});

/* ------------------------------------------------------------------------------------------------ templates */

const T = () => createNotificationsWorld().api.EmailTemplates;
const model = extra => Object.assign({ first_name: 'Ana', professional_name: 'Pedro', service_name: 'Corte masculino', price: 50, date: '2026-12-18', start: '09:00', end: '09:40', cta_url: 'https://script.google.com/macros/s/AK/exec?view=booking&appointment=apt_1' }, extra || {});

test('S09 templates escapam HTML hostil e removem URLs não https', () => {
  const evil = '<script>alert(1)</script>"\'><img src=x onerror=1>';
  for (const type of ['confirmed', 'rescheduled', 'cancelled', 'review']) {
    const out = T().render(type, model({ first_name: evil, professional_name: evil, service_name: evil, cta_url: 'javascript:alert(1)', maps_url: 'http://evil.test' }));
    assert.doesNotMatch(out.html, /<script|<img src=x|onerror=1>|javascript:|http:\/\/evil/i, type);
    assert.ok(out.html.includes('&lt;script&gt;'), type);
    assert.doesNotMatch(out.subject, /[\r\n<>]/);
  }
});

test('S10 templates: tabela, CSS inline, sem JS/SVG/imagem remota/pixel, texto equivalente, modo escuro', () => {
  for (const type of ['confirmed', 'rescheduled', 'cancelled', 'review']) {
    const out = T().render(type, model());
    assert.match(out.html, /<table/); assert.match(out.html, /style="/); assert.match(out.html, /prefers-color-scheme:\s*dark/); assert.match(out.html, /max-width:\s*600px/);
    assert.doesNotMatch(out.html, /<script|<svg|<img|<iframe|<form|url\(|@import|<link /i, type);
    assert.doesNotMatch(out.html, /http:\/\//); assert.match(out.html, /Agenda de Cortes/);
    assert.ok(out.text.includes('Pedro') || type === 'review' || type === 'cancelled' || out.text.length > 50);
    assert.doesNotMatch(out.text, /<[a-z]/i);
    assert.match(out.text, /https:\/\/script\.google\.com/);
  }
  const confirmed = T().render('confirmed', model());
  for (const needle of ['Sexta-feira, 18 de dezembro', '09:00', '09:40', 'Corte masculino', 'R$ 50,00', 'Ver meu agendamento']) assert.ok(confirmed.html.includes(needle), needle);
  assert.ok(confirmed.text.includes('Sexta-feira, 18 de dezembro'));
});

test('S11 campos opcionais ausentes não quebram nem exibem "undefined"/"null"', () => {
  for (const type of ['confirmed', 'rescheduled', 'cancelled', 'review']) {
    const out = T().render(type, { first_name: '', professional_name: '', service_name: '', date: '2026-12-18', start: '09:00', end: '', cta_url: '' });
    assert.doesNotMatch(out.html + out.text, /undefined|null|NaN/, type);
  }
});

/* ------------------------------------------------------------------------------------------------ ambiente / provedor */

test('S12 homologação: dry-run por padrão, nada sai; ID de planilha divergente bloqueia o worker', () => {
  const w = world(); seed(w, 'apt_s12', 'confirmed');
  w.props.set('APP_ENVIRONMENT', 'homologacao');
  w.props.set('HOMOLOGATION_SPREADSHEET_ID', 'outra_planilha');
  const blocked = w.run(); assert.equal(blocked.state, 'blocked'); assert.equal(blocked.error, 'HOMOLOGATION_MISMATCH'); assert.equal(w.mail.calls, 0);
  w.props.set('HOMOLOGATION_SPREADSHEET_ID', w.api.DB.getSpreadsheet().getId());
  const report = w.run(); assert.equal(report.simulated, 1); assert.equal(w.mail.calls, 0);
  assert.equal(w.queue()[0].status, 'suppressed'); assert.equal(w.queue()[0].last_error, 'DRY_RUN');
});

test('S13 envio real fora de produção só com autorização expressa E destinatário na allowlist', () => {
  const w = world({ quota: 500 }); seed(w, 'apt_s13a', 'confirmed'); seed(w, 'apt_s13b', 'confirmed', { client_user_id: 'cli_2' });
  w.props.set('APP_ENVIRONMENT', 'homologacao'); w.props.set('HOMOLOGATION_SPREADSHEET_ID', w.api.DB.getSpreadsheet().getId());
  w.props.set('NOTIFICATIONS_TEST_ALLOWLIST', 'cliente.um@example.test');
  w.run(); assert.equal(w.mail.calls, 0);                                           // allowlist sem autorização: continua dry-run
  const w2 = world({ quota: 500 }); seed(w2, 'apt_s13a', 'confirmed'); seed(w2, 'apt_s13b', 'confirmed', { client_user_id: 'cli_2' });
  w2.props.set('APP_ENVIRONMENT', 'homologacao'); w2.props.set('HOMOLOGATION_SPREADSHEET_ID', w2.api.DB.getSpreadsheet().getId());
  w2.props.set('NOTIFICATIONS_TEST_ALLOWLIST', 'cliente.um@example.test'); w2.props.set('NOTIFICATIONS_REAL_SEND_AUTHORIZED', 'true');
  w2.run(); assert.deepEqual(w2.mail.sent.map(m => m.to), ['cliente.um@example.test']);     // o outro destinatário foi simulado
});

test('S14 produção (padrão sem APP_ENVIRONMENT) usa o MailApp real; nome estrangeiro não é produção', () => {
  const w = world(); const E = w.api.EmailService;
  assert.equal(E.environment().production, true);
  w.props.set('APP_ENVIRONMENT', 'staging'); assert.equal(E.environment().production, false);
  w.props.set('APP_ENVIRONMENT', 'Produção'); assert.equal(E.environment().production, true);
});

test('S15 validação de endereço e mensagem: um único destinatário, sem injeção de cabeçalho; provedor não é chamado', () => {
  const w = world(); const E = w.api.EmailService;
  for (const bad of ['a@b.com, c@d.com', 'a@b.com;c@d.com', 'a@b.com\nbcc: x@y.com', '<a@b.com>', 'sem-arroba', 'a b@c.com', '']) assert.equal(E.isValidAddress(bad), false, bad);
  assert.equal(E.isValidAddress('ana@example.test'), true);
  assert.equal(E.send({ to: 'ana@example.test', subject: 'ok\nBcc: x@y.com', body: 'x' }).kind, 'invalid');
  assert.equal(E.send({ to: 'a@b.com,c@d.com', subject: 'ok', body: 'x' }).kind, 'invalid'); assert.equal(w.mail.calls, 0);
  assert.equal(E.classify(new Error('Service invoked too many times for one day: email.')).kind, 'quota');
  assert.equal(E.classify(new Error('Invalid email: foo')).kind, 'permanent');
  assert.equal(E.classify(new Error('timeout')).kind, 'ambiguous');
});

test('S16 URL base: /dev, http e hosts estranhos são rejeitados; allowlist explícita é aceita', () => {
  const w = createNotificationsWorld(); const N = w.api.Notifications;
  assert.equal(N.baseUrl(), 'https://script.google.com/macros/s/AKtest123/exec');
  for (const bad of ['http://script.google.com/macros/s/X/exec', 'https://evil.example/macros/s/X/exec', 'https://script.google.com/', 'javascript:alert(1)', 'https://script.google.com/macros/s/X/exec?x=<']) {
    w.props.set('NOTIFICATIONS_BASE_URL', bad); assert.equal(N.baseUrl(), '', bad);
  }
  w.props.set('NOTIFICATIONS_BASE_URL', 'https://agenda.exemplo.test/app'); assert.equal(N.baseUrl(), '');
  w.props.set('NOTIFICATIONS_ALLOWED_HOSTS', 'agenda.exemplo.test'); assert.equal(N.baseUrl(), 'https://agenda.exemplo.test/app');
});

test('S17 sem URL pública confiável o item aguarda (LINK_BASE_UNAVAILABLE) e não envia link inseguro', () => {
  const w = createNotificationsWorld({ serviceUrl: 'https://script.google.com/macros/s/X/dev' }); w.enable(); seed(w, 'apt_s17', 'confirmed');
  w.run(); assert.equal(w.mail.calls, 0); assert.equal(w.queue()[0].status, 'pending'); assert.equal(w.queue()[0].last_error, 'LINK_BASE_UNAVAILABLE');
});

test('S18 nenhuma chamada ao MailApp ocorre com ScriptLock retido', () => {
  const w = world({ quota: 500 }); seed(w, 'apt_s18', 'confirmed');
  w.mail.onSend = () => { assert.equal(w.h.lockStats.tryLock, w.h.lockStats.released, 'lock retido durante o envio'); };
  assert.equal(w.run().sent, 1);
});

test('S19 caminho do usuário não envia e-mail nem espera fila: confirmar/cancelar/remarcar não chamam MailApp', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id); w.reschedule('cli_1', b.appointment_id, w.day(4), '09:40'); w.cancel('cli_1', b.appointment_id);
  assert.equal(w.mail.calls, 0); assert.equal(w.queue().length, 0);
});

/* ------------------------------------------------------------------------------------------------ diagnóstico / migração / regressão */

test('S20 diagnóstico reporta a verdade: nunca executou, ativo, silencioso, gatilho ausente e incertos', () => {
  const w = createNotificationsWorld(); const D = () => w.api.Notifications.diagnostics();
  assert.equal(D().state, 'never_ran');
  w.heartbeat(); assert.equal(D().state, 'disabled');
  w.enable(); w.run(); assert.equal(D().state, 'active'); assert.ok(D().alerts.includes('TRIGGER_MISSING'));
  w.api.instalarGatilhoNotificacoesEmail_(); assert.ok(!D().alerts.includes('TRIGGER_MISSING')); assert.equal(D().trigger.status, 'installed');
  w.advance(11); assert.equal(D().state, 'silent'); assert.ok(D().alerts.includes('WORKER_SILENT'));
  w.triggers.push('processarNotificacoesEmail_'); assert.ok(D().alerts.includes('TRIGGER_DUPLICATED'));
});

test('S21 migração aditiva e idempotente: aba da fila criada, coluna notify_journal por último, dados preservados', () => {
  const w = createNotificationsWorld(); const b = w.book();
  w.api.DB.ensureInitialized(true); w.api.DB.ensureInitialized(true);
  assert.equal(w.apt(b.appointment_id).appointment_id, b.appointment_id);
  const headers = w.api.DB.SCHEMA.APPOINTMENTS; assert.equal(headers[headers.length - 2], 'notify_journal', 'notify_journal mantém a posição; a coluna da lista de espera foi acrescentada depois'); assert.equal(headers[headers.length - 1], 'waitlist_journal');
  assert.deepEqual([...w.api.DB.SCHEMA.NOTIFICATION_QUEUE.slice(0, 5)], ['notification_id', 'event_key', 'appointment_id', 'recipient_user_id', 'type']);
  assert.ok(!w.api.DB.SCHEMA.NOTIFICATION_QUEUE.some(c => /html|body|token|code|phone|email|name/i.test(c)));
});

test('S22 e-mails de autenticação seguem independentes da fila: Auth.gs não usa o módulo de notificações e envia de imediato', () => {
  const auth = read('Auth.gs');
  // Independência preservada: nenhuma dependência de configuração, fila, worker ou interruptores do módulo de notificações.
  assert.doesNotMatch(auth, /Notifications\.|NotificationQueue\.|EmailService\.(?!sendAccount\b)/);
  // Mesma identidade visual e mesmo transporte dos demais e-mails (EmailTemplates + EmailService.sendAccount), sem MailApp espalhado.
  assert.match(auth, /EmailTemplates\.render/); assert.match(auth, /EmailService\.sendAccount/);
  assert.doesNotMatch(auth, /MailApp\./);
  // O transporte imediato não passa pela fila nem pelo dry-run de ambiente (política anterior preservada).
  const service = read('EmailService.gs');
  const body = /function sendAccount\(message\) \{([\s\S]*?)\n  \}/.exec(service)[1];
  assert.doesNotMatch(body, /NotificationQueue|route\(|quota\(|budget\(/);
});

test('S23 apenas MailApp: sem GmailApp/Gmail API, sem provedores externos e sem rastreamento', () => {
  for (const file of ['EmailService.gs', 'EmailTemplates.gs', 'Notifications.gs', 'NotificationQueue.gs']) {
    const code = read(file);
    assert.doesNotMatch(code, /GmailApp|Gmail\.Users|UrlFetchApp|sendgrid|mailgun|postmark|ses\.amazonaws/i, file);
    assert.doesNotMatch(code, /<img[^>]+src=|tracking_pixel|utm_/i, file);
  }
});

test('S24 deep link no servidor: whitelist de view e id; sem acesso a dados no GET', () => {
  const code = read('Code.gs');
  assert.match(code, /viewParam === 'booking' \|\| viewParam === 'review'/);
  assert.match(code, /\[A-Za-z0-9_-\]\{3,80\}/);
});

test('S25 desativado: custo ~zero no fluxo de agendamento (sem diário, sem escrita extra)', () => {
  const w = createNotificationsWorld(); const b = w.book(); w.confirm(b.appointment_id);
  assert.equal(w.apt(b.appointment_id).notify_journal, ''); assert.equal(w.api.DB.readAll('NOTIFICATION_QUEUE').length, 0);
});

test('S26 corrupção de configuração cai no padrão seguro (desligado)', () => {
  const w = createNotificationsWorld(); w.props.set('NOTIFICATIONS_CONFIG_V1', '{quebrado');
  assert.equal(w.api.Notifications.config().enabled, false);
  w.props.set('NOTIFICATIONS_CONFIG_V1', JSON.stringify({ enabled: 'true' })); assert.equal(w.api.Notifications.config().enabled, false);
});
