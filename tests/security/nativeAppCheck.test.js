'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { checkNativeAppCheckConfig } = require('../../scripts/security/checkNativeAppCheckConfig');

test('native build configuration binds project and exact platform app identity', () => {
  const env = { EAS_BUILD_PLATFORM: 'android', EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'demo-llt' };
  const config = { project_info: { project_id: 'demo-llt' }, client: [{ client_info: { mobilesdk_app_id: '1:123:android:abc', android_client_info: { package_name: 'com.lochlomondtravel.tourapp' } } }] };
  assert.equal(checkNativeAppCheckConfig({ env, read: () => JSON.stringify(config) }).checked, true);
  config.project_info.project_id = 'wrong';
  assert.throws(() => checkNativeAppCheckConfig({ env, read: () => JSON.stringify(config) }), /does not match/);
  assert.throws(() => checkNativeAppCheckConfig({ env, read: () => { throw new Error('missing'); } }), /missing/);
});

test('native attestation never installs debug provider or bypass and precedes Firebase services', () => {
  const native = fs.readFileSync('services/appCheckProvider.native.js', 'utf8');
  assert.match(native, /appAttestWithDeviceCheckFallback/);
  assert.match(native, /playIntegrity/);
  assert.doesNotMatch(native, /debugToken|provider: ['"]debug['"]/);
  const firebase = fs.readFileSync('firebase.js', 'utf8');
  assert.ok(firebase.indexOf('initializeFirebaseAppCheck(app.') < firebase.indexOf('db = firebase.firestore()'));
});

test('token expiry parser rejects expired and malformed provider output without logging tokens', async () => {
  const source = fs.readFileSync('services/appCheckToken.js', 'utf8');
  const { tokenWithExpiry } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const jwt = exp => `header.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.signature`;
  assert.equal(tokenWithExpiry(jwt(100), 1000).expireTimeMillis, 100000);
  assert.throws(() => tokenWithExpiry(jwt(1), 2000), /EXPIRED/);
  assert.throws(() => tokenWithExpiry('bad', 1000), /INVALID/);
  assert.throws(() => tokenWithExpiry(jwt('100'), 1000), /EXPIRED/);
  assert.throws(() => tokenWithExpiry(jwt(Number.MAX_SAFE_INTEGER), 1000), /EXPIRED/);
});

test('native expiry decoding works without browser globals and accepts UTF-8 claims', async () => {
  const source = fs.readFileSync('services/appCheckToken.js', 'utf8');
  const vm = require('node:vm');
  const context = vm.createContext({});
  vm.runInContext(`${source.replaceAll('export const ', 'const ')}\nthis.parse = tokenWithExpiry;`, context);
  assert.equal(vm.runInContext('typeof atob', context), 'undefined');
  assert.equal(vm.runInContext('typeof Buffer', context), 'undefined');
  assert.equal(vm.runInContext('typeof TextDecoder', context), 'undefined');
  const token = `header.${Buffer.from(JSON.stringify({ exp: 100, label: 'Loch Lomond \u2013 \u00c9cosse \ud83d\ude8c' })).toString('base64url')}.signature`;
  assert.equal(context.parse(token, 1000).expireTimeMillis, 100000);
  assert.equal(context.parse(token, 1000).token, token);
  for (const payload of ['A', '!!!!', 'eyJleHAiOjEwMH0=', Buffer.from([0xc3, 0x28]).toString('base64url')]) {
    assert.throws(() => context.parse(`header.${payload}.signature`, 1000), /APP_CHECK_TOKEN_INVALID/);
  }
  assert.throws(() => context.parse(`header.${'A'.repeat(16384)}.signature`, 1000), /APP_CHECK_TOKEN_INVALID/);
});

test('LLT iOS release binds the real app ID, plist, native plugins and production entitlement', () => {
  const env = {
    EAS_BUILD_PLATFORM: 'ios', EAS_BUILD_PROFILE: 'testflight', GOOGLE_SERVICES_PLIST: '/secret/ios.plist',
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'loch-lomond-travel', EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '500767842880',
    EXPO_PUBLIC_FIREBASE_APP_ID: '1:500767842880:web:b27b5630eed50e6ea4f5a5',
  };
  const values = {
    BUNDLE_ID: 'com.lochlomondtravel.tourapp', PROJECT_ID: 'loch-lomond-travel',
    GOOGLE_APP_ID: '1:500767842880:ios:eaedd7a6ee4c6ca0a4f5a5', GCM_SENDER_ID: '500767842880', API_KEY: 'fixture',
  };
  const plist = changes => Object.entries({ ...values, ...changes })
    .map(([k, v]) => `<key>${k}</key>\n<string>${v}</string>`).join('\n');
  const verify = (changes = {}, app, overrides = {}) => checkNativeAppCheckConfig({
    env: { ...env, ...overrides }, app, read: path => {
      assert.equal(path, env.GOOGLE_SERVICES_PLIST);
      return plist(changes);
    },
  });
  assert.equal(verify().checked, true);
  for (const field of Object.keys(values)) assert.throws(() => verify({ [field]: '' }), /configuration/);
  assert.throws(() => verify({ GOOGLE_APP_ID: '1:500767842880:ios:deadbeef' }), /registered/);
  assert.throws(() => verify({}, undefined, { EXPO_PUBLIC_FIREBASE_APP_ID: '1:123:web:abc' }), /registered/);
  const { prepareIosFirebase } = require('../../scripts/release/prepareIosFirebase');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'llt-ios-config-'));
  const file = path.join(dir, 'GoogleService-Info.plist');
  const stage = encoded => prepareIosFirebase({ ...env, LLT_IOS_FIREBASE_PLIST_BASE64: encoded }, dir);
  try {
    assert.throws(() => stage(), /Missing/);
    assert.throws(() => stage('%%%'), /encoding/);
    assert.throws(() => stage(Buffer.from(plist({ PROJECT_ID: 'other' })).toString('base64')), /configuration/);
    assert.equal(fs.existsSync(file), false);
    const encoded = Buffer.from(plist()).toString('base64');
    stage(encoded);
    assert.equal(fs.readFileSync(file, 'utf8'), plist());
    assert.throws(() => stage(encoded), /EEXIST/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const change of [
    app => { app.ios.entitlements = {}; },
    app => { app.ios.bundleIdentifier = 'com.example'; },
    app => { app.plugins = app.plugins.filter(p => p !== '@react-native-firebase/app-check'); },
  ]) {
    const app = structuredClone(require('../../app.config').expo);
    change(app);
    assert.throws(() => verify({}, app), /App Attest/);
  }
});

test('release runners prepare the iOS plist before Expo accesses local entitlements', () => {
  for (const name of ['eas-testflight', 'eas-build', 'eas-update']) {
    const workflow = fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8');
    const stage = workflow.indexOf('run: node scripts/release/prepareIosFirebase.js');
    assert.ok(stage > 0 && stage < workflow.indexOf('run: npm run sync:eas-env:production'));
    const step = workflow.slice(workflow.lastIndexOf('- name:', stage), stage);
    assert.ok(step.includes('secrets.LLT_IOS_FIREBASE_PLIST_BASE64'));
    if (name === 'eas-build') assert.ok(step.includes("inputs.platform != 'android'"));
    if (name === 'eas-testflight') assert.ok(step.includes('!inputs.eas_build_id'));
  }
});

const readerFactory = async () => {
  const source = fs.readFileSync('services/appCheckToken.js', 'utf8');
  return (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).createAppleTokenReader;
};
const issued = iat => ({ token: `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ iat, exp: iat + 3600 })).toString('base64url')}.signature` });

test('iOS reuses fresh tokens and renews stale native cache once at the JS refresh deadline', async () => {
  const create = await readerFactory();
  let time = 10000;
  const calls = [];
  const read = create(async force => {
    calls.push(force);
    return issued(force ? time : 10000);
  }, { now: () => time * 1000 });
  const provider = new (require('firebase/app-check').CustomProvider)({ getToken: read });
  const initial = await provider.getToken();
  assert.equal(initial.issuedAtTimeMillis, 10000000);
  time += 2100;
  const [a, b] = await Promise.all([provider.getToken(), provider.getToken()]);
  assert.deepEqual(calls, [false, false, true]);
  assert.notEqual(initial.token, a.token);
  assert.deepEqual(a, b);
  assert.equal(a.expireTimeMillis, (time + 3600) * 1000);
});

test('iOS limits cold-start retries to pending configuration and recovers after failed refresh', async () => {
  const create = await readerFactory();
  const waits = [];
  const opts = { now: () => 13000000, wait: async ms => waits.push(ms) };
  let reply = Object.assign(new Error('starting'), { code: 'appCheck/provider-not-ready' });
  const calls = [];
  const read = create(async force => {
    calls.push(force);
    if (reply instanceof Error) throw reply;
    return reply;
  }, opts);
  await assert.rejects(read(), /starting/);
  assert.deepEqual(waits, [100, 300]);
  reply = new Error('offline');
  await assert.rejects(read(), /offline/);
  assert.equal(calls.length, 4);
  reply = issued(10000);
  await assert.rejects(read(), /NOT_RENEWED/);
  assert.deepEqual(calls.slice(4), [false, true]);
  reply = issued(100);
  await assert.rejects(read(), /EXPIRED/);
  reply = issued(13000);
  assert.equal((await read()).token, reply.token);
});
