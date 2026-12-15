const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('promotion enforces ten unique beneficiaries and trial creates no payment', () => {
  const tables = {
    USERS: Array.from({length: 11}, (_, index) => ({
      user_id: `usr_${index}`, role: 'professional', status: 'active',
      approval_status: 'approved', email: `pro${index}@example.test`,
      phone: `1190000${String(index).padStart(4, '0')}`, commercial_hold: 'false'
    })),
    PLATFORM_CONTRACTS: [], PLATFORM_PAYMENTS: [], ADMIN_OPERATIONS: [], ADMIN_AUDIT: [],
    AD_CAMPAIGNS: [{id: 'campaign_1', user_id: 'usr_10', status: 'payment_pending',
      payment_status: 'pending', approval_status: 'pending', payment_id: ''}]
  };
  const settings = {trial_days: 7, promo_enabled: true, promo_limit: 10,
    promo_price_cents: 3999, promo_months: 3};
  const db = {
    readAll: table => (tables[table] || []).map(row => ({...row})),
    readByKey: (table, key, value) => (tables[table] || []).find(row => row[key] === value) || null,
    appendRows(table, rows) { tables[table].push(...rows.map(row => ({...row}))); },
    updateRowByKey(table, key, value, patch) {
      const row = (tables[table] || []).find(item => item[key] === value);
      if (!row) return null;
      Object.assign(row, patch);
      return {...row};
    },
    getSettings: () => ({commercial_settings_v1: JSON.stringify(settings)})
  };
  const context = {
    DB: db,
    AdminAuth: {requireAdmin: () => ({user_id: 'usr_admin'})},
    AdminAudit: {record: (action, actor, target, before, after, reason, result, id) => {
      tables.ADMIN_AUDIT.push({operation_id: id});
    }},
    AppCache: {bumpPlatformVersion() {}, invalidateUserProfile() {}, invalidateUserSchedule() {}},
    LockService: {getScriptLock: () => ({tryLock: () => true, releaseLock() {}})},
    SpreadsheetApp: {flush() {}},
    Users: {findById: id => tables.USERS.find(user => user.user_id === id) || null},
    Security: {limit() {}},
    CommercialPolicy: {
      context: () => ({}), profileReady: () => true, financial: () => 'pending'
    },
    Validation: {sanitizeText: value => String(value).slice(0, 500),
      validateDateStr: value => value, requireString: value => String(value)},
    Utils: {
      nowIso: () => '2026-12-10T10:00:00', getTimezone: () => 'America/Sao_Paulo',
      todayStr: () => '2026-12-10',
      addDays: (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10),
      throwError(message, code) { throw Object.assign(new Error(message), {code}); }
    },
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'PlatformCommerce.gs'), 'utf8') +
    '\nthis.commerce = PlatformCommerce;', context);
  const run = (id, action, user) => context.commerce.run('token', 'admin', id, action, user, {});

  for (let index = 0; index < 10; index++) {
    const id = `promotion_${String(index).padStart(16, '0')}`;
    run(id, 'reserve_promotion', `usr_${index}`);
    assert.equal(run(id, 'reserve_promotion', `usr_${index}`).contract_id, `promo_${id}`);
  }
  assert.equal(tables.PLATFORM_CONTRACTS.filter(row => row.kind === 'promotion').length, 10);
  assert.throws(() => run('promotion_0000000000000010', 'reserve_promotion', 'usr_10'),
    error => error.code === 'LIMIT');
  const trial = run('trial_0000000000000001', 'grant_trial', 'usr_10');
  assert.equal(trial.days, 7);
  assert.equal(tables.PLATFORM_PAYMENTS.length, 0);
  assert.throws(() => context.commerce.run('token', 'admin', 'payment_0000000000001',
    'confirm_payment', 'usr_10', {amount_cents: 3999, method: 'pix', modality: 'period',
      start_date: '2026-12-10', end_date: '2027-01-09'}),
  error => error.code === 'INVALID_STATE');
  assert.throws(() => context.commerce.run('token', 'admin', 'campaign_000000000001',
    'ad_approve', 'usr_10', {campaign_id: 'campaign_1'}),
  error => error.code === 'INVALID_STATE');
  settings.regular_amount_cents = 5000;
  const paid = {amount_cents: 5000, method: 'pix', modality: 'period',
    start_date: '2026-12-10', end_date: '2027-01-09'};
  context.commerce.run('token', 'admin', 'payment_0000000000002', 'confirm_payment', 'usr_10', paid);
  assert.throws(() => context.commerce.run('token', 'admin', 'payment_0000000000003',
    'renew', 'usr_10', paid), error => error.code === 'CONFLICT');
  assert.equal(tables.PLATFORM_PAYMENTS.length, 1);
});
