/**
 * Tours Manager Component
 *
 * A comprehensive tour management system that integrates with Firebase Realtime Database.
 * Matches the existing Firebase tour data structure.
 *
 * FIREBASE DATA STRUCTURE:
 * ========================
 * tours/{tourId}:
 *   - name: string
 *   - tourCode: string (e.g., "5209L 16")
 *   - days: number
 *   - startDate: string (DD/MM/YYYY)
 *   - endDate: string (DD/MM/YYYY)
 *   - isActive: boolean
 *   - driverName: string ("TBA" or driver name)
 *   - driverPhone: string
 *   - maxParticipants: number
 *   - currentParticipants: number
 *   - pickupPoints: [{location, time}]
 *   - itinerary: {title, days: [{day, title, activities: [{description, time}]}]}
 *
 * HOW TO ADD A NEW TOUR:
 * =====================
 * Method 1: Click "Add Tour" button to open the creation modal
 * Method 2: Use "Quick Create" with pre-defined templates
 * Method 3: Import tours from CSV file
 */

import { useState, useEffect, useMemo } from 'react';
import ToursManagerView from '../features/tours/presentation/ToursManagerView';
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom';
import { getAdminDatabase } from '../shared/runtime/adminRuntime';
import { notifications } from '@mantine/notifications';
import { Text, Stack, Loader, Center } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { duplicateTour } from '../services/tourService';
import { selectTourDirectoryEntries } from '../utils/selectTourDirectoryEntries';
import { getUKCalendarDayEpochMs } from '../utils/dateUtils';
import { resolveTourPassengerCount } from '../utils/tourPassengerCounts';
import { buildTourPackCoverage, subscribeToDriverTourPackAdminStatuses } from '../services/driverTourPackAdminStatusService';
import { buildDriverTourPackOperationsByTour, departureKeyForTour, subscribeToDriverTourPackOperations, updateDriverTourPackIssueStatus } from '../services/driverTourPackOperationsService';
import { subscribeToTourByExactId, subscribeToDriverDirectory, subscribeToTourWindow } from '../services/adminDirectoryService';
const db = getAdminDatabase();
const EMPTY_TOUR_WINDOW = Object.freeze({ tours: {}, atLimit: false, limit: 0, status: 'loading' });

