const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeProps(initial = {}) {
  const store = { ...initial };
  return {
    store,
    api: {
      getProperty: k => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setProperty: (k, v) => { store[k] = String(v); },
      setProperties: obj => { Object.entries(obj).forEach(([k, v]) => { store[k] = String(v); }); },
      deleteProperty: k => { delete store[k]; },
      getProperties: () => ({ ...store })
    }
  };
}

test('propertiesInventory reports domain bytes without exposing secret values and cleanupExpiredProperties respects retention', () => {
  const now = Date.now();
  const props = makeProps({
    AUTH_HMAC_SECRET: 'super-secret-value-never-expose',
    AD_EVENT_SECRET: 'another-secret-never-expose',
    rev_expired: String(now - 5000),
    rev_active: String(now + 60000),
    rw_login_abc_1: '3:' + (now - 5000),
    rw_login_abc_2: '2:' + (now + 60000),
    chat_lease_old: 'req1:' + (now - 1000),
    chat_lease_live: 'req2:' + (now + 60000),
    AD_SEEN_100_deadbeef: '["x"]',
    AD_EVENT_BUFFER_V1: '[{"id":"ev1"}]',
    AI_USAGE_batch1: '{"id":"u1"}'
  });
  const context = {
    PropertiesService: { getScriptProperties: () => props.api },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    AppCache: { get: () => null, put() {} },
    Utilities: { computeDigest: () => [1, 2, 3], DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' } },
    Utils: {
      bytesToHex: () => 'abcdef01',
      throwError(msg, code) { throw Object.assign(new Error(msg), { code }); }
    },
    Date, Math, Number, String, Object, JSON, console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Security.gs'), 'utf8') + '\nthis.Security = Security;', context);

  const inv = context.Security.propertiesInventory();
  assert.equal(inv.total_keys, 11);
  assert.equal(inv.pressure, 'ok');
  assert.equal(JSON.stringify(inv).includes('super-secret-value-never-expose'), false);
  assert.equal(JSON.stringify(inv).includes('another-secret-never-expose'), false);

  const cleaned = context.Security.cleanupExpiredProperties();
  assert.equal(cleaned.removed, 4);
  assert.equal(props.store.rev_expired, undefined);
  assert.equal(props.store.rw_login_abc_1, undefined);
  assert.equal(props.store.chat_lease_old, undefined);
  assert.equal(props.store.AD_SEEN_100_deadbeef, undefined);
  // Active / critical keys must be preserved
  assert.ok(props.store.AUTH_HMAC_SECRET);
  assert.ok(props.store.AD_EVENT_SECRET);
  assert.ok(props.store.rev_active);
  assert.ok(props.store.rw_login_abc_2);
  assert.ok(props.store.chat_lease_live);
  assert.ok(props.store.AD_EVENT_BUFFER_V1);
  assert.ok(props.store.AI_USAGE_batch1);
});

test('AdEvents flush_ preserves buffer on write failure and processes bounded batches', () => {
  const pending = Array.from({ length: 45 }, (_, i) => ({
    id: 'ev_' + i,
    campaign_id: 'cmp_1',
    user_id: 'pro_1',
    type: 'impression',
    occurred_at: '2026-12-11T12:00:00Z'
  }));
  const props = makeProps({ AD_EVENT_BUFFER_V1: JSON.stringify(pending), AD_EVENT_SECRET: 'sec' });
  const stored = [];
  let failFlush = true;
  const context = {
    PropertiesService: { getScriptProperties: () => props.api },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    DB: {
      readColumns: () => stored.map(r => ({ id: r.id })),
      appendRows: (_name, rows) => {
        if (failFlush) throw new Error('SHEET_TEMP_ERROR');
        stored.push(...rows);
      }
    },
    SpreadsheetApp: { flush() {} },
    AppCache: { remove() {}, bumpPlatformVersion() {} },
    Security: { digest: v => String(v) },
    Utils: {
      bytesToHex: () => '',
      throwError(msg, code) { throw Object.assign(new Error(msg), { code }); }
    },
    Date, Math, Number, String, Object, JSON, Set, console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'AdEvents.gs'), 'utf8') + '\nthis.AdEvents = AdEvents;', context);

  // First flush fails -> buffer must remain completely intact
  assert.throws(() => context.AdEvents.flush_(), /SHEET_TEMP_ERROR/);
  assert.equal(JSON.parse(props.store.AD_EVENT_BUFFER_V1).length, 45);

  // Second flush succeeds -> flushes bounded batch of 20, leaves 25
  failFlush = false;
  const first = context.AdEvents.flush_();
  assert.equal(first.flushed, 20);
  assert.equal(stored.length, 20);
  assert.equal(JSON.parse(props.store.AD_EVENT_BUFFER_V1).length, 25);

  // Remaining batches finish and clear the buffer
  const second = context.AdEvents.flush_();
  assert.equal(second.flushed, 20);
  assert.equal(context.AdEvents.flush_().flushed, 5);
  assert.equal(stored.length, 45);
  assert.equal(props.store.AD_EVENT_BUFFER_V1, undefined);
});
