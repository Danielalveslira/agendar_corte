'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadAuthWorld } = require('./helpers/world');
const { mailbox } = require('./helpers/auth');

const PASSWORD = 'senhasegura123';
function payload(email, extra) {
  return Object.assign({ role: 'client', name: 'Maria Teste', email, phone: '(84) 99888-7766', birth_date: '1998-06-15',
    state: 'RN', city: 'Natal', ibge_city_code: '2408102', password: PASSWORD }, extra || {});
}
function lastMail() { return mailbox[mailbox.length - 1]; }
function codeIn(mail) { const m = /(\d{6})/.exec(mail.body); return m && m[1]; }
function expectCode(fn, code) { assert.throws(fn, err => err && err.code === code, 'expected ' + code); }
function createVerified(world, email) {
  world.context.Auth.register(payload(email));
  const code = codeIn(lastMail());
  return world.context.Auth.verifyEmail({ email, code });
}

test('register answers identically for new and existing e-mails and never reveals which is which (§3)', () => {
  const w = loadAuthWorld(); const { Auth, DB } = w.context;
  createVerified(w, 'dona@example.com');
  const usersBefore = DB.readAll('USERS').length;
  const mailsBefore = mailbox.length;

  const fresh = Auth.register(payload('nova@example.com'));
  const duplicate = Auth.register(payload('dona@example.com', { name: 'Outra Pessoa' }));
  assert.deepEqual(Object.keys(fresh).sort(), Object.keys(duplicate).sort());
  assert.equal(fresh.message, duplicate.message);
  assert.equal(fresh.verification_required, true);
  assert.equal(duplicate.verification_required, true);
  assert.equal(Object.prototype.hasOwnProperty.call(duplicate, 'authToken'), false);
  assert.equal(JSON.stringify(duplicate).includes('EMAIL_IN_USE'), false);
  assert.equal(DB.readAll('USERS').length, usersBefore + 1, 'only the new e-mail creates an account; duplicates stay blocked');

  const sent = mailbox.slice(mailsBefore);
  assert.equal(sent.length, 2);
  const forOwner = sent.find(m => m.to === 'dona@example.com');
  assert.equal(codeIn(forOwner), null, 'the existing owner is notified without any code');
  assert.ok(sent.find(m => m.to === 'nova@example.com' && codeIn(m)));
});

test('a mail failure produces the same generic answer and sends no distinguishable error', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  w.clock.mailFail = true;
  const r = Auth.register(payload('falha@example.com'));
  assert.equal(r.verification_required, true);
  assert.ok(w.clock.sleeps >= 1, 'timing is padded when no mail was sent');
});

test('verification: single-use, wrong code rejected, pending login redirected, cache loss does not matter (§7)', () => {
  const w = loadAuthWorld(); const { Auth, DB } = w.context;
  Auth.register(payload('ver@example.com'));
  const code = codeIn(lastMail());
  assert.match(code, /^\d{6}$/);
  w.cacheStore.clear(); // stateless code: survives cache loss

  assert.equal(Auth.login({ email: 'ver@example.com', password: PASSWORD }).verification_required, true);
  assert.equal(Auth.login({ email: 'ver@example.com', password: PASSWORD }).authToken, undefined);
  expectCode(() => Auth.verifyEmail({ email: 'ver@example.com', code: code === '000000' ? '000001' : '000000' }), 'INVALID_CODE');
  const ok = Auth.verifyEmail({ email: 'ver@example.com', code });
  assert.ok(ok.authToken);
  assert.equal(DB.readAll('USERS').find(u => u.email === 'ver@example.com').email_verified, 'verified');
  expectCode(() => Auth.verifyEmail({ email: 'ver@example.com', code }), 'INVALID_CODE'); // single use
  expectCode(() => Auth.verifyEmail({ email: 'ghost@example.com', code }), 'INVALID_CODE'); // same error for unknown e-mail
  assert.ok(Auth.login({ email: 'ver@example.com', password: PASSWORD }).authToken);
});

test('verification codes expire and re-registering a pending account invalidates the previous code', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  Auth.register(payload('exp@example.com'));
  const first = codeIn(lastMail());
  w.clock.offset += 20 * 60 * 1000;
  expectCode(() => Auth.verifyEmail({ email: 'exp@example.com', code: first }), 'INVALID_CODE');

  Auth.register(payload('exp@example.com', { password: 'outrasenha456' })); // retry replaces unverified credentials
  const second = codeIn(lastMail());
  assert.notEqual(second, first);
  expectCode(() => Auth.verifyEmail({ email: 'exp@example.com', code: first }), 'INVALID_CODE');
  assert.ok(Auth.verifyEmail({ email: 'exp@example.com', code: second }).authToken);
});

