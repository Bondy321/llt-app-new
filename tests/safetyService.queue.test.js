const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

require('@babel/register')({
  extensions: ['.js', '.jsx'],
  presets: ['babel-preset-expo'],
  ignore: [/node_modules/],
  cache: false,
});

process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = 'demo-llt-safety';

const values = new Map();
let failWrites = false;
const firebaseWrites = [];
const authMock = { currentUser: null };
let pushedId = 0;
let setWriteHook = null;
let removeWriteHook = null;
let disconnectHook = null;
const fetchCalls = [];
let fetchHandler = null;
global.fetch = async (url, options) => {
  fetchCalls.push({ url, options, body: JSON.parse(options?.body || '{}') });
  if (fetchHandler) return fetchHandler(url, options);
  const body = JSON.parse(options?.body || '{}');
  return {
    ok: true,
    status: 201,
    json: async () => ({ success: true, eventId: body.clientEventId, receivedAtMs: Date.now() }),
  };
};
const realtimeDbMock = {
  ref: (path = '') => ({
    update: async (updates) => {
      for (const [updatePath, value] of Object.entries(updates || {})) {
        if (setWriteHook) await setWriteHook(updatePath, value);
        firebaseWrites.push({ path: updatePath, value });
      }
    },
    push: () => {
      const key = `event-${++pushedId}`;
      return {
        key,
        set: async (value) => {
          if (setWriteHook) await setWriteHook(path, value);
          firebaseWrites.push({ path: `${path}/${key}`, value });
        },
      };
    },
    set: async (value) => firebaseWrites.push({ path, value }),
    remove: async () => {
      if (removeWriteHook) await removeWriteHook(path);
      firebaseWrites.push({ path, value: null });
    },
    onDisconnect: () => ({
      remove: async () => {
        if (disconnectHook) await disconnectHook();
        firebaseWrites.push({ path: `${path}:onDisconnect`, value: null });
      },
      cancel: async () => firebaseWrites.push({ path: `${path}:onDisconnectCancel`, value: null }),
    }),
  }),
};
const asyncStorage = {
  getItem: async (key) => values.get(key) ?? null,
  setItem: async (key, value) => {
    if (failWrites) throw new Error('device storage full');
    values.set(key, value);
  },
  removeItem: async (key) => values.delete(key),
};

const logger = {
  info: async () => {},
  warn: async () => {},
  error: async () => {},
};

