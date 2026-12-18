/**
 * panel-integrity.test.js - integridade do painel profissional (financeiro, concorrência, serviços, isolamento,
 * cache, exposição e custo de leitura). Só cobre lacunas que os outros testes não cobrem.
 *
 * FÓRMULAS (as mesmas nas três visões; valores em centavos inteiros, nunca float):
 *   recebido(dia D)        = soma dos recebimentos CONFIRMADOS do profissional com data de recebimento = D
 *                            (data do recebimento, não a do atendimento; pendente NÃO entra; só atendimento concluído do próprio dono).
 *   recebido(período)      = idem, com data de recebimento dentro do período e nunca no futuro (Analytics.calculate).
 *   ticket médio           = round(recebido(período) / nº de recebimentos do período); nulo sem recebimentos.
 *   concluídos(período)    = atendimentos do profissional com status concluído e DATA DO ATENDIMENTO no período (<= hoje).
 *   a registrar            = concluídos sem recebimento confirmado que são "pendente" explícito OU dos últimos 60 dias.
 *   histórico              = concluídos/cancelados/ausências já encerrados; cada concluído traz o recebimento confirmado, se houver.
 * Dashboard (Appointments.buildDashboardForUser), Analytics (Analytics.getForUser) e histórico/a registrar
 * (Appointments.getHistory/getToRecord) precisam concordar entre si sobre os mesmos dados.
 *
 * O QUE É SIMULAÇÃO: planilha, cache, propriedades e relógio são em memória (tests/helpers/harness.js). O LockService simulado
 * não bloqueia de verdade: a "corrida" entre dois dispositivos/clientes é reproduzida executando a operação concorrente
 * ANTES de o lock da operação sob teste ser concedido (gancho `locks.before`), que é exatamente o que o lock real garante
 * (quem entra depois lê a planilha já com a escrita do primeiro). Autenticação usa o Auth.gs REAL (tokens HMAC assinados).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, readProjectFile } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs',
  'Reputation.gs', 'Reviews.gs', 'Payments.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs',
  'Availability.gs', 'Appointments.gs', 'AdEvents.gs', 'Analytics.gs', 'Establishments.gs', 'Code.gs'];
const plain = v => JSON.parse(JSON.stringify(v));
const DAY = 86400000;

/** Mundo completo: Auth.gs real sobre o harness, relógio controlável e lock com gancho de concorrência. */
function world() {
  const h = createHarness({ files: FILES });
  h.props.set('AUTH_HMAC_SECRET', 'panel-integrity-secret-0123456789abcdef');
  const clock = { offset: 0, frozen: null };
  const RealDate = Date;
  h.context.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(clock.frozen !== null ? clock.frozen : RealDate.now() + clock.offset); }
    static now() { return clock.frozen !== null ? clock.frozen : RealDate.now() + clock.offset; }
  };
  const locks = { busy: false, before: null, acquired: 0, held: false, readsAtAcquire: 0, maxReadsInLock: 0, maxWritesInLock: 0 };
  h.context.LockService = {
    getScriptLock: () => ({
      tryLock() {
        if (locks.busy) return false;
        if (locks.before) { const f = locks.before; locks.before = null; f(); }
        locks.held = true; locks.acquired++;
        locks.readsAtAcquire = h.context.api.DB.readCount(); locks.writesAtAcquire = h.context.api.DB.writeCount();
        return true;
      },
      releaseLock() {
        locks.held = false;
        locks.maxReadsInLock = Math.max(locks.maxReadsInLock, h.context.api.DB.readCount() - locks.readsAtAcquire);
        locks.maxWritesInLock = Math.max(locks.maxWritesInLock, h.context.api.DB.writeCount() - locks.writesAtAcquire);
      }
    })
  };
  // Auth.gs real no lugar do stub (o stub aceita qualquer user_id como token e ignora conta suspensa e sessão expirada).
  const src = readProjectFile('Auth.gs').replace(/const Auth = \(function/, 'var AuthReal = (function')
    .replace(/return \{\s*verifyPassword/, 'return { issueToken_: issueToken_, verifyPassword');
  h.run(src);
  h.run('Object.assign(Auth,{requireAuth:AuthReal.requireAuth,tryGetAuthUser:AuthReal.tryGetAuthUser,requireProfessional:AuthReal.requireProfessional,logout:AuthReal.logout});');
  h.run(`this.api = {DB, Utils, Appointments, Availability, Payments, Rules, Schedule, Analytics, Reviews, Reputation, AppCache, Users, Auth, AuthReal,
    endpoints: {apiGetAdminBoot, apiGetAdminDayAgenda, apiUpdateAppointmentStatus, apiGetAppointmentHistory, apiGetPaymentsToRecord,
      apiGetExpiredAppointments, apiGetScheduleConfig, apiSaveBusinessHours, apiSaveBusinessDays, apiAddScheduleException,
      apiDeleteScheduleException, apiSaveRules, apiSaveServices, apiSaveService, apiArchiveService, apiMoveService, apiGetAnalytics,
      apiRecordPayment, apiGetProfessionalReviews, apiGetEstablishment, apiSetBookingVisibility, apiCreateAppointment,
      apiCancelMyAppointment, apiRescheduleMyAppointment}};`);
  const api = h.context.api;
  api.DB.ensureInitialized(true);
  const now = api.Utils.nowIso();
  const base = { created_at: now, updated_at: now };
  api.DB.appendRows('USERS', [
    { user_id: 'pro_1', name: 'Rafael', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', ...base },
    { user_id: 'pro_2', name: 'Outro', email: 'o@x.com', role: 'professional', status: 'active', slug: 'outro', ...base },
    { user_id: 'cli_1', name: 'Lucas Cliente', email: 'l@x.com', phone: '+5584993334444', role: 'client', status: 'active', ...base },
    { user_id: 'cli_2', name: 'Maria Cliente', email: 'm@x.com', phone: '+5584991112222', role: 'client', status: 'active', ...base },
    { user_id: 'pro_susp', name: 'Suspenso', email: 's@x.com', role: 'professional', status: 'suspended', slug: 'suspenso', ...base }
  ]);
  const token = id => h.context.api.AuthReal.issueToken_(id, 0);
  const T = { pro1: token('pro_1'), pro2: token('pro_2'), cli1: token('cli_1'), cli2: token('cli_2'), susp: token('pro_susp') };
  const today = api.Utils.todayStr();
  const d = n => api.Utils.addDays(today, n);
  return { h, api, clock, locks, T, token, today, d, ep: api.endpoints };
}

const hoursRow = (userId, weekday, extra) => Object.assign({ id: 'bh_' + userId + weekday, user_id: userId, weekday: String(weekday), start_time: '09:00', end_time: '12:00',
  break_start: '', break_end: '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' }, extra || {});
const seedWeek = (api, userId, extra) => api.DB.appendRows('BUSINESS_HOURS', [0, 1, 2, 3, 4, 5, 6].map(x => hoursRow(userId, x, extra)));
const apt = (id, userId, date, start, end, status, extra) => Object.assign({ appointment_id: id, user_id: userId, client_user_id: 'cli_1', customer_name: 'Cliente ' + id,
  appointment_date: date, start_time: start, end_time: end, status, service_id: 's1', service_name: 'Corte', service_price: '50.00',
  created_at: '2026-01-01T00:00:00', updated_at: '2026-01-01T00:00:00', completed_at: status === 'completed' ? date + 'T10:00:00' : '' }, extra || {});
const pay = (id, userId, appointmentId, amount, date) => ({ id, user_id: userId, appointment_id: appointmentId, amount, method: 'pix', date, created_at: '2026-01-01T00:00:00', recorded_by: userId });
const svcInput = (name, extra) => Object.assign({ name, duration: 30, price: '40,00', enabled: true, audience: ['male'] }, extra || {});
const code = fn => { try { fn(); } catch (e) { return e.code || 'ERR:' + e.message; } return null; };
const rowsOf = (api, sheet) => plain(api.DB.readAll(sheet));
let reqSeq = 0;
const reqId = () => 'req_integrity_' + String(++reqSeq).padStart(8, '0');
const book = (w, tokenKey, slug, date, time, extra) => w.api.Appointments.createAppointment(w.T[tokenKey],
  Object.assign({ request_id: reqId(), slug, date, start_time: time }, extra || {})).booking;

/* =====================================================================================================
 * A. FINANCEIRO
 * ===================================================================================================== */
test('A-fin: concluir NÃO registra recebimento; receber é outra operação e só então entra em recebido, ticket e histórico', () => {
  const w = world();
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_a1', 'pro_1', w.d(-1), '10:00', '10:30', 'scheduled')]);
  const done = plain(w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a1', 'completed'));
  assert.equal(done.status, 'completed');
  assert.equal(done.payment, undefined, 'concluir não anexa recebimento');
  assert.equal(rowsOf(w.api, 'PAYMENTS').length, 0, 'nenhum recebimento criado ao concluir (concluído != recebido)');
  let dash = plain(w.api.Appointments.buildDashboardForUser({ user_id: 'pro_1' }));
  assert.equal(dash.receivedTodayCents, 0);
  assert.equal(dash.paymentsToRecordCount, 1, 'concluído sem recebimento aparece em "a registrar"');
  let an = plain(w.api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' }));
  assert.equal(an.metrics.completed, 1); assert.equal(an.metrics.received.value, 0); assert.equal(an.metrics.ticket, null);
  assert.equal(plain(w.api.Appointments.getToRecord(w.T.pro1, 1)).total, 1);

  const rec = plain(w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '50,00', method: 'pix' }));
  assert.equal(rec.amount, '50.00');
  dash = plain(w.api.Appointments.buildDashboardForUser({ user_id: 'pro_1' }));
  assert.equal(dash.receivedTodayCents, 5000); assert.equal(dash.paymentsToRecordCount, 0);
  an = plain(w.api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' }));
  assert.equal(an.metrics.received.value, 5000, 'cache de resultados é invalidado pelo recebimento'); assert.equal(an.metrics.ticket, 5000);
  assert.equal(plain(w.api.Appointments.getHistory(w.T.pro1, 'completed', 1)).items[0].payment.amount, '50.00');
});

test('A-fin: reenvio do mesmo recebimento (resposta perdida) não duplica nem altera valor/data; divergência é recusada sem alterar o original', () => {
  const w = world();
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_a1', 'pro_1', w.d(-1), '10:00', '10:30', 'completed')]);
  const first = plain(w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '50.00', method: 'pix', date: w.today }));
  w.clock.offset = DAY + 3600000; // a resposta se perdeu e o reenvio chega no dia seguinte, ainda sem informar a data
  const replay = plain(w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '50.00', method: 'pix' }));
  assert.equal(replay.id, first.id, 'mesma linha, sem nova data "hoje"');
  assert.equal(replay.date, first.date, 'a data original não é trocada pela do reenvio');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '50.00', method: 'pix', date: w.d(-1) })), 'PAYMENT_EXISTS');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '55.00', method: 'pix', date: w.today })), 'PAYMENT_EXISTS');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '50.00', method: 'cash', date: w.today })), 'PAYMENT_EXISTS');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', state: 'pending' })), 'PAYMENT_EXISTS', 'pendente não rebaixa recebimento confirmado');
  const rows = rowsOf(w.api, 'PAYMENTS');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].amount, rows[0].method, rows[0].date, rows[0].id], ['50.00', 'pix', first.date, first.id]);
});

