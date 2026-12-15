'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadAuthWorld } = require('./helpers/world');

// §34: db_init_v24 appends USERS.email_verified (db_init_v26 later appends USERS.tv_config_json; the simulated previous structure lacks both). Validated here on an in-memory copy of the previous structure
// (no real sheet is touched). It must be idempotent, preserve rows and never classify existing data.
function downgradeToV23(world) {
  const users = world.sheets.USERS._data;
  const idx = users[0].indexOf('email_verified');
  assert.ok(idx > 0, 'v24 header exists in the fresh schema');
  assert.equal(users[0][idx + 1], 'tv_config_json', 'v26 column follows v24 in the fresh schema');
  users.forEach(row => { row.splice(idx, 2); }); // remove email_verified and tv_config_json (the newest columns)
  world.cacheStore.clear();
  delete world.propsStore.DB_SCHEMA_VERIFIED;
}

test('db_init_v24 migration appends email_verified, keeps legacy rows untouched and is idempotent', () => {
  const w = loadAuthWorld(); const { DB, Auth, Users } = w.context;
  const legacyRow = {
    user_id: 'usr_legacy', name: 'Cliente Antigo', email: 'antigo@example.com', phone: '+5584999990000',
    password_hash: 'pbkdf2-sha256$600000$00112233445566778899aabbccddeeff$' + w.context.Security.digest('pw:senhaantiga123'),
    status: 'active', role: 'client', created_at: '2024-01-01T00:00:00.000Z', updated_at: '2024-01-01T00:00:00.000Z'
  };
  DB.appendRows('USERS', [legacyRow]);
  downgradeToV23(w);
  const before = JSON.stringify(w.sheets.USERS._data.slice(1));
  const colsBefore = w.sheets.USERS._data[0].length;

  DB.ensureInitialized(true);
  const headers = w.sheets.USERS._data[0];
  assert.equal(headers.length, colsBefore + 2);
  assert.equal(headers[headers.length - 2], 'email_verified');
  assert.equal(headers[headers.length - 1], 'tv_config_json');
  const afterFirst = JSON.stringify(w.sheets.USERS._data);

  for (let i = 0; i < 3; i++) DB.ensureInitialized(true);
  assert.equal(JSON.stringify(w.sheets.USERS._data), afterFirst, 'repeated migration changes nothing');

  const rows = w.sheets.USERS._data.slice(1);
  assert.equal(rows.length, 1);
  const stripped = JSON.stringify(rows.map(r => r.slice(0, colsBefore)));
  assert.equal(stripped, before, 'existing cell values are preserved byte for byte');
  const verifiedCol = headers.indexOf('email_verified');
  assert.equal(rows[0][verifiedCol] === '' || rows[0][verifiedCol] === undefined, true, 'legacy accounts are not classified');

  // legacy (unclassified) accounts keep logging in without verification
  w.context.Password.hash = pw => 'pbkdf2-sha256$600000$00112233445566778899aabbccddeeff$' + w.context.Security.digest('pw:' + pw);
  const session = Auth.login({ email: 'antigo@example.com', password: 'senhaantiga123' });
  assert.ok(session.authToken);
  assert.equal(Users.findByEmail('antigo@example.com').email_verified || '', '');
});

test('the migration never touches services (no audience classification of legacy services)', () => {
  const w = loadAuthWorld(); const { DB } = w.context;
  DB.appendRows('SERVICES', [{ service_id: 'srv_1', user_id: 'usr_x', name: 'Corte', price: '40', duration_minutes: '30', active: 'true' }]);
  const snapshot = JSON.stringify(w.sheets.SERVICES._data);
  downgradeToV23(w);
  DB.ensureInitialized(true);
  const headers = w.sheets.SERVICES._data[0];
  const audienceCol = headers.indexOf('audience');
  const row = w.sheets.SERVICES._data[1];
  assert.ok(audienceCol >= 0);
  assert.equal(row[audienceCol] === '' || row[audienceCol] === undefined, true);
  assert.equal(JSON.stringify(w.sheets.SERVICES._data), snapshot);
});
