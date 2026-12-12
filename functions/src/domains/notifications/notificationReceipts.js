'use strict';

// @ts-check

const { recordNotificationQueueHealth } = require('./notificationQueueHealth');
const { resumeAttemptPublication, sameVersion } = require('./notificationAttemptPublication');
const { transactExistingRecord } = require('../../infrastructure/database/existingRecordTransaction');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { admin } = require('../../bootstrap/firebaseAdmin');
const { expoAccessTokenSecret, getExpoPushClient } = require('../../infrastructure/notifications/expoPushClient');
const { calculateRetryDelayMs } = require('./notificationJobs');
const { refreshNotificationJobStatus } = require('./notificationFanoutRetention');
const { evaluateAudienceCandidate } = require('./notificationAudiencePage');
const { QUEUE_ROOTS, claimQueueEntry, loadFairDueQueueEntries, releaseClaimedQueueEntry,
  removeClaimedQueueEntry } = require('./notificationQueues');
const { markSubmissionUnknown, retryNotificationDeliveryAttempt, transitionDeliveryAttempt } = require('./notificationWorker');
const { compareAndClearTokenByHash } = require('./invalidTokenCleanup');
const {
  RETENTION_ENGINE_PROTOCOL_MANIFEST,
  runNotificationRetentionCycle,
  writeRetentionDeploymentHeartbeat,
} = require('../notification-retention/public');
const {
  NOTIFICATION_RETENTION_MS: RETENTION_MS,
  isNotificationLifecycleRetentionFenced,
} = require('./notificationRetentionIntegration');

const RECEIPT_BATCH_LIMIT = 1000;
const RECEIPT_WINDOW_MS = 24 * 60 * 60 * 1000;
const STALE_SENDING_ATTEMPT_MS = 2 * 60 * 1000;
const TEMPORARY_RECEIPT_ERRORS = new Set(['MessageRateExceeded']);
const CONFIGURATION_RECEIPT_ERRORS = new Set(['MismatchSenderId', 'InvalidCredentials']);

const rescheduleReceipt = async (db, attemptId, attempt, nowMs, errorCode = null) => {
  const checks = Number(attempt.receiptCheckCount || 0) + 1;
  if (Number(attempt.receiptWindowExpiresAtMs || 0) <= nowMs) {
    // Expo accepted this ticket. No receipt is not evidence of a rejection.
    // Retain ticket acceptance and exclude this attempt from manual resend.
    await transitionDeliveryAttempt(db, attemptId, attempt, { status: 'submission_unknown', receiptStatus: 'receipt_expired', retryable: false, receiptDueAtMs: null, safeErrorCode: 'RECEIPT_EXPIRED' }, nowMs);
    return 'unknown';
  }
  await transitionDeliveryAttempt(db, attemptId, attempt, { receiptDueAtMs: Math.min(attempt.receiptWindowExpiresAtMs, nowMs + calculateRetryDelayMs(checks)), receiptCheckCount: checks, safeErrorCode: errorCode }, nowMs);
  return 'missing';
};

const processReceipt = async (db, attemptId, attempt, receipt, nowMs) => {
  if (!receipt) return rescheduleReceipt(db, attemptId, attempt, nowMs);
  if (receipt.status === 'ok') {
    await transitionDeliveryAttempt(db, attemptId, attempt, { status: 'provider_accepted', receiptStatus: 'provider_accepted', retryable: false, providerAcceptedAtMs: nowMs, receiptDueAtMs: null, safeErrorCode: null }, nowMs);
    return 'accepted';
  }
  if (receipt.status !== 'error' || typeof receipt.details?.error !== 'string' || !receipt.details.error.trim()) {
    return rescheduleReceipt(db, attemptId, attempt, nowMs, 'MALFORMED_RECEIPT');
  }
  const code = receipt.details.error.slice(0, 80);
  const retryable = TEMPORARY_RECEIPT_ERRORS.has(code) && Number(attempt.receiptWindowExpiresAtMs || 0) > nowMs;
  await transitionDeliveryAttempt(db, attemptId, attempt, { status: retryable ? 'retrying' : 'provider_rejected', receiptStatus: 'provider_rejected', retryable, availableAtMs: retryable ? nowMs + calculateRetryDelayMs(Number(attempt.attemptNumber || 1)) : nowMs, receiptDueAtMs: null, safeErrorCode: code }, nowMs);
  if (code === 'DeviceNotRegistered') await compareAndClearTokenByHash(db, attempt, code, nowMs);
  if (CONFIGURATION_RECEIPT_ERRORS.has(code)) await db.ref(`notification_delivery_warnings_v2/${attempt.jobId}`).update({ jobId: attempt.jobId, severity: 'critical', code, status: 'open', updatedAtMs: nowMs });
  return 'rejected';
};

