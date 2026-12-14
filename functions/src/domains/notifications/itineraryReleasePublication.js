'use strict';

// @ts-check

const { randomUUID } = require('node:crypto');
const { transactExistingRecord } = require('../../infrastructure/database/existingRecordTransaction');
const { isValidFirebaseKey } = require('../../infrastructure/database/firebaseKey');
const { londonDay, readItineraryRelease, shiftDay } = require('../itinerary-release/public');
const { incrementTourSignal } = require('../passenger-trip/public');
const { RELEASE_ROOT, earliestItineraryPush, publishedDigest } = require('./itineraryDeliveryAuthority');
const { buildNotificationJobId, enqueueNotificationJob } = require('./notificationJobs');
const { buildItineraryNotificationJob } = require('./notificationProducerJobs');
const {
  buildTourNotificationRecord,
  enqueueNotificationReadCleanupJobs,
  persistTourNotification,
  summarizeItineraryChange,
} = require('./notificationState');

// The delivery outbox stores no itinerary text. A new publication gets a
// stable source id before any external writes, including A -> B -> A edits.
// Replaying the outbox repairs the handoff without creating a second push.
const planPublication = (previous, release, nowMs, restoreUnsent = false) => {
  if (release.transient) return null;
  const digest = publishedDigest(release, nowMs);
  const changed = digest && (digest !== previous?.digest || restoreUnsent);
  if (!changed && Boolean(previous?.visible) === Boolean(digest)) return previous?.pending ? previous : null;
  if (!previous && release.startDate < londonDay(nowMs)) return null;
  const sequence = Math.max(nowMs, Number(previous?.sequence || 0) + 1);
  const base = { schemaVersion: 1, sequence, visible: Boolean(digest), pending: true };
  if (!changed) return { ...previous, ...base };
  return {
    ...base, digest, sourceId: `release_v1_${randomUUID()}`, createdAtMs: nowMs,
    dueAtMs: earliestItineraryPush(nowMs), updated: restoreUnsent ? previous.updated : Boolean(previous?.digest),
  };
};

// A hold covering the first scheduled push can expire its queued job.
// Only replace it when the worker explicitly proved no fanout took place.
const canRestoreUnsent = async (db, tourId, previous, release, nowMs) => {
  if (!previous || previous.visible || previous.digest !== publishedDigest(release, nowMs)) return false;
  const jobId = buildNotificationJobId('itinerary_semantic_change', `${tourId}:${previous.sourceId}`);
  const job = (await db.ref(`notification_jobs_v2/${jobId}`).once('value')).val();
  return job?.status === 'expired' && job.releaseWithdrawnBeforeFanout === true;
};

const storePlan = async (ref, previous, next) => {
  if (previous === next) return true;
  if (!previous) {
    const result = await ref.transaction(current => current ? undefined : next, undefined, false);
    return result.committed;
  }
  const result = await transactExistingRecord(ref, current => (
    current.sequence === previous.sequence && current.sourceId === previous.sourceId ? next : undefined
  ));
  return result.applied;
};

// Remove withdrawn availability notices, leaving announcements and driver
// notices intact. The cutoff protects a successor if a delivery is delayed.
const withdrawNotices = async (db, tourId, sequence, onlySource = null) => {
  const ref = db.ref(`tour_notifications/${tourId}`);
  const ids = Object.entries((await ref.once('value')).val() || {})
    .filter(([, row]) => row?.type === 'itinerary' && row.createdAtMs < sequence
      && (!onlySource || row.sourceId === onlySource))
    .map(([id]) => id);
  if (!ids.length) return;
  await enqueueNotificationReadCleanupJobs({ db, tourId, noticeIds: ids });
  await transactExistingRecord(ref, current => {
    const next = { ...current };
    for (const id of ids) {
      if (next[id]?.type === 'itinerary' && next[id].createdAtMs < sequence) delete next[id];
    }
    return next;
  });
};

const samePublication = (current, next) => current?.sequence === next.sequence && current.sourceId === next.sourceId;

