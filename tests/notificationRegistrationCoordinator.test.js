const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

require('@babel/register')({
  extensions: ['.js', '.jsx'],
  presets: ['babel-preset-expo'],
  ignore: [/node_modules/],
  cache: false,
});

const originalLoad = Module._load;
const originalSetTimeout = global.setTimeout;
const originalClearTimeout = global.clearTimeout;

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((next, fail) => { resolve = next; reject = fail; });
  return { promise, reject, resolve };
};

const flush = async (turns = 12) => {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
};

const clearCoordinator = () => {
  delete require.cache[require.resolve('../services/notifications/notificationRegistrationCoordinator')];
};

const buildCoordinator = ({
  permission = { state: 'granted', granted: true, canAskAgain: true },
  token = 'ExponentPushToken[canonical-expo-token]',
  storageValues = {},
  permissionPromise = null,
  reconcilePromise = null,
  reconcileImpl = null,
  now = () => 1_000,
} = {}) => {
  const reconciliations = [];
  const storageWrites = [];
  const storageRemovals = [];
  const subscriptions = {};
  const appStateListeners = [];
  const timers = [];
  let registrationCalls = 0;
  let channelsCalls = 0;

  global.setTimeout = (callback, delay) => {
    const timer = { callback, delay, cleared: false };
    timers.push(timer);
    return timer;
  };
  global.clearTimeout = (timer) => { if (timer) timer.cleared = true; };

  Module._load = function mocked(request, parent, isMain) {
    if (request === '@react-native-async-storage/async-storage') {
      return {
        __esModule: true,
        default: {
          getItem: async (key) => storageValues[key] || null,
          setItem: async (key, value) => { storageValues[key] = value; storageWrites.push({ key, value }); },
          removeItem: async (key) => { delete storageValues[key]; storageRemovals.push(key); },
        },
      };
    }
    if (request === 'expo-notifications') {
      return {
        addPushTokenListener: (handler) => {
          subscriptions.token = { handler, removed: false };
          return { remove: () => { subscriptions.token.removed = true; } };
        },
      };
    }
    if (request === 'expo-constants') return { __esModule: true, default: { expoConfig: { version: '1.2.3' } } };
    if (request === 'react-native') {
      return {
        Platform: { OS: 'ios' },
        AppState: {
          addEventListener: (_event, handler) => {
            const subscription = { handler, removed: false };
            appStateListeners.push(subscription);
            return { remove: () => { subscription.removed = true; } };
          },
        },
      };
    }
    if (request.endsWith('/loggerService')) {
      return { __esModule: true, default: { warn: () => {} } };
    }
    if (request.endsWith('/notificationRegistrationService')) {
      return {
        initializeNotificationChannels: async () => { channelsCalls += 1; },
        primeNotificationPermissions: async () => (permissionPromise ? permissionPromise.promise : { success: true, data: permission }),
        registerForPushNotificationsAsync: async () => {
          registrationCalls += 1;
          return token;
        },
      };
    }
    if (request.endsWith('/notificationDeviceApiService')) {
      return {
        reconcileNotificationDevice: async (input) => {
          reconciliations.push(input);
          if (reconcileImpl) return reconcileImpl(input, reconciliations.length);
          return reconcilePromise ? reconcilePromise.promise : { success: true };
        },
      };
    }
    return originalLoad(request, parent, isMain);
  };

  clearCoordinator();
  const { createNotificationRegistrationCoordinator } = require('../services/notifications/notificationRegistrationCoordinator');
  let registrationRevision = 0;
  const coordinator = createNotificationRegistrationCoordinator({
    now,
    allocateRevision: async () => {
      registrationRevision += 1;
      return registrationRevision;
    },
  });
  return {
    coordinator,
    reconciliations,
    storageWrites,
    storageRemovals,
    subscriptions,
    appStateListeners,
    timers,
    getRegistrationCalls: () => registrationCalls,
    getChannelsCalls: () => channelsCalls,
  };
};