const nativeAlerts = [];
const openedLinks = [];
const locationApi = {
  __esModule: true,
  Accuracy: { Balanced: 3, High: 5 },
  watchPositionAsync: async () => {},
  requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getCurrentPositionAsync: async () => { throw new Error('GPS unavailable'); },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'react-native') return {
    Alert: { alert: (...args) => nativeAlerts.push(args) },
    Linking: { openURL: async url => openedLinks.push(url) },
    Platform: { OS: 'android' },
    Vibration: { vibrate: () => {} },
  };
  if (request === 'expo-location') return locationApi;
  if (request === '../hapticsService') return {};
  if (request === 'react') return { useEffect: () => {} };
  if (request === '@react-native-async-storage/async-storage') {
    return { __esModule: true, default: asyncStorage };
  }
  if (request === '../firebase' || request === '../../firebase') {
    return {
      auth: authMock,
      getCurrentAppCheckToken: async () => "synthetic-app-check",
      realtimeDb: realtimeDbMock,
    };
  }
  if (request === './loggerService' || request === '../loggerService') {
    return { __esModule: true, default: logger, maskIdentifier: () => 'masked' };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const {
  __testables,
  getOfflineQueueCount,
  getOfflineQueueSummary,
  getOfflineQueuedSafetyEvents,
  getTrustedContacts,
  generateEmergencySMS,
  addTrustedContact,
  removeTrustedContact,
  processOfflineQueue,
  queueOfflineSafetyEvent,
  logSafetyEvent,
  updateLiveLocationSharing,
} = require('../services/safetyService');
const createContactActions = require('../services/safety-support/createSafetyContactActions').default;
const createReportActions = require('../services/safety-support/createSafetyReportActions').default;
const createSosActions = require('../services/safety-support/createSafetySosActions').default;
Module._load = originalLoad;

test.beforeEach(() => {
  nativeAlerts.length = 0;
  openedLinks.length = 0;
  values.clear();
  failWrites = false;
  firebaseWrites.length = 0;
  authMock.currentUser = null;
  pushedId = 0;
  setWriteHook = null;
  removeWriteHook = null;
  disconnectHook = null;
  fetchCalls.length = 0;
  fetchHandler = null;
});

const authenticate = (uid = 'auth-user') => {
  authMock.currentUser = { uid, getIdToken: async () => `token-for-${uid}` };
};

const scope = (principalId, tourId = 'TOUR-1', role = 'passenger') => ({
  tourId,
  userId: principalId,
  role,
});

test('offline safety queue caps growth while prioritizing critical reports', () => {
  const { MAX_OFFLINE_SAFETY_EVENTS, boundOfflineSafetyQueue } = __testables;
  const routine = Array.from({ length: MAX_OFFLINE_SAFETY_EVENTS + 40 }, (_, index) => ({
    id: `routine-${index}`,
    severity: 'low',
    timestamp: new Date(1700000000000 + index).toISOString(),
  }));
  const critical = Array.from({ length: 5 }, (_, index) => ({
    id: `critical-${index}`,
    severity: 'critical',
    timestamp: new Date(1700001000000 + index).toISOString(),
  }));

  const bounded = boundOfflineSafetyQueue([...routine, ...critical]);

  assert.equal(bounded.length, MAX_OFFLINE_SAFETY_EVENTS);
  assert.equal(bounded.filter((event) => event.severity === 'critical').length, 5);
  assert.equal(bounded.some((event) => event.id === 'routine-0'), false);
  assert.equal(bounded.some((event) => event.id === `routine-${routine.length - 1}`), true);
});

test('malformed queue is backed up and does not block the next safety report', async () => {
  values.set('@LLT:safetyOfflineQueue', '{broken-json');

  const result = await queueOfflineSafetyEvent({
    category: 'incident',
    severity: 'high',
    message: 'Need assistance',
    ...scope('passenger-1'),
  });

  assert.equal(result.success, true);
  assert.equal(result.queueLength, 1);
  assert.equal(values.get('@LLT:safetyOfflineQueue:corruptBackup'), '{broken-json');
  const saved = JSON.parse(values.get('@LLT:safetyOfflineQueue'));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].message, 'Need assistance');
});

test('offline queue write failures are surfaced instead of claiming the report was saved', async () => {
  failWrites = true;

  await assert.rejects(
    queueOfflineSafetyEvent({ category: 'incident', severity: 'high', ...scope('passenger-1') }),
    /device storage full/,
  );
});

test('concurrent safety report enqueues preserve every event', async () => {
  await Promise.all(Array.from({ length: 30 }, (_, index) => queueOfflineSafetyEvent({
    id: `report-${index}`,
    category: 'incident',
    severity: 'medium',
    message: `Report ${index}`,
    ...scope('passenger-1'),
  })));

  assert.equal(await getOfflineQueueCount(scope('passenger-1')), 30);
  const raw = JSON.parse(values.get('@LLT:safetyOfflineQueue'));
  assert.equal(new Set(raw.map((event) => event.id)).size, 30);
});

