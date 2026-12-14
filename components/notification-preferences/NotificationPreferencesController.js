import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import * as Notifications from 'expo-notifications';
import { AppState, Linking } from 'react-native';
import {
  saveUserPreferences,
  getUserPreferences,
  subscribeNotificationDeviceReadiness,
  primeNotificationPermissions,
} from '../../services/notificationService';
import logger from '../../services/loggerService';
import {
  TOUR_NOTIFICATION_CATEGORIES,
  TOUR_NOTIFICATION_CATEGORY_KEYS,
} from '../../utils/notificationCategories';

import NotificationPreferencesView from './NotificationPreferencesView';
import useNotificationFeedController from './useNotificationFeedController';
import {
  ONBOARDING_COPY,
  PERMISSION_TONE_BY_STATE,
  DEFAULT_MARKETING_PREFERENCES_MODEL as defaultMarketingPrefs,
  DEFAULT_OPS_PREFERENCES as defaultOpsPrefs,
  MARKETING_PREFERENCE_META as marketingPreferenceMeta,
  OPS_PREFERENCE_META as opsPreferenceMeta,
} from './notificationPreferenceModel';
export default function NotificationPreferencesScreen({
  appSession,
  passengerTrip,
  onBack,
  userId,
  cacheOwnerId = userId,
  isOnboarding = false,
  audience = 'passenger',
  onComplete,
  returnTo,
  tourId,
  onNavigate,
  initialMarketingCategoryKey = null,
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [emptyStateMessage, setEmptyStateMessage] = useState('');
  const [statusBanner, setStatusBanner] = useState(null);
  const [lastSavedAt, setLastSavedAt] = useState('');
  const [testStatus, setTestStatus] = useState({ type: '', message: '' });
  const [permissionStatus, setPermissionStatus] = useState({ state: 'unavailable', description: '' });
  const [deviceReadiness, setDeviceReadiness] = useState(null);
  const [onboardingActionBusy, setOnboardingActionBusy] = useState(false);
  const [activeMarketingPreset, setActiveMarketingPreset] = useState('none');
  const [marketingExpanded, setMarketingExpanded] = useState(false);

  // 1. Operational Alerts (During the tour)
  const [opsPrefs, setOpsPrefs] = useState(defaultOpsPrefs);

  // 2. Marketing Interests (Future tours)
  const [marketingPrefs, setMarketingPrefs] = useState(() => ({ ...defaultMarketingPrefs }));
  const [initialOpsPrefs, setInitialOpsPrefs] = useState(null);
  const [initialMarketingPrefs, setInitialMarketingPrefs] = useState(null);
  const mountedRef = useRef(true);
  const preferenceLoadSeqRef = useRef(0);
  const initialCategoryHandledRef = useRef(null);
  const notificationFeed = useNotificationFeedController({
    appSession,
    passengerTrip,
    cacheOwnerId,
    isOnboarding,
    mountedRef,
    onNavigate,
    tourId,
    userId,
  });

  const activeOpsPreset = Object.values(opsPrefs).every(Boolean) ? 'all'
    : !Object.values(opsPrefs).some(Boolean) ? 'none'
      : Object.keys(defaultOpsPrefs).every((key) => opsPrefs[key] === defaultOpsPrefs[key]) ? 'essential' : 'custom';
  const marketingOnly = audience === 'marketing';
  const busyRef = useRef(false);
  const hasChanges =
    initialOpsPrefs !== null &&
    initialMarketingPrefs !== null &&
    (JSON.stringify(opsPrefs) !== JSON.stringify(initialOpsPrefs) ||
      JSON.stringify(marketingPrefs) !== JSON.stringify(initialMarketingPrefs));

  const opsEnabledCount = useMemo(() => Object.values(opsPrefs).filter(Boolean).length, [opsPrefs]);
  const marketingEnabledCount = useMemo(() => Object.values(marketingPrefs).filter(Boolean).length, [marketingPrefs]);

  useEffect(() => {
    logger.trackScreen('NotificationPreferences', {
      isOnboarding,
      audience,
      returnTo: returnTo || null,
      hasUserId: Boolean(userId),
    });
  }, [audience, isOnboarding, returnTo, userId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      preferenceLoadSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setDeviceReadiness(null);
    if (!userId) return undefined;
    let active = true;
    const unsubscribe = subscribeNotificationDeviceReadiness(userId, (next) => {
      if (active) setDeviceReadiness(next);
    });
    return () => { active = false; unsubscribe(); };
  }, [userId]);

  useEffect(() => {
    if (loading || isOnboarding || !initialMarketingCategoryKey) return;
    if (!TOUR_NOTIFICATION_CATEGORY_KEYS.includes(initialMarketingCategoryKey)) return;
    if (initialCategoryHandledRef.current === initialMarketingCategoryKey) return;

    initialCategoryHandledRef.current = initialMarketingCategoryKey;
    setMarketingExpanded(true);
    const category = TOUR_NOTIFICATION_CATEGORIES.find((item) => item.key === initialMarketingCategoryKey);
    setStatusBanner({
      type: 'info',
      message: category
        ? `Opened ${category.label} notification settings.`
        : 'Opened future-tour notification settings.',
    });
  }, [initialMarketingCategoryKey, isOnboarding, loading]);

  const loadPreferences = useCallback(async () => {
    const requestSeq = ++preferenceLoadSeqRef.current;
    const canApplyRequest = () => mountedRef.current && requestSeq === preferenceLoadSeqRef.current;

    busyRef.current = false;
    setSaving(false);
    setOnboardingActionBusy(false);
    setLastSavedAt('');
    setLoading(true);
    setLoadError('');
    setEmptyStateMessage('');
    setStatusBanner(null);

    logger.info('NotificationPreferences', 'Preference load started', {
      hasUserId: Boolean(userId),
      isOnboarding,
      audience,
    });

    if (!userId) {
      logger.warn('NotificationPreferences', 'Preference load blocked without user id', {
        isOnboarding,
        audience,
      });
      if (canApplyRequest()) {
        setEmptyStateMessage('Sign in to manage notifications.');
        setLoading(false);
      }
      return;
    }

    try {
      const [permissionProbe, saved] = await Promise.all([
        primeNotificationPermissions({
          userId,
          requestIfNeeded: false,
          persistState: false,
        }),
        getUserPreferences(userId, { throwOnError: true, preferDevice: audience === 'marketing', canonicalMarketing: true }),
      ]);
      if (!canApplyRequest()) return;
      if (permissionProbe?.success) {
        setPermissionStatus(permissionProbe.data);
        logger.info('NotificationPreferences', 'Permission probe completed during load', {
          state: permissionProbe.data?.state,
          granted: permissionProbe.data?.granted,
          canAskAgain: permissionProbe.data?.canAskAgain,
          requestIfNeeded: false,
        });
      } else {
        logger.warn('NotificationPreferences', 'Permission probe failed during load', {
          error: permissionProbe?.error || 'unknown',
          requestIfNeeded: false,
        });
      }


      const nextOpsPrefs = saved?.ops
        ? { ...defaultOpsPrefs, ...saved.ops }
        : { ...defaultOpsPrefs };
      const nextMarketingPrefs = saved?.marketing
        ? { ...defaultMarketingPrefs, ...saved.marketing }
        : { ...defaultMarketingPrefs };

      setOpsPrefs(nextOpsPrefs);
      setMarketingPrefs(nextMarketingPrefs);
      setActiveMarketingPreset(Object.values(nextMarketingPrefs).every(Boolean) ? 'all'
        : Object.values(nextMarketingPrefs).some(Boolean) ? 'custom' : 'none');
      setInitialOpsPrefs(nextOpsPrefs);
      setInitialMarketingPrefs(nextMarketingPrefs);
      logger.info('NotificationPreferences', 'Preference load completed', {
        opsEnabledCount: Object.values(nextOpsPrefs).filter(Boolean).length,
        marketingEnabledCount: Object.values(nextMarketingPrefs).filter(Boolean).length,
        hadSavedOpsPrefs: Boolean(saved?.ops),
        hadSavedMarketingPrefs: Boolean(saved?.marketing),
      });
    } catch (error) {
      logger.error('NotificationPreferences', 'Preference load failed', {
        error: error?.message || String(error),
      });
      if (canApplyRequest()) {
        setLoadError('We could not load your notification settings. Please try again.');
      }
    } finally {
      if (canApplyRequest()) {
        setLoading(false);
      }
    }
  }, [audience, isOnboarding, userId]);

  useEffect(() => {
    loadPreferences();
  }, [loadPreferences, appSession?.sessionId]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', async (nextState) => {
      if (nextState !== 'active' || !userId) return;
      const probe = await primeNotificationPermissions({
        userId,
        requestIfNeeded: false,
        persistState: false,
      });
      if (mountedRef.current && probe?.success) setPermissionStatus(probe.data);
    });
    return () => subscription.remove();
  }, [userId]);

  const completeOnboarding = async (status) => {
    logger.info('NotificationPreferences', 'Notification onboarding completing', {
      status,
      audience,
      returnTo: returnTo || null,
    });
    if (typeof onComplete === 'function') {
      await onComplete({
        status,
        audience,
        returnTo,
      });
      return;
    }
    onBack?.();
  };

  const persist = async (enable) => {
    if (!userId || busyRef.current || loading) return;
    const seq = preferenceLoadSeqRef.current;
    const isCurrent = () => mountedRef.current && seq === preferenceLoadSeqRef.current;
    busyRef.current = true;
    const setBusy = enable ? setOnboardingActionBusy : setSaving;
    setBusy(true);
    setStatusBanner(null);
    try {
      // Saving is silent. Only the explicit Enable action may open an OS prompt.
      const probe = await primeNotificationPermissions({ userId, requestIfNeeded: enable, persistState: false });
      if (!isCurrent()) return;
      if (!probe?.success) {
        setStatusBanner({ type: 'error', message: 'Could not check permissions. Please try again.' });
        return;
      }
      setPermissionStatus(probe.data);
      const result = await saveUserPreferences(userId, { ops: opsPrefs, marketing: marketingPrefs }, {
        appSession, expectedAuthUid: userId, isCurrent, marketingOnly,
        permissionState: probe.data, initialMarketing: initialMarketingPrefs,
      });
      if (!isCurrent()) return;
      if (!result.success) {
        setStatusBanner({ type: 'error', message: result.deviceSaved
          ? 'Future tour settings saved. Tour settings could not be confirmed. Please retry.'
          : 'Could not confirm your settings. Check your connection and try again.' });
        return;
      }
      setInitialOpsPrefs({ ...opsPrefs });
      const confirmed = result.preferences?.marketing || marketingPrefs;
      setMarketingPrefs(confirmed);
      setInitialMarketingPrefs({ ...confirmed });
      setLastSavedAt(new Date().toISOString());
      if (probe.data?.granted !== true || result.registrationPending) {
        setStatusBanner({ type: 'info', message: result.warning || 'Notifications are disabled on this device.' });
        return;
      }
      if (isOnboarding) await completeOnboarding('completed');
      else setStatusBanner({ type: 'success', message: 'Your notification settings have been saved on this device.' });
    } catch (error) {
      logger.warn('NotificationPreferences', 'Could not finish preference save', { error: error?.message });
      if (isCurrent()) setStatusBanner({ type: 'error', message: 'Could not finish saving. Please retry.' });
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };
  const handleSave = () => persist(false);
  const handleEnableNow = () => persist(true);

  const handleMaybeLater = async () => {
    logger.info('NotificationPreferences', 'Onboarding skipped', { audience, returnTo: returnTo || null });
    await completeOnboarding('skipped');
  };

  const applyOpsPreset = (preset) => {
    if (busyRef.current) return;
    logger.debug('NotificationPreferences', 'Operational preset applied', { preset });
    if (preset === 'all') {
      setOpsPrefs({
        driver_updates: true,
        itinerary_changes: true,
        group_chat: true,
        group_photos: true,
      });
      return;
    }

    if (preset === 'essential') {
      setOpsPrefs({
        driver_updates: true,
        itinerary_changes: true,
        group_chat: true,
        group_photos: false,
      });
      return;
    }

    setOpsPrefs({
      driver_updates: false,
      itinerary_changes: false,
      group_chat: false,
      group_photos: false,
    });
  };

  const applyMarketingPreset = (preset) => {
    if (busyRef.current) return;
    logger.debug('NotificationPreferences', 'Marketing preset applied', { preset });
    setActiveMarketingPreset(preset);
    const buildMarketingPrefs = (enabledKeys = []) => {
      const nextPrefs = { ...defaultMarketingPrefs };
      enabledKeys.forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(nextPrefs, key)) {
          nextPrefs[key] = true;
        }
      });
      return nextPrefs;
    };

    if (preset === 'recommended') {
      setMarketingPrefs(buildMarketingPrefs([
        'day_trips',
        'mystery_breaks',
        'scotland_highlands_islands',
        'european_breaks',
        'steam_train_tours',
      ]));
      return;
    }

    if (preset === 'all') {
      setMarketingPrefs(buildMarketingPrefs(TOUR_NOTIFICATION_CATEGORY_KEYS));
      return;
    }

    setMarketingPrefs({ ...defaultMarketingPrefs });
  };

  const activeOnboardingCopy = ONBOARDING_COPY[audience] || ONBOARDING_COPY.passenger;
  const permissionTone = PERMISSION_TONE_BY_STATE[permissionStatus?.state] || PERMISSION_TONE_BY_STATE.unavailable;

  const handleTestNotification = async () => {
    try {
      logger.info('NotificationPreferences', 'Test notification started', {
        permissionState: permissionStatus?.state || 'unknown',
      });
      setTestStatus({ type: 'progress', message: 'Checking notification permissions...' });

      const probe = await primeNotificationPermissions({ userId, requestIfNeeded: false, persistState: false });
      if (!mountedRef.current) return;

      if (!probe?.data?.granted) {
        logger.warn('NotificationPreferences', 'Test notification blocked without permission', {
          permissionState: permissionStatus?.state || 'unknown',
        });
        setTestStatus({
          type: 'error',
          message: 'Permission check failed. Enable notifications in device settings and retry.',
        });
        return;
      }

      setTestStatus({ type: 'progress', message: 'Sending a local test notification...' });

      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'LLT local display test',
          body: 'Your phone displayed this local alert. This test does not check push delivery.',
          sound: true,
          data: {
            screen: 'NotificationPreferences',
            notificationType: 'local_test',
            timestamp: Date.now(),
          },
        },
        trigger: null, // null means trigger immediately
      });
      if (!mountedRef.current) return;

      setTestStatus({
        type: 'success',
        message: 'Local alert scheduled. If it did not appear, check your device settings.',
      });
      logger.info('NotificationPreferences', 'Test notification scheduled', {
        permissionState: permissionStatus?.state || 'unknown',
      });

    } catch (error) {
      logger.error('NotificationPreferences', 'Test notification failed', {
        error: error?.message || String(error),
      });
      if (mountedRef.current) {
        setTestStatus({
          type: 'error',
          message: 'Test notification could not be sent. Check OS notification settings and try again.',
        });
      }
    }
  };

  return (
    <NotificationPreferencesView
      activeMarketingPreset={activeMarketingPreset}
      activeOnboardingCopy={activeOnboardingCopy}
      activeOpsPreset={activeOpsPreset}
      applyMarketingPreset={applyMarketingPreset}
      setActiveMarketingPreset={setActiveMarketingPreset}
      applyOpsPreset={applyOpsPreset}
      emptyStateMessage={emptyStateMessage}
      deviceReadiness={deviceReadiness}
      formatTimestamp={notificationFeed.formatTimestamp}
      handleEnableNow={handleEnableNow}
      handleMarkAllNotificationsRead={notificationFeed.markAllRead}
      handleMaybeLater={handleMaybeLater}
      handleOpenNotification={notificationFeed.open}
      handleOpenSettings={() => Linking.openSettings()}
      handleRetryNotificationFeed={notificationFeed.retry}
      handleSave={handleSave}
      handleTestNotification={handleTestNotification}
      hasChanges={hasChanges}
      isOnboarding={isOnboarding}
      marketingOnly={marketingOnly}
      hasTour={Boolean(appSession?.tourId)}
      lastSavedAt={lastSavedAt}
      loadError={loadError}
      loadPreferences={loadPreferences}
      loading={loading}
      marketingEnabledCount={marketingEnabledCount}
      marketingExpanded={marketingExpanded}
      marketingPreferenceMeta={marketingPreferenceMeta}
      marketingPrefs={marketingPrefs}
      notificationFeed={notificationFeed.items}
      notificationFeedBusy={notificationFeed.busy}
      notificationFeedError={notificationFeed.error}
      notificationFeedLoading={notificationFeed.loading}
      notificationFeedStale={notificationFeed.stale}
      notificationUnreadCount={notificationFeed.unreadCount}
      onBack={onBack}
      onboardingActionBusy={onboardingActionBusy}
      opsEnabledCount={opsEnabledCount}
      opsPreferenceMeta={opsPreferenceMeta}
      opsPrefs={opsPrefs}
      permissionStatus={permissionStatus}
      permissionTone={permissionTone}
      saving={saving}
      setMarketingExpanded={setMarketingExpanded}
      setMarketingPrefs={setMarketingPrefs}
      setOpsPrefs={setOpsPrefs}
      statusBanner={statusBanner}
      testStatus={testStatus}
    />
  );
}
