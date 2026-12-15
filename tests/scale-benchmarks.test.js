const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function makeSyntheticSheet(headers, rowCount, rowFactory) {
  const data = new Array(rowCount + 1);
  data[0] = headers;
  for (let i = 1; i <= rowCount; i++) {
    data[i] = rowFactory(i);
  }
  let cellsRead = 0;
  let rangeCalls = 0;
  return {
    stats: () => ({ cellsRead, rangeCalls }),
    resetStats: () => { cellsRead = 0; rangeCalls = 0; },
    sheet: {
      getLastRow: () => data.length,
      getLastColumn: () => headers.length,
      getDataRange: () => {
        rangeCalls++;
        cellsRead += data.length * headers.length;
        return { getValues: () => data };
      },
      getRange: (row, col, numRows, numCols) => {
        rangeCalls++;
        cellsRead += numRows * numCols;
        return {
          setNumberFormat() {},
          setValues(matrix) {
            for (let r = 0; r < numRows; r++) {
              for (let c = 0; c < numCols; c++) {
                data[row - 1 + r][col - 1 + c] = matrix[r][c];
              }
            }
          },
          getValues: () => {
            const out = new Array(numRows);
            for (let r = 0; r < numRows; r++) {
              const src = data[row - 1 + r];
              const slice = new Array(numCols);
              for (let c = 0; c < numCols; c++) slice[c] = src[col - 1 + c];
              out[r] = slice;
            }
            return out;
          }
        };
      },
      deleteRow: row => { data.splice(row - 1, 1); }
    }
  };
}

test('synthetic scale benchmark across 100, 1000, 10000 and 50000 rows verifies column projection and indexed key efficiency', () => {
  const dbSrc = fs.readFileSync(path.join(__dirname, '..', 'Database.gs'), 'utf8');
  const sizes = [100, 1000, 10000, 50000];
  const metrics = [];

  for (const size of sizes) {
    let activeSheet = null;
    const context = {
      SpreadsheetApp: { getActiveSpreadsheet: () => ({ getId: () => 'syn', getSheetByName: () => activeSheet }) },
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty() {} }) },
      LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
      AppCache: { keys: { dbInit: () => 'db_init_v21', settings: () => 's' }, get: () => 'ok', put() {}, remove() {} },
      Utils: {
        getTimezone: () => 'America/Sao_Paulo',
        normalizeDateStr: v => String(v),
        normalizeTimeStr: v => String(v),
        throwError(m, c) { throw Object.assign(new Error(m), { code: c }); }
      },
      console
    };
    vm.createContext(context);
    vm.runInContext(dbSrc + '\nthis.DB = DB;', context);
    const headers = context.DB.SCHEMA.APPOINTMENTS; // 30 columns

    const syn = makeSyntheticSheet(headers, size, i => {
      const row = new Array(headers.length).fill('');
      row[0] = 'apt_' + i;
      row[1] = 'pro_' + (i % 25);
      row[4] = '2026-12-15';
      row[5] = '10:00';
      row[6] = '10:30';
      row[7] = 'scheduled';
      row[29] = i % 10 === 0 ? 'cmp_1' : '';
      return row;
    });
    activeSheet = syn.sheet;

    // Measure readByKey on tail record across 7 samples for median & P95
    const keySamples = [];
    let keyCells = 0;
    for (let s = 0; s < 7; s++) {
      syn.resetStats();
      const t0 = performance.now();
      const found = context.DB.readByKey('APPOINTMENTS', 'appointment_id', 'apt_' + size);
      keySamples.push(Number((performance.now() - t0).toFixed(2)));
      assert.equal(found.appointment_id, 'apt_' + size);
      keyCells = syn.stats().cellsRead;
    }
    keySamples.sort((a, b) => a - b);

    // Measure single-column projection readColumns(['ad_campaign_id']) vs full 30-column table
    syn.resetStats();
    const tCol0 = performance.now();
    const projected = context.DB.readColumns('APPOINTMENTS', ['ad_campaign_id']);
    const colMs = Number((performance.now() - tCol0).toFixed(2));
    const colCells = syn.stats().cellsRead;
    assert.equal(projected.length, size);

    const fullTableCells = (size + 1) * headers.length;
    metrics.push({
      rows: size,
      full_table_cells: fullTableCells,
      readByKey_cells: keyCells,
      readByKey_median_ms: percentile(keySamples, 50),
      readByKey_p95_ms: percentile(keySamples, 95),
      readColumns_1col_cells: colCells,
      readColumns_ms: colMs
    });

    if (size > 100) {
      // Indexed lookup reads 1 key column + 1 target row instead of all 30 columns!
      assert.equal(keyCells, size + headers.length);
      assert.ok(keyCells < fullTableCells / 20);
      // 1-column projection reads 1/30th of cells!
      assert.equal(colCells, size);
    }
  }

  console.info(JSON.stringify({ event: 'synthetic_scale_benchmark', results: metrics }));
});