test('safety queue visibility and replay remain isolated by tour principal', async () => {
  await queueOfflineSafetyEvent({ id: 'owned-a', category: 'incident', ...scope('passenger-a') });
  await queueOfflineSafetyEvent({ id: 'owned-b', category: 'medical', ...scope('passenger-b') });

  assert.equal(await getOfflineQueueCount(scope('passenger-a')), 1);
  assert.deepEqual(
    (await getOfflineQueuedSafetyEvents(scope('passenger-a'))).map((event) => event.id),
    ['owned-a'],
  );

  authenticate();
  const result = await processOfflineQueue(scope('passenger-a'));
  assert.equal(result.processed, 1);
  assert.equal(result.retainedForOtherSessions, 1);
  assert.equal(await getOfflineQueueCount(scope('passenger-a')), 0);
  assert.equal(await getOfflineQueueCount(scope('passenger-b')), 1);
  assert.equal(fetchCalls.some(({ body }) => body.id === 'owned-a'), true);
  assert.equal(fetchCalls.some(({ body }) => body.id === 'owned-b'), false);
});

test('unscoped safety reports are rejected instead of becoming cross-session data', async () => {
  await assert.rejects(
    queueOfflineSafetyEvent({ category: 'incident', severity: 'high' }),
    (error) => error?.code === 'SAFETY_QUEUE_SCOPE_REQUIRED',
  );
  assert.equal(values.has('@LLT:safetyOfflineQueue'), false);
});

test('a newly queued report is not blocked or removed by an in-flight replay', async () => {
  authenticate();
  await queueOfflineSafetyEvent({ id: 'snapshot-report', category: 'incident', ...scope('passenger-a') });

  let releaseRemoteWrite;
  const remoteWriteReleased = new Promise((resolve) => { releaseRemoteWrite = resolve; });
  let signalRemoteWriteStarted;
  const remoteWriteStarted = new Promise((resolve) => { signalRemoteWriteStarted = resolve; });
  fetchHandler = async (_url, options) => {
    signalRemoteWriteStarted();
    await remoteWriteReleased;
    const body = JSON.parse(options.body);
    return { ok: true, status: 201, json: async () => ({ success: true, eventId: body.clientEventId }) };
  };

  const replayPromise = processOfflineQueue(scope('passenger-a'));
  await remoteWriteStarted;
  const enqueueResult = await queueOfflineSafetyEvent({
    id: 'raised-during-replay',
    category: 'medical',
    ...scope('passenger-a'),
  });
  assert.equal(enqueueResult.success, true);
  releaseRemoteWrite();
  const replayResult = await replayPromise;

  assert.equal(replayResult.processed, 1);
  assert.deepEqual(
    (await getOfflineQueuedSafetyEvents(scope('passenger-a'))).map((event) => event.id),
    ['raised-during-replay'],
  );
});

test('critical safety submission uses the authenticated idempotent backend boundary', async () => {
  authenticate();
  const result = await logSafetyEvent({
    userId: 'auth-user',
    principalId: 'passenger-a',
    bookingId: 'BOOKING-A',
    tourId: 'TOUR-1',
    role: 'passenger',
    category: 'sos',
    severity: 'critical',
    message: 'SOS opened',
    isSOS: true,
  });

  assert.equal(result.success, true);
  assert.equal(result.queued, undefined);
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /submitSafetyReport$/);
  assert.equal(fetchCalls[0].options.headers.Authorization, 'Bearer token-for-auth-user');
  assert.equal(fetchCalls[0].body.clientEventId, result.eventId);
  assert.equal(fetchCalls[0].body.category, 'sos');
  assert.equal(fetchCalls[0].body.isSOS, true);
});

test('atomic remote failure keeps the report queued with the same idempotency key', async () => {
  authenticate();
  fetchHandler = async () => { throw new Error('network unavailable'); };

  const result = await logSafetyEvent({
    userId: 'auth-user',
    principalId: 'passenger-a',
    tourId: 'TOUR-1',
    role: 'passenger',
    category: 'incident',
    severity: 'high',
    message: 'Need help',
  });

  assert.equal(result.success, true);
  assert.equal(result.queued, true);
  const queued = await getOfflineQueuedSafetyEvents(scope('passenger-a'));
  assert.equal(queued.length, 1);
  assert.equal(queued[0].clientEventId, result.payload.clientEventId);
});

