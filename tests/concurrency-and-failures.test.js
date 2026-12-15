const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

test('Auth session revocation blocks logged-out token and AdminAuth denies access without second factor', () => {
  const props = { AUTH_HMAC_SECRET: 'test-hmac-secret-key-123456', SUPERADMIN_USER_ID: 'usr_sa', SUPERADMIN_TOTP_SECRET: 'JBSWY3DPEHPK3PXP' };
  const auditCalls = [];
  const users = [{
    user_id: 'usr_sa',
    name: 'Admin',
    email: 'admin@example.com',
    role: 'professional',
    platform_role: 'superadmin',
    status: 'active',
    session_version: '1',
    password_hash: ''
  }];
  const context = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => props[k] || null,
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: k => { delete props[k]; },
        getProperties: () => ({ ...props })
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    AdminAudit: { record: (...args) => auditCalls.push(args) },
    AppCache: { get: () => null, put() {}, remove() {}, invalidateUserProfile() {}, keys: { recoveryRate: k => k, recoveryCode: k => k } },
    Users: {
      findById: id => users.find(u => u.user_id === id) || null,
      findByEmail: em => users.find(u => u.email === em) || null,
      toOwnerView: u => ({ user_id: u.user_id, role: u.role }),
      toClientView: u => ({ user_id: u.user_id, role: u.role })
    },
    Security: {
      digest: v => crypto.createHash('sha256').update(String(v)).digest('hex'),
      limit() {},
      loginFlooded: () => false,
      loginIdentityBlocked: () => false,
      noteLoginFailure() {},
      ensurePropertyCapacity: () => ({ allowed: true })
    },
    Validation: { validateEmail: e => String(e).trim().toLowerCase() },
    Utilities: {
      Charset: { UTF_8: 'UTF_8' },
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      MacAlgorithm: { HMAC_SHA_256: 'HMAC_SHA_256', HMAC_SHA_1: 'HMAC_SHA_1' },
      computeHmacSignature: (_alg, value, key) => Array.from(crypto.createHmac('sha256', Buffer.from(String(key))).update(Buffer.from(String(value))).digest()),
      computeHmacSha256Signature: (value, key) => Array.from(crypto.createHmac('sha256', Buffer.from(String(key))).update(Buffer.from(String(value))).digest()),
      computeDigest: (_alg, value) => Array.from(crypto.createHash('sha256').update(String(value)).digest()),
      base64EncodeWebSafe: str => Buffer.from(String(str), 'utf8').toString('base64url'),
      base64DecodeWebSafe: b64 => Array.from(Buffer.from(String(b64), 'base64url')),
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes).toString('utf8') }),
      getUuid: () => crypto.randomUUID()
    },
    Utils: {
      bytesToHex: bytes => Buffer.from(bytes.map(b => (b < 0 ? b + 256 : b))).toString('hex'),
      constantTimeEquals: (a, b) => String(a) === String(b),
      generateId: p => p + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12),
      throwError(m, c) { throw Object.assign(new Error(m), { code: c, isAppError: true }); }
    },
    Password: { hash: p => 'pbkdf2-sha256$600000$aa$' + p, verify: (p, h) => h.endsWith('$' + p) },
    Date, Number, String, Object, JSON, Array, Math, console
  };
  users[0].password_hash = 'pbkdf2-sha256$600000$aa$StrongPass123!';
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'Auth.gs'), 'utf8') + '\n' +
    fs.readFileSync(path.join(__dirname, '..', 'AdminAuth.gs'), 'utf8') +
    '\nthis.Auth = Auth; this.AdminAuth = AdminAuth;',
    context
  );

  const session = context.Auth.login({ email: 'admin@example.com', password: 'StrongPass123!' });
  assert.ok(session.authToken);
  assert.equal(context.Auth.requireAuth(session.authToken).user_id, 'usr_sa');

  // Superadmin without valid 2FA TOTP or adminToken -> denied!
  assert.throws(() => context.AdminAuth.login(session.authToken, '000000'), err => err.code === 'INVALID_SECOND_FACTOR');
  assert.equal(auditCalls.some(call => call[0] === 'admin_login_failed' && call[1] === 'usr_sa' && call[6] === 'error'), true, 'a falha do segundo fator é auditada');
  assert.throws(() => context.AdminAuth.requireAdmin(session.authToken, ''), err => err.code === 'ADMIN_SESSION_EXPIRED');

  // Revoke session via logout -> immediately blocked!
  context.Auth.logout(session.authToken);
  assert.throws(() => context.Auth.requireAuth(session.authToken), err => err.code === 'UNAUTHORIZED');
});

