'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-llt-release-notifications' });
const { createNotificationRetentionMemoryDb } = require('./helpers/notificationRetentionMemoryDb');
const {
  enqueueItineraryEvent, reconcileItineraryPublication, reconcileReleaseInput, sweepItineraryReleases,
} = require('../functions/src/domains/notifications/itineraryNotificationFunction');
const {
  checkItineraryDelivery, earliestItineraryPush,
} = require('../functions/src/domains/notifications/itineraryDeliveryAuthority');
const { createPassengerTripSignalFunctions } = require('../functions/src/domains/passenger-trip/public');
const { buildTourDeletionUpdates } = require('../functions/src/domains/administration/tourDeletion');
const { validatePublicationPaths } = require('../functions/src/domains/administration/tourPublication');
const { QUEUE_ROOTS } = require('../functions/src/domains/notifications/notificationQueues');
const worker = require('../functions/src/domains/notifications/notificationWorker');

const midnight = Date.parse('2026-06-15T23:00:00Z');
const eight = Date.parse('2026-06-16T07:00:00Z');
const tourId = 'Skye';
const tour = (startDate = '2026-06-19') => ({
  tourCode: 'T1', isActive: true, startDate, startDateEpochMs: Date.parse(startDate),
  itinerary: { revision: 1, updatedBy: 'D', updatedAt: midnight - 1, days: [{ content: 'Our test itinerary' }] },
});
const fixture = (hooks) => createNotificationRetentionMemoryDb({ tours: { [tourId]: tour() } }, hooks);
const reconcile = (db, nowMs = eight) => reconcileItineraryPublication({ db, tourId, nowMs });
const jobs = db => Object.values(db.data.notification_jobs_v2 || {});
const notices = db => Object.values(db.data.tour_notifications?.Skye || {});
const signal = db => db.data.passenger_trip_signals?.v1?.tours?.Skye?.itinerary;

test('London calendar midnight publishes once and daytime push respects both clock changes', async () => {
  assert.equal(earliestItineraryPush(Date.parse('2026-03-29T00:00:00Z')), Date.parse('2026-03-29T07:00:00Z'));
  assert.equal(earliestItineraryPush(Date.parse('2026-10-24T23:00:00Z')), Date.parse('2026-10-25T08:00:00Z'));
  const db = fixture({ nullFirstTransactions: true });
  await enqueueItineraryEvent({ params: { tourId }, data: { after: { val: () => tour().itinerary } } }, db, midnight - 1);
  assert.deepEqual(jobs(db), []);
  assert.deepEqual(notices(db), []);
  assert.deepEqual(await sweepItineraryReleases({ db, nowMs: midnight }), { checked: 1, created: 1 });
  assert.equal(signal(db), 1);
  assert.equal(notices(db)[0].createdAtMs, midnight);
  assert.equal(notices(db)[0].title, 'Itinerary available');
  const [job] = jobs(db);
  assert.equal(job.availableAtMs, eight);
  assert.equal(db.data[QUEUE_ROOTS.fanout][job.queueKey].dueAtMs, eight);
  assert.equal(await checkItineraryDelivery(db, job, eight - 1), 'defer');
  assert.equal(await checkItineraryDelivery(db, job, eight), 'allow');
  await reconcile(db);
  assert.equal(jobs(db).length, 1);
  assert.equal(signal(db), 1);
  assert.ok(!JSON.stringify(db.data.itinerary_release_notifications).includes('Our test itinerary'));
});

