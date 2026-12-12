const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

require('@babel/register')({
  extensions: ['.js', '.jsx'],
  presets: ['babel-preset-expo'],
  ignore: [/node_modules/],
  cache: false,
});

const originalLoad = Module._load;
const originalFetch = global.fetch;
const originalFirebaseProjectId = process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
const clearNotificationServiceCache = () => {
  delete require.cache[require.resolve('../services/notificationService')];
  const notificationModulesRoot = `${path.sep}services${path.sep}notifications${path.sep}`;
  Object.keys(require.cache).forEach((cacheKey) => {
    if (cacheKey.includes(notificationModulesRoot)) delete require.cache[cacheKey];
  });
};
const memoryStorage = () => {
  const values = new Map();
  return {
    values,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value); },
    removeItem: async (key) => { values.delete(key); },
  };
};

const buildNotificationService = ({
  permission = 'granted',
  token = 'ExponentPushToken[test-token]',
  authUid = null,
  lastNotificationResponse = null,
  existingUserData = null,
  existingDevice = null,
  deviceResponse = { success: true },
  profileWriteError = null,
  profileFetchError = null,
} = {}) => {
  const updates = [];
  const refPaths = [];
  const deviceRequests = [];
  // All importing services share one Firebase Auth/User identity, as in the app.
  const firebaseAuth = {
    currentUser: authUid ? { uid: authUid, getIdToken: async () => 'test-firebase-id-token' } : null,
  };
  let permissionStatus = permission;
  let permissionChecks = 0;
  let responseHandler = null;
  let foregroundHandler = null;
  let responseListenerRemoved = false;
  let currentLastNotificationResponse = lastNotificationResponse;
  let clearedNotificationResponses = 0;
  process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = 'demo-notification-project';
  global.fetch = async (url, options) => {
    deviceRequests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return { ok: true, status: 200, json: async () => deviceResponse };
  };

  Module._load = function mocked(request, parent, isMain) {
    if (request === 'expo-device') {
      return { isDevice: true, modelName: 'Test Device' };
    }

    if (request === 'expo-notifications') {
      return {
        AndroidImportance: { MAX: 'MAX' },
        IosAuthorizationStatus: {
          PROVISIONAL: 3,
          EPHEMERAL: 4,
        },
        setNotificationHandler: ({ handleNotification }) => { foregroundHandler = handleNotification; },
        setNotificationChannelAsync: async () => {},
        getPermissionsAsync: async () => { permissionChecks += 1; return { status: permissionStatus }; },
        requestPermissionsAsync: async () => { permissionChecks += 1; return { status: permissionStatus }; },
        getLastNotificationResponseAsync: async () => currentLastNotificationResponse,
        clearLastNotificationResponseAsync: async () => {
          clearedNotificationResponses += 1;
          currentLastNotificationResponse = null;
        },
        addNotificationResponseReceivedListener: (handler) => {
          responseHandler = handler;
          return { remove: () => { responseListenerRemoved = true; } };
        },
        getExpoPushTokenAsync: async (options) => {
          updates.push({ __tokenRequestOptions: options ?? null });
          return { data: token };
        },
      };
    }

    if (request === 'expo-constants') {
      return {
        expoConfig: {
          extra: {
            eas: {
              projectId: 'test-project-id',
            },
          },
        },
        easConfig: null,
      };
    }

    if (request === 'react-native') {
      return { Platform: { OS: 'ios', Version: '18.0' } };
    }

    if (request.endsWith('/firebase') || request === '../firebase') {
      return {
        getCurrentAppCheckToken: async () => 'test-app-check-token',
        auth: firebaseAuth,
        realtimeDb: {
          ref: (path = '') => {
            refPaths.push(path);
            return {
              once: async () => {
                if (profileFetchError) throw profileFetchError;
                if (path.startsWith('notification_devices/')) return { val: () => existingDevice };
                return ({
                val: () => existingUserData || ({
                  preferences: {
                    ops: { group_photos: true },
                    marketing: { mystery_tours: true },
                  },
                  pushTokenProvider: 'expo',
                }),
              });
              },
              update: async (payload) => {
                if (profileWriteError) throw profileWriteError;
                updates.push(payload);
              },
            };
          },
        },
      };
    }

    return originalLoad(request, parent, isMain);
  };

  clearNotificationServiceCache();
  const service = require('../services/notificationService');
  return {
    service,
    updates,
    refPaths,
    deviceRequests,
    setPermission: (next) => { permissionStatus = next; },
    emitNotificationResponse: (response) => responseHandler?.(response),
    present: (data) => foregroundHandler({ request: { content: { data } } }),
    wasResponseListenerRemoved: () => responseListenerRemoved,
    getClearedNotificationResponses: () => clearedNotificationResponses,
    setLastNotificationResponse: (response) => { currentLastNotificationResponse = response; },
    getPermissionCheckCount: () => permissionChecks,
  };
};

