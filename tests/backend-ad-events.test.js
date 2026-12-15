const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createBackendWorld } = require('./helpers/backend-world');

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const iso = (day, time = '12:00:00') => day + 'T' + time + '.000Z';

function adWorld(extraProps) {
  const env = createBackendWorld({ props: Object.assign({ ADS_ACTIVE: 'true' }, extraProps || {}) });
  const { w, ctx, addPro, addContract, setRegularPrice } = env;
  setRegularPrice();
  addPro('pro_ad');
  addContract('c_ad', 'pro_ad', { start_date: '2026-12-01', end_date: '2027-02-28' });
  w.DB.appendRows('AD_CAMPAIGNS', [{ id: 'camp_1', user_id: 'pro_ad', plan_id: 'p', plan_name: 'Plano', duration_days: '30', price_cents: '1999', status: 'active',
    payment_status: 'confirmed', approval_status: 'approved', start_date: '2026-12-01', end_date: '2027-01-30', payment_id: 'adpay_camp_1', created_at: '2026-12-01T00:00:00',
    updated_at: '2026-12-01T00:00:00', spaces: 'assistant,catalog' }]);
  w.PlatformCommerce.run('t', 'a', 'op_ad_settings_00000001', 'settings', '', Object.assign({}, w.PlatformCommerce.settings(), { ad_serving_enabled: true, ad_sales_enabled: true, ad_frequency_per_day: 2 }));
  // Auth is not part of this world: viewer tokens map to users directly.
  vm.runInContext(`this.Auth = { tryGetAuthUser: t => (t === 'viewer-token' ? { user_id: 'viewer_1' } : t === 'other-token' ? { user_id: 'viewer_2' } : null) };`, ctx);
  const campaign = () => w.DB.readByKey('AD_CAMPAIGNS', 'id', 'camp_1');
  const issue = (visitor, user) => w.AdEvents.issue(campaign(), user || null, 'conv_' + visitor, 'assistant', visitor);
  const stored = () => w.DB.readAll('AD_EVENTS').filter(r => r.type === 'impression' || r.type === 'profile_view');
  const buffered = () => JSON.parse(env.propsStore.AD_EVENT_BUFFER_V1 || '[]');
  return Object.assign(env, { campaign, issue, stored, buffered });
}

test('impression token is single use and bound to its viewer', () => {
  const env = adWorld();
  const { w, issue, buffered } = env;
  const anon = issue('visitor_abcdefghij000001');
  const loggedIn = issue('ignored', { user_id: 'viewer_1' });
  const tampered = anon.slice(0, -1) + (anon.endsWith('0') ? '1' : '0');
  sleep(800);
  assert.throws(() => w.AdEvents.confirm(tampered, 'impression', ''), err => err.code === 'INVALID_INPUT');
  assert.deepEqual(JSON.parse(JSON.stringify(w.AdEvents.confirm(anon, 'impression', ''))), { recorded: true, duplicate: false });
  assert.equal(w.AdEvents.confirm(anon, 'impression', '').duplicate, true, 'replaying the same token never counts twice');
  assert.equal(buffered().length, 1);
  // a token issued to a signed-in user cannot be confirmed anonymously or by someone else
  assert.throws(() => w.AdEvents.confirm(loggedIn, 'impression', ''), err => err.code === 'FORBIDDEN');
  assert.throws(() => w.AdEvents.confirm(loggedIn, 'impression', 'other-token'), err => err.code === 'FORBIDDEN');
  assert.equal(w.AdEvents.confirm(loggedIn, 'impression', 'viewer-token').recorded, true);
  assert.equal(buffered().length, 2);
});

test('too-early and unrendered exposures are refused; profile_view needs a recorded impression', () => {
  const env = adWorld();
  const { w, issue } = env;
  const token = issue('visitor_abcdefghij000002');
  assert.throws(() => w.AdEvents.confirm(token, 'impression', ''), err => err.code === 'INVALID_STATE');
  assert.throws(() => w.AdEvents.confirm(token, 'profile_view', ''), err => err.code === 'INVALID_STATE');
  sleep(800);
  w.AdEvents.confirm(token, 'impression', '');
  assert.equal(w.AdEvents.confirm(token, 'profile_view', '').recorded, true);
  assert.equal(w.AdEvents.confirm(token, 'profile_view', '').duplicate, true);
});

