const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('deleteRowByKey uses targeted lookup on >100 rows, re-verifies key, and blocks stale or unauthorized deletes', () => {
  const rows = [['id', 'user_id', 'name']];
  for (let i = 1; i <= 120; i++) {
    rows.push(['k_' + i, 'u_' + (i % 2), 'Name ' + i]);
  }
  const calls = [];
  let deletedRow = null;
  let simulateShift = false;
  const sheet = {
    getLastRow: () => rows.length,
    getRange: (r, c, numRows, numCols) => {
      calls.push({ r, c, numRows, numCols });
      return {
        getValues: () => {
          if (numCols === 1 && numRows > 1) {
            return rows.slice(1).map(row => [row[c - 1]]);
          }
          if (simulateShift && r === 111) {
            return [['k_other', 'u_1', 'Shifted']];
          }
          return [rows[r - 1].slice(c - 1, c - 1 + numCols)];
        }
      };
    },
    deleteRow: r => { deletedRow = r; }
  };
  const context = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => sheet }) },
    AppCache: { keys: { settings: () => 'settings' }, remove() {} },
    Utils: {
      getTimezone: () => 'America/Sao_Paulo',
      throwError(msg, code) { throw Object.assign(new Error(msg), { code }); }
    },
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Database.gs'), 'utf8') + '\nthis.DB = DB;', context);

  // Override SCHEMA for custom test sheet
  context.DB.SCHEMA.TEST_ITEMS = ['id', 'user_id', 'name'];

  // Stale position check: if re-read row key no longer matches, must return false and NOT delete
  simulateShift = true;
  assert.equal(context.DB.deleteRowByKey('TEST_ITEMS', 'id', 'k_110'), false);
  assert.equal(deletedRow, null);

  // Wrong owner check: must throw FORBIDDEN and NOT delete
  simulateShift = false;
  assert.throws(() => context.DB.deleteRowByKey('TEST_ITEMS', 'id', 'k_110', 'wrong_owner'), err => err.code === 'FORBIDDEN');
  assert.equal(deletedRow, null);

  // Valid targeted delete: succeeds without full-sheet getDataRange
  assert.equal(context.DB.deleteRowByKey('TEST_ITEMS', 'id', 'k_110', 'u_0'), true);
  assert.equal(deletedRow, 111);
});

test('read endpoints in Code.gs enable readOnly memoization', () => {
  const codeSrc = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
  const calls = [];
  const context = {
    DB: {
      ensureInitialized() {},
      withReadMemo: fn => fn(),
      readCount: () => 0,
      writeCount: () => 0,
      readColumns: () => []
    },
    Appointments: {
      getMyActiveAppointment: () => ({ id: 'apt_1' }),
      getByConfirmationToken: () => ({ status: 'scheduled' })
    },
    TvBoard: { dashboard: () => ({ version: 'v' }) },
    Rules: { services: () => [] },
    Utils: { getTimezone: () => 'America/Sao_Paulo', todayStr: () => '2026-12-11', nowTimeStr: () => '10:00', buildPublicUrl: s => 'https://x/' + s, generateId: p => p + '_1' },
    Utilities: { getUuid: () => '1234567890abcdef' },
    console
  };
  vm.createContext(context);
  // Spy on executeApi_ by wrapping after loading Code.gs
  vm.runInContext(codeSrc + `
    const origExec = executeApi_;
    executeApi_ = function(handler, readOnly, op) {
      this.__calls.push({ op, readOnly: !!readOnly });
      return origExec(handler, readOnly, op);
    };
    this.__calls = [];
    this.apiGetMyActiveAppointment = apiGetMyActiveAppointment;
    this.apiGetTvDashboardData = apiGetTvDashboardData;
  `, context);
  context.__calls = calls;

  context.apiGetMyActiveAppointment('tok');
  context.apiGetTvDashboardData('pro', 'tvkey', '');

  assert.deepEqual(calls.map(c => [c.op, c.readOnly]), [
    ['apiGetMyActiveAppointment', true],
    ['apiGetTvDashboardData', true]
  ]);
});