test('held, stale, missing, conflicting, inactive, past and postponed tours do not notify', async () => {
  for (const overrides of [
    { itineraryRelease: { mode: 'withheld' } }, { itineraryRelease: { mode: 'approved', revision: 'stale' } },
    { itinerary: null }, { itinerarySource: { reviewRequired: true } }, { itinerarySource: { status: 'pending_generation' } },
    { isActive: false }, { sourceLifecycle: { status: 'cancelled' } }, { rosterSync: { state: 'updating' } },
    { startDateISO: '2026-06-20' }, { name: 'Mystery Tour' }, tour('2026-06-20'), tour('2026-06-15'),
    { ...tour('2026-06-15'), endDate: '2026-06-18' },
  ]) {
    const db = fixture();
    Object.assign(db.data.tours.Skye, overrides);
    assert.equal(await reconcile(db), null);
    assert.deepEqual(jobs(db), []);
    assert.deepEqual(notices(db), []);
  }
});

test('late release, metadata-only replay, content corrections, reversal and old event replay', async () => {
  const db = fixture();
  const source = db.data.tours.Skye;
  source.itinerarySource = { status: 'pending_generation' };
  await reconcile(db);
  source.itinerarySource.status = 'ready';
  const late = eight + 86_400_000;
  const first = await reconcile(db, late);
  assert.equal(first.created, true);
  assert.equal(jobs(db)[0].availableAtMs, late);
  Object.assign(source.itinerary, { updatedAt: late, revision: 2, internalNotes: 'private' });
  source.itinerary.days[0].content = '  Our   test itinerary  ';
  await reconcile(db, late + 1);
  assert.equal(jobs(db).length, 1);
  source.itinerary.days[0].content = 'Correction';
  const second = await reconcile(db, late + 2);
  assert.equal(second.created, true);
  assert.equal(jobs(db)[1].presentation.title, 'Itinerary updated');
  assert.equal(await checkItineraryDelivery(db, jobs(db)[0], late + 2), 'withdrawn');
  source.itinerary = tour().itinerary;
  const third = await reconcile(db, late + 3);
  assert.notEqual(third.jobId, first.jobId);
  await enqueueItineraryEvent({ params: { tourId }, data: { after: { val: () => null } } }, db, late + 4);
  assert.equal(jobs(db).length, 3);
  assert.equal(signal(db), 3);
  assert.equal(await checkItineraryDelivery(db, jobs(db)[2], late + 4), 'allow');
  assert.ok(!JSON.stringify(notices(db)).includes('Correction'));
});

test('withdrawal refreshes clients, removes only itinerary notices and fences legacy queued jobs', async () => {
  const db = fixture({ nullFirstTransactions: true });
  await reconcile(db);
  const [job] = jobs(db);
  db.data.tour_notifications.Skye.announcement = { type: 'announcement', createdAtMs: eight - 1 };
  const source = db.data.tours.Skye;
  assert.equal(await checkItineraryDelivery(db, { ...job, sourceId: 'old-format' }, eight), 'withdrawn');
  source.rosterSync = { state: 'updating' };
  assert.equal(await checkItineraryDelivery(db, job, eight), 'defer');
  await reconcile(db, eight + 1);
  assert.equal(signal(db), 1);
  source.rosterSync.state = 'ready';
  source.itineraryRelease = { mode: 'withheld' };
  assert.equal(await checkItineraryDelivery(db, job, eight), 'withdrawn');
  await reconcile(db, eight + 2);
  assert.equal(signal(db), 2);
  assert.deepEqual(notices(db).map(item => item.type), ['announcement']);
  assert.equal(Object.keys(db.data.notification_read_cleanup_jobs).length, 1);
  const result = await worker.runNotificationJob({ db, jobId: job.jobId, nowMs: eight + 3, expo: {} });
  assert.equal(result.status, 'expired');
  assert.equal(jobs(db).length, 1);
  source.itineraryRelease = { mode: 'auto' };
  await reconcile(db, eight + 4);
  assert.equal(signal(db), 3);
  assert.equal(jobs(db).length, 2, 'the first scheduled push never reached fanout and can be replaced');
  assert.equal(jobs(db)[1].presentation.title, 'Itinerary available');
  assert.equal(await checkItineraryDelivery(db, job, eight + 4), 'withdrawn');
  assert.equal(await checkItineraryDelivery(db, jobs(db)[1], eight + 4), 'allow');
  assert.equal(buildTourDeletionUpdates({ tourId })['itinerary_release_notifications/v1/Skye'], null);
});