test.after(() => {
  Module._load = originalLoad;
  global.fetch = originalFetch;
  if (originalFirebaseProjectId === undefined) {
    delete process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
  } else {
    process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = originalFirebaseProjectId;
  }
});

test('saveUserPreferences persists canonical preference schema and token metadata', async () => {
  const { service, updates, deviceRequests } = buildNotificationService({ permission: 'granted', authUid: 'user-1' });

  const result = await service.saveUserPreferences('user-1', {
    ops: {
      group_chat: true,
      itinerary_changes: false,
      group_photos: true,
    },
    marketing: {
      mystery_tours: true,
    },
  });

  assert.equal(result.success, true);
  assert.equal(deviceRequests.length, 1);
  assert.match(deviceRequests[0].url, /\/updateNotificationDeviceRegistration$/);
  assert.equal(deviceRequests[0].headers.Authorization, 'Bearer test-firebase-id-token');
  assert.equal(deviceRequests[0].headers['X-Firebase-AppCheck'], 'test-app-check-token');
  assert.equal(deviceRequests[0].body.action, 'preferences');
  assert.ok(Number.isSafeInteger(deviceRequests[0].body.registrationRevision));
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0].__tokenRequestOptions, { projectId: 'test-project-id' });
  assert.equal(updates[1].pushToken, 'ExponentPushToken[test-token]');
  assert.equal(updates[1].pushTokenStatus, 'ACTIVE');
  assert.equal(updates[1].pushTokenProvider, 'expo');
  assert.equal(updates[1].pushTokenInvalidReason, null);
  assert.equal(updates[1].pushPermissionState, 'granted');
  assert.deepEqual(updates[1].preferences, {
    ops: {
      driver_updates: true,
      itinerary_changes: false,
      group_chat: true,
      group_photos: true,
    },
    marketing: {
      day_trips: false,
      mystery_breaks: true,
      scotland_highlands_islands: false,
      isle_of_ireland: false,
      european_breaks: false,
      steam_train_tours: false,
      cruises_ferries: false,
      theatre_concerts: false,
      sporting_breaks: false,
      history_military_breaks: false,
    },
  });
});

test('signed-in settings use canonical marketing consent and send the exact session binding', async () => {
  const { service, deviceRequests } = buildNotificationService({ authUid: 'phone',
    existingDevice: { marketingPreferences: { day_trips: true, mystery_breaks: false } },
  });
  const saved = await service.getUserPreferences('phone', { throwOnError: true, canonicalMarketing: true });
  assert.equal(saved.marketing.day_trips, true);
  assert.equal(saved.marketing.mystery_breaks, false);
  assert.equal(saved.ops.group_photos, true);
  const appSession = { authUid: 'phone', sessionId: 'session', sessionRevision: 3, tourId: 'tour' };
  const result = await service.saveUserPreferences('phone', { marketing: { day_trips: false } },
    { appSession, expectedAuthUid: 'phone', initialMarketing: saved.marketing });
  assert.equal(result.success, true);
  const { body } = deviceRequests[0];
  assert.equal(body.appSessionId, appSession.sessionId);
  assert.equal(body.appSessionRevision, appSession.sessionRevision);
  assert.equal(body.tourId, appSession.tourId);
  assert.equal(body.operationalEligible, true);
  assert.equal(body.marketingPreferences.day_trips, false);
  assert.equal(body.marketingPreferences.mystery_breaks, false);
});

