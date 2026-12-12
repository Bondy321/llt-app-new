'use strict';

// @ts-check

const { createHash } = require('node:crypto');
const { admin } = require('../../bootstrap/firebaseAdmin');
const { loadLegacyLibrary } = require('../../bootstrap/legacyLibrary');
const { isValidFirebaseKey } = require('../../infrastructure/database/firebaseKey');
const { selectSnapshotPage } = require('../../infrastructure/database/rtdbQueryOrder');
const { isValidPushToken, userWantsTourCategoryBroadcast } = require('./notificationPolicy');
const { getNotificationDeliveryPolicy, NOTIFICATION_TYPES } = require('./notificationDeliveryPolicy');
const { isValidMarketingAudienceMembership } = require('./notificationMarketingAudience');
const { verifyActiveAppSession } = loadLegacyLibrary('appSessionAccess');
const PAGE_SIZE = 100;
const PRIMARY_ADMIN_UID = '9CWQ4705gVRkfW5Xki5LyvrmVp23';
const DEVICE_MIGRATION_STATE_PATH = 'notification_migrations/device_registry_v1';
const ELIGIBLE_PERMISSION_STATES = new Set(['granted', 'provisional', 'ephemeral']);

/** @param {string | null | undefined} cursor */
const decodeAudienceCursor = (cursor) => {
  if (typeof cursor !== 'string' || !cursor.includes('|')) return { phase: 'devices', after: null };
  const [phase, ...rest] = cursor.split('|');
  return { phase: phase === 'users' ? 'users' : 'devices', after: rest.join('|') || null };
};

/** @param {'devices' | 'users'} phase @param {string | null} after */
const encodeAudienceCursor = (phase, after) => (after ? `${phase}|${after}` : `${phase}|`);

/** @param {any} db @param {string} root @param {string | null} after @param {number} pageSize */
const readKeyPage = async (db, root, after, pageSize) => {
  let query = db.ref(root).orderByKey();
  if (after) query = query.startAfter(after);
  const snapshot = await query.limitToFirst(pageSize + 1).once('value');
  const page = selectSnapshotPage(snapshot, pageSize);
  return {
    entries: page.entries,
    hasMore: page.hasMore,
    lastKey: page.lastKey || after,
  };
};

/** @param {any} db @param {string | null | undefined} cursor @param {number} pageSize */
const loadNotificationAudiencePage = async (db = admin.database(), cursor = null, pageSize = PAGE_SIZE) => {
  const decoded = decodeAudienceCursor(cursor);
  if (decoded.phase === 'devices') {
    const page = await readKeyPage(db, 'notification_devices', decoded.after, pageSize);
    if (page.entries.length || page.hasMore) {
      return {
        phase: 'devices',
        candidates: page.entries.map(([authUid, record]) => ({ authUid, device: record, source: 'device' })),
        nextCursor: page.hasMore ? encodeAudienceCursor('devices', page.lastKey) : encodeAudienceCursor('users', null),
        exhausted: false,
      };
    }
  }

  const migrationSnapshot = await db.ref(DEVICE_MIGRATION_STATE_PATH).once('value');
  if (migrationSnapshot.val()?.legacyFallbackEnabled === false) {
    return {
      phase: 'users', candidates: [], nextCursor: null, exhausted: true,
    };
  }

  const usersAfter = decoded.phase === 'users' ? decoded.after : null;
  const page = await readKeyPage(db, 'users', usersAfter, pageSize);
  const candidates = (await Promise.all(page.entries.map(async ([authUid, profile]) => {
    const canonicalSnapshot = await db.ref(`notification_devices/${authUid}`).once('value');
    if (canonicalSnapshot.exists()) return null;
    return { authUid, profile, source: 'legacy_user' };
  }))).filter(Boolean);
  return {
    phase: 'users',
    candidates,
    nextCursor: page.hasMore ? encodeAudienceCursor('users', page.lastKey) : null,
    exhausted: !page.hasMore,
  };
};

