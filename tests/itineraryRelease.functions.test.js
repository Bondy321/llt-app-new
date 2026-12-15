'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { evaluateItineraryRelease: evaluate, readItineraryRelease, londonDay } =
  require('../functions/src/domains/itinerary-release/public');
const { managedHash } = require('../functions/src/domains/itinerary-release/sourceHash');
const { manageReview, reviewRow } = require('../functions/src/domains/administration/itineraryReview');
const { buildPassengerSafeTour } = require('../functions/src/domains/passenger-auth/passengerProjection');
const { buildPassengerTripPart } = require('../functions/src/domains/passenger-trip/passengerTripContract');

const midnight = Date.parse('2026-06-30T23:00:00Z');
const reportDate = '2026-06-30';
// Golden hashes from llt-app-sync's Python producer (RTDB drops empty warnings).
const rawHash = '9a172091436ca2137305e4e9eb5e26f4d835b4fce08031f8ad7a65072ca03285';
const fixture = () => ({
  startDate: '04/07/2026', endDate: '04/07/2026', startDateISO: '2026-07-04',
  startDateEpochMs: Date.parse('2026-07-04'), days: 1, isActive: true, name: 'Island', tourCode: 'A',
  itinerary: { title: 'A trip', days: [{ day: 1, content: 'Castle   café' }] },
  driver_itinerary: 'Castle\n  café',
  itinerarySource: { schemaVersion: 1, status: 'ready', reportDate,
    departureHash: 'fd710ecc5b3d87d9f9b506595d91079b8c015ea37cfae0702e3898540a7eebe9' },
  rosterSync: { state: 'ready', reportDate },
  sourceLifecycle: { status: 'active', reportDate },
  itineraryMetadata: {
    schemaVersion: 1, driverSourceHash: rawHash, passengerSourceHash: rawHash,
    passengerGenerator: 'gemini', passengerHashVersion: 2,
    passengerItineraryHash: '0ab1d798878185ea50267762439393d60789b9ad4ed19cbaa5b25779b5ba20c1',
  },
});

test('login and snapshots unlock together at London midnight, including BST and year boundaries', () => {
  const tour = fixture();
  assert.equal(londonDay(midnight - 1), '2026-06-30');
  assert.equal(evaluate(tour, midnight - 1).state, 'scheduled');
  assert.equal(evaluate(tour, midnight - 1).itinerary, null);
  assert.equal(buildPassengerSafeTour('A', tour, midnight - 1).itinerary, undefined);
  const open = evaluate(tour, midnight);
  assert.equal(open.releaseDate, '2026-07-01');
  assert.equal(open.state, 'released');
  assert.deepEqual(buildPassengerSafeTour('A', tour, midnight).itinerary, open.itinerary);
  assert.equal(evaluate({ startDate: '01/01/2027' }, midnight).releaseDate, '2026-12-29');
  assert.equal(evaluate({ startDate: '02/03/2028' }, midnight).releaseDate, '2028-02-28');
  assert.equal(londonDay(Date.parse('2026-10-24T23:00:00Z')), '2026-10-25');
  assert.equal(londonDay(Date.parse('2026-03-29T23:00:00Z')), '2026-03-30');
});

test('release requires one consistent import and identical later slots preserve review and notification identity', () => {
  const tour = fixture();
  const morning = evaluate(tour, midnight);
  for (const hour of [7, 12, 16]) {
    for (const field of ['itinerarySource', 'sourceLifecycle', 'rosterSync']) tour[field].reportHour = hour;
    const next = evaluate(tour, midnight);
    assert.equal(next.released, true);
    assert.equal(next.revision, morning.revision);
    for (const field of ['itinerarySource', 'sourceLifecycle', 'rosterSync']) {
      for (const wrong of [hour === 7 ? 12 : 7, String(hour), null, undefined, 13]) {
        const mixed = { ...tour, [field]: { ...tour[field], reportHour: wrong } };
        const pending = evaluate(mixed, midnight);
        assert.equal(pending.transient, true);
        assert.equal(pending.canApprove, false);
        assert.equal(pending.itinerary, null);
        assert.equal(buildPassengerSafeTour('A', mixed, midnight).itinerary, undefined);
      }
    }
  }
  tour.rosterSync.reportDate = '2026-06-29';
  assert.equal(evaluate(tour, midnight).transient, true);
});

test('managed hash compatibility includes integer keys above nine and v1 omitted warnings', () => {
  assert.equal(managedHash({ days: Array.from({ length: 13 }, (_, i) => ({ day: i + 1, content: 'x' })) }, 2),
    'd3348cf489271f164a40614264d6cceb5d9c4e39a6113135daeca7f63f5d8284');
  const tour = fixture();
  tour.itineraryMetadata.passengerHashVersion = 1;
  tour.itineraryMetadata.passengerItineraryHash = 'ed250b39163b904fc6c2d8a716f5b3961689dff58e9857638cb97df7d84965db';
  assert.equal(evaluate(tour, midnight).released, true);
  tour.itinerary.days[0].content = 'Wrong tour';
  assert.equal(evaluate(tour, midnight).released, false);
});

