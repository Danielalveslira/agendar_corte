'use strict';
/** Notificações por e-mail — fila, leases, retries, falhas do provedor, cota, prioridade e retenção (provedor simulado). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotificationsWorld } = require('./helpers/notifications-world');

function world(options) { const w = createNotificationsWorld(options); w.enable(); return w; }
/** Cria um atendimento cru + intenção do tipo pedido e reconcilia. */
function seed(w, id, type, extra) {
  const row = w.appointment(id, Object.assign({ client_user_id: 'cli_1',
    status: type === 'cancelled' ? 'cancelled' : (type === 'review' ? 'completed' : 'confirmed'),
    appointment_date: type === 'review' ? w.day(-1) : w.day(3) }, extra || {}));
  const patch = w.api.Notifications.recordIntent(row, type, { revision: type === 'cancelled' ? 'req_cancel_' + id : row.last_request_id, at: w.Utils.nowIso() });
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', id, patch);
  return row;
}
const row0 = w => w.queue()[0];

test('Q01 falha ambígua do provedor vira uncertain e NUNCA é reenviada automaticamente', () => {
  const w = world(); seed(w, 'apt_q1', 'confirmed'); w.mail.failWith = 'Service unavailable: Gmail';
  const first = w.run(); assert.equal(first.uncertain, 1);
  assert.equal(row0(w).status, 'uncertain'); assert.equal(row0(w).last_error, 'PROVIDER_UNKNOWN');
  w.mail.failWith = null; w.advance(120); w.run(); w.run();
  assert.equal(w.mail.calls, 1); assert.equal(w.mail.sent.length, 0); assert.equal(row0(w).status, 'uncertain');
});

test('Q02 recusa por cota do provedor adia 30 min sem consumir tentativa e depois envia', () => {
  const w = world(); seed(w, 'apt_q2', 'confirmed'); w.mail.failWith = 'Service invoked too many times for one day: email.';
  w.run(); const r = row0(w);
  assert.equal(r.status, 'pending'); assert.equal(r.attempts, '0'); assert.equal(r.last_error, 'PROVIDER_QUOTA');
  assert.ok(w.api.NotificationQueue.minutesBetween(r.updated_at, r.next_attempt_at) >= 29.9);
  w.mail.failWith = null; w.run(); assert.equal(w.mail.sent.length, 0);        // ainda dentro do adiamento
  w.advance(31); w.run(); assert.equal(w.mail.sent.length, 1); assert.equal(row0(w).status, 'sent');
});

test('Q03 destinatário recusado pelo provedor é falha definitiva (failed), sem retry', () => {
  const w = world(); seed(w, 'apt_q3', 'confirmed'); w.mail.failWith = 'Invalid email: x';
  w.run(); w.advance(120); w.run();
  assert.equal(row0(w).status, 'failed'); assert.equal(row0(w).last_error, 'INVALID_RECIPIENT'); assert.equal(w.mail.calls, 1);
});

test('Q04 lease vencida na fase reserved volta para pending e é enviada (nada havia saído)', () => {
  const w = world(); seed(w, 'apt_q4', 'confirmed'); w.api.Notifications.reconcile();
  const r = row0(w);
  w.api.DB.updateRowByKey('NOTIFICATION_QUEUE', 'notification_id', r.notification_id, { status: 'processing', phase: 'reserved', lease_id: 'wrk_dead', processing_until: w.api.NotificationQueue.shift(w.Utils.nowIso(), 7) });
  w.advance(8); const report = w.run();
  assert.equal(report.recovered, 1); assert.equal(w.mail.sent.length, 1); assert.equal(row0(w).status, 'sent');
});

test('Q05 lease vencida na fase sending vira uncertain (o envio pode ter ocorrido) e não reenvia', () => {
  const w = world(); seed(w, 'apt_q5', 'confirmed'); w.api.Notifications.reconcile();
  w.api.DB.updateRowByKey('NOTIFICATION_QUEUE', 'notification_id', row0(w).notification_id, { status: 'processing', phase: 'sending', attempts: '1', lease_id: 'wrk_dead', processing_until: w.api.NotificationQueue.shift(w.Utils.nowIso(), 7) });
  w.advance(8); const report = w.run();
  assert.equal(report.uncertain, 1); assert.equal(row0(w).status, 'uncertain'); assert.equal(row0(w).last_error, 'LEASE_EXPIRED_AFTER_SEND_START'); assert.equal(w.mail.calls, 0);
});

