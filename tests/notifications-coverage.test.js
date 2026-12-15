'use strict';
/** Notificações por e-mail — cenários complementares do plano de testes (rastreabilidade em docs/CONFIGURACAO_NOTIFICACOES.md). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createNotificationsWorld } = require('./helpers/notifications-world');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
function world(options) { const w = createNotificationsWorld(options); w.enable(); return w; }
const keys = (w, id) => w.journal(id).map(entry => entry.k);

test('C01 remarcação rejeitada (horário ocupado) não registra intenção nem notifica', () => {
  const w = world(); const a = w.book('cli_1', w.day(3), '09:00');
  w.api.Appointments.createAppointment('cli_2', { request_id: w.req(), date: w.day(4), start_time: '09:40', slug: 'pedro', service_id: 'svc_pro_1' });
  assert.throws(() => w.reschedule('cli_1', a.appointment_id, w.day(4), '09:40'), e => e.code === 'SLOT_TAKEN');
  assert.equal(w.journal(a.appointment_id).length, 0); w.run(); assert.equal(w.mail.sent.length, 0);
});

test('C02 remarcações sucessivas geram chaves distintas; reconfirmar após remarcar gera nova chave; nada é apagado antes de reconciliar', () => {
  const w = world(); const a = w.book(); w.confirm(a.appointment_id);
  w.reschedule('cli_1', a.appointment_id, w.day(4), '09:40');
  w.reschedule('cli_1', a.appointment_id, w.day(5), '10:20');
  const afterResched = keys(w, a.appointment_id);
  assert.equal(new Set(afterResched).size, 3);
  if (w.apt(a.appointment_id).status !== 'confirmed') w.confirm(a.appointment_id);
  const all = keys(w, a.appointment_id);
  assert.equal(new Set(all).size, all.length); assert.ok(all.length >= 4, all.join(','));       // intenções acumuladas, sem sobrescrever
  assert.equal(w.queue().length, 0);
});

test('C03 repetir a mesma transição não duplica a intenção (confirmar duas vezes, cancelar duas vezes)', () => {
  const w = world(); const a = w.book(); w.confirm(a.appointment_id); w.confirm(a.appointment_id);
  assert.equal(w.journal(a.appointment_id).length, 1);
  const cancelReq = w.req();
  w.api.Appointments.cancelMyAppointment('cli_1', a.appointment_id, { request_id: cancelReq });
  w.api.Appointments.cancelMyAppointment('cli_1', a.appointment_id, { request_id: cancelReq });   // repetição idempotente
  assert.equal(w.journal(a.appointment_id).filter(e => e.t === 'cancelled').length, 1);
  assert.throws(() => w.api.Appointments.cancelMyAppointment('cli_2', a.appointment_id, { request_id: w.req() }), e => e.code === 'NOT_FOUND');
  w.run(); assert.equal(w.mail.sent.filter(m => /cancelado/i.test(m.subject)).length, 1);
});

test('C04 recordIntent é idempotente por chave (escritas concorrentes da mesma transição não duplicam)', () => {
  const w = world(); const row = w.appointment('apt_c4', { status: 'confirmed' });
  const first = w.api.Notifications.recordIntent(row, 'confirmed', { revision: 'rev_1', at: w.Utils.nowIso() });
  const second = w.api.Notifications.recordIntent(Object.assign({}, row, first), 'confirmed', { revision: 'rev_1', at: w.Utils.nowIso() });
  assert.ok(first.notify_journal); assert.equal(Object.keys(second).length, 0);
});

test('C05 no-show, expiração e cancelamento não geram convite de avaliação; conclusão sem pagamento gera', () => {
  const w = world();
  const noShow = w.past('apt_c5a', { appointment_date: w.day(-1) }); w.setStatus(noShow.appointment_id, 'no_show');
  assert.equal(w.journal(noShow.appointment_id).filter(e => e.t === 'review').length, 0);
  const expired = w.appointment('apt_c5b', { appointment_date: w.day(-2), status: 'expired' });
  assert.equal(w.journal(expired.appointment_id).length, 0);
  const done = w.past('apt_c5c'); w.setStatus(done.appointment_id, 'completed');   // nenhum pagamento registrado
  assert.equal(w.journal(done.appointment_id).filter(e => e.t === 'review').length, 1);
  assert.equal(w.api.DB.readAll('PAYMENTS').length, 0);
});

test('C06 mudança posterior de preço no catálogo não altera o preço apresentado no e-mail', () => {
  const w = world(); const a = w.book(); w.confirm(a.appointment_id);
  w.api.DB.updateRowByKey('SERVICES', 'id', 'svc_pro_1', { price: '99' });
  w.api.AppCache.bumpPlatformVersion && w.api.AppCache.bumpPlatformVersion(['catalog']);
  w.run(); assert.match(w.mail.sent[0].body, /R\$\s?50,00/); assert.doesNotMatch(w.mail.sent[0].body, /99,00/);
});

test('C07 painel e assistente de IA usam as mesmas funções de agendamento (regra única de eventos)', () => {
  const conversation = read('Conversation.gs');
  for (const call of ['Appointments.cancelMyAppointment', 'Appointments.reschedule']) assert.ok(conversation.includes(call), call);
  assert.doesNotMatch(conversation, /updateRowByKey\(\s*'APPOINTMENTS'/);
  assert.doesNotMatch(conversation, /notify_journal|Notifications\./);                       // a IA nunca grava intenções por conta própria
  const appointments = read('Appointments.gs');
  assert.equal((appointments.match(/Notifications\.recordIntent/g) || []).length, 2);        // change_ (cancelar/remarcar) e updateStatusAdmin
});

test('C08 dois workers aninhados: o segundo vê o lease e não reenvia', () => {
  const w = world(); const a = w.book(); w.confirm(a.appointment_id);
  let nested = null; w.mail.onSend = () => { w.mail.onSend = null; nested = w.run(); };
  w.run();
  assert.equal(nested.state, 'busy'); assert.equal(w.mail.sent.length, 1);
});

test('C09 conta suspensa ou removida não recebe', () => {
  for (const patch of [{ status: 'suspended' }, { status: 'blocked' }]) {
    const w = world(); const a = w.book(); w.confirm(a.appointment_id); w.api.Notifications.reconcile();
    w.api.DB.updateRowByKey('USERS', 'user_id', 'cli_1', patch); w.api.AppCache.remove(w.api.AppCache.keys.userById('cli_1'));
    w.run(); assert.equal(w.mail.sent.length, 0); assert.equal(w.queue()[0].last_error, 'RECIPIENT_INACTIVE');
  }
});

test('C10 recursos de outro cliente: detalhe de avaliação e alteração respondem NOT_FOUND', () => {
  const w = world(); const a = w.past('apt_c10'); w.setStatus(a.appointment_id, 'completed');
  assert.throws(() => w.api.Reviews.detail('cli_2', a.appointment_id), e => e.code === 'NOT_FOUND');
  assert.equal(w.api.Reviews.detail('cli_1', a.appointment_id).eligible, true);
});

test('C11 GET (doGet) não executa mutações e valida o deep link', () => {
  const code = read('Code.gs'); const start = code.indexOf('function doGet'); const end = code.indexOf('\nfunction ', start + 10);
  // doGet delega a abertura da página pública a buildPublicBoot_ (também usada por apiGetBootstrap): as duas são GET/leitura.
  const bootStart = code.indexOf('function buildPublicBoot_'), bootEnd = code.indexOf('\nfunction ', bootStart + 10);
  const body = code.slice(start, end) + code.slice(bootStart, bootEnd);
  assert.match(code.slice(start, end), /buildPublicBoot_\(params\)/);
  assert.doesNotMatch(body, /updateRowByKey|appendRows|deleteRow|MailApp|Reviews\.submit|Appointments\.(cancel|reschedule|create|update)/);
  assert.match(body, /deepLink/);
});

test('C12 métricas distinguem aceite do provedor de simulação, falha e incerteza (nada chama entrega)', () => {
  const w = world({ quota: 500 }); const a = w.book(); w.confirm(a.appointment_id);
  w.props.set('APP_ENVIRONMENT', 'homologacao'); w.props.set('HOMOLOGATION_SPREADSHEET_ID', w.api.DB.getSpreadsheet().getId());
  w.run(); const m = w.api.Notifications.overview('adm', '').metrics;
  assert.equal(m.sent_today, 0); assert.equal(m.suppressed, 1);                    // dry-run não é contado como enviado
  assert.ok(!('delivered' in m) && !('delivered_today' in m));
  assert.doesNotMatch(read('Notifications.gs'), /delivered_today|entregues/i);
});

test('C13 autenticação e avisos comerciais mantêm seus contratos: reserva e módulo independentes', () => {
  assert.equal(createNotificationsWorld().api.EmailService.reserve(), 30);
  const maintenance = read('PlatformMaintenance.gs');
  assert.match(maintenance, /NOTICE_MAIL_RESERVE\s*=\s*30/);
  assert.doesNotMatch(read('Auth.gs'), /NotificationQueue|Notifications\./);
});

test('C14 reativar o módulo (ou o tipo) não faz backfill de eventos do período desligado', () => {
  const w = world(); const a = w.book(); w.confirm(a.appointment_id); w.run();
  w.disable(); const b = w.appointment('apt_c14', { client_user_id: 'cli_2', status: 'confirmed' });
  assert.equal(Object.keys(w.api.Notifications.recordIntent(b, 'confirmed', { revision: 'r1', at: w.Utils.nowIso() })).length, 0);    // desligado: sem intenção
  w.advance(2); w.enable(); w.run();
  assert.equal(w.mail.sent.length, 1); assert.equal(w.queue().length, 1);
});
