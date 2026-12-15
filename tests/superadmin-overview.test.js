const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('overview separates monthly receipts, reversals and historical receipts', () => {
  const tables = {
    USERS: [{user_id: 'p1', role: 'professional', status: 'active', approval_status: 'approved', created_at: '2026-11-01'},
      {user_id: 'c1', role: 'client', status: 'active', created_at: '2026-12-02'}],
    PLATFORM_CONTRACTS: [],
    PLATFORM_PAYMENTS: [
      {kind: 'receipt', amount_cents: '5000', paid_date: '2026-11-15', product_type: 'subscription'},
      {kind: 'receipt', amount_cents: '3999', paid_date: '2026-12-03', product_type: 'subscription'},
      {kind: 'receipt', amount_cents: '1999', paid_date: '2026-12-04', product_type: 'advertising'},
      {kind: 'reversal', amount_cents: '1999', paid_date: '2026-12-05', product_type: 'advertising'}
    ],
    AD_CAMPAIGNS: [], REVIEWS: [], ADMIN_OPERATIONS: [], APPOINTMENTS: []
  };
  const context = {
    DB: {
      readAll: table => tables[table].map(row => ({...row})),
      readColumns: (table, fields) => tables[table].map(row =>
        Object.fromEntries(fields.map(field => [field, row[field]])))
    },
    CommercialPolicy: {
      context: () => ({today: '2026-12-10'}),
      expiry: () => ({current: null, end: '', renewed: false, expired: false}),
      status: user => ({published: user.role === 'professional', financial: 'confirmed'})
    },
    PlatformCommerce: {settings: () => ({warning_days: 7})},
    Utils: {addDays: () => '2026-12-17'},
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'PlatformAdmin.gs'), 'utf8') +
    '\nthis.PlatformAdminUnderTest = PlatformAdmin;', context);
  const result = context.PlatformAdminUnderTest.overview();
  assert.equal(result.received_cents, 10998);
  assert.equal(result.monthly_received_cents, 5998);
  assert.equal(result.monthly_net_cents, 3999);
  assert.equal(result.monthly_subscription_cents, 3999);
  assert.equal(result.monthly_ad_cents, 0);
  assert.equal(result.monthly.find(item => item.month === '2026-12').clients, 1);
});
