const assert = require('node:assert/strict');
const test = require('node:test');

process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-llt-audience-authority' });

const {
  loadNotificationAudiencePage,
  normalizeNotificationDevice,
} = require('../functions/src/domains/notifications/notificationAudiencePage');
const {
  buildMigrationState,
  buildNotificationDeviceProjection,
  closeAdminApps,
  parseArgs,
  readUserPage,
  migratePage,
} = require('../functions/scripts/migrateNotificationDevices');

const token = 'ExponentPushToken[canonical-authority-token]';

const snapshot = (value) => ({
  exists: () => value !== null && value !== undefined,
  val: () => value ?? null,
});

const createAudienceDb = ({ users = {}, devices = {}, migration = {} } = {}) => ({
  ref(pathName) {
    if (pathName === 'users') {
      let after = null;
      let limit = Infinity;
      const query = {
        orderByKey: () => query,
        startAfter: (value) => { after = value; return query; },
        limitToFirst: (value) => { limit = value; return query; },
        once: async () => snapshot(Object.fromEntries(Object.entries(users)
          .filter(([uid]) => !after || uid > after)
          .slice(0, limit))),
      };
      return query;
    }
    if (pathName === 'notification_migrations/device_registry_v1') {
      return { once: async () => snapshot(migration) };
    }
    if (pathName.startsWith('notification_devices/')) {
      const uid = pathName.split('/').at(-1);
      return { once: async () => snapshot(devices[uid]) };
    }
    throw new Error(`Unexpected path ${pathName}`);
  },
});

test('canonical explicit values never fall back to legacy delivery authority', () => {
  const legacy = {
    pushToken: token,
    pushTokenStatus: 'ACTIVE',
    pushPermissionState: 'granted',
    deviceOS: 'ios',
    preferences: { marketing: { day_trips: true } },
  };
  const cases = [
    { pushToken: null, status: 'inactive', permissionState: 'granted', operationalEligible: false },
    { pushToken: token, status: 'active', permissionState: 'denied', operationalEligible: false },
    { pushToken: token, status: 'active', permissionState: 'blocked', operationalEligible: false },
    { pushToken: null, status: 'revoked', permissionState: 'unavailable', operationalEligible: false },
  ];
  cases.forEach((device) => {
    const normalized = normalizeNotificationDevice({ authUid: 'uid-1', source: 'device', device }, legacy);
    assert.equal(normalized.pushToken, typeof device.pushToken === 'string' ? device.pushToken : '');
    assert.equal(normalized.permissionState, device.permissionState);
    assert.equal(normalized.operationalEligible, false);
    assert.deepEqual(normalized.marketingPreferences, {});
  });
});

test('legacy phase excludes every UID that has a canonical record', async () => {
  const db = createAudienceDb({
    users: { canonical: { pushToken: token }, legacyOnly: { pushToken: token } },
    devices: { canonical: { pushToken: null, operationalEligible: false } },
  });
  const page = await loadNotificationAudiencePage(db, 'users|', 100);
  assert.deepEqual(page.candidates.map((candidate) => candidate.authUid), ['legacyOnly']);
});

test('completed migration switch disables the legacy audience phase', async () => {
  const db = createAudienceDb({
    users: { legacyOnly: { pushToken: token } },
    migration: { completed: true, legacyFallbackEnabled: false },
  });
  const page = await loadNotificationAudiencePage(db, 'users|', 100);
  assert.deepEqual(page, { phase: 'users', candidates: [], nextCursor: null, exhausted: true });
});

test('migration cutoff is explicit and projections preserve normal logout marketing semantics', () => {
  assert.equal(parseArgs(['--apply', '--disable-legacy-fallback']).disableLegacyFallback, true);
  const projection = buildNotificationDeviceProjection({
    authUid: 'uid-1',
    profile: {
      pushToken: token,
      pushTokenStatus: 'ACTIVE',
      pushPermissionState: 'granted',
      preferences: { marketing: { day_trips: true } },
    },
    session: null,
    nowMs: 1_800_000_000_000,
  });
  assert.equal(projection.device.operationalEligible, false);
  assert.equal(projection.device.marketingEligible, true);
});

test('migration CLI closes every Firebase Admin app so the process can terminate', async () => {
  const deleted = [];
  await closeAdminApps({
    apps: [
      { delete: async () => deleted.push('primary') },
      { delete: async () => deleted.push('secondary') },
    ],
  });
  assert.deepEqual(deleted.sort(), ['primary', 'secondary']);
});

