const { parseSupportedStartDate } = require('../itineraryDateParser');

const DAY_MS = 86400000;
const LEAD_DAYS = 3;
let london;
let longDate;
let shortDate;

// These are calendar labels, never instants. Compare UK days even when abroad,
// including the weeks in which three calendar days span 71 or 73 hours.
const londonDay = (nowMs) => {
  if (!Number.isFinite(nowMs)) return null;
  london ??= new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const date = Object.fromEntries(london.formatToParts(nowMs).map(({ type, value }) => [type, value]));
  return Date.UTC(Number(date.year), Number(date.month) - 1, Number(date.day));
};

const itineraryWindow = (startDate, nowMs = Date.now()) => {
  const start = parseSupportedStartDate(startDate);
  if (!start) return null;
  try {
    const today = londonDay(nowMs);
    if (!Number.isFinite(today)) return null;
    const departure = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    const release = departure - LEAD_DAYS * DAY_MS;
    return { departure, release, daysLeft: (release - today) / DAY_MS, open: today >= release };
  } catch {
    // Unsupported time zones or out-of-range timestamps cannot authorise a read.
    return null;
  }
};

const itineraryAvailability = ({ startDate, tourName, nowMs, part, isConnected = true }) => {
  const window = itineraryWindow(startDate, nowMs);
  const mystery = /\bmystery\b/i.test(tourName || '');
  const valid = text => typeof text === 'string' && text.trim() && !/^itinerary coming soon[!. ]*$/iu.test(text.trim());
  const days = part?.data?.days;
  const hasDays = Array.isArray(days) && days.length && days.every(day =>
    valid(day?.content) || (Array.isArray(day?.activities) && day.activities.some(activity => valid(activity?.description))));
  if (window?.open && hasDays) return { status: 'available', label: 'Full schedule' };
  if (mystery) return { status: 'mystery', label: 'A surprise awaits' };
  if (window && !window.open) {
    longDate ??= new Intl.DateTimeFormat('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    });
    shortDate ??= new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    return {
      status: 'countdown',
      days: window.daysLeft,
      release: longDate.format(window.release),
      departure: longDate.format(window.departure),
      label: `From ${shortDate.format(window.release)}`,
    };
  }
  if (!isConnected) return { status: 'offline', label: 'Connect to check' };
  if (part?.status === 'checking') return { status: 'checking', label: 'Checking for updates' };
  if (!window || part?.status === 'error') return { status: 'error', label: 'Unable to check' };
  return { status: 'pending', label: 'Being finalised' };
};

// Inbox updates can arrive from an old on-device cache before trip hydration.
// Display only notices emitted by the gated publisher during this departure's
// window and only while the passenger can actually open those plans.
const visibleTourNotices = (items, isDriver, passengerTrip, tourId) => {
  if (isDriver) return items;
  const tour = passengerTrip?.parts?.tour?.data;
  const released = tour?.id === tourId && itineraryAvailability({
    startDate: tour?.startDate, nowMs: passengerTrip?.nowMs, part: passengerTrip?.parts?.itinerary,
  }).status === 'available';
  return items.filter(item => {
    if (item.screen === 'DriverTourPack') return false;
    if (item.screen !== 'Itinerary' && item.type !== 'itinerary') return true;
    return released && item.tourId === tourId && /^release_v1_[a-f0-9-]+$/u.test(item.sourceId)
      && Number.isSafeInteger(item.createdAtMs) && itineraryWindow(tour.startDate, item.createdAtMs)?.open;
  });
};

module.exports = { itineraryWindow, itineraryAvailability, visibleTourNotices };
