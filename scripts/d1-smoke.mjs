import assert from 'node:assert/strict';

const origin = process.env.D1_LOCAL_ORIGIN || 'http://127.0.0.1:8791';
const sessionResponse = await fetch(`${origin}/api/v1/session`);
assert.equal(sessionResponse.status, 200);
const session = await sessionResponse.json();
const csrf = session.data.csrfToken;
const cookie = sessionResponse.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');

async function rpc(operation) {
  const response = await fetch(`${origin}/api/v1/rpc/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: cookie },
    body: JSON.stringify({ args: [] })
  });
  return { status: response.status, body: await response.json() };
}

const features = await rpc('apiGetEngagementFeatures');
assert.equal(features.status, 200);
assert.deepEqual(features.body.data, { waitlist: false, loyalty: false });

const unavailable = await rpc('apiGetPlatformRevisions');
assert.equal(unavailable.status, 501);
assert.equal(unavailable.body.error.code, 'NOT_IMPLEMENTED');

const boot = await fetch(`${origin}/api/v1/bootstrap`);
assert.equal(boot.status, 503);
console.log('D1 local: operação ligada ao roteador e bloqueio de fallback verificados.');
