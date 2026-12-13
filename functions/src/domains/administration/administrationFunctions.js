'use strict';

// @ts-check

const { randomUUID } = require('node:crypto');
const { onRequest } = require('firebase-functions/v2/https');
const { admin } = require('../../bootstrap/firebaseAdmin');
const { verifyRequestAuthUid } = require('../../infrastructure/auth/requestAuth');
const { acquireManualBookingLock, releaseManualBookingLock } = require('../../infrastructure/database/operationLock');
const { isValidFirebaseKey } = require('../../infrastructure/database/firebaseKey');
const { applyAuthenticatedCors } = require('../../infrastructure/http/adminCors');
const { log } = require('../../infrastructure/logging/safeLogger');
const { checkDistributedRequestLimit } = require('../../infrastructure/rate-limit/distributedRequestLimiter');
const { deleteStoragePrefixes } = require('../../infrastructure/storage/storageDeletion');
const { normalizeTourKeyForComparison, resolveTrimmedString } = require('../../infrastructure/validation/stringNormalization');
const { verifyOperationsAdminAccess } = require('./adminAuthorization');
const { loadLegacyLibrary } = require('../../bootstrap/legacyLibrary');
const {
  buildManualPassengerBookingUpdates, createManualPassengerError, findManualPassengerSeatConflicts,
  acquireManualSourceRosterLease, normalizeBookingRef, normalizeManualPassengerPayload,
  releaseManualSourceRosterLease, renewManualSourceRosterLease,
} = require('./manualPassengerBooking');
const { buildTourDeletionUpdates, getBookingsForTour } = require('./tourDeletion');
const { commitTourPublication } = require('./tourPublication');
const { drainTourMediaForDeletion, deleteOwnedGroupPhotoRecord, cleanupMediaUploadOperation } = require('../media/public');

const {
  acquireDriverLocationProjectionInvalidation,
  releaseDriverLocationProjectionInvalidation,
} = loadLegacyLibrary('driverLocationProjection');

const TOUR_DELETION_LOCK_TTL_MS = 10 * 60 * 1000;

const resolveDeletionTourId = (value) => {
  const tourId = normalizeTourKeyForComparison(value);
  return isValidFirebaseKey(tourId) ? tourId : null;
};

const acquireTourDeletionFences = async ({ db, tourId, lockOwner }) => {
  const assignmentTourLockPath = `driver_assignment_locks/tours/${tourId}`;
  const assignmentTourLockAcquired = await acquireManualBookingLock({
    db,
    path: assignmentTourLockPath,
    owner: lockOwner,
    nowMs: Date.now(),
    ttlMs: TOUR_DELETION_LOCK_TTL_MS,
  });
  if (!assignmentTourLockAcquired) return { acquired: false, assignmentTourLockPath };
  try {
    const locationInvalidation = await acquireDriverLocationProjectionInvalidation({
      database: db,
      tourId,
      leaseOwner: `tour_deletion:${lockOwner}`,
      nowMs: Date.now(),
    });
    return { acquired: true, assignmentTourLockPath, locationInvalidation };
  } catch (error) {
    let targetMissing = false;
    try {
      if (error?.code === 'DRIVER_LOCATION_TOUR_MISSING') {
        targetMissing = !(await db.ref(`tours/${tourId}`).once('value')).exists();
      }
    } finally {
      if (!targetMissing) await releaseManualBookingLock({ db, path: assignmentTourLockPath, owner: lockOwner });
    }
    if (targetMissing) return { acquired: true, assignmentTourLockPath, tourMissing: true };
    if (['DRIVER_LOCATION_PROJECTION_BUSY', 'DRIVER_LOCATION_TOUR_MISSING'].includes(error?.code)) {
      return { acquired: false, assignmentTourLockPath };
    }
    throw error;
  }
};