/** @param {any} value */
const normalizePermissionState = (value) => String(value || '').trim().toLowerCase();
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const readCanonicalString = (device, key) => (
  hasOwn(device, key) && typeof device[key] === 'string' ? device[key].trim() : ''
);
const normalizeCanonicalDevice = (candidate, device, legacy) => ({
  authUid: candidate.authUid,
  pushToken: readCanonicalString(device, 'pushToken'),
  status: readCanonicalString(device, 'status').toLowerCase(),
  permissionState: normalizePermissionState(readCanonicalString(device, 'permissionState')),
  operationalEligible: device.operationalEligible === true,
  operationalTourId: device.operationalTourId,
  operationalSessionId: device.operationalSessionId,
  operationalSessionRevision: device.operationalSessionRevision,
  authoritySessionId: device.authoritySessionId,
  marketingEligible: device.marketingEligible === true,
  marketingPreferences: device.marketingPreferences && typeof device.marketingPreferences === 'object'
    ? device.marketingPreferences
    : {},
  platform: readCanonicalString(device, 'platform').toLowerCase(),
  profile: legacy,
});
const normalizeLegacyDevice = (candidate, legacy) => ({
  authUid: candidate.authUid,
  pushToken: String(legacy.pushToken || '').trim(),
  status: String(legacy.pushTokenStatus || '').trim().toLowerCase(),
  permissionState: normalizePermissionState(legacy.pushPermissionState),
  operationalEligible: String(legacy.pushTokenStatus || '').toUpperCase() === 'ACTIVE',
  marketingEligible: false,
  marketingPreferences: legacy?.preferences?.marketing || {},
  platform: String(legacy.deviceOS || '').trim().toLowerCase(),
  profile: legacy,
});

/** @param {any} candidate @param {any} profile */
const normalizeNotificationDevice = (candidate, profile) => {
  const device = candidate?.device && typeof candidate.device === 'object' ? candidate.device : {};
  const legacy = profile && typeof profile === 'object' ? profile : {};
  const canonical = candidate?.source === 'device'
    || Object.prototype.hasOwnProperty.call(candidate || {}, 'device');
  return canonical
    ? normalizeCanonicalDevice(candidate, device, legacy)
    : normalizeLegacyDevice(candidate, legacy);
};

/** @param {any} value @param {string[]} path @param {boolean} fallback */
const readBooleanPath = (value, path, fallback = false) => {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== 'object') return fallback;
    current = current[key];
  }
  return typeof current === 'boolean' ? current : fallback;
};

/** @param {any} db @param {string} authUid */
const countMetric = (metrics, key, amount = 1) => {
  if (metrics && typeof metrics === 'object') metrics[key] = Number(metrics[key] || 0) + amount;
};
const isOperationsAdmin = async (db, authUid, metrics = null) => {
  if (authUid === PRIMARY_ADMIN_UID) return true;
  countMetric(metrics, 'rtdbDirectReads');
  const snapshot = await db.ref(`admin_users/${authUid}`).once('value');
  return snapshot.val() === true;
};

// Final assignment and policy authority is intentionally candidate-local. A
// page cache would become stale if either fence changes after enumeration.
const loadAudienceEvaluationContext = async () => ({});

/** @param {any} db @param {string} authUid @param {any} profile @param {string} tourId */
const resolveOperationalAuthority = async (db, authUid, _profile, tourId, nowMs = Date.now(), metrics = null) => {
  // Count actual reads in the shared, bounded current-authority validator.
  const measuredDb = metrics ? { ref: path => ({ once: async event => {
    countMetric(metrics, 'rtdbDirectReads');
    return db.ref(path).once(event);
  } }) } : db;
  const authority = await verifyActiveAppSession({ db: measuredDb, authUid, expectedTourId: tourId, nowMs });
  if (authority.allowed) return authority;
  const inactive = ['SESSION_INACTIVE', 'SESSION_AUTHORITY_CHANGED', 'PARTICIPANT_SESSION_MISMATCH'].includes(authority.reason);
  return { allowed: false, reason: inactive ? 'inactive_operational_session' : 'wrong_tour' };
};

