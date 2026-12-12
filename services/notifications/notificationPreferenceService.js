import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import appMetadataModule from '../appMetadata';
import {
  TOUR_NOTIFICATION_CATEGORY_KEYS,
  hasMarketingPreferenceInput,
} from '../../utils/notificationCategories';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  extractPreferenceSource,
  hasOwn,
  logger,
  maskIdentifier,
  realtimeDb,
  resolveNotificationUserId,
  validatePreferences,
  withTimeout,
} from './notificationContext';
import {
  buildUnavailableTokenPatch,
  normalizeNotificationPreferences,
  primeNotificationPermissions,
  registerForPushNotificationsAsync,
} from './notificationRegistrationService';
import { updateNotificationPreferences } from './notificationDeviceApiService';

const { resolveAppVersionMetadata } = appMetadataModule;

// Account switches and auth hydration may finish while the OS prompt is open.
const assertSaveOwner = (uid, options) => {
  if ((options.expectedAuthUid && options.expectedAuthUid !== uid)
    || (options.appSession?.authUid && options.appSession.authUid !== uid)
    || (options.isCurrent && !options.isCurrent())) {
    throw new Error('Notification session changed.');
  }
};

const sessionFields = (session) => {
  if (!session) return {};
  if (!session.sessionId || !Number.isSafeInteger(session.sessionRevision) || session.sessionRevision <= 0
    || (session.expiresAtMs && session.expiresAtMs <= Date.now())) {
    throw new Error('Notification session expired.');
  }
  return {
    appSessionId: session.sessionId,
    appSessionRevision: session.sessionRevision,
    tourId: session.tourId || null,
    operationalEligible: Boolean(session.tourId),
  };
};

export const saveUserPreferences = async (userId, preferences, options = {}) => {
  let deviceSaved = false;
  try {
    // Validate inputs
    const validatedUserId = resolveNotificationUserId(userId);
    assertSaveOwner(validatedUserId, options);
    const validatedPreferences = validatePreferences(preferences);
    logger.info('NotificationService', 'Preference save started', {
      userId: maskIdentifier(validatedUserId),
      hasOps: Boolean(extractPreferenceSource(validatedPreferences)?.ops),
      hasMarketing: Boolean(extractPreferenceSource(validatedPreferences)?.marketing),
    });

    if (!realtimeDb) {
      throw new Error('Database not initialized');
    }

    const userRef = realtimeDb.ref(`users/${validatedUserId}`);

    // Verify the remote destination before triggering an OS permission prompt.
    // Permission decisions can take human time, so keep a bounded one-minute gate.
    const existingRemotePreferences = await getUserPreferences(validatedUserId, {
      throwOnError: true, preferDevice: options.marketingOnly, canonicalMarketing: true,
    }) || DEFAULT_NOTIFICATION_PREFERENCES;
    assertSaveOwner(validatedUserId, options);
    const suppliedPermissionState = options?.permissionState;
    const permissionProbe = suppliedPermissionState?.state
      ? { success: true, data: suppliedPermissionState }
      : await withTimeout(primeNotificationPermissions({
        userId: validatedUserId,
        requestIfNeeded: options?.requestIfNeeded === true,
        persistState: false,
      }), 'Permission check timeout', 60_000);

    if (!permissionProbe?.success || !permissionProbe.data?.state) {
      throw new Error('Could not check notification permissions.');
    }
    const incomingPreferences = normalizeNotificationPreferences(validatedPreferences);
    const incomingSource = extractPreferenceSource(validatedPreferences);

    const mergedOps = {
      ...DEFAULT_NOTIFICATION_PREFERENCES.ops,
      ...(existingRemotePreferences.ops || {}),
    };

    if (incomingSource?.ops && typeof incomingSource.ops === 'object') {
      Object.keys(DEFAULT_NOTIFICATION_PREFERENCES.ops).forEach((key) => {
        if (hasOwn(incomingSource.ops, key)) {
          mergedOps[key] = incomingPreferences.ops[key];
        }
      });
    }

    const mergedMarketing = {
      ...DEFAULT_NOTIFICATION_PREFERENCES.marketing,
      ...(existingRemotePreferences.marketing || {}),
    };

    let editsMarketing = false;
    if (incomingSource?.marketing && typeof incomingSource.marketing === 'object') {
      TOUR_NOTIFICATION_CATEGORY_KEYS.forEach((key) => {
        if (hasMarketingPreferenceInput(incomingSource.marketing, key)
          && (!options.initialMarketing || options.initialMarketing[key] !== incomingPreferences.marketing[key])) {
          editsMarketing = true;
          mergedMarketing[key] = incomingPreferences.marketing[key];
        }
      });
    }

    const mergedPreferences = {
      ops: mergedOps,
      marketing: mergedMarketing,
    };

    const permissionState = permissionProbe.data;
    const token = permissionState.granted
      ? await registerForPushNotificationsAsync(3, { permissionGranted: true })
      : null;
    const nowIso = new Date().toISOString();
    const appVersionMetadata = resolveAppVersionMetadata({ constants: Constants, platform: Platform });

    // The device endpoint owns consent and performs its own bounded retries.
    // A transient Expo lookup failure must not retire a working token.
    assertSaveOwner(validatedUserId, options);
    const result = await updateNotificationPreferences({
      ...sessionFields(options.appSession),
      ...(token || !permissionState.granted ? { pushToken: token } : {}),
      permissionState: permissionState.state,
      permissionCanAskAgain: permissionState.canAskAgain === true,
      ...(editsMarketing ? { marketingPreferences: mergedMarketing } : {}),
      appVersion: appVersionMetadata.appVersion,
      appBuild: appVersionMetadata.appBuild,
      platform: Platform.OS,
    }, { expectedAuthUid: validatedUserId });
    deviceSaved = true;
    assertSaveOwner(validatedUserId, options);
    const updateData = token ? {
      pushToken: token,
      pushTokenStatus: 'ACTIVE',
      pushTokenUpdatedAt: nowIso,
      pushTokenProvider: 'expo',
      pushTokenInvalidReason: null,
      pushPermissionState: permissionState.state,
      pushPermissionCanAskAgain: permissionState.canAskAgain,
      pushPermissionUpdatedAt: nowIso,
      preferences: mergedPreferences,
      lastUpdated: nowIso,
      deviceOS: Platform.OS,
      deviceModel: Device.modelName || 'Unknown',
      appVersion: appVersionMetadata.appVersion,
      appBuild: appVersionMetadata.appBuild,
      osVersion: appVersionMetadata.osVersion,
    } : permissionState.granted ? { preferences: mergedPreferences, lastUpdated: nowIso }
      : buildUnavailableTokenPatch({ nowIso, permissionState, mergedPreferences });

    if (!options.marketingOnly) await withTimeout(userRef.update(updateData), 'Preferences save timeout');

    const registrationPending = permissionState.granted && (!token
      || (options.appSession?.tourId && result.device?.operationalEligible === false)
      || (Object.values(mergedMarketing).some(Boolean) && result.device?.marketingEligible === false));
    const warning = !permissionState.granted
      ? 'Preferences saved, but notifications are disabled on this device.'
      : registrationPending ? 'Preferences saved. Push registration is pending. Please try enabling notifications again.' : null;
    return { success: true, permissionState, warning, registrationPending: Boolean(registrationPending), preferences: mergedPreferences };
  } catch (error) {
    logger.error('NotificationService', 'Preference save failed', {
      userId: maskIdentifier(userId),
      error: error?.message || String(error),
    });
    return { success: false, error: error.message, deviceSaved };
  }
};

