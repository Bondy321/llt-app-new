'use strict';

const { randomUUID } = require('node:crypto');
const { isValidFirebaseKey } = require('../../infrastructure/database/firebaseKey');
const { transactExistingRecord } = require('../../infrastructure/database/existingRecordTransaction');
const { buildPassengerSafeItinerary, contentRevision, evaluateItineraryRelease,
  londonDay, shiftDay } = require('../itinerary-release/public');

const fail = code => { throw Object.assign(new Error(code), { code }); };

function reviewRow(tourId, tour, nowMs) {
  const { startDate, releaseDate, daysUntilStart, sourceStatus, decision, revision, state, canApprove }
    = evaluateItineraryRelease(tour, nowMs);
  return {
    tourId, name: String(tour.name || tourId), tourCode: String(tour.tourCode || tourId),
    startDate, releaseDate, daysUntilStart, sourceStatus, decision, revision, state, canApprove,
    itinerary: buildPassengerSafeItinerary(tour.itinerary),
  };
}

// Use the canonical UTC-midnight index. Page through ties by Firebase key
// rather than truncating a day with more than one coach.
async function listItineraries(db, nowMs) {
  const today = londonDay(nowMs);
  const last = Date.parse(shiftDay(today, 30));
  const index = db.ref('tours').orderByChild('startDateEpochMs');
  let cursor = Date.parse(shiftDay(today, -100));
  let key;
  const tours = [];
  for (;;) {
    const query = key ? index.startAfter(cursor, key) : index.startAt(cursor);
    const page = await query.endAt(last).limitToFirst(25).once('value');
    let count = 0;
    page.forEach(child => {
      const tour = child.val();
      count += 1;
      cursor = tour.startDateEpochMs;
      key = child.key;
      if (tour.isActive === false || tour.sourceLifecycle?.status === 'cancelled') return;
      const row = reviewRow(key, tour, nowMs);
      if (row.daysUntilStart < 0
        && evaluateItineraryRelease(tour, nowMs).endDate < today) return;
      tours.push(row);
    });
    if (count < 25) return { today, tours };
  }
}

async function reviewItinerary({ db, body, nowMs, authUid }) {
  const { tourId, mode, revision } = body;
  if (!isValidFirebaseKey(tourId) || !['approved', 'withheld', 'auto'].includes(mode)
    || typeof revision !== 'string' || !/^[0-9a-f]{64}$/u.test(revision)) fail('INVALID_INPUT');
  const reviewId = randomUUID();
  // Compare and write against the same tour, including concurrent driver edits,
  // revocations and source publications. Never recreate a deleted departure.
  const result = await transactExistingRecord(db.ref('tours/' + tourId), current => {
    const release = evaluateItineraryRelease(current, nowMs);
    if (release.revision !== revision) return undefined;
    if (mode === 'approved' && !release.canApprove) fail('ITINERARY_NOT_READY');
    return { ...current, itineraryRelease: {
      mode, revision: contentRevision(current), reviewId, reviewedAtMs: nowMs, reviewedBy: authUid,
    } };
  });
  if (!result.applied) fail('ITINERARY_CHANGED');
  return { tour: reviewRow(tourId, result.snapshot.val(), nowMs) };
}

async function manageReview({ db, authUid, body, nowMs = Date.now() }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('INVALID_INPUT');
  if (body.action === 'list' && Object.keys(body).length === 1) return listItineraries(db, nowMs);
  if (body.action === 'review' && Object.keys(body).every(k => ['action', 'tourId', 'revision', 'mode'].includes(k))) {
    return reviewItinerary({ db, authUid, body, nowMs });
  }
  return fail('INVALID_INPUT');
}

module.exports = { reviewRow, manageReview };