/** @param {string} token */
const hashPushToken = (token) => createHash('sha256').update(token).digest('hex');
const evaluateCandidateBase = (job, authUid, device) => {
  if (job.targetInstallationUid && job.targetInstallationUid !== authUid) return 'wrong_tour';
  if (!device.pushToken) return 'no_token';
  if (!ELIGIBLE_PERMISSION_STATES.has(device.permissionState)) return ['denied', 'blocked', 'unavailable'].includes(device.permissionState) ? `permission_${device.permissionState}` : 'permission_unavailable';
  if (device.status !== 'active') return 'inactive_token';
  if (!isValidPushToken(device.pushToken)) return 'invalid_token';
  if (job.senderAuthUid === authUid) return 'sender_excluded';
  return null;
};
const evaluateDriverAudience = async (db, job, authority, metrics) => {
  if (job.audienceType !== 'assigned_drivers') return null;
  if (authority.role !== 'driver') return 'wrong_tour';
  const driverId = authority.session?.driverId;
  if (Array.isArray(job.allowedDriverIds) && !job.allowedDriverIds.includes(driverId)) return 'opted_out';
  if (job.notificationType !== NOTIFICATION_TYPES.DRIVER_TOUR_PACK_CHANGE) return null;
  if (!isValidFirebaseKey(driverId) || !isValidFirebaseKey(job.departureKey)) return 'wrong_tour';
  countMetric(metrics, 'rtdbDirectReads', 3);
  const [globalFlag, driverFlag, latest] = await Promise.all([
    db.ref('driver_tour_pack_feature_flags/global').once('value'),
    db.ref(`driver_tour_pack_feature_flags/drivers/${driverId}`).once('value'),
    db.ref(`driver_tour_pack_changes/${job.departureKey}/latest/noticeId`).once('value'),
  ]);
  if (globalFlag.val() !== true && driverFlag.val() !== true) return 'opted_out';
  return latest.val() && latest.val() === job.navigation?.noticeId ? null : 'superseded';
};
// Migrated devices may predate session binding. Once a binding exists it must
// match the current login, even if a shared phone signs back into the same tour.
const matchesOperationalBinding = (device, session) => {
  if (device.authoritySessionId && device.authoritySessionId !== session.sessionId) return false;
  if (!device.operationalSessionId && device.operationalSessionRevision == null) return true;
  return device.operationalSessionId === session.sessionId
    && device.operationalSessionRevision === session.sessionRevision;
};
const isStaleSafetyTour = (job, device) => job.audienceType === 'safety'
  && job.audienceContract === 'indexed_v1' && device.operationalTourId !== job.tourId;

const evaluateAudienceAuthority = async (db, job, authUid, profile, device, nowMs, metrics = null) => {
  if (job.audienceType === 'marketing') return device.marketingEligible && userWantsTourCategoryBroadcast({ preferences: { marketing: device.marketingPreferences } }, job.categoryKey) ? null : 'opted_out';
  if (job.audienceType === 'single_installation') return null;
  countMetric(metrics, 'authorityEvaluations');
  if (job.audienceType === 'safety' && await isOperationsAdmin(db, authUid, metrics)) return null;
  if (isStaleSafetyTour(job, device)) return 'stale_audience_index';
  if (!device.operationalEligible) return 'inactive_operational_session';
  const authority = await resolveOperationalAuthority(db, authUid, profile, job.tourId, nowMs, metrics);
  if (!authority.allowed) return authority.reason || 'wrong_tour';
  if (!matchesOperationalBinding(device, authority.session)) return 'inactive_operational_session';
  if (job.audienceType === 'safety' && authority.role !== 'driver') return 'wrong_tour';
  if (job.senderPrincipalId && authority.session?.principalId === job.senderPrincipalId) return 'sender_excluded';
  return evaluateDriverAudience(db, job, authority, metrics);
};

// Only server-side session cleanup and assignment reconciliation can
// advance device authority while leaving the consent record unchanged.
const expectedConsentRevision = (device) => {
  const registration = Number(device.registrationRevision);
  if (!['session_cleanup', 'assignment_reconcile'].includes(device.lastMutationAction)
    || device.marketingConsentRevision == null) return registration;
  const carried = device.marketingConsentRevision;
  return Number.isSafeInteger(carried) && carried > 0 && carried < registration ? carried : NaN;
};