test('terminal safety rejection stays durable but is not retried automatically forever', async () => {
  authenticate();
  await queueOfflineSafetyEvent({
    id: 'terminal-report',
    category: 'incident',
    severity: 'high',
    message: 'Need help',
    ...scope('passenger-a'),
  });
  fetchHandler = async () => ({
    ok: false,
    status: 403,
    json: async () => ({ success: false, reason: 'NOT_AUTHORIZED' }),
  });

  const first = await processOfflineQueue(scope('passenger-a'), { nowMs: 1000 });
  assert.equal(first.failed, 1);
  assert.equal(first.requiresAttention, 1);
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(await getOfflineQueueSummary(scope('passenger-a'), 1000), {
    total: 1,
    readyToRetry: 0,
    waiting: 0,
    requiresAttention: 1,
    nextRetryAtMs: null,
  });

  const second = await processOfflineQueue(scope('passenger-a'), { nowMs: 2000 });
  assert.equal(second.processed, 0);
  assert.equal(second.deferred, 1);
  assert.equal(fetchCalls.length, 1);
});

test('retryable safety failure backs off and succeeds with the same queued event', async () => {
  authenticate();
  await queueOfflineSafetyEvent({
    id: 'retryable-report',
    category: 'medical',
    severity: 'critical',
    message: 'Need help',
    ...scope('passenger-a'),
  });
  fetchHandler = async () => ({
    ok: false,
    status: 500,
    json: async () => ({ success: false, reason: 'INTERNAL_ERROR' }),
  });

  const first = await processOfflineQueue(scope('passenger-a'), { nowMs: 1000 });
  assert.equal(first.failed, 1);
  const summary = await getOfflineQueueSummary(scope('passenger-a'), 1000);
  assert.equal(summary.waiting, 1);
  assert.equal(summary.nextRetryAtMs, 1000 + __testables.SAFETY_RETRY_BASE_DELAY_MS);

  await processOfflineQueue(scope('passenger-a'), { nowMs: summary.nextRetryAtMs - 1 });
  assert.equal(fetchCalls.length, 1);
  fetchHandler = null;
  const final = await processOfflineQueue(scope('passenger-a'), { nowMs: summary.nextRetryAtMs });
  assert.equal(final.processed, 1);
  assert.equal(await getOfflineQueueCount(scope('passenger-a')), 0);
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[0].body.clientEventId, fetchCalls[1].body.clientEventId);
  assert.equal(fetchCalls[0].body.clientCreatedAtMs, fetchCalls[1].body.clientCreatedAtMs);
});

test('explicitly offline safety submission is saved immediately without waiting on fetch', async () => {
  authenticate();
  const result = await logSafetyEvent({
    userId: 'auth-user',
    principalId: 'passenger-a',
    tourId: 'TOUR-1',
    role: 'passenger',
    category: 'incident',
    severity: 'high',
    message: 'Need help',
    online: false,
  });
  assert.equal(result.queued, true);
  assert.equal(fetchCalls.length, 0);
});

test('live location sharing is auth-owned, versioned, bounded, and disconnect-safe', async () => {
  authenticate();
  assert.equal(await updateLiveLocationSharing('TOUR-1', 'auth-user', true, {
    latitude: 56.0,
    longitude: -4.6,
    accuracy: 10,
  }), true);
  const liveWrite = firebaseWrites.find(({ path }) => path === 'tours/TOUR-1/liveTracking/auth-user');
  assert.equal(liveWrite.value.schemaVersion, 2);
  assert.deepEqual(liveWrite.value.lastUpdate, { '.sv': 'timestamp' });
  assert.equal(firebaseWrites.some(({ path }) => path.endsWith(':onDisconnect')), true);
  assert.equal(await updateLiveLocationSharing('TOUR-1', 'different-user', true, {
    latitude: 56.0,
    longitude: -4.6,
    accuracy: 10,
  }), false);
  assert.equal(await updateLiveLocationSharing('TOUR-1', 'auth-user', false), true);
  const removeIndex = firebaseWrites.findIndex(({ path, value }) => path === 'tours/TOUR-1/liveTracking/auth-user' && value === null);
  const cancelIndex = firebaseWrites.findIndex(({ path }) => path.endsWith(':onDisconnectCancel'));
  assert.equal(removeIndex >= 0, true);
  assert.equal(cancelIndex > removeIndex, true);
});