test('A-fin: resposta de recebimento não devolve a linha crua (sem user_id/recorded_by)', () => {
  const w = world();
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_a1', 'pro_1', w.d(-1), '10:00', '10:30', 'completed')]);
  const res = plain(w.ep.apiRecordPayment(w.T.pro1, { appointment_id: 'apt_a1', amount: '50.00', method: 'pix', date: w.today }));
  assert.equal(res.ok, true);
  assert.deepEqual(Object.keys(res.data).sort(), ['amount', 'appointment_id', 'date', 'id', 'method']);
  const replay = plain(w.ep.apiRecordPayment(w.T.pro1, { appointment_id: 'apt_a1', amount: '50.00', method: 'pix', date: w.today }));
  assert.deepEqual(replay.data, res.data);
});

test('A-fin: pendente não é receita; vira receita só quando o recebimento é confirmado; marcar pendente duas vezes é seguro', () => {
  const w = world();
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_a1', 'pro_1', w.d(-1), '10:00', '10:30', 'completed')]);
  assert.deepEqual(plain(w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', state: 'pending' })), { state: 'pending' });
  w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', state: 'pending' });
  assert.equal(rowsOf(w.api, 'PAYMENTS').length, 0, 'pendente nunca grava recebimento');
  const dash = plain(w.api.Appointments.buildDashboardForUser({ user_id: 'pro_1' }));
  assert.equal(dash.receivedTodayCents, 0); assert.equal(dash.receivedTodayCount, 0);
  assert.equal(dash.paymentsToRecordCount, 1); assert.equal(dash.paymentsPendingExplicitCount, 1);
  const an = plain(w.api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' }));
  assert.equal(an.metrics.received.value, 0); assert.equal(an.metrics.received.count, 0); assert.equal(an.metrics.ticket, null);
  w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '30.00', method: 'cash', date: w.today });
  const after = plain(w.api.Appointments.buildDashboardForUser({ user_id: 'pro_1' }));
  assert.equal(after.receivedTodayCents, 3000); assert.equal(after.paymentsToRecordCount, 0); assert.equal(after.paymentsPendingExplicitCount, 0);
});

test('A-fin: valor recebido é independente do preço do serviço e o histórico NÃO é recalculado quando o preço muda depois', () => {
  const w = world();
  seedWeek(w.api, 'pro_1');
  const list = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte', { price: '40,00' })));
  const service = list[0];
  const booking = book(w, 'cli1', 'rafael', w.d(3), '09:00', { service_id: service.id, expected_price: 40 });
  assert.equal(booking.service_price, 40);
  // o tempo passa: o atendimento acontece e é concluído (simulação do relógio movendo o próprio agendamento para ontem)
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', booking.appointment_id, { appointment_date: w.d(-1) });
  w.api.Appointments.updateStatusAdmin(w.T.pro1, booking.appointment_id, 'completed');
  w.api.Payments.record(w.T.pro1, { appointment_id: booking.appointment_id, amount: '55,00', method: 'card', date: w.today });
  // o profissional reajusta preço e duração depois
  w.api.Rules.saveService(w.T.pro1, svcInput('Corte premium', { id: service.id, expected_updated_at: service.updated_at, price: '90,00', duration: 60 }));
  const stored = w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', booking.appointment_id);
  assert.equal(stored.service_price, '40.00', 'preço contratado preservado no atendimento');
  assert.equal(stored.service_name, 'Corte', 'nome contratado preservado');
  const hist = plain(w.api.Appointments.getHistory(w.T.pro1, 'completed', 1)).items[0];
  assert.equal(hist.service_price, '40.00'); assert.equal(hist.payment.amount, '55.00');
  const an = plain(w.api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' }));
  assert.equal(an.metrics.received.value, 5500, 'recebido = valor recebido, não o preço atual do serviço');
  assert.equal(an.services[0].name, 'Corte', 'relatório usa o nome registrado no atendimento');
});

test('A-fin: recebimento de atendimento de OUTRO profissional é recusado e nada é gravado', () => {
  const w = world();
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_pro2', 'pro_2', w.d(-1), '10:00', '10:30', 'completed'), apt('apt_pro1', 'pro_1', w.d(-1), '11:00', '11:30', 'completed')]);
  const forged = { appointment_id: 'apt_pro2', amount: '50.00', method: 'pix', date: w.today };
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, forged)), 'NOT_FOUND');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { ...forged, state: 'pending' })), 'NOT_FOUND');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { ...forged, appointment_id: 'inexistente_123' })), 'NOT_FOUND', 'mesma resposta para id alheio e inexistente');
  assert.equal(code(() => w.api.Payments.record(w.T.cli1, { ...forged, appointment_id: 'apt_pro1' })), 'FORBIDDEN');
  assert.equal(code(() => w.api.Payments.record('', { ...forged, appointment_id: 'apt_pro1' })), 'UNAUTHORIZED');
  // user_id/recorded_by vindos do front nunca definem o dono
  const rec = plain(w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_pro1', amount: '10.00', method: 'cash', user_id: 'pro_2', recorded_by: 'pro_2' }));
  assert.equal(rec.appointment_id, 'apt_pro1');
  const rows = rowsOf(w.api, 'PAYMENTS');
  assert.equal(rows.length, 1); assert.equal(rows[0].user_id, 'pro_1'); assert.equal(rows[0].recorded_by, 'pro_1');
  assert.equal(code(() => w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_pro2', 'no_show')), 'NOT_FOUND');
  assert.equal(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_pro2').status, 'completed');
});

test('A-fin: valor, forma e data inválidos são recusados (negativo, zero, NaN, excesso de casas, futuro, método desconhecido)', () => {
  const w = world();
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_a1', 'pro_1', w.d(-3), '10:00', '10:30', 'completed', { created_at: w.d(-3) + 'T09:00:00' })]);
  const ok = { appointment_id: 'apt_a1', amount: '50.00', method: 'pix', date: w.today };
  const bad = [
    ['negativo', { amount: '-5' }, 'INVALID_INPUT'], ['zero', { amount: '0' }, 'INVALID_INPUT'], ['zero com casas', { amount: '0,00' }, 'INVALID_INPUT'],
    ['vazio', { amount: '' }, 'INVALID_INPUT'], ['ausente', { amount: undefined }, 'INVALID_INPUT'], ['NaN', { amount: NaN }, 'INVALID_INPUT'],
    ['Infinity', { amount: Infinity }, 'INVALID_INPUT'], ['texto', { amount: 'abc' }, 'INVALID_INPUT'], ['notação científica', { amount: '1e3' }, 'INVALID_INPUT'],
    ['três casas', { amount: '10.999' }, 'INVALID_INPUT'], ['acima do limite', { amount: '100000' }, 'INVALID_INPUT'], ['dois separadores', { amount: '1.000,50' }, 'INVALID_INPUT'],
    ['método desconhecido', { method: 'bitcoin' }, 'INVALID_INPUT'], ['método ausente', { method: undefined }, 'INVALID_INPUT'], ['método em maiúsculas', { method: 'PIX' }, 'INVALID_INPUT'],
    ['data futura', { date: w.d(1) }, 'INVALID_DATE'], ['data inexistente', { date: '2026-02-30' }, null], ['data em formato errado', { date: '10/12/2026' }, null],
    ['anterior ao cadastro do atendimento', { date: w.d(-10) }, 'INVALID_DATE'], ['sem agendamento', { appointment_id: '' }, null]
  ];
  for (const [label, patch, expected] of bad) {
    const got = code(() => w.api.Payments.record(w.T.pro1, Object.assign({}, ok, patch)));
    assert.ok(got, label + ' deveria ser recusado');
    if (expected) assert.equal(got, expected, label);
  }
  for (const payload of [null, undefined, 'x', 42]) assert.ok(code(() => w.api.Payments.record(w.T.pro1, payload)), 'payload ' + payload);
  assert.equal(rowsOf(w.api, 'PAYMENTS').length, 0, 'nenhuma tentativa inválida gravou algo');
  assert.equal(plain(w.api.Payments.record(w.T.pro1, { ...ok, amount: '1.234,56'.replace('1.234,56', '99,9') })).amount, '99.90', 'vírgula decimal continua aceita');
});

test('A-fin: só atendimento CONCLUÍDO recebe pagamento (política atual): agendado, cancelado, ausente e a revisar são recusados', () => {
  const w = world();
  w.api.DB.appendRows('APPOINTMENTS', ['scheduled', 'confirmed', 'cancelled', 'no_show', 'expired'].map((s, i) => apt('apt_n' + i, 'pro_1', w.d(-1), '1' + i + ':00', '1' + i + ':30', s)));
  for (let i = 0; i < 5; i++) {
    assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_n' + i, amount: '10.00', method: 'pix' })), 'INVALID_STATUS');
    assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_n' + i, state: 'pending' })), 'INVALID_STATUS');
  }
  assert.equal(rowsOf(w.api, 'PAYMENTS').length, 0);
  assert.equal(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_n0').payment_state || '', '', 'pendente também não é gravado em atendimento não concluído');
});

test('A-fin: concluir de novo é idempotente (não regrava status/histórico) e o segundo dispositivo recebe resposta coerente', () => {
  const w = world();
  w.clock.frozen = Date.now();
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_a1', 'pro_1', w.d(-1), '10:00', '10:30', 'scheduled'), apt('apt_a2', 'pro_1', w.d(-1), '11:00', '11:30', 'scheduled'),
    apt('apt_a3', 'pro_1', w.d(-1), '12:00', '12:30', 'scheduled'), apt('apt_a4', 'pro_1', w.d(-1), '13:00', '13:30', 'scheduled')]);
  w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a1', 'completed');
  const stored = plain(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_a1'));
  w.clock.frozen += 600000;
  const again = plain(w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a1', 'completed'));
  assert.equal(again.status, 'completed');
  const after = plain(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_a1'));
  for (const k of ['completed_at', 'status_changed_at', 'last_request_id', 'updated_at', 'status_reason']) assert.equal(after[k], stored[k], k + ' não é regravado');
  // segundo dispositivo conclui "ao mesmo tempo": quem entra no lock depois só enxerga o resultado do primeiro
  w.locks.before = () => w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a2', 'completed');
  const second = plain(w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a2', 'completed'));
  assert.equal(second.status, 'completed');
  assert.equal(rowsOf(w.api, 'APPOINTMENTS').filter(r => r.appointment_id === 'apt_a2').length, 1, 'sem duplicidade');
  // dispositivo A conclui enquanto B registra ausência: um vence, o outro recebe erro de transição, nunca sobrescrita silenciosa
  w.locks.before = () => w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a3', 'no_show');
  assert.equal(code(() => w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a3', 'completed')), 'INVALID_STATUS');
  assert.equal(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_a3').status, 'no_show');
  // cliente cancelou entre a abertura da tela e o toque em "concluir"
  w.locks.before = () => w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', 'apt_a4', { status: 'cancelled' });
  assert.equal(code(() => w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a4', 'completed')), 'INVALID_STATUS');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a4', amount: '10.00', method: 'pix' })), 'INVALID_STATUS');
  assert.equal(w.locks.busy, false);
  w.locks.busy = true;
  assert.equal(code(() => w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_a1', 'completed')), 'BUSY');
  assert.equal(code(() => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_a1', amount: '10.00', method: 'pix' })), 'BUSY');
});

test('A-fin: recebido hoje, recebido no período, ticket, concluídos, a registrar e histórico concordam entre si e nunca misturam profissionais', () => {
  const w = world();
  const { api, today: T, d } = w;
  api.DB.appendRows('APPOINTMENTS', [
    apt('apt_c1', 'pro_1', T, '00:00', '00:01', 'completed'),
    apt('apt_c2', 'pro_1', d(-2), '09:00', '09:30', 'completed'),
    apt('apt_c3', 'pro_1', d(-5), '09:00', '09:30', 'completed'),
    apt('apt_c4', 'pro_1', d(-3), '09:00', '09:30', 'completed'),
    apt('apt_c5', 'pro_1', d(-10), '09:00', '09:30', 'completed', { payment_state: 'pending' }),
    apt('apt_c6', 'pro_1', d(-90), '09:00', '09:30', 'completed'),
    apt('apt_x1', 'pro_1', d(-1), '09:00', '09:30', 'cancelled'), apt('apt_x2', 'pro_1', d(-1), '10:00', '10:30', 'no_show'),
    apt('apt_f1', 'pro_1', d(2), '09:00', '09:30', 'scheduled'),
    apt('apt_o1', 'pro_2', T, '00:00', '00:01', 'completed'), apt('apt_o2', 'pro_2', d(-1), '09:00', '09:30', 'completed')
  ]);
  api.DB.appendRows('PAYMENTS', [
    pay('p1', 'pro_1', 'apt_c1', '50.00', T), pay('p2', 'pro_1', 'apt_c2', '40.10', d(-2)), pay('p3', 'pro_1', 'apt_c3', '20.20', T),   // c3: atendimento antigo recebido hoje
    pay('q1', 'pro_2', 'apt_o1', '999.99', T), pay('q2', 'pro_2', 'apt_o2', '111.11', d(-1)),
    pay('bad1', 'pro_1', 'apt_o1', '777.77', T)  // linha corrompida: do profissional 1 apontando para atendimento do 2 (nenhuma visão pode somá-la)
  ]);
  const dash = plain(api.Appointments.buildDashboardForUser({ user_id: 'pro_1' }));
  const today = plain(api.Analytics.getForUser({ user_id: 'pro_1' }, { period: 'today' }));
  const week = plain(api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' }));
  // recebido hoje: dashboard == analytics(hoje) == soma dos recebimentos de hoje no histórico
  assert.equal(dash.receivedTodayCents, 7020); assert.equal(dash.receivedTodayCount, 2);
  assert.equal(today.metrics.received.value, dash.receivedTodayCents); assert.equal(today.metrics.received.count, dash.receivedTodayCount);
  assert.equal(today.metrics.ticket, 3510);
  assert.equal(today.metrics.completed, dash.completedTodayCount); assert.equal(dash.completedTodayCount, 1);
  // período (7 dias) por data de recebimento: 50,00 + 40,10 + 20,20 em centavos exatos, ticket arredondado de 3676,67
  assert.equal(week.metrics.received.value, 11030); assert.equal(week.metrics.received.count, 3); assert.equal(week.metrics.ticket, 3677);
  assert.equal(week.metrics.completed, 4, 'concluídos por data do atendimento: c1, c2, c3, c4');
  assert.equal(week.series.reduce((s, p) => s + p.received, 0), week.metrics.received.value, 'série soma exatamente o total');
  // histórico e "a registrar"
  const hist = plain(api.Appointments.getHistory(w.T.pro1, 'completed', 1));
  assert.equal(hist.total, 6);
  const histPaid = hist.items.filter(i => i.payment);
  assert.equal(histPaid.reduce((s, i) => s + Math.round(Number(i.payment.amount) * 100), 0), week.metrics.received.value, 'histórico e analytics somam o mesmo recebido');
  assert.equal(histPaid.filter(i => i.payment.date === T).reduce((s, i) => s + Math.round(Number(i.payment.amount) * 100), 0), dash.receivedTodayCents);
  const toRecord = plain(api.Appointments.getToRecord(w.T.pro1, 1));
  assert.equal(toRecord.total, dash.paymentsToRecordCount); assert.equal(toRecord.total, 2, 'c4 recente + c5 pendente explícito; c6 (90 dias, sem marca) fora');
  assert.deepEqual(toRecord.items.map(i => i.appointment_id).sort(), ['apt_c4', 'apt_c5']);
  assert.equal(histPaid.length + hist.items.filter(i => !i.payment).length, hist.total);
  assert.equal(hist.items.filter(i => !i.payment).length, 3, 'c4, c5 e c6 sem recebimento confirmado');
  // nenhuma visão carrega o outro profissional
  for (const v of [dash, today, week, hist, toRecord]) { const j = JSON.stringify(v); assert.equal(j.includes('apt_o1'), false); assert.equal(j.includes('999.99'), false); assert.equal(j.includes('777.77'), false); }
  const other = plain(api.Appointments.buildDashboardForUser({ user_id: 'pro_2' }));
  assert.equal(other.receivedTodayCents, 99999, 'o profissional 2 vê só o que é dele');
  assert.equal(plain(api.Analytics.getForUser({ user_id: 'pro_2' }, { period: 'today' })).metrics.received.value, 99999);
});

/* =====================================================================================================
 * B. CONCORRÊNCIA DE RESERVA (Appointments.createAppointment sobre Availability/Rules reais; validação definitiva no servidor)
 * ===================================================================================================== */
function bookable(extra) {
  const w = world();
  seedWeek(w.api, 'pro_1', extra);
  const corte = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte', { price: '40,00', duration: 30 })))[0];
  w.corte = corte; w.date = w.d(3);
  return w;
}
const bookingsOf = (w, status) => rowsOf(w.api, 'APPOINTMENTS').filter(r => r.user_id === 'pro_1' && (!status || r.status === status));

test('B-book: dois clientes no mesmo horário, só um vence; sobreposição por duração também; cache velho nunca decide', () => {
  const w = bookable();
  const long = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Hidratação', { duration: 60, price: '80,00' }))).find(s => s.name === 'Hidratação');
  // o cliente 2 já "viu" o horário livre (linha do tempo em cache de 120 s)
  const seen = plain(w.api.Availability.getPublicDaySlots('rafael', w.date, w.corte.id));
  assert.equal(seen.slots.find(s => s.time === '09:00').status, 'available');
  const first = book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id });
  // reinjeta a linha do tempo antiga no cache: a reserva não pode confiar nele
  const key = w.api.AppCache.keys.daySlots('pro_1', w.api.AppCache.getScheduleVersion('pro_1'), w.date) + '_' + w.corte.id;
  w.api.AppCache.put(key, seen, 120);
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '09:00', { service_id: w.corte.id })), 'SLOT_TAKEN');
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '09:00', { service_id: long.id })), 'SLOT_TAKEN', 'serviço mais longo sobreposto');
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '09:30', { service_id: w.corte.id })), null, 'o horário seguinte segue livre');
  assert.equal(bookingsOf(w, 'scheduled').length, 2);
  assert.equal(first.status, 'scheduled');
});

