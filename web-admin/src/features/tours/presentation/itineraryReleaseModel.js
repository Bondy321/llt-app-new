import { parseISODateStrict } from '../../../utils/dateUtils';

const dateFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export function displayDay(isoDate) {
  const parsed = parseISODateStrict(isoDate);
  return parsed.success ? dateFormat.format(parsed.date) : 'Date unknown';
}

const states = {
  scheduled: ['Ready', 'teal', 'Ready for the passenger release date.'],
  released: ['Released', 'green', 'Available to passengers.'],
  held: ['Withheld', 'orange', 'Hidden until a member of staff lifts the hold.'],
  pending: ['Preparing', 'blue', 'Waiting for the latest import or itinerary update.'],
  missing: ['Missing details', 'orange', 'Add the missing itinerary to the source report.'],
  unverified: ['Check details', 'orange', 'Check this version against the confirmed tour details.'],
  inactive: ['Inactive', 'gray', 'This tour is inactive. Check the tour record.'],
  mystery: ['Mystery trip', 'indigo', 'The destination stays a surprise. Only approve a version written for passengers.'],
  invalid: ['Invalid dates', 'red', 'Check the tour dates before release.'],
  conflict: ['Check source', 'red', 'The notes may describe a different tour. Check and correct the source.'],
};

const decisionLabels = {
  approved: 'Approved by staff', withheld: 'Withheld by staff', auto: 'Automatic', stale: 'Approval out of date',
};

export function releaseInfo(row) {
  const [label, color, detail] = states[row.state];
  const days = row.daysUntilStart;
  const blocked = ['held', 'pending', 'missing', 'unverified', 'conflict', 'invalid'].includes(row.state);
  const attention = blocked && (days === null || days <= 5);
  const overdue = attention && (days === null || days <= 3);
  return {
    label,
    color: overdue ? 'red' : color,
    detail,
    attention,
    overdue,
    decision: decisionLabels[row.decision],
    countdown: days === null ? 'Check date' : days < 0 ? 'On tour' : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`,
  };
}

export const filters = {
  all: ['All tours', () => true],
  attention: ['Needs attention', row => releaseInfo(row).attention],
  held: ['Withheld', row => row.decision === 'withheld'],
  ready: ['Ready', row => row.state === 'scheduled'],
  released: ['Released', row => row.state === 'released'],
};

export function selectReleases(tours, query, status) {
  const words = query.trim().toLowerCase().split(/\s+/);
  return tours.filter(row => {
    const searchable = [row.name, row.tourId, row.tourCode, row.startDate].join(' ').toLowerCase();
    return words.every(word => searchable.includes(word)) && filters[status][1](row);
  }).sort((a, b) => {
    const aInfo = releaseInfo(a);
    const bInfo = releaseInfo(b);
    return Number(bInfo.attention) - Number(aInfo.attention)
      || (a.daysUntilStart ?? -Infinity) - (b.daysUntilStart ?? -Infinity)
      || a.tourId.localeCompare(b.tourId, 'en-GB', { numeric: true });
  });
}
