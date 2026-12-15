const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('moderation resumes after audit write failure without duplicate history or audit', () => {
  const tables = {
    REVIEWS: [{id: 'rev_1', user_id: 'usr_pro', comment: 'Bom serviço',
      comment_status: 'private', review_status: 'active', comment_public_opt_in: 'true'}],
    REVIEW_CHANGES: [], ADMIN_OPERATIONS: [], ADMIN_AUDIT: []
  };
  let failAudit = true;
  const db = {
    readByKey(table, key, value) {
      return tables[table].find(row => row[key] === value) || null;
    },
    readColumns(table, fields) {
      return tables[table].map(row => Object.fromEntries(fields.map(field => [field, row[field]])));
    },
    readAll(table) { return tables[table].map(row => ({...row})); },
    appendRows(table, rows) { tables[table].push(...rows.map(row => ({...row}))); },
    updateRowByKey(table, key, value, patch) {
      const row = tables[table].find(item => item[key] === value);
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
    Reputation: {invalidate() {}},
    AppCache: {bumpPlatformVersion() {}},
    Security: {},
    Utils: {nowIso: () => '2026-12-10T10:00:00', throwError(message, code) {
      const error = new Error(message);
      error.code = code;
      throw error;
    }},
    Validation: {sanitizeText: value => String(value).slice(0, 500)},
    console
  };
  vm.createContext(context);
  const source = fs.readFileSync(path.join(__dirname, '..', 'Reviews.gs'), 'utf8');
  vm.runInContext(source + '\nthis.ReviewsUnderTest = Reviews;', context);
  const args = ['token', 'admin', '1234567890abcdef', 'rev_1', 'publish_comment', ''];

  assert.throws(() => context.ReviewsUnderTest.moderate(...args), /AUDIT_WRITE_UNKNOWN/);
  assert.equal(tables.REVIEWS[0].comment_status, 'public');
  assert.equal(tables.ADMIN_OPERATIONS[0].status, 'pending');
  const result = context.ReviewsUnderTest.moderate(...args);
  assert.equal(result.action, 'publish_comment');
  assert.equal(tables.ADMIN_OPERATIONS[0].status, 'committed');
  assert.equal(tables.REVIEW_CHANGES.length, 1);
  assert.equal(tables.ADMIN_AUDIT.length, 1);
  context.ReviewsUnderTest.moderate(...args);
  assert.equal(tables.REVIEW_CHANGES.length, 1);
  assert.equal(tables.ADMIN_AUDIT.length, 1);
});
