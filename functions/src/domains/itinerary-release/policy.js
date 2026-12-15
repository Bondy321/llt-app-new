'use strict';

const { buildPassengerSafeItinerary } = require('./projection');
const { fingerprint, matchesImport } = require('./sourceHash');

const DAY = 86400000;
const london = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
});
const londonDay = (nowMs = Date.now()) => london.format(nowMs).split('/').reverse().join('-');
const shiftDay = (day, offset) => new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);

function calendarDate(value) {
  if (typeof value !== 'string') return null;
  const iso = value.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/u, '$3-$2-$1');
  return /^[1-9]\d{3}-\d{2}-\d{2}$/u.test(iso) && Number.isFinite(Date.parse(iso))
    && shiftDay(iso, 0) === iso ? iso : null;
}

function dateOf(tour, key) {
  const day = calendarDate(tour[key]);
  if (!day || (tour[key + 'ISO'] != null && tour[key + 'ISO'] !== day)
    || (tour[key + 'EpochMs'] != null && tour[key + 'EpochMs'] !== Date.parse(day))) return null;
  return day;
}

function substantive(draft) {
  const valid = text => text && !/^itinerary coming soon[!. ]*$/iu.test(text);
  return Boolean(draft?.days?.length && draft.days.every(day =>
    day.content ? valid(day.content) : day.activities?.some(activity => valid(activity.description))));
}

function isDriverEdit(letter, startDate, nowMs) {
  return Number.isSafeInteger(letter?.revision) && letter.revision > 0
    && Number.isSafeInteger(letter.updatedAt) && letter.updatedAt > 0 && letter.updatedAt <= nowMs + 300000
    && londonDay(letter.updatedAt) >= shiftDay(startDate, -7)
    && typeof letter.updatedBy === 'string' && Boolean(letter.updatedBy.trim());
}

// Only the reviewed text and the underlying departure/source matter for approval.
// A fresh report of identical facts must not silently revoke a staff decision.
function contentRevision(tour) {
  return fingerprint([tour.name, tour.tourCode, tour.startDate, tour.endDate, tour.days,
    tour.sourceLifecycle?.sourceTourId, tour.itinerary, tour.driver_itinerary,
    tour.itineraryMetadata?.driverSourceHash, tour.itinerarySource?.renderingKey]);
}

function decisionFor(control, content) {
  if (!control || control.mode === 'auto') return 'auto';
  if (control.mode === 'withheld') return 'withheld';
  return control.mode === 'approved' && control.revision === content ? 'approved' : 'stale';
}

// A date alone was sufficient for the original morning-only publisher.
function consistentImport(tour) {
  const parts = [tour.itinerarySource, tour.rosterSync, tour.sourceLifecycle];
  if (!parts.some(part => part && Object.hasOwn(part, 'reportHour'))) return true;
  const hour = tour.itinerarySource?.reportHour;
  return [7, 12, 16].includes(hour) && parts.every(part => part?.reportHour === hour
    && part.reportDate === tour.itinerarySource.reportDate && Boolean(part.reportDate));
}

function isVerified(tour, startDate, today) {
  const source = tour.itinerarySource;
  const report = calendarDate(source?.reportDate);
  // At midnight on D-3 the latest available 07:00 report is D-4.
  // Never withdraw a released schedule just because the trip has since begun.
  const cutoff = shiftDay(startDate, -4);
  const earliest = today >= cutoff ? cutoff : shiftDay(today, -1);
  return source?.schemaVersion === 1 && source.status === 'ready'
    && report && report <= today && report >= earliest && report >= shiftDay(startDate, -7)
    && tour.rosterSync?.state === 'ready' && tour.rosterSync.reportDate === report
    && tour.sourceLifecycle?.status === 'active' && tour.sourceLifecycle.reportDate === report
    && (!source.departureHash || source.departureHash === fingerprint([tour.name, startDate, tour.days]))
    && matchesImport(tour);
}

function classify(tour, context) {
  const { decision, valid, active, transient, hasDraft, conflict, pending, startDate, today } = context;
  if (!valid) return 'invalid';
  if (!active) return 'inactive';
  if (decision === 'withheld') return 'held';
  if (conflict) return 'conflict';
  if (transient) return 'pending';
  if (decision === 'stale') return 'unverified';
  if (decision !== 'approved' && /\bmystery\b/iu.test(tour.name || '')) return 'mystery';
  if (pending) return 'pending';
  if (!hasDraft) return 'missing';
  if (decision !== 'approved' && !isDriverEdit(tour.itinerary, startDate, context.nowMs)
    && !isVerified(tour, startDate, today)) {
    return 'unverified';
  }
  return context.daysUntilStart > 3 ? 'scheduled' : 'released';
}

function releaseDates(tour, today) {
  const startDate = dateOf(tour, 'startDate');
  const endDate = tour.endDate == null && !tour.endDateISO && !tour.endDateEpochMs
    ? startDate : dateOf(tour, 'endDate');
  const valid = Boolean(startDate && endDate && endDate >= startDate);
  const daysUntilStart = valid ? (Date.parse(startDate) - Date.parse(today)) / DAY : null;
  return { startDate, endDate, daysUntilStart, valid };
}

function evaluateItineraryRelease(tour, nowMs = Date.now()) {
  tour = tour || {};
  const today = londonDay(nowMs);
  const { startDate, endDate, daysUntilStart, valid } = releaseDates(tour, today);
  const active = tour.isActive === true && (!tour.sourceLifecycle || tour.sourceLifecycle.status === 'active');
  const transient = Boolean(tour.rosterSync && tour.rosterSync.state !== 'ready') || !consistentImport(tour);
  const sourceStatus = tour.itinerarySource?.status || '';
  const pending = sourceStatus === 'pending_generation';
  const conflict = Boolean(tour.itinerarySource?.reviewRequired);
  const draft = buildPassengerSafeItinerary(tour.itinerary);
  const hasDraft = substantive(draft);
  const content = contentRevision(tour);
  const decision = decisionFor(tour.itineraryRelease, content);
  const state = classify(tour, { valid, active, transient, decision, hasDraft, conflict, pending,
    startDate, daysUntilStart, today, nowMs });
  const released = state === 'released';
  return {
    startDate, endDate, daysUntilStart, releaseDate: valid ? shiftDay(startDate, -3) : null,
    state, released, transient, sourceStatus, decision,
    revision: fingerprint([content, tour.itineraryRelease, active, valid, sourceStatus, conflict, transient, state,
      valid && daysUntilStart <= 3]),
    canApprove: valid && active && !transient && !pending && !conflict && hasDraft,
    itinerary: released ? draft : null,
  };
}

module.exports = { contentRevision, evaluateItineraryRelease, londonDay, shiftDay };