test('B-book: o vencedor é decidido DENTRO do lock; quem chega depois lê a planilha já com a reserva do primeiro', () => {
  const w = bookable();
  w.locks.before = () => book(w, 'cli2', 'rafael', w.date, '09:00', { service_id: w.corte.id });
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id })), 'SLOT_TAKEN');
  const rows = bookingsOf(w, 'scheduled');
  assert.equal(rows.length, 1); assert.equal(rows[0].client_user_id, 'cli_2');
  // o mesmo cliente com dois pedidos diferentes ao mesmo tempo: o segundo vê o ativo do primeiro
  w.locks.before = () => book(w, 'cli1', 'rafael', w.date, '10:00', { service_id: w.corte.id });
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.date, '10:30', { service_id: w.corte.id })), 'ACTIVE_BOOKING_EXISTS');
  assert.equal(bookingsOf(w, 'scheduled').length, 2);
  // lock indisponível: nada é gravado
  w.locks.busy = true;
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '11:00', { service_id: w.corte.id })), 'BUSY');
  assert.equal(bookingsOf(w).length, 2);
});

test('B-book: expediente, bloqueio, serviço e preço alterados durante a reserva são revalidados no servidor, mesmo com cache aquecido', () => {
  const w = bookable();
  const warm = () => { w.api.Availability.getPublicDaySlots('rafael', w.date, w.corte.id); w.api.Availability.getMonthAvailability('rafael', w.date.slice(0, 7), w.corte.id); w.api.Rules.services('pro_1', false); w.api.Schedule.getBusinessHours('pro_1', true); w.api.Schedule.getExceptionsForUser('pro_1', true); };
  warm();
  const weekday = String(w.api.Utils.getWeekday(w.date));
  // 1) o profissional desliga o dia (a escrita chega à planilha sem passar pelo cache desta execução)
  const row = rowsOf(w.api, 'BUSINESS_HOURS').find(r => r.user_id === 'pro_1' && r.weekday === weekday);
  w.api.DB.updateRowByKey('BUSINESS_HOURS', 'id', row.id, { enabled: 'false' });
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id })), 'SLOT_TAKEN', 'dia fechado');
  w.api.DB.updateRowByKey('BUSINESS_HOURS', 'id', row.id, { enabled: 'true' });
  // 2) bloqueio criado depois de o cliente ver o horário
  w.api.DB.appendRows('SCHEDULE_EXCEPTIONS', [{ id: 'exc_1', user_id: 'pro_1', date: w.date, type: 'blocked_period', start_time: '09:00', end_time: '10:00', description: 'x', created_at: w.api.Utils.nowIso() }]);
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id })), 'SLOT_TAKEN', 'horário bloqueado');
  w.api.DB.deleteRowByKey('SCHEDULE_EXCEPTIONS', 'id', 'exc_1', 'pro_1');
  // 3) o preço muda enquanto o cliente confirma: o cliente precisa reconfirmar o valor
  w.api.DB.updateRowByKey('SERVICES', 'id', w.corte.id, { price: '55.00' });
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id, expected_price: 40 })), 'PRICE_CHANGED');
  // 4) o serviço é desativado / arquivado
  w.api.DB.updateRowByKey('SERVICES', 'id', w.corte.id, { enabled: 'false' });
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id })), 'INVALID_SERVICE');
  w.api.DB.updateRowByKey('SERVICES', 'id', w.corte.id, { enabled: 'true', archived: 'true' });
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id })), 'INVALID_SERVICE');
  assert.equal(bookingsOf(w).length, 0, 'nenhuma tentativa recusada gravou algo');
  // 5) a duração muda: a reserva usa a duração vigente no servidor e o agendamento guarda o preço/nome contratados
  w.api.DB.updateRowByKey('SERVICES', 'id', w.corte.id, { archived: 'false', duration: '60', price: '40.00' });
  const ok = book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id, expected_price: 40 });
  assert.equal(ok.end_time, '10:00'); assert.equal(ok.service_price, 40);
});

test('B-book: expediente reduzido ou bloqueio criado com agendamento ativo é recusado; bloqueio criado durante a reserva vence a reserva', () => {
  const w = bookable();
  const mine = book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id });
  const weekday = w.api.Utils.getWeekday(w.date);
  assert.equal(code(() => w.api.Schedule.saveBusinessDays(w.T.pro1, [{ weekday, enabled: false }])), 'SCHEDULE_CONFLICT');
  assert.equal(code(() => w.api.Schedule.saveBusinessDays(w.T.pro1, [{ weekday, start_time: '10:00' }])), 'SCHEDULE_CONFLICT');
  assert.equal(code(() => w.api.Schedule.addException(w.T.pro1, { date: w.date, type: 'closed_day', description: 'Folga' })), 'SCHEDULE_CONFLICT');
  assert.equal(code(() => w.api.Schedule.addException(w.T.pro1, { date: w.date, type: 'blocked_period', start_time: '09:00', end_time: '09:30', description: 'x' })), 'SCHEDULE_CONFLICT');
  assert.equal(bookingsOf(w, 'scheduled')[0].appointment_id, mine.appointment_id);
  // durante a reserva do cliente 2, o profissional bloqueia 10:00-11:00 (o bloqueio entra antes do lock da reserva)
  w.locks.before = () => w.api.Schedule.addException(w.T.pro1, { date: w.date, type: 'blocked_period', start_time: '10:00', end_time: '11:00', description: 'Reunião' });
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '10:00', { service_id: w.corte.id })), 'SLOT_TAKEN');
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '11:00', { service_id: w.corte.id })), null);
});

