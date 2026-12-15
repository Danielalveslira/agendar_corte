const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('decorateCatalog enforces ad_frequency_per_day for both authenticated users and anonymous visitors', () => {
  const impressions = [];
  const campaign = {
    id: 'cmp_1',
    user_id: 'pro_1',
    status: 'active',
    payment_status: 'confirmed',
    approval_status: 'approved',
    start_date: '2026-12-10',
    end_date: '2026-12-20',
    spaces: 'catalog,assistant'
  };
  const users = [
    { user_id: 'pro_1', slug: 'pro-1', name: 'Barbearia Um', role: 'professional', status: 'active' }
  ];
  const context = {
    DB: {
      readAll: name => (name === 'AD_CAMPAIGNS' ? [campaign] : name === 'USERS' ? users : []),
      readColumns: name => (name === 'AD_CAMPAIGNS' ? [campaign] : name === 'USERS' ? users : [])
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k === 'ADS_ACTIVE' ? 'true' : '') }) },
    PlatformCommerce: { settings: () => ({ ad_sales_enabled: true, ad_serving_enabled: true, ad_frequency_per_day: 1 }) },
    CommercialPolicy: { active: () => true, context: () => ({}), eligible: () => true },
    Users: { toCatalogView: m => ({ slug: m.slug, name: m.name }) },
    Security: { digest: v => 'h_' + String(v) },
    Utilities: { getUuid: () => 'uuid-1' },
    AdEvents: {
      counts: () => ({}),
      recentForClient: (clientId, visitorKey) => {
        const key = clientId ? 'u:' + clientId : visitorKey ? 'v:' + visitorKey : '';
        return impressions.includes(key) ? { cmp_1: 1 } : {};
      },
      issue: (c, user, _conv, placement, visitorKey) => 'tok_' + c.id + '_' + placement + '_' + (user ? user.user_id : visitorKey || 'none')
    },
    Utils: { todayStr: () => '2026-12-11', getTimezone: () => 'America/Sao_Paulo' },
    Date, Math, Set, Map
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Advertising.gs'), 'utf8') + '\nthis.Advertising = Advertising;', context);

  // 1. Anonymous visitor before impression -> receives sponsored placement
  const anon1 = context.Advertising.decorateCatalog(users, {}, null, 'visitor-uuid-12345678');
  assert.ok(anon1[0].sponsored);
  assert.equal(anon1[0].sponsored.campaign_id, 'cmp_1');

  // 2. Same anonymous visitor after reaching daily limit -> no longer served
  impressions.push('v:visitor-uuid-12345678');
  const anon2 = context.Advertising.decorateCatalog(users, {}, null, 'visitor-uuid-12345678');
  assert.equal(anon2[0].sponsored, undefined);

  // 3. Different visitor / authenticated user -> still eligible independently
  const auth1 = context.Advertising.decorateCatalog(users, {}, { user_id: 'cli_9' }, '');
  assert.ok(auth1[0].sponsored);
});
