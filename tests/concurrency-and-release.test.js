const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Appointments.createAppointment enforces idempotency and rejects concurrent slot collision', () => {
  const appointments = [];
  const pro = { user_id: 'pro_1', slug: 'pro-1', name: 'Pro', role: 'professional', status: 'active' };
  const cli1 = { user_id: 'cli_1', name: 'Cliente 1', phone: '+5511999991111', role: 'client', status: 'active' };
  const cli2 = { user_id: 'cli_2', name: 'Cliente 2', phone: '+5511999992222', role: 'client', status: 'active' };
  const service = { id: 'svc_1', name: 'Corte', duration_minutes: 30, price: 50, price_cents: 5000 };

  const context = {
    DB: {
      readAll: name => (name === 'APPOINTMENTS' ? appointments.map(a => ({ ...a })) : []),
      appendRows: (_name, rows) => appointments.push(...rows),
      withReadMemo: fn => fn()
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { flush() {} },
    Auth: { requireAuth: tok => (tok === 't1' ? cli1 : cli2) },
    Users: {
      resolvePublicProfessional: () => pro,
      isPublicProfessional: () => true,
      findById: () => pro,
      toPublicView: u => ({ name: u.name, slug: u.slug })
    },
    Rules: {
      config: () => ({ min_advance_minutes: 30, max_advance_days: 45 }),
      services: () => [service],
      service: () => service
    },
    Availability: {
      resolveProfessional: () => pro,
      computeDayTimeline: () => {
        const busy = appointments.some(a => a.appointment_date === '2026-12-15' && a.start_time === '10:00' && a.status === 'scheduled');
        return { slots: [{ time: '10:00', endTime: '10:30', status: busy ? 'occupied' : 'available' }] };
      }
    },
    Security: { limit() {}, audit() {} },
    AdEvents: { attribute: () => '' },
    AppCache: {
      invalidateDaySlots() {},
      bumpAnalyticsVersion() {},
      bumpPlatformVersion() {}
    },
    Validation: {
      validateDateStr: d => d,
      validateTimeStr: t => t
    },
    Utils: {
      getTimezone: () => 'America/Sao_Paulo',
      todayStr: () => '2026-12-11',
      nowMinutes: () => 600,
      addDays: () => '2026-12-30',
      minutesUntil: () => 5000,
      timeToMinutes: t => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1]),
      minutesToTime: m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'),
      generateId: p => p + '_' + (appointments.length + 1),
      generateConfirmationToken: () => 'CONF1234',
      nowIso: () => '2026-12-11T12:00:00Z',
      throwError(msg, code) { throw Object.assign(new Error(msg), { code }); }
    },
    Utilities: { getUuid: () => 'ABCDEF123456' },
    Date, Number, String, Object
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Appointments.gs'), 'utf8') + '\nthis.Appointments = Appointments;', context);

  const payload1 = { request_id: 'req_1234567890abcdef', date: '2026-12-15', start_time: '10:00', service_id: 'svc_1', expected_price: 50 };
  const first = context.Appointments.createAppointment('t1', payload1);
  assert.equal(first.booking.appointment_id, 'apt_1');
  assert.equal(appointments.length, 1);

  // Idempotent replay with same request_id returns existing without duplicating
  const replay = context.Appointments.createAppointment('t1', payload1);
  assert.equal(replay.booking.appointment_id, 'apt_1');
  assert.equal(appointments.length, 1);

  // Second client attempting same slot gets SLOT_TAKEN
  const payload2 = { request_id: 'req_fedcba0987654321', date: '2026-12-15', start_time: '10:00', service_id: 'svc_1', expected_price: 50 };
  assert.throws(() => context.Appointments.createAppointment('t2', payload2), err => err.code === 'SLOT_TAKEN');
  assert.equal(appointments.length, 1);
});

test('PlatformDiagnostics exposes release_id, schema_version, and properties_inventory without secrets', () => {
  const props = {
    AUTH_HMAC_SECRET: 'secret-1',
    APP_ENVIRONMENT: 'staging',
    PROXY_IA_URL: 'https://x/v1/chat/completions',
    PROXY_IA_KEY: 'secret-key',
    PROXY_IA_MODEL: 'gpt-6-luna'
  };
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, getProperties: () => ({ ...props }) }) },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/abc/exec' }), getProjectTriggers: () => [] },
    AppCache: { keys: { dbInit: () => 'db_init_v21' } },
    Security: {
      digest: v => 'digest_' + String(v).slice(0, 10),
      propertiesInventory: () => ({ total_keys: 5, approx_bytes: 120, pressure: 'ok' })
    },
    DB: {
      getSpreadsheet: () => ({ getId: () => 'sheet_1' }),
      readAll: () => [],
      readColumns: () => []
    },
    CommercialPolicy: { active: () => true, context: () => ({}) },
    Advertising: { active: () => true, salesEnabled: () => true, servingEnabled: () => true, validPlan: () => true },
    AiOperations: { health: () => ({ state: 'closed' }) },
    Object
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'PlatformDiagnostics.gs'), 'utf8') + '\nthis.PlatformDiagnostics = PlatformDiagnostics;', context);

  const id = context.PlatformDiagnostics.identity();
  assert.ok(id.release_id);
  assert.equal(id.schema_version, 'db_init_v21');
  assert.equal(id.environment, 'staging');

  const report = context.PlatformDiagnostics.inspect();
  assert.equal(report.release_id, id.release_id);
  assert.deepEqual(report.properties_inventory, { total_keys: 5, approx_bytes: 120, pressure: 'ok' });
  assert.equal(JSON.stringify(report).includes('secret-1'), false);
  assert.equal(JSON.stringify(report).includes('secret-key'), false);
});
