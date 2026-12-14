import { postAdminAction } from '../../../services/adminActionService';
import { parseISODateStrict } from '../../../utils/dateUtils';

const isText = value => typeof value === 'string' && Boolean(value.trim());
const states = new Set(['scheduled', 'released', 'held', 'pending', 'missing', 'unverified', 'inactive', 'mystery', 'invalid', 'conflict']);
const modes = new Set(['auto', 'approved', 'withheld']);
const optionalText = value => value == null || typeof value === 'string';

function validRow(row) {
  return isText(row?.tourId) && isText(row.revision) && states.has(row.state)
    && optionalText(row.name) && optionalText(row.tourCode) && optionalText(row.sourceStatus)
    && (modes.has(row.decision) || row.decision === 'stale')
    && typeof row.canApprove === 'boolean'
    && (Number.isSafeInteger(row.daysUntilStart) || row.daysUntilStart === null)
    && (row.state === 'invalid' || (row.daysUntilStart !== null
      && parseISODateStrict(row.startDate).success && parseISODateStrict(row.releaseDate).success));
}

export async function listItineraryReleases() {
  // A cold list can traverse several indexed pages. Allow the Function's
  // 60-second deadline plus response time, keeping the usual timeout for writes.
  const result = await postAdminAction('manageItineraryRelease', { action: 'list' }, { timeoutMs: 65_000 });
  if (!parseISODateStrict(result?.today).success || !Array.isArray(result?.tours) || !result.tours.every(validRow)
    || new Set(result.tours.map(row => row.tourId)).size !== result.tours.length) {
    throw new Error('Invalid itinerary list.');
  }
  return { today: result.today, tours: result.tours };
}

export async function reviewItineraryRelease({ tourId, revision, canApprove }, mode) {
  if (!isText(tourId) || !isText(revision) || !modes.has(mode) || (mode === 'approved' && !canApprove)) {
    throw new Error('Invalid itinerary review.');
  }
  const result = await postAdminAction('manageItineraryRelease', { action: 'review', tourId, revision, mode });
  if (!validRow(result?.tour) || result.tour.tourId !== tourId || result.tour.decision !== mode) {
    throw new Error('The review could not be confirmed.');
  }
  return result.tour;
}