/** @type {Record<string, number>} */
const MANUAL_BOOKING_STATUS_BY_REASON = Object.freeze({
  INVALID_INPUT: 400, INVALID_TOUR: 400, INVALID_BOOKING_REFERENCE: 400, INVALID_EMAIL: 400,
  INVALID_PICKUP_DATE: 400, INVALID_PICKUP_TIME: 400, INVALID_PICKUP_LOCATION: 400,
  INVALID_PASSENGERS: 400, INVALID_PASSENGER_NAME: 400, INVALID_SEAT_NUMBER: 400,
  INVALID_PHONE: 400, DUPLICATE_SEAT_IN_BOOKING: 400, PICKUP_DATE_OUTSIDE_TOUR: 400,
  TOUR_DATES_INVALID: 409, TOUR_IDENTITY_MISMATCH: 409, TOUR_INACTIVE: 409,
  TOUR_NOT_FOUND: 404, BOOKING_REFERENCE_EXISTS: 409, SEAT_ALREADY_ASSIGNED: 409,
  TOUR_CAPACITY_EXCEEDED: 409, CREATE_IN_PROGRESS: 409, ROSTER_SYNC_IN_PROGRESS: 409,
});

/** @type {(...args: any[]) => Promise<any>} */
const authorizeAdminMutation = async ({ req, res, rateLimit }) => {
  const corsAllowed = applyAuthenticatedCors(req, res);
  if (req.method === 'OPTIONS') {
    return {
      allowed: false,
      response: corsAllowed
        ? res.status(204).send('')
        : res.status(403).json({ success: false, reason: 'ORIGIN_NOT_ALLOWED' }),
    };
  }
  if (!corsAllowed) {
    return { allowed: false, response: res.status(403).json({ success: false, reason: 'ORIGIN_NOT_ALLOWED' }) };
  }
  if (req.method !== 'POST') {
    return { allowed: false, response: res.status(405).json({ success: false, reason: 'METHOD_NOT_ALLOWED' }) };
  }
  const requestAuth = await verifyRequestAuthUid(req, { adminAccess: verifyOperationsAdminAccess });
  if (!requestAuth.success) {
    return { allowed: false, response: res.status(401).json({ success: false, reason: 'INVALID_CREDENTIALS' }) };
  }
  if (requestAuth.claims?.firebase?.sign_in_second_factor !== 'totp') {
    return { allowed: false, response: res.status(403).json({ success: false, reason: 'ADMIN_MFA_REQUIRED' }) };
  }
  const db = admin.database();
  if (!(await verifyOperationsAdminAccess({ authUid: String(requestAuth.uid), db }))) {
    return { allowed: false, response: res.status(403).json({ success: false, reason: 'NOT_AUTHORIZED' }) };
  }
  if (rateLimit && !(await rateLimit(requestAuth.uid))) {
    return { allowed: false, response: res.status(429).json({ success: false, reason: 'TRY_AGAIN_LATER' }) };
  }
  return { allowed: true, authUid: String(requestAuth.uid), db };
};

/** @param {string} bookingRef @param {string} tourId */
const buildManualBookingLockPaths = (bookingRef, tourId) => [
  bookingRef && isValidFirebaseKey(bookingRef) ? `manual_booking_creation_locks/bookings/${bookingRef}` : null,
  tourId && isValidFirebaseKey(tourId) ? `manual_booking_creation_locks/tours/${tourId}` : null,
].filter(/** @returns {value is string} */ (value) => Boolean(value));

/** @type {(...args: any[]) => Promise<void>} */
const acquireRequiredManualBookingLocks = async ({ db, lockPaths, owner, acquiredLocks }) => {
  if (lockPaths.length !== 2) {
    throw createManualPassengerError('INVALID_INPUT', 'Tour and booking reference are required.');
  }
  for (const lockPath of lockPaths) {
    const acquired = await acquireManualBookingLock({ db, path: lockPath, owner, nowMs: Date.now() });
    if (!acquired) {
      throw createManualPassengerError(
        'CREATE_IN_PROGRESS',
        'Another passenger booking is currently being added. Try again shortly.',
      );
    }
    acquiredLocks.push(lockPath);
  }
};

const acquireManualPassengerMutationFences = async ({ db, tourId, lockPaths, owner, acquiredLocks }) => {
  await acquireRequiredManualBookingLocks({ db, lockPaths, owner, acquiredLocks });
  if (!(await acquireManualSourceRosterLease({ db, tourId, owner }))) {
    log.warn('Manual passenger source-roster lease unavailable', { tourId, stage: 'acquire' });
    throw createManualPassengerError('ROSTER_SYNC_IN_PROGRESS', 'This tour roster is being updated. Try again shortly.');
  }
};

