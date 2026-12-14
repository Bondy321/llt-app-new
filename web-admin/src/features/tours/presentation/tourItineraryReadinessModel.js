const LEGACY_ITINERARY_PLACEHOLDER = /^itinerary coming soon[!. ]*$/iu;
const SOURCE_STATUSES = new Set(['ready', 'missing_source', 'operator_preserved', 'pending_generation']);

const cleanText = (value) => (typeof value === 'string' ? value.trim() : '');
const isLegacyPlaceholder = (value) => LEGACY_ITINERARY_PLACEHOLDER.test(cleanText(value));

export const hasSubstantiveCustomerItinerary = (itinerary) => {
  const days = Array.isArray(itinerary?.days) ? itinerary.days : [];
  return days.some((day) => {
    if (cleanText(day?.content)) return !isLegacyPlaceholder(day.content);
    return (Array.isArray(day?.activities) ? day.activities : []).some((activity) => (
      cleanText(activity?.description) && !isLegacyPlaceholder(activity.description)
    ));
  });
};

export const hasLegacyPlaceholderOnlyItinerary = (itinerary) => {
  const days = Array.isArray(itinerary?.days) ? itinerary.days : [];
  if (!days.length || hasSubstantiveCustomerItinerary(itinerary)) return false;
  return days.some((day) => (
    isLegacyPlaceholder(day?.content)
    || isLegacyPlaceholder(day?.description)
    || (Array.isArray(day?.activities) && day.activities.some((activity) => isLegacyPlaceholder(activity?.description)))
  ));
};

const formatReportDate = (reportDate) => (
  typeof reportDate === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(reportDate)
    ? reportDate
    : ''
);

export const getTourItineraryReadiness = (tour = {}) => {
  const source = tour?.itinerarySource;
  const sourceStatus = source?.schemaVersion === 1 && SOURCE_STATUSES.has(source?.status)
    ? source.status
    : null;
  const reportDate = formatReportDate(source?.reportDate);
  const hasDetails = hasSubstantiveCustomerItinerary(tour?.itinerary);

  if (source?.reviewRequired) {
    return { state: 'conflict', color: 'red', label: 'Check itinerary source', detail: 'The source needs review. Check the notes against this departure before advising passengers.' };
  }
  if (/\bmystery\b/iu.test(tour?.name || '') && !hasDetails) {
    return { state: 'mystery', color: 'indigo', label: 'Mystery trip', detail: 'No public itinerary is expected for a surprise departure.' };
  }
  if (sourceStatus === 'pending_generation') {
    const received = reportDate ? ` on ${reportDate}` : '';
    return {
      state: 'pending_generation',
      color: 'orange',
      label: hasDetails ? 'Itinerary update pending' : 'Itinerary pending',
      detail: `Source received${received}. The passenger itinerary is waiting for preparation. ${hasDetails
        ? 'The previous version is still available to staff. Check the release status before advising passengers.'
        : 'No detailed passenger itinerary is available yet.'}`,
    };
  }
  if (sourceStatus === 'ready') {
    return hasDetails
      ? { state: 'source_available', color: 'green', label: 'Itinerary source available', detail: `Detailed source text was available${reportDate ? ` in the ${reportDate} report` : ''}.` }
      : { state: 'source_incomplete', color: 'orange', label: 'Source available, details missing', detail: 'The importer reports detailed source text, but no substantive customer itinerary is currently stored.' };
  }
  if (sourceStatus === 'missing_source') {
    return hasDetails
      ? { state: 'details_present_source_missing', color: 'yellow', label: 'Details present · source missing', detail: `The current itinerary has content, but the latest source report${reportDate ? ` (${reportDate})` : ''} did not include detailed itinerary text.` }
      : { state: 'missing_source', color: 'red', label: 'Detailed itinerary missing', detail: `No detailed itinerary text was available in the latest source report${reportDate ? ` (${reportDate})` : ''}.` };
  }
  if (sourceStatus === 'operator_preserved') {
    return hasDetails
      ? { state: 'operator_preserved', color: 'blue', label: 'Operator itinerary preserved', detail: `Existing operator itinerary content was preserved${reportDate ? ` during the ${reportDate} source update` : ''}.` }
      : { state: 'preserved_details_missing', color: 'orange', label: 'Preserved itinerary missing', detail: 'The importer reports operator-owned content, but no substantive customer itinerary is currently stored.' };
  }
  if (hasDetails) {
    return { state: 'details_unverified', color: 'gray', label: 'Draft stored · source unverified', detail: 'A substantive itinerary is stored, but there is no recognized source-availability record.' };
  }
  if (hasLegacyPlaceholderOnlyItinerary(tour?.itinerary)) {
    return { state: 'legacy_placeholder', color: 'orange', label: 'Placeholder only', detail: 'The stored customer itinerary contains only the exact legacy placeholder; source availability is not recorded.' };
  }
  return { state: 'unverified', color: 'gray', label: 'Itinerary readiness unverified', detail: 'No source-availability record or substantive customer itinerary is stored.' };
};