test('per-client daily ceiling holds at confirmation time, even for tokens issued in a burst and after cache loss', () => {
  const env = adWorld();
  const { w, issue, buffered, cacheStore } = env;
  const visitor = 'visitor_abcdefghij000003';
  const tokens = [issue(visitor), issue(visitor), issue(visitor), issue(visitor)]; // a burst issued before anything is confirmed
  sleep(800);
  const outcomes = tokens.map(t => w.AdEvents.confirm(t, 'impression', ''));
  assert.deepEqual(outcomes.map(o => o.recorded), [true, true, false, false]);
  assert.equal(outcomes[2].capped, true);
  assert.equal(buffered().length, 2);
  // cache loss: the ceiling is rebuilt from buffer + sheet, not from memory of the cache
  cacheStore.clear();
  const late = issue(visitor);
  sleep(800);
  assert.equal(w.AdEvents.confirm(late, 'impression', '').recorded, false);
  assert.equal(buffered().length, 2);
  // another visitor is unaffected
  const other = issue('visitor_abcdefghij000004');
  sleep(800);
  assert.equal(w.AdEvents.confirm(other, 'impression', '').recorded, true);
});

test('eligibility is evaluated at confirmation time: a campaign suspended after issuing records nothing', () => {
  const env = adWorld();
  const { w, issue, buffered } = env;
  const token = issue('visitor_abcdefghij000005');
  w.PlatformCommerce.run('t', 'a', 'op_ad_suspend_0000000001', 'ad_suspend', 'pro_ad', { campaign_id: 'camp_1', reason: 'suspensão para teste' });
  sleep(800);
  assert.throws(() => w.AdEvents.confirm(token, 'impression', ''), err => err.code === 'NOT_FOUND');
  assert.equal(buffered().length, 0);
});

test('confirm critical section is cache/sheet free: only the shared buffer and the dedupe window are touched under ScriptLock', () => {
  const env = adWorld();
  const { w, issue, lockSpans } = env;
  const token = issue('visitor_abcdefghij000006');
  sleep(800);
  env.resetMeasure();
  w.AdEvents.confirm(token, 'impression', '');
  assert.equal(lockSpans.length, 1);
  const span = lockSpans[0];
  // baseline before the change: 11 property reads, 2 full property scans, 3 property writes, 5 sheet reads inside the lock
  assert.equal(span.reads, 0);
  assert.equal(span.propGetAll, 0);
  assert.ok(span.propGets <= 2, 'property reads in lock: ' + span.propGets);
  assert.ok(span.propSets <= 2, 'property writes in lock: ' + span.propSets);
});

test('buffer: fills, flushes at the threshold, never loses or duplicates an event', () => {
  const env = adWorld();
  const { w, issue, stored, buffered } = env;
  const visitors = Array.from({ length: 25 }, (_, i) => 'visitor_abcdefgh' + String(i).padStart(6, '0'));
  const tokens = visitors.map(v => issue(v));
  sleep(800);
  for (const t of tokens) assert.equal(w.AdEvents.confirm(t, 'impression', '').recorded, true);
  assert.ok(buffered().length <= 20);
  assert.equal(stored().length + buffered().length, 25);
  w.AdEvents.flush_();
  assert.equal(buffered().length, 0);
  assert.equal(stored().length, 25);
  assert.equal(new Set(stored().map(r => r.id)).size, 25);
  assert.equal(w.AdEvents.counts().camp_1, 25);
});