const assertManualTourRosterReady = (tourData) => {
  if (tourData.rosterSync?.state === 'updating') {
    log.warn('Manual passenger roster state is updating', { tourId: tourData.tourCode, stage: 'read' });
    throw createManualPassengerError('ROSTER_SYNC_IN_PROGRESS', 'This tour roster is being updated. Try again shortly.');
  }
};

const renewManualPassengerMutationFence = async ({ db, tourId, owner }) => {
  if (!(await renewManualSourceRosterLease({ db, tourId, owner }))) {
    log.warn('Manual passenger source-roster lease unavailable', { tourId, stage: 'renew' });
    throw createManualPassengerError('ROSTER_SYNC_IN_PROGRESS', 'The tour roster update lease expired. Try again shortly.');
  }
};

const prepareManualPassengerWrite = ({ body, tourData, existingTourBookings, existingTopLevelPickupPoints, actorUid }) => {
  const normalized = normalizeManualPassengerPayload(body, tourData);
  const seatConflicts = findManualPassengerSeatConflicts(existingTourBookings, normalized.passengers);
  if (seatConflicts.length > 0) {
    throw createManualPassengerError(
      'SEAT_ALREADY_ASSIGNED',
      `Seat ${seatConflicts.join(', ')} is already assigned on this tour.`,
    );
  }
  const writePlan = buildManualPassengerBookingUpdates({
    normalized, actorUid, tourData, existingTourBookings, existingTopLevelPickupPoints,
  });
  return { normalized, writePlan };
};

const assertManualBookingReferencesAvailable = ({ tourSnapshot, bookingSnapshot, identitySnapshot, manifestSnapshot }) => {
  if (!tourSnapshot.exists()) {
    throw createManualPassengerError('TOUR_NOT_FOUND', 'The selected tour no longer exists.');
  }
  if (bookingSnapshot.exists() || identitySnapshot.exists() || manifestSnapshot.exists()) {
    throw createManualPassengerError('BOOKING_REFERENCE_EXISTS', 'That booking reference is already in use.');
  }
};

const onRequestWithResult = /** @type {any} */ (onRequest);