test('a stale save cannot update a replacement phone or claim the profile was saved', async () => {
  const { service, updates, deviceRequests } = buildNotificationService({
    authUid: 'phone', deviceResponse: { success: true, ignored: true, reason: 'STALE_APP_SESSION' },
  });
  const prefs = { marketing: { day_trips: true } };
  assert.equal((await service.saveUserPreferences('old', prefs, { expectedAuthUid: 'old' })).success, false);
  assert.equal(deviceRequests.length, 0);
  const result = await service.saveUserPreferences('phone', prefs, { expectedAuthUid: 'phone' });
  assert.equal(result.success, false);
  assert.equal(result.deviceSaved, false);
  assert.equal(deviceRequests.length, 1);
  assert.equal(updates.some(entry => entry.preferences), false);
});

test('a temporary Expo outage still saves opt-out without deleting a previously working token', async () => {
  const { service, updates, deviceRequests } = buildNotificationService({ authUid: 'phone', token: null });
  const result = await service.saveUserPreferences('phone', { marketing: { day_trips: false } });
  assert.equal(result.success, true);
  assert.equal(result.registrationPending, true);
  assert.equal(Object.hasOwn(deviceRequests[0].body, 'pushToken'), false);
  assert.equal(deviceRequests[0].body.marketingPreferences.day_trips, false);
  assert.equal(Object.hasOwn(updates.at(-1), 'pushToken'), false);
});

test('a partial save reports the confirmed device mutation and unconfirmed tour settings', async () => {
  const { service } = buildNotificationService({ authUid: 'phone', profileWriteError: new Error('offline') });
  const result = await service.saveUserPreferences('phone', { marketing: { day_trips: false } });
  assert.equal(result.success, false);
  assert.equal(result.deviceSaved, true);
});

test('saveUserPreferences handles denied permission path without throwing and marks token unavailable', async () => {
  const { service, updates, setPermission, deviceRequests } = buildNotificationService({ permission: 'denied', authUid: 'user-2' });
  setPermission('denied');

  const result = await service.saveUserPreferences('user-2', {
    ops: {
      group_chat: true,
      itinerary_changes: true,
    },
  });

  assert.equal(result.success, true);
  assert.equal(deviceRequests.length, 1);
  assert.equal(deviceRequests[0].headers['X-Firebase-AppCheck'], 'test-app-check-token');
  assert.equal(deviceRequests[0].body.permissionState, 'denied');
  assert.equal(deviceRequests[0].body.pushToken, null);
  assert.ok(result.warning.includes('notifications are disabled'));
  assert.equal(updates.length, 1);
  assert.equal(updates[0].pushToken, null);
  assert.equal(updates[0].pushTokenStatus, 'UNAVAILABLE');
  assert.equal(updates[0].pushTokenInvalidReason, null);
  assert.equal(updates.some((entry) => entry.__tokenRequestOptions), false);
  assert.equal(updates[0].pushPermissionState, 'denied');
  assert.equal(updates[0].preferences.ops.group_chat, true);
  assert.equal(updates[0].preferences.ops.itinerary_changes, true);
  assert.equal(updates[0].preferences.marketing.mystery_breaks, false,
    'a stale profile must not restore absent device consent');
  assert.equal(Object.hasOwn(deviceRequests[0].body, 'marketingPreferences'), false);
});