test('buffer: interrupted flush keeps the events and an already-persisted batch is not appended twice', () => {
  const env = adWorld();
  const { w, issue, stored, buffered, hooks } = env;
  const tokens = Array.from({ length: 6 }, (_, i) => issue('visitor_abcdefgh1' + String(i).padStart(5, '0')));
  sleep(800);
  tokens.forEach(t => w.AdEvents.confirm(t, 'impression', ''));
  hooks.failWrite = name => name === 'AD_EVENTS';
  assert.throws(() => w.AdEvents.flush_(), /SIMULATED_WRITE_FAILURE/);
  assert.equal(buffered().length, 6, 'nothing is dropped when the sheet write fails');
  hooks.failWrite = null;
  // crash after the append but before the buffer was cleared: rows are already in the sheet
  w.DB.appendRows('AD_EVENTS', buffered().slice(0, 3));
  w.AdEvents.flush_();
  assert.equal(stored().length, 6);
  assert.equal(new Set(stored().map(r => r.id)).size, 6, 'no duplicate rows');
  assert.equal(buffered().length, 0);
});

test('buffer: Script Properties near the limit shed new events instead of failing bookings or crashing', () => {
  const env = adWorld();
  const { w, ctx, issue, buffered } = env;
  const token = issue('visitor_abcdefghij000007');
  vm.runInContext('Security.ensurePropertyCapacity = () => ({ allowed: false });', ctx);
  sleep(800);
  assert.throws(() => w.AdEvents.confirm(token, 'impression', ''), err => err.code === 'RATE_LIMIT');
  assert.equal(buffered().length, 0);
});

function seedRaw(w, rows) {
  w.DB.appendRows('AD_EVENTS', rows.map((r, i) => Object.assign({ client_hash: 'h' + i, conversation_hash: '', appointment_id: '', placement: 'assistant', user_id: 'pro_ad', campaign_id: 'camp_1' }, r)));
}

test('AD_EVENTS consolidation is idempotent, interruption-safe, never rewrites sealed totals and never deletes', () => {
  const env = adWorld();
  const { w, hooks } = env;
  seedRaw(w, [
    { id: 'e1', type: 'impression', occurred_at: iso('2026-12-05') }, { id: 'e2', type: 'impression', occurred_at: iso('2026-12-05', '13:00:00') },
    { id: 'e3', type: 'profile_view', occurred_at: iso('2026-12-05', '14:00:00') }, { id: 'e4', type: 'impression', occurred_at: iso('2026-12-06') },
    { id: 'e5', type: 'impression', occurred_at: iso('2026-12-10') }, // inside the safety margin: not sealed
    { id: 'e6', type: 'impression', occurred_at: iso('2026-12-11', '01:00:00') }
  ]);
  const rawBefore = w.DB.readAll('AD_EVENTS').length;
  const countsBefore = JSON.stringify(w.AdEvents.counts());

  hooks.failWrite = name => name === 'AD_EVENTS';
  assert.throws(() => w.AdEvents.consolidate_(), /SIMULATED_WRITE_FAILURE/);
  hooks.failWrite = null;
  assert.equal(w.DB.readAll('AD_EVENTS').length, rawBefore, 'an interrupted run leaves nothing half done');

  const first = w.AdEvents.consolidate_();
  assert.equal(first.sealed_days, 2);
  const rollups = w.DB.readAll('AD_EVENTS').filter(r => r.type === 'rollup');
  assert.equal(rollups.length, 2);
  assert.equal(rollups.find(r => r.id.includes('2026-12-05')).conversation_hash, 'i:2|v:1|p:0');
  assert.equal(w.DB.readAll('AD_EVENTS').length, rawBefore + 2, 'raw rows are untouched');

  const second = w.AdEvents.consolidate_();
  assert.equal(second.sealed_rows, 0);
  assert.equal(w.DB.readAll('AD_EVENTS').filter(r => r.type === 'rollup').length, 2);

  // a late event in a sealed day does not change the sealed total
  seedRaw(w, [{ id: 'late', type: 'impression', occurred_at: iso('2026-12-05', '15:00:00') }]);
  w.AdEvents.consolidate_();
  assert.equal(w.DB.readAll('AD_EVENTS').find(r => r.id.includes('rollup_2026-12-05')).conversation_hash, 'i:2|v:1|p:0');

  // reports are unaffected by rollup rows that were not purged (no double counting)
  w.AdEvents.counts; // cache may hold the earlier value
  w.AppCache.remove('ad_exposure_counts');
  assert.equal(JSON.stringify(w.AdEvents.counts()), JSON.stringify({ camp_1: JSON.parse(countsBefore).camp_1 + 1 }));
});