test('Q06 enviou mas não conseguiu gravar o resultado: nunca reenvia; fica uncertain', () => {
  const w = world(); seed(w, 'apt_q6', 'confirmed');
  w.mail.onSend = () => w.api.DB.updateRowByKey('NOTIFICATION_QUEUE', 'notification_id', row0(w).notification_id, { lease_id: 'wrk_other' });   // outra instância toma a lease
  const report = w.run();
  assert.equal(report.persist_failed, 1); assert.equal(report.uncertain, 1); assert.equal(w.mail.sent.length, 1);
  w.mail.onSend = null; w.advance(10); w.run(); w.run();
  assert.equal(w.mail.sent.length, 1);
});

test('Q07 dois workers simultâneos: o segundo vê a lease do worker e não faz nada', () => {
  const w = world(); seed(w, 'apt_q7', 'confirmed');
  w.props.set('NOTIF_WORKER_LEASE', 'wrk_other|' + (Date.now() + 120000));
  assert.equal(w.run().state, 'busy'); assert.equal(w.mail.calls, 0);
  w.advance(10); assert.equal(w.run().state, 'ok'); assert.equal(w.mail.sent.length, 1);
});

test('Q08 reconciliação concorrente repetida é idempotente (1 item por event_key)', () => {
  const w = world(); seed(w, 'apt_q8', 'confirmed');
  const a = w.api.Notifications.reconcile(), b = w.api.Notifications.reconcile();
  assert.equal(a.created, 1); assert.equal(b.created, 0); assert.equal(w.queue().length, 1);
});

test('Q09 falha transitória ANTES do envio faz retry com backoff 5/15/60 e esgota em 4 tentativas', () => {
  const w = world(); seed(w, 'apt_q9', 'confirmed'); w.api.Notifications.reconcile();
  const original = w.api.DB.readByKey;
  w.api.DB.readByKey = (sheet, ...rest) => { if (sheet === 'APPOINTMENTS') throw new Error('SHEETS_TIMEOUT'); return original(sheet, ...rest); };
  const waits = [];
  for (let i = 0; i < 4; i++) {
    w.run(); const r = row0(w);
    if (r.status === 'retry_wait') { waits.push(Math.round(w.api.NotificationQueue.minutesBetween(r.updated_at, r.next_attempt_at))); w.advance(waits[waits.length - 1] + 1); }
  }
  w.api.DB.readByKey = original;
  assert.equal(waits.length, 3);
  assert.ok(waits[0] >= 5 && waits[0] <= 6, String(waits)); assert.ok(waits[1] >= 15 && waits[1] <= 18, String(waits)); assert.ok(waits[2] >= 60 && waits[2] <= 72, String(waits));
  assert.equal(row0(w).status, 'failed'); assert.equal(row0(w).last_error, 'MAX_ATTEMPTS'); assert.equal(w.mail.calls, 0);
});

test('Q10 retry não ultrapassa a expiração do item', () => {
  const w = world(); seed(w, 'apt_q10', 'cancelled'); w.api.Notifications.reconcile();
  w.api.DB.updateRowByKey('NOTIFICATION_QUEUE', 'notification_id', row0(w).notification_id, { expires_at: w.api.NotificationQueue.shift(w.Utils.nowIso(), 2) });
  const original = w.api.DB.readByKey;
  w.api.DB.readByKey = (sheet, ...rest) => { if (sheet === 'APPOINTMENTS') throw new Error('SHEETS_TIMEOUT'); return original(sheet, ...rest); };
  w.run(); w.api.DB.readByKey = original;
  assert.equal(row0(w).status, 'suppressed'); assert.equal(row0(w).last_error, 'EXPIRED');
});

test('Q11 lote limitado: no máximo 15 envios por execução; o restante segue na fila', () => {
  const w = world({ quota: 500 });
  for (let i = 0; i < 20; i++) seed(w, 'apt_q11_' + i, 'confirmed');
  assert.equal(w.run().sent, 15); assert.equal(w.mail.sent.length, 15);
  assert.equal(w.run().sent, 5); assert.equal(w.mail.sent.length, 20);
});

test('Q12 cota: a reserva de 30 é preservada (cota 31 envia apenas 1; cota 30 envia 0)', () => {
  const w = world({ quota: 31 });
  for (let i = 0; i < 3; i++) seed(w, 'apt_q12_' + i, 'confirmed');
  assert.equal(w.run().sent, 1); assert.equal(w.mail.quota, 30);
  assert.equal(w.run().sent, 0); assert.equal(w.mail.calls, 1);
  assert.equal(w.api.NotificationQueue.stats(w.today).queued, 2);
});

