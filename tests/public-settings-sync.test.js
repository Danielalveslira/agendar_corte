const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('a settings write discards a stale cache entry populated during the write', () => {
  const oldValue = JSON.stringify({promo_price_cents: 3999});
  const newValue = JSON.stringify({promo_price_cents: 2999});
  const rows = [['key', 'value'], ['commercial_settings_v1', oldValue]];
  let cached = {commercial_settings_v1: oldValue};
  let race = true;
  const cache = {
    keys: {settings: () => 'sys_settings_v1'},
    get: () => cached,
    put: (_key, value) => { cached = value; },
    remove: () => { cached = null; }
  };
  const sheet = {
    getLastRow: () => rows.length,
    getDataRange: () => ({getValues() {
      if (race) { cached = {commercial_settings_v1: oldValue}; race = false; }
      return rows.map(row => [...row]);
    }}),
    getRange: row => ({
      setNumberFormat() {},
      setValues(values) { rows[row - 1] = [...values[0]]; }
    })
  };
  const context = {
    AppCache: cache,
    SpreadsheetApp: {getActiveSpreadsheet: () => ({getSheetByName: () => sheet})},
    Utils: {getTimezone: () => 'America/Sao_Paulo'},
    Utilities: {},
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Database.gs'), 'utf8') +
    '\nthis.db = DB;', context);
  assert.equal(context.db.getSettings().commercial_settings_v1, oldValue);
  context.db.updateRowByKey('SETTINGS', 'key', 'commercial_settings_v1',
    {value: newValue});
  assert.equal(cached, null);
  assert.equal(context.db.getSettings().commercial_settings_v1, newValue);
});

test('domain revisions refresh only dependent public and professional data', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'Scripts.html'), 'utf8');
  const match = source.match(/  async function syncPlatform\(\)\{([\s\S]*?)\n  async function changeMonth/);
  assert.ok(match, 'public revision handler exists');
  let catalogRefreshes = 0;
  const context = {
    document: {hidden: false},
    BOOT: {},
    state: {view: 'client', user: null, adminTab: 'overview'},
    Api: {getPlatformRevisions: async () => ({domains:{catalog:'new',ad_plans:'old'}}),
      invalidatePublicReads() { context.invalidations++; }},
    invalidations: 0,
    platformRevision: 'old',
    domainRevisions:{catalog:'old',ad_plans:'old'},
    revisionPending: false,
    refreshCatalog: async force => { assert.equal(force, true); catalogRefreshes++; return true; },
    invalidateAdmin: keys => { context.adminKeys = keys; },
    loadAdminTab: async tab => { context.loadedTab = tab; }
  };
  vm.createContext(context);
  vm.runInContext('async function syncPlatform(){' + match[1], context);
  await context.syncPlatform();
  assert.equal(catalogRefreshes, 1);
  assert.equal(context.domainRevisions.catalog, 'new');
  assert.equal(context.invalidations, 1);
  context.Api.getPlatformRevisions=async () => ({domains:{catalog:'new',ad_plans:'new'}});
  context.state = {view: 'admin', user: {role: 'professional'}, adminTab: 'advertising'};
  await context.syncPlatform();
  assert.deepEqual(Array.from(context.adminKeys), ['overview', 'advertising']);
  assert.equal(context.loadedTab, 'advertising');
});

test('an empty refreshed catalog removes a professional no longer public', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'Scripts.html'), 'utf8');
  const match = source.match(/  async function refreshCatalog\(force=false\) \{([\s\S]*?)\n  async function syncPlatform/);
  assert.ok(match);
  let renders = 0;
  const context = {
    state: {view: 'client', schedule: {professional: {slug: 'barber'}, professionals: []},
      slug: 'barber', chat: {loading: false}, publicError: ''},
    BOOT: {}, manualBusy: false, catalogPending: false,
    catalogLoadedAt: Date.now(), chatGeneration: 0, originSlug: '',
    Api: {getPublicCatalog: async () => []},
    render: () => { renders++; },
    Date
  };
  vm.createContext(context);
  vm.runInContext('async function refreshCatalog(force=false) {' + match[1], context);
  await context.refreshCatalog(true);
  assert.equal(context.state.schedule, null);
  assert.equal(context.state.slug, '');
  assert.equal(renders, 1);
});
