const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs',
  'CommercialPolicy.gs', 'Reputation.gs', 'Payments.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs',
  'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs', 'AdEvents.gs', 'Code.gs'];

function setup() {
  const h = createHarness({ files: FILES });
  h.run('this.api = {DB, Utils, Appointments, Availability, Payments, Rules, Schedule};');
  const api = h.context.api;
  api.DB.ensureInitialized(true);
  const { DB, Utils } = api;
  const now = Utils.nowIso();
  DB.appendRows('USERS', [
    { user_id: 'pro_1', name: 'Rafael', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', created_at: now, updated_at: now },
    { user_id: 'pro_2', name: 'Outro', email: 'o@x.com', role: 'professional', status: 'active', slug: 'outro', created_at: now, updated_at: now }
  ]);
  return { h, api, today: Utils.todayStr(), now };
}
const hoursRow = (userId, weekday, extra) => Object.assign({ id: 'bh_' + userId + weekday, user_id: userId, weekday: String(weekday), start_time: '09:00', end_time: '12:00',
  break_start: '', break_end: '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' }, extra || {});
function seedWeek(api, userId, extra) {
  api.DB.appendRows('BUSINESS_HOURS', [0, 1, 2, 3, 4, 5, 6].map(d => hoursRow(userId, d, extra)));
}
const appt = (id, userId, date, start, end, status, extra) => Object.assign({ appointment_id: id, user_id: userId, client_user_id: 'cli', customer_name: 'Cliente ' + id,
  appointment_date: date, start_time: start, end_time: end, status, service_id: 's1', service_name: 'Corte', service_price: '50.00',
  created_at: '2026-01-01T00:00:00', updated_at: '2026-01-01T00:00:00' }, extra || {});
const plain = v => JSON.parse(JSON.stringify(v));

/* ---------- Availability.professionalDay (tempo livre real) ---------- */
test('P-day: tempo livre real desconta atendimentos, intervalo e bloqueios; nunca conta só os primeiros horários', () => {
  const { h, api, today } = setup();
  seedWeek(api, 'pro_1', { break_start: '10:30', break_end: '11:00' });
  const date = api.Utils.addDays(today, 7);
  const none = plain(api.Availability.professionalDay('pro_1', date, []));
  assert.equal(none.state, 'open');
  assert.equal(none.freeMinutes, 150, '3h de expediente - 30 min de intervalo');
  const withAppt = plain(api.Availability.professionalDay('pro_1', date, [{ start_time: '09:00', end_time: '09:40', status: 'confirmed' }]));
  assert.equal(withAppt.freeMinutes, 110);
  // Serviço longo: o tempo livre é do expediente, não de "slots de 30 min".
  const long = plain(api.Availability.professionalDay('pro_1', date, [{ start_time: '09:00', end_time: '11:50', status: 'scheduled' }]));
  assert.equal(long.freeMinutes, 10, 'sobra apenas 11:50-12:00');
  const cancelled = plain(api.Availability.professionalDay('pro_1', date, [{ start_time: '09:00', end_time: '09:40', status: 'cancelled' }]));
  assert.equal(cancelled.freeMinutes, 150, 'cancelado libera o horário');
  api.DB.appendRows('SCHEDULE_EXCEPTIONS', [{ id: 'ex1', user_id: 'pro_1', date, type: 'blocked_period', start_time: '11:00', end_time: '11:30', description: 'Dentista', created_at: api.Utils.nowIso() }]);
  h.run('AppCache.invalidateUserSchedule("pro_1")');
  const blocked = plain(api.Availability.professionalDay('pro_1', date, []));
  assert.equal(blocked.freeMinutes, 120);
  assert.equal(blocked.blocks.length, 1);
});

test('P-day: dia fechado (folga ou dia da semana desligado) e dia passado não têm tempo livre', () => {
  const { h, api, today } = setup();
  seedWeek(api, 'pro_1');
  const date = api.Utils.addDays(today, 3);
  api.DB.appendRows('SCHEDULE_EXCEPTIONS', [{ id: 'ex1', user_id: 'pro_1', date, type: 'closed_day', start_time: '', end_time: '', description: 'Feriado', created_at: api.Utils.nowIso() }]);
  h.run('AppCache.invalidateUserSchedule("pro_1")');
  const closed = plain(api.Availability.professionalDay('pro_1', date, []));
  assert.equal(closed.state, 'closed'); assert.equal(closed.freeMinutes, 0); assert.match(closed.closedReason, /Feriado/);
  const past = plain(api.Availability.professionalDay('pro_1', api.Utils.addDays(today, -2), []));
  assert.equal(past.freeMinutes, 0, 'passado nunca é livre');
});

/* ---------- Payments.overview ---------- */
test('P-pay: recebido hoje usa a data do recebimento (não a do atendimento) e conta em centavos', () => {
  const { api, today } = setup();
  api.DB.appendRows('APPOINTMENTS', [
    appt('old', 'pro_1', api.Utils.addDays(today, -10), '09:00', '09:30', 'completed'),
    appt('now', 'pro_1', today, '08:00', '08:30', 'completed'),
    appt('unpaid', 'pro_1', api.Utils.addDays(today, -3), '08:00', '08:30', 'completed'),
    appt('ancient', 'pro_1', api.Utils.addDays(today, -120), '08:00', '08:30', 'completed'),
    appt('ancient_pending', 'pro_1', api.Utils.addDays(today, -120), '09:00', '09:30', 'completed', { payment_state: 'pending' })
  ]);
  api.DB.appendRows('PAYMENTS', [
    { id: 'p1', user_id: 'pro_1', appointment_id: 'old', amount: '45.50', method: 'pix', date: today, created_at: api.Utils.nowIso(), recorded_by: 'pro_1' },
    { id: 'p2', user_id: 'pro_1', appointment_id: 'now', amount: '30.00', method: 'cash', date: api.Utils.addDays(today, -1), created_at: api.Utils.nowIso(), recorded_by: 'pro_1' }
  ]);
  const completed = api.DB.readAll('APPOINTMENTS').filter(a => a.status === 'completed');
  const ov = plain(api.Payments.overview('pro_1', today, completed));
  assert.equal(ov.receivedTodayCents, 4550, 'só o recebimento datado de hoje, mesmo de atendimento antigo');
  assert.equal(ov.receivedTodayCount, 1);
  assert.equal(ov.toRecordCount, 2, 'recente sem recebimento + pendente explícito antigo; o antigo sem marca fica fora');
  assert.equal(ov.pendingExplicitCount, 1);
});

/* ---------- Histórico e "a registrar": paginação e isolamento ---------- */
test('P-hist: histórico e recebimentos a registrar paginam de 20 em 20 e só mostram o próprio profissional', () => {
  const { api, today } = setup();
  const rows = [];
  for (let i = 0; i < 21; i++) rows.push(appt('c' + i, 'pro_1', api.Utils.addDays(today, -5 - i), '09:00', '09:30', 'completed'));
  rows.push(appt('x1', 'pro_1', api.Utils.addDays(today, -2), '09:00', '09:30', 'cancelled'));
  rows.push(appt('foreign', 'pro_2', api.Utils.addDays(today, -2), '09:00', '09:30', 'completed'));
  api.DB.appendRows('APPOINTMENTS', rows);
  const p1 = plain(api.Appointments.getHistory('pro_1', 'completed', 1));
  assert.equal(p1.items.length, 20); assert.equal(p1.total, 21); assert.equal(p1.totalPages, 2);
  assert.equal(plain(api.Appointments.getHistory('pro_1', 'completed', 2)).items.length, 1);
  const cancelled = plain(api.Appointments.getHistory('pro_1', 'cancelled', 1));
  assert.deepEqual(cancelled.items.map(i => i.appointment_id), ['x1']);
  const all = plain(api.Appointments.getHistory('pro_1', 'bogus', 1));
  assert.equal(all.filter, 'all'); assert.equal(all.total, 22);
  assert.equal(JSON.stringify(all).includes('foreign'), false, 'nunca expõe atendimento de outro profissional');
  const toRecord = plain(api.Appointments.getToRecord('pro_1', 1));
  assert.equal(toRecord.total, 21);
  assert.equal(JSON.stringify(toRecord).includes('foreign'), false);
  assert.equal(plain(api.Appointments.getToRecord('pro_1', 99)).page, 2, 'página inválida é limitada ao intervalo');
});

/* ---------- Dashboard ---------- */
test('P-dash: início usa tempo livre real, recebido por data de recebimento e contadores coerentes', () => {
  const { api, today } = setup();
  seedWeek(api, 'pro_1', { start_time: '00:00', end_time: '23:59' });
  api.DB.appendRows('APPOINTMENTS', [
    appt('a1', 'pro_1', today, '23:00', '23:30', 'scheduled'),
    appt('a2', 'pro_1', today, '00:00', '00:30', 'completed'),
    appt('old', 'pro_1', api.Utils.addDays(today, -4), '09:00', '09:30', 'completed')
  ]);
  api.DB.appendRows('PAYMENTS', [{ id: 'p1', user_id: 'pro_1', appointment_id: 'old', amount: '80.00', method: 'pix', date: today, created_at: api.Utils.nowIso(), recorded_by: 'pro_1' }]);
  const d = plain(api.Appointments.buildDashboardForUser({ user_id: 'pro_1' }));
  assert.equal(d.receivedTodayCents, 8000);
  assert.equal(d.bookedTodayCount, 1);
  assert.equal(d.completedTodayCount, 1);
  assert.equal(d.paymentsToRecordCount, 1, 'a2 concluído hoje sem recebimento');
  assert.equal('freeSlotsRemaining' in d, false, 'indicador antigo de "horários livres" removido');
  assert.equal(typeof d.freeMinutesRemaining, 'number');
});

/* ---------- Serviços individuais ---------- */
const svc = (api, name, extra) => Object.assign({ name, duration: 30, price: '40,00', enabled: true, audience: ['male'] }, extra || {});
test('P-svc: criar, editar um serviço por id, revisão obsoleta, nome duplicado e outros serviços intactos', () => {
  const { api } = setup();
  let list = plain(api.Rules.saveService('pro_1', svc(api, 'Corte')));
  list = plain(api.Rules.saveService('pro_1', svc(api, 'Barba', { price: '25,00' })));
  assert.deepEqual(list.map(s => s.name), ['Corte', 'Barba']);
  const corte = list.find(s => s.name === 'Corte'), barba = list.find(s => s.name === 'Barba');
  const edited = plain(api.Rules.saveService('pro_1', svc(api, 'Corte social', { id: corte.id, expected_updated_at: corte.updated_at })));
  assert.equal(edited.find(s => s.id === corte.id).name, 'Corte social');
  const untouched = edited.find(s => s.id === barba.id);
  assert.equal(untouched.name, 'Barba'); assert.equal(untouched.updated_at, barba.updated_at, 'outro serviço não é regravado');
  // Outra sessão ainda com a revisão antiga
  assert.throws(() => api.Rules.saveService('pro_1', svc(api, 'Corte velho', { id: corte.id, expected_updated_at: corte.updated_at })), e => e.code === 'STALE_ACTION');
  assert.equal(plain(api.Rules.adminServices('pro_1')).find(s => s.id === corte.id).name, 'Corte social');
  assert.throws(() => api.Rules.saveService('pro_1', svc(api, 'barba')), e => /já|exist|duplic/i.test(e.message));
});

test('P-svc: arquivar respeita a revisão, preserva a linha e mover reordena só o catálogo do profissional', () => {
  const { api } = setup();
  api.Rules.saveService('pro_1', svc(api, 'Aa')); api.Rules.saveService('pro_1', svc(api, 'Bb'));
  api.Rules.saveService('pro_2', svc(api, 'Alheio'));
  let list = plain(api.Rules.adminServices('pro_1'));
  const a = list.find(s => s.name === 'Aa'), b = list.find(s => s.name === 'Bb');
  list = plain(api.Rules.moveService('pro_1', b.id, 'up'));
  assert.deepEqual(list.map(s => s.name), ['Bb', 'Aa']);
  assert.throws(() => api.Rules.archiveService('pro_1', a.id, 'revisao-errada'), e => e.code === 'STALE_ACTION');
  list = plain(api.Rules.archiveService('pro_1', a.id, a.updated_at));
  assert.deepEqual(list.map(s => s.name), ['Bb']);
  assert.equal(api.DB.readByKey('SERVICES', 'id', a.id).archived, 'true', 'a linha é preservada para histórico');
  assert.equal(plain(api.Rules.adminServices('pro_2')).length, 1, 'catálogo de outro profissional intacto');
  assert.throws(() => api.Rules.archiveService('pro_1', plain(api.Rules.adminServices('pro_2'))[0].id, undefined), e => /não encontrado|indispon|inválid/i.test(e.message));
});

/* ---------- Expediente por dia ---------- */
test('P-hours: salvar um dia preserva os demais e campos omitidos; dia inválido é recusado', () => {
  const { api } = setup();
  seedWeek(api, 'pro_1', { break_start: '10:00', break_end: '10:30' });
  const before = plain(api.Schedule.getBusinessHours('pro_1', false));
  const saved = plain(api.Schedule.saveBusinessDays('pro_1', [{ weekday: 0, enabled: false }]));
  assert.equal(saved.length, 7);
  const sun = saved.find(r => String(r.weekday) === '0');
  assert.equal(String(sun.enabled), 'false');
  assert.equal(sun.break_start, '10:00', 'campos omitidos são preservados');
  for (const r of saved.filter(r => String(r.weekday) !== '0')) {
    const old = before.find(b => String(b.weekday) === String(r.weekday));
    assert.equal(String(r.enabled), String(old.enabled)); assert.equal(r.start_time, old.start_time); assert.equal(r.break_start, old.break_start);
  }
  assert.throws(() => api.Schedule.saveBusinessDays('pro_1', [{ weekday: 9, enabled: true }]), e => e.code === 'INVALID_SCHEDULE');
  assert.throws(() => api.Schedule.saveBusinessDays('pro_1', [{ weekday: 1, start_time: '18:00', end_time: '08:00' }]));
  assert.throws(() => api.Schedule.saveBusinessDays('pro_1', []), e => e.code === 'INVALID_SCHEDULE');
});

/* ---------- Boot consolidado: falha parcial ---------- */
test('P-boot: uma seção que falha vira sectionErrors e não derruba as outras', () => {
  const { h, api, today } = setup();
  seedWeek(api, 'pro_1');
  h.run('this.boot = apiGetAdminBoot;');
  // Advertising.gs não está carregado neste mundo: a seção "advertising" falha, o restante precisa continuar.
  const res = plain(h.context.boot('pro_1'));
  assert.equal(res.ok, true);
  assert.equal(res.data.user.user_id, 'pro_1');
  assert.ok(res.data.dashboard, 'dashboard segue disponível');
  assert.equal(res.data.dashboard.date, today);
  assert.ok(res.data.sectionErrors && typeof res.data.sectionErrors === 'object');
  assert.ok(Object.keys(res.data.sectionErrors).length >= 1, 'a falha foi registrada por seção');
  assert.equal(JSON.stringify(res.data.sectionErrors).includes('at '), false, 'sem stack trace no payload');
});