test('saveUserPreferences reuses a resolved onboarding permission without probing twice', async () => {
  const { service, getPermissionCheckCount, updates } = buildNotificationService({ permission: 'granted', authUid: 'user-onboarding' });

  const result = await service.saveUserPreferences('user-onboarding', {
    ops: { group_chat: true },
  }, {
    permissionState: {
      state: 'granted',
      granted: true,
      canAskAgain: true,
      status: 'granted',
      description: 'Notifications are enabled.',
    },
  });

  assert.equal(result.success, true);
  assert.equal(getPermissionCheckCount(), 0);
  assert.equal(updates.filter((entry) => entry.__tokenRequestOptions).length, 1);
  assert.equal(updates.at(-1).pushPermissionState, 'granted');
});

test('saveUserPreferences does not prompt when the remote profile cannot be loaded', async () => {
  const { service, getPermissionCheckCount } = buildNotificationService({
    permission: 'undetermined',
    profileFetchError: new Error('offline'),
  });

  const result = await service.saveUserPreferences('user-offline', { ops: { group_chat: true } });

  assert.equal(result.success, false);
  assert.equal(getPermissionCheckCount(), 0);
});

test('primeNotificationPermissions reports denied state when permission can still be requested later', async () => {
  const { service, setPermission } = buildNotificationService({ permission: 'undetermined' });
  setPermission('undetermined');

  const result = await service.primeNotificationPermissions({
    userId: 'user-4',
    requestIfNeeded: false,
  });

  assert.equal(result.success, true);
  assert.equal(result.data.state, 'denied');
  assert.equal(result.data.granted, false);
  assert.equal(result.data.canAskAgain, true);
});

test('registerForPushNotificationsAsync accepts iOS provisional permissions and still returns a token', async () => {
  const original = Module._load;
  const tokenRequests = [];

  Module._load = function mocked(request, parent, isMain) {
    if (request === 'expo-device') {
      return { isDevice: true, modelName: 'Test Device' };
    }

    if (request === 'expo-notifications') {
      return {
        AndroidImportance: { MAX: 'MAX' },
        IosAuthorizationStatus: {
          PROVISIONAL: 3,
          EPHEMERAL: 4,
        },
        setNotificationHandler: () => {},
        setNotificationChannelAsync: async () => {},
        getPermissionsAsync: async () => ({
          status: 'undetermined',
          ios: { status: 3 },
        }),
        requestPermissionsAsync: async () => ({
          status: 'undetermined',
          ios: { status: 3 },
        }),
        getExpoPushTokenAsync: async (options) => {
          tokenRequests.push(options ?? null);
          return { data: 'ExponentPushToken[provisional]' };
        },
      };
    }

    if (request === 'expo-constants') {
      return {
        expoConfig: {
          extra: {
            eas: {
              projectId: 'test-project-id',
            },
          },
        },
        easConfig: null,
      };
    }

    if (request === 'react-native') {
      return { Platform: { OS: 'ios', Version: '18.0' } };
    }

    if (request.endsWith('/firebase') || request === '../firebase') {
      return {
        realtimeDb: {
          ref: () => ({
            update: async () => {},
            once: async () => ({ val: () => null }),
          }),
        },
      };
    }

    return original(request, parent, isMain);
  };

  clearNotificationServiceCache();
  const service = require('../services/notificationService');

  const token = await service.registerForPushNotificationsAsync();
  assert.equal(token, 'ExponentPushToken[provisional]');
  assert.deepEqual(tokenRequests, [{ projectId: 'test-project-id' }]);

  Module._load = original;
});