/**
 * Removes this authenticated device from push delivery when its in-app session
 * ends. Firebase Auth intentionally remains anonymous and signed in, so logout
 * must explicitly deactivate the token stored under that auth uid.
 */
export const deactivatePushToken = async (userId) => {
  try {
    const validatedUserId = resolveNotificationUserId(userId);
    if (!realtimeDb) {
      throw new Error('Database not initialized');
    }

    const nowIso = new Date().toISOString();
    await withTimeout(
      realtimeDb.ref(`users/${validatedUserId}`).update({
        pushToken: null,
        pushTokenStatus: 'UNAVAILABLE',
        pushTokenInvalidReason: 'SIGNED_OUT',
        pushTokenUpdatedAt: nowIso,
        lastUpdated: nowIso,
      }),
      'Push token deactivation timeout'
    );

    logger.info('NotificationService', 'Push token deactivated for signed-out session', {
      userId: maskIdentifier(validatedUserId),
    });
    return { success: true };
  } catch (error) {
    logger.warn('NotificationService', 'Push token deactivation failed', {
      userId: maskIdentifier(userId),
      error: error?.message || String(error),
    });
    return { success: false, error: error?.message || String(error) };
  }
};

/**
 * Restores push delivery after a successful app login without prompting for
 * permission or changing the traveller's saved preferences.
 */
