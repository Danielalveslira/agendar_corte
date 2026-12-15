const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');

test('Scripts.html syncPlatform notifies release mismatch via toast without discarding state', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'Scripts.html'), 'utf8');
  const match = source.match(/  async function syncPlatform\(\)\{([\s\S]*?)\n  async function changeMonth/);
  assert.ok(match);
  const toasts = [];
  const context = {
    document: { hidden: false },
    BOOT: { appIdentity: { release_id: 'agendar-corte-2026.12.10-r0' } },
    state: { view: 'client', user: { user_id: 'cli_1' }, releaseMismatch: false, draftPreserved: 'keep-me' },
    Api: {
      getPlatformRevisions: async () => ({
        identity: { release_id: 'agendar-corte-2026.12.11-r1' },
        domains: { catalog: 'v1' }
      }),
      invalidatePublicReads() {}
    },
    domainRevisions: { catalog: 'v1' },
    publicDirty: false,
    revisionPending: false,
    toast: msg => toasts.push(msg),
    refreshCatalog: async () => true,
    invalidateAdmin() {},
    loadAdminTab: async () => {}
  };
  vm.createContext(context);
  vm.runInContext('async function syncPlatform(){' + match[1], context);

  await context.syncPlatform();
  assert.equal(context.state.releaseMismatch, true);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Nova versão disponível/);
  assert.equal(context.state.draftPreserved, 'keep-me');

  // Subsequent sync does not spam duplicate release mismatch toasts
  await context.syncPlatform();
  assert.equal(toasts.length, 1);
});

test('SuperadminClient renderDiagnostics displays release_id, PropertiesService inventory, lock telemetry, and cache stats', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'SuperadminClient.html'), 'utf8')
    .replace(/<\/?script[^>]*>/gi, '')
    .replace('return {navigate};', 'return {navigate, renderDiagnostics};');

  const root = {
    dataset: {},
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const context = {
    URL,
    Intl,
    crypto: { randomUUID: () => '12345678-1234-4123-8123-1234567890ab' },
    performance: { now: () => 0 },
    requestAnimationFrame: fn => fn(),
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: () => 'light', setItem() {} },
    MarkdownRenderer: { render: s => s, safeImageUrl: () => '' },
    document: {
      documentElement: { dataset: {}, style: { setProperty() {} } },
      getElementById: id => (id === 'superadmin-app' ? root : null),
      addEventListener() {},
      activeElement: null
    },
    window: {
      __APP_IDENTITY__: { release_id: 'agendar-corte-2026.12.11-r1' },
      addEventListener() {},
      scrollY: 0,
      scrollTo() {},
      innerHeight: 800
    },
    history: { pushState() {} },
    Map, Set, Date, Math, Number, String, Array, Object, JSON, Error, Promise
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + source + '\nthis.SA = SuperadminUI;', context);

  const html = context.SA.renderDiagnostics({
    release_id: 'agendar-corte-2026.12.11-r1',
    schema_version: 'db_init_v21',
    deployment_ref: 'dep123456789',
    storage_ref: 'sto123456789',
    storage_status: 'available',
    properties_inventory: { utilization_pct: 12.4, total_keys: 18, temporary_keys: 7, pressure: 'ok', ad_buffer_events: 3 },
    lock_telemetry: { status: 'measured_ephemeral', busy_count: 0, max_wait_ms: 4, acquisitions: 19 },
    cache_stats: { hits: 14, misses: 2, oversized_skips: 0 },
    commercial_policy: 'enabled',
    advertising: 'enabled',
    pending_operations: 0
  });

  assert.ok(html.includes('agendar-corte-2026.12.11-r1'));
  assert.ok(html.includes('12.4% (18 chaves · 7 temp · ok)'));
  assert.ok(html.includes('3 evento(s) pendente(s)'));
  assert.ok(html.includes('0 BUSY · espera máx 4ms'));
  assert.ok(html.includes('14 hits / 2 misses'));
});