test('B-book: cancelar libera o horário na hora; resposta lenta (mesmo request_id) nunca recria nem duplica a reserva', () => {
  const w = bookable();
  const rid = reqId();
  const payload = { request_id: rid, slug: 'rafael', date: w.date, start_time: '09:00', service_id: w.corte.id };
  const first = w.api.Appointments.createAppointment(w.T.cli1, payload).booking;
  const slow = w.api.Appointments.createAppointment(w.T.cli1, payload).booking;   // reenvio do mesmo pedido
  assert.equal(slow.appointment_id, first.appointment_id); assert.equal(bookingsOf(w).length, 1);
  assert.equal(code(() => w.api.Appointments.createAppointment(w.T.cli1, { ...payload, start_time: '09:30' })), 'REQUEST_USED', 'mesmo request_id para outro horário');
  w.api.Appointments.cancelMyAppointment(w.T.cli1, first.appointment_id, { request_id: reqId() });
  assert.equal(bookingsOf(w, 'cancelled').length, 1);
  const other = book(w, 'cli2', 'rafael', w.date, '09:00', { service_id: w.corte.id });
  assert.notEqual(other.appointment_id, first.appointment_id);
  // a resposta lenta do primeiro pedido chega depois do cancelamento e da reserva do cliente 2
  assert.equal(code(() => w.api.Appointments.createAppointment(w.T.cli1, payload)), 'REQUEST_USED');
  assert.equal(bookingsOf(w, 'scheduled').length, 1); assert.equal(bookingsOf(w, 'scheduled')[0].client_user_id, 'cli_2');
});

test('B-book: cancelar/remarcar em corrida: segundo dispositivo, horário ocupado no meio e profissional alterando o agendamento', () => {
  const w = bookable();
  const a = book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id });
  const b = book(w, 'cli2', 'rafael', w.date, '10:00', { service_id: w.corte.id });
  // outro dispositivo do mesmo cliente cancela primeiro; novo pedido de cancelamento não vira erro de sistema
  const cancelReq = reqId();
  w.locks.before = () => w.api.Appointments.cancelMyAppointment(w.T.cli1, a.appointment_id, { request_id: cancelReq });
  assert.equal(plain(w.api.Appointments.cancelMyAppointment(w.T.cli1, a.appointment_id, { request_id: cancelReq })).cancelled, true, 'mesmo pedido: idempotente');
  assert.equal(code(() => w.api.Appointments.cancelMyAppointment(w.T.cli1, a.appointment_id, { request_id: reqId() })), 'INVALID_STATUS', 'pedido novo sobre agendamento já cancelado');
  // remarcar para um horário que outro cliente ocupa durante a operação: o original é mantido
  w.locks.before = () => book(w, 'cli1', 'rafael', w.date, '11:00', { service_id: w.corte.id });
  const lock2 = code(() => w.api.Appointments.reschedule(w.T.cli2, b.appointment_id, { request_id: reqId(), date: w.date, start_time: '11:00' }));
  assert.equal(lock2, 'SLOT_TAKEN');
  assert.deepEqual([w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', b.appointment_id).start_time, w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', b.appointment_id).status], ['10:00', 'scheduled']);
  // profissional marca ausência (agendamento deixa de estar ativo) enquanto o cliente cancela
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', b.appointment_id, { appointment_date: w.d(-1) });
  w.locks.before = () => w.api.Appointments.updateStatusAdmin(w.T.pro1, b.appointment_id, 'no_show');
  assert.ok(['INVALID_STATUS', 'DEADLINE'].includes(code(() => w.api.Appointments.cancelMyAppointment(w.T.cli2, b.appointment_id, { request_id: reqId() }))));
  assert.equal(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', b.appointment_id).status, 'no_show');
});

/* =====================================================================================================
 * C. SERVIÇOS (Rules.saveService / archiveService / moveService)
 * ===================================================================================================== */
const STALE_MESSAGE = 'Este serviço foi alterado em outra sessão. Atualize a página e tente novamente.';
const svcRows = w => rowsOf(w.api, 'SERVICES').filter(r => r.user_id === 'pro_1');

test('C-svc: a revisão é comparada DENTRO do lock (edição concorrente que chega antes vence; a perdedora recebe conflito objetivo)', () => {
  const w = world();
  const s = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte')))[0];
  w.locks.before = () => w.api.Rules.saveService(w.T.pro1, svcInput('Corte da sessão B', { id: s.id, expected_updated_at: s.updated_at }));
  let err = null;
  try { w.api.Rules.saveService(w.T.pro1, svcInput('Corte da sessão A', { id: s.id, expected_updated_at: s.updated_at })); } catch (e) { err = e; }
  assert.equal(err.code, 'STALE_ACTION'); assert.equal(err.message, STALE_MESSAGE);
  assert.equal(svcRows(w)[0].name, 'Corte da sessão B', 'nada foi sobrescrito em silêncio');
  assert.equal(w.ep.apiSaveService(w.T.pro1, svcInput('Xis', { id: s.id, expected_updated_at: s.updated_at })).error.code, 'STALE_ACTION');
  // arquivar com revisão velha também é recusado e o serviço continua ativo
  assert.equal(code(() => w.api.Rules.archiveService(w.T.pro1, s.id, s.updated_at)), 'STALE_ACTION');
  assert.equal(svcRows(w)[0].archived, 'false');
});

test('C-svc: duas edições no mesmo segundo geram revisões distintas e a segunda sessão continua sendo detectada', () => {
  const w = world();
  w.clock.frozen = Date.now();                               // relógio parado: todas as escritas caem no mesmo segundo
  const s = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte')))[0];
  const r1 = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte 1', { id: s.id, expected_updated_at: s.updated_at })))[0];
  const r2 = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte 2', { id: s.id, expected_updated_at: r1.updated_at })))[0];
  assert.equal(new Set([s.updated_at, r1.updated_at, r2.updated_at]).size, 3, 'revisões nunca se repetem');
  assert.equal(code(() => w.api.Rules.saveService(w.T.pro1, svcInput('Corte velho', { id: s.id, expected_updated_at: s.updated_at }))), 'STALE_ACTION');
  assert.equal(code(() => w.api.Rules.saveService(w.T.pro1, svcInput('Corte velho', { id: s.id, expected_updated_at: r1.updated_at }))), 'STALE_ACTION');
  assert.equal(svcRows(w)[0].name, 'Corte 2');
  const adm = plain(w.api.Rules.adminServices('pro_1'))[0];
  assert.equal(adm.updated_at, r2.updated_at, 'o catálogo devolve a revisão vigente');
});

test('C-svc: reenvio da mesma alteração (resposta perdida) é idempotente; conteúdo diferente com revisão velha continua conflito', () => {
  const w = world();
  w.clock.frozen = Date.now();
  const s = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte')))[0];
  const change = svcInput('Corte novo', { id: s.id, expected_updated_at: s.updated_at, price: '50,00', duration: 45, category_name: 'Cabelo' });
  const applied = plain(w.api.Rules.saveService(w.T.pro1, change));
  const rowsBefore = svcRows(w).length, cats = rowsOf(w.api, 'SERVICE_CATEGORIES').length;
  const replay = plain(w.api.Rules.saveService(w.T.pro1, change));
  assert.deepEqual(replay, applied, 'mesma resposta e mesma revisão (nada regravado)');
  assert.equal(svcRows(w).length, rowsBefore); assert.equal(rowsOf(w.api, 'SERVICE_CATEGORIES').length, cats);
  assert.equal(code(() => w.api.Rules.saveService(w.T.pro1, { ...change, price: '51,00' })), 'STALE_ACTION');
  assert.equal(svcRows(w)[0].price, '50.00');
  // arquivar duas vezes (duplo toque / outro dispositivo) termina no mesmo estado, sem erro e sem apagar a linha
  const first = plain(w.api.Rules.archiveService(w.T.pro1, s.id, applied[0].updated_at));
  assert.deepEqual(first, []);
  assert.deepEqual(plain(w.api.Rules.archiveService(w.T.pro1, s.id, applied[0].updated_at)), []);
  assert.equal(svcRows(w).length, 1); assert.equal(svcRows(w)[0].archived, 'true');
  assert.equal(code(() => w.api.Rules.archiveService(w.T.pro2, s.id, 'x')), 'INVALID_SERVICE', 'id de outro profissional nunca é tratado como "já arquivado"');
});

test('C-svc: editar um serviço arquivado em outra sessão é recusado sem ressuscitá-lo; arquivar um serviço editado em outra sessão é conflito', () => {
  const w = world();
  const s = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte')))[0];
  const t = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Barba')))[1];
  w.api.Rules.archiveService(w.T.pro1, s.id, s.updated_at);                       // sessão B arquivou enquanto A editava
  const before = svcRows(w).length;
  assert.equal(code(() => w.api.Rules.saveService(w.T.pro1, svcInput('Corte A', { id: s.id, expected_updated_at: s.updated_at }))), 'INVALID_SERVICE');
  assert.equal(svcRows(w).length, before); assert.equal(svcRows(w).find(r => r.id === s.id).archived, 'true');
  assert.equal(svcRows(w).find(r => r.id === s.id).name, 'Corte', 'conteúdo arquivado intacto');
  w.locks.before = () => w.api.Rules.saveService(w.T.pro1, svcInput('Barba B', { id: t.id, expected_updated_at: t.updated_at }));
  assert.equal(code(() => w.api.Rules.archiveService(w.T.pro1, t.id, t.updated_at)), 'STALE_ACTION');
  assert.equal(svcRows(w).find(r => r.id === t.id).archived, 'false');
});

test('C-svc: editar/arquivar sem informar a revisão NÃO contorna a verificação', () => {
  const w = world();
  const s = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Corte')))[0];
  for (const missing of [undefined, null]) {
    assert.equal(code(() => w.api.Rules.saveService(w.T.pro1, svcInput('Sem revisão', { id: s.id, expected_updated_at: missing }))), 'STALE_ACTION');
    assert.equal(code(() => w.api.Rules.archiveService(w.T.pro1, s.id, missing)), 'STALE_ACTION');
  }
  assert.equal(code(() => w.api.Rules.saveService(w.T.pro1, (({ expected_updated_at, ...rest }) => rest)(svcInput('Sem campo', { id: s.id })))), 'STALE_ACTION');
  assert.equal(svcRows(w)[0].name, 'Corte'); assert.equal(svcRows(w)[0].archived, 'false');
  // criar (sem id) não exige revisão; serviço legado sem revisão usa '' como a tela envia
  assert.equal(plain(w.api.Rules.saveService(w.T.pro1, svcInput('Novo'))).length, 2);
  w.api.DB.appendRows('SERVICES', [{ id: 'svc_legacy', user_id: 'pro_1', name: 'Legado', duration: '30', enabled: 'true', price: '10.00', sort_order: '', updated_at: '', archived: 'false' }]);
  assert.equal(plain(w.api.Rules.saveService(w.T.pro1, svcInput('Legado 2', { id: 'svc_legacy', expected_updated_at: '' }))).some(x => x.name === 'Legado 2'), true);
});