const activeState = (overrides = {}) => ({
  authUid: 'auth-1', sessionId: 'sess-1', sessionRevision: 1, isConnected: true, operationalEligible: true, tourId: 'TOUR_1', ...overrides,
});

test.afterEach(() => {
  Module._load = originalLoad;
  global.setTimeout = originalSetTimeout;
  global.clearTimeout = originalClearTimeout;
  clearCoordinator();
});

test('coalesces overlapping reconciliation requests into one Expo registration and server call', async () => {
  const gate = deferred();
  const harness = buildCoordinator({ reconcilePromise: gate });
  const first = harness.coordinator.start(activeState());
  await flush();
  const second = harness.coordinator.reconcile('manual');
  assert.equal(harness.getRegistrationCalls(), 1);
  assert.equal(harness.reconciliations.length, 1);
  gate.resolve({ success: true });
  await first;
  await second;
  assert.equal(harness.getChannelsCalls(), 1);
});

test('binds operational eligibility to the exact app session and a monotonic registration revision', async () => {
  const harness = buildCoordinator();
  await harness.coordinator.start(activeState({ sessionId: 'sess-exact', sessionRevision: 7 }));
  await harness.coordinator.reconcile('manual');

  assert.deepEqual(harness.reconciliations.map((entry) => ({
    appSessionId: entry.appSessionId,
    appSessionRevision: entry.appSessionRevision,
    operationalEligible: entry.operationalEligible,
    registrationRevision: entry.registrationRevision,
    tourId: entry.tourId,
  })), [
    { appSessionId: 'sess-exact', appSessionRevision: 7, operationalEligible: true, registrationRevision: 1, tourId: 'TOUR_1' },
    { appSessionId: 'sess-exact', appSessionRevision: 7, operationalEligible: true, registrationRevision: 2, tourId: 'TOUR_1' },
  ]);
});

test('signed-in unassigned driver supplies exact ownership without operational eligibility', async () => {
  const harness = buildCoordinator();
  await harness.coordinator.start(activeState({ operationalEligible: false, tourId: null }));
  assert.equal(harness.reconciliations[0].appSessionId, 'sess-1');
  assert.equal(harness.reconciliations[0].appSessionRevision, 1);
  assert.equal(harness.reconciliations[0].operationalEligible, false);
  await harness.coordinator.update(activeState({ sessionId: null, sessionRevision: null, operationalEligible: false, tourId: null }));
  assert.equal(harness.reconciliations[1].appSessionId, undefined);
});

test('foreground activation and reconnect reconcile the current authenticated device', async () => {
  const harness = buildCoordinator();
  await harness.coordinator.start(activeState({ isConnected: false }));
  assert.equal(harness.reconciliations.length, 0);
  await harness.coordinator.update(activeState());
  harness.appStateListeners[0].handler('active');
  await flush();
  assert.equal(harness.reconciliations.length, 2);
  assert.equal(harness.reconciliations.every((entry) => entry.pushToken === 'ExponentPushToken[canonical-expo-token]'), true);
});

test('native token rotation causes an Expo-token reconcile and never persists the native listener token', async () => {
  const harness = buildCoordinator();
  await harness.coordinator.start(activeState());
  harness.subscriptions.token.handler({ data: 'native-apns-token-must-not-be-persisted' });
  await flush();
  assert.equal(harness.reconciliations.length, 2);
  assert.equal(harness.reconciliations[1].pushToken, 'ExponentPushToken[canonical-expo-token]');
  assert.equal(JSON.stringify(harness.reconciliations).includes('native-apns-token-must-not-be-persisted'), false);
});

