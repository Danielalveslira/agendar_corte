const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs',
  'CommercialPolicy.gs', 'Reputation.gs', 'Payments.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs',
  'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs', 'AdEvents.gs', 'Advertising.gs', 'Conversation.gs', 'Code.gs'];

const plain = v => JSON.parse(JSON.stringify(v));

/** pro_1 (rafael): every weekday 09:00-18:00 with lunch 12:00-13:00, one 30 min service "svc1" (R$ 45).
 *  pro_2 (semintervalo): no break. cli_1 holds apt_1 on today+3 at 10:00; cli_2 holds apt_2 on today+4 at 14:00. Token = user_id. */
function setup(options = {}) {
  const h = createHarness({ files: FILES });
  h.run('this.api = {DB, Utils, AppCache, Availability, Appointments, apiRescheduleMyAppointment, apiGetRescheduleMonth, apiGetRescheduleDaySlots, apiGetPublicDaySlots, apiGetMonthAvailability, apiGetAppBoot};');
  const api = h.context.api;
  const { DB, Utils } = api;
  DB.ensureInitialized(true);
  const today = Utils.todayStr();
  const day = n => Utils.addDays(today, n);
  const base = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  const pro = (id, slug, name) => ({ user_id: id, name, email: id + '@x.com', role: 'professional', status: 'active', slug, phone: '+5584991112222', city: 'Natal', state: 'RN',
    booking_visible: options.hidden && id === 'pro_1' ? 'false' : 'true', ...base });
  DB.appendRows('USERS', [pro('pro_1', 'rafael', 'Rafael Barber'), pro('pro_2', 'semintervalo', 'Sem Intervalo'),
    { user_id: 'cli_1', name: 'Lucas Cliente', email: 'l@x.com', role: 'client', status: 'active', phone: '+5584993334444', ...base },
    { user_id: 'cli_2', name: 'Maria Cliente', email: 'm@x.com', role: 'client', status: 'active', phone: '+5584995556666', ...base }]);
  DB.appendRows('SERVICES', ['pro_1', 'pro_2'].map(u => ({ id: 'svc_' + u, user_id: u, name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' })));
  const hours = [];
  for (let d = 0; d <= 6; d++) {
    hours.push({ id: 'bh1_' + d, user_id: 'pro_1', weekday: String(d), start_time: '09:00', end_time: '18:00', break_start: '12:00', break_end: '13:00', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' });
    hours.push({ id: 'bh2_' + d, user_id: 'pro_2', weekday: String(d), start_time: '09:00', end_time: '18:00', break_start: options.badBreak ? '13:00' : '', break_end: options.badBreak ? '12:00' : '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' });
  }
  DB.appendRows('BUSINESS_HOURS', hours);
  if (options.closeDays) DB.appendRows('SCHEDULE_EXCEPTIONS', Array.from({ length: options.closeDays }, (_, i) => ({ id: 'ex_' + i, user_id: 'pro_1', date: day(i), type: 'closed_day', description: 'Fechado', created_at: base.created_at })));
  const row = (id, extra) => Object.assign({
    appointment_id: id, user_id: 'pro_1', client_user_id: 'cli_1', customer_name: 'Lucas Cliente', customer_phone: '+5584993334444',
    appointment_date: day(3), start_time: '10:00', end_time: '10:30', status: 'scheduled', confirmation_token: 'TOKEN' + id,
    request_id: 'req_original_' + id + '_0001', last_request_id: 'req_original_' + id + '_0001', operation_ids: JSON.stringify(['req_original_' + id + '_0001']), last_operation: 'create',
    service_id: 'svc_pro_1', service_name: 'Corte', service_price: '40.00', ...base
  }, extra || {});
  DB.appendRows('APPOINTMENTS', [row('apt_1'), row('apt_2', { client_user_id: 'cli_2', customer_name: 'Maria Cliente', appointment_date: day(4), start_time: '14:00', end_time: '14:30' }),
    row('apt_cancelled', { status: 'cancelled', appointment_date: day(5) }), row('apt_past', { appointment_date: day(-2) })]);
  return { h, api, DB, today, day, row, month: day(3).slice(0, 7) };
}
const free = (timeline, time) => (timeline.slots.find(s => s.time === time) || {}).status;
const err = fn => { try { fn(); } catch (e) { return e; } return null; };
const nextToken = (() => { let n = 0; return () => 'req_mobile_' + String(++n).padStart(10, '0'); })();

/* ---------- boot.nextAvailable ---------- */

test('boot: nextAvailable is a structured first slot taken from the 14 day summary', () => {
  const { api, day } = setup();
  const boot = api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael');
  assert.deepEqual(Object.keys(boot.nextAvailable).sort(), ['date', 'serviceId', 'slug', 'time']);
  assert.equal(boot.nextAvailable.slug, 'rafael');
  assert.equal(boot.nextAvailable.serviceId, 'svc_pro_1');
  assert.equal(boot.nextAvailable.date, boot.selectedDate);
  assert.ok(boot.nextAvailable.date >= boot.today && boot.nextAvailable.date <= day(1));
  assert.match(boot.nextAvailable.time, /^\d{2}:\d{2}$/);
  const timeline = api.Availability.computeDayTimeline('pro_1', boot.nextAvailable.date, true, 'svc_pro_1');
  assert.equal(free(timeline, boot.nextAvailable.time), 'available');
  assert.equal(boot.summary.includes(boot.nextAvailable.time), false, 'summary text is not the source');
});

test('boot: nextAvailable is null when no slot exists in the 14 day window, summary and selectedDate unchanged', () => {
  const { api, today } = setup({ closeDays: 14 });
  const boot = api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael');
  assert.equal(boot.nextAvailable, null);
  assert.equal(boot.selectedDate, today);
  assert.match(boot.summary, /Não encontrei vagas/);
});

test('boot: nextAvailable is null on the early path of a professional without services', () => {
  const { api, DB } = setup();
  DB.updateRowByKey('SERVICES', 'id', 'svc_pro_1', { enabled: 'false' });
  api.AppCache.invalidateUserSchedule && api.AppCache.invalidateUserSchedule('pro_1');
  const boot = api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael');
  assert.deepEqual(plain(boot.services), []);
  assert.equal(boot.nextAvailable, null);
});

test('boot: nextAvailable reads the cached structured summary, never parses its text', () => {
  const { api, day } = setup();
  const ver = api.AppCache.getScheduleVersion('pro_1');
  const key = 'boot_v7_pro_1_' + ver + '_svc_pro_1_' + api.Utils.todayStr();
  api.AppCache.put(key, { maxDate: day(30), firstDate: day(2), firstTime: '15:30', text: 'Olá! Temos vagas às 08:15 de hoje.' }, 60);
  const boot = api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael');
  assert.deepEqual(plain(boot.nextAvailable), { date: day(2), time: '15:30', serviceId: 'svc_pro_1', slug: 'rafael' });
  api.AppCache.put(key, { maxDate: day(30), firstDate: api.Utils.todayStr(), firstTime: null, text: 'Temos vagas às 09:00' }, 60);
  assert.equal(api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael').nextAvailable, null);
});

test('boot: a cached first slot that already passed today is not returned', () => {
  const { api, today } = setup();
  const ver = api.AppCache.getScheduleVersion('pro_1');
  const key = 'boot_v7_pro_1_' + ver + '_svc_pro_1_' + today;
  api.AppCache.put(key, { maxDate: today, firstDate: today, firstTime: '00:00', text: 'velho' }, 60);
  const boot = api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael');
  assert.notEqual(boot.summary, 'velho');
  assert.equal(boot.nextAvailable && boot.nextAvailable.time === '00:00' && boot.nextAvailable.date === today, false);
});

test('boot e nextAvailable: janela rápida da Início com até 7 dias e só horários livres, igual à agenda do dia', () => {
  const { api } = setup();
  const boot = api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael');
  const quick = plain(boot.quick);
  assert.ok(quick && quick.start === boot.nextAvailable.date, 'a janela começa na primeira vaga');
  assert.ok(quick.days.length >= 1 && quick.days.length <= 7);
  assert.equal(quick.days[0].date, quick.start);
  assert.equal(quick.days[0].slots[0], boot.nextAvailable.time);
  quick.days.forEach(d => {
    const truth = api.Availability.computeDayTimeline('pro_1', d.date, false, 'svc_pro_1').slots.filter(x => x.status === 'available').map(x => x.time);
    assert.deepEqual(d.slots, plain(truth), 'horários de ' + d.date + ' devem coincidir com a agenda do dia');
    d.slots.forEach(t => assert.match(t, /^\d{2}:\d{2}$/));
  });
  assert.equal(Object.keys(quick.days[0]).sort().join(), 'date,slots', 'sem campos extras: nada de dados de outras pessoas');
  const next = plain(api.Availability.nextAvailable('rafael', 'svc_pro_1'));
  assert.equal(next.date, boot.nextAvailable.date);
  assert.equal(next.time, boot.nextAvailable.time);
  assert.deepEqual(next.quick, { start: quick.start, days: quick.days });
  assert.equal(quick.serviceId, 'svc_pro_1');
  assert.equal(quick.slug, 'rafael');
});

test('boot: um horário reservado deixa de aparecer na janela rápida', () => {
  const { api, DB, day } = setup();
  const before = plain(api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael').quick);
  const date = before.days[0].date, time = before.days[0].slots[0];
  const dur = 30;
  const [hh, mm] = time.split(':').map(Number);
  const end = String(Math.floor((hh * 60 + mm + dur) / 60)).padStart(2, '0') + ':' + String((hh * 60 + mm + dur) % 60).padStart(2, '0');
  DB.appendRows('APPOINTMENTS', [{ appointment_id: 'apt_quick', user_id: 'pro_1', appointment_date: date, start_time: time, end_time: end, status: 'confirmed' }]);
  api.AppCache.invalidateUserSchedule && api.AppCache.invalidateUserSchedule('pro_1');
  const after = plain(api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael').quick);
  const d0 = after.days.find(d => d.date === date);
  assert.ok(!d0 || !d0.slots.includes(time), 'o horário reservado deixou de ser oferecido');
});

test('bootstrap público: leituras de planilha controladas — a janela rápida não custa leitura extra e o cache de 15 s zera as leituras', () => {
  const { api } = setup();
  const reads = fn => { const before = api.DB.readCount(); fn(); return api.DB.readCount() - before; };
  // Caminho real: o doPost de leitura roda dentro de DB.withReadMemo (uma leitura por aba e faixa de colunas por requisição).
  const boot = () => api.DB.withReadMemo(() => api.Availability.getPublicScheduleBoot('rafael', null, null, false, 'rafael'));
  const cold = reads(boot);
  const warm = reads(boot);
  const withCalendar = reads(() => api.DB.withReadMemo(() => api.Availability.getPublicScheduleBoot('rafael', null, null, true, 'rafael')));
  const nextAvail = reads(() => api.DB.withReadMemo(() => api.Availability.nextAvailable('rafael', 'svc_pro_1')));
  console.log('[leituras de planilha] bootstrap frio=' + cold + ' quente=' + warm + ' com calendário=' + withCalendar + ' nextAvailable=' + nextAvail);
  assert.ok(warm <= cold, 'o bootstrap repetido não lê mais do que o primeiro');
  assert.ok(cold <= 8, 'bootstrap frio dentro do orçamento de leituras (' + cold + ')');
  assert.ok(warm <= 1, 'bootstrap quente: só a leitura de USERS que valida o link/elegibilidade (' + warm + ')');
  assert.ok(nextAvail <= cold, 'nextAvailable (com janela rápida) não lê mais que o bootstrap frio');
  assert.ok(boot().quick && boot().quick.days.length >= 1);
});

test('readColumns: faixa de colunas já lida na requisição é reaproveitada, dá o mesmo resultado e uma escrita invalida', () => {
  const { api, DB } = setup();
  const wide = ['appointment_id', 'user_id', 'client_user_id', 'status', 'service_id', 'service_name'];
  const narrow = ['appointment_id', 'user_id', 'appointment_date', 'start_time', 'end_time', 'status'];
  const truthNarrow = plain(DB.readColumns('APPOINTMENTS', narrow)), truthWide = plain(DB.readColumns('APPOINTMENTS', wide));
  const before = DB.readCount();
  DB.withReadMemo(() => {
    assert.deepEqual(plain(DB.readColumns('APPOINTMENTS', wide)), truthWide);
    assert.deepEqual(plain(DB.readColumns('APPOINTMENTS', narrow)), truthNarrow, 'subconjunto vindo da faixa já lida');
  });
  assert.equal(DB.readCount() - before, 1, 'uma única leitura da planilha para as duas consultas');
  DB.withReadMemo(() => {
    DB.readColumns('APPOINTMENTS', narrow);
    DB.appendRows('APPOINTMENTS', [{ appointment_id: 'apt_span', user_id: 'pro_1', appointment_date: api.Utils.addDays(api.Utils.todayStr(), 9), start_time: '10:00', end_time: '10:30', status: 'scheduled' }]);
    assert.ok(DB.readColumns('APPOINTMENTS', narrow).some(r => r.appointment_id === 'apt_span'), 'a escrita invalida a faixa memorizada');
  });
});

/* ---------- breakStart / breakEnd ---------- */

test('day timeline exposes breakStart/breakEnd and keeps the lunch slots flagged, also from the cache', () => {
  const { api, day, h } = setup();
  const date = day(3);
  const first = api.Availability.computeDayTimeline('pro_1', date, false, 'svc_pro_1');
  assert.equal(first.breakStart, '12:00');
  assert.equal(first.breakEnd, '13:00');
  assert.deepEqual(plain(first.slots.filter(s => s.status === 'lunch').map(s => s.time)), ['12:00', '12:30']);
  const cached = api.Availability.computeDayTimeline('pro_1', date, false, 'svc_pro_1');
  assert.deepEqual(plain(cached), plain(first));
  assert.ok([...h.cache.values()].some(v => v.includes('"breakStart":"12:00"')), 'the cached timeline keeps the break');
  const pub = api.Availability.getPublicDaySlots('rafael', date, 'svc_pro_1');
  assert.equal(pub.breakStart, '12:00');
  assert.ok(pub.scheduleVersion !== undefined);
});

test('breakStart/breakEnd are empty without a break or with an inverted one', () => {
  const none = setup();
  const t = none.api.Availability.computeDayTimeline('pro_2', none.day(3), false, 'svc_pro_2');
  assert.deepEqual([t.breakStart, t.breakEnd], ['', '']);
  assert.equal(t.slots.some(s => s.status === 'lunch'), false);
  const bad = setup({ badBreak: true });
  const b = bad.api.Availability.computeDayTimeline('pro_2', bad.day(3), false, 'svc_pro_2');
  assert.deepEqual([b.breakStart, b.breakEnd], ['', '']);
});

/* ---------- owner-scoped rescheduling reads ---------- */

test('rescheduleDay: the owner sees the own slot as available while the public view keeps it occupied', () => {
  const { api, day, DB } = setup();
  const date = day(3), writes = DB.writeCount();
  assert.equal(free(api.Availability.getPublicDaySlots('rafael', date, 'svc_pro_1'), '10:00'), 'occupied');
  const owner = api.Appointments.rescheduleDay('cli_1', 'apt_1', date);
  assert.equal(free(owner, '10:00'), 'available');
  assert.equal(owner.breakStart, '12:00');
  assert.equal(owner.scheduleVersion, api.Availability.getPublicDaySlots('rafael', date, 'svc_pro_1').scheduleVersion);
  assert.equal(free(api.Availability.getPublicDaySlots('rafael', date, 'svc_pro_1'), '10:00'), 'occupied', 'owner read did not poison the day cache');
  assert.equal(free(api.Availability.getPublicDaySlots('rafael', date, 'svc_pro_1'), '10:30'), 'available');
  // The owner result is not stored for public readers either, even when it is the first read of the day.
  const fresh = setup();
  fresh.api.Appointments.rescheduleDay('cli_1', 'apt_1', fresh.day(3));
  assert.equal(free(fresh.api.Availability.getPublicDaySlots('rafael', fresh.day(3), 'svc_pro_1'), '10:00'), 'occupied');
  assert.equal(DB.writeCount(), writes, 'reads never write');
});

test('rescheduleMonth: the owner gets one more free slot on the day of the own appointment', () => {
  const { api, day, month } = setup();
  const date = day(3);
  const pub = api.Availability.getMonthAvailability('rafael', month, 'svc_pro_1');
  const owner = api.Appointments.rescheduleMonth('cli_1', 'apt_1', month);
  const pick = m => m.days.find(d => d.date === date);
  assert.equal(pick(owner).freeCount, pick(pub).freeCount + 1);
  assert.equal(owner.monthKey, month);
  assert.equal(owner.scheduleVersion, pub.scheduleVersion);
  assert.equal(pick(api.Availability.getMonthAvailability('rafael', month, 'svc_pro_1')).freeCount, pick(pub).freeCount);
  assert.deepEqual(plain(api.apiGetRescheduleMonth('cli_1', 'apt_1', month).data.days.find(d => d.date === date)), plain(pick(owner)));
});

test('reschedule reads reject foreign, unknown, cancelled and past appointments without leaking', () => {
  const { api, day, month, DB } = setup();
  const date = day(3), writes = DB.writeCount();
  const codes = (token, id) => [err(() => api.Appointments.rescheduleDay(token, id, date)), err(() => api.Appointments.rescheduleMonth(token, id, month))].map(e => e && e.code);
  assert.deepEqual(codes('cli_2', 'apt_1'), ['NOT_FOUND', 'NOT_FOUND']);
  assert.deepEqual(codes('pro_1', 'apt_1'), ['NOT_FOUND', 'NOT_FOUND']);
  assert.deepEqual(codes('cli_1', 'apt_missing'), ['NOT_FOUND', 'NOT_FOUND']);
  assert.equal(err(() => api.Appointments.rescheduleDay('cli_2', 'apt_1', date)).message, err(() => api.Appointments.rescheduleDay('cli_1', 'apt_missing', date)).message);
  assert.deepEqual(codes('cli_1', 'apt_cancelled'), ['INVALID_STATUS', 'INVALID_STATUS']);
  assert.deepEqual(codes('cli_1', 'apt_past'), ['INVALID_STATUS', 'INVALID_STATUS']);
  assert.equal(err(() => api.Appointments.rescheduleDay('', 'apt_1', date)).code, 'UNAUTHORIZED');
  assert.equal(err(() => api.Appointments.rescheduleDay('cli_1', 'apt_1', 'amanha')).code !== undefined, true);
  assert.equal(DB.writeCount(), writes);
  const viaApi = api.apiGetRescheduleDaySlots('cli_2', 'apt_1', date);
  assert.equal(viaApi.ok, false);
  assert.equal(viaApi.error.code, 'NOT_FOUND');
});

test('reschedule reads need a published professional', () => {
  const { api, day } = setup({ hidden: true });
  const e = err(() => api.Appointments.rescheduleDay('cli_1', 'apt_1', day(3)));
  assert.equal(e.code, 'NOT_FOUND');
  assert.equal(e.message, 'Profissional indisponível.');
});

test('public RPCs ignore any extra argument: a client cannot exclude someone else\'s appointment', () => {
  const { api, day, month } = setup();
  const date = day(3);
  assert.equal(free(api.apiGetPublicDaySlots('rafael', date, 'svc_pro_1', 'apt_1').data, '10:00'), 'occupied');
  const pick = r => r.data.days.find(d => d.date === date).freeCount;
  assert.equal(pick(api.apiGetMonthAvailability('rafael', month, 'svc_pro_1', 'apt_1')), pick(api.apiGetMonthAvailability('rafael', month, 'svc_pro_1')));
  const code = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'Code.gs'), 'utf8');
  assert.match(code, /function apiGetMonthAvailability\(slug, monthKey, serviceId\)/);
  assert.match(code, /function apiGetPublicDaySlots\(slug, dateStr, serviceId\)/);
  assert.match(code, /Availability\.getPublicDaySlots\(slug \|\| null, dateStr, serviceId\)/);
  assert.match(code, /Availability\.getMonthAvailability\(slug \|\| null, monthKey, serviceId\)/);
});

/* ---------- apiRescheduleMyAppointment ---------- */

test('reschedule updates the same row: same id, price preserved, one more operation, original request kept in the trail', () => {
  const { api, DB, day } = setup();
  const before = DB.readAll('APPOINTMENTS').length;
  const apt = DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1');
  const req = nextToken();
  const res = api.apiRescheduleMyAppointment('cli_1', 'apt_1', { request_id: req, revision: apt.last_request_id, date: day(4), start_time: '11:00', service_id: 'svc_pro_1' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.booking.appointment_id, 'apt_1');
  assert.equal(res.data.booking.appointment_date, day(4));
  assert.equal(res.data.booking.start_time, '11:00');
  assert.equal(res.data.booking.end_time, '11:30');
  assert.equal(res.data.booking.revision, req);
  assert.equal(res.data.booking.service_price, 40, 'the originally quoted price is preserved for the same service');
  const rows = DB.readAll('APPOINTMENTS');
  assert.equal(rows.length, before, 'no row was created');
  const row = rows.find(r => r.appointment_id === 'apt_1');
  assert.deepEqual([row.status, row.status_reason, row.last_operation, row.confirmation_token], ['scheduled', 'rescheduled', 'reschedule', 'TOKENapt_1']);
  assert.deepEqual(JSON.parse(row.operation_ids), ['req_original_apt_1_0001', req]);
  assert.equal(rows.filter(r => r.status === 'cancelled').length, 1, 'only the fixture cancelled row exists');
  // the old slot is free again for the public, the new one is taken
  assert.equal(free(api.Availability.getPublicDaySlots('rafael', day(3), 'svc_pro_1'), '10:00'), 'available');
  assert.equal(free(api.Availability.getPublicDaySlots('rafael', day(4), 'svc_pro_1'), '11:00'), 'occupied');
});

test('reschedule into a taken slot fails with SLOT_TAKEN and leaves the original appointment intact', () => {
  const { api, DB, day } = setup();
  const original = plain(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1'));
  const res = api.apiRescheduleMyAppointment('cli_1', 'apt_1', { request_id: nextToken(), revision: original.last_request_id, date: day(4), start_time: '14:00', service_id: 'svc_pro_1' });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'SLOT_TAKEN');
  assert.deepEqual(plain(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1')), original);
  // lunch and past-the-end slots are refused as well
  const lunch = api.apiRescheduleMyAppointment('cli_1', 'apt_1', { request_id: nextToken(), revision: original.last_request_id, date: day(4), start_time: '12:00', service_id: 'svc_pro_1' });
  assert.equal(lunch.error.code, 'SLOT_TAKEN');
  assert.deepEqual(plain(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1')), original);
});

test('reschedule with a stale revision is refused with STALE_ACTION and changes nothing', () => {
  const { api, DB, day } = setup();
  const original = plain(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1'));
  const res = api.apiRescheduleMyAppointment('cli_1', 'apt_1', { request_id: nextToken(), revision: 'req_outdated_0000000001', date: day(4), start_time: '11:00', service_id: 'svc_pro_1' });
  assert.equal(res.error.code, 'STALE_ACTION');
  assert.deepEqual(plain(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1')), original);
});

test('reschedule is idempotent for the same request_id and rejects reuse with a different target', () => {
  const { api, DB, day } = setup();
  const req = nextToken(), revision = DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1').last_request_id;
  const payload = { request_id: req, revision, date: day(4), start_time: '11:00', service_id: 'svc_pro_1' };
  const first = api.apiRescheduleMyAppointment('cli_1', 'apt_1', payload);
  const replay = api.apiRescheduleMyAppointment('cli_1', 'apt_1', payload);
  assert.equal(replay.ok, true);
  assert.deepEqual(plain(replay.data.booking), plain(first.data.booking));
  const row = DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1');
  assert.equal(JSON.parse(row.operation_ids).filter(id => id === req).length, 1);
  assert.equal(DB.readAll('APPOINTMENTS').length, 4);
  const reused = api.apiRescheduleMyAppointment('cli_1', 'apt_1', { ...payload, start_time: '11:30' });
  assert.equal(reused.error.code, 'REQUEST_USED');
  assert.equal(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1').start_time, '11:00');
});

test('reschedule of a foreign or unknown appointment is NOT_FOUND and never touches the row', () => {
  const { api, DB, day } = setup();
  const original = plain(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1'));
  const payload = { request_id: nextToken(), revision: original.last_request_id, date: day(4), start_time: '11:00', service_id: 'svc_pro_1' };
  assert.equal(api.apiRescheduleMyAppointment('cli_2', 'apt_1', payload).error.code, 'NOT_FOUND');
  assert.equal(api.apiRescheduleMyAppointment('pro_1', 'apt_1', payload).error.code, 'NOT_FOUND');
  assert.equal(api.apiRescheduleMyAppointment('cli_1', 'apt_unknown', payload).error.code, 'NOT_FOUND');
  assert.deepEqual(plain(DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1')), original);
});

test('reschedule onto the appointment\'s own current slot is accepted (excludeId) and cancelled rows are not reschedulable', () => {
  const { api, DB, day } = setup();
  const revision = DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_1').last_request_id;
  const same = api.apiRescheduleMyAppointment('cli_1', 'apt_1', { request_id: nextToken(), revision, date: day(3), start_time: '10:00', service_id: 'svc_pro_1' });
  assert.equal(same.ok, true, JSON.stringify(same));
  const cancelled = api.apiRescheduleMyAppointment('cli_1', 'apt_cancelled', { request_id: nextToken(), date: day(6), start_time: '11:00' });
  assert.equal(cancelled.error.code, 'INVALID_STATUS');
});
