'use strict';

// @ts-check

const { normalizeManifestBooking } = require('../manifests/public');
const { normalizeTourKeyForComparison } = require('../../infrastructure/validation/stringNormalization');
const { cleanPassengerString } = require('./passengerSanitizer');

const { evaluateItineraryRelease, buildPassengerSafeItinerary, compactDefined } = require('../itinerary-release/public');

/** @type {(...args: any[]) => any} */
const buildPassengerSafePickup = (value = {}, fallback = {}) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const pickup = compactDefined({
    date: cleanPassengerString(value.date || value.pickupDate || fallback.date, 40),
    time: cleanPassengerString(value.time || value.pickupTime || fallback.time, 40),
    location: cleanPassengerString(value.location || value.pickupLocation || fallback.location, 250),
    address: cleanPassengerString(value.address || value.pickupAddress || fallback.address, 500),
  });
  return pickup.location || pickup.address || pickup.time || pickup.date ? pickup : null;
};

/** @type {(...args: any[]) => any} */
const buildPassengerSafeBooking = (bookingRef, bookingData = {}, tourId = '') => {
  const normalized = normalizeManifestBooking(bookingRef, bookingData);
  const fallbackPickup = {
    date: bookingData.pickupDate,
    time: bookingData.pickupTime,
    location: bookingData.pickupLocation,
    address: bookingData.pickupAddress,
  };
  const pickupPoints = (Array.isArray(normalized.pickupPoints) ? normalized.pickupPoints : [])
    .slice(0, 20)
    .map(/** @param {any} pickup */ (pickup) => buildPassengerSafePickup(pickup, fallbackPickup))
    .filter(Boolean);
  if (!pickupPoints.length) {
    const fallback = buildPassengerSafePickup(fallbackPickup);
    if (fallback) pickupPoints.push(fallback);
  }
  const passengerNames = normalized.passengerNames.slice(0, 250)
    .map(/** @param {unknown} name */ (name) => cleanPassengerString(name, 160))
    .filter(Boolean);
  const seatNumbers = normalized.seatNumbers.slice(0, 250).map(/** @param {unknown} seat */ (seat) => (
    typeof seat === 'number' && Number.isFinite(seat)
      ? seat
      : cleanPassengerString(seat, 40)
  )).filter(/** @param {unknown} seat */ (seat) => seat !== '');
  const primaryPickup = pickupPoints[0] || {};

  return compactDefined({
    id: bookingRef,
    tourId: normalizeTourKeyForComparison(tourId || bookingData.tourId) || undefined,
    tourCode: cleanPassengerString(bookingData.tourCode, 100),
    passengerNames,
    seatNumbers,
    pickupPoints,
    pickupDate: cleanPassengerString(bookingData.pickupDate || primaryPickup.date, 40),
    pickupTime: cleanPassengerString(bookingData.pickupTime || primaryPickup.time, 40),
    pickupLocation: cleanPassengerString(
      bookingData.pickupLocation || primaryPickup.location || primaryPickup.address,
      250,
    ),
    totalPax: bookingData.sourceRoster?.state === 'active' ? passengerNames.length
      : Number.isSafeInteger(bookingData.totalPax) && bookingData.totalPax >= 0
      ? bookingData.totalPax
      : passengerNames.length,
  });
};

/** @type {(...args: any[]) => any} */
const buildPassengerSafeTour = (tourId, tourData = {}, nowMs = Date.now()) => {
  const participantCount = Number.isSafeInteger(tourData.currentParticipants) && tourData.currentParticipants >= 0
    ? tourData.currentParticipants
    : Object.keys(tourData.participants || {}).length;
  return compactDefined({
    id: normalizeTourKeyForComparison(tourId),
    name: cleanPassengerString(tourData.name, 200),
    tourCode: cleanPassengerString(tourData.tourCode, 100),
    destination: cleanPassengerString(tourData.destination, 200),
    startDate: cleanPassengerString(tourData.startDate, 40),
    endDate: cleanPassengerString(tourData.endDate, 40),
    duration: typeof tourData.duration === 'number' && Number.isFinite(tourData.duration)
      ? tourData.duration
      : cleanPassengerString(tourData.duration, 40),
    isActive: tourData.isActive !== false,
    currentParticipants: participantCount,
    maxParticipants: Number.isSafeInteger(tourData.maxParticipants) && tourData.maxParticipants >= 0
      ? tourData.maxParticipants
      : undefined,
    driverName: cleanPassengerString(tourData.driverName, 160),
    driverPhone: cleanPassengerString(tourData.driverPhone, 80),
    itinerary: tourData.itinerary ? evaluateItineraryRelease(tourData, nowMs).itinerary : null,
  });
};


module.exports = {
  buildPassengerSafeBooking,
  buildPassengerSafeItinerary,
  buildPassengerSafePickup,
  buildPassengerSafeTour,
  cleanPassengerString,
  compactDefined,
};