test('Q13 cota desconhecida é fail-closed: nenhum envio e sinalização', () => {
  const w = world(); seed(w, 'apt_q13', 'confirmed'); w.mail.quotaThrows = true;
  const report = w.run(); assert.equal(report.sent, 0); assert.equal(report.quota_unknown, true); assert.equal(w.mail.calls, 0);
  assert.equal(row0(w).status, 'pending');
});

test('Q14 prioridade: cancelamento > remarcação > confirmação > avaliação', () => {
  const w = world({ quota: 34 });   // orçamento 4
  seed(w, 'apt_q14_r', 'review'); seed(w, 'apt_q14_c', 'confirmed'); seed(w, 'apt_q14_x', 'cancelled');
  const rescheduled = w.appointment('apt_q14_s', { status: 'scheduled' });
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', 'apt_q14_s', w.api.Notifications.recordIntent(rescheduled, 'rescheduled', { revision: 'req_resched_0001', at: w.Utils.nowIso(), after: rescheduled }));
  w.run();
  assert.deepEqual(w.subjects().map(s => s.split(' —')[0]), ['Agendamento cancelado', 'Seu agendamento foi remarcado', 'Agendamento confirmado', 'Como foi seu atendimento?']);
});

test('Q15 anti-starvation: avaliação antiga passa à frente de confirmação nova, mas não de cancelamento novo', () => {
  const { score } = createNotificationsWorld().api.NotificationQueue;
  const now = '2026-12-14T12:00:00', old = '2026-12-13T12:00:00';
  const review = { priority: '4', scheduled_at: old }, confirm = { priority: '3', scheduled_at: now }, cancel = { priority: '1', scheduled_at: now };
  assert.ok(score(review, now) < score(confirm, now)); assert.ok(score(cancel, now) <= score(review, now));
});

test('Q16 perda de cache e do cursor não duplica envios', () => {
  const w = world(); seed(w, 'apt_q16', 'confirmed'); w.run();
  w.props.delete('NOTIF_QUEUE_CURSOR'); w.api.AppCache.bumpPlatformVersion && w.api.AppCache.bumpPlatformVersion(['campaigns']);
  w.run(); w.run(); assert.equal(w.mail.sent.length, 1);
});

test('Q17 retenção de 90 dias remove só terminais antigos, ajusta o cursor e não ressuscita eventos', () => {
  const w = world(); seed(w, 'apt_q17a', 'confirmed'); w.run();
  const old = w.api.NotificationQueue.shift(w.Utils.nowIso(), -91 * 1440);
  w.api.DB.updateRowByKey('NOTIFICATION_QUEUE', 'notification_id', row0(w).notification_id, { created_at: old });
  seed(w, 'apt_q17b', 'confirmed');
  const result = w.api.Notifications.dailyMaintenance();
  assert.equal(result.purged, 1); assert.equal(w.queue().length, 1); assert.equal(w.queue()[0].appointment_id, 'apt_q17b');
  w.api.Notifications.reconcile(); w.run(); w.run();
  assert.equal(w.queue().length, 1); assert.equal(w.mail.sent.length, 2);      // a 1ª já foi enviada; a 2ª enviada agora; nenhuma reenviada
});

test('Q18 retenção não remove item aberto, mesmo antigo', () => {
  const w = world(); seed(w, 'apt_q18', 'confirmed'); w.api.Notifications.reconcile();
  w.api.DB.updateRowByKey('NOTIFICATION_QUEUE', 'notification_id', row0(w).notification_id, { created_at: w.api.NotificationQueue.shift(w.Utils.nowIso(), -91 * 1440) });
  assert.equal(w.api.NotificationQueue.purge().value.purged, 0);
});

test('Q19 orçamento de tempo: itens além do tempo voltam a pending sem consumir tentativa', () => {
  const w = world({ quota: 500 });
  for (let i = 0; i < 5; i++) seed(w, 'apt_q19_' + i, 'confirmed');
  w.mail.onSend = () => { w.clock.offset += 1000; };
  const report = w.run({ runtimeMs: 500 });
  assert.ok(report.sent >= 1 && report.sent < 5); assert.ok(report.deferred_other >= 1);
  assert.ok(w.queue().filter(r => r.status === 'pending').every(r => r.attempts === '0'));
  w.mail.onSend = null; w.run(); assert.equal(w.mail.sent.length, 5);
});