test('failed live-location deletion leaves disconnect cleanup armed', async () => {
  authenticate();
  assert.equal(await updateLiveLocationSharing('TOUR-1', 'auth-user', true, {
    latitude: 56.0,
    longitude: -4.6,
    accuracy: 10,
  }), true);
  firebaseWrites.length = 0;
  removeWriteHook = async () => { throw new Error('network unavailable'); };

  assert.equal(await updateLiveLocationSharing('TOUR-1', 'auth-user', false), false);
  assert.equal(firebaseWrites.some(({ path }) => path.endsWith(':onDisconnectCancel')), false);
});

test('trusted contacts are private to the active principal', async () => {
  const first = await addTrustedContact('passenger-a', { name: 'Alice', phone: '07000000001' });
  await addTrustedContact('passenger-b', { name: 'Bob', phone: '07000000002' });

  assert.deepEqual((await getTrustedContacts('passenger-a')).map((contact) => contact.name), ['Alice']);
  assert.deepEqual((await getTrustedContacts('passenger-b')).map((contact) => contact.name), ['Bob']);
  assert.deepEqual(await getTrustedContacts(null), []);

  await removeTrustedContact('passenger-a', first.id);
  assert.deepEqual(await getTrustedContacts('passenger-a'), []);
  assert.equal((await getTrustedContacts('passenger-b')).length, 1);
});

test('emergency trusted-contact message remains useful when GPS is unavailable', () => {
  const message = generateEmergencySMS(null, { name: 'Island Tour', tourCode: '5001D' }, 'Alex');
  assert.match(message, /Location unavailable/);
  assert.doesNotMatch(message, /maps\.google\.com/);
  assert.match(message, /Island Tour/);
});

test('trusted contact mutations are serialized and surface durable-storage failure', async () => {
  await Promise.all(Array.from({ length: 5 }, (_, index) => addTrustedContact('passenger-a', {
    name: `Contact ${index}`,
    phone: `0700000000${index}`,
  })));
  assert.equal((await getTrustedContacts('passenger-a')).length, 5);
  await assert.rejects(
    addTrustedContact('passenger-a', { name: 'Sixth', phone: '07000000006' }),
    (error) => error?.code === 'TRUSTED_CONTACT_LIMIT',
  );

  failWrites = true;
  await assert.rejects(
    removeTrustedContact('passenger-a', (await getTrustedContacts('passenger-a'))[0].id),
    (error) => error?.code === 'TRUSTED_CONTACT_SAVE_FAILED',
  );
  failWrites = false;
  assert.equal((await getTrustedContacts('passenger-a')).length, 5);
});

test('ordinary short numbers are blocked and only confirmed emergency calls open the dialler', async () => {
  const actions = createContactActions({ emergencyNumber: '999' });
  await actions.openDialer('999');
  assert.equal(nativeAlerts.pop()[0], 'Contact unavailable');
  actions.confirmEmergencyCall();
  const [, , buttons] = nativeAlerts.pop();
  assert.equal(buttons[0].style, 'cancel');
  assert.deepEqual(openedLinks, []);
  await buttons[1].onPress();
  assert.deepEqual(openedLinks, ['tel:999']);
});