test('repeated iOS callbacks for the same native token do not create a registration loop', async () => {
  const harness = buildCoordinator({ reconcileImpl: async () => {
    harness.subscriptions.token.handler({ type: 'ios', data: 'same-native-token' });
    return { success: true };
  } });
  await harness.coordinator.start(activeState());
  assert.equal(harness.reconciliations.length, 2);
  for (let i = 0; i < 20; i += 1) harness.subscriptions.token.handler({ type: 'ios', data: 'same-native-token' });
  await harness.coordinator.update(activeState());
  await flush();
  assert.equal(harness.reconciliations.length, 2);
  harness.subscriptions.token.handler({ type: 'ios', data: 'rotated-native-token' });
  await flush();
  assert.ok(harness.reconciliations.length <= 4);
});

test('persists a bounded durable retry after temporary Expo-token failure and replays it', async () => {
  const harness = buildCoordinator({ token: null });
  const result = await harness.coordinator.start(activeState());
  assert.equal(result.success, false);
  assert.equal(harness.storageWrites.length, 1);
  assert.match(harness.storageWrites[0].key, /notification-registration-retry/);
  assert.equal(harness.timers[0].delay, 60_000);
  harness.timers[0].callback();
  await flush();
  assert.equal(harness.getRegistrationCalls(), 2);
});

test('durably retries publishing blocked permission without prompting or requesting a token', async () => {
  const harness = buildCoordinator({
    permission: { state: 'blocked', granted: false, canAskAgain: false },
    reconcileImpl: async () => { throw new Error('offline'); },
  });
  const result = await harness.coordinator.start(activeState());

  assert.equal(result.success, false);
  assert.equal(harness.getRegistrationCalls(), 0);
  assert.equal(harness.reconciliations[0].pushToken, null);
  assert.equal(harness.storageWrites.length, 1);
  assert.match(harness.storageWrites[0].key, /notification-registration-retry:v2:auth-1:sess-1/);
});

test('a failed permission lookup leaves the working registration intact and recovers a malformed checkpoint', async () => {
  const permission = deferred();
  const harness = buildCoordinator({
    permissionPromise: permission,
    storageValues: { '@LLT:notification-registration-retry:v2:auth-1:sess-1': '{corrupt' },
  });
  const pending = harness.coordinator.start(activeState());
  permission.resolve({ success: false, error: 'unavailable' });
  assert.equal((await pending).success, false);
  assert.equal(harness.reconciliations.length, 0);
  assert.equal(harness.getRegistrationCalls(), 0);
  assert.equal(JSON.parse(harness.storageWrites[0].value).attempt, 1);
  assert.equal(harness.timers[0].delay, 60_000);
});

test('a foreground event during registration rechecks permissions and never carries cached consent', async () => {
  const gate = deferred();
  const permission = { state: 'granted', granted: true };
  const harness = buildCoordinator({ permission, reconcilePromise: gate });
  const pending = harness.coordinator.start(activeState({ marketingPreferences: { day_trips: true } }));
  await flush();
  permission.state = 'blocked'; permission.granted = false;
  harness.appStateListeners[0].handler('active');
  gate.resolve({ success: true });
  await pending;
  assert.equal(harness.reconciliations.length, 2);
  assert.equal(harness.reconciliations[1].pushToken, null);
  assert.equal(harness.reconciliations[1].permissionState, 'blocked');
  assert.ok(harness.reconciliations.every(input => !Object.hasOwn(input, 'marketingPreferences')));
});

test('a pending operational registration retries but a server-side revocation stops retries', async () => {
  const harness = buildCoordinator({ reconcileImpl: async (_input, attempt) => {
    if (attempt === 1) return { success: true, device: { operationalEligible: false } };
    throw Object.assign(new Error('revoked'), { code: 'DEVICE_REVOKED' });
  } });
  assert.equal((await harness.coordinator.start(activeState())).success, false);
  assert.equal(harness.timers.length, 1);
  assert.equal((await harness.coordinator.reconcile()).reason, 'DEVICE_REVOKED');
  assert.equal(harness.timers[0].cleared, true);
});

