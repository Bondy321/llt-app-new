import { useMemo } from 'react';

import { MANIFEST_STATUS } from '../../services/bookingServiceRealtime';
import { pickupTimeToMinutes } from '../../services/pickupTimeParser';
import { buildBookingLeadPhoneIndex, normalizeBookingReference } from '../../utils/bookingLeadPhone';
import { HEADER_WIDGETS_VISIBLE } from './passengerManifestPresentation';

const bookingHeadcount = (booking) => {
  const totalPax = booking.passengerNames?.length || 0;
  let checkedIn = 0;
  let noShows = 0;
  for (let index = 0; index < totalPax; index += 1) {
    // When a per-passenger roster exists, missing or review-required entries remain outstanding.
    const status = booking.hasPassengerStatuses
      ? booking.passengerStatus?.[index]
      : booking.status;
    if (status === MANIFEST_STATUS.BOARDED) checkedIn += 1;
    if (status === MANIFEST_STATUS.NO_SHOW) noShows += 1;
  }
  return { totalPax, checkedIn, noShows, waiting: totalPax - checkedIn - noShows };
};

export const computeStats = (bookings = []) => bookings.reduce((acc, booking) => {
  const { totalPax, checkedIn, noShows } = bookingHeadcount(booking);
  acc.totalBookings += 1;
  acc.totalPax += totalPax;
  acc.checkedIn += checkedIn;
  acc.noShows += noShows;
  return acc;
}, { totalBookings: 0, totalPax: 0, checkedIn: 0, noShows: 0 });

const matchesSearch = (booking, query) => {
  if (!query) return true;
  const queryValue = query.toLowerCase();
  const names = (booking.passengerNames || []).join(' ').toLowerCase();
  const location = String(booking.pickupLocation || '').toLowerCase();
  return booking.id.toLowerCase().includes(queryValue)
    || names.includes(queryValue)
    || location.includes(queryValue);
};

export const getUnresolvedBookingCount = (bookings = []) => bookings
  .filter((booking) => bookingHeadcount(booking).waiting > 0)
  .length;

export default function usePassengerManifestPresentation({
  driverTourPack,
  manifestData,
  queueStats,
  searchQuery,
  selectedBooking,
  statusFilter,
  tourId,
}) {
  const filteredBookings = useMemo(() => {
    const query = searchQuery.trim();
    return manifestData.bookings.filter((booking) => {
      const statusPass = statusFilter === 'ALL' || booking.status === statusFilter
        || (statusFilter === 'AWAITING' && bookingHeadcount(booking).waiting > 0);
      return statusPass && matchesSearch(booking, query);
    });
  }, [manifestData.bookings, searchQuery, statusFilter]);

  const sortedFilteredBookings = useMemo(() => [...filteredBookings].sort((a, b) => {
    const priorityDelta = Number(bookingHeadcount(b).waiting > 0) - Number(bookingHeadcount(a).waiting > 0);
    if (priorityDelta !== 0) return priorityDelta;
    const pickupDelta = pickupTimeToMinutes(a.pickupTime) - pickupTimeToMinutes(b.pickupTime);
    return pickupDelta !== 0 ? pickupDelta : a.id.localeCompare(b.id);
  }), [filteredBookings]);

  const sectionListData = useMemo(() => {
    const groups = new Map();
    sortedFilteredBookings.forEach((booking) => {
      const { waiting, totalPax } = bookingHeadcount(booking);
      const pickupLabel = booking.pickupTime || 'TBA';
      const pickupLocation = String(booking.pickupLocation || '').trim() || 'Pickup point unavailable';
      const key = `${pickupLocation.toUpperCase()}__${pickupLabel.toUpperCase()}`;
      if (!groups.has(key)) groups.set(key, {
        title: `${pickupLocation} - ${pickupLabel}`,
        data: [],
        key,
        waiting: 0,
        totalPax: 0,
        pickupLabel,
        pickupLocation,
      });
      const group = groups.get(key);
      group.waiting += waiting;
      group.totalPax += totalPax;
      group.data.push(booking);
    });
    return [...groups.values()].sort((a, b) => {
      if (Boolean(a.waiting) !== Boolean(b.waiting)) return a.waiting ? -1 : 1;
      const pickupDelta = pickupTimeToMinutes(a.pickupLabel) - pickupTimeToMinutes(b.pickupLabel);
      return pickupDelta !== 0 ? pickupDelta : a.pickupLocation.localeCompare(b.pickupLocation);
    });
  }, [sortedFilteredBookings]);

  const totalStats = useMemo(() => computeStats(manifestData.bookings), [manifestData.bookings]);
  const filteredStats = useMemo(() => computeStats(filteredBookings), [filteredBookings]);
  const resolutionStats = useMemo(() => {
    const resolved = Math.max(filteredStats.checkedIn + filteredStats.noShows, 0);
    const total = Math.max(filteredStats.totalPax, 0);
    const unresolved = Math.max(total - resolved, 0);
    return { resolved, unresolved, total, completionPercent: total === 0 ? 0 : Math.round((resolved / total) * 100) };
  }, [filteredStats]);
  const nextPriorityBooking = useMemo(
    () => sectionListData.find(section => section.waiting > 0)?.data[0] || null,
    [sectionListData],
  );
  const bookingLeadPhones = useMemo(
    () => buildBookingLeadPhoneIndex(driverTourPack, tourId),
    [driverTourPack, tourId],
  );
  const selectedBookingPhone = selectedBooking
    ? bookingLeadPhones.get(normalizeBookingReference(selectedBooking.id))
    : null;
  const pendingQueueCount = queueStats.pending || 0;
  const syncingQueueCount = queueStats.syncing || 0;
  const failedQueueCount = queueStats.failed || 0;
  const activeQueueCount = pendingQueueCount + syncingQueueCount + failedQueueCount;

  return {
    activeQueueCount,
    failedQueueCount,
    isNarrowedView: searchQuery.trim().length > 0 || statusFilter !== 'ALL',
    nextPriorityBooking,
    queueDescriptor: syncingQueueCount > 0
      ? `${pendingQueueCount} pending - ${syncingQueueCount} syncing - ${failedQueueCount} failed`
      : `${pendingQueueCount} pending - ${failedQueueCount} failed`,
    resolutionStats,
    resultsDescriptor: `${sortedFilteredBookings.length} of ${manifestData.bookings.length} bookings`,
    sectionListData,
    selectedBookingPhone,
    showHeaderProgressRow: (HEADER_WIDGETS_VISIBLE.completion && resolutionStats.unresolved > 0)
      || (HEADER_WIDGETS_VISIBLE.syncStatus && activeQueueCount > 0),
    sortedFilteredBookings,
    totalStats,
    unresolvedDescriptor: `${resolutionStats.unresolved} unresolved`,
  };
}