test('getUserPreferences can throw explicit fetch errors for UI empty/error state handling', async () => {
  const original = Module._load;

  Module._load = function mocked(request, parent, isMain) {
    if (request === 'expo-device') {
      return { isDevice: true, modelName: 'Test Device' };
    }

    if (request === 'expo-notifications') {
      return {
        AndroidImportance: { MAX: 'MAX' },
        setNotificationHandler: () => {},
        setNotificationChannelAsync: async () => {},
        getPermissionsAsync: async () => ({ status: 'granted' }),
        requestPermissionsAsync: async () => ({ status: 'granted' }),
        getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[test-token]' }),
      };
    }

    if (request === 'expo-constants') {
      return { expoConfig: { extra: { eas: { projectId: 'test-project-id' } } }, easConfig: null };
    }

    if (request === 'react-native') {
      return { Platform: { OS: 'ios', Version: '18.0' } };
    }

    if (request.endsWith('/firebase') || request === '../firebase') {
      return {
        realtimeDb: {
          ref: () => ({
            once: async () => {
              throw new Error('simulated fetch failure');
            },
          }),
        },
      };
    }

    return original(request, parent, isMain);
  };

  clearNotificationServiceCache();
  const service = require('../services/notificationService');

  await assert.rejects(
    () => service.getUserPreferences('user-3', { throwOnError: true }),
    /simulated fetch failure/
  );

  Module._load = original;
});

test('getUserPreferences uses authenticated uid when provided userId is principal-scoped', async () => {
  const { service, refPaths } = buildNotificationService({ authUid: 'auth-uid-42' });

  await service.getUserPreferences('driver:D-BONDY', { throwOnError: true });

  assert.ok(refPaths.includes('users/auth-uid-42/preferences'));
  assert.equal(refPaths.includes('users/driver:D-BONDY/preferences'), false);
});

test('getUserPreferences normalizes legacy marketing preference keys', async () => {
  const { service } = buildNotificationService();

  const preferences = await service.getUserPreferences('user-legacy', { throwOnError: true });

  assert.equal(preferences.marketing.mystery_breaks, true);
  assert.equal(preferences.marketing.mystery_tours, undefined);
  assert.equal(Object.keys(preferences.marketing).length, 10);
});

test('saveUserPreferences writes to authenticated uid when provided userId is principal-scoped', async () => {
  const { service, refPaths } = buildNotificationService({ authUid: 'auth-uid-99' });

  const result = await service.saveUserPreferences('stable-passenger-123', {
    ops: { group_chat: true },
  });

  assert.equal(result.success, true);
  assert.ok(refPaths.includes('users/auth-uid-99'));
  assert.equal(refPaths.includes('users/stable-passenger-123'), false);
});