const publishIfCurrent = async (db, tourId, ref, next, release) => {
  const result = next.visible
    ? await publishNotice(db, tourId, release, next)
    : await withdrawNotices(db, tourId, next.sequence);
  const completion = await transactExistingRecord(ref, actual => samePublication(actual, next)
    ? { ...actual, pending: false, handedOff: Boolean(actual.handedOff || result?.jobId) } : undefined);
  if (next.visible && !completion.applied) {
    // A concurrent hold or deletion may finish while our notice write is
    // delayed. Withdraw only our stale record, never a newer publication.
    await withdrawNotices(db, tourId, next.sequence + 1, next.sourceId);
  }
  return { visible: next.visible, jobId: result?.jobId || null, created: Boolean(result?.created) };
};

const publishNotice = async (db, tourId, release, state) => {
  const { sourceId, createdAtMs, dueAtMs, sequence } = state;
  const change = state.updated
    ? { title: 'Itinerary updated', body: 'Your itinerary details have changed. Tap to review the latest schedule.' }
    : summarizeItineraryChange({}, release.itinerary);
  const notice = buildTourNotificationRecord({
    type: 'itinerary', tourId, sourceId, title: change.title, body: change.body,
    screen: 'Itinerary', createdAtMs: sequence, priority: 'high',
  });
  await persistTourNotification({ db, record: notice });
  // Restoring an identical letter can reinstate the in-app notice, but
  // must not recreate a completed or retention-compacted push job.
  if (state.handedOff) return null;
  const job = buildItineraryNotificationJob({
    tourId, sourceId, change, noticeId: notice.noticeId, nowMs: createdAtMs, sourceOrderMs: sequence,
  });
  return enqueueNotificationJob({ db, job: { ...job, availableAtMs: dueAtMs } });
};

// Daily status writes cover the entire future programme. Indexed departures
// outside the window with no prior publication need no expensive letter reads.
const outsideWindow = async (db, tourId, nowMs) => {
  const index = (await db.ref(`tours/${tourId}/startDateEpochMs`).once('value')).val();
  return Number.isSafeInteger(index)
    && (index < Date.parse(londonDay(nowMs)) || index > Date.parse(shiftDay(londonDay(nowMs), 3)));
};

const refreshPassengerSignal = async (db, tourId, ref, next) => {
  const source = db.ref(`tours/${tourId}/tourCode`);
  if ((await source.once('value')).exists()) {
    await incrementTourSignal(db, tourId, 'itinerary');
    if ((await source.once('value')).exists()) return true;
    await db.ref(`passenger_trip_signals/v1/tours/${tourId}`).remove();
  }
  // A deletion can race the first outbox insert. Do not revive its state.
  await transactExistingRecord(ref, actual => samePublication(actual, next) ? null : undefined);
  return false;
};

// Check current canonical data, never the triggering snapshot. Cloud events
// can be retried, delayed and delivered out of order relative to the sweep.
const reconcileItineraryPublication = async ({ db, tourId, nowMs = Date.now() }) => {
  if (!isValidFirebaseKey(tourId)) return null;
  const ref = db.ref(`${RELEASE_ROOT}/${tourId}`);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const previous = (await ref.once('value')).val();
    if (!previous && await outsideWindow(db, tourId, nowMs)) return null;
    const release = await readItineraryRelease({ db, tourId, nowMs });
    const restoreUnsent = await canRestoreUnsent(db, tourId, previous, release, nowMs);
    const next = planPublication(previous, release, nowMs, restoreUnsent);
    if (!next) return null;
    if (!await storePlan(ref, previous, next)) continue;
    const latest = await readItineraryRelease({ db, tourId, nowMs });
    if (latest.transient) return null;
    if (publishedDigest(latest, nowMs) !== (next.visible ? next.digest : null)) continue;
    const current = (await ref.once('value')).val();
    if (!current?.pending || !samePublication(current, next)) continue;
    if (!await refreshPassengerSignal(db, tourId, ref, next)) return null;
    return publishIfCurrent(db, tourId, ref, next, latest);
  }
  throw new Error('Itinerary release changed during reconciliation');
};

module.exports = { planPublication, reconcileItineraryPublication };