test('verification attempts are limited per e-mail and resend is generic and throttled', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  Auth.register(payload('lim@example.com'));
  for (let i = 0; i < 10; i++) expectCode(() => Auth.verifyEmail({ email: 'lim@example.com', code: '123456' }), 'INVALID_CODE');
  expectCode(() => Auth.verifyEmail({ email: 'lim@example.com', code: '123456' }), 'RATE_LIMIT');

  const known = Auth.resendVerification('lim@example.com');
  const unknown = Auth.resendVerification('naoexiste@example.com');
  assert.deepEqual(JSON.parse(JSON.stringify(known)), JSON.parse(JSON.stringify(unknown)));
  const before = mailbox.length;
  Auth.resendVerification('lim@example.com'); // within 60 s: silently throttled, same answer
  assert.equal(mailbox.length, before);
});

test('password recovery is generic, stateless and cannot be invalidated by a third party (§3, §4)', () => {
  const w = loadAuthWorld(); const { Auth, DB } = w.context;
  createVerified(w, 'rec@example.com');
  const known = Auth.requestPasswordReset('rec@example.com');
  const code = codeIn(lastMail());
  const unknown = Auth.requestPasswordReset('ninguem@example.com');
  assert.deepEqual(JSON.parse(JSON.stringify(known)), JSON.parse(JSON.stringify(unknown)));

  w.clock.mailFail = true; // a mail failure for an existing account is not surfaced either
  w.clock.offset += 3 * 60 * 1000;
  assert.equal(Auth.requestPasswordReset('rec@example.com').sent, true);
  w.clock.mailFail = false;

  // attacker keeps requesting new codes: the owner's first code still works
  for (let i = 0; i < 3; i++) Auth.requestPasswordReset('rec@example.com');
  const before = DB.readAll('USERS').find(u => u.email === 'rec@example.com');
  expectCode(() => Auth.confirmPasswordReset({ email: 'rec@example.com', code: '000000', newPassword: 'novasenha12345' }), 'INVALID_CODE');
  assert.equal(Auth.confirmPasswordReset({ email: 'rec@example.com', code, newPassword: 'novasenha12345' }).reset, true);
  const after = DB.readAll('USERS').find(u => u.email === 'rec@example.com');
  assert.notEqual(after.password_hash, before.password_hash);
  assert.notEqual(after.session_version, before.session_version, 'existing sessions are revoked');
  expectCode(() => Auth.confirmPasswordReset({ email: 'rec@example.com', code, newPassword: 'outrasenha9999' }), 'INVALID_CODE'); // single use
  assert.ok(Auth.login({ email: 'rec@example.com', password: 'novasenha12345' }).authToken);
});

test('password recovery brute force is bounded per e-mail', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  createVerified(w, 'bf@example.com');
  for (let i = 0; i < 10; i++) expectCode(() => Auth.confirmPasswordReset({ email: 'bf@example.com', code: '111111', newPassword: 'novasenha12345' }), 'INVALID_CODE');
  expectCode(() => Auth.confirmPasswordReset({ email: 'bf@example.com', code: '111111', newPassword: 'novasenha12345' }), 'RATE_LIMIT');
});

test('recovery proves mailbox ownership: a pending account becomes verified', () => {
  const w = loadAuthWorld(); const { Auth, DB } = w.context;
  Auth.register(payload('squat@example.com', { password: 'senhadoatacante1' })); // attacker pre-registers the victim's e-mail
  Auth.requestPasswordReset('squat@example.com');
  const code = codeIn(lastMail());
  Auth.confirmPasswordReset({ email: 'squat@example.com', code, newPassword: 'senhadavitima123' });
  assert.equal(DB.readAll('USERS').find(u => u.email === 'squat@example.com').email_verified, 'verified');
  expectCode(() => Auth.login({ email: 'squat@example.com', password: 'senhadoatacante1' }), 'INVALID_CREDENTIALS');
  assert.ok(Auth.login({ email: 'squat@example.com', password: 'senhadavitima123' }).authToken);
});