test('deactivatePushToken suppresses delivery for the authenticated signed-out session', async () => {
  const { service, updates, refPaths } = buildNotificationService({ authUid: 'auth-logout-1' });

  const result = await service.deactivatePushToken('stable-passenger-ignored');

  assert.equal(result.success, true);
  assert.ok(refPaths.includes('users/auth-logout-1'));
  assert.equal(refPaths.includes('users/stable-passenger-ignored'), false);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].pushToken, null);
  assert.equal(updates[0].pushTokenStatus, 'UNAVAILABLE');
  assert.equal(updates[0].pushTokenInvalidReason, 'SIGNED_OUT');
  assert.match(updates[0].pushTokenUpdatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('restorePushTokenForSession silently reactivates a token after the next successful login', async () => {
  const { service, updates } = buildNotificationService({
    authUid: 'auth-restore-1',
    existingUserData: {
      preferences: { ops: { group_chat: true } },
      pushTokenStatus: 'UNAVAILABLE',
      pushTokenInvalidReason: 'SIGNED_OUT',
    },
  });

  const result = await service.restorePushTokenForSession('auth-restore-1');

  assert.equal(result.success, true);
  assert.equal(result.restored, true);
  const restoredPatch = updates.at(-1);
  assert.equal(restoredPatch.pushToken, 'ExponentPushToken[test-token]');
  assert.equal(restoredPatch.pushTokenStatus, 'ACTIVE');
  assert.equal(restoredPatch.pushTokenInvalidReason, null);
  assert.equal(restoredPatch.pushPermissionState, 'granted');
  assert.equal(restoredPatch.pushPermissionCanAskAgain, true);
  assert.match(restoredPatch.pushPermissionUpdatedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('notification response subscription routes active-tour taps once and removes its listener', async () => {
  const response = {
    notification: {
      request: {
        identifier: 'tap-contract-1',
        content: { data: { screen: 'Itinerary', tourId: 'TOUR_1', noticeId: 'notice-1' } },
      },
    },
  };
  const harness = buildNotificationService({ lastNotificationResponse: response });
  const routes = [];
  const rejected = [];
  const unsubscribe = harness.service.subscribeToNotificationResponses({
    getContext: () => ({ activeTourId: 'TOUR_1', isDriver: false }),
    onNavigate: async (route) => routes.push(route),
    onRejected: (reason) => rejected.push(reason),
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  await harness.emitNotificationResponse(response);

  assert.equal(routes.length, 1);
  assert.equal(routes[0].screen, 'Itinerary');
  assert.equal(routes[0].params.noticeId, 'notice-1');
  assert.deepEqual(rejected, []);

  unsubscribe();
  assert.equal(harness.wasResponseListenerRemoved(), true);
});

test('notification response can retry after navigation fails and deduplicates only after success', async () => {
  const response = {
    notification: {
      request: {
        identifier: 'tap-retry-contract-1',
        content: { data: { screen: 'Chat', tourId: 'TOUR_1', messageId: 'message-1' } },
      },
    },
  };
  const harness = buildNotificationService();
  let attempts = 0;
  const unsubscribe = harness.service.subscribeToNotificationResponses({
    getContext: () => ({ activeTourId: 'TOUR_1', isDriver: false }),
    onNavigate: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('navigation not ready');
    },
  });

  await harness.emitNotificationResponse(response);
  await harness.emitNotificationResponse(response);
  await harness.emitNotificationResponse(response);

  assert.equal(attempts, 2);
  unsubscribe();
});

test('cold-start Chat and Itinerary responses survive session hydration and navigate exactly once', async () => {
  for (const [index, screen] of ['Chat', 'Itinerary'].entries()) {
    const response = {
      notification: {
        request: {
          identifier: `cold-hydration-${screen}-${index}`,
          content: { data: {
            screen,
            tourId: 'TOUR_1',
            ...(screen === 'Chat' ? { messageId: `message-${index}` } : {}),
          } },
        },
      },
    };
    const storage = memoryStorage();
    const context = {
      activeTourId: null,
      hasAuth: true,
      isDriver: false,
      sessionContextSettled: false,
      roleContextSettled: false,
    };
    const harness = buildNotificationService({ lastNotificationResponse: response });
    const routes = [];
    const unsubscribe = harness.service.subscribeToNotificationResponses({
      storage,
      getContext: () => context,
      onNavigate: async (route) => routes.push(route),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(routes.length, 0);
    assert.equal(harness.getClearedNotificationResponses(), 0);
    assert.ok(storage.values.has('@LLT:pending-notification-response:v1'));

    Object.assign(context, {
      activeTourId: 'TOUR_1',
      sessionContextSettled: true,
      roleContextSettled: true,
    });
    await unsubscribe.retryPending();
    await harness.emitNotificationResponse(response);

    assert.equal(routes.length, 1);
    assert.equal(routes[0].screen, screen);
    assert.equal(storage.values.has('@LLT:pending-notification-response:v1'), false);
    assert.ok(harness.getClearedNotificationResponses() >= 1);
    unsubscribe();
  }
});

test('cold-start Driver Tour Pack waits for driver-role hydration', async () => {
  const response = { notification: { request: {
    identifier: 'cold-driver-pack',
    content: { data: {
      screen: 'DriverTourPack', tourId: 'TOUR_1', departureKey: '2026-09-10::TOUR_1', revision: 2,
    } },
  } } };
  const storage = memoryStorage();
  const context = {
    activeTourId: 'TOUR_1', hasAuth: true, isDriver: false,
    sessionContextSettled: true, roleContextSettled: false,
  };
  const harness = buildNotificationService({ lastNotificationResponse: response });
  const routes = [];
  const unsubscribe = harness.service.subscribeToNotificationResponses({
    storage,
    getContext: () => context,
    onNavigate: async (route) => routes.push(route),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(routes.length, 0);
  assert.equal(harness.getClearedNotificationResponses(), 0);

  context.isDriver = true;
  context.roleContextSettled = true;
  await unsubscribe.retryPending();
  assert.equal(routes.length, 1);
  assert.equal(routes[0].screen, 'DriverTourPack');
  unsubscribe();
});

test('navigation-not-ready is durably deferred and later succeeds exactly once', async () => {
  const response = { notification: { request: {
    identifier: 'navigation-not-ready-1',
    content: { data: { screen: 'Chat', tourId: 'TOUR_1', messageId: 'message-ready' } },
  } } };
  const storage = memoryStorage();
  const harness = buildNotificationService();
  let ready = false;
  let navigationCount = 0;
  const unsubscribe = harness.service.subscribeToNotificationResponses({
    storage,
    getContext: () => ({ activeTourId: 'TOUR_1', hasAuth: true, isDriver: false, sessionContextSettled: true }),
    onNavigate: async () => {
      if (!ready) throw new Error('Notification navigation is not ready');
      navigationCount += 1;
    },
  });
  await harness.emitNotificationResponse(response);
  assert.equal(navigationCount, 0);
  assert.ok(storage.values.has('@LLT:pending-notification-response:v1'));

  ready = true;
  await unsubscribe.retryPending();
  await unsubscribe.retryPending();
  assert.equal(navigationCount, 1);
  assert.equal(storage.values.has('@LLT:pending-notification-response:v1'), false);
  unsubscribe();
});

test('a pending response has bounded retention and cannot be re-added after expiry', async () => {
  const response = { notification: { request: {
    identifier: 'bounded-pending-1',
    content: { data: { screen: 'Chat', tourId: 'TOUR_1', messageId: 'bounded-message' } },
  } } };
  const storage = memoryStorage();
  let nowMs = 1_000;
  const harness = buildNotificationService();
  const unsubscribe = harness.service.subscribeToNotificationResponses({
    storage,
    now: () => nowMs,
    getContext: () => ({ activeTourId: null, sessionContextSettled: false }),
    onNavigate: async () => assert.fail('expired pending response navigated'),
  });
  await harness.emitNotificationResponse(response);
  assert.ok(storage.values.has('@LLT:pending-notification-response:v1'));

  nowMs += 25 * 60 * 60 * 1_000;
  await unsubscribe.retryPending();
  await harness.emitNotificationResponse(response);
  assert.equal(storage.values.has('@LLT:pending-notification-response:v1'), false);
  assert.ok(harness.getClearedNotificationResponses() >= 1);
  unsubscribe();
});

test('expired and malformed responses are definitively rejected and cleared', async () => {
  const storage = memoryStorage();
  const harness = buildNotificationService();
  const unsubscribe = harness.service.subscribeToNotificationResponses({
    storage,
    getContext: () => ({ activeTourId: null, sessionContextSettled: false }),
    onNavigate: async () => assert.fail('definitively rejected response navigated'),
  });
  await harness.emitNotificationResponse({ data: {
    screen: 'Itinerary', tourId: 'TOUR_1', expiresAtMs: Date.now() - 1,
  } });
  await harness.emitNotificationResponse({ data: { screen: 'UnknownRoute' } });
  assert.equal(harness.getClearedNotificationResponses(), 2);
  assert.equal(storage.values.has('@LLT:pending-notification-response:v1'), false);
  unsubscribe();
});

test('foreground presentation follows current tour, role and expiry without blocking global alerts', async () => {
  const harness = buildNotificationService();
  const context = { hasAuth: true, activeTourId: 'TOUR_1', isDriver: true };
  const stop = harness.service.subscribeToNotificationResponses({
    getContext: () => context, storage: memoryStorage(), onNavigate: () => assert.fail('unexpected navigation'),
  });
  const data = { screen: 'Chat', tourId: 'TOUR_1', messageId: 'msg-1' };
  const internal = { ...data, internalDriverChat: true };
  assert.equal((await harness.present(internal)).shouldShowBanner, true);
  context.isDriver = false;
  assert.equal((await harness.present(internal)).shouldPlaySound, false);
  assert.equal((await harness.present(data)).shouldShowBanner, true);
  assert.equal((await harness.present({ ...data, expiresAtMs: 1000 })).shouldShowList, false);
  context.activeTourId = 'OTHER';
  assert.equal((await harness.present(data)).shouldShowBanner, false);
  assert.equal((await harness.present({ screen: 'NotificationPreferences', notificationType: 'local_test' })).shouldShowBanner, true);
  context.responseReady = false;
  assert.equal((await harness.present({ screen: 'SafetyAlertDetail', tourId: 'TOUR_1',
    notificationType: 'critical_safety_alert', eventId: 'urgent' })).shouldPlaySound, true);
  stop();
  assert.equal((await harness.present(data)).shouldShowBanner, false);
});

test('a retry racing a slow pending write consumes the tap once, including on storage failure', async () => {
  const harness = buildNotificationService();
  const context = { responseReady: false, hasAuth: true };
  const storage = memoryStorage();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const write = storage.setItem;
  storage.setItem = async (key, value) => {
    if (!key.includes('pending-notification')) return write(key, value);
    entered.resolve();
    await release.promise;
    throw new Error('storage unavailable');
  };
  const routes = [];
  const stop = harness.service.subscribeToNotificationResponses({
    getContext: () => context, storage, onNavigate: (route) => routes.push(route),
  });
  const response = { data: { screen: 'MarketingNotificationDetail', categoryKey: 'day_trips', broadcastId: 'b1' } };
  const tap = harness.emitNotificationResponse(response);
  await entered.promise;
  assert.equal(routes.length, 0);
  context.responseReady = true;
  const retry = stop.retryPending();
  release.resolve();
  await Promise.all([tap, retry]);
  await harness.emitNotificationResponse(response);
  assert.deepEqual(routes.map((route) => route.params.broadcastId), ['b1']);
  stop();
});

test('a new launch tap supersedes an older deferred destination even on a later retry', async () => {
  const storage = memoryStorage();
  const old = buildNotificationService();
  const first = old.service.subscribeToNotificationResponses({
    storage, getContext: () => ({ responseReady: false }), onNavigate: () => assert.fail('unexpected navigation'),
  });
  await old.emitNotificationResponse({ data: { screen: 'Itinerary', tourId: 'TOUR_1' } });
  first();
  const harness = buildNotificationService({ lastNotificationResponse: {
    data: { screen: 'Chat', tourId: 'TOUR_1', messageId: 'latest' },
  } });
  const routes = [];
  const stop = harness.service.subscribeToNotificationResponses({
    storage, getContext: () => ({ activeTourId: 'TOUR_1' }), onNavigate: (route) => routes.push(route.screen),
  });
  await stop.retryPending();
  assert.deepEqual(routes, ['Chat']);
  stop();
});

test('process-restart deduplication clears a lingering handled native response', async () => {
  const response = { notification: { request: {
    identifier: 'restart-dedupe-1',
    content: { data: { screen: 'Itinerary', tourId: 'TOUR_1' } },
  } } };
  const storage = memoryStorage();
  let navigationCount = 0;
  const firstHarness = buildNotificationService({ lastNotificationResponse: response });
  const first = firstHarness.service.subscribeToNotificationResponses({
    storage,
    getContext: () => ({ activeTourId: 'TOUR_1', sessionContextSettled: true }),
    onNavigate: async () => { navigationCount += 1; },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  first();
  assert.equal(navigationCount, 1);

  const secondHarness = buildNotificationService({ lastNotificationResponse: response });
  const second = secondHarness.service.subscribeToNotificationResponses({
    storage,
    getContext: () => ({ activeTourId: 'TOUR_1', sessionContextSettled: true }),
    onNavigate: async () => { navigationCount += 1; },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(navigationCount, 1);
  assert.ok(secondHarness.getClearedNotificationResponses() >= 1);
  second();
});