test('C-svc: mover nunca altera a revisão do serviço nem cria sobrescrita; edição com revisão anterior ao movimento segue válida e preserva a ordem', () => {
  const w = world();
  w.api.Rules.saveService(w.T.pro1, svcInput('Aa')); w.api.Rules.saveService(w.T.pro1, svcInput('Bb')); w.api.Rules.saveService(w.T.pro1, svcInput('Cc'));
  const list = plain(w.api.Rules.adminServices('pro_1')), by = n => list.find(s => s.name === n);
  const moved = plain(w.api.Rules.moveService(w.T.pro1, by('Cc').id, 'up'));
  assert.deepEqual(moved.map(s => s.name), ['Aa', 'Cc', 'Bb']);
  for (const s of moved) assert.equal(s.updated_at, by(s.name).updated_at, 'revisão de ' + s.name + ' intacta');
  const edited = plain(w.api.Rules.saveService(w.T.pro1, svcInput('Cc novo', { id: by('Cc').id, expected_updated_at: by('Cc').updated_at })));
  assert.deepEqual(edited.map(s => s.name), ['Aa', 'Cc novo', 'Bb'], 'a edição não desfaz a ordem');
  assert.deepEqual(plain(w.api.Rules.moveService(w.T.pro1, by('Aa').id, 'up')).map(s => s.name), ['Aa', 'Cc novo', 'Bb'], 'limite do topo é no-op');
  assert.equal(code(() => w.api.Rules.moveService(w.T.pro1, by('Aa').id, 'sideways')), 'INVALID_INPUT');
  assert.equal(code(() => w.api.Rules.moveService(w.T.pro1, 'svc_inexistente', 'up')), 'INVALID_SERVICE');
  // serviço legado sem revisão e sem posição: mover não inventa uma revisão
  w.api.DB.appendRows('SERVICES', [{ id: 'svc_old1', user_id: 'pro_2', name: 'L1', duration: '30', enabled: 'true', price: '', sort_order: '', updated_at: '', archived: 'false' },
    { id: 'svc_old2', user_id: 'pro_2', name: 'L2', duration: '30', enabled: 'true', price: '', sort_order: '', updated_at: '', archived: 'false' }]);
  w.api.Rules.moveService(w.T.pro2, 'svc_old2', 'up');
  assert.deepEqual(plain(w.api.Rules.adminServices('pro_2')).map(s => [s.name, s.updated_at]), [['L2', ''], ['L1', '']]);
  assert.equal(rowsOf(w.api, 'SERVICES').filter(r => r.user_id === 'pro_2').every(r => r.updated_at === ''), true);
});

test('C-svc: alterar duração/preço/nome preserva agendamentos e recebimentos já existentes (snapshot no atendimento)', () => {
  const w = bookable();
  const mine = book(w, 'cli1', 'rafael', w.date, '09:00', { service_id: w.corte.id, expected_price: 40 });
  w.api.Rules.saveService(w.T.pro1, svcInput('Corte longo', { id: w.corte.id, expected_updated_at: w.corte.updated_at, duration: 60, price: '99,00' }));
  const stored = plain(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', mine.appointment_id));
  assert.deepEqual([stored.start_time, stored.end_time, stored.service_name, stored.service_price], ['09:00', '09:30', 'Corte', '40.00']);
  const own = plain(w.api.Appointments.getUpcomingForUser({ user_id: 'cli_1' }))[0];
  assert.deepEqual([own.end_time, own.service_price, own.service_name], ['09:30', 40, 'Corte']);
  // o intervalo já reservado continua ocupado e o novo serviço de 60 min respeita o agendamento antigo
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '09:00', { service_id: w.corte.id })), 'SLOT_TAKEN');
  assert.equal(code(() => book(w, 'cli2', 'rafael', w.date, '10:00', { service_id: w.corte.id })), null, 'grade nova de 60 min: 10:00 livre');
  // serviço arquivado: o agendamento e a linha do serviço seguem existindo para o histórico
  const fresh = plain(w.api.Rules.adminServices('pro_1'))[0];
  w.api.Rules.archiveService(w.T.pro1, fresh.id, fresh.updated_at);
  assert.equal(w.api.DB.readByKey('APPOINTMENTS', 'appointment_id', mine.appointment_id).service_name, 'Corte');
  assert.equal(svcRows(w).length, 1);
});

test('C-svc: o painel não usa mais a substituição total (Rules.saveServices) e cada mutação toca só o serviço citado', () => {
  for (const file of ['ProPanel.html', 'ProController.html', 'Scripts.html', 'Components.html', 'ComponentsAccount.html', 'ComponentsPublic.html', 'ComponentsAssistant.html', 'ClientServices.html']) {
    const text = readProjectFile(file);
    assert.equal(/saveServices|apiSaveServices/.test(text), false, file + ' não deve chamar a substituição total do catálogo');
  }
  for (const name of ['saveService', 'archiveService', 'moveService']) assert.equal(new RegExp('Api\\.' + name + '\\(').test(readProjectFile('ProController.html')), true, 'painel usa Api.' + name);
  const w = world();
  w.api.Rules.saveService(w.T.pro1, svcInput('Aa')); w.api.Rules.saveService(w.T.pro1, svcInput('Bb')); w.api.Rules.saveService(w.T.pro2, svcInput('Alheio'));
  const writes = [];
  w.h.run('(function(){const u=DB.updateRowByKey,a=DB.appendRows,r=DB.replaceUserRows;DB.updateRowByKey=function(s,k,v){__w.push([s,v]);return u.apply(this,arguments);};DB.appendRows=function(s){__w.push([s,"append"]);return a.apply(this,arguments);};DB.replaceUserRows=function(s){__w.push([s,"replace"]);return r.apply(this,arguments);};})()'.replace(/__w/g, 'globalThis.__w'));
  w.h.context.__w = writes;
  const list = plain(w.api.Rules.adminServices('pro_1'));
  w.api.Rules.saveService(w.T.pro1, svcInput('Aa2', { id: list[0].id, expected_updated_at: list[0].updated_at }));
  assert.deepEqual(writes.filter(x => x[0] === 'SERVICES').map(x => x[1]), [list[0].id], 'só a linha editada foi escrita');
  assert.equal(writes.some(x => x[1] === 'replace'), false, 'nenhuma substituição total das linhas do usuário');
});

/* =====================================================================================================
 * D. ISOLAMENTO / AUTORIZAÇÃO: endpoint x papel, orientado por tabela (Auth.gs real)
 *   Papéis: visitante (sem token / token lixo), cliente, conta suspensa, sessão expirada, sessão revogada (logout),
 *   OUTRO profissional (com ids do profissional 1 forjados e user_id forjado no corpo) e o dono.
 * ===================================================================================================== */
const MARK = ['ClienteRafaelUnico', 'ServicoRafaelUnico', 'DescRafaelUnico', 'rafael', 'r@x.com', 'ABC123XYZ', 'req_secret_1', 'apt_p1_'];
const SHEETS = ['USERS', 'APPOINTMENTS', 'PAYMENTS', 'SERVICES', 'SERVICE_CATEGORIES', 'BUSINESS_HOURS', 'SCHEDULE_EXCEPTIONS', 'PROFESSIONAL_SETTINGS', 'REVIEWS'];
const dump = (api, only) => JSON.stringify(SHEETS.map(s => rowsOf(api, s).filter(r => !only || r.user_id === only || (s === 'USERS' && r.user_id === only))));

function populated() {
  const w = world();
  const { api, d } = w;
  seedWeek(api, 'pro_1'); seedWeek(api, 'pro_2');
  const svc = plain(api.Rules.saveService(w.T.pro1, svcInput('ServicoRafaelUnico')))[0];
  w.svc = svc;
  api.DB.appendRows('APPOINTMENTS', [
    apt('apt_p1_sched', 'pro_1', d(-1), '10:00', '10:30', 'scheduled', { customer_name: 'ClienteRafaelUnico', confirmation_token: 'ABC123XYZ', request_id: 'req_secret_1', last_request_id: 'req_secret_1', operation_ids: '["req_secret_1"]' }),
    apt('apt_p1_done', 'pro_1', d(-1), '11:00', '11:30', 'completed', { customer_name: 'ClienteRafaelUnico' }),
    apt('apt_p1_open', 'pro_1', d(-2), '11:00', '11:30', 'completed', { customer_name: 'ClienteRafaelUnico' }),
    apt('apt_p1_exp', 'pro_1', d(-4), '09:00', '09:30', 'expired', { customer_name: 'ClienteRafaelUnico' }),
    apt('apt_p2_sched', 'pro_2', d(-1), '10:00', '10:30', 'scheduled', { customer_name: 'ClienteDoOutro', client_user_id: 'cli_2' })
  ]);
  api.DB.appendRows('PAYMENTS', [pay('pay_p1', 'pro_1', 'apt_p1_done', '50.00', w.today)]);
  api.DB.appendRows('SCHEDULE_EXCEPTIONS', [{ id: 'exc_p1', user_id: 'pro_1', date: d(5), type: 'closed_day', start_time: '', end_time: '', description: 'DescRafaelUnico', created_at: api.Utils.nowIso() }]);
  api.DB.appendRows('REVIEWS', [{ id: 'rev_p1', appointment_id: 'apt_p1_done', user_id: 'pro_1', client_user_id: 'cli_1', technical: '5', expectation: '5', service: '5', environment: '', hygiene: '',
    punctuality: '', value: '', comment: 'ComentarioRafaelUnico', comment_status: 'public', review_status: 'active', created_at: api.Utils.nowIso(), updated_at: api.Utils.nowIso(), comment_public_opt_in: 'true' }]);
  api.Reputation.invalidate('pro_1');
  return w;
}

const hoursList = w => w.api.Schedule.getBusinessHours('pro_1', false).map(r => ({ weekday: r.weekday, enabled: r.enabled, start_time: r.start_time, end_time: r.end_time,
  break_start: r.break_start, break_end: r.break_end, appointment_duration: r.appointment_duration, buffer_minutes: r.buffer_minutes }));
