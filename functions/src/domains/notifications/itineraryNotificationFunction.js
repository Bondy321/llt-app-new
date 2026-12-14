'use strict';

// @ts-check

const { onValueWritten } = require('firebase-functions/v2/database');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { admin } = require('../../bootstrap/firebaseAdmin');
const { log } = require('../../infrastructure/logging/safeLogger');
const { londonDay } = require('../itinerary-release/public');
const { handlePassengerTripTourSignal } = require('../passenger-trip/public');
const { reconcileItineraryPublication } = require('./itineraryReleasePublication');
const { mapWithConcurrency } = require('./notificationWorkerUtils');

const options = {
  region: 'europe-west1', instance: 'loch-lomond-travel-default-rtdb', maxInstances: 10, retry: true,
};
const PAGE_SIZE = 12;

const enqueueItineraryEvent = (event, db = admin.database(), nowMs = Date.now()) => (
  reconcileItineraryPublication({ db, tourId: event.params.tourId, nowMs })
);

const sendItineraryNotification = onValueWritten({
  ...options, ref: '/tours/{tourId}/itinerary',
}, event => enqueueItineraryEvent(event));

// Listen only to the fields affecting release. A parent tour listener would
// also run on every GPS, participant, chat or manifest change.
// Release checks can change without changing a letter's digest, for example
// when a passenger checks during an import or staff review a tour underway
// before the first publication. Refresh those readers without a second push.
async function reconcileReleaseInput(event, db = admin.database(), nowMs = Date.now()) {
  const result = await enqueueItineraryEvent(event, db, nowMs);
  if (!result) {
    const tourId = event.params.tourId;
    const start = (await db.ref(`tours/${tourId}/startDateEpochMs`).once('value')).val();
    if (Number.isFinite(start) && start <= Date.parse(londonDay(nowMs)) + 3 * 86400000) {
      await handlePassengerTripTourSignal({ event, db, part: 'itinerary', releaseInput: true });
    }
  }
  return result;
}

const watch = field => onValueWritten({
  ...options, ref: `/tours/{tourId}/${field}`,
}, event => reconcileReleaseInput(event));
const reconcileItineraryDecision = watch('itineraryRelease');
// A review flag or rendering key can change while the status remains ready.
const reconcileItinerarySource = watch('itinerarySource');
const reconcileItineraryMetadata = watch('itineraryMetadata');
const reconcileItineraryNotes = watch('driver_itinerary');
const reconcileItineraryLifecycle = watch('sourceLifecycle/status');
const reconcileItineraryDate = watch('startDateISO');
const reconcileItineraryRoster = onValueWritten({
  ...options, ref: '/tours/{tourId}/rosterSync/state',
}, event => event.data.after.val() === 'updating' ? null : reconcileReleaseInput(event));

// Index values encode civil dates as UTC midnight, independently of the
// London clock. Read only the four relevant dates and paginate equal keys.
const sweepItineraryReleases = async ({ db = admin.database(), nowMs = Date.now() } = {}) => {
  const start = Date.parse(`${londonDay(nowMs)}T00:00:00Z`);
  const end = start + 3 * 86_400_000;
  let cursor = null;
  let checked = 0;
  let failures = 0;
  let created = 0;
  do {
    const query = db.ref('tours').orderByChild('startDateEpochMs');
    const page = await (cursor ? query.startAfter(cursor.value, cursor.key) : query.startAt(start))
      .endAt(end).limitToFirst(PAGE_SIZE).once('value');
    const ids = [];
    page.forEach(child => {
      ids.push(child.key);
      cursor = { value: child.val().startDateEpochMs, key: child.key };
    });
    await mapWithConcurrency(ids, 3, async tourId => {
      try {
        const result = await reconcileItineraryPublication({ db, tourId, nowMs });
        if (result?.created) created += 1;
      } catch (error) {
        failures += 1;
        log.error('Itinerary release check failed', error, { tourId });
      }
    });
    checked += ids.length;
    if (ids.length < PAGE_SIZE) break;
  } while (cursor);
  log.info('Itinerary release sweep complete', { checked, created, failures });
  if (failures) throw new Error('Itinerary release sweep needs retry');
  return { checked, created };
};

const releasePassengerItineraries = onSchedule({
  region: 'europe-west1', timeZone: 'Europe/London', schedule: '0 * * * *',
  maxInstances: 1, concurrency: 1, timeoutSeconds: 300, retryCount: 2,
}, async () => { await sweepItineraryReleases(); });

module.exports = {
  enqueueItineraryEvent, reconcileItineraryDecision, reconcileItinerarySource,
  reconcileItineraryMetadata, reconcileItineraryNotes, reconcileItineraryLifecycle,
  reconcileItineraryDate, reconcileItineraryRoster, reconcileItineraryPublication,
  reconcileReleaseInput, releasePassengerItineraries, sendItineraryNotification, sweepItineraryReleases,
};