// A privacy tombstone owns no delivery counters. Settle its exact active
// child in place so the privacy retention worker can drain it at expiry.
const settleDeletedAttempt = async (db, attempt, nowMs) => {
  await transactExistingRecord(db.ref(`notification_delivery_attempts_v2/${attempt.attemptId}`), current => {
    if (!sameVersion(current, attempt) || !['prepared', 'request_started', 'retrying', 'receipt_pending'].includes(current.status)) return;
    return { ...current, status: 'expired', receiptStatus: 'not_requested', retryable: false, safeErrorCode: 'PRIVACY_DELETED',
      retryLease: null, submissionLease: null, queueKey: null, queueKind: null, queueDueAtMs: null, publicationPending: null,
      queueVersion: Number(current.queueVersion || 0) + 1, updatedAtMs: nowMs, retentionDueAtMs: nowMs + RETENTION_MS };
  });
};

// Never resume accounting, contact Expo or touch a device for an orphaned,
// privacy-deleted or retention-owned attempt. A stale pointer can be the only
// recovery path for an interrupted publication, so resume it before version comparison.
const claimQueuedAttempt = async (db, kind, queueKey, nowMs, jobCache = new Map()) => {
  const ref = db.ref(`${QUEUE_ROOTS[kind]}/${queueKey}`);
  const { claimed, ownerId, entry } = await claimQueueEntry(ref, nowMs);
  if (!claimed) return null;
  const discard = async () => { await removeClaimedQueueEntry(ref, ownerId); return null; };
  const attemptId = entry.targetId;
  let attempt = (await db.ref(`notification_delivery_attempts_v2/${attemptId}`).once('value')).val();
  if (!attempt?.jobId || attempt.attemptId !== attemptId) return discard();
  if (!jobCache.has(attempt.jobId)) {
    jobCache.set(attempt.jobId, (await db.ref(`notification_jobs_v2/${attempt.jobId}`).once('value')).val());
  }
  const job = jobCache.get(attempt.jobId);
  if (isNotificationLifecycleRetentionFenced(job, nowMs)) {
    await releaseClaimedQueueEntry(ref, ownerId, nowMs + STALE_SENDING_ATTEMPT_MS);
    return null;
  }
  if (!job || job.jobId !== attempt.jobId) return discard();
  if (job.status === 'privacy_deleted') {
    await settleDeletedAttempt(db, attempt, nowMs);
    return discard();
  }
  if (attempt.publicationPending) attempt = await resumeAttemptPublication(db, attempt);
  if (attempt.queueKey !== queueKey || Number(attempt.queueVersion) !== Number(entry.version)) return discard();
  return { attempt, attemptId, job, ownerId, ref, discard };
};

