'use strict';
/** Endurecimento após a auditoria de segurança: estorno interrompido, desconto de 100%, crédito retroativo ao religar, contadores e reenvio de solicitação. Nenhum e-mail real. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngagementWorld } = require('./helpers/engagement-world');

const code = fn => { try { fn(); } catch (error) { return error.code || error.message; } return null; };
let seq = 0;
function world(flags) { const w = createEngagementWorld(); w.engage(flags || { loyalty: true }); w.notifyAll(); return w; }
function earn(w, count, first) { const ids = []; for (let i = 0; i < count; i++) { const id = 'hd_' + (++seq); w.complete(id, { client_user_id: 'cli_1', appointment_date: w.day(first + i) }); w.advance(1); ids.push(id); } return ids; }
const redeem = (w, rewardId, appointmentId) => w.api.Loyalty.redeem('pro_1', { request_id: w.req(), reward_id: rewardId, appointment_id: appointmentId });

test('H01 estorno interrompido entre o evento e a revogação: o resgate é recusado e um novo pedido de correção completa os efeitos', () => {
  const w = world(); w.program({ target: 2, discount_percent: 10 });
  const [first] = earn(w, 2, -20);
  w.complete('use_h', { appointment_date: w.day(-1) });
  const rewardId = w.rewards()[0].id;
  // simula a falha: o evento de estorno foi gravado, mas a recompensa dependente não foi revogada
  const credit = w.events('credit').find(event => event.appointment_id === first);
  w.DB.appendRows('LOYALTY_EVENTS', [{ id: 'lye_manual_reversal', user_id: 'pro_1', client_user_id: 'cli_1', type: 'reversal', cycle: credit.cycle, program_revision: credit.program_revision, appointment_id: first,
    reward_id: rewardId, delta: '-1', reason: 'teste', operation_id: 'op_interrompida_0001', created_at: w.Utils.nowIso() }]);
  assert.equal(w.rewards()[0].status, 'available', 'estado inconsistente reproduzido');
  assert.equal(code(() => redeem(w, rewardId, 'use_h')), 'REWARD_UNAVAILABLE', 'nunca desconto sobre crédito já estornado');
  assert.equal(w.events('redeem').length, 0);
  assert.equal(code(() => w.correct(first, 'Nova tentativa', { op: w.req(), state: 'x'.repeat(16) })), 'INVALID_STATUS', 'continua informando que já foi estornado');
  assert.equal(w.rewards()[0].status, 'revoked', 'a recompensa dependente foi revogada pelo caminho de recuperação');
  assert.equal(w.events('reward_revoked').length, 1);
});

test('H02 desconto de 100%: o recebimento de valor zero é aceito somente com o benefício que o gerou', () => {
  const w = world(); w.program({ target: 2, discount_percent: 100 });
  earn(w, 2, -20); w.complete('free1', { appointment_date: w.day(-1) }); w.complete('plain', { appointment_date: w.day(-1) });
  redeem(w, w.rewards()[0].id, 'free1');
  const record = (id, amount) => w.api.Payments.record('pro_1', { appointment_id: id, amount, method: 'cash' });
  assert.equal(code(() => record('free1', '10.00')), 'BENEFIT_AMOUNT_MISMATCH');
  assert.equal(record('free1', '0.00').amount, '0.00', 'valor final zero registrado: o atendimento deixa de ficar pendente');
  assert.equal(code(() => record('plain', '0.00')), 'INVALID_INPUT', 'sem benefício, valor zero continua recusado');
  assert.equal(code(() => record('plain', '-5')), 'INVALID_INPUT');
});

test('H03 religar o módulo não gera crédito retroativo para atendimentos concluídos enquanto estava desligado', () => {
  const w = world({ loyalty: false }); w.program && 0;
  w.engage({ loyalty: true }); w.program({ target: 2, discount_percent: 10 });
  w.engage({ loyalty: false });
  w.complete('off1', { client_user_id: 'cli_1', appointment_date: w.day(-2) }); w.advance(1);
  assert.equal(w.events('credit').length, 0, 'desligado: nada é creditado');
  const E = w.api.Engagement, save = flags => E.saveConfig('adm', 'reauth', w.req(), Object.assign({ waitlist_enabled: false, loyalty_enabled: true, expected_revision: E.config().revision }, flags || {}));
  w.advance(1); save();
  assert.ok(E.config().loyalty.enabled_since, 'instante de ativação registrado');
  assert.equal(w.api.Loyalty.reconcile(false, 0).credited, 0, 'a reconciliação não cria crédito para o que foi concluído com o módulo desligado');
  w.advance(1);
  w.complete('on1', { client_user_id: 'cli_1', appointment_date: w.day(-1) });
  assert.equal(w.events('credit').length, 1, 'depois de religar, o fluxo normal credita');
  const since = E.config().loyalty.enabled_since;
  save({ waitlist_enabled: true }); assert.equal(E.config().loyalty.enabled_since, since, 'salvar de novo com o módulo ligado não move o piso');
  E.saveConfig('adm', 'reauth', w.req(), { waitlist_enabled: false, loyalty_enabled: false, expected_revision: E.config().revision }); assert.equal(E.config().loyalty.enabled_since, '');
});

test('H04 o histórico de ajustes da Central Individual traz motivo e operação do estorno', () => {
  const w = world(); w.program({ target: 3 });
  const [first] = earn(w, 2, -10);
  w.correct(first, 'Lançado por engano', { op: 'op_motivo_0000000001' });
  const detail = w.api.Loyalty.adminDetail('adm', 'reauth', 'cli_1', { kind: 'adjustments' });
  const row = detail.table.items.find(item => item.type === 'reversal');
  assert.equal(row.reason, 'Lançado por engano'); assert.equal(row.operation, 'op_motivo_');
});

test('H05 contadores da lista de espera: duas vagas no mesmo ciclo e recuperação de falha nunca contam além do número de avisos gravados', () => {
  const w = world({ waitlist: true }); const date = w.day(2);
  w.book('cli_2', date, '09:00'); w.fillDay(date);
  ['wa', 'wb', 'wc'].forEach(id => w.client(id));
  ['wa', 'wb', 'wc'].forEach(id => w.createWait(id, { date_start: date }));
  const holder = index => 'holder_' + date.replace(/-/g, '') + '_' + index;
  w.api.Appointments.cancelMyAppointment(holder(0), 'fill_' + date + '_0', { request_id: w.req() });
  w.api.Appointments.cancelMyAppointment(holder(1), 'fill_' + date + '_1', { request_id: w.req() });
  w.api.Waitlist.drain();
  const notices = w.queueType('waitlist_slot_available');
  const perWait = new Map(); w.waits().forEach(row => perWait.set(row.client_user_id, Number(row.notify_count)));
  notices.forEach(row => assert.ok(perWait.get(row.recipient_user_id) >= 1));
  assert.equal(Array.from(perWait.values()).reduce((a, b) => a + b, 0), notices.length, 'soma dos contadores = avisos gravados');
  assert.equal(new Set(notices.map(row => row.recipient_user_id)).size, notices.length, 'ninguém recebeu dois avisos no mesmo ciclo');
});

test('H06 reenvio de solicitação: o mesmo request_id com outro conteúdo é recusado; o mesmo conteúdo devolve a original', () => {
  const w = world({ waitlist: true }); const date = w.day(2);
  w.book('cli_2', date, '09:00'); w.fillDay(date);
  const id = w.req();
  const first = w.api.Waitlist.create('cli_1', { request_id: id, slug: 'pedro', service_id: 'svc_pro_1', date_start: date, period: 'morning' });
  const same = w.api.Waitlist.create('cli_1', { request_id: id, slug: 'pedro', service_id: 'svc_pro_1', date_start: date, period: 'morning' });
  assert.equal(same.replayed, true); assert.equal(same.request.id, first.request.id);
  assert.equal(code(() => w.api.Waitlist.create('cli_1', { request_id: id, slug: 'pedro', service_id: 'svc_pro_1', date_start: date, period: 'evening' })), 'REQUEST_USED');
  assert.equal(w.waits().length, 1);
});