const createManualPassengerBooking = onRequestWithResult(
  {
    region: 'europe-west1',
    maxInstances: 10,
  },
  async (/** @type {any} */ req, /** @type {any} */ res) => {
    const access = await authorizeAdminMutation({
      req,
      res,
      rateLimit: (/** @type {string} */ authUid) => (
        checkDistributedRequestLimit({ req, authUid, action: 'manual_passenger', maxRequests: 20 })
      ),
    });
    if (!access.allowed) return access.response;
    const { authUid, db } = access;

    const requestedTourId = normalizeTourKeyForComparison(req.body?.tourId);
    const requestedBookingRef = normalizeBookingRef(req.body?.bookingRef);
    const lockOwner = randomUUID();
    const lockPaths = buildManualBookingLockPaths(requestedBookingRef, requestedTourId);
    /** @type {string[]} */
    const acquiredLocks = [];
    let sourceRosterLeaseAcquired = false;
    let responseStatus = 201;
    /** @type {Record<string, unknown>} */
    let responseBody = {};

    try {
      await acquireManualPassengerMutationFences({
        db, tourId: requestedTourId, lockPaths, owner: lockOwner, acquiredLocks,
      });
      sourceRosterLeaseAcquired = true;

      const [
        tourSnapshot,
        bookingSnapshot,
        identitySnapshot,
        manifestSnapshot,
        bookingsByTourSnapshot,
        pickupPointsSnapshot,
      ] = await Promise.all([
        db.ref(`tours/${requestedTourId}`).once('value'),
        db.ref(`bookings/${requestedBookingRef}`).once('value'),
        db.ref(`booking_identities/${requestedBookingRef}`).once('value'),
        db.ref(`tour_manifests/${requestedTourId}/bookings/${requestedBookingRef}`).once('value'),
        db.ref('bookings').orderByChild('tourId').equalTo(requestedTourId).once('value'),
        db.ref(`pickupPoints/${requestedTourId}`).once('value'),
      ]);

      assertManualBookingReferencesAvailable({ tourSnapshot, bookingSnapshot, identitySnapshot, manifestSnapshot });

      const tourData = tourSnapshot.val() || {};
      assertManualTourRosterReady(tourData);
      const existingTourBookings = bookingsByTourSnapshot.val() || {};
      const { normalized, writePlan } = prepareManualPassengerWrite({
        body: req.body,
        tourData,
        existingTourBookings,
        existingTopLevelPickupPoints: pickupPointsSnapshot.val() || [],
        actorUid: authUid,
      });
      await renewManualPassengerMutationFence({ db, tourId: requestedTourId, owner: lockOwner });
      await commitTourPublication({ db, tourIds: [requestedTourId], bookingRefs: [normalized.bookingRef], owner: lockOwner, updates: writePlan.updates });

      log.info('Manual passenger booking created', {
        authUid,
        bookingRef: normalized.bookingRef,
        tourId: normalized.tourId,
        passengerCount: normalized.passengers.length,
      });

      responseBody = {
        success: true,
        bookingRef: normalized.bookingRef,
        tourId: normalized.tourId,
        tourCode: normalized.tourCode,
        email: normalized.email,
        loginEligible: normalized.loginEligible,
        passengerCount: normalized.passengers.length,
      };
    } catch (error) {
      const reason = /** @type {{ code?: string }} */ (error)?.code || 'INTERNAL_ERROR';
      responseStatus = MANUAL_BOOKING_STATUS_BY_REASON[reason] || 500;
      if (responseStatus >= 500) {
        log.error('Manual passenger booking creation failed', error, {
          authUid,
          bookingRef: requestedBookingRef,
          tourId: requestedTourId,
        });
      } else {
        log.warn('Manual passenger booking creation rejected', {
          authUid,
          bookingRef: requestedBookingRef,
          tourId: requestedTourId,
          reason,
        });
      }
      responseBody = { success: false, reason };
    } finally {
      if (sourceRosterLeaseAcquired) {
        try {
          await releaseManualSourceRosterLease({ db, tourId: requestedTourId, owner: lockOwner });
        } catch (error) {
          log.warn('Manual passenger source roster lease release failed', {
            tourId: requestedTourId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      try {
        await Promise.all(acquiredLocks.map((path) => releaseManualBookingLock({
          db,
          path,
          owner: lockOwner,
        })));
      } catch (error) {
        log.warn('Manual passenger booking lock release failed', {
          tourId: requestedTourId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return res.status(responseStatus).json(responseBody);
  },
);

const buildDeletingLifecycle = previous => ({ state: 'deleting', generation: previous.generation || randomUUID(),
  requestedAtMs: previous.requestedAtMs || Date.now(),
  ...(previous.storageCleanup ? { storageCleanup: previous.storageCleanup } : {}) });

const readTourDeletionPlan = async ({ db, tourId }) => {
  const [tourSnapshot, driversSnapshot, driverUsersSnapshot, reportsSnapshot, safetySnapshot, locationSourcesSnapshot] = await Promise.all([
    db.ref(`tours/${tourId}`).once('value'), db.ref('drivers').once('value'),
    db.ref('users').orderByChild('driverAssignedTourId').equalTo(tourId).once('value'),
    db.ref('content_reports').once('value'), db.ref('globalSafetyAlerts').once('value'),
    db.ref('driver_location_sessions').orderByChild('tourId').equalTo(tourId).once('value'),
  ]);
  const tour = tourSnapshot.val() || {};
  const bookings = await getBookingsForTour({ db, tourId, tourCode: tour.tourCode || tourId });
  return { tourExisted: tourSnapshot.exists(), bookings, updates: buildTourDeletionUpdates({
    tourId, bookings, drivers: driversSnapshot.val() || {}, driverUsers: driverUsersSnapshot.val() || {},
    contentReports: reportsSnapshot.val() || {}, globalSafetyAlerts: safetySnapshot.val() || {},
    driverLocationSourceKeys: Object.keys(locationSourcesSnapshot.val() || {}),
  }) };
};

const deletionErrorResponse = (res, error) => {
  const pending = error?.code === 'STORAGE_CLEANUP_PENDING';
  return res.status(pending ? 409 : 500).json({ success: false, reason: pending ? 'STORAGE_CLEANUP_PENDING' : 'INTERNAL_ERROR' });
};

const deleteTourData = onRequestWithResult(
  {
    region: 'europe-west1',
    maxInstances: 5,
    timeoutSeconds: 300,
  },
  async (/** @type {any} */ req, /** @type {any} */ res) => {
    const access = await authorizeAdminMutation({ req, res });
    if (!access.allowed) return access.response;
    const { db } = access;

    const tourId = resolveDeletionTourId(req.body?.tourId);
    if (!tourId) {
      return res.status(400).json({ success: false, reason: 'INVALID_TOUR' });
    }

    const lockPath = `tour_deletion_locks/${tourId}`;
    const lockOwner = randomUUID();
    const lockAcquired = await acquireManualBookingLock({
      db,
      path: lockPath,
      owner: lockOwner,
      nowMs: Date.now(),
      ttlMs: TOUR_DELETION_LOCK_TTL_MS,
    });
    if (!lockAcquired) return res.status(409).json({ success: false, reason: 'DELETE_IN_PROGRESS' });

    let locationInvalidation = null;
    let assignmentTourLockAcquired = false;
    let assignmentTourLockPath = null;
    let sourceLeaseAcquired = false;
    try {
      sourceLeaseAcquired = await acquireManualSourceRosterLease({ db, tourId, owner: lockOwner, allowDeleting: true, allowDeleted: true });
      if (!sourceLeaseAcquired) return res.status(409).json({ success: false, reason: 'ROSTER_SYNC_IN_PROGRESS' });
      const lifecycleSnapshot = await db.ref(`sync_roster_control/${tourId}/lifecycle`).once('value');
      const previousLifecycle = lifecycleSnapshot.val() || {};
      if (previousLifecycle.state === 'deleted' && !(await db.ref(`tours/${tourId}`).once('value')).exists()) {
        return res.status(200).json({ success: true, tourId, alreadyDeleted: true,
          summary: { bookingsDeleted: 0, storageObjectsDeleted: 0, databasePathsDeleted: 0, alreadyDeleted: true } });
      }
      const lifecycle = buildDeletingLifecycle(previousLifecycle);
      await commitTourPublication({ db, tourIds: [tourId], owner: lockOwner,
        updates: { [`sync_roster_control/${tourId}/lifecycle`]: lifecycle } });
      const fences = await acquireTourDeletionFences({ db, tourId, lockOwner });
      assignmentTourLockAcquired = fences.acquired;
      assignmentTourLockPath = fences.assignmentTourLockPath;
      locationInvalidation = fences.locationInvalidation || null;
      if (!fences.acquired) return res.status(409).json({ success: false, reason: 'DELETE_IN_PROGRESS' });
      // A repeat request cannot reserve a public fence on an absent tour. It is
      // already complete: do not create a tour or broadly delete data that a
      // concurrently recreated departure might now own.
      if (fences.tourMissing) {
        await commitTourPublication({ db, tourIds: [tourId], owner: lockOwner,
          updates: { [`sync_roster_control/${tourId}/lifecycle`]: { ...lifecycle, state: 'deleted', completedAtMs: Date.now() } } });
        return res.status(200).json({
        success: true, tourId, alreadyDeleted: true,
        summary: { bookingsDeleted: 0, storageObjectsDeleted: 0, databasePathsDeleted: 0, alreadyDeleted: true },
        });
      }
      const { tourExisted, bookings, updates } = await readTourDeletionPlan({ db, tourId });
      await drainTourMediaForDeletion({ db, bucket: admin.storage().bucket(), tourId,
        beforeRecord: () => renewManualPassengerMutationFence({ db, tourId, owner: lockOwner }) });
      const deletedStorageObjects = await deleteStoragePrefixes({
        prefixes: [`group_tour_photos/${tourId}/`, `private_tour_photos/${tourId}/`],
        cursor: lifecycle.storageCleanup || null,
        onProgress: async cursor => {
          await commitTourPublication({ db, tourIds: [tourId], owner: lockOwner,
            updates: { [`sync_roster_control/${tourId}/lifecycle/storageCleanup`]: cursor } });
          lifecycle.storageCleanup = cursor;
        },
        beforePage: () => renewManualPassengerMutationFence({ db, tourId, owner: lockOwner }),
      });
      updates[`sync_roster_control/${tourId}/lifecycle`] = { ...lifecycle, state: 'deleted', completedAtMs: Date.now() };
      await renewManualPassengerMutationFence({ db, tourId, owner: lockOwner });
      await commitTourPublication({ db, tourIds: [tourId], bookingRefs: Object.keys(bookings), owner: lockOwner, updates });

      const summary = {
        bookingsDeleted: Object.keys(bookings).length,
        storageObjectsDeleted: deletedStorageObjects,
        databasePathsDeleted: Object.keys(updates).filter((path) => updates[path] === null).length,
        alreadyDeleted: !tourExisted,
      };
      log.info('Tour deletion completed', { tourId, ...summary });
      return res.status(200).json({ success: true, tourId, alreadyDeleted: !tourExisted, summary });
    } catch (error) {
      log.error('Tour deletion failed', error, { tourId });
      return deletionErrorResponse(res, error);
    } finally {
      if (locationInvalidation) {
        await releaseDriverLocationProjectionInvalidation({
          database: db,
          invalidation: locationInvalidation,
        }).catch(() => {});
      }
      if (assignmentTourLockAcquired) {
        await releaseManualBookingLock({ db, path: assignmentTourLockPath, owner: lockOwner });
      }
      await releaseManualBookingLock({ db, path: lockPath, owner: lockOwner });
      if (sourceLeaseAcquired) await releaseManualSourceRosterLease({ db, tourId, owner: lockOwner });
    }
  },
);

const drainReportedUpload = async ({ db, photo }) => {
  if (!photo._upload || photo._upload.status === 'complete') return true;
  return (await cleanupMediaUploadOperation({ db, bucket: admin.storage().bucket(),
    authUid: photo._upload.authUid, operationId: photo._upload.operationId })) === 'cleaned';
};

const removeReportedPhoto = onRequestWithResult(
  {
    region: 'europe-west1',
    maxInstances: 10,
    timeoutSeconds: 120,
  },
  async (/** @type {any} */ req, /** @type {any} */ res) => {
    const access = await authorizeAdminMutation({ req, res });
    if (!access.allowed) return access.response;
    const { db } = access;

    const reportId = resolveTrimmedString(req.body?.reportId);
    if (!reportId || !isValidFirebaseKey(reportId)) {
      return res.status(400).json({ success: false, reason: 'INVALID_REPORT' });
    }

    try {
      const reportSnapshot = await db.ref(`content_reports/${reportId}`).once('value');
      if (!reportSnapshot.exists()) return res.status(404).json({ success: false, reason: 'INVALID_REPORT' });
      const report = reportSnapshot.val() || {};
      const tourId = normalizeTourKeyForComparison(report.tourId);
      const photoId = resolveTrimmedString(report.contentId);
      if (report.contentType !== 'group_photo' || !tourId || !photoId || !isValidFirebaseKey(photoId)) {
        return res.status(409).json({ success: false, reason: 'UNSUPPORTED_CONTENT' });
      }

      const contentPath = `group_tour_photos/${tourId}/${photoId}`;
      const photoSnapshot = await db.ref(contentPath).once('value');
      const photo = photoSnapshot.val() || {};
      if (!(await drainReportedUpload({ db, photo }))) return res.status(409).json({ success: false, reason: 'STORAGE_CLEANUP_PENDING' });
      const removal = photoSnapshot.exists() ? await deleteOwnedGroupPhotoRecord({ db, bucket: admin.storage().bucket(),
        tourId, photoId, trustedOwnerKeys: [photo.userId] }) : { alreadyDeleted: true, storageObjectsRemoved: 0 };
      if (!removal.deleted && !removal.alreadyDeleted) return res.status(409).json({ success: false, reason: 'PHOTO_CHANGED' });
      const deletedStorageObjects = removal.storageObjectsRemoved || 0;
      const now = Date.now();
      await db.ref().update({
        [`content_reports/${reportId}/status`]: 'actioned',
        [`content_reports/${reportId}/updatedAt`]: new Date(now).toISOString(),
        [`content_reports/${reportId}/updatedAtMs`]: now,
        [`content_reports/${reportId}/moderationAction`]: 'photo_and_storage_removed',
      });

      log.info('Reported photo removed', { reportId, tourId, deletedStorageObjects });
      return res.status(200).json({ success: true, contentPath, deletedStorageObjects });
    } catch (error) {
      log.error('Reported photo removal failed', error, { reportId });
      return res.status(500).json({ success: false, reason: 'INTERNAL_ERROR' });
    }
  },
);

module.exports = { createManualPassengerBooking, deleteTourData, removeReportedPhoto, authorizeAdminMutation };
