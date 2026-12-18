import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, newToken, tokenHash } from '../worker/d1/crypto.mjs';

test('PBKDF2 uses a per-password salt and rejects the wrong password', async () => {
  const first = await hashPassword('correct horse battery staple');
  const second = await hashPassword('correct horse battery staple');
  assert.notEqual(first, second);
  assert.match(first, /^pbkdf2-sha256\$600000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.equal(await verifyPassword('correct horse battery staple', first), true);
  assert.equal(await verifyPassword('wrong password', first), false);
});

test('session token digest does not store the bearer token', async () => {
  const token = newToken();
  assert.equal(token.length, 64);
  assert.notEqual(await tokenHash(token), token);
  assert.equal(await tokenHash(token), await tokenHash(token));
});