test('AD_EVENTS purge is disabled by default, needs explicit confirmation, keeps recent days and keeps every total', () => {
  const env = adWorld();
  const { w, propsStore } = env;
  const old = '2026-05-20', recent = '2026-11-20';
  seedRaw(w, [
    { id: 'o1', type: 'impression', occurred_at: iso(old) }, { id: 'o2', type: 'impression', occurred_at: iso(old, '14:00:00') },
    { id: 'o3', type: 'profile_view', occurred_at: iso(old, '15:00:00') },
    { id: 'r1', type: 'impression', occurred_at: iso(recent) }, { id: 'r2', type: 'impression', occurred_at: iso('2026-12-10') }
  ]);
  const totals = () => ({ counts: w.AdEvents.counts().camp_1, period: w.AdEvents.periodCounts('2026-01-01', '2026-12-31').camp_1,
    summary: w.AdEvents.impressionSummary(new Set(['camp_1'])).impressions });
  w.AppCache.remove('ad_exposure_counts');
  const before = totals();
  assert.equal(before.counts, 4);

  assert.throws(() => w.AdEvents.purgeConsolidated_({ confirm: 'EXCLUIR_EVENTOS_CONSOLIDADOS' }), err => err.code === 'FORBIDDEN');
  propsStore.AD_EVENTS_PURGE_ENABLED = 'true';
  assert.throws(() => w.AdEvents.purgeConsolidated_({}), err => err.code === 'FORBIDDEN');
  assert.throws(() => w.AdEvents.purgeConsolidated_({ confirm: 'sim' }), err => err.code === 'FORBIDDEN');
  assert.equal(w.DB.readAll('AD_EVENTS').length, 5, 'nothing was deleted by the refused calls');

  // not consolidated yet: nothing is removed
  let report = w.AdEvents.purgeConsolidated_({ confirm: 'EXCLUIR_EVENTOS_CONSOLIDADOS', keep_days: 1 });
  assert.equal(report.deleted, 0);
  assert.equal(report.skipped_unsealed >= 1, true);

  w.AdEvents.consolidate_();
  // keep_days below the 90-day floor is raised to 90: the November events survive
  report = w.AdEvents.purgeConsolidated_({ confirm: 'EXCLUIR_EVENTOS_CONSOLIDADOS', keep_days: 1 });
  assert.equal(report.deleted, 3);
  const ids = w.DB.readAll('AD_EVENTS').filter(r => r.type !== 'rollup').map(r => r.id).sort();
  assert.deepEqual(ids, ['r1', 'r2']);
  w.AppCache.remove('ad_exposure_counts');
  assert.deepEqual(totals(), before, 'lifetime, period and summary totals are unchanged by the purge');
  // idempotent
  report = w.AdEvents.purgeConsolidated_({ confirm: 'EXCLUIR_EVENTOS_CONSOLIDADOS' });
  assert.equal(report.deleted, 0);
});

test('AD_EVENTS purge skips a day whose raw rows exceed the sealed total (late events stay for review)', () => {
  const env = adWorld();
  const { w, propsStore } = env;
  propsStore.AD_EVENTS_PURGE_ENABLED = 'true';
  seedRaw(w, [{ id: 'm1', type: 'impression', occurred_at: iso('2026-05-20') }]);
  w.AdEvents.consolidate_();
  seedRaw(w, [{ id: 'm2', type: 'impression', occurred_at: iso('2026-05-20', '16:00:00') }]);
  const report = w.AdEvents.purgeConsolidated_({ confirm: 'EXCLUIR_EVENTOS_CONSOLIDADOS' });
  assert.equal(report.deleted, 0);
  assert.equal(report.skipped_mismatch, 1);
  assert.equal(w.DB.readAll('AD_EVENTS').filter(r => r.type === 'impression').length, 2);
});
