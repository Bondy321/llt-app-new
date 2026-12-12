import useDriverTracking from '../../hooks/useDriverTracking';
import { runSaveSessionProjection } from './session/sessionSaveRunner';
import { handlePassengerTripSessionInvalid } from './passenger/passengerTripSessionRunners';
import { runPersistDriverIdentityForUser, runPersistPassengerIdentityForUser, runRepairIdentityBindingFromSession, runHydrateIdentityBindingForCurrentUser } from './session/identityBindingRunners';
import { runRefreshAppData, runInitializeApp, runRetryInitialization, runHandleAuthStateChange, runRestoreSession } from './session/sessionBootstrapRunners';
import { runLoadNotificationOnboardingState, runSaveNotificationOnboardingState, runShouldShowNotificationOnboarding, runHandleNotificationOnboardingComplete } from './notifications/notificationOnboardingRunners';
import { runHandleDriverAssignmentChange, settleDriverAssignmentRetirement } from './driver/driverAssignmentRunners';
import { runResolveOfflineLogin, runHandleLoginSuccess } from './session/loginRunners';
import { runClearSessionState, runPurgeLocalSession, runHandleLogout } from './session/logoutRunners';
import AppShellView from './AppShellView';
import useNotificationSessionNavigation from './notifications/useNotificationSessionNavigation';
import useLogoutLifecycle from './session/useLogoutLifecycle';
import useLogoutStatus from './session/useLogoutStatus';
import { runHandleSessionRevisionChange } from './session/sessionRevisionRunners';
import useAccountDeletionShellLifecycle from './session/useAccountDeletionShellLifecycle';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { auth, authHelpers, realtimeDb } from '../../firebase';
import { joinTour } from '../../services/bookingServiceRealtime';
import logger, { maskIdentifier } from '../../services/loggerService';
import useDiagnostics from '../../hooks/useDiagnostics';
import offlineSyncService from '../../services/offlineSyncService';
import * as bookingService from '../../services/bookingServiceRealtime';
import * as chatService from '../../services/chatService';
import * as photoService from '../../services/photoService';
import { processOfflineQueue as processOfflineSafetyQueue } from '../../services/safetyService';
import offlineLoginResolver from '../../services/offlineLoginResolver';
import driverOperationalLifecycleService from '../../services/driverOperationalLifecycleService';
import appSessionService from '../../services/appSessionService';
import { sessionOwnsScope } from '../../services/appSessionTransition';
import localSessionCleanupService from '../../services/localSessionCleanupService';
import driverTourPackService from '../../services/driverTourPackService';
import useDriverTourPack from '../../hooks/useDriverTourPack';
import usePassengerTrip, { passengerTripEnabled } from '../../hooks/usePassengerTrip';
import useDriverTourPackActions from '../../hooks/useDriverTourPackActions';
import driverTourPackActionService from '../../services/driverTourPackActionService';
import useDriverTourPackFeatureFlag from '../../hooks/useDriverTourPackFeatureFlag';
import {
  PASSENGER_IDENTITY_VERSION,
  getCanonicalIdentity,
  isOpaquePassengerId,
  toRealtimeKeySegment,
} from '../../services/identityService';
import { normalizeTourId, resolveTourId } from '../../services/tourIdentityService';
import { parseTimestampMs } from '../../services/timeUtils';
import {
  installGlobalCrashDiagnostics,
  recordBreadcrumb as recordCrashBreadcrumb,
  setDiagnosticsAuthUid,
  setDiagnosticsContext,
} from '../../services/crashDiagnosticsService';
import loginDiagnostics from '../../services/loginDiagnosticsService';
import { SESSION_KEYS, SessionStorage, storageMode } from './session/sessionStorage';
import useLoginTransition from './navigation/useLoginTransition';
import useAppNavigation from './navigation/useAppNavigation';
const { getLoginTransitionDurationMs } = require('../../screens/loginFlow');
const {
  normalizePassengerIdentityProjection,
  normalizePassengerTourProjection,
} = require('../../services/passengerDataBoundary');
const IDENTITY_VERSION = PASSENGER_IDENTITY_VERSION;
const NOTIFICATION_ONBOARDING_REMINDER_MS = 24 * 60 * 60 * 1000;
const STARTUP_CONNECTION_ERROR_MESSAGE =
  'We could not connect to tour services. Please check your internet connection and restart the app.';
