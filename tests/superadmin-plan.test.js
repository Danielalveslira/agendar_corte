const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('plan creation resumes after audit failure and rejects operation reuse', () => {
  const tables = {AD_PLANS: [], ADMIN_OPERATIONS: [], ADMIN_AUDIT: []};
  let failAudit = true;
  let revisions = 0;
  const db = {
    readByKey(table, key, value) {
      return tables[table].find(row => row[key] === value) || null;
    },
    readAll(table) { return tables[table].map(row => ({...row})); },
    appendRows(table, rows) { tables[table].push(...rows.map(row => ({...row}))); },
    updateRowByKey(table, key, value, patch) {
      const row = this.readByKey(table, key, value);
      if (!row) return null;
      Object.assign(row, patch);
      return {...row};
    }
  };
  const context = {
    DB: db,
    AdminAuth: {requireAdmin: () => ({user_id: 'usr_admin'})},
    AdminAudit: {record(action, actor, target, before, after, reason, result, operationId) {
      tables.ADMIN_AUDIT.push({action, actor, target, operation_id: operationId});
      if (failAudit) {
        failAudit = false;
        throw new Error('AUDIT_WRITE_UNKNOWN');
      }
    }},
    LockService: {getScriptLock: () => ({tryLock: () => true, releaseLock() {}})},
    SpreadsheetApp: {flush() {}},
    AppCache: {bumpPlatformVersion() { revisions++; }},
    Users: {findById: () => null},
    Security: {limit() {}},
    Validation: {
      requireString: value => String(value),
      sanitizeText: value => String(value).slice(0, 500)
    },
    Utils: {
      nowIso: () => '2026-12-10T10:00:00',
      throwError(message, code) { throw Object.assign(new Error(message), {code}); }
    },
    console
  };
  vm.createContext(context);
  const root = path.join(__dirname, '..');
  vm.runInContext(fs.readFileSync(path.join(root, 'PlatformCommerce.gs'), 'utf8') +
    '\nthis.PlatformCommerceUnderTest = PlatformCommerce;', context);
  vm.runInContext(fs.readFileSync(path.join(root, 'Advertising.gs'), 'utf8') +
    '\nthis.AdvertisingUnderTest = Advertising;', context);

  const operationId = '1234567890abcdef';
  const plan = {name: 'Destaque semanal', duration_days: 7, price_cents: 1999,
    max_active: 1, spaces: 'assistant', enabled: true};
  const save = input => context.AdvertisingUnderTest.savePlan('token', 'admin', operationId, input);

  assert.throws(() => save(plan), /AUDIT_WRITE_UNKNOWN/);
  assert.equal(tables.AD_PLANS.length, 1);
  assert.equal(tables.ADMIN_OPERATIONS[0].status, 'pending');
  assert.ok(revisions > 0, 'a versão pública deve mudar após a persistência, mesmo sem auditoria');

  const recovered = save(plan);
  assert.equal(recovered.id, 'adplan_' + operationId);
  assert.equal(tables.AD_PLANS.length, 1);
  assert.equal(tables.ADMIN_AUDIT.length, 1);
  assert.equal(tables.ADMIN_OPERATIONS[0].status, 'committed');

  save(plan);
  assert.equal(tables.AD_PLANS.length, 1);
  assert.throws(() => save({...plan, price_cents: 2999}), error => error.code === 'REQUEST_USED');
});