/** [endpoint, tipo para o OUTRO profissional, chamada]. read = só leitura da própria conta; own = grava só na conta do chamador; CODE = recusa por id alheio. */
const MATRIX = [
  ['apiGetAdminBoot', 'read', (w, t) => w.ep.apiGetAdminBoot(t)],
  ['apiGetAdminDayAgenda', 'read', (w, t) => w.ep.apiGetAdminDayAgenda(t, w.d(-1))],
  ['apiUpdateAppointmentStatus', 'NOT_FOUND', (w, t) => w.ep.apiUpdateAppointmentStatus(t, 'apt_p1_sched', 'no_show')],
  ['apiGetAppointmentHistory', 'read', (w, t) => w.ep.apiGetAppointmentHistory(t, 'all', 1)],
  ['apiGetPaymentsToRecord', 'read', (w, t) => w.ep.apiGetPaymentsToRecord(t, 1)],
  ['apiGetExpiredAppointments', 'read', (w, t) => w.ep.apiGetExpiredAppointments(t, 1)],
  ['apiGetScheduleConfig', 'read', (w, t) => w.ep.apiGetScheduleConfig(t)],
  ['apiSaveBusinessHours', 'own', (w, t) => w.ep.apiSaveBusinessHours(t, hoursList(w).map(h => ({ ...h, user_id: 'pro_1' })))],
  ['apiSaveBusinessDays', 'own', (w, t) => w.ep.apiSaveBusinessDays(t, [{ weekday: 1, enabled: true, user_id: 'pro_1', id: 'bh_pro_11' }])],
  ['apiAddScheduleException', 'own', (w, t) => w.ep.apiAddScheduleException(t, { date: w.d(6), type: 'closed_day', description: 'Folga', user_id: 'pro_1' })],
  ['apiDeleteScheduleException', 'NOT_FOUND', (w, t) => w.ep.apiDeleteScheduleException(t, 'exc_p1')],
  ['apiSaveRules', 'own', (w, t) => w.ep.apiSaveRules(t, { min_advance_minutes: 0, max_advance_days: 30, cancel_min_minutes: 0, reschedule_min_minutes: 0, user_id: 'pro_1' })],
  ['apiSaveServices (legado, id alheio)', 'INVALID_SERVICE', (w, t) => w.ep.apiSaveServices(t, [{ name: 'ServicoRafaelUnico', id: w.svc.id, duration: 30, price: '40', enabled: true, user_id: 'pro_1' }])],
  ['apiSaveService (criar)', 'own', (w, t) => w.ep.apiSaveService(t, svcInput('Servico novo', { user_id: 'pro_1' }))],
  ['apiSaveService (id alheio)', 'INVALID_SERVICE', (w, t) => w.ep.apiSaveService(t, svcInput('Outro nome', { id: w.svc.id, expected_updated_at: w.svc.updated_at }))],
  ['apiArchiveService', 'INVALID_SERVICE', (w, t) => w.ep.apiArchiveService(t, w.svc.id, w.svc.updated_at)],
  ['apiMoveService', 'INVALID_SERVICE', (w, t) => w.ep.apiMoveService(t, w.svc.id, 'up')],
  ['apiGetAnalytics', 'read', (w, t) => w.ep.apiGetAnalytics(t, { period: '7d' })],
  ['apiRecordPayment', 'NOT_FOUND', (w, t) => w.ep.apiRecordPayment(t, { appointment_id: 'apt_p1_open', amount: '25.00', method: 'cash', user_id: 'pro_1', recorded_by: 'pro_1' })],
  ['apiGetProfessionalReviews', 'read', (w, t) => w.ep.apiGetProfessionalReviews(t, 1)],
  ['apiGetEstablishment', 'read', (w, t) => w.ep.apiGetEstablishment(t)],
  ['apiSetBookingVisibility', 'own', (w, t) => w.ep.apiSetBookingVisibility(t, true)]
];

for (const [name, foreign, call] of MATRIX) {
  test('D-authz: ' + name + ' x papéis (visitante, cliente, suspenso, expirado, revogado, outro profissional, dono)', () => {
    const w = populated();
    const before = dump(w.api);
    const reject = (label, tok, expected) => {
      const res = plain(call(w, tok));
      assert.equal(res.ok, false, label + ' deveria ser recusado');
      assert.equal(res.error.code, expected, label);
      assert.deepEqual(Object.keys(res.error).sort(), ['code', 'correlation_id', 'message'], label + ': só mensagem, código e correlação');
      for (const m of MARK) assert.equal(JSON.stringify(res).includes(m), false, label + ' vazou ' + m);
      assert.equal(dump(w.api), before, label + ' não pode gravar nada');
    };
    reject('visitante sem token', '', 'UNAUTHORIZED'); reject('visitante com token inválido', 'abc.def', 'UNAUTHORIZED'); reject('token nulo', null, 'UNAUTHORIZED');
    reject('cliente', w.T.cli1, 'FORBIDDEN');
    reject('conta suspensa', w.T.susp, 'UNAUTHORIZED');
    const expiredToken = w.token('pro_1');
    w.clock.offset = 15 * DAY; reject('sessão expirada', expiredToken, 'UNAUTHORIZED'); w.clock.offset = 0;
    const revoked = w.token('pro_1'); w.api.Auth.logout(revoked); reject('sessão revogada', revoked, 'UNAUTHORIZED');
    // cache nunca é a única fonte de autorização: usuário "ativo" em cache + suspenso na planilha => recusado
    w.api.Users.findById('pro_1', false);
    w.api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { status: 'suspended' });
    const stillCached = w.api.AppCache.get(w.api.AppCache.keys.userById('pro_1'));
    assert.ok(stillCached && stillCached.status === 'active', 'o cache ainda diz "ativo"');
    const snap = dump(w.api);
    const res = plain(call(w, w.T.pro1)); assert.equal(res.ok, false); assert.equal(res.error.code, 'UNAUTHORIZED'); assert.equal(dump(w.api), snap);
    w.api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { status: 'active' });

    // OUTRO profissional com ids/dono forjados
    const pro1Before = dump(w.api, 'pro_1');
    const other = plain(call(w, w.T.pro2));
    if (foreign === 'read' || foreign === 'own') {
      assert.equal(other.ok, true, 'pedido legítimo do profissional 2: ' + JSON.stringify(other.error || ''));
      const json = JSON.stringify(other.data);
      for (const m of MARK) assert.equal(json.includes(m), false, 'dados do profissional 1 vazaram para o 2: ' + m);
    } else {
      assert.equal(other.ok, false); assert.equal(other.error.code, foreign);
      for (const m of MARK) assert.equal(JSON.stringify(other).includes(m), false, 'erro vazou ' + m);
    }
    assert.equal(dump(w.api, 'pro_1'), pro1Before, 'nada do profissional 1 foi alterado pelo profissional 2');
    if (foreign === 'own') {
      const mine = ['SERVICES', 'BUSINESS_HOURS', 'SCHEDULE_EXCEPTIONS', 'PROFESSIONAL_SETTINGS'].flatMap(s => rowsOf(w.api, s).filter(r => r.user_id === 'pro_2'));
      assert.ok(mine.length > 0, 'a gravação ficou na conta do chamador');
    }
    // dono
    const owner = plain(call(w, w.T.pro1));
    assert.equal(owner.ok, true, 'o dono é atendido: ' + JSON.stringify(owner.error || ''));
  });
}

test('D-authz: a assinatura dos endpoints do painel nunca aceita o dono como argumento (o dono é a sessão)', () => {
  const code_ = readProjectFile('Code.gs').replace(/\r/g, '');
  const panel = ['apiGetAdminBoot', 'apiGetAdminDayAgenda', 'apiUpdateAppointmentStatus', 'apiGetAppointmentHistory', 'apiGetPaymentsToRecord', 'apiGetExpiredAppointments',
    'apiGetScheduleConfig', 'apiSaveBusinessHours', 'apiSaveBusinessDays', 'apiAddScheduleException', 'apiDeleteScheduleException', 'apiSaveRules', 'apiSaveService',
    'apiArchiveService', 'apiMoveService', 'apiGetAnalytics', 'apiRecordPayment', 'apiGetProfessionalReviews'];
  for (const name of panel) {
    const m = new RegExp('function ' + name + '\\(([^)]*)\\)').exec(code_);
    assert.ok(m, name + ' existe');
    assert.equal(/user|owner|professional|slug|pro_?id/i.test(m[1]), false, name + ' não deve receber o dono por argumento: (' + m[1] + ')');
  }
});

/* =====================================================================================================
 * G. CUSTO NO BACKEND (contagem de leituras de aba; planilha em memória, não mede latência)
 * ===================================================================================================== */
/** Conta leituras por aba (getDataRange / getRange.getValues) e linhas devolvidas. */
function meter(w) {
  const stats = { reads: {}, rows: 0, total: 0 };
  for (const [name, sheet] of w.h.sheets) {
    if (sheet.__metered) continue;
    sheet.__metered = true;
    const range = sheet.getRange.bind(sheet);   // getDataRange() passa por getRange() no harness: contar só aqui evita contagem dupla
    sheet.getRange = (...a) => { const r = range(...a); const gv = r.getValues; r.getValues = () => { const v = gv(); stats.reads[name] = (stats.reads[name] || 0) + 1; stats.total++; stats.rows += v.length; return v; }; return r; };
  }
  stats.reset = () => { stats.reads = {}; stats.rows = 0; stats.total = 0; };
  return stats;
}
function bigWorld() {
  const w = populated();
  const rows = [], pays = [];
  for (let i = 0; i < 300; i++) {
    const day = w.d(-1 - (i % 120)), id = 'apt_big_' + i;
    rows.push(apt(id, i % 5 ? 'pro_1' : 'pro_2', day, '09:00', '09:30', i % 7 ? 'completed' : 'cancelled', { service_id: w.svc.id }));
    if (i % 7 && i % 3) pays.push(pay('pay_big_' + i, i % 5 ? 'pro_1' : 'pro_2', id, '45.00', day));
  }
  w.api.DB.appendRows('APPOINTMENTS', rows); w.api.DB.appendRows('PAYMENTS', pays);
  return w;
}

test('G-perf: apiGetAdminBoot lê cada aba no máximo uma vez (memo da requisição) e o payload é só do dono', t => {
  const w = bigWorld(), m = meter(w);
  w.ep.apiGetAdminBoot(w.T.pro1);                       // aquece caches
  m.reset();
  const res = plain(w.ep.apiGetAdminBoot(w.T.pro1));
  assert.equal(res.ok, true);
  const bytes = JSON.stringify(res.data).length;
  t.diagnostic('boot: leituras de aba=' + m.total + ' por aba=' + JSON.stringify(m.reads) + ' linhas lidas=' + m.rows + ' payload=' + bytes + ' bytes');
  for (const [sheet, n] of Object.entries(m.reads)) assert.ok(n <= 1, sheet + ' lida ' + n + 'x no boot');
  assert.ok(m.total <= 9, 'orçamento de leituras do boot (medido: 7): ' + m.total);
  assert.ok(bytes < 20000, 'payload do boot: ' + bytes);
  assert.equal(res.data.todayAgenda.appointments.every(a => a.appointment_id.startsWith('apt_')), true);
});

test('G-perf: leituras e escritas DENTRO do lock são mínimas nas operações do painel e da reserva', t => {
  const w = bigWorld(), m = meter(w);
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_lock1', 'pro_1', w.d(-1), '13:00', '13:30', 'scheduled'), apt('apt_lock2', 'pro_1', w.d(-1), '14:00', '14:30', 'completed')]);
  const svc = plain(w.api.Rules.adminServices('pro_1'))[0];
  const ops = {
    updateStatus: () => w.api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_lock1', 'completed'),
    recordPayment: () => w.api.Payments.record(w.T.pro1, { appointment_id: 'apt_lock2', amount: '20.00', method: 'pix' }),
    saveService: () => w.api.Rules.saveService(w.T.pro1, svcInput('Novo', {})),
    editService: () => w.api.Rules.saveService(w.T.pro1, svcInput('ServicoRafaelUnico', { id: svc.id, expected_updated_at: svc.updated_at, price: '41,00' })),
    book: () => book(w, 'cli2', 'rafael', w.d(3), '09:00', { service_id: svc.id }),
    saveBusinessDays: () => w.api.Schedule.saveBusinessDays(w.T.pro1, [{ weekday: 2, enabled: true }])
  };
  const out = {};
  for (const [name, run] of Object.entries(ops)) {
    w.locks.maxReadsInLock = 0; w.locks.maxWritesInLock = 0; m.reset();
    run();
    out[name] = { reads: m.reads, readsTotal: m.total, readsInLock: w.locks.maxReadsInLock, writesInLock: w.locks.maxWritesInLock, rowsRead: m.rows };
  }
  t.diagnostic('locks: ' + JSON.stringify(out));
  for (const [name, v] of Object.entries(out)) { assert.ok(v.readsInLock <= 12, name + ' lê ' + v.readsInLock + ' vezes dentro do lock'); assert.ok(v.writesInLock <= 2, name + ' escreve ' + v.writesInLock + ' vezes dentro do lock'); }
});