const isIndexedCandidate = (candidate) => String(candidate?.source || '').startsWith('indexed_');
// eslint-disable-next-line complexity -- indexed discovery is revalidated against every canonical fence
const loadIndexedCanonicalCandidate = async ({ db, job, candidate, metrics }) => {
  const authUid = String(candidate.authUid || '').trim();
  const reads = [];
  if (candidate.canonicalDeviceLoaded === true) reads.push(Promise.resolve({ kind: 'device', value: candidate.device || null }));
  else reads.push(db.ref(`notification_devices/${authUid}`).once('value').then((snapshot) => ({ kind: 'device', value: snapshot.val() })));
  reads.push(db.ref(`notification_device_tombstones/${authUid}`).once('value').then((snapshot) => ({ kind: 'tombstone', value: snapshot.val() })));
  if (candidate.source === 'indexed_marketing' || (candidate.source === 'indexed_retry' && job.audienceType === 'marketing')) {
    reads.push(db.ref(`notification_consents/${authUid}`).once('value').then((snapshot) => ({ kind: 'consent', value: snapshot.val() })));
  }
  if (candidate.source === 'indexed_retry' && job.audienceType === 'marketing') {
    reads.push(db.ref(`notification_marketing_audience/v1/${job.categoryKey}/${authUid}`).once('value')
      .then(snapshot => ({ kind: 'membership', value: snapshot.val() })));
  }
  countMetric(metrics, 'rtdbDirectReads', reads.length - (candidate.canonicalDeviceLoaded === true ? 1 : 0));
  const values = Object.fromEntries((await Promise.all(reads)).map((entry) => [entry.kind, entry.value]));
  if (values.tombstone?.permanent === true) return { reason: 'device_deleted' };
  if (!values.device || typeof values.device !== 'object') return { reason: 'no_token' };
  if ((candidate.source === 'indexed_operational'
    || (candidate.source === 'indexed_retry' && !['marketing', 'single_installation', 'safety'].includes(job.audienceType)))
    && values.device.operationalTourId !== job.tourId) return { reason: 'stale_audience_index' };
  if (candidate.source === 'indexed_marketing' || (candidate.source === 'indexed_retry' && job.audienceType === 'marketing')) {
    const membership = candidate.source === 'indexed_retry' ? values.membership : candidate.membership;
    const membershipRevision = Number(membership?.registrationRevision || 0);
    if (!isValidMarketingAudienceMembership(membership)
      || Number(values.device.registrationRevision || 0) !== membershipRevision
      || Number(values.consent?.registrationRevision || 0) !== expectedConsentRevision(values.device)
      || values.consent?.marketingPreferences?.[job.categoryKey] !== true) {
      return { reason: 'stale_marketing_index' };
    }
  }
  return { candidate: { ...candidate, device: values.device } };
};

/** @param {{ db?: any, job: any, candidate: any }} options */
// eslint-disable-next-line complexity -- one boundary preserves all legacy and indexed eligibility rules
const evaluateAudienceCandidate = async ({ db = admin.database(), job, candidate, nowMs = Date.now(), metrics = null }) => {
  const authUid = String(candidate?.authUid || '').trim();
  countMetric(metrics, 'candidateEvaluations');
  if (!isValidFirebaseKey(authUid)) return { eligible: false, reason: 'invalid_token' };
  if (job.audienceContract === 'indexed_v1' && !isIndexedCandidate(candidate)) {
    // Retry/manual requeue must use the same canonical contract as discovery.
    // A removed device cannot be replaced by an old user-profile push token.
    candidate = { ...candidate, source: 'indexed_retry', canonicalDeviceLoaded: false };
  }
  let resolvedCandidate = candidate;
  if (isIndexedCandidate(candidate)) {
    const canonical = await loadIndexedCanonicalCandidate({ db, job, candidate, metrics });
    if (canonical.reason) return { eligible: false, reason: canonical.reason };
    resolvedCandidate = canonical.candidate;
  }
  let profile = resolvedCandidate.profile || {};
  const device = normalizeNotificationDevice(resolvedCandidate, profile);
  const baseReason = evaluateCandidateBase(job, authUid, device);
  if (baseReason) return { eligible: false, reason: baseReason, ...(baseReason === 'invalid_token' ? { token: device.pushToken } : {}) };

  const policy = getNotificationDeliveryPolicy(job.notificationType);
  const needsProfile = !resolvedCandidate.profile
    && (job.audienceType !== 'marketing' && job.audienceType !== 'single_installation'
      || (!policy.bypassesOptionalPreferences && policy.preferencePath));
  if (needsProfile) {
    countMetric(metrics, 'rtdbDirectReads');
    profile = (await db.ref(`users/${authUid}`).once('value')).val() || {};
  }
  const authorityReason = await evaluateAudienceAuthority(db, job, authUid, profile, device, nowMs, metrics);
  if (authorityReason) return { eligible: false, reason: authorityReason };

  if (!policy.bypassesOptionalPreferences && policy.preferencePath
    && !readBooleanPath(profile, policy.preferencePath, job.notificationType !== NOTIFICATION_TYPES.GROUP_PHOTO)) {
    return { eligible: false, reason: 'opted_out' };
  }

  return {
    eligible: true,
    authUid,
    token: device.pushToken,
    tokenHash: hashPushToken(device.pushToken),
    platform: device.platform,
  };
};

module.exports = {
  DEVICE_MIGRATION_STATE_PATH,
  ELIGIBLE_PERMISSION_STATES,
  PAGE_SIZE,
  decodeAudienceCursor,
  encodeAudienceCursor,
  evaluateAudienceCandidate,
  hashPushToken,
  isOperationsAdmin,
  loadAudienceEvaluationContext,
  loadNotificationAudiencePage,
  normalizeNotificationDevice,
  resolveOperationalAuthority,
};