test('Android emergency actions allow dismissal when a trusted contact fills the third button', async () => {
  authenticate();
  const context = {
    ...scope('passenger-a'), mode: 'passenger', emergencyNumber: '999',
    trustedContacts: [{ name: 'Sam', phone: '01234567890' }],
    mountedRef: { current: true }, setSosActive: () => {},
    setSosDeliveryState: () => {}, checkOfflineQueue: () => {},
  };
  const actions = createSosActions({ ...createContactActions(context), ...context });
  actions.executeSOS();
  const [, , buttons, options] = nativeAlerts.pop();
  assert.deepEqual(buttons.map(button => button.text), ['Call 999', 'Call Operations', 'Text Sam']);
  assert.equal(options.cancelable, true);
  assert.deepEqual(openedLinks, []);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetchCalls.length, 1);
});

test('an unavailable GPS fix still allows a report to queue and refreshes the safety screen', async () => {
  const owner = scope('passenger-a');
  let refreshed = 0;
  const actions = createReportActions({
    ...owner, mode: 'passenger', selectedCategory: 'medical', selectedSeverity: 'high',
    customMessage: 'Please call', isConnected: false, includeLocation: true,
    mountedRef: { current: true }, setSubmitting: () => {}, checkOfflineQueue: () => { refreshed++; },
  });
  await actions.handleSubmitReport();
  assert.equal(refreshed, 1);
  const [report] = await getOfflineQueuedSafetyEvents(owner);
  assert.equal(report.coords, null);
  assert.equal(report.customMessage, 'Please call');
  assert.equal(nativeAlerts[0][0], 'Report Saved for Retry');
  assert.match(nativeAlerts[0][1], /location could not be included/);
});

test('all-critical storage stays bounded and rejects routine reports it cannot retain', async () => {
  const owner = scope('passenger-a');
  const capacity = __testables.MAX_OFFLINE_SAFETY_EVENTS;
  const critical = Array.from({ length: capacity }, (_, i) => ({
    ...owner, category: 'sos', queueId: 'sos_' + i,
  }));
  const key = '@LLT:safetyOfflineQueue';
  values.set(key, JSON.stringify(critical));
  await assert.rejects(logSafetyEvent({ ...owner, online: false, category: 'medical' }),
    { code: 'SAFETY_QUEUE_FULL' });
  assert.deepEqual(JSON.parse(values.get(key)), critical);
  assert.equal(__testables.boundOfflineSafetyQueue([...critical, { ...owner, category: 'medical' }]).length, capacity);
});

test('mismatched or missing acknowledgements preserve the legacy event until its own receipt arrives', async () => {
  authenticate();
  const owner = scope('passenger-a');
  const queuedAt = '2026-01-02T07:30:00.000Z';
  values.set('@LLT:safetyOfflineQueue', JSON.stringify([{
    ...owner, category: 'medical', queueId: 'legacy_report', queuedAt,
  }]));
  for (const receipt of [null, { success: true, eventId: 'wrong_report' }]) {
    fetchHandler = async () => ({ ok: true, status: 200, json: async () => receipt });
    const replay = await processOfflineQueue(owner, { manual: true });
    assert.equal(replay.failed, 1);
    assert.equal(replay.requiresAttention, 0);
  }
  fetchHandler = null;
  assert.equal((await processOfflineQueue(owner, { manual: true })).processed, 1);
  assert.equal(fetchCalls.length, 3);
  for (const { body } of fetchCalls) {
    assert.equal(body.clientEventId, 'legacy_report');
    assert.equal(body.clientCreatedAtMs, Date.parse(queuedAt));
  }
});