/* =====================================================================================================
 * E. CACHE: chaves por usuário, invalidação após cada escrita, cache nunca é fonte única de autorização
 * ===================================================================================================== */
const GLOBAL_KEY = /^(db_init_|sys_settings_|platform_version$|domain_version_)/;
function warmEverything(w, pro, slug, svcId, date) {
  const { api } = w;
  api.Rules.services(pro, false); api.Rules.config(pro, false); api.Schedule.getBusinessHours(pro, true); api.Schedule.getExceptionsForUser(pro, true);
  api.Availability.getPublicDaySlots(slug, date, svcId); api.Availability.getMonthAvailability(slug, date.slice(0, 7), svcId);
  api.Reputation.summary(pro); api.Users.findById(pro, false);
}

test('E-cache: toda chave de dados de usuário carrega o id do dono; contas diferentes nunca compartilham resultado', () => {
  const w = populated();
  const svc2 = plain(w.api.Rules.saveService(w.T.pro2, svcInput('ServicoDoOutro', { price: '99,00', duration: 45 })))[0];
  w.api.DB.appendRows('APPOINTMENTS', [apt('apt_p2_done', 'pro_2', w.today, '00:00', '00:01', 'completed')]);
  w.api.DB.appendRows('PAYMENTS', [pay('pay_p2', 'pro_2', 'apt_p2_done', '99.00', w.today)]);
  const date = w.d(3);
  warmEverything(w, 'pro_1', 'rafael', w.svc.id, date); warmEverything(w, 'pro_2', 'outro', svc2.id, date);
  const a1 = plain(w.api.Analytics.getForUser({ user_id: 'pro_1' }, { period: 'today' })), a2 = plain(w.api.Analytics.getForUser({ user_id: 'pro_2' }, { period: 'today' }));
  assert.equal(a1.metrics.received.value, 5000); assert.equal(a2.metrics.received.value, 9900, 'a mesma consulta em cache não serve o resultado de outra conta');
  assert.equal(plain(w.api.Rules.services('pro_2', false))[0].name, 'ServicoDoOutro');
  assert.equal(plain(w.api.Rules.services('pro_1', false))[0].name, 'ServicoRafaelUnico');
  const keys = [...w.h.cache.keys()];
  assert.ok(keys.length > 8, 'caches aquecidos: ' + keys.length);
  for (const k of keys) {
    if (GLOBAL_KEY.test(k)) continue;
    assert.ok(/pro_1|pro_2|cli_1|cli_2/.test(k) || /^analytics_v\d+_[0-9a-f]{20,}$/.test(k), 'chave sem dono identificável: ' + k);
  }
  // o JSON em cache de cada chave de pro_1 não contém dados do pro_2 e vice-versa
  for (const [k, v] of w.h.cache) {
    if (/pro_1/.test(k)) assert.equal(/ServicoDoOutro|ClienteDoOutro|pro_2/.test(v), false, k);
    if (/pro_2/.test(k)) assert.equal(/ServicoRafaelUnico|ClienteRafaelUnico|"pro_1"/.test(v), false, k);
  }
});

test('E-cache: cada escrita do painel/reserva invalida o que foi lido em cache (serviços, agenda, horários, bloqueios, regras)', () => {
  const w = populated();
  const date = w.d(3), { api } = w;
  const slotsAt = time => plain(api.Availability.getPublicDaySlots('rafael', date, w.svc.id)).slots.find(s => s.time === time);
  const free = () => plain(api.Availability.getMonthAvailability('rafael', date.slice(0, 7), w.svc.id)).days.find(x => x.date === date).freeCount;
  const warm = () => { warmEverything(w, 'pro_1', 'rafael', w.svc.id, date); };
  warm(); assert.equal(slotsAt('09:00').status, 'available'); const free0 = free();
  // reservar
  const b = book(w, 'cli1', 'rafael', date, '09:00', { service_id: w.svc.id });
  assert.equal(slotsAt('09:00').status, 'occupied', 'reserva invalida a linha do tempo em cache'); assert.equal(free(), free0 - 1, 'e o calendário mensal');
  // cancelar
  warm(); api.Appointments.cancelMyAppointment(w.T.cli1, b.appointment_id, { request_id: reqId() });
  assert.equal(slotsAt('09:00').status, 'available'); assert.equal(free(), free0);
  // remarcar (dia antigo e novo)
  const b2 = book(w, 'cli1', 'rafael', date, '09:00', { service_id: w.svc.id });
  warm(); assert.equal(slotsAt('10:00').status, 'available');
  api.Appointments.reschedule(w.T.cli1, b2.appointment_id, { request_id: reqId(), date, start_time: '10:00' });
  assert.equal(slotsAt('09:00').status, 'available'); assert.equal(slotsAt('10:00').status, 'occupied');
  api.Appointments.cancelMyAppointment(w.T.cli1, b2.appointment_id, { request_id: reqId() });
  // bloqueio e remoção do bloqueio
  warm(); const exc = plain(api.Schedule.addException(w.T.pro1, { date, type: 'blocked_period', start_time: '09:00', end_time: '09:30', description: 'x' })).find(e => e.date === date);
  assert.equal(slotsAt('09:00').status, 'blocked');
  warm(); api.Schedule.deleteException(w.T.pro1, exc.id); assert.equal(slotsAt('09:00').status, 'available');
  // expediente por dia
  const weekday = api.Utils.getWeekday(date);
  warm(); api.Schedule.saveBusinessDays(w.T.pro1, [{ weekday, enabled: false }]);
  assert.equal(plain(api.Availability.getPublicDaySlots('rafael', date, w.svc.id)).isClosed, true); assert.equal(free(), 0);
  warm(); api.Schedule.saveBusinessDays(w.T.pro1, [{ weekday, enabled: true }]); assert.equal(slotsAt('09:00').status, 'available');
  // regras de antecedência
  warm(); assert.equal(api.Rules.config('pro_1', false).max_advance_days, 45);
  api.Rules.save(w.T.pro1, { min_advance_minutes: 0, max_advance_days: 2, cancel_min_minutes: 0, reschedule_min_minutes: 0 });
  assert.equal(api.Rules.config('pro_1', false).max_advance_days, 2, 'regras em cache foram trocadas'); assert.equal(plain(api.Availability.getPublicDaySlots('rafael', date, w.svc.id)).isClosed, true);
  api.Rules.save(w.T.pro1, { min_advance_minutes: 0, max_advance_days: 45, cancel_min_minutes: 0, reschedule_min_minutes: 0 });
  // serviços: editar, mover, arquivar, criar
  warm(); const cur = plain(api.Rules.adminServices('pro_1'))[0];
  api.Rules.saveService(w.T.pro1, svcInput('ServicoRafaelUnico', { id: cur.id, expected_updated_at: cur.updated_at, duration: 60, price: '70,00' }));
  assert.equal(plain(api.Rules.services('pro_1', false))[0].duration, 60, 'catálogo em cache foi trocado');
  assert.equal(plain(api.Availability.getPublicDaySlots('rafael', date, w.svc.id)).slots.length, 3, 'grade de 60 min');
  const created = plain(api.Rules.saveService(w.T.pro1, svcInput('Segundo')));
  assert.equal(plain(api.Rules.services('pro_1', false)).length, 2);
  api.Rules.moveService(w.T.pro1, created.find(s => s.name === 'Segundo').id, 'up');
  assert.equal(plain(api.Rules.services('pro_1', false))[0].name, 'Segundo');
  const second = plain(api.Rules.adminServices('pro_1'))[0];
  api.Rules.archiveService(w.T.pro1, second.id, second.updated_at);
  assert.deepEqual(plain(api.Rules.services('pro_1', false)).map(s => s.name), ['ServicoRafaelUnico']);
});

test('E-cache: concluir, receber e avaliar invalidam analytics/reputação em cache do dono (e só dele)', () => {
  const w = populated();
  const { api } = w;
  const an = who => plain(api.Analytics.getForUser({ user_id: who }, { period: '7d' }));
  const before1 = an('pro_1'), before2 = an('pro_2');
  assert.equal(an('pro_1').version, before1.version, 'sem escrita, a versão do cache não muda');
  // concluir
  api.Appointments.updateStatusAdmin(w.T.pro1, 'apt_p1_sched', 'completed');
  assert.equal(an('pro_1').metrics.completed, before1.metrics.completed + 1);
  assert.equal(an('pro_2').version, before2.version, 'o cache do outro profissional não é descartado');
  // receber
  const paid0 = an('pro_1').metrics.received.value;
  api.Payments.record(w.T.pro1, { appointment_id: 'apt_p1_open', amount: '25,50', method: 'cash', date: w.today });
  assert.equal(an('pro_1').metrics.received.value, paid0 + 2550);
  // avaliação nova (cliente) — reputação do painel e do perfil público
  const rep0 = plain(api.Reviews.forProfessional(w.T.pro1, 1)).summary.count, an0 = an('pro_1').reputation.count;
  api.Reputation.summary('pro_1');
  api.DB.appendRows('APPOINTMENTS', [apt('apt_p1_review', 'pro_1', w.d(-3), '09:00', '09:30', 'completed', { client_user_id: 'cli_2', completed_at: w.d(-3) + 'T10:00:00' })]);
  api.Reviews.save(w.T.cli2, 'apt_p1_review', { scores: { technical: 4, expectation: 4, service: 4 } });
  assert.equal(plain(api.Reviews.forProfessional(w.T.pro1, 1)).summary.count, rep0 + 1, 'painel enxerga a avaliação nova');
  assert.equal(api.Reputation.summary('pro_1').count, rep0 + 1, 'reputação pública também');
  assert.equal(an('pro_1').reputation.count, an0 + 1, 'analytics também');
});

test('E-cache: Reputation.invalidate e AppCache.invalidateUserProfile descartam as chaves do usuário e sobem as revisões certas', () => {
  const w = populated();
  const { api } = w, A = api.AppCache;
  api.Reputation.summary('pro_1'); api.Users.findById('pro_1', false);
  assert.ok(A.get('reputation_v2_pro_1') && A.get(A.keys.userById('pro_1')));
  const dv = () => plain(A.domainVersions()), av = A.analyticsVersion('pro_1'), av2 = A.analyticsVersion('pro_2');
  let v0 = dv(); api.Reputation.invalidate('pro_1'); let v1 = dv();
  assert.equal(A.get('reputation_v2_pro_1'), null);
  assert.notEqual(A.analyticsVersion('pro_1'), av); assert.equal(A.analyticsVersion('pro_2'), av2, 'outra conta intacta');
  for (const d of ['reputation', 'catalog', 'analytics']) assert.notEqual(v1[d], v0[d], d + ' subiu');
  for (const d of ['accounts', 'commerce', 'ad_plans', 'ai']) assert.equal(v1[d], v0[d], d + ' não mudou');
  v0 = dv(); A.invalidateUserProfile('pro_1', 'rafael', 'rafael'); v1 = dv();   // o que a suspensão/edição de conta executa
  assert.equal(A.get(A.keys.userById('pro_1')), null);
  for (const d of ['accounts', 'catalog', 'commerce', 'campaigns', 'analytics']) assert.notEqual(v1[d], v0[d], d + ' subiu');
  // conta suspensa: com o cache "ativo" ainda de pé, sessão, reserva pública e agenda pública já recusam
  api.Users.findById('pro_1', false);
  api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { status: 'suspended' });
  assert.equal(code(() => api.Auth.requireProfessional(w.T.pro1)), 'UNAUTHORIZED');
  assert.equal(code(() => api.Availability.getPublicDaySlots('rafael', w.d(3), undefined)), 'NOT_FOUND');
  assert.equal(code(() => book(w, 'cli1', 'rafael', w.d(3), '09:00')), 'NOT_FOUND');
});