test('login throttle is progressive, identical for unknown e-mails, and third parties cannot lock the owner out (§4)', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  createVerified(w, 'dono@example.com');
  const session = Auth.login({ email: 'dono@example.com', password: PASSWORD });
  assert.ok(session.device, 'a signed trusted-device token is issued on successful login');

  for (let i = 0; i < 5; i++) expectCode(() => Auth.login({ email: 'dono@example.com', password: 'errada-' + i }), 'INVALID_CREDENTIALS');
  // from an unknown device even the right password waits (progressive delay, not a permanent lock)
  expectCode(() => Auth.login({ email: 'dono@example.com', password: PASSWORD }), 'RATE_LIMIT');
  // the owner's own browser (server-signed device token) is not affected by the attacker's failures
  assert.ok(Auth.login({ email: 'dono@example.com', password: PASSWORD, device: session.device }).authToken);
  // a forged / other-account token does not help
  expectCode(() => Auth.login({ email: 'dono@example.com', password: PASSWORD, device: session.device.slice(0, -2) + 'zz' }), 'RATE_LIMIT');
  // delay expires by itself
  w.clock.offset += 20 * 1000;
  assert.ok(Auth.login({ email: 'dono@example.com', password: PASSWORD }).authToken);

  // unknown e-mails are throttled exactly like known ones
  for (let i = 0; i < 5; i++) expectCode(() => Auth.login({ email: 'fantasma@example.com', password: 'x' + i }), 'INVALID_CREDENTIALS');
  expectCode(() => Auth.login({ email: 'fantasma@example.com', password: 'qualquercoisa' }), 'RATE_LIMIT');
});

test('login delay grows with failures but is capped (never a permanent lock)', () => {
  const w = loadAuthWorld(); const { Auth, Security } = w.context;
  createVerified(w, 'cap@example.com');
  for (let i = 0; i < 12; i++) { try { Auth.login({ email: 'cap@example.com', password: 'bad' + i }); } catch (_) {} }
  assert.equal(Security.loginIdentityBlocked('cap@example.com'), true);
  w.clock.offset += 16 * 60 * 1000; // beyond the 15 min cap (and the 10-minute window)
  assert.equal(Security.loginIdentityBlocked('cap@example.com'), false);
  assert.ok(Auth.login({ email: 'cap@example.com', password: PASSWORD }).authToken);
});

test('legacy SHA-256 hashes migrate to PBKDF2 until the cutoff and are rejected afterwards (§6)', () => {
  const w = loadAuthWorld(); const { Auth, DB, Password } = w.context;
  createVerified(w, 'velho@example.com');
  // plant a legacy hash computed by the legacy algorithm using the production routine
  const user = DB.readAll('USERS').find(u => u.email === 'velho@example.com');
  const salt = 'abcdef0123456789';
  const crypto = require('node:crypto');
  let d = crypto.createHash('sha256').update(salt + ':' + PASSWORD).digest();
  for (let i = 0; i < 1500; i++) d = crypto.createHash('sha256').update(d.toString('hex') + ':' + salt).digest();
  const legacyHash = salt + '$' + d.toString('hex');
  DB.updateRowByKey('USERS', 'user_id', user.user_id, { password_hash: legacyHash });
  assert.equal(Auth.legacyHashStatus().remaining_legacy_hashes, 1);
  assert.equal(Auth.legacyHashStatus().accepted_now, true);

  const res = Auth.login({ email: 'velho@example.com', password: PASSWORD });
  assert.ok(res.authToken);
  const migrated = DB.readAll('USERS').find(u => u.email === 'velho@example.com').password_hash;
  assert.match(migrated, /^pbkdf2-sha256\$600000\$/);
  assert.equal(Auth.legacyHashStatus().remaining_legacy_hashes, 0);

  // after the cutoff the legacy algorithm is refused and recovery is the only path
  const user2 = DB.readAll('USERS').find(u => u.email === 'velho@example.com');
  DB.updateRowByKey('USERS', 'user_id', user2.user_id, { password_hash: legacyHash });
  w.clock.offset += 400 * 24 * 3600 * 1000; // past 2027-03-31
  assert.equal(Auth.legacyHashStatus().accepted_now, false);
  expectCode(() => Auth.login({ email: 'velho@example.com', password: PASSWORD, device: '' }), 'INVALID_CREDENTIALS');
  Auth.requestPasswordReset('velho@example.com');
  Auth.confirmPasswordReset({ email: 'velho@example.com', code: codeIn(lastMail()), newPassword: 'senhanova12345' });
  assert.match(DB.readAll('USERS').find(u => u.email === 'velho@example.com').password_hash, /^pbkdf2-sha256\$600000\$/);
  assert.ok(Auth.login({ email: 'velho@example.com', password: 'senhanova12345' }).authToken);
  assert.ok(Password); // PBKDF2 stays the only writer of password hashes
});