test('Q20 pausa operacional: nada é enviado nem descartado; retomar processa', () => {
  const w = world(); seed(w, 'apt_q20', 'confirmed'); w.api.pausarNotificacoesEmail_();
  assert.equal(w.run().state, 'paused'); assert.equal(w.mail.calls, 0);
  w.api.retomarNotificacoesEmail_(); assert.equal(w.run().sent, 1);
});

test('Q21 desativar o módulo suprime pendências com motivo; reativar não as reenvia', () => {
  const w = world(); seed(w, 'apt_q21', 'confirmed'); w.api.Notifications.reconcile();
  w.heartbeat();
  const cfg = w.api.Notifications.config();
  w.api.Notifications.saveConfig('adm', 'reauth', 'op_disable_0000001', { enabled: false, types: { confirmed: true, rescheduled: true, cancelled: true, review: true }, expected_revision: cfg.revision });
  assert.equal(row0(w).status, 'suppressed'); assert.equal(row0(w).last_error, 'MODULE_DISABLED');
  w.enable(); w.run(); assert.equal(w.mail.calls, 0);
});

test('Q22 reprocessar falha definitiva reabre o item; incerto exige confirmação e motivo; auditoria registrada', () => {
  const w = world(); seed(w, 'apt_q22', 'confirmed'); w.mail.failWith = 'Service unavailable'; w.run(); w.mail.failWith = null;
  const id = row0(w).notification_id;
  assert.throws(() => w.api.Notifications.reprocess('adm', 'reauth', 'op_reproc_000001', id, {}), e => e.code === 'INVALID_INPUT');
  assert.throws(() => w.api.Notifications.reprocess('adm', 'reauth', 'op_reproc_000002', id, { confirm_duplicate_risk: true, reason: 'curto' }), e => e.code === 'INVALID_INPUT');
  assert.throws(() => w.api.Notifications.reprocess('adm', '', 'op_reproc_000003', id, { confirm_duplicate_risk: true, reason: 'cliente confirmou que não recebeu' }), e => e.code === 'REAUTH_REQUIRED');
  const done = w.api.Notifications.reprocess('adm', 'reauth', 'op_reproc_000004', id, { confirm_duplicate_risk: true, reason: 'cliente confirmou que não recebeu' });
  assert.equal(done.previous_status, 'uncertain');
  assert.equal(w.api.Notifications.reprocess('adm', 'reauth', 'op_reproc_000004', id, { confirm_duplicate_risk: true, reason: 'cliente confirmou que não recebeu' }).replayed, true);
  w.run(); assert.equal(w.mail.sent.length, 1); assert.equal(row0(w).status, 'sent');
  assert.ok(w.api.DB.readAll('ADMIN_AUDIT').some(a => a.action === 'notifications_reprocess'));
  assert.throws(() => w.api.Notifications.reprocess('adm', 'reauth', 'op_reproc_000005', id, {}), e => e.code === 'INVALID_STATE');   // enviado não é reprocessável
});

test('Q23 mudança de e-mail do cliente DURANTE a espera não envia ao endereço antigo', () => {
  const w = world(); seed(w, 'apt_q23', 'confirmed'); w.api.Notifications.reconcile();
  w.api.DB.updateRowByKey('USERS', 'user_id', 'cli_1', { email: 'novo@example.test' }); w.api.AppCache.remove(w.api.AppCache.keys.userById('cli_1'));
  w.run(); assert.equal(w.mail.sent.length, 0);
});

test('Q24 gatilho: instalação idempotente (1 gatilho), remove duplicatas e desinstalação limpa', () => {
  const w = world();
  assert.equal(w.api.instalarGatilhoNotificacoesEmail_().installed, true);
  assert.equal(w.api.instalarGatilhoNotificacoesEmail_().installed, false);
  assert.equal(w.triggers.filter(t => t === 'processarNotificacoesEmail_').length, 1);
  w.triggers.push('processarNotificacoesEmail_', 'processarNotificacoesEmail_');
  assert.equal(w.api.instalarGatilhoNotificacoesEmail_().removed_duplicates, 2);
  assert.equal(w.triggers.filter(t => t === 'processarNotificacoesEmail_').length, 1);
  assert.equal(w.api.desinstalarGatilhoNotificacoesEmail_().removed, 1); assert.equal(w.triggers.length, 0);
});

test('Q25 consulta de fila usa cursor e não relê o histórico terminal', () => {
  const w = world({ quota: 500 });
  for (let i = 0; i < 6; i++) seed(w, 'apt_q25_' + i, 'confirmed');
  w.run(); assert.ok(w.api.NotificationQueue.cursor() > 6);
  assert.equal(w.api.NotificationQueue.snapshot().length, 0);
});
