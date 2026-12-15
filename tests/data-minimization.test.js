const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, readProjectFile } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs',
  'CommercialPolicy.gs', 'Reputation.gs', 'Payments.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs',
  'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs', 'AdEvents.gs', 'TvBoard.gs', 'Code.gs'];

const SENSITIVE = ['confirmation_token', 'client_user_id', 'request_id', 'last_request_id', 'operation_ids', 'last_operation',
  'ad_campaign_id', 'status_changed_by', 'status_changed_at', 'status_reason', 'user_id', 'updated_at', 'created_at',
  'expired_from_status', 'service_category_id', 'service_category_name'];

function setup() {
  const h = createHarness({ files: FILES });
  h.run(`this.api = {DB, Utils, Appointments, apiGetAdminDayAgenda, apiGetExpiredAppointments, apiUpdateAppointmentStatus, apiGetTvDashboardData, apiGetAdminBoot, Security};`);
  const { DB, Utils } = h.context.api;
  DB.ensureInitialized(true);
  const today = Utils.todayStr();
  const base = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  DB.appendRows('USERS', [
    { user_id: 'pro_1', name: 'Rafael Barber', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', ...base },
    { user_id: 'cli_1', name: 'Lucas Cliente Silva', email: 'l@x.com', role: 'client', status: 'active', phone: '+5584993334444', ...base },
    { user_id: 'pro_2', name: 'Outro Profissional', email: 'o@x.com', role: 'professional', status: 'active', slug: 'outro', ...base }
  ]);
  const row = (id, extra) => Object.assign({
    appointment_id: id, user_id: 'pro_1', client_user_id: 'cli_1', customer_name: 'Lucas Cliente Silva', customer_phone: '+5584993334444',
    appointment_date: today, start_time: '23:00', end_time: '23:30', status: 'scheduled', confirmation_token: 'ABC123XYZ',
    request_id: 'req_secret_000000001', last_request_id: 'req_secret_000000002', operation_ids: '["req_secret_000000001"]', last_operation: 'create',
    ad_campaign_id: 'camp_secret', status_changed_by: 'cli_1', status_changed_at: base.created_at, status_reason: 'created',
    service_id: 'svc1', service_name: 'Corte', service_category_id: 'cat1', service_category_name: 'Cabelo', service_price: '45.00',
    expired_from_status: 'scheduled', ...base
  }, extra || {});
  DB.appendRows('APPOINTMENTS', [
    row('apt_today'),
    row('apt_late', { start_time: '23:59', end_time: '23:59' }),
    row('apt_expired', { status: 'expired', appointment_date: Utils.addDays(today, -3), start_time: '09:00', end_time: '09:30' }),
    row('apt_done', { status: 'completed', start_time: '00:00', end_time: '00:30' }),
    row('apt_future', { appointment_date: Utils.addDays(today, 5), start_time: '10:00', end_time: '10:30' }),
    row('apt_other_pro', { user_id: 'pro_2' })
  ]);
  DB.appendRows('PAYMENTS', [{ id: 'pay_1', user_id: 'pro_1', appointment_id: 'apt_done', amount: '45.00', method: 'pix', date: today, created_at: base.created_at, recorded_by: 'pro_1' }]);
  return { h, today, api: h.context.api };
}

function assertNoSensitive(value, label) {
  const json = JSON.stringify(value);
  for (const key of SENSITIVE) assert.equal(json.includes('"' + key + '"'), false, label + ' expõe ' + key);
  for (const secret of ['ABC123XYZ', 'req_secret', 'camp_secret']) assert.equal(json.includes(secret), false, label + ' expõe ' + secret);
}

const PROFESSIONAL_KEYS = ['appointment_date', 'appointment_id', 'customer_name', 'customer_phone', 'end_time', 'payment', 'payment_state',
  'service_id', 'service_name', 'service_price', 'start_time', 'status'];

test('Agenda do dia do profissional usa contrato explícito e não expõe campos internos', () => {
  const { api, today } = setup();
  const res = api.Appointments.getAdminDayAgenda('pro_1', today);
  assert.equal(res.appointments.length, 3);
  assertNoSensitive(res, 'agenda do dia');
  for (const item of res.appointments) {
    const allowed = new Set(PROFESSIONAL_KEYS.concat(['can_mark_no_show','needs_result','started']));
    for (const key of Object.keys(item)) assert.ok(allowed.has(key), 'campo fora do contrato: ' + key);
  }
  const done = res.appointments.find(a => a.appointment_id === 'apt_done');
  assert.deepEqual(JSON.parse(JSON.stringify(done.payment)), { amount: '45.00', method: 'pix', date: today });
  assert.equal(done.service_price, '45.00');
  assert.equal(res.appointments.some(a => a.appointment_id === 'apt_other_pro'), false);
});

test('Pendências expiradas e atualização de status seguem o mesmo contrato do profissional', () => {
  const { api } = setup();
  const expired = api.Appointments.getExpired('pro_1', 1);
  assert.equal(expired.total, 1);
  assertNoSensitive(expired, 'a revisar');
  assert.deepEqual(Object.keys(expired.items[0]).sort(), PROFESSIONAL_KEYS);

  const updated = api.Appointments.updateStatusAdmin('pro_1', 'apt_expired', 'no_show');
  assert.equal(updated.status, 'no_show');
  assertNoSensitive(updated, 'updateStatusAdmin');
  assert.equal(api.DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_expired').status_changed_by, 'pro_1', 'a auditoria interna continua gravada');
  // idempotência: repetir o mesmo status devolve a mesma projeção
  assertNoSensitive(api.Appointments.updateStatusAdmin('pro_1', 'apt_expired', 'no_show'), 'status repetido');
  assert.throws(() => api.Appointments.updateStatusAdmin('pro_2', 'apt_done', 'confirmed'), err => err.code === 'NOT_FOUND', 'atendimento de terceiros não revela a existência do registro');
});

test('Resumo do painel não inclui telefone nem identificadores', () => {
  const { api } = setup();
  const dash = api.Appointments.buildDashboardForUser({ user_id: 'pro_1' });
  assert.ok(dash.nextAppointment, 'há um próximo atendimento no fixture');
  assert.deepEqual(Object.keys(dash.nextAppointment).sort(), ['appointment_date', 'appointment_id', 'customer_name', 'end_time', 'service_name', 'service_price', 'start_time', 'status', 'time_elapsed']);
  assertNoSensitive(dash, 'dashboard');
  assert.equal(JSON.stringify(dash).includes('customer_phone'), false);
  assert.equal(JSON.stringify(dash).includes('+5584993334444'), false);
});

test('Cliente recebe somente o próprio agendamento, com código de confirmação mas sem telefone, ids ou trilha', () => {
  const { api } = setup();
  const list = api.Appointments.getUpcomingForUser({ user_id: 'cli_1' });
  assert.ok(list.length >= 1);
  for (const b of list) {
    const json = JSON.stringify(b);
    for (const key of ['client_user_id', 'request_id', 'last_request_id', 'operation_ids', 'last_operation', 'ad_campaign_id', 'status_changed_by',
      'status_reason', 'customer_phone', 'customer_name', 'user_id', 'created_at']) assert.equal(json.includes('"' + key + '"'), false, 'cliente recebe ' + key);
    assert.equal(json.includes('+5584993334444'), false);
    assert.equal(json.includes('camp_secret'), false);
    assert.ok(b.confirmation_token, 'o cliente precisa do próprio código');
    assert.ok(b.revision, 'revisão opaca para evitar ação obsoleta');
  }
  assert.equal(list.some(b => b.appointment_id === 'apt_other_pro' && b.user_id), false);
});

test('Consulta pública por código revela apenas data, horário, status e nome do profissional', () => {
  const { api } = setup();
  const res = api.Appointments.getByConfirmationToken('abc123xyz');
  assert.deepEqual(Object.keys(res).sort(), ['appointment_date', 'end_time', 'professional', 'start_time', 'status']);
  assert.deepEqual(Object.keys(res.professional), ['name']);
  assertNoSensitive(res, 'consulta por código');
  assert.equal(JSON.stringify(res).includes('Lucas'), false);
});

test('Tela de TV: nome abreviado, horários e status; nunca telefone, ids ou dados financeiros', () => {
  const { api, today } = setup();
  const key = 'a'.repeat(128);
  api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { tv_key_hash: api.Security.digest(key) });
  const tv = api.apiGetTvDashboardData('rafael', key, '');
  assert.equal(tv.ok, true, JSON.stringify(tv));
  const json = JSON.stringify(tv.data);
  assert.equal(json.includes('Silva'), false, 'sobrenome do cliente não sai');
  assert.equal(json.includes('+5584'), false);
  assert.equal(json.includes('45.00') || json.includes('service_price'), false, 'sem valores financeiros');
  assertNoSensitive(tv.data, 'TV');
  assert.equal(tv.data.date, today);
  for (const item of tv.data.queue) assert.deepEqual(Object.keys(item).sort(), ['name', 'start_time', 'status']);
  if (tv.data.next) assert.deepEqual(Object.keys(tv.data.next).sort(), ['end_time', 'name', 'service', 'start_time', 'status']);
  assert.equal(tv.data.next ? tv.data.next.service : '', '', 'serviço oculto por padrão');
  // O acesso exige a chave: sem ela, ou com a chave de outro profissional, nada é entregue.
  assert.equal(api.apiGetTvDashboardData('rafael', '', '').ok, false);
  assert.equal(api.apiGetTvDashboardData('rafael', 'b'.repeat(128), '').error.code, 'FORBIDDEN');
  assert.equal(api.apiGetTvDashboardData('outro', key, '').ok, false, 'a chave de um profissional não abre a TV de outro');
});

test('IA recebe projeção mínima dos agendamentos do cliente (sem telefone, token ou ids)', () => {
  const source = readProjectFile('Conversation.gs');
  assert.match(source, /Appointments\.getUpcomingForUser\(user\)\.map\(b=>\(\{date:b\.appointment_date,time:b\.start_time,service:b\.service_name,professional:b\.professional\?b\.professional\.name:null,status:b\.status\}\)\)/);
});

test('Frontend profissional só consome campos que o contrato entrega', () => {
  const components = readProjectFile('Components.html');
  const consumed = new Set();
  const start = components.indexOf('function renderAgendaCard');
  const slice = components.slice(start, start + 2400);
  for (const m of slice.matchAll(/\ba\.([a-z_]+)/g)) consumed.add(m[1]);
  const allowed = new Set(PROFESSIONAL_KEYS.concat(['can_mark_no_show', 'id', 'time', 'phone']));
  for (const key of consumed) assert.ok(allowed.has(key), 'a UI lê campo removido do contrato: ' + key);
});
