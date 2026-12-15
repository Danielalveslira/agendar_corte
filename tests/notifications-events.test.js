'use strict';
/** Notificações por e-mail — eventos, integridade da intenção (outbox) e elegibilidade. Nenhum e-mail real: MailApp é simulado. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotificationsWorld } = require('./helpers/notifications-world');

function world(options) { const w = createNotificationsWorld(options); w.enable(); return w; }
const types = w => w.queue().map(row => row.type);
const statusOf = (w, id) => w.queueOf(id).map(row => row.status + ':' + row.last_error);

test('N01 confirmação pelo profissional gera 1 e-mail com link de agendamento e dados do atendimento', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  const report = w.run();
  assert.equal(report.sent, 1); assert.equal(w.mail.sent.length, 1);
  const mail = w.mail.sent[0];
  assert.equal(mail.to, 'cliente.um@example.test'); assert.match(mail.subject, /Agendamento confirmado/);
  assert.match(mail.htmlBody, new RegExp('view=booking&(amp;)?appointment=' + b.appointment_id));
  assert.match(mail.body, /09:00/); assert.match(mail.body, /Corte masculino/);
  assert.equal(w.queueOf(b.appointment_id)[0].status, 'sent');
});

test('N02 criação (scheduled) não confirma nada: nenhum e-mail', () => {
  const w = world(); const b = w.book();
  assert.equal(w.journal(b.appointment_id).length, 0);
  assert.equal(w.run().reserved, 0); assert.equal(w.mail.sent.length, 0);
});

test('N03 reprocessar a mesma intenção (diário restaurado) não cria 2º item nem 2º e-mail', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  const saved = w.apt(b.appointment_id).notify_journal;
  w.api.Notifications.reconcile();
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', b.appointment_id, { notify_journal: saved });   // simula falha após a fila e antes de limpar o diário
  const again = w.api.Notifications.reconcile();
  assert.equal(again.created, 0); assert.equal(again.deduped, 1);
  w.run(); w.run();
  assert.equal(w.queueOf(b.appointment_id).length, 1); assert.equal(w.mail.sent.length, 1);
});

test('N04 remarcação pelo cliente gera e-mail com horário novo e anterior', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  w.reschedule('cli_1', b.appointment_id, w.day(4), '09:40');
  w.run();
  const sent = w.mail.sent.filter(m => /remarcado/i.test(m.subject));
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /09:40/); assert.match(sent[0].body, /09:00/);
});

test('N05 cancelamento pelo cliente gera e-mail e substitui confirmação ainda não enviada', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  w.cancel('cli_1', b.appointment_id);
  w.run();
  assert.deepEqual(w.subjects().map(s => s.split(' —')[0]), ['Agendamento cancelado']);
  const rows = w.queueOf(b.appointment_id);
  assert.ok(rows.some(row => row.type === 'appointment_confirmed' && row.status === 'suppressed' && /SUPERSEDED/.test(row.last_error)));
});

test('N06 cancelamento pelo profissional também notifica o cliente', () => {
  const w = world(); const b = w.book(); w.setStatus(b.appointment_id, 'cancelled');
  w.run();
  assert.equal(w.mail.sent.length, 1); assert.match(w.mail.sent[0].subject, /cancelado/i);
});

test('N07 conclusão efetiva gera convite de avaliação com link de avaliação; não duplica', () => {
  const w = world(); const b = w.past('apt_rev_1');
  w.setStatus(b.appointment_id, 'completed');
  w.run(); w.run();
  const review = w.mail.sent.filter(m => /Como foi seu atendimento/.test(m.subject));
  assert.equal(review.length, 1);
  assert.match(review[0].htmlBody, new RegExp('view=review&(amp;)?appointment=' + b.appointment_id));
});

test('N08 avaliação já registrada antes do envio suprime o convite', () => {
  const w = world(); const b = w.past('apt_rev_2'); w.setStatus(b.appointment_id, 'completed');
  w.api.DB.appendRows('REVIEWS', [{ review_id: 'rev_1', appointment_id: b.appointment_id, professional_id: 'pro_1', client_user_id: 'cli_1', rating: '5', comment: '', created_at: w.Utils.nowIso() }]);
  w.run();
  assert.equal(w.mail.sent.length, 0); assert.deepEqual(statusOf(w, b.appointment_id), ['suppressed:ALREADY_REVIEWED']);
});

test('N09 módulo desativado (padrão seguro): nenhuma intenção, fila ou e-mail', () => {
  const w = createNotificationsWorld(); const b = w.book(); w.confirm(b.appointment_id);
  assert.equal(w.journal(b.appointment_id).length, 0);
  assert.equal(w.run().state, 'disabled'); assert.equal(w.queue().length, 0); assert.equal(w.mail.calls, 0);
});

test('N10 tipo desligado não gera intenção; os demais continuam', () => {
  const w = createNotificationsWorld(); w.enable({ confirmed: false });
  const b = w.book(); w.confirm(b.appointment_id); assert.equal(w.journal(b.appointment_id).length, 0);
  w.cancel('cli_1', b.appointment_id); w.run();
  assert.deepEqual(types(w), ['appointment_cancelled']);
});

test('N11 sem backfill: eventos anteriores à ativação nunca são enviados', () => {
  const w = createNotificationsWorld(); const b = w.book(); w.confirm(b.appointment_id);
  w.advance(1); w.enable();
  w.run(); assert.equal(w.mail.sent.length, 0); assert.equal(w.queue().length, 0);
});

test('N12 intenção antiga no diário (anterior à ativação) é descartada na reconciliação', () => {
  const w = createNotificationsWorld(); const b = w.book(); w.confirm(b.appointment_id);
  w.enable(); const old = [{ k: 'appointment:' + b.appointment_id + ':confirmed:old', t: 'confirmed', a: b.appointment_id, u: 'cli_1', at: w.Utils.shiftIso ? '' : '2020-01-01T00:00:00', r: 'old', p: {} }];
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', b.appointment_id, { notify_journal: JSON.stringify(old) });
  const report = w.api.Notifications.reconcile();
  assert.equal(report.dropped, 1); assert.equal(w.queue().length, 0); assert.equal(w.journal(b.appointment_id).length, 0);
});

test('N13 e-mail não verificado, pendente ou legado não recebe notificação', () => {
  for (const id of ['cli_pending', 'cli_legacy']) {
    const w = world(); const row = w.appointment('apt_' + id, { client_user_id: id, status: 'confirmed' });
    w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', row.appointment_id, w.api.Notifications.recordIntent(row, 'confirmed', { revision: row.last_request_id, at: w.Utils.nowIso() }));
    w.run();
    assert.equal(w.mail.sent.length, 0, id); assert.deepEqual(statusOf(w, row.appointment_id), ['suppressed:EMAIL_NOT_VERIFIED']);
  }
});

test('N14 troca do e-mail da conta entre o evento e o envio suprime (RECIPIENT_CHANGED)', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id); w.api.Notifications.reconcile();
  w.api.DB.updateRowByKey('USERS', 'user_id', 'cli_1', { email: 'outro@example.test' });
  w.api.AppCache.remove(w.api.AppCache.keys.userById('cli_1'));
  w.run();
  assert.equal(w.mail.sent.length, 0); assert.deepEqual(statusOf(w, b.appointment_id), ['suppressed:RECIPIENT_CHANGED']);
});

test('N15 convite de avaliação expira após 7 dias; cancelamento após 24 h', () => {
  const w = world(); const a = w.past('apt_rev_3'); w.setStatus(a.appointment_id, 'completed'); w.api.Notifications.reconcile();
  const c = w.appointment('apt_cancel_exp', { client_user_id: 'cli_2', status: 'cancelled' });
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', c.appointment_id, w.api.Notifications.recordIntent(c, 'cancelled', { revision: 'req_x_0000000001', at: w.Utils.nowIso() }));
  w.api.Notifications.reconcile();
  w.advance(25 * 60); w.run();
  assert.ok(w.queueOf(c.appointment_id).every(r => r.status === 'suppressed' && r.last_error === 'EXPIRED'));
  assert.equal(w.queueOf(a.appointment_id)[0].status, 'sent');   // ainda dentro dos 7 dias
});

test('N16 confirmação/remarcação não são enviadas depois do início do atendimento', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id); w.api.Notifications.reconcile();
  w.advance(5 * 24 * 60); w.run();
  assert.equal(w.mail.sent.length, 0); assert.deepEqual(statusOf(w, b.appointment_id), ['suppressed:EXPIRED']);
});

test('N17 a intenção é gravada na MESMA linha do atendimento e a operação não depende da fila', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  assert.equal(w.queue().length, 0);                        // nada materializado dentro do fluxo do usuário
  assert.equal(w.journal(b.appointment_id).length, 1);
  assert.equal(w.apt(b.appointment_id).status, 'confirmed');
  assert.equal(w.mail.calls, 0);                            // nenhum envio no caminho do usuário
});

test('N18 falha ao gravar a fila preserva a intenção e a próxima reconciliação conclui', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  const original = w.api.NotificationQueue.materialize;
  w.api.NotificationQueue.materialize = () => { throw new Error('SHEETS_DOWN'); };
  assert.equal(w.run().state, 'error');
  w.api.NotificationQueue.materialize = original;
  assert.equal(w.journal(b.appointment_id).length, 1);
  assert.equal(w.run().sent, 1); assert.equal(w.journal(b.appointment_id).length, 0);
});

test('N19 cancelamento antes de confirmar em fila: apenas o cancelamento chega ao cliente', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id); w.setStatus(b.appointment_id, 'cancelled');
  w.run(); w.run();
  assert.deepEqual(w.subjects().map(s => s.split(' —')[0]), ['Agendamento cancelado']);
});

test('N20 evento de outro cliente não vaza: destinatário é sempre o dono do atendimento', () => {
  const w = world(); const b = w.book('cli_1'); w.confirm(b.appointment_id); w.api.Notifications.reconcile();
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', b.appointment_id, { client_user_id: 'cli_2' });
  w.run();
  assert.equal(w.mail.sent.length, 0); assert.deepEqual(statusOf(w, b.appointment_id), ['suppressed:RECIPIENT_MISMATCH']);
});