test('ignores stale permission work and immediately reconciles the replacement session', async () => {
  const permissionGate = deferred();
  const harness = buildCoordinator({ permissionPromise: permissionGate });
  const first = harness.coordinator.start(activeState({ authUid: 'old-user', sessionId: 'old-session' }));
  await flush();
  const second = harness.coordinator.update(activeState({
    authUid: 'new-user', sessionId: 'new-session', tourId: 'NEW_TOUR',
  }));
  permissionGate.resolve({ success: true, data: { state: 'granted', granted: true, canAskAgain: true } });
  const firstResult = await first;
  await second;
  assert.equal(firstResult.success, true);
  assert.equal(harness.reconciliations.length, 1);
  assert.equal(harness.reconciliations[0].tourId, 'NEW_TOUR');
});

test('stop removes native and foreground listeners and prevents restored retry from using a cleared session', async () => {
  const harness = buildCoordinator({
    storageValues: { '@LLT:notification-registration-retry:v2:auth-1:sess-1': JSON.stringify({ attempt: 2, availableAtMs: 2_000 }) },
  });
  await harness.coordinator.start(activeState());
  await flush();
  const restoredTimer = harness.timers.find((timer) => timer.delay === 1_000);
  assert.ok(restoredTimer);
  harness.coordinator.stop();
  assert.equal(harness.subscriptions.token.removed, true);
  assert.equal(harness.appStateListeners[0].removed, true);
  assert.equal(restoredTimer.cleared, true);
  restoredTimer.callback();
  await flush();
  assert.equal(harness.reconciliations.length, 1);
});

test('a stopped coordinator cannot publish retry state after its server request fails late', async () => {
  const gate = deferred();
  const harness = buildCoordinator({ reconcilePromise: gate });
  const pending = harness.coordinator.start(activeState());
  await flush();
  assert.equal(harness.reconciliations.length, 1);

  harness.coordinator.stop();
  gate.reject(new Error('late network failure'));
  const result = await pending;
  await flush();

  assert.deepEqual(result, { skipped: true, reason: 'stale' });
  assert.equal(harness.storageWrites.length, 0);
  assert.equal(harness.timers.filter((timer) => !timer.cleared).length, 0);
});

test('an in-flight old session reconcile is followed by the replacement logout state', async () => {
  const firstGate = deferred();
  const harness = buildCoordinator({
    reconcileImpl: async (_input, callCount) => callCount === 1 ? firstGate.promise : { success: true },
  });
  const first = harness.coordinator.start(activeState());
  await flush();
  const replacement = harness.coordinator.update(activeState({
    sessionId: null,
    sessionRevision: null,
    tourId: null,
    operationalEligible: false,
  }));
  firstGate.resolve({ success: true });
  await first;
  await replacement;

  assert.equal(harness.reconciliations.length, 2);
  assert.equal(harness.reconciliations[0].operationalEligible, true);
  assert.equal(harness.reconciliations[1].operationalEligible, false);
  assert.equal('appSessionId' in harness.reconciliations[1], false);
  assert.ok(harness.reconciliations[1].registrationRevision > harness.reconciliations[0].registrationRevision);
});