/** @param {{ db?: any, nowMs?: number, expo?: any, providerClock?: () => number }} options */
const processDueNotificationReceipts = async ({ db = admin.database(), nowMs = Date.now(), expo = getExpoPushClient() } = {}) => {
  const queue = await loadFairDueQueueEntries(db, 'receipt', nowMs, RECEIPT_BATCH_LIMIT);
  const due = [];
  const observedJobs = new Map();
  for (const [queueKey] of queue) {
    const claim = await claimQueuedAttempt(db, 'receipt', queueKey, nowMs, observedJobs);
    if (!claim) continue;
    const { attempt, attemptId } = claim;
    if (attempt.receiptStatus !== 'receipt_pending' || typeof attempt.ticketId !== 'string') {
      await claim.discard();
      continue;
    }
    due.push([attemptId, attempt]);
  }
  if (!due.length) return { checked: 0, accepted: 0, rejected: 0, missing: 0, requestFailed: 0 };
  let receiptMap; let requestFailed = 0;
  try { receiptMap = await expo.getPushNotificationReceiptsAsync(due.map(([, attempt]) => attempt.ticketId)); }
  catch (_error) { requestFailed = due.length; }
  const touchedJobs = new Set(); const counts = { accepted: 0, rejected: 0, missing: 0, unknown: 0 };
  for (const [attemptId, attempt] of due) {
    touchedJobs.add(attempt.jobId);
    const outcome = requestFailed
      ? await rescheduleReceipt(db, attemptId, attempt, nowMs, 'RECEIPT_REQUEST_FAILED')
      : await processReceipt(db, attemptId, attempt, receiptMap?.[attempt.ticketId], nowMs);
    counts[outcome] += 1;
  }
  for (const jobId of touchedJobs) await refreshNotificationJobStatus(db, jobId, nowMs);
  return { checked: due.length, accepted: counts.accepted, rejected: counts.rejected, missing: requestFailed ? 0 : counts.missing,
    ...(counts.unknown ? { unknown: counts.unknown } : {}), requestFailed };
};

const isRetryAttemptExpired = (job, nowMs) => !job || job.status === 'expired' || Number(job.expiresAtMs || 0) <= nowMs || job.supersededByJobId;

const rejectRetry = (db, attemptId, attempt, nowMs, safeErrorCode) => {
  const ticketAccepted = attempt.ticketStatus === 'ticket_accepted';
  return transitionDeliveryAttempt(db, attemptId, attempt, {
    status: ticketAccepted ? 'provider_rejected' : 'ticket_rejected',
    ticketStatus: ticketAccepted ? 'ticket_accepted' : 'ticket_rejected',
    receiptStatus: ticketAccepted ? 'provider_rejected' : 'not_requested',
    retryable: false, retryLease: null, submissionLease: null, safeErrorCode,
  }, nowMs);
};

/** @param {{ db?: any, nowMs?: number, expo?: any, providerClock?: () => number }} options */
// eslint-disable-next-line complexity -- retry ownership is intentionally fail-closed at every authority boundary
const retryDueNotificationAttempts = async ({ db = admin.database(), nowMs: fixedNow, expo = getExpoPushClient(), providerClock = Date.now } = {}) => {
  const queue = await loadFairDueQueueEntries(db, 'retry', fixedNow ?? Date.now(), 300);
  let retried = 0; let scanned = 0;
  for (const [queueKey] of queue) {
    const nowMs = fixedNow ?? Date.now();
    const claim = await claimQueuedAttempt(db, 'retry', queueKey, nowMs);
    if (!claim) continue;
    const { job, attemptId } = claim;
    let { attempt } = claim;
    scanned += 1;
    const leaseExpiry = Number(attempt.retryLease?.expiresAtMs || attempt.submissionLease?.expiresAtMs || 0);
    if (leaseExpiry > nowMs) {
      await releaseClaimedQueueEntry(claim.ref, claim.ownerId, leaseExpiry);
      continue;
    }
    if (attempt.status === 'request_started') {
      await markSubmissionUnknown(db, job, { attemptId, attempt }, nowMs, new Error('Stale submission lease'));
      await refreshNotificationJobStatus(db, attempt.jobId, nowMs);
      continue;
    }
    if (attempt.status === 'prepared') {
      attempt = await transitionDeliveryAttempt(db, attemptId, attempt, { status: 'retrying', retryable: true, availableAtMs: nowMs,
        attemptNumber: 0, submissionLease: null, safeErrorCode: 'PRE_REQUEST_RECOVERY' }, nowMs);
    }
    if (attempt.status !== 'retrying') {
      await claim.discard();
      continue;
    }
    if (isRetryAttemptExpired(job, nowMs) || Number(attempt.attemptNumber || 0) >= Number(job?.maxAttempts || 8)) {
      await rejectRetry(db, attemptId, attempt, nowMs, isRetryAttemptExpired(job, nowMs) ? 'JOB_EXPIRED' : 'MAX_ATTEMPTS_REACHED');
      if (job?.priorityClass === 'critical') await db.ref(`notification_delivery_warnings_v2/${attempt.jobId}`).update({ jobId: attempt.jobId, severity: 'critical', code: isRetryAttemptExpired(job, nowMs) ? 'JOB_EXPIRED' : 'MAX_ATTEMPTS_REACHED', status: 'open', updatedAtMs: nowMs });
      await refreshNotificationJobStatus(db, attempt.jobId, nowMs);
      continue;
    }
    const device = (await db.ref(`notification_devices/${attempt.installationUid}`).once('value')).val();
    const profile = (await db.ref(`users/${attempt.recipientUid}`).once('value')).val() || {};
    const recipient = await evaluateAudienceCandidate({ db, job, candidate: { authUid: attempt.recipientUid, device, profile, source: device ? 'device' : 'legacy_user' }, nowMs });
    if (!recipient.eligible || recipient.tokenHash !== attempt.tokenHash) {
      await rejectRetry(db, attemptId, attempt, nowMs, 'RECIPIENT_CHANGED');
      await refreshNotificationJobStatus(db, attempt.jobId, nowMs);
      continue;
    }
    const retry = await retryNotificationDeliveryAttempt({ db, job, attemptId, attempt, recipient, nowMs, expo, providerClock });
    if (retry.success) retried += 1;
    await refreshNotificationJobStatus(db, attempt.jobId, nowMs);
  }
  return { scanned, retried };
};

