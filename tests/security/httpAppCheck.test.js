'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyHttpAppCheck } = require('../../functions/src/infrastructure/auth/httpAppCheck');

test('serving HTTP handlers require valid attestation even with obsolete false flag', async () => {
  const options = { env: { K_SERVICE: 'test-service', REQUIRE_APP_CHECK_FOR_HTTP: 'false' }, appCheck: () => ({ verifyToken: async token => { if (token !== 'synthetic-valid') throw new Error('invalid'); } }) };
  assert.equal(await verifyHttpAppCheck({ headers: {} }, options), false);
  assert.equal(await verifyHttpAppCheck({ headers: { 'x-firebase-appcheck': 'invalid' } }, options), false);
  assert.equal(await verifyHttpAppCheck({ headers: { 'x-firebase-appcheck': 'synthetic-valid' } }, options), true);
});

test('isolated local handler does not contact an App Check provider', async () => {
  assert.equal(await verifyHttpAppCheck({ headers: {} }, { env: {}, appCheck: () => { throw new Error('External provider forbidden'); } }), true);
});

test('hosted admin requires a verified password, TOTP, fresh allowlist and revocation check without web App Check', async t => {
  const { admin } = require('../../functions/src/bootstrap/firebaseAdmin');
  const { verifyRequestAuthUid } = require('../../functions/src/infrastructure/auth/requestAuth');
  const original = process.env.K_SERVICE;
  process.env.K_SERVICE = 'synthetic-test';
  t.after(() => {
    if (original === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = original;
  });
  const firebase = { sign_in_second_factor: 'totp', sign_in_provider: 'password' };
  const claims = { uid: 'fixture-ops', email_verified: true, firebase };
  const headers = { origin: 'https://loch-lomond-travel-admin.web.app', authorization: 'Bearer fixture' };
  const req = { headers, body: { admin: true, email_verified: true, firebase } };
  let issued = claims;
  let approved = true;
  let checks = 0;
  const options = { adminAccess: async input => {
    checks++;
    assert.deepEqual(input, { authUid: claims.uid, claims, requireSecondFactor: true });
    return approved;
  } };
  const verify = t.mock.method(admin.auth(), 'verifyIdToken', async () => issued);
  t.mock.method(admin.appCheck(), 'verifyToken', async () => { throw new Error('invalid'); });
  assert.equal((await verifyRequestAuthUid(req)).success, false);
  for (const origin of [undefined, 'null', 'https://example.invalid', headers.origin + '.invalid', 'http://localhost:5173']) {
    assert.equal((await verifyRequestAuthUid({ headers: { ...headers, origin } }, options)).success, false);
  }
  for (const value of ['', 'invalid']) {
    assert.equal((await verifyRequestAuthUid({ headers: { ...headers, 'x-firebase-appcheck': value } }, options)).success, false);
  }
  assert.equal(verify.mock.callCount(), 0);
  for (const override of [{ email_verified: false }, { firebase: {} },
    { firebase: { ...firebase, sign_in_provider: 'anonymous' } },
    { firebase: { ...firebase, sign_in_second_factor: 'phone' } }]) {
    issued = { ...claims, ...override };
    assert.equal((await verifyRequestAuthUid(req, options)).success, false);
  }
  assert.equal(checks, 0);
  issued = claims;
  for (const origin of [headers.origin, 'https://loch-lomond-travel-admin.firebaseapp.com']) {
    const result = await verifyRequestAuthUid({ headers: { ...headers, origin } }, options);
    assert.equal(result.success, true);
    assert.equal(result.portalOnly, true);
  }
  approved = false;
  assert.equal((await verifyRequestAuthUid(req, options)).success, false);
  assert.equal(checks, 3);
  verify.mock.mockImplementationOnce(async () => { throw new Error('revoked'); });
  assert.equal((await verifyRequestAuthUid(req, options)).success, false);
  assert.equal(checks, 3);
  for (const call of verify.mock.calls) assert.deepEqual(call.arguments, ['fixture', true]);
});