test('logout awaits the session-bound notification disable before completing local purge', async () => {
  const gate = deferred();
  const deviceInputs = [];
  Module._load = function mocked(request, parent, isMain) {
    if (request.endsWith('/notificationDeviceApiService')) {
      return {
        endNotificationDeviceSession: async (input) => {
          deviceInputs.push(input);
          return gate.promise;
        },
      };
    }
    return originalLoad(request, parent, isMain);
  };
  delete require.cache[require.resolve('../src/app/session/logoutRunners')];
  const { runHandleLogout } = require('../src/app/session/logoutRunners');
  let purged = false;
  let completed = false;
  const session = {
    sessionId: 'sess_v1_0123456789abcdef0123456789abcdef',
    sessionRevision: 9,
    tourId: 'TOUR_1',
  };
  const pending = runHandleLogout({
    appSession: session,
    appSessionService: {
      endSession: async () => ({ success: true }),
      completeEnd: async () => { completed = true; },
    },
    auth: { currentUser: { uid: 'auth-1' } },
    bookingData: null,
    currentDriverLifecycleScope: null,
    logger: { warn: () => {} },
    logoutContextRef: { current: null },
    purgeLocalSession: async () => { purged = true; return { success: true }; },
    setAppSession: () => {},
    setLogoutStatus: () => {},
    tourData: null,
    user: { uid: 'auth-1' },
  });
  await flush();

  assert.equal(purged, false);
  assert.deepEqual(deviceInputs, [{
    appSessionId: session.sessionId,
    appSessionRevision: 9,
    tourId: 'TOUR_1',
  }]);
  gate.resolve({ success: true });
  await pending;
  assert.equal(purged, true);
  assert.equal(completed, true);
});

test('notification HTTP client retries only transient lock conflicts with the same mutation revision', async () => {
  const modulePath = require.resolve('../services/notifications/notificationDeviceApiService');
  delete require.cache[modulePath];
  const oldProject = process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
  process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = 'demo-notification-test';
  Module._load = function mocked(request, parent, isMain) {
    if (request === '../../firebase') return { auth: { currentUser: { uid: 'fixture-phone', getIdToken: async () => 'test-token' } }, getCurrentAppCheckToken: async () => 'fixture-appcheck' };
    return originalLoad(request, parent, isMain);
  };
  try {
    const { updateNotificationPreferences } = require(modulePath);
    const bodies = []; const delays = [];
    const result = await updateNotificationPreferences({ registrationRevision: 42 }, {
      wait: async (ms) => delays.push(ms),
      fetchFn: async (_url, options) => {
        bodies.push(options.body);
        return bodies.length < 3
          ? { ok: false, status: 409, json: async () => ({ reason: 'DEVICE_UPDATE_IN_PROGRESS' }) }
          : { ok: true, status: 200, json: async () => ({ success: true }) };
      },
    });
    assert.equal(result.success, true);
    assert.deepEqual(delays, [200, 400]);
    assert.equal(new Set(bodies).size, 1);
    let calls = 0;
    await assert.rejects(updateNotificationPreferences({ registrationRevision: 43 }, {
      wait: async () => {}, fetchFn: async () => {
        calls += 1; return { ok: false, status: 409, json: async () => ({ reason: 'DEVICE_UPDATE_IN_PROGRESS' }) };
      },
    }), { code: 'DEVICE_UPDATE_IN_PROGRESS' });
    assert.equal(calls, 5);
    calls = 0;
    await assert.rejects(updateNotificationPreferences({ registrationRevision: 44 }, {
      fetchFn: async () => { calls += 1; return { ok: false, status: 403, json: async () => ({ reason: 'NOT_AUTHORIZED' }) }; },
    }), { code: 'NOT_AUTHORIZED' });
    assert.equal(calls, 1);
    for (const payload of [null, {}, { success: true, ignored: true, reason: 'STALE_APP_SESSION' },
      { success: true, ignored: true, reason: 'STALE_DEVICE_MUTATION' }]) {
      await assert.rejects(updateNotificationPreferences({ registrationRevision: 45 }, {
        fetchFn: async () => ({ ok: true, status: 200, json: async () => payload }),
      }), { code: payload?.reason || 'HTTP_200' });
    }
    await assert.rejects(updateNotificationPreferences({}, { expectedAuthUid: 'previous-phone' }), { code: 'IDENTITY_CHANGED' });
    const replay = await updateNotificationPreferences({ registrationRevision: 46 }, {
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({
        success: true, ignored: true, reason: 'ALREADY_APPLIED',
      }) }),
    });
    assert.equal(replay.success, true);
  } finally {
    delete require.cache[modulePath];
    if (oldProject === undefined) delete process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
    else process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = oldProject;
  }
});