test('Reviews.save and Payments.record are idempotent on exact replay and reject modification or overwrite', () => {
  const reviews = [];
  const payments = [];
  const appointment = {
    appointment_id: 'apt_done',
    user_id: 'pro_1',
    client_user_id: 'cli_1',
    status: 'completed',
    service_name: 'Corte',
    appointment_date: '2026-12-10',
    created_at: '2026-12-09T10:00:00'
  };
  const context = {
    DB: {
      readByKey: (table, key, val) => {
        if (table === 'APPOINTMENTS' && val === 'apt_done') return appointment;
        if (table === 'REVIEWS') return reviews.find(r => r[key] === val) || null;
        return null;
      },
      readAll: table => (table === 'PAYMENTS' ? payments : table === 'REVIEWS' ? reviews : [appointment]),
      appendRows: (table, rows) => {
        if (table === 'REVIEWS') reviews.push(...rows);
        if (table === 'PAYMENTS') payments.push(...rows);
      }
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { flush() {} },
    Auth: {
      requireAuth: () => ({ user_id: 'cli_1', role: 'client', status: 'active' }),
      requireProfessional: () => ({ user_id: 'pro_1', role: 'professional', status: 'active' })
    },
    Security: { limit() {}, audit() {} },
    Reputation: { invalidate() {}, summary: () => ({ count: 1, average: 5 }), reviewAverage: () => 5 },
    AppCache: { bumpAnalyticsVersion() {} },
    Validation: {
      sanitizeText: s => String(s || '').trim(),
      validateServicePrice: v => Number(v).toFixed(2),
      validateDateStr: d => d,
      requireString: s => String(s)
    },
    Utils: {
      nowIso: () => '2026-12-11T11:00:00',
      todayStr: () => '2026-12-11',
      generateId: p => p + '_1',
      throwError(m, c) { throw Object.assign(new Error(m), { code: c }); }
    },
    Number, String, Object, Array, Map, console
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'Reviews.gs'), 'utf8') + '\n' +
    fs.readFileSync(path.join(__dirname, '..', 'Payments.gs'), 'utf8') +
    '\nthis.Reviews = Reviews; this.Payments = Payments;',
    context
  );

  const scores = { technical: 5, expectation: 5, service: 5, environment: 5, hygiene: 5, punctuality: 5, value: 5 };
  const r1 = context.Reviews.save('tok', 'apt_done', { scores, comment: 'Excelente!', comment_public_opt_in: true });
  assert.equal(r1.replayed, false);
  assert.equal(reviews.length, 1);

  // Identical replay -> idempotent, no duplicate row
  const r2 = context.Reviews.save('tok', 'apt_done', { scores, comment: 'Excelente!', comment_public_opt_in: true });
  assert.equal(r2.replayed, true);
  assert.equal(reviews.length, 1);

  // Modified review -> ALREADY_REVIEWED
  assert.throws(
    () => context.Reviews.save('tok', 'apt_done', { scores: { ...scores, value: 4 }, comment: 'Mudei', comment_public_opt_in: true }),
    err => err.code === 'ALREADY_REVIEWED'
  );

  // Payment record + idempotent replay + overwrite rejection
  const p1 = context.Payments.record('pro_tok', { appointment_id: 'apt_done', amount: '50.00', method: 'pix', date: '2026-12-10' });
  assert.equal(p1.id, 'pay_1');
  assert.equal(payments.length, 1);

  const p2 = context.Payments.record('pro_tok', { appointment_id: 'apt_done', amount: '50.00', method: 'pix', date: '2026-12-10' });
  assert.equal(p2.id, 'pay_1');
  assert.equal(payments.length, 1);

  assert.throws(
    () => context.Payments.record('pro_tok', { appointment_id: 'apt_done', amount: '60.00', method: 'card', date: '2026-12-10' }),
    err => err.code === 'PAYMENT_EXISTS'
  );
});

