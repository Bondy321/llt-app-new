import { hasTourFinished, parseUKDateStrict, parseISODateStrict } from './dateUtils';

const collator = new Intl.Collator('en-GB', { numeric: true });

function departureDay(tour) {
  const date = parseUKDateStrict(tour.startDate).date ?? parseISODateStrict(tour.startDate).date;
  if (date) return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Number.isSafeInteger(tour.startDateEpochMs) ? tour.startDateEpochMs : null;
}

export function selectTourDirectoryEntries(tours, { search, status, dateScope, todayMs, exactId }) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = [];

  for (const [id, tour] of Object.entries(tours)) {
    if (!tour) continue;
    const past = hasTourFinished(tour, todayMs);
    const exact = id === exactId;
    if (!exact && ((dateScope === 'past' && !past) || (dateScope === 'current' && past))) continue;

    const assigned = Boolean(tour.driverName && tour.driverName !== 'TBA');
    if ((status === 'assigned' && !assigned) || (status === 'unassigned' && assigned)
      || (status === 'active' && !tour.isActive) || (status === 'inactive' && tour.isActive)) continue;

    const searchable = [id, tour.name, tour.tourCode, tour.driverName, tour.startDate]
      .filter(Boolean).join(' ').toLowerCase();
    if (!exact && !words.every(word => searchable.includes(word))) continue;
    rows.push({ id, tour, exact, past, day: departureDay(tour) });
  }

  rows.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.past !== b.past) return a.past ? 1 : -1;
    if (a.day === null && b.day !== null) return 1;
    if (a.day !== null && b.day === null) return -1;
    if (a.day !== b.day) return a.past ? b.day - a.day : a.day - b.day;
    return collator.compare(a.id, b.id);
  });
  return rows.map(({ id, tour }) => [id, tour]);
}