const cleanupOldNotificationDeliveryData = async () => {
  // Parent-first compatibility cleanup cannot prove bounded attempt exhaustion.
  // It is intentionally inert in legacy, shadow, missing and malformed rollout
  // states. Destructive retention is available only through the durable
  // job-scoped compactor after protocol-bound preparation, shadow and canary.
  return { deleted: 0, rolloutChanged: false, failClosed: true };
};

const processNotificationReceipts = onSchedule({ schedule: 'every 1 minutes', timeZone: 'Europe/London', region: 'europe-west1', secrets: [expoAccessTokenSecret], maxInstances: 1, concurrency: 1, timeoutSeconds: 300 }, async () => {
  // Unrelated health writes and slow receipt lookups must never block retries.
  // Drain each independent task before returning a scheduler failure.
  const results = await Promise.allSettled([
    recordNotificationQueueHealth(admin.database()), processDueNotificationReceipts(), retryDueNotificationAttempts(),
  ]);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return { receipts: results[1].value, retries: results[2].value };
});
const cleanupNotificationDeliveryData = onSchedule({
  schedule: RETENTION_ENGINE_PROTOCOL_MANIFEST.trigger.schedule,
  timeZone: RETENTION_ENGINE_PROTOCOL_MANIFEST.trigger.timeZone,
  region: RETENTION_ENGINE_PROTOCOL_MANIFEST.trigger.region,
  maxInstances: RETENTION_ENGINE_PROTOCOL_MANIFEST.trigger.maxInstances,
  timeoutSeconds: RETENTION_ENGINE_PROTOCOL_MANIFEST.trigger.timeoutSeconds,
}, async () => {
  const db = admin.database();
  const nowMs = Date.now();
  await writeRetentionDeploymentHeartbeat({ db, nowMs });
  return runNotificationRetentionCycle({
    db,
    nowMs,
    resumeRequeue: (options) => require('./notificationAdminFunctions')
      .requeueFailedNotificationJob(options),
    legacyCleanup: (options = {}) => cleanupOldNotificationDeliveryData({
      ...options,
      db: options.db || db,
      nowMs: Number.isSafeInteger(options.nowMs) ? options.nowMs : nowMs,
    }),
  });
});

module.exports = { RECEIPT_BATCH_LIMIT, RECEIPT_WINDOW_MS, RETENTION_MS, STALE_SENDING_ATTEMPT_MS, cleanupNotificationDeliveryData, cleanupOldNotificationDeliveryData, compareAndClearTokenByHash, processDueNotificationReceipts, processNotificationReceipts, refreshNotificationJobStatus, retryDueNotificationAttempts };
