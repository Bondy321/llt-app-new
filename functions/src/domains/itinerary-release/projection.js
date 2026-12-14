'use strict';

// @ts-check

const { cleanPassengerString } = require('../../infrastructure/validation/passengerNormalization');

/** @type {(...args: any[]) => any} */
const compactDefined = (value = {}) => Object.fromEntries(
  Object.entries(value).filter(([, item]) => item !== undefined && item !== null && item !== ''),
);

/** @type {(...args: any[]) => any} */
const buildPassengerSafeItinerary = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const sourceDays = Array.isArray(value.days)
    ? value.days
    : (value.days && typeof value.days === 'object' ? Object.values(value.days) : []);
  const days = sourceDays.slice(0, 60).map(/** @param {any} day @param {number} index */ (day, index) => {
    const sourceActivities = Array.isArray(day?.activities)
      ? day.activities
      : (day?.activities && typeof day.activities === 'object' ? Object.values(day.activities) : []);
    const activities = sourceActivities.slice(0, 50).map(/** @param {any} activity */ (activity) => compactDefined({
      time: cleanPassengerString(activity?.time, 40),
      description: cleanPassengerString(activity?.description, 1000),
    })).filter(/** @param {any} activity */ (activity) => activity.description);
    return compactDefined({
      day: Number.isInteger(day?.day) && day.day > 0 ? day.day : index + 1,
      title: cleanPassengerString(day?.title, 200),
      content: cleanPassengerString(day?.content, 12000),
      activities: activities.length ? activities : undefined,
    });
  });
  const sourceWarnings = Array.isArray(value.warnings)
    ? value.warnings
    : (value.warnings && typeof value.warnings === 'object' ? Object.values(value.warnings) : []);
  const warnings = sourceWarnings.slice(0, 20)
    .map(/** @param {unknown} warning */ (warning) => cleanPassengerString(warning, 1000))
    .filter(Boolean);

  const itinerary = compactDefined({
    title: cleanPassengerString(value.title, 200),
    days: days.length ? days : undefined,
    warnings: warnings.length ? warnings : undefined,
    revision: Number.isSafeInteger(value.revision) && value.revision >= 1 ? value.revision : undefined,
    updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt)
      ? value.updatedAt
      : undefined,
  });
  return Object.keys(itinerary).length ? itinerary : null;
};

module.exports = { buildPassengerSafeItinerary, compactDefined };
