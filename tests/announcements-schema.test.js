'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackendWorld } = require('./helpers/backend-world');

const NEW_SHEETS = ['ANNOUNCEMENTS', 'ANNOUNCEMENT_TARGETS', 'ANNOUNCEMENT_READS'];
const arr = value => Array.from(value);
const snapshot = world => JSON.stringify(Object.keys(world.sheets).sort().map(name => [name, world.sheets[name]._data]));
// Puts the workbook back in its pre-v25 shape (no announcement sheets, no verified marker) without touching any other sheet.
function downgrade(world) {
  NEW_SHEETS.forEach(name => { delete world.sheets[name]; });
  world.cacheStore.clear();
  delete world.propsStore.DB_SCHEMA_VERIFIED;
}

test('C12 the v25 migration creates only the three announcement sheets, preserves every other sheet and is idempotent', () => {
  const world = createBackendWorld();
  world.addPro('pro_keep');
  const others = () => JSON.stringify(Object.keys(world.sheets).filter(n => !NEW_SHEETS.includes(n)).sort().map(n => [n, world.sheets[n]._data]));
  const before = others();
  downgrade(world);
  world.w.DB.ensureInitialized(true);
  for (const name of NEW_SHEETS) {
    assert.deepEqual(arr(world.sheets[name]._data[0]), arr(world.w.DB.SCHEMA[name]), name + ' headers');
    assert.equal(world.sheets[name]._data.length, 1, name + ' starts empty');
  }
  assert.equal(others(), before, 'existing sheets are untouched byte for byte');
  const afterFirst = snapshot(world);
  for (let i = 0; i < 3; i++) world.w.DB.ensureInitialized(true);
  assert.equal(snapshot(world), afterFirst, 'consecutive runs are a no-op (no duplicated headers or rows)');
  assert.equal(world.w.DB.verifySchemaIntegrity().valid, true);
  assert.equal(world.w.AppCache.keys.dbInit(), 'db_init_v27', 'the init version was bumped so deployed workbooks re-verify');
});

test('C12 existing announcement data, extra columns and column order survive re-initialization', () => {
  const world = createBackendWorld();
  const { DB } = world.w;
  DB.appendRows('ANNOUNCEMENTS', [{ id: 'ann_keep_00000001', title: 'Mantido', summary: 's', type: 'informative', audience_type: 'all', status: 'published',
    starts_at: '2026-12-14T09:00:00', ends_at: '2026-12-20T09:00:00', published_at: '2026-12-14T09:00:00', body: 'corpo' }]);
  DB.appendRows('ANNOUNCEMENT_READS', [{ id: 'r1', announcement_id: 'ann_keep_00000001', user_id: 'pro_a', read_at: '2026-12-14T10:00:00' }]);
  // a column added by hand to the right of the managed ones, with data
  const sheet = world.sheets.ANNOUNCEMENTS;
  sheet._data[0].push('nota_manual');
  sheet._data[1].push('anotação do operador');
  const before = JSON.stringify(sheet._data);
  world.cacheStore.clear();
  delete world.propsStore.DB_SCHEMA_VERIFIED;
  DB.ensureInitialized(true);
  DB.ensureInitialized(true);
  assert.equal(JSON.stringify(sheet._data), before, 'extra column and row data intact');
  assert.equal(world.sheets.ANNOUNCEMENT_READS._data.length, 2);
  assert.equal(DB.readAll('ANNOUNCEMENTS')[0].nota_manual, 'anotação do operador');
  assert.equal(DB.verifySchemaIntegrity().valid, true, 'an extra column is not an integrity issue');
});

test('C12 a partially created sheet is completed without losing its rows; a foreign header is refused', () => {
  const world = createBackendWorld();
  const { DB } = world.w;
  const sheet = world.sheets.ANNOUNCEMENT_TARGETS;
  DB.appendRows('ANNOUNCEMENT_TARGETS', [{ id: 'ann_x__pro_a', announcement_id: 'ann_x', user_id: 'pro_a', created_at: '2026-12-14T10:00:00' }]);
  // simulate an interrupted earlier run that wrote only the first two header cells
  sheet._data[0] = sheet._data[0].slice(0, 2);
  world.cacheStore.clear();
  delete world.propsStore.DB_SCHEMA_VERIFIED;
  DB.ensureInitialized(true);
  assert.deepEqual(arr(sheet._data[0]), arr(DB.SCHEMA.ANNOUNCEMENT_TARGETS));
  assert.equal(DB.readAll('ANNOUNCEMENT_TARGETS')[0].user_id, 'pro_a');
  sheet._data[0][1] = 'something_else';
  world.cacheStore.clear();
  delete world.propsStore.DB_SCHEMA_VERIFIED;
  assert.throws(() => DB.ensureInitialized(true), /Cabeçalho incompatível: ANNOUNCEMENT_TARGETS/, 'existing mismatching headers are never overwritten');
});

test('announcement schema keeps the long body as the last column and normalizes recipients and reads', () => {
  const { DB } = createBackendWorld().w;
  const arr = value => Array.from(value);
  const headers = DB.SCHEMA.ANNOUNCEMENTS;
  assert.equal(headers[headers.length - 1], 'body');
  for (const column of ['id', 'title', 'type', 'audience_type', 'status', 'starts_at', 'ends_at', 'cta_label', 'cta_url', 'created_by', 'created_at',
    'updated_at', 'published_at', 'closed_at', 'supersedes_id']) assert.ok(headers.includes(column), column);
  assert.ok(!headers.includes('target_ids_json'), 'recipients are never an unbounded JSON cell');
  assert.deepEqual(arr(DB.SCHEMA.ANNOUNCEMENT_TARGETS), ['id', 'announcement_id', 'user_id', 'created_at']);
  assert.deepEqual(arr(DB.SCHEMA.ANNOUNCEMENT_READS), ['id', 'announcement_id', 'user_id', 'read_at']);
});
