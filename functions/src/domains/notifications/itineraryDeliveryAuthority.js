'use strict';

// @ts-check

const { createHash } = require('node:crypto');
const { isValidFirebaseKey } = require('../../infrastructure/database/firebaseKey');
const { londonDay, readItineraryRelease } = require('../itinerary-release/public');
const { NOTIFICATION_TYPES } = require('./notificationDeliveryPolicy');

const RELEASE_ROOT = 'itinerary_release_notifications/v1';
const londonHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', hourCycle: 'h23', hour: '2-digit',
});

// London is on GMT or BST. At 08:00 the offset is unambiguous even on
// clock-change Sundays. Keep midnight availability separate from the push.
const earliestItineraryPush = (nowMs) => {
  const eightUtc = Date.parse(`${londonDay(nowMs)}T08:00:00Z`);
  const offsetHours = Number(londonHour.format(eightUtc)) - 8;
  return Math.max(nowMs, eightUtc - offsetHours * 3_600_000);
};

// Only compare what passengers can see. Revision counters, generation
// timestamps and hashes can all change during a no-op reimport.
const itineraryDigest = ({ startDate, itinerary }) => createHash('sha256')
  .update(JSON.stringify({
    startDate, title: itinerary.title, days: itinerary.days, warnings: itinerary.warnings,
  }, (_key, part) => {
    if (typeof part === 'string') return part.replace(/\s+/gu, ' ').trim();
    if (!part || typeof part !== 'object' || Array.isArray(part)) return part;
    return Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]]));
  })).digest('hex');

const publishedDigest = (release, nowMs) => release.released && release.itinerary?.days?.length
  && release.startDate && (release.endDate || release.startDate) >= londonDay(nowMs)
  ? itineraryDigest(release) : null;

// Covers older queued jobs, jobs coalescing during fanout, admin requeues,
// and receipt retries. A submittable job must still be the exact current
// publication and have a live matching release, even if a trigger is delayed.
const checkItineraryDelivery = async (db, job, nowMs) => {
  if (job.notificationType !== NOTIFICATION_TYPES.ITINERARY_CHANGE) return 'allow';
  const { tourId } = job;
  if (!isValidFirebaseKey(tourId)) return 'withdrawn';
  const state = (await db.ref(`${RELEASE_ROOT}/${tourId}`).once('value')).val();
  if (!state?.visible || !state.digest || !state.sourceId || !Number.isSafeInteger(state.dueAtMs)
    || job.sourceId !== `${tourId}:${state.sourceId}`) return 'withdrawn';
  if (state.dueAtMs > nowMs) return 'defer';
  const release = await readItineraryRelease({ db, tourId, nowMs });
  if (release.transient) return 'defer';
  return publishedDigest(release, nowMs) === state.digest ? 'allow' : 'withdrawn';
};

// No provider call took place. A concurrent import is recoverable. A hold,
// replacement or revocation cancels this generation, including receipt retries.
const suppressItineraryAttempt = (transition, db, attempt, gate, nowMs) => {
  const accepted = attempt.ticketStatus === 'ticket_accepted';
  const patch = gate === 'defer' ? {
    status: 'retrying', retryable: true, availableAtMs: nowMs + 60_000, safeErrorCode: 'ITINERARY_PENDING',
  } : {
    status: accepted ? 'provider_rejected' : 'ticket_rejected', retryable: false,
    ticketStatus: accepted ? 'ticket_accepted' : 'ticket_rejected',
    receiptStatus: accepted ? 'provider_rejected' : 'not_requested', safeErrorCode: 'ITINERARY_WITHDRAWN',
  };
  return transition(db, attempt.attemptId, attempt, {
    ...patch, submissionLease: null, retryLease: null, requestStartedAtMs: null,
    attemptNumber: Math.max(0, Number(attempt.attemptNumber || 1) - 1),
  }, nowMs);
};

module.exports = { RELEASE_ROOT, checkItineraryDelivery, earliestItineraryPush, publishedDigest, suppressItineraryAttempt };