const { normalizePassengerEmail, resolveOfflineLoginFromCache } = offlineLoginResolver;
// eslint-disable-next-line complexity -- composes mutually exclusive session and recovery lifecycles
export default function AppShell() {
  const [initializing, setInitializing] = useState(true);
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [tourCode, setTourCode] = useState('');
  const [tourData, setTourData] = useState(null);
  const [bookingData, setBookingData] = useState(null);
  const [identityBinding, setIdentityBinding] = useState(null);
  const [appSession, setAppSessionState] = useState(null);
  const appSessionRef = useRef(null);
  const setAppSession = useCallback((session) => {
    appSessionRef.current = session;
    setAppSessionState(session);
  }, []);
  const { logoutStatus, logoutStatusRef, setLogoutStatus } = useLogoutStatus();
  const [accountDeletionStatus, setAccountDeletionStatus] = useState({ state: 'idle', phase: null, retryable: false, error: null, completedAtMs: null });

  const [driverSessionGeneration, setDriverSessionGeneration] = useState(0);
  const driverIdentityPersistKeyRef = useRef(null);
  const authUnsubscribeRef = useRef(null);
  const {
    clearLoginTransitionArtifacts,
    loginProgress,
    loginTransition,
    resetLoginTransition,
    startLoginTransition,
  } = useLoginTransition();
  const previousDriverOperationalScopeRef = useRef(null);
  const driverLifecyclePurgeRef = useRef(null);
  const driverAssignmentChangeRef = useRef(null);
  const assignmentValidationSeqRef = useRef(0);
  const assignmentReconciliationRef = useRef(null);
  const loginProjectionRef = useRef(null);
  const loginAttemptRef = useRef(null);
  const assignmentContextRef = useRef(null);
  const offlineSessionScopeRef = useRef(null);
  const sessionGenerationRef = useRef(0);
  const logoutContextRef = useRef(null);

  const isDriverSession = bookingData?.id && bookingData.id.startsWith('D-');
  const canonicalIdentity = useMemo(
    () => getCanonicalIdentity({ authUser: user, bookingData, identityBinding }),
    [user, bookingData, identityBinding]
  );
  const homeScreen = isDriverSession ? 'DriverHome' : 'TourHome';
  const driverTourPackFeature = useDriverTourPackFeatureFlag(isDriverSession ? bookingData?.id : null);
  const {
    currentScreen,
    edgeSwipeResponder,
    handleViewerVisibilityChange,
    isImageViewerVisible,
    navigateBack,
    navigateTo,
    routeHistoryRef,
    screenParams,
    setCurrentScreen,
    setScreenParams,
  } = useAppNavigation({
    driverTourPackFeature,
    homeScreen,
    persistScreen: (...args) => saveSession(...args),
  });
  const diagnosticsTourId = isDriverSession
    ? resolveTourId(bookingData?.assignedTourId, tourData?.id, tourData?.tourCode)
    : resolveTourId(tourData?.id, tourData?.tourCode);
  const diagnosticsRole = bookingData?.id?.startsWith('D-') ? 'driver' : 'passenger';
  const offlineSessionScope = useMemo(() => {
    const principalId = canonicalIdentity?.principalId;
    if (accountDeletionStatus.state !== 'idle' || !appSession || !diagnosticsTourId || !principalId || principalId === 'anonymous'
      || appSession.tourId !== diagnosticsTourId || appSession.principalId !== principalId) return null;
    return {
      tourId: diagnosticsTourId,
      principalId,
      role: diagnosticsRole,
      authUid: canonicalIdentity?.authUid || null,
      cacheOwnerId: bookingData?.id || principalId,
      sessionId: appSession.sessionId,
    };
  }, [accountDeletionStatus.state, appSession, bookingData?.id, canonicalIdentity?.authUid, canonicalIdentity?.principalId, diagnosticsRole, diagnosticsTourId]);
  offlineSessionScopeRef.current = offlineSessionScope;
  const driverTracking = useDriverTracking(offlineSessionScope, { initializing, logoutState: logoutStatus.state, expiresAtMs: appSession?.expiresAtMs });
  const offlineSessionScopeKey = offlineSessionScope
    ? `${offlineSessionScope.tourId}|${offlineSessionScope.role}|${offlineSessionScope.principalId}|${offlineSessionScope.cacheOwnerId}`
    : 'none';
  const driverOperationalScope = useMemo(() => {
    if (!isDriverSession || !diagnosticsTourId) return null;
    const normalized = driverTourPackService.normalizeScope({
      authUid: user?.uid,
      driverId: bookingData?.id,
      departureKey: bookingData?.assignedDepartureKey,
      tourId: diagnosticsTourId,
      startDate: tourData?.startDate,
    });
    return normalized.ok ? normalized : null;
  }, [
    bookingData?.assignedDepartureKey,
    bookingData?.id,
    diagnosticsTourId,
    isDriverSession,
    tourData?.startDate,
    user?.uid,
  ]);
  const driverTourPackState = useDriverTourPack(driverOperationalScope || {}, {
    enabled: Boolean(driverOperationalScope),
  });
  const currentDriverLifecycleScope = useMemo(() => (
    isDriverSession && diagnosticsTourId
      ? {
          authUid: user?.uid || null,
          driverId: bookingData?.id,
          departureKey: bookingData?.assignedDepartureKey || driverOperationalScope?.departureKey || null,
          tourId: diagnosticsTourId,
          startDate: tourData?.startDate || null,
        }
      : null
  ), [
    bookingData?.assignedDepartureKey,
    bookingData?.id,
    diagnosticsTourId,
    driverOperationalScope?.departureKey,
    isDriverSession,
    tourData?.startDate,
    user?.uid,
  ]);
  const currentDriverLifecycleScopeKey = currentDriverLifecycleScope
    ? [
        currentDriverLifecycleScope.authUid || '',
        currentDriverLifecycleScope.driverId || '',
        currentDriverLifecycleScope.departureKey || '',
        currentDriverLifecycleScope.tourId || '',
      ].join('|')
    : 'none';
  assignmentContextRef.current = { appSession, bookingData, tourData, currentDriverLifecycleScope, currentScreen,
    userUid: auth?.currentUser?.uid || user?.uid || null,
    get active() { return logoutStatusRef.current.state === 'idle' && accountDeletionStatus.state === 'idle'; } };

  const refreshAppData = (...args) => runRefreshAppData({ bookingService, chatService, driverTourPackActionService, isConnected, logger, offlineSessionScope: offlineSessionScope === offlineSessionScopeRef.current && sessionOwnsScope(appSessionRef.current, offlineSessionScope) ? offlineSessionScope : null, offlineSyncService, photoService, processOfflineSafetyQueue }, ...args);

  const { isConnected, firebaseConnected } = useDiagnostics({
    onForeground: refreshAppData,
    activeTourId: diagnosticsTourId,
    role: diagnosticsRole,
    offlineCacheOwnerId: bookingData?.id || null,
  });
  const passengerTrip = usePassengerTrip({
    scope: offlineSessionScope,
    bookingData, tourData, isConnected,
    enabled: passengerTripEnabled() && !isDriverSession && logoutStatus.state === 'idle',
    onInvalidSession: () => handlePassengerTripSessionInvalid({ appSession, purgeLocalSession, appSessionService, setLogoutStatus }),
  });
  const displayBooking = passengerTrip?.parts.booking?.data || bookingData;
  const hasPassengerTrip = Boolean(passengerTrip);
  const tripTourData = passengerTrip?.parts.tour?.data;
  const tripItineraryData = passengerTrip?.parts.itinerary?.data;
  const displayTour = useMemo(() => hasPassengerTrip ? {
    ...(tripTourData || tourData),
    itinerary: tripItineraryData === undefined ? tourData?.itinerary : tripItineraryData,
  } : tourData, [tripTourData, tripItineraryData, hasPassengerTrip, tourData]);
  const driverTourPackActions = useDriverTourPackActions({ pack: driverTourPackState.pack, driverId: bookingData?.id, authUid: user?.uid, isConnected });
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (offlineSessionScope !== offlineSessionScopeRef.current) return;
    if (offlineSessionScope && !sessionOwnsScope(appSessionRef.current, offlineSessionScope)) return;
    offlineSyncService.setActiveSessionScope(offlineSessionScope).catch((error) => {
      logger.warn('OfflineSync', 'Could not update active offline session scope', {
        error: error?.message || String(error),
      });
    });
  }, [offlineSessionScope]);

  useEffect(() => {
    const previous = previousDriverOperationalScopeRef.current;
    const previousNormalized = previous
      ? driverOperationalLifecycleService.normalizeScope(previous)
      : null;
    const currentNormalized = currentDriverLifecycleScope
      ? driverOperationalLifecycleService.normalizeScope(currentDriverLifecycleScope)
      : null;
    const previousKey = previousNormalized?.ok
      ? `${previousNormalized.driverId}|${previousNormalized.departureKey || previousNormalized.tourId}`
      : null;
    const currentKey = currentNormalized?.ok
      ? `${currentNormalized.driverId}|${currentNormalized.departureKey || currentNormalized.tourId}`
      : null;

    if (previousKey && currentKey && previousKey !== currentKey) {
      driverOperationalLifecycleService.purge(previous).then((result) => {
        if (!result.success) {
          logger.warn('DriverTourPack', 'Previous driver operational scope was only partially purged', {
            failedOperations: result.failures?.map((failure) => failure.name) || [],
          });
        }
      }).catch((error) => {
        logger.warn('DriverTourPack', 'Previous driver operational scope purge failed', {
          error: error?.message || String(error),
        });
      }).finally(() => {
        // The purge deliberately invalidates the previous replay generation. Restore
        // the newly-derived session scope only after that invalidation has finished.
        if (offlineSessionScope && offlineSessionScope === offlineSessionScopeRef.current
          && sessionOwnsScope(appSessionRef.current, offlineSessionScope)) {
          offlineSyncService.setActiveSessionScope(offlineSessionScope).catch(() => {});
        }
      });
      setDriverSessionGeneration((value) => value + 1);
    }
    previousDriverOperationalScopeRef.current = currentDriverLifecycleScope;
  }, [currentDriverLifecycleScope, currentDriverLifecycleScopeKey, offlineSessionScope]);

  useEffect(() => {
    if (!currentDriverLifecycleScope) return;
    if (driverTourPackState.state !== 'expired' && driverTourPackState.state !== 'withdrawn') return;
    const purgeKey = `${currentDriverLifecycleScopeKey}|${driverTourPackState.state}|${driverTourPackState.revision || 0}`;
    if (driverLifecyclePurgeRef.current === purgeKey) return;
    driverLifecyclePurgeRef.current = purgeKey;

    driverOperationalLifecycleService.purge(currentDriverLifecycleScope).then((result) => {
      if (!result.success) {
        logger.warn('DriverTourPack', 'Expired or withdrawn operational data was only partially purged', {
          state: driverTourPackState.state,
          failedOperations: result.failures?.map((failure) => failure.name) || [],
        });
      }
      setDriverSessionGeneration((value) => value + 1);
    }).catch((error) => {
      logger.warn('DriverTourPack', 'Expired operational data purge failed', {
        error: error?.message || String(error),
        state: driverTourPackState.state,
      });
    });
  }, [
    currentDriverLifecycleScope,
    currentDriverLifecycleScopeKey,
    driverTourPackState.revision,
    driverTourPackState.state,
  ]);

  useEffect(() => {
    installGlobalCrashDiagnostics();
    recordCrashBreadcrumb('App', 'application_starting', {
      currentScreen,
      environment: __DEV__ ? 'development' : 'production',
      storageMode,
    }, { remote: true });
    logger.info('App', 'Application starting', {
      environment: __DEV__ ? 'development' : 'production',
      storageMode
    });

    const bootstrap = async () => {
      await initializeApp();
    };

    bootstrap().catch((error) => logger.error('App', 'Bootstrap failure', { error: error.message }));

    return () => {
      clearLoginTransitionArtifacts();
      offlineSyncService.setActiveSessionScope(null).catch(() => {});
      if (typeof authUnsubscribeRef.current === 'function') authUnsubscribeRef.current();
      authUnsubscribeRef.current = null;
    };
  // Bootstrap and cleanup intentionally run once; runners capture the initial application boundary.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const shouldFlushNavigationDiagnostics = Boolean(user?.uid) || currentScreen !== 'Login';
    setDiagnosticsContext('navigation', {
      currentScreen,
      homeScreen,
      hasTourData: Boolean(tourData),
      hasBookingData: Boolean(bookingData),
      hasIdentityBinding: Boolean(identityBinding),
      isDriverSession,
      isImageViewerVisible,
    }, { flush: shouldFlushNavigationDiagnostics });
    recordCrashBreadcrumb('Navigation', 'screen_state_changed', {
      currentScreen,
      homeScreen,
      isImageViewerVisible,
    }, {
      remote: shouldFlushNavigationDiagnostics,
      reason: 'Navigation:screen_state_changed',
    });
  }, [bookingData, currentScreen, homeScreen, identityBinding, isDriverSession, isImageViewerVisible, tourData, user?.uid]);

  const persistPassengerIdentityForUser = (...args) => runPersistPassengerIdentityForUser({ IDENTITY_VERSION, isOpaquePassengerId, realtimeDb, toRealtimeKeySegment }, ...args);

  const persistDriverIdentityForUser = useCallback((args) => (
    runPersistDriverIdentityForUser({ normalizeTourId, realtimeDb }, args)
  ), []);

  useEffect(() => {
    const driverId = typeof bookingData?.id === 'string' && bookingData.id.trim().toUpperCase().startsWith('D-')
      ? bookingData.id.trim().toUpperCase()
      : null;
    const assignedTourId = resolveTourId(tourData?.id, bookingData?.assignedTourId, tourData?.tourCode);
    const authUid = user?.uid || null;

    if (!authUid || !driverId) return undefined;

    const persistKey = `${authUid}:${driverId}:${assignedTourId || 'unassigned'}`;
    if (driverIdentityPersistKeyRef.current === persistKey) return undefined;

    let cancelled = false;
    driverIdentityPersistKeyRef.current = persistKey;

    persistDriverIdentityForUser({ authUid, driverId, assignedTourId })
      .then((persisted) => {
        if (cancelled) return;
        logger.info('Identity', 'driver_identity_session_persist_success', {
          authUid: maskIdentifier(authUid),
          driverId: maskIdentifier(persisted.driverId),
          assignedTourId: persisted.assignedTourId || null,
        });
        recordCrashBreadcrumb('Identity', 'driver_identity_session_persist_success', {
          hasAuthUid: Boolean(authUid),
          driverId: maskIdentifier(persisted.driverId),
          assignedTourId: persisted.assignedTourId || null,
        }, { remote: true, reason: 'Identity:driver_identity_session_persist_success' });
      })
      .catch((error) => {
        if (cancelled) return;
        driverIdentityPersistKeyRef.current = null;
        logger.error('Identity', 'driver_identity_session_persist_failure', {
          authUid: maskIdentifier(authUid),
          driverId: maskIdentifier(driverId),
          assignedTourId,
          error: error.message,
          code: error?.code || null,
        });
        recordCrashBreadcrumb('Identity', 'driver_identity_session_persist_failure', {
          hasAuthUid: Boolean(authUid),
          driverId: maskIdentifier(driverId),
          assignedTourId,
          error: error.message,
          code: error?.code || null,
        }, { remote: true, reason: 'Identity:driver_identity_session_persist_failure' });
      });

    return () => {
      cancelled = true;
    };
  }, [
    bookingData?.assignedTourId,
    bookingData?.id,
    persistDriverIdentityForUser,
    tourData?.id,
    tourData?.tourCode,
    user?.uid,
  ]);

  const repairIdentityBindingFromSession = (...args) => runRepairIdentityBindingFromSession({ IDENTITY_VERSION, SESSION_KEYS, SessionStorage, isOpaquePassengerId, normalizePassengerEmail, persistPassengerIdentityForUser, setIdentityBinding, toRealtimeKeySegment, appSessionRef, appSessionService }, ...args);

  const hydrateIdentityBindingForCurrentUser = (...args) => runHydrateIdentityBindingForCurrentUser({ IDENTITY_VERSION, SESSION_KEYS, SessionStorage, isOpaquePassengerId, logger, maskIdentifier, realtimeDb, repairIdentityBindingFromSession, setIdentityBinding, toRealtimeKeySegment, appSessionRef, appSessionService }, ...args);

  const initializeApp = (...args) => runInitializeApp({ isConnected, isCurrent: (() => { const generation = sessionGenerationRef.current; return () => generation === sessionGenerationRef.current; })(), SESSION_KEYS, STARTUP_CONNECTION_ERROR_MESSAGE, SessionStorage, appSessionService, authHelpers, authUnsubscribeRef, handleAuthStateChange, hydrateIdentityBindingForCurrentUser, localSessionCleanupService, logger, maskIdentifier, recordCrashBreadcrumb, restoreSession, setAccountDeletionStatus, setAppSession, setAuthError, setDiagnosticsAuthUid, setInitializing, setLogoutStatus, setUser }, ...args);

  const retryInitialization = (...args) => runRetryInitialization({ initializeApp, setAuthError, setInitializing }, ...args);

  const handleAuthStateChange = (...args) => runHandleAuthStateChange({ initializing, logger, maskIdentifier, recordCrashBreadcrumb, setDiagnosticsAuthUid, setDiagnosticsContext, setInitializing, setUser }, ...args);

  const restoreSession = (...args) => runRestoreSession({ IDENTITY_VERSION, SESSION_KEYS, SessionStorage, appSessionService, appSessionRef, auth, driverTourPackService, driverOperationalLifecycleService, stopDriverTracking: driverTracking.stop, normalizeTourId, realtimeDb, isOpaquePassengerId, logger, normalizePassengerIdentityProjection, normalizePassengerTourProjection, routeHistoryRef, setBookingData, setCurrentScreen, setIdentityBinding, setTourCode, setTourData }, ...args);

  const loadNotificationOnboardingState = (...args) => runLoadNotificationOnboardingState({ SESSION_KEYS, SessionStorage, logger }, ...args);

  const saveNotificationOnboardingState = (...args) => runSaveNotificationOnboardingState({ SESSION_KEYS, SessionStorage, logger }, ...args);

  const shouldShowNotificationOnboarding = (...args) => runShouldShowNotificationOnboarding({ NOTIFICATION_ONBOARDING_REMINDER_MS, loadNotificationOnboardingState, parseTimestampMs }, ...args);

  const saveSession = (overrides = {}) => runSaveSessionProjection({
    SESSION_KEYS, SessionStorage, logger, tourData, bookingData, currentScreen, identityBinding,
    appSession, appSessionService, appSessionRef,
    passengerTripActive: passengerTripEnabled() && !isDriverSession,
  }, overrides);
  const handleDriverAssignmentChange = (...args) => runHandleDriverAssignmentChange({ SESSION_KEYS, appSessionService, appSessionRef, assignmentReconciliationRef, loginProjectionRef, getCurrentContext: () => assignmentContextRef.current, sessionGenerationRef, offlineSyncService, stopDriverTracking: driverTracking.stop, driverLifecyclePurgeRef, driverOperationalLifecycleService, driverTourPackService, logger, normalizeTourId, previousDriverOperationalScopeRef, realtimeDb, setAppSession, setBookingData, setCurrentScreen, setScreenParams, routeHistoryRef, setDriverSessionGeneration, setTourCode, setTourData }, ...args);
  driverAssignmentChangeRef.current = handleDriverAssignmentChange;

  useEffect(() => {
    const scope = currentDriverLifecycleScope;
    const currentAuthUid = user?.uid || null;
    if (!scope || !currentAuthUid || !realtimeDb) return undefined;

    const validationSeq = ++assignmentValidationSeqRef.current;
    const assignmentRef = realtimeDb.ref(`tour_manifests/${scope.tourId}/assigned_drivers/${scope.driverId}`);
    let handlingInvalidation = false;

    const handleInvalidAssignment = async (reason) => {
      if (handlingInvalidation || validationSeq !== assignmentValidationSeqRef.current) return;
      handlingInvalidation = true;
      try {
        if (validationSeq !== assignmentValidationSeqRef.current) return;
        // The own session is authoritative, including a null (unassigned) tour.
        // Never infer a transition from a profile helper or clear projections
        // independently of the accepted session revision.
        await driverAssignmentChangeRef.current?.({});
      } catch (error) {
        logger.warn('DriverTourPack', 'Could not reconcile failed driver assignment validation', {
          reason,
          error: error?.message || String(error),
        });
      } finally {
        handlingInvalidation = false;
      }
    };

    const onValue = (snapshot) => {
      if (snapshot.val() !== true) {
        handleInvalidAssignment('MANIFEST_ASSIGNMENT_MISSING');
      }
    };
    const onCancelled = () => {
      handleInvalidAssignment('MANIFEST_ASSIGNMENT_DENIED');
    };
    assignmentRef.on('value', onValue, onCancelled);

    return () => {
      assignmentValidationSeqRef.current += 1;
      assignmentRef.off('value', onValue);
    };
  }, [
    bookingData,
    currentDriverLifecycleScope,
    currentDriverLifecycleScopeKey,
    routeHistoryRef,
    setCurrentScreen,
    setScreenParams,
    user?.uid,
  ]);

  const resolveOfflineLogin = (...args) => runResolveOfflineLogin({ SESSION_KEYS, SessionStorage, appSessionService, logger, maskIdentifier, offlineSyncService, resolveOfflineLoginFromCache }, ...args);

  const handleLoginSuccess = (...args) => runHandleLoginSuccess({ IDENTITY_VERSION, SESSION_KEYS, appSessionRef, loginAttemptRef, loginProjectionRef, getCurrentContext: () => assignmentContextRef.current, appSessionService, auth, bookingService, driverLifecyclePurgeRef, driverTourPackService, getLoginTransitionDurationMs, identityBinding, joinTour, logger, loginDiagnostics, maskIdentifier, normalizePassengerEmail, offlineSyncService, persistDriverIdentityForUser, persistPassengerIdentityForUser, realtimeDb, recordCrashBreadcrumb, resetLoginTransition, resolveTourId, routeHistoryRef, saveSession, sessionGenerationRef, setAppSession, setBookingData, setCurrentScreen, setIdentityBinding, setLogoutStatus, setScreenParams, setTourCode, setTourData, shouldShowNotificationOnboarding, startLoginTransition, toRealtimeKeySegment, user }, ...args);

  const handleNotificationOnboardingComplete = (...args) => runHandleNotificationOnboardingComplete({ appSessionRef, loginProjectionRef, homeScreen, navigateTo, saveNotificationOnboardingState, user }, ...args);

  useNotificationSessionNavigation({
    responseReady: !initializing && !authError && logoutStatus.state === 'idle' && !loginTransition,
    driverTourPackFeature,
    authUid: accountDeletionStatus.state === 'idle' ? user?.uid : null,
    appSession: accountDeletionStatus.state === 'idle' ? appSession : null,
    authContextSettled: !initializing, bookingId: bookingData?.id, isConnected, isDriver: isDriverSession,
    navigateTo, roleContextSettled: !initializing, sessionContextSettled: !initializing, tourId: tourData?.id,
  });

  const clearSessionState = (...args) => runClearSessionState({ SESSION_KEYS, SessionStorage, logger, routeHistoryRef, setBookingData, setCurrentScreen, setIdentityBinding, setScreenParams, setTourCode, setTourData }, ...args);

  const purgeLocalSession = (...args) => runPurgeLocalSession({ appSession, appSessionRef, auth, bookingData, clearSessionState, currentDriverLifecycleScope, driverLifecyclePurgeRef, localSessionCleanupService, logoutContextRef, previousDriverOperationalScopeRef, purgeDriverTracking: driverTracking.purgeScope, settleDriverAssignmentRetirement: () => settleDriverAssignmentRetirement(assignmentReconciliationRef, { pendingLoginWork: () => loginProjectionRef.current?.projectionTask }), setAppSession, setDriverSessionGeneration, tourData, user }, ...args);

  const handleLogout = (...args) => runHandleLogout({ appSession, appSessionService, auth, bookingData, currentDriverLifecycleScope, logger, logoutContextRef, purgeLocalSession, setAppSession, setLogoutStatus, stopDriverTracking: driverTracking.stop, tourData, user }, ...args);

  const retryPendingLogout = useLogoutLifecycle({
    appSession, appSessionRef, onSession: event => runHandleSessionRevisionChange({
      appSessionRef, appSessionService, getCurrentContext: () => assignmentContextRef.current,
      setAppSession, reconcileDriverSession: handleDriverAssignmentChange,
    }, event),
    disabled: initializing || Boolean(authError) || accountDeletionStatus.state !== 'idle', isConnected,
    logoutContextRef, logoutStatus, logoutStatusRef, purgeLocalSession, sessionGenerationRef,
    setCurrentScreen, setLogoutStatus,
    userUid: user?.uid,
  });

  const { finishAccountDeletion, handleStartAccountDeletion, retryAccountDeletion } = useAccountDeletionShellLifecycle({
    accountDeletionStatus, appSession, driverOperationalScope: currentDriverLifecycleScope, isConnected, purgeDriverTracking: driverTracking.purgeScope,
    setAccountDeletionStatus, setAppSession, setCurrentScreen, setUser,
  });
  useEffect(() => {
    if (accountDeletionStatus.state !== 'idle' || !isConnected || !firebaseConnected || !offlineSessionScope) return;
    if (offlineSessionScope !== offlineSessionScopeRef.current || !sessionOwnsScope(appSessionRef.current, offlineSessionScope)) return;
    Promise.allSettled([
      offlineSyncService.replayQueue({
        services: { bookingService, chatService, photoService, driverTourPackActionService },
        scope: offlineSessionScope,
      }),
      processOfflineSafetyQueue(offlineSessionScope),
    ]).catch((error) => {
      logger.warn('OfflineSync', 'Foreground replay coordination failed', {
        error: error?.message || String(error),
      });
    });
  }, [accountDeletionStatus.state, isConnected, firebaseConnected, offlineSessionScope, offlineSessionScopeKey]);

  return (
    <AppShellView
      accountDeletionStatus={accountDeletionStatus}
      authError={authError}
      driverTracking={driverTracking}
      edgeSwipeResponder={edgeSwipeResponder}
      initializing={initializing}
      insets={insets}
      isConnected={isConnected}
      loginProgress={loginProgress}
      loginTransition={loginTransition}
      logoutStatus={logoutStatus}
      retryInitialization={retryInitialization}
      retryPendingLogout={retryPendingLogout}
      retryAccountDeletion={retryAccountDeletion}
      finishAccountDeletion={finishAccountDeletion}
      routerProps={{
        appSession,
        bookingData: displayBooking,
        canonicalIdentity,
        currentScreen,
        driverSessionGeneration,
        driverTracking,
        driverTourPackActions,
        driverTourPackFeature,
        driverTourPackState,
        handleStartAccountDeletion,
        handleDriverAssignmentChange,
        handleLoginSuccess,
        handleLogout,
        handleNotificationOnboardingComplete,
        handleViewerVisibilityChange,
        homeScreen,
        identityBinding,
        isConnected,
        isDriverSession,
        navigateBack,
        navigateTo,
        offlineSessionScope,
        passengerTrip,
        resolveOfflineLogin,
        screenParams,
        tourCode,
        tourData: displayTour,
        user,
      }}
    />
  );
}
