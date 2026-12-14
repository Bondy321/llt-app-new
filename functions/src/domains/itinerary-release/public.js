'use strict';

const { buildPassengerSafeItinerary, compactDefined } = require('./projection');
const { contentRevision, evaluateItineraryRelease, londonDay, shiftDay } = require('./policy');
const { fingerprint } = require('./sourceHash');

const GUARDS = ['itineraryRelease', 'startDate', 'endDate', 'startDateISO', 'endDateISO',
  'startDateEpochMs', 'endDateEpochMs', 'isActive', 'sourceLifecycle', 'rosterSync',
  'itinerarySource', 'itineraryMetadata', 'name', 'tourCode', 'days'];

async function readLeaves(db, tourId, keys) {
  const entries = await Promise.all(keys.map(async key => {
    const snap = await db.ref('tours/' + tourId + '/' + key).once('value');
    return [key, snap.val() ?? null];
  }));
  return Object.fromEntries(entries);
}

// Never fetch the participant tree, operational data or service contracts.
// Bracket the letter read so an import, hold or postponement cannot authorize
// combining the old letter with new release conditions.
async function readItineraryRelease({ db, tourId, nowMs = Date.now() }) {
  let before = await readLeaves(db, tourId, GUARDS);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const data = await readLeaves(db, tourId, ['itinerary', 'driver_itinerary']);
    const after = await readLeaves(db, tourId, GUARDS);
    if (fingerprint(before) === fingerprint(after)) {
      return evaluateItineraryRelease({ ...after, ...data }, nowMs);
    }
    before = after;
  }
  return { ...evaluateItineraryRelease(before, nowMs), transient: true, state: 'pending' };
}

module.exports = {
  buildPassengerSafeItinerary, compactDefined, contentRevision, evaluateItineraryRelease,
  londonDay, readItineraryRelease, shiftDay,
};