// Tour Card Component for grid view
export default function ToursManager() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tourWindowData, setTourWindowData] = useState(EMPTY_TOUR_WINDOW);
  const [exactTourMatch, setExactTourMatch] = useState(null);
  const [drivers, setDrivers] = useState({});
  const [driverDirectoryAtLimit, setDriverDirectoryAtLimit] = useState(false);
  const [packStatusSnapshot, setPackStatusSnapshot] = useState({
    statuses: {},
    atLimit: false,
    limit: 0
  });
  const [packOperationsSnapshot, setPackOperationsSnapshot] = useState({
    progress: {},
    issues: {},
    atLimit: false,
    limit: 0
  });
  const [updatingIssueId, setUpdatingIssueId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState('grid');
  const [requestedPage, setCurrentPage] = useState(1);
  const [syncStatus, setSyncStatus] = useState('syncing');
  const [todayMs, setTodayMs] = useState(getUKCalendarDayEpochMs);
  const itemsPerPage = 12;
  const allowedStatusParams = useMemo(() => new Set(['all', 'assigned', 'unassigned', 'active', 'inactive']), []);
  const allowedDateScopeParams = useMemo(() => new Set(['current', 'past', 'all']), []);
  const statusParam = searchParams.get('status');
  const filterStatus = statusParam && allowedStatusParams.has(statusParam) ? statusParam : 'all';
  const dateScopeParam = searchParams.get('dateScope');
  const filterDateScope = dateScopeParam && allowedDateScopeParams.has(dateScopeParam) ? dateScopeParam : 'current';
  const tourWindow = tourWindowData.dateScope === filterDateScope && tourWindowData.todayMs === todayMs
    ? tourWindowData : EMPTY_TOUR_WINDOW;
  const tourWindowTours = tourWindow.tours;
  const tourWindowStatus = tourWindow.status;
  const queryParam = searchParams.get('q') || '';
  const location = useLocation();
  const navigationType = useNavigationType();
  // Keep the same input mounted during typing. Navigation from outside this input
  // (including history traversal) must restore the search from the target URL.
  const searchInputKey = navigationType === 'POP'
    ? location.key
    : location.state?.tourSearchInputKey ?? location.key;
  const searchTerm = queryParam;
  const exactQuery = queryParam.trim();
  const activeExactTourMatch = exactTourMatch?.query === exactQuery ? exactTourMatch.match : null;
  const tours = useMemo(() => {
    if (!activeExactTourMatch) return tourWindowTours;
    const merged = { ...tourWindowTours };
    if (activeExactTourMatch.tour) merged[activeExactTourMatch.tourId] = activeExactTourMatch.tour;
    else delete merged[activeExactTourMatch.tourId];
    return merged;
  }, [tourWindowTours, activeExactTourMatch]);

  // Modal states
  const [createModalOpened, {
    open: openCreateModal,
    close: closeCreateModal
  }] = useDisclosure(false);
  const [editModalOpened, {
    open: openEditModal,
    close: closeEditModal
  }] = useDisclosure(false);
  const [deleteModalOpened, {
    open: openDeleteModal,
    close: closeDeleteModal
  }] = useDisclosure(false);
  const [detailsModalOpened, {
    open: openDetailsModal,
    close: closeDetailsModal
  }] = useDisclosure(false);
  const [importExportModalOpened, {
    open: openImportExportModal,
    close: closeImportExportModal
  }] = useDisclosure(false);
  const [addPassengerModalOpened, {
    open: openAddPassengerModal,
    close: closeAddPassengerModal
  }] = useDisclosure(false);
  const [helpExpanded, setHelpExpanded] = useState(false);

  // Selected tour for modals
  const [selectedTourId, setSelectedTourId] = useState(null);
  const handleFilterStatusChange = value => {
    // UI writes status changes back to URL, while preserving unrelated query params.
    const nextStatus = value || 'all';
    const currentStatusParam = searchParams.get('status') || 'all';
    setCurrentPage(1);
    if (currentStatusParam === nextStatus) {
      return;
    }
    const nextParams = new URLSearchParams(searchParams);
    if (nextStatus === 'all') {
      nextParams.delete('status');
    } else {
      nextParams.set('status', nextStatus);
    }
    setSearchParams(nextParams);
  };
  const handleDateScopeChange = value => {
    const nextDateScope = value || 'current';
    const currentDateScopeParam = searchParams.get('dateScope') || 'current';
    setCurrentPage(1);
    if (currentDateScopeParam === nextDateScope) {
      return;
    }
    const nextParams = new URLSearchParams(searchParams);
    if (nextDateScope === 'current') {
      nextParams.delete('dateScope');
    } else {
      nextParams.set('dateScope', nextDateScope);
    }
    setSearchParams(nextParams);
  };
  const handleSearchTermChange = value => {
    const nextSearchTerm = value || '';
    setCurrentPage(1);
    const nextParams = new URLSearchParams(searchParams);
    if (nextSearchTerm) {
      nextParams.set('q', nextSearchTerm);
    } else {
      nextParams.delete('q');
    }
    setSearchParams(nextParams, { replace: true, state: { ...location.state, tourSearchInputKey: searchInputKey } });
  };

  // Shared, bounded operational metadata subscriptions.
  useEffect(() => {
    const unsubPackStatuses = subscribeToDriverTourPackAdminStatuses(db, setPackStatusSnapshot, () => {
      setSyncStatus('error');
    });
    const unsubDrivers = subscribeToDriverDirectory(db, ({
      drivers: nextDrivers,
      atLimit
    }) => {
      setDrivers(nextDrivers);
      setDriverDirectoryAtLimit(atLimit);
      setLoading(false);
    }, error => {
      setLoading(false);
      setSyncStatus('error');
      notifications.show({
        title: 'Drivers unavailable',
        message: error?.message || 'Could not load driver assignments.',
        color: 'red'
      });
    });
    return () => {
      unsubDrivers();
      unsubPackStatuses();
    };
  }, []);
  useEffect(() => {
    const refreshDay = () => setTodayMs(getUKCalendarDayEpochMs());
    const timer = window.setInterval(refreshDay, 60_000);
    window.addEventListener('focus', refreshDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshDay);
    };
  }, []);
  useEffect(() => {
    return subscribeToTourWindow(db, {
      dateScope: filterDateScope,
      nowMs: todayMs
    }, ({
      tours: nextTours,
      atLimit,
      limit
    }) => {
      setTourWindowData({
        tours: nextTours,
        atLimit,
        limit,
        dateScope: filterDateScope,
        todayMs,
        status: 'ready'
      });
      setSyncStatus('connected');
    }, () => {
      setSyncStatus('error');
      setTourWindowData({ ...EMPTY_TOUR_WINDOW, dateScope: filterDateScope, todayMs, status: 'error' });
    });
  }, [filterDateScope, todayMs]);
  useEffect(() => {
    let cancelled = false;
    if (!exactQuery) {
      return () => {
        cancelled = true;
      };
    }
    const unsubscribe = subscribeToTourByExactId(db, exactQuery, match => {
      if (!cancelled) setExactTourMatch({
        query: exactQuery,
        match
      });
    }, () => {
      if (!cancelled) setExactTourMatch({
        query: exactQuery,
        match: null
      });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [exactQuery]);

  // Filter and search tours
  const exactId = activeExactTourMatch?.tour ? activeExactTourMatch.tourId : null;
  const filteredTours = useMemo(() => selectTourDirectoryEntries(tours, {
    search: searchTerm, status: filterStatus, dateScope: filterDateScope, todayMs, exactId,
  }), [tours, searchTerm, filterStatus, filterDateScope, todayMs, exactId]);

  const totalPages = Math.ceil(filteredTours.length / itemsPerPage);
  const currentPage = Math.min(requestedPage, Math.max(1, totalPages));
  const paginatedTours = useMemo(() => filteredTours.slice(
    (currentPage - 1) * itemsPerPage, currentPage * itemsPerPage
  ), [filteredTours, currentPage]);

  // Stats
  const totalTours = Object.keys(tours).length;
  const assignedTours = Object.values(tours).filter(t => t.driverName && t.driverName !== 'TBA').length;
  const unassignedTours = totalTours - assignedTours;
  const activeTours = Object.values(tours).filter(t => t.isActive).length;
  const totalParticipants = Object.values(tours).reduce((sum, tour) => sum + resolveTourPassengerCount(tour).count, 0);
  const visibleDepartureKeys = useMemo(() => paginatedTours.map(([tourId, tour]) => departureKeyForTour(tourId, tour)).filter(Boolean), [paginatedTours]);
  const visibleDepartureKeySignature = JSON.stringify(visibleDepartureKeys);
  const visibleTours = useMemo(() => Object.fromEntries(paginatedTours), [paginatedTours]);
  const packCoverageByTour = useMemo(() => buildTourPackCoverage({
    tours: visibleTours,
    drivers,
    statuses: packStatusSnapshot.statuses
  }), [visibleTours, drivers, packStatusSnapshot.statuses]);
  const packOperationsByTour = useMemo(() => buildDriverTourPackOperationsByTour({
    tours: visibleTours,
    progress: packOperationsSnapshot.progress,
    issues: packOperationsSnapshot.issues
  }), [visibleTours, packOperationsSnapshot.progress, packOperationsSnapshot.issues]);
  useEffect(() => subscribeToDriverTourPackOperations(db, JSON.parse(visibleDepartureKeySignature), setPackOperationsSnapshot, () => {
    setSyncStatus('error');
  }), [visibleDepartureKeySignature]);
  const handleIssueStatus = async (issue, status) => {
    if (!issue || updatingIssueId) return;
    setUpdatingIssueId(issue.issueId);
    try {
      await updateDriverTourPackIssueStatus(db, {
        departureKey: issue.departureKey,
        driverId: issue.driverId,
        issueId: issue.issueId,
        status
      });
      notifications.show({
        title: 'Driver issue updated',
        message: `Issue marked ${status.toLowerCase()}.`,
        color: 'green'
      });
    } catch (error) {
      notifications.show({
        title: 'Issue update failed',
        message: error?.message || 'Could not update this driver issue.',
        color: 'red'
      });
    } finally {
      setUpdatingIssueId(null);
    }
  };

  // Modal handlers
  const handleEdit = tourId => {
    setSelectedTourId(tourId);
    openEditModal();
  };
  const handleDelete = tourId => {
    setSelectedTourId(tourId);
    openDeleteModal();
  };
  const handleViewDetails = tourId => {
    setSelectedTourId(tourId);
    openDetailsModal();
  };
  const handleAddPassenger = (tourId = null) => {
    setSelectedTourId(tourId);
    openAddPassengerModal();
  };
  const handleDuplicate = async tourId => {
    try {
      const result = await duplicateTour(tourId, 'admin');
      notifications.show({
        title: 'Tour Duplicated',
        message: `Created copy: ${result.id}`,
        color: 'green'
      });
    } catch (error) {
      notifications.show({
        title: 'Error',
        message: error.message,
        color: 'red'
      });
    }
  };
  const handleTourCreated = _tourId => {
    setCurrentPage(1);
  };
  const handlePassengerCreated = result => {
    if (result?.tourId) {
      setSelectedTourId(result.tourId);
    }
  };
  const selectedTour = selectedTourId ? tours[selectedTourId] : null;
  if (loading) {
    return <Center style={{
      minHeight: 400
    }}>
        <Stack align="center" gap="md">
          <Loader size="lg" color="brand" />
          <Text c="dimmed">Loading tours...</Text>
        </Stack>
      </Center>;
  }
  return <ToursManagerView {...{
    activeTours,
    addPassengerModalOpened,
    assignedTours,
    closeAddPassengerModal,
    closeCreateModal,
    closeDeleteModal,
    closeDetailsModal,
    closeEditModal,
    closeImportExportModal,
    createModalOpened,
    currentPage,
    deleteModalOpened,
    detailsModalOpened,
    driverDirectoryAtLimit,
    drivers,
    editModalOpened,
    filterDateScope,
    filterStatus,
    filteredTours,
    handleAddPassenger,
    handleDateScopeChange,
    handleDelete,
    handleDuplicate,
    handleEdit,
    handleFilterStatusChange,
    handleIssueStatus,
    handlePassengerCreated,
    handleSearchTermChange,
    handleTourCreated,
    handleViewDetails,
    helpExpanded,
    importExportModalOpened,
    openCreateModal,
    openImportExportModal,
    packCoverageByTour,
    packOperationsByTour,
    packOperationsSnapshot,
    packStatusSnapshot,
    paginatedTours,
    searchTerm,
    searchInputKey,
    selectedTour,
    selectedTourId,
    setCurrentPage,
    setHelpExpanded,
    setSelectedTourId,
    setViewMode,
    syncStatus,
    totalPages,
    totalParticipants,
    totalTours,
    tourWindow,
    tourWindowStatus,
    tours,
    unassignedTours,
    updatingIssueId,
    viewMode
  }} />;
}