test('DB.ensureInitialized uses lock-free fast-path when schema marker is already verified on cache eviction', () => {
  const dbSrc = fs.readFileSync(path.join(__dirname, '..', 'Database.gs'), 'utf8');
  let lockAttempts = 0;
  let rangeReads = 0;
  const props = {
    AUTH_HMAC_SECRET: 'sec1',
    AD_EVENT_SECRET: 'sec2',
    DB_SCHEMA_VERIFIED: 'db_init_v21:sheet_prod_1'
  };
  let cacheVal = null; // Simulate CacheService eviction!
  const context = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getId: () => 'sheet_prod_1',
        getSheetByName: () => ({
          getRange: () => { rangeReads++; return { getValues: () => [[]] }; }
        })
      })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { lockAttempts++; return true; }, releaseLock() {} }) },
    AppCache: {
      keys: { dbInit: () => 'db_init_v21', settings: () => 's' },
      get: () => cacheVal,
      put: (_k, v) => { cacheVal = v; }
    },
    Utils: { getTimezone: () => 'America/Sao_Paulo', throwError(m, c) { throw Object.assign(new Error(m), { code: c }); } },
    console
  };
  vm.createContext(context);
  vm.runInContext(dbSrc + '\nthis.DB = DB;', context);

  context.DB.ensureInitialized();
  assert.equal(lockAttempts, 0);
  assert.equal(rangeReads, 0);
  assert.equal(cacheVal, 'ok');

  // Force rebuild recreates missing sheets even when cacheVal === 'ok'
  const createdSheets = [];
  const fullCtx = {
    SpreadsheetApp: {
      flush() {},
      getActiveSpreadsheet: () => ({
        getId: () => 'sheet_prod_1',
        getSheetByName: name => createdSheets.includes(name) ? {
          getLastRow: () => 1,
          getLastColumn: () => 2,
          getMaxRows: () => 10,
          getMaxColumns: () => 50,
          insertColumnsAfter() {},
          insertRowsAfter() {},
          getDataRange: () => ({ getValues: () => [context.DB.SCHEMA[name]] }),
          getRange: () => ({ setNumberFormat() {}, setValues() {}, getValues: () => [context.DB.SCHEMA[name]] })
        } : null,
        insertSheet: name => {
          createdSheets.push(name);
          return {
            getMaxRows: () => 10,
            getMaxColumns: () => 50,
            insertColumnsAfter() {},
            insertRowsAfter() {},
            getLastRow: () => 1,
            setFrozenRows() {},
            getRange: () => ({ setNumberFormat() {}, setValues() {} })
          };
        }
      })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    AppCache: {
      keys: { dbInit: () => 'db_init_v21', settings: () => 's' },
      get: () => cacheVal,
      put: (_k, v) => { cacheVal = v; },
      remove: () => { cacheVal = null; },
      bumpPlatformVersion() {}
    },
    Utilities: { getUuid: () => 'uuid' },
    Utils: { getTimezone: () => 'America/Sao_Paulo', throwError(m, c) { throw Object.assign(new Error(m), { code: c }); } },
    console
  };
  vm.createContext(fullCtx);
  vm.runInContext(dbSrc + '\nthis.DB = DB;', fullCtx);

  const rebuilt = fullCtx.DB.rebuildSchema();
  assert.equal(rebuilt.rebuilt, true);
  assert.equal(createdSheets.length, Object.keys(fullCtx.DB.SCHEMA).length);
});