test('tour publication can only delete its own release state under the deletion lease', () => {
  const validate = updates => validatePublicationPaths({ tourIds: [tourId], updates });
  assert.doesNotThrow(() => validate(buildTourDeletionUpdates({ tourId })));
  for (const updates of [
    { 'itinerary_release_notifications/v1/Other': null },
    { 'itinerary_release_notifications/v1/Skye': { visible: true } },
    { 'itinerary_release_notifications/v1/Skye/visible': null },
    { 'itinerary_release_notifications/v2/Skye': null },
  ]) assert.throws(() => validate(updates), /outside tour publication contract/u);
});

test('an interruption after notice creation repairs the same delivery under concurrent retries', async () => {
  let fail = true;
  const db = fixture({
    beforeTransaction({ pathName }) {
      if (fail && pathName.startsWith('notification_jobs_v2/')) {
        fail = false;
        throw new Error('lost queue connection');
      }
    },
  });
  await assert.rejects(reconcile(db), /lost queue connection/u);
  assert.equal(notices(db).length, 1);
  assert.equal(jobs(db).length, 0);
  await Promise.all([reconcile(db, eight + 1), reconcile(db, eight + 2)]);
  assert.equal(jobs(db).length, 1);
  assert.equal(jobs(db)[0].createdAtMs, eight);
  assert.equal(notices(db).length, 1);
  assert.equal(db.data.itinerary_release_notifications.v1.Skye.pending, false);
});

test('lifting a hold cannot send an already delivered itinerary again', async () => {
  const db = fixture();
  await reconcile(db);
  const job = jobs(db)[0];
  job.status = 'provider_accepted';
  job.counts.ticketAccepted = 1;
  db.data.tours.Skye.itineraryRelease = { mode: 'withheld' };
  await reconcile(db, eight + 1);
  db.data.tours.Skye.itineraryRelease = { mode: 'auto' };
  await reconcile(db, eight + 2);
  assert.equal(jobs(db).length, 1);
  assert.equal(jobs(db)[0].status, 'provider_accepted');
  assert.equal(notices(db).length, 1);
});

test('delayed first notice cannot resurrect a concurrent withdrawal or recreate deleted state', async () => {
  for (const action of ['hold', 'delete']) {
    let active = true;
    const db = fixture({
      async beforeTransaction({ pathName, data }) {
        if (!active || pathName !== 'tour_notifications/Skye') return;
        active = false;
        if (action === 'hold') {
          data.tours.Skye.itineraryRelease = { mode: 'withheld' };
          await reconcile(db, eight + 1);
        } else {
          await db.ref().update(buildTourDeletionUpdates({ tourId }));
        }
      },
    });
    await reconcile(db);
    assert.deepEqual(notices(db), []);
    for (const job of jobs(db)) assert.equal(await checkItineraryDelivery(db, job, eight + 2), 'withdrawn');
    if (action === 'delete') {
      assert.equal(signal(db), undefined);
      assert.equal(db.data.itinerary_release_notifications?.v1?.Skye, undefined);
    }
  }
});