test('concurrent replays share completion and stop before switching to a different account', async () => {
  authenticate('original');
  const owner = scope('passenger-a');
  for (const id of ['first', 'second']) {
    await queueOfflineSafetyEvent({ ...owner, id, category: 'medical' });
  }
  fetchHandler = async (_url, options) => {
    authenticate('replacement');
    const { clientEventId } = JSON.parse(options.body);
    return { ok: true, status: 200, json: async () => ({ success: true, eventId: clientEventId }) };
  };
  const [first, second] = await Promise.all([processOfflineQueue(owner), processOfflineQueue(owner)]);
  assert.equal(first.processed, 1);
  assert.equal(first.deferred, 1);
  assert.deepEqual(second, first);
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual((await getOfflineQueuedSafetyEvents(owner)).map(report => report.id), ['second']);
  const stale = await processOfflineQueue({ ...owner, authUid: 'original' });
  assert.equal(stale.reason, 'auth_required');
  assert.equal(fetchCalls.length, 1);
});

test('stopping during disconnect registration suppresses the pending GPS write', async () => {
  authenticate();
  let started;
  let release;
  const registered = new Promise(resolve => { started = resolve; });
  disconnectHook = () => new Promise(resolve => { release = resolve; started(); });
  const write = updateLiveLocationSharing('TOUR-1', 'auth-user', true, {
    latitude: 56, longitude: -4, accuracy: 4,
  });
  await registered;
  const stop = updateLiveLocationSharing('TOUR-1', 'auth-user', false);
  release();
  assert.deepEqual(await Promise.all([write, stop]), [false, true]);
  assert.equal(firebaseWrites.some(entry => entry.value?.coords), false);
  assert.equal(firebaseWrites.at(-2).path, 'tours/TOUR-1/liveTracking/auth-user');
  assert.equal(firebaseWrites.at(-1).path.endsWith(':onDisconnectCancel'), true);
});

test('a late GPS subscription is removed without publishing after the screen closes', async t => {
  authenticate();
  let removed = 0;
  const context = {
    tourId: 'TOUR-1', userId: 'auth-user', mountedRef: { current: true },
    liveLocationSharingRef: { current: false }, locationWatchRef: { current: null },
    activeLiveLocationScopeRef: { current: null }, setCurrentCoords: () => {},
    setLocationAccuracy: () => {}, setLiveLocationUpdating: () => {},
  };
  const nativeLocation = locationApi;
  t.mock.method(nativeLocation, 'getCurrentPositionAsync', async () => ({
    coords: { latitude: 56, longitude: -4, accuracy: 4 },
  }));
  t.mock.method(nativeLocation, 'watchPositionAsync', async () => {
    context.mountedRef.current = false;
    return { remove: () => { removed++; } };
  });
  await createSosActions(context).toggleLiveLocation(true);
  assert.equal(removed, 1);
  assert.equal(context.locationWatchRef.current, null);
  assert.deepEqual(firebaseWrites, []);
});
test('a cancelled SOS cannot pass its delayed coordinates to a later countdown', async t => {
  const context = {
    ...scope('passenger-a'), mode: 'passenger', emergencyNumber: '999',
    trustedContacts: [], mountedRef: { current: true },
    sosTimerRef: { current: null }, sosCoordsRef: { current: null }, sosCountdownRef: { current: 5 },
    setSosActive: () => {}, setSosCountdown: () => {}, setLocationAccuracy: () => {},
  };
  const actions = createSosActions(context);
  let resolveFirst;
  const pending = new Promise(resolve => { resolveFirst = resolve; });
  const gps = t.mock.method(locationApi, 'getCurrentPositionAsync', () => pending);
  const first = actions.startSOS();
  await new Promise(resolve => setImmediate(resolve));
  actions.cancelSOS();
  gps.mock.mockImplementation(async () => ({ coords: { latitude: 56, longitude: -4 } }));
  t.after(() => actions.cancelSOS());
  await actions.startSOS();
  resolveFirst({ coords: { latitude: 57, longitude: -5 } });
  await first;
  assert.deepEqual(context.sosCoordsRef.current, { latitude: 56, longitude: -4 });
  assert.equal(fetchCalls.length, 0);
});