test('pending, stale, cancelled, conflicting and malformed records never expose a retained draft', () => {
  const base = fixture();
  for (const patch of [
    { isActive: false }, { sourceLifecycle: { status: 'cancelled' } }, { name: 'Mystery day trip' },
    { itinerarySource: { ...base.itinerarySource, reviewRequired: true } }, { rosterSync: { state: 'updating' } },
    { startDate: '31/02/2026' }, { startDateEpochMs: 0 }, { startDateISO: '2026-07-05' },
    { itinerarySource: { status: 'pending_generation' } }, { itinerarySource: { status: 'operator_preserved' } },
    { itinerarySource: { status: 'missing_source' } }, { driver_itinerary: 'different notes' },
    { itineraryMetadata: null }, { name: 'Different departure' }, { days: 3 },
    { itineraryRelease: { mode: 'withheld' } }, { itineraryRelease: { mode: 'approved', revision: 'wrong' } },
    { itinerarySource: { ...base.itinerarySource, reportDate: '2026-06-09' } },
  ]) {
    const tour = { ...base, ...patch };
    assert.equal(evaluate(tour, midnight).itinerary, null, JSON.stringify(patch));
    assert.equal(buildPassengerSafeTour('A', tour, midnight).itinerary, undefined);
  }
});

test('the conditional itinerary version changes on rescheduling or withdrawal', () => {
  const { itinerary } = fixture();
  const { version } = buildPassengerTripPart('itinerary', itinerary, {}, '2026-07-04');
  const versions = { itinerary: version };
  assert.equal(buildPassengerTripPart('itinerary', itinerary, versions, '2026-07-04').status, 'unchanged');
  assert.equal(buildPassengerTripPart('itinerary', itinerary, versions, '2026-07-03').status, 'value');
  assert.equal(buildPassengerTripPart('itinerary', null, versions).status, 'absent');
});

test('a report from early in preparation week or an old driver stamp cannot release automatically', () => {
  const tour = fixture();
  for (const field of ['sourceLifecycle', 'rosterSync', 'itinerarySource']) tour[field].reportDate = '2026-06-28';
  assert.equal(evaluate(tour, midnight).state, 'unverified');
  Object.assign(tour.itinerary, { revision: 2, updatedBy: 'D', updatedAt: Date.parse('2026-04-01') });
  assert.equal(evaluate(tour, midnight).released, false);
  tour.itinerary.updatedAt = midnight;
  assert.equal(evaluate(tour, midnight).released, true);
  tour.itineraryRelease = { mode: 'withheld' };
  assert.equal(evaluate(tour, midnight).released, false);
});

function harness(tour) {
  const db = { ref(path) {
    const field = path.split('/')[2];
    return {
      once: async () => ({ val: () => tour[field] }),
      transaction: async cb => {
        assert.equal(path, 'tours/A');
        assert.equal(cb(null), null);
        const next = cb(tour);
        if (next) Object.assign(tour, next);
        return { committed: Boolean(next), snapshot: { val: () => tour } };
      },
    };
  } };
  return {
    db, row: now => reviewRow('A', tour, now ?? midnight),
    review: (mode, revision, nowMs = midnight) => manageReview({
      db, authUid: 'staff', nowMs, body: { action: 'review', mode, tourId: 'A', revision },
    }),
  };
}

test('staff see the safe draft and can hold, approve and reset only the reviewed version', async () => {
  const tour = fixture();
  tour.itinerarySource.status = 'operator_preserved';
  const { row, review } = harness(tour);
  const before = row(midnight - 1);
  assert.equal(before.state, 'unverified');
  assert.equal(before.itinerary.title, 'A trip');
  assert.equal(Object.hasOwn(before, 'driver_itinerary'), false);
  await assert.rejects(review('approved', before.revision), /ITINERARY_CHANGED/);
  const approved = await review('approved', before.revision, midnight - 1);
  assert.equal(approved.tour.state, 'scheduled');
  assert.equal(row().state, 'released');
  tour.itinerarySource.reportDate = '2026-07-01';
  assert.equal(row().decision, 'approved');
  const fresh = row();
  await review('withheld', fresh.revision);
  await assert.rejects(review('approved', fresh.revision), /ITINERARY_CHANGED/);
  tour.itinerary.days[0].content = 'New destination';
  assert.equal(row().state, 'held');
  await review('approved', row().revision);
  tour.driver_itinerary = 'Updated source';
  assert.equal(row().decision, 'stale');
  assert.equal(row().state, 'unverified');
  await review('auto', row().revision);
  assert.equal(row().decision, 'auto');
  assert.equal(row().state, 'unverified');
});

test('no approval of an empty, pending or conflicted draft and no arbitrary review fields', async () => {
  const tour = fixture();
  const { db, row, review } = harness(tour);
  for (const patch of [
    { itinerarySource: { status: 'pending_generation' } },
    { itinerarySource: { status: 'ready', reviewRequired: true } },
    { itinerarySource: {}, itinerary: { days: [{ content: 'Itinerary coming soon!', activities: [{ description: 'x' }] }] } },
  ]) {
    Object.assign(tour, patch);
    assert.equal(row().canApprove, false);
    await assert.rejects(review('approved', row().revision), /ITINERARY_NOT_READY/);
  }
  for (const body of [{ action: 'list', extra: true }, { action: 'review', tourId: 'A/B', mode: 'auto', revision: row().revision },
    { action: 'review', tourId: 'A', mode: 'approveEarly', revision: row().revision }]) {
    await assert.rejects(manageReview({ db, authUid: 'staff', body }), /INVALID_INPUT/);
  }
});

test('a withdrawal racing a snapshot cannot return the earlier letter', async () => {
  const tour = fixture();
  const { db } = harness(tour);
  const ref = db.ref;
  db.ref = path => {
    if (path === 'tours/A/itinerary') tour.itineraryRelease = { mode: 'withheld' };
    return ref(path);
  };
  const release = await readItineraryRelease({ db, tourId: 'A', nowMs: midnight });
  assert.equal(release.state, 'held');
  assert.equal(release.itinerary, null);
});