test('hold and transient import between recipient selection and provider call stop the chunk and receipt retry', async () => {
  const db = fixture();
  await reconcile(db);
  const [job] = jobs(db);
  const recipient = { authUid: 'fake', tokenHash: 'opaque', token: 'ExponentPushToken[synthetic]' };
  const claimed = await worker.claimDeliveryAttempt(db, job, recipient, eight);
  const prepared = [{ recipient, claimed, message: worker.buildExpoPushMessage(job, recipient, eight) }];
  const expo = {
    chunkPushNotifications: messages => [messages],
    sendPushNotificationsAsync: () => assert.fail('an unavailable itinerary must not be sent'),
  };
  const confirmLease = () => { db.data.tours.Skye.rosterSync = { state: 'updating' }; };
  await worker.sendPreparedChunks(db, job, prepared, expo, eight, () => eight, confirmLease);
  const { attemptId } = claimed;
  const attempt = db.data.notification_delivery_attempts_v2[attemptId];
  assert.equal(attempt.status, 'retrying');
  assert.equal(attempt.safeErrorCode, 'ITINERARY_PENDING');
  assert.equal(attempt.attemptNumber, 0);
  db.data.tours.Skye.rosterSync.state = 'ready';
  db.data.tours.Skye.itineraryRelease = { mode: 'withheld' };
  const nowMs = attempt.availableAtMs;
  const result = await worker.retryNotificationDeliveryAttempt({
    db, job, attempt, attemptId, recipient, nowMs, expo, providerClock: () => nowMs,
  });
  assert.equal(result.reason, 'ITINERARY_UNAVAILABLE');
  const rejected = db.data.notification_delivery_attempts_v2[attemptId];
  assert.equal(rejected.safeErrorCode, 'ITINERARY_WITHDRAWN');
  assert.equal(rejected.retryable, false);
  assert.equal(rejected.status, 'ticket_rejected');
});

test('sweep paginates tied dates, bounded to today through UK day +3 and repairs a failed tour independently', async () => {
  let fail = true;
  const tours = Object.fromEntries(Array.from({ length: 13 }, (_, index) => ['T' + index, tour()]));
  const db = createNotificationRetentionMemoryDb({ tours: {
    ...tours, today: tour('2026-06-16'), later: tour('2026-06-20'), past: tour('2026-06-15'),
  } }, {
    beforeOnce({ pathName }) {
      if (fail && pathName === 'tours/T1/itinerary') { fail = false; throw new Error('transient'); }
    },
  });
  await assert.rejects(sweepItineraryReleases({ db, nowMs: midnight }), /needs retry/u);
  assert.equal(jobs(db).length, 13);
  assert.deepEqual(await sweepItineraryReleases({ db, nowMs: midnight + 1 }), { checked: 14, created: 1 });
  assert.equal(jobs(db).length, 14);
  assert.deepEqual(db.queryLog.filter(item => item.pathName === 'tours').map(row => row.returned), [12, 2, 12, 2]);
});

test('existing passenger date trigger reconciles without issuing extra unrelated alerts', async () => {
  const db = fixture();
  const calls = [];
  const handlers = createPassengerTripSignalFunctions({
    dbFactory: () => db, onValueWrittenFn: (_, handler) => handler,
    reconcileItinerary: async input => calls.push(input.tourId),
  });
  const event = { params: { tourId }, data: { before: { val: () => 'before' }, after: { val: () => 'after' } } };
  await handlers.projectPassengerTripTourStartDate(event);
  await handlers.projectPassengerTripTourActive(event);
  await handlers.projectPassengerTripTourDriverName(event);
  assert.deepEqual(calls, [tourId, tourId]);
});

test('finishing an import and withholding an underway first release refresh readers without extra pushes', async () => {
  const db = fixture();
  await reconcile(db);
  const event = { params: { tourId }, data: { before: { val: () => 'updating' }, after: { val: () => 'ready' } } };
  await reconcileReleaseInput(event, db, eight + 1);
  assert.equal(signal(db), 2);
  assert.equal(jobs(db).length, 1);
  const underway = fixture();
  Object.assign(underway.data.tours.Skye, tour('2026-06-15'), { endDate: '2026-06-18',
    itineraryRelease: { mode: 'withheld' } });
  await reconcileReleaseInput({ params: { tourId }, data: {
    before: { val: () => null }, after: { val: () => ({ mode: 'withheld' }) },
  } }, underway, eight);
  assert.equal(signal(underway), 1);
  assert.equal(jobs(underway).length, 0);
});