test('migration state initializes safely when the RTDB transaction starts from null', () => {
  assert.deepEqual(buildMigrationState({
    current: null,
    disableLegacyFallback: false,
    migrationComplete: true,
    nextCursor: null,
    nowMs: 1_800_000_000_000,
  }), {
    schemaVersion: 1,
    completed: true,
    legacyFallbackEnabled: true,
    lastCursor: null,
    updatedAtMs: 1_800_000_000_000,
    completedAtMs: 1_800_000_000_000,
  });
});

const { createNotificationRetentionMemoryDb } = require('./helpers/notificationRetentionMemoryDb');
const { enqueueCategoryBroadcastEvent } = require('../functions/src/domains/notifications/broadcastFunctions');
const { enqueueChatEvent } = require('../functions/src/domains/notifications/chatNotificationFunctions');
const { syncNotificationSourceStatus } = require('../functions/src/domains/notifications/notificationSourceStatus');
const { evaluateAudienceCandidate } = require('../functions/src/domains/notifications/notificationAudiencePage');
const { buildNotificationDeviceCleanupUpdates } = require('../functions/lib/appSessionCleanup');
const { summarizeItineraryChange } = require('../functions/src/domains/notifications/notificationState');
const { buildItineraryNotificationJob } = require('../functions/src/domains/notifications/notificationProducerJobs');
const { enqueueNotificationJob } = require('../functions/src/domains/notifications/notificationJobs');
const { buildNotificationQueueKey } = require('../functions/src/domains/notifications/notificationQueues');
const now = 1_800_000_000_000;

test('category source recovers after detail creation without extending TTL or regressing receipts', async () => {
  const params = { categoryKey: 'day_trips', broadcastId: 'announcement' };
  const source = { createdByUid: 'admin', createdAtMs: now, message: 'Local test', deliveryStatus: 'queued' };
  const event = { params, time: new Date(now).toISOString(), data: snapshot(source) };
  let fail = true;
  const db = createNotificationRetentionMemoryDb({ category_broadcasts: { day_trips: { announcement: source } } }, {
    beforeTransaction({ pathName }) {
      if (fail && pathName.startsWith('notification_jobs_v2/')) {
        fail = false;
        throw new Error('enqueue unavailable');
      }
    },
  });
  const run = nowMs => enqueueCategoryBroadcastEvent(event, { db, nowMs, verifyAuthor: async () => true });
  await assert.rejects(run(now + 10), /enqueue unavailable/);
  const detail = db.getAtPath('marketing_notification_details/announcement');
  const { jobId } = await run(now + 120000);
  const jobPath = 'notification_jobs_v2/' + jobId;
  const job = db.getAtPath(jobPath);
  assert.equal(job.expiresAtMs, now + 7 * 86400000);
  assert.equal(job.expiresAtMs, detail.expiresAtMs);
  assert.equal(job.navigation.expiresAtMs, job.expiresAtMs);
  const done = { ...job, status: 'provider_accepted', counts: { audience: 2, receiptAccepted: 2 }, completedAtMs: now + 150000 };
  await syncNotificationSourceStatus(db, done, now + 150000);
  assert.equal((await run(now + 240000)).created, false);
  const latest = db.getAtPath('category_broadcasts/day_trips/announcement');
  assert.equal(latest.deliveryStatus, 'provider_accepted');
  assert.equal(latest.providerAcceptedCount, 2);
  assert.equal(latest.deliveryCompletedAtMs, done.completedAtMs);
  assert.equal(db.getAtPath('marketing_notification_details/announcement').deliveryStatus, 'provider_accepted');
});

test('delayed chat activation cannot renew a stale message or trust a future handset clock', async () => {
  const db = createNotificationRetentionMemoryDb({});
  const message = { text: 'Hello', senderName: 'Guest', senderId: 'passenger', senderUid: 'guest', timestamp: now + 86400000 };
  const result = await enqueueChatEvent({ params: { tourId: 'T1', messageId: 'm1' }, data: snapshot(message),
    time: new Date(now).toISOString() }, false, { db, nowMs: now + 8 * 3600000 });
  const job = db.getAtPath('notification_jobs_v2/' + result.jobId);
  assert.equal(job.navigation.timestamp, now);
  assert.equal(job.expiresAtMs, now + 6 * 3600000);
  assert.equal(job.navigation.expiresAtMs, job.expiresAtMs);
});

test('preparing job replay retains original ordering and publishes a matching queue key', async () => {
  const make = nowMs => buildItineraryNotificationJob({ tourId: 'T1', sourceId: 'first', noticeId: 'n1',
    change: { title: 'Update', body: 'Open itinerary' }, nowMs });
  const original = { ...make(now), status: 'preparing' };
  const db = createNotificationRetentionMemoryDb({ notification_jobs_v2: { [original.jobId]: original } });
  const { job } = await enqueueNotificationJob({ db, job: make(now + 90000) });
  assert.equal(job.queueKey, buildNotificationQueueKey(now, job.jobId, job.queueVersion));
  assert.equal(db.getAtPath('notification_job_coalescing_v2/' + job.coalescingKey).sourceOrderMs, now);
});