test('PropertiesService priority shedding, oversized cache tolerance, duplicate key delete protection, and simultaneous profile edit conflict', () => {
  // 1. Storage pressure shedding: >=90% critical sheds Priority 5/6 while allowing Priority 1/3
  const bigValue = 'x'.repeat(470000); // ~91.8% of 512KB quota
  const store = { ESSENTIAL_BLOB: bigValue, AD_SEEN_99999999_abcd: '["id1"]' };
  const secCtx = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => store[k] || null,
        setProperty: (k, v) => { store[k] = String(v); },
        deleteProperty: k => { delete store[k]; },
        getProperties: () => ({ ...store })
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    AppCache: { get: () => null, put() {} },
    Utilities: { computeDigest: () => [1], DigestAlgorithm: {}, Charset: {} },
    Utils: { bytesToHex: () => '01', throwError(m, c) { throw Object.assign(new Error(m), { code: c }); } },
    Date, Math, Number, String, Object, JSON, console
  };
  vm.createContext(secCtx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Security.gs'), 'utf8') + '\nthis.Security = Security;', secCtx);

  assert.equal(secCtx.Security.ensurePropertyCapacity(6).allowed, false); // Ads shed
  assert.equal(secCtx.Security.ensurePropertyCapacity(5).allowed, false); // AI metrics shed
  assert.equal(secCtx.Security.ensurePropertyCapacity(1).allowed, true);  // Auth always allowed!
  assert.equal(secCtx.Security.ensurePropertyCapacity(3).allowed, true);  // Bookings always allowed!

  // 2. Oversized cache object (>95KB) does not throw and increments oversized_skips
  const cacheMap = new Map();
  const cacheCtx = {
    CacheService: { getScriptCache: () => ({ get: k => cacheMap.get(k) || null, put: (k, v) => cacheMap.set(k, v), remove() {}, removeAll() {} }) },
    Utilities: { getUuid: () => 'u1', newBlob: s => ({ getBytes: () => Buffer.from(s) }) }
  };
  vm.createContext(cacheCtx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Cache.gs'), 'utf8') + '\nthis.AppCache = AppCache;', cacheCtx);
  cacheCtx.AppCache.put('huge_key', { payload: 'a'.repeat(100000) }, 60);
  assert.equal(cacheCtx.AppCache.get('huge_key'), null);
  assert.equal(cacheCtx.AppCache.stats().oversized_skips, 1);

  // 3. Duplicate key in DB.deleteRowByKey throws CONFLICT without deleting ambiguous rows
  let deleted = false;
  const dupRows = [['id', 'user_id'], ['dup_1', 'u1'], ['dup_1', 'u2']];
  const dbCtx = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: () => ({
          getLastRow: () => dupRows.length,
          getDataRange: () => ({ getValues: () => dupRows }),
          deleteRow: () => { deleted = true; }
        })
      })
    },
    AppCache: { keys: { settings: () => 's' }, remove() {} },
    Utils: { getTimezone: () => 'America/Sao_Paulo', throwError(m, c) { throw Object.assign(new Error(m), { code: c }); } },
    console
  };
  vm.createContext(dbCtx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Database.gs'), 'utf8') + '\nthis.DB = DB;', dbCtx);
  assert.throws(() => dbCtx.DB.deleteRowByKey('SCHEDULE_EXCEPTIONS', 'id', 'dup_1'), err => err.code === 'CONFLICT');
  assert.equal(deleted, false);

  // 4. Simultaneous profile edit rejects stale profile_version with PROFILE_CONFLICT
  const proUser = { user_id: 'pro_1', role: 'professional', status: 'active', profile_version: 'ver_current', name: 'Barbearia' };
  const profCtx = {
    Auth: { requireProfessional: () => proUser },
    Security: { limit() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utils: { throwError(m, c) { throw Object.assign(new Error(m), { code: c }); } },
    Array
  };
  vm.createContext(profCtx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'ProfileService.gs'), 'utf8') + '\nthis.ProfileService = ProfileService;', profCtx);
  assert.throws(
    () => profCtx.ProfileService.save('tok', { profile_version: 'ver_stale', name: 'Outro Nome' }),
    err => err.code === 'PROFILE_CONFLICT'
  );
});