/* =====================================================================================================
 * F. EXPOSIÇÃO: respostas e erros dos endpoints do painel não vazam credenciais, ids sensíveis, outras contas nem stack
 * ===================================================================================================== */
const SENSITIVE_KEYS = ['confirmation_token', 'client_user_id', 'request_id', 'last_request_id', 'operation_ids', 'last_operation', 'ad_campaign_id', 'status_changed_by',
  'status_changed_at', 'status_reason', 'password_hash', 'session_version', 'invite_hash', 'invite_target', 'invite_expires', 'tv_key_hash', 'recorded_by', 'created_by', 'expired_from_status'];
const SECRET_VALUES = ['ABC123XYZ', 'req_secret_1', 'SECRETSALTHASH', 'TVHASHSECRET', 'INVITEHASHSECRET', 'cli_1', 'cli_2', 'ClienteDoOutro', 'pro_2', 'outro', 'o@x.com', 'l@x.com', 'ComentarioOutro'];
function leaks(value, { ownUserId = false } = {}) {
  const json = JSON.stringify(value), found = [];
  for (const k of SENSITIVE_KEYS.concat(ownUserId ? [] : ['user_id'])) if (json.includes('"' + k + '"')) found.push('chave ' + k);
  for (const s of SECRET_VALUES) if (json.includes(s)) found.push('valor ' + s);
  return found;
}
function sensitiveWorld() {
  const w = populated();
  w.api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { password_hash: 'pbkdf2-sha256$600000$SECRETSALTHASH', tv_key_hash: 'TVHASHSECRET', invite_hash: 'INVITEHASHSECRET', invite_target: 'pro_2' });
  w.api.DB.appendRows('REVIEWS', [{ id: 'rev_other', appointment_id: 'apt_p2_sched', user_id: 'pro_2', client_user_id: 'cli_2', technical: '1', expectation: '1', service: '1', environment: '', hygiene: '', punctuality: '', value: '',
    comment: 'ComentarioOutro', comment_status: 'public', review_status: 'active', created_at: w.api.Utils.nowIso(), updated_at: w.api.Utils.nowIso(), comment_public_opt_in: 'true' }]);
  return w;
}

test('F-expo: respostas do painel (boot, histórico, a registrar, agenda, serviços, expediente, avaliações, recebimento, analytics) não vazam nada sensível', () => {
  const w = sensitiveWorld(), t = w.T.pro1;
  const svc = w.svc;
  const calls = [
    ['apiGetAdminBoot', { ownUserId: true }, () => w.ep.apiGetAdminBoot(t)],
    ['apiGetAdminDayAgenda', {}, () => w.ep.apiGetAdminDayAgenda(t, w.d(-1))],
    ['apiGetAppointmentHistory', {}, () => w.ep.apiGetAppointmentHistory(t, 'all', 1)],
    ['apiGetPaymentsToRecord', {}, () => w.ep.apiGetPaymentsToRecord(t, 1)],
    ['apiGetExpiredAppointments', {}, () => w.ep.apiGetExpiredAppointments(t, 1)],
    ['apiGetProfessionalReviews', {}, () => w.ep.apiGetProfessionalReviews(t, 1)],
    ['apiGetAnalytics', {}, () => w.ep.apiGetAnalytics(t, { period: '7d' })],
    ['apiGetScheduleConfig', { ownUserId: true }, () => w.ep.apiGetScheduleConfig(t)],
    ['apiSaveBusinessDays', { ownUserId: true }, () => w.ep.apiSaveBusinessDays(t, [{ weekday: 1, enabled: true }])],
    ['apiSaveService (criar)', {}, () => w.ep.apiSaveService(t, svcInput('Criado agora'))],
    ['apiSaveService (editar)', {}, () => w.ep.apiSaveService(t, svcInput('ServicoRafaelUnico', { id: svc.id, expected_updated_at: svc.updated_at, price: '45,00' }))],
    ['apiMoveService', {}, () => w.ep.apiMoveService(t, svc.id, 'down')],
    ['apiRecordPayment', {}, () => w.ep.apiRecordPayment(t, { appointment_id: 'apt_p1_open', amount: '10,00', method: 'pix' })],
    ['apiRecordPayment (replay)', {}, () => w.ep.apiRecordPayment(t, { appointment_id: 'apt_p1_open', amount: '10,00', method: 'pix' })],
    ['apiUpdateAppointmentStatus', {}, () => w.ep.apiUpdateAppointmentStatus(t, 'apt_p1_sched', 'no_show')],
    ['apiArchiveService', {}, () => w.ep.apiArchiveService(t, w.api.Rules.adminServices('pro_1').find(s => s.name === 'Criado agora').id, w.api.Rules.adminServices('pro_1').find(s => s.name === 'Criado agora').updated_at)]
  ];
  for (const [name, opts, run] of calls) {
    const res = plain(run());
    assert.equal(res.ok, true, name + ' deveria funcionar: ' + JSON.stringify(res.error || ''));
    assert.deepEqual(leaks(res, opts), [], name);
    assert.equal(Object.keys(res).sort().join(), 'correlation_id,data,ok', name + ': envelope');
  }
  // mensagens de erro de regra de negócio também não carregam dados
  for (const [label, run] of [['recebimento divergente', () => w.ep.apiRecordPayment(t, { appointment_id: 'apt_p1_open', amount: '11,00', method: 'pix' })],
    ['serviço desatualizado', () => w.ep.apiSaveService(t, svcInput('Qualquer', { id: svc.id, expected_updated_at: 'velho' }))],
    ['atendimento alheio', () => w.ep.apiUpdateAppointmentStatus(t, 'apt_p2_sched', 'no_show')], ['dia inválido', () => w.ep.apiSaveBusinessDays(t, [{ weekday: 9 }])]]) {
    const res = plain(run()); assert.equal(res.ok, false, label); assert.deepEqual(leaks(res), [], label);
    assert.deepEqual(Object.keys(res.error).sort(), ['code', 'correlation_id', 'message'], label);
  }
});

test('F-expo: falha interna vira mensagem genérica com correlação, sem stack, caminho de arquivo ou texto da exceção', () => {
  const w = populated();
  w.h.run(`(function(){const o=DB.readColumns;DB.readColumns=function(s){if(s==='APPOINTMENTS'||s==='REVIEWS')throw new TypeError('boom SECRET_SHEET_ID_123 at Object.x (Database.gs:77:3)');return o.apply(this,arguments);};})()`);
  for (const run of [() => w.ep.apiGetAppointmentHistory(w.T.pro1, 'all', 1), () => w.ep.apiGetPaymentsToRecord(w.T.pro1, 1), () => w.ep.apiGetAnalytics(w.T.pro1, { period: '7d' }),
    () => w.ep.apiGetAdminDayAgenda(w.T.pro1, w.d(-1)), () => w.ep.apiGetProfessionalReviews(w.T.pro1, 1), () => w.ep.apiGetExpiredAppointments(w.T.pro1, 1)]) {
    const res = plain(run());
    assert.equal(res.ok, false); assert.equal(res.error.code, 'INTERNAL_ERROR');
    assert.equal(res.error.message, 'Ocorreu um erro inesperado. Tente novamente em instantes.');
    assert.deepEqual(Object.keys(res.error).sort(), ['code', 'correlation_id', 'message']);
    const json = JSON.stringify(res);
    for (const bad of ['SECRET_SHEET_ID_123', 'Database.gs', 'TypeError', ' at ', 'stack']) assert.equal(json.includes(bad), false, 'vazou ' + bad);
  }
  // boot: a seção que falha vira texto genérico e o restante continua
  const boot = plain(w.ep.apiGetAdminBoot(w.T.pro1));
  assert.equal(boot.ok, true);
  assert.equal(JSON.stringify(boot).includes('SECRET_SHEET_ID_123'), false);
  assert.equal(boot.data.sectionErrors.dashboard, 'Não foi possível carregar esta seção.');
  assert.ok(boot.data.scheduleConfig, 'seção sem relação com a falha segue disponível');
});

test('D-authz: atendimento de terceiros e atendimento inexistente têm resposta idêntica (existência do registro não é revelada)', () => {
  const w = populated();
  const outcome = fn => { try { fn(); return null; } catch (e) { return { code: e.code, message: e.message }; } };
  const before = dump(w.api);
  for (const status of ['no_show', 'completed', 'cancelled', 'confirmed']) {
    const foreign = outcome(() => w.api.Appointments.updateStatusAdmin(w.T.pro2, 'apt_p1_sched', status));
    const missing = outcome(() => w.api.Appointments.updateStatusAdmin(w.T.pro2, 'apt_nao_existe_999', status));
    assert.deepEqual(foreign, { code: 'NOT_FOUND', message: 'Agendamento não encontrado.' }, status);
    assert.deepEqual(foreign, missing, 'mesma resposta para alheio e inexistente (' + status + ')');
  }
  // endpoint público (envelope): mesmo formato, sem campos extras
  const viaApi = id => plain(w.ep.apiUpdateAppointmentStatus(w.T.pro2, id, 'no_show'));
  const a = viaApi('apt_p1_sched'), b = viaApi('apt_nao_existe_999');
  assert.deepEqual([a.ok, a.error.code, a.error.message], [b.ok, b.error.code, b.error.message]);
  assert.deepEqual(Object.keys(a.error).sort(), Object.keys(b.error).sort());
  assert.equal(dump(w.api), before, 'nenhuma linha da planilha foi alterada');
  // as demais recusas continuam apropriadas
  assert.equal(code(() => w.api.Appointments.updateStatusAdmin('', 'apt_p1_sched', 'no_show')), 'UNAUTHORIZED');
  assert.equal(code(() => w.api.Appointments.updateStatusAdmin(w.T.cli1, 'apt_p1_sched', 'no_show')), 'FORBIDDEN');
  assert.equal(code(() => w.api.Appointments.updateStatusAdmin(w.T.susp, 'apt_p1_sched', 'no_show')), 'UNAUTHORIZED');
  assert.equal(dump(w.api), before);
});

test('limpeza: wrappers sem consumidor saem do front, mas os endpoints do backend seguem disponíveis (compatibilidade)', () => {
  const client = readProjectFile('ClientServices.html'), code_ = readProjectFile('Code.gs');
  for (const name of ['getMyActiveAppointment', 'saveBusinessHours', 'saveServices']) assert.equal(new RegExp('\\b' + name + '\\s*:').test(client), false, 'Api.' + name + ' removido do front');
  for (const endpoint of ['apiGetMyActiveAppointment', 'apiSaveBusinessHours', 'apiSaveServices']) {
    assert.equal(new RegExp('function ' + endpoint + '\\(').test(code_), true, endpoint + ' preservado no backend');
    for (const file of ['ProPanel.html', 'ProController.html', 'Scripts.html', 'Components.html', 'ComponentsAccount.html', 'ComponentsPublic.html', 'ComponentsAssistant.html', 'ClientServices.html', 'SuperadminClient.html']) assert.equal(readProjectFile(file).includes(endpoint), false, file + ' não referencia ' + endpoint);
  }
});