test('a late driver-pack job cannot claim the next revision while it is preparing', async () => {
  const latest = { noticeId: 'new', notificationStatus: 'preparing' };
  const db = createNotificationRetentionMemoryDb({ driver_tour_pack_changes: { dep: { latest } } });
  const job = { jobId: 'old', sourceType: 'driver_tour_pack_revision', departureKey: 'dep',
    navigation: { noticeId: 'old' }, status: 'provider_accepted' };
  await syncNotificationSourceStatus(db, job, now);
  assert.deepEqual(db.getAtPath('driver_tour_pack_changes/dep/latest'), latest);
});

test('safety retries include current operations admins without tour membership and exclude removed admins', async () => {
  const db = createNotificationRetentionMemoryDb({ admin_users: { ops: true }, notification_devices: {
    ops: { pushToken: token, permissionState: 'granted', status: 'active', operationalEligible: false },
  } });
  const job = { audienceContract: 'indexed_v1', audienceType: 'safety', notificationType: 'critical_safety', tourId: 'tour' };
  const check = () => evaluateAudienceCandidate({ db, job, candidate: { authUid: 'ops' } });
  assert.equal((await check()).eligible, true);
  await db.ref('admin_users/ops').set(false);
  assert.equal((await check()).eligible, false);
});

test('ordinary logout preserves only the existing consent revision, revocation wins on retry', async () => {
  const preferences = { day_trips: true };
  const device = { registrationRevision: 8, pushToken: token, status: 'active', permissionState: 'granted',
    marketingEligible: true, marketingPreferences: preferences };
  const db = createNotificationRetentionMemoryDb({ notification_devices: { guest: device },
    notification_consents: { guest: { registrationRevision: 8, marketingPreferences: preferences } } });
  const input = { session: { authUid: 'guest', sessionId: 'old' }, notificationDevice: device, nowMs: now };
  await db.ref().update(buildNotificationDeviceCleanupUpdates(input));
  const membership = { schemaVersion: 1, registrationRevision: 9 };
  await db.ref('notification_marketing_audience/v1/day_trips/guest').set(membership);
  const job = { audienceContract: 'indexed_v1', audienceType: 'marketing', notificationType: 'future_tour_category_broadcast', categoryKey: 'day_trips' };
  const check = () => evaluateAudienceCandidate({ db, job, candidate: { authUid: 'guest' } });
  assert.equal((await check()).eligible, true);
  await db.ref('notification_consents/guest/registrationRevision').set(7);
  assert.equal((await check()).eligible, false);
  await db.ref('notification_consents/guest').set({ registrationRevision: 8, marketingPreferences: { day_trips: false } });
  assert.equal((await check()).eligible, false);
});

test('itinerary comparison sees late content changes and ignores property order', () => {
  const content = 'long schedule '.repeat(400);
  const before = { days: [{ day: 1, content, activities: [{ time: '09:00', stop: 'Oban' }] }] };
  const same = { days: [{ activities: [{ stop: 'Oban', time: '09:00' }], day: 1, content }] };
  assert.equal(summarizeItineraryChange(before, same).hasMeaningfulChange, false);
  same.days[0].activities[0].time = '10:00';
  assert.equal(summarizeItineraryChange(before, same).changedDayCount, 1);
});

test('legacy migration retains server cursor order and never recreates a deleted installation', async () => {
  const query = {
    orderByKey: () => query, limitToFirst: () => query, once: async () => ({
      forEach: visit => ['Z', 'a', 'b'].forEach(key => visit({ key, val: () => ({}) })),
    }),
  };
  const page = await readUserPage({ db: { ref: () => query }, pageSize: 2 });
  assert.deepEqual(page.entries.map(([key]) => key), ['Z', 'a']);
  assert.equal(page.nextCursor, 'a');
  const db = createNotificationRetentionMemoryDb({ notification_device_tombstones: { gone: { permanent: true } } });
  const profile = { pushToken: token, pushPermissionState: 'granted', preferences: { marketing: { day_trips: true } } };
  const result = await migratePage({ db, entries: [['gone', profile], ['current', profile]], apply: true, nowMs: now });
  assert.equal(result.created, 1);
  assert.equal(db.getAtPath('notification_devices/gone'), undefined);
  assert.equal(db.getAtPath('notification_consents/gone'), undefined);
  assert.equal(db.getAtPath('notification_devices/current').registrationRevision, 1);
  assert.equal(db.getAtPath('notification_consents/current').registrationRevision, 1);
});