test('the cutoff can be overridden by a script property and the 600k iterations are untouched', () => {
  const w = loadAuthWorld();
  w.propsStore.LEGACY_HASH_CUTOFF = '2020-01-01';
  assert.equal(w.context.Auth.legacyHashStatus().accepted_now, false);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'Password.gs'), 'utf8'), /const ROUNDS = 600000;/);
  assert.equal(/legacyHash_\(/.test(fs.readFileSync(path.join(__dirname, '..', 'Users.gs'), 'utf8')), false);
});

test('rate limits are isolated per scope: exhausting chat/AI never consumes auth capacity (§5)', () => {
  const w = loadAuthWorld(); const { Security } = w.context;
  // drain the platform pool of the chat scope (hourly ceiling = ceil(2500/8))
  let blocked = 0;
  for (let i = 0; i < 400; i++) { try { Security.limit('chat', 'anon-' + i, 25, 60, 2500); } catch (e) { if (e.code === 'RATE_LIMIT') blocked++; } }
  assert.ok(blocked > 0, 'the global pool of chat is bounded');
  // essential scopes keep their own, untouched pool
  Security.limit('login_ok', 'user-1', 30, 3600);
  Security.limit('register', 'alguem@example.com', 3, 600, 240);
  Security.limit('verify', 'k', 10, 900, 400);
  // the pool recovers on the next hour instead of staying closed for the whole day
  w.clock.offset += 61 * 60 * 1000;
  Security.limit('chat', 'anon-new', 25, 60, 2500);
});

test('per-identity limits are enforced per user / anonymous session and survive cache loss for persistent scopes', () => {
  const w = loadAuthWorld(); const { Security } = w.context;
  for (let i = 0; i < 3; i++) Security.limit('register', 'a@example.com', 3, 600, 240);
  w.cacheStore.clear();
  expectCode(() => Security.limit('register', 'a@example.com', 3, 600, 240), 'RATE_LIMIT');
  Security.limit('register', 'b@example.com', 3, 600, 240); // another identity is unaffected

  Security.limit('lookup', 'sess-1', 2, 60, 1500); Security.limit('lookup', 'sess-1', 2, 60, 1500);
  expectCode(() => Security.limit('lookup', 'sess-1', 2, 60, 1500), 'RATE_LIMIT');
  Security.limit('lookup', 'sess-2', 2, 60, 1500);
});

test('optional scopes are lock-free; only persistent and cost scopes take ScriptLock (contention reduction)', () => {
  const w = loadAuthWorld(); const { Security } = w.context;
  w.clock.locks = 0;
  for (let i = 0; i < 20; i++) Security.limit('cep', 'u' + i, 10, 60, 1500);
  assert.equal(w.clock.locks, 0);
  Security.limit('register', 'x@example.com', 3, 600, 240);
  assert.equal(w.clock.locks, 1);
});

test('hourly pools are cleaned by the properties retention routine', () => {
  const w = loadAuthWorld(); const { Security } = w.context;
  const old = Math.floor(Date.now() / 3600000) - 5;
  w.propsStore['rateh_register_' + old] = '3';
  w.propsStore['rateh_register_' + Math.floor(Date.now() / 3600000)] = '1';
  Security.cleanupExpiredProperties(false);
  assert.equal(w.propsStore['rateh_register_' + old], undefined);
  assert.equal(w.propsStore['rateh_register_' + Math.floor(Date.now() / 3600000)], '1');
});

test('client wiring: verification screen, resend action and trusted-device storage exist', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('ComponentsAccount.html'), /data-mode="verify"/);   // telas de cadastro/recuperação/confirmação ficam no módulo "account"
  assert.match(read('ComponentsAccount.html'), /data-action="resend-verify"/);
  assert.match(read('Scripts.html'), /mode === 'verify'/);
  assert.match(read('ClientServices.html'), /agenda_corte_devices/);
  assert.match(read('Code.gs'), /function apiVerifyEmail/);
  assert.match(read('Code.gs'), /function apiResendVerification/);
});