export const restorePushTokenForSession = async (userId) => {
  try {
    const validatedUserId = resolveNotificationUserId(userId);
    if (!realtimeDb) {
      throw new Error('Database not initialized');
    }

    const userRef = realtimeDb.ref(`users/${validatedUserId}`);
    const snapshot = await withTimeout(
      userRef.once('value'),
      'Push token restore fetch timeout'
    );
    const userData = snapshot.val() || {};
    if (userData.pushTokenStatus === 'ACTIVE' && userData.pushToken) {
      return { success: true, restored: false, reason: 'already_active' };
    }
    if (userData.pushTokenInvalidReason !== 'SIGNED_OUT' || !userData.preferences) {
      return { success: true, restored: false, reason: 'not_signed_out' };
    }

    const permissionProbe = await primeNotificationPermissions({
      userId: validatedUserId,
      requestIfNeeded: false,
      persistState: false,
    });
    if (!permissionProbe?.success || !permissionProbe.data?.granted) {
      return { success: true, restored: false, reason: 'permission_not_granted' };
    }

    const token = await registerForPushNotificationsAsync(3, { permissionGranted: true });
    if (!token) {
      return { success: false, restored: false, error: 'Push token is unavailable' };
    }

    const nowIso = new Date().toISOString();
    await withTimeout(
      userRef.update({
        pushToken: token,
        pushTokenStatus: 'ACTIVE',
        pushTokenProvider: 'expo',
        pushTokenInvalidReason: null,
        pushTokenUpdatedAt: nowIso,
        pushPermissionState: permissionProbe.data.state,
        pushPermissionCanAskAgain: permissionProbe.data.canAskAgain,
        pushPermissionUpdatedAt: nowIso,
        lastUpdated: nowIso,
      }),
      'Push token restore timeout'
    );
    logger.info('NotificationService', 'Push token restored for signed-in session', {
      userId: maskIdentifier(validatedUserId),
    });
    return { success: true, restored: true };
  } catch (error) {
    logger.warn('NotificationService', 'Push token restore failed', {
      userId: maskIdentifier(userId),
      error: error?.message || String(error),
    });
    return { success: false, restored: false, error: error?.message || String(error) };
  }
};

/**
 * Loads existing preferences from Firebase
 * Enhanced with validation and timeout protection
 */
export const getUserPreferences = async (userId, options = {}) => {
  const { throwOnError = false } = options || {};

  try {
    // Validate input
    const validatedUserId = resolveNotificationUserId(userId);
    logger.info('NotificationService', 'Preference fetch started', {
      userId: maskIdentifier(validatedUserId),
      throwOnError,
    });

    if (!realtimeDb) {
      throw new Error('Database not initialized');
    }

    // Device consent can change from the login screen, independently of the
    // legacy profile mirror. Never convert an absent consent into an opt-in.
    const [profile, device] = await withTimeout(Promise.all([
      options.preferDevice ? null : realtimeDb.ref(`users/${validatedUserId}/preferences`).once('value'),
      realtimeDb.ref(`notification_devices/${validatedUserId}`).once('value'),
    ]), 'Preferences fetch timeout');
    const source = profile?.val() || null;
    const marketing = device.val()?.marketingPreferences;
    const preferences = options.preferDevice || options.canonicalMarketing || marketing
      ? { ops: extractPreferenceSource(source)?.ops, marketing: marketing || {} }
      : source;
    const normalizedPreferences = preferences ? normalizeNotificationPreferences(preferences) : null;
    logger.info('NotificationService', 'Preference fetch completed', {
      userId: maskIdentifier(validatedUserId),
      hasPreferences: Boolean(preferences),
    });
    return normalizedPreferences;
  } catch (error) {
    logger.error('NotificationService', 'Preference fetch failed', {
      userId: maskIdentifier(userId),
      throwOnError,
      error: error?.message || String(error),
    });

    if (throwOnError) {
      throw error;
    }

    return null;
  }
};

const readDeviceReadiness = (snapshot) => {
  const device = snapshot.val() || {};
  return {
    status: typeof device.status === 'string' ? device.status : 'unregistered',
    permissionState: typeof device.permissionState === 'string' ? device.permissionState : 'unavailable',
    tokenHealthy: device.status === 'active' && typeof device.tokenHash === 'string' && device.tokenHash.length === 64,
    operationalEligible: device.operationalEligible === true,
    marketingEligible: device.marketingEligible === true,
    updatedAtMs: Number(device.updatedAtMs || 0),
  };
};

const readinessRef = (userId) => {
  const validatedUserId = resolveNotificationUserId(userId);
  if (!realtimeDb) throw new Error('Database not initialized');
  return realtimeDb.ref(`notification_devices/${validatedUserId}`);
};

export const getNotificationDeviceReadiness = async (userId) => readDeviceReadiness(
  await withTimeout(readinessRef(userId).once('value'), 'Notification readiness fetch timeout'),
);

export const subscribeNotificationDeviceReadiness = (userId, onChange) => {
  try {
    const ref = readinessRef(userId);
    const handleValue = (snapshot) => onChange(readDeviceReadiness(snapshot));
    ref.on('value', handleValue, () => onChange(null));
    return () => ref.off('value', handleValue);
  } catch {
    onChange(null);
    return () => {};
  }
};
