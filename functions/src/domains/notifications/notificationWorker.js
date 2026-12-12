'use strict';

// @ts-check

const { transactExistingRecord } = require('../../infrastructure/database/existingRecordTransaction');

const { createHash, randomUUID } = require('node:crypto');
const { onValueWritten } = require('firebase-functions/v2/database');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { admin } = require('../../bootstrap/firebaseAdmin');
const { log } = require('../../infrastructure/logging/safeLogger');
const { expoAccessTokenSecret, getExpoPushClient } = require('../../infrastructure/notifications/expoPushClient');
const { acquireNotificationJobLease, calculateRetryDelayMs, ensureNotificationFanoutQueue } = require('./notificationJobs');
const { enumerateNotificationAudiencePage } = require('./notificationAudienceEnumerators');
const { createNotificationAudiencePreparation } = require('./notificationAudiencePreparation');
const { buildAttemptCountDeltaUpdates } = require('./notificationAttemptCounts');
const { admitProviderRequest } = require('./notificationProviderBudget');
const { commitAttemptTransition, resumeAttemptPublication } = require('./notificationAttemptPublication');
const { classifyExpoRequestError } = require('./expoRequestErrorClassifier');
const { publishCriticalFanoutWarning } = require('./notificationFanoutFinalization');
const {
  expireLeasedNotificationJob,
  finalizeAndScheduleCompletedFanout,
  renewNotificationJobSubmissionFence,
  settleCompletedFanoutQueue,
} = require('./notificationFanoutRetention');
const { TERMINAL_NOTIFICATION_JOB_STATUSES } = require('./notificationJobStatus');
const { QUEUE_ROOTS, buildNotificationQueueKey, claimQueueEntry, loadFairDueQueueEntries, releaseClaimedQueueEntry,
  removeClaimedQueueEntry, transitionQueuedRecord } = require('./notificationQueues');
const { syncNotificationSourceStatus } = require('./notificationSourceStatus');
const { createNotificationRetrySubmission } = require('./notificationRetrySubmission');
const { compareAndClearTokenByHash } = require('./invalidTokenCleanup');
const {
  isNotificationLifecycleRetentionFenced,
  scheduleNotificationRetentionIfEligible,
  withNotificationAttemptRetentionBoundary,
} = require('./notificationRetentionIntegration');
const { mapWithConcurrency, resolveFanoutStatus } = require('./notificationWorkerUtils');

const RECEIPT_DUE_DELAY_MS = 15 * 60 * 1000;
// Expo documents a 4 KiB payload ceiling. Keep headroom for provider-added
// envelope fields that are not represented by the SDK message object.
const MAX_EXPO_PAYLOAD_BYTES = 3800;
const RETRYABLE_TICKET_ERRORS = new Set(['MessageRateExceeded', 'ExpoServerError', 'InternalError']);
const CONFIGURATION_TICKET_ERRORS = new Set(['MismatchSenderId', 'InvalidCredentials']);
const recordMetric = (metrics, key, amount = 1) => {
  if (metrics && typeof metrics === 'object') metrics[key] = Number(metrics[key] || 0) + amount;
};
/** @param {string} jobId @param {string | null | undefined} afterRecipientId */
const buildAudiencePageId = (jobId, afterRecipientId) => `page_v1_${createHash('sha256')
  .update(`${jobId}\u0000${afterRecipientId || 'START'}`)
  .digest('hex')}`;

/** @param {string} jobId @param {string} authUid @param {number} generation */
const buildDeliveryAttemptId = (jobId, authUid, generation = 1) => `attempt_v2_${createHash('sha256')
  .update(`${jobId}\u0000${authUid}\u0000${generation}`)
  .digest('hex')}`;

/**
 * Post-claim changes use an exact-version attempt CAS followed by its durable
 * queue/accounting publication outbox. Recovery replays the outbox before any
 * successor transition; accounting never scans all delivery attempts.
 * @param {any} db @param {string} attemptId @param {any} current @param {any} patch @param {number} nowMs
 */
const transitionDeliveryAttempt = async (db, attemptId, current, patch, nowMs) => {
  const retentionPatch = withNotificationAttemptRetentionBoundary(current, patch, nowMs);
  const next = { ...current, ...retentionPatch, updatedAtMs: nowMs };
  let queueKind = null;
  let dueAtMs = null;
  if (next.status === 'retrying') { queueKind = 'retry'; dueAtMs = next.availableAtMs; }
  if (['prepared', 'request_started'].includes(next.status)) {
    queueKind = 'retry';
    dueAtMs = Number(next.retryLease?.expiresAtMs || next.submissionLease?.expiresAtMs || nowMs + 120_000);
  }
  if (next.receiptStatus === 'receipt_pending') { queueKind = 'receipt'; dueAtMs = next.receiptDueAtMs; }
  return commitAttemptTransition(db, attemptId, current,
    { ...retentionPatch, updatedAtMs: nowMs }, queueKind, dueAtMs);
};

/** @param {any} job @param {any} recipient @param {number} nowMs */
const buildExpoPushMessage = (job, recipient, nowMs = Date.now()) => {
  const policy = job.deliveryPolicy || {};
  const message = {
    to: recipient.token,
    title: job.presentation.title,
    body: job.presentation.body,
    data: job.navigation || {},
    sound: policy.sound || 'default',
    priority: policy.priority || 'default',
    channelId: policy.channelId || 'default',
    ttl: Math.max(1, Math.floor((Number(job.expiresAtMs) - nowMs) / 1000)),
    expiration: Math.floor(Number(job.expiresAtMs) / 1000),
    ...(policy.interruptionLevel ? { interruptionLevel: policy.interruptionLevel } : {}),
    ...(policy.collapseId ? { collapseId: policy.collapseId } : {}),
    ...(policy.androidTag ? { tag: policy.androidTag } : {}),
    ...(policy.iosThreadId ? { threadId: policy.iosThreadId } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(message), 'utf8') > MAX_EXPO_PAYLOAD_BYTES) {
    const error = new Error('Notification payload exceeds provider size limit');
    error.code = 'MessageTooBig';
    throw error;
  }
  return message;
};

/** @param {any} db @param {any} job @param {any} recipient @param {number} nowMs @param {number} generation */
// eslint-disable-next-line complexity -- exact attempt/token idempotency handles every recoverable crash window
const claimDeliveryAttempt = async (db, job, recipient, nowMs, generation = 1, metrics = null) => {
  const attemptId = buildDeliveryAttemptId(job.jobId, recipient.authUid, generation);
  const recipientRef = db.ref(`notification_job_recipients_v2/${job.jobId}/${recipient.authUid}`);
  recordMetric(metrics, 'rtdbDirectReads');
  const existingRecipient = (await recipientRef.once('value')).val();
  if (existingRecipient) {
    let existingAttempt = existingRecipient.attemptId
      ? (recordMetric(metrics, 'rtdbDirectReads'), (await db.ref(`notification_delivery_attempts_v2/${existingRecipient.attemptId}`).once('value')).val())
      : null;
    if (existingAttempt?.publicationPending) existingAttempt = await resumeAttemptPublication(db, existingAttempt);
    const represented = Boolean(existingAttempt && existingAttempt.jobId === job.jobId);
    return {
      claimed: false,
      represented,
      reason: represented ? 'already_represented' : 'invalid_attempt',
      attemptId: existingRecipient.attemptId || null,
      attempt: existingAttempt,
    };
  }
  const tokenClaimRef = db.ref(`notification_job_token_claims_v2/${job.jobId}/${recipient.tokenHash}`);
  recordMetric(metrics, 'transactionAttempts');
  const tokenClaim = await tokenClaimRef.transaction((current) => current || recipient.authUid);
  if (tokenClaim.snapshot.val() !== recipient.authUid) return { claimed: false, represented: false, reason: 'duplicate_token' };
  const attemptRef = db.ref(`notification_delivery_attempts_v2/${attemptId}`);
  const leaseOwnerId = randomUUID();
  const attempt = {
    schemaVersion: 2, attemptId, generation, jobId: job.jobId,
    serviceLane: job.serviceLane || (job.audienceType === 'marketing' ? 'marketing' : job.priorityClass === 'critical' ? 'critical' : 'operational'),
    recipientUid: recipient.authUid, installationUid: recipient.authUid,
    tokenHash: recipient.tokenHash, status: 'prepared', ticketStatus: 'pending',
    receiptStatus: 'not_requested', retryable: false, attemptNumber: 1,
    submissionLease: { ownerId: leaseOwnerId, acquiredAtMs: nowMs, expiresAtMs: nowMs + 2 * 60 * 1000 },
    createdAtMs: nowMs, updatedAtMs: nowMs, availableAtMs: nowMs,
    expiresAtMs: Number(job.expiresAtMs), safeErrorCode: null,
    queueKind: null, queueKey: null, queueVersion: 0, countsPublished: false,
  };
  recordMetric(metrics, 'transactionAttempts');
  const transaction = await attemptRef.transaction((current) => current || attempt);
  let persisted = transaction?.snapshot?.val?.() || null;
  const claimed = persisted?.submissionLease?.ownerId === leaseOwnerId;
  if (persisted?.publicationPending) persisted = await resumeAttemptPublication(db, persisted);
  if (persisted?.status === 'prepared' && (!persisted.queueKey || persisted.queueKind !== 'retry' || persisted.countsPublished !== true)) {
    persisted = await transitionDeliveryAttempt(db, attemptId, persisted, { countsPublished: true }, nowMs);
  }
  await recipientRef.transaction((current) => current || {
    generation, attemptId, tokenHash: recipient.tokenHash, status: 'claimed', updatedAtMs: nowMs,
  });
  recordMetric(metrics, 'transactionAttempts');
  if (claimed) recordMetric(metrics, 'attemptClaims');
  return { claimed, represented: Boolean(persisted), attemptId, attemptRef, attempt: persisted };
};

/**
 * Commits one deterministic audience page exactly once. Counts, cursor and
 * terminal state advance in the same transaction, so every crash boundary can
 * safely replay the page without adding its partition twice.
 * @param {any} jobRef
 * @param {any} input
 */
const commitNotificationAudiencePage = async (jobRef, {
  pageId, expectedCursor, nextCursor, increments, skipReasons, audienceComparison = null, nowMs, leaseOwnerId = null,
}) => {
  let committed = false;
  // eslint-disable-next-line complexity -- one transaction owns the complete page state machine
  const transaction = await transactExistingRecord(jobRef, (current) => {
    if (!current) return;
    if (isNotificationLifecycleRetentionFenced(current, nowMs)) return;
    if ((current.afterRecipientId || null) !== (expectedCursor || null)) return;
    if (current.lastCommittedPageId === pageId) return;
    if (leaseOwnerId && (current.lease?.ownerId !== leaseOwnerId
      || Number(current.lease?.expiresAtMs || 0) <= nowMs)) return;
    const counts = { ...(current.counts || {}) };
    Object.entries(increments).forEach(([key, value]) => {
      counts[key] = Number(counts[key] || 0) + Number(value || 0);
    });
    const reasons = { ...(current.skipReasons || {}) };
    Object.entries(skipReasons).forEach(([key, value]) => {
      reasons[key] = Number(reasons[key] || 0) + Number(value || 0);
    });
    const comparison = { ...(current.audienceComparison || {}) };
    Object.entries(audienceComparison || {}).forEach(([key, value]) => {
      comparison[key] = Number(comparison[key] || 0) + Number(value || 0);
    });
    const status = nextCursor ? 'queued' : resolveFanoutStatus(counts);
    const terminal = TERMINAL_NOTIFICATION_JOB_STATUSES.has(status);
    committed = true;
    return {
      ...current,
      counts,
      skipReasons: reasons,
      ...(audienceComparison ? { audienceComparison: comparison } : {}),
      status,
      afterRecipientId: nextCursor || null,
      availableAtMs: nextCursor ? nowMs : current.availableAtMs,
      lease: null,
      lastCommittedPageId: pageId,
      pageSequence: Number(current.pageSequence || 0) + 1,
      ...(nextCursor ? {} : { fanoutCompletedAtMs: Number(current.fanoutCompletedAtMs || nowMs) }),
      ...(terminal ? { completedAtMs: Number(current.completedAtMs || nowMs) } : {}),
      updatedAtMs: nowMs,
    };
  });
  return { committed: Boolean(committed && transaction?.applied), job: transaction?.snapshot?.val?.() || null };
};

const isAcceptedTicket = ticket => ticket?.status === 'ok' && typeof ticket.id === 'string'
  && ticket.id.trim() && ticket.id.length <= 256;
const isRejectedTicket = ticket => ticket?.status === 'error' && typeof ticket.details?.error === 'string'
  && ticket.details.error.trim();

/** @param {any} options */
const persistTicketResult = async ({ db, job, claimed, recipient, ticket, nowMs }) => {
  const current = claimed.attempt;
  if (isAcceptedTicket(ticket)) {
    await transitionDeliveryAttempt(db, claimed.attemptId || current.attemptId, current, {
      status: 'receipt_pending', ticketStatus: 'ticket_accepted', receiptStatus: 'receipt_pending',
      ticketId: ticket.id, receiptDueAtMs: nowMs + RECEIPT_DUE_DELAY_MS,
      receiptWindowExpiresAtMs: nowMs + (24 * 60 * 60 * 1000), receiptCheckCount: 0, submissionLease: null, retryLease: null,
      retryable: false, safeErrorCode: null,
    }, nowMs);
    return { ticketAccepted: 0, ticketRejected: 0, receiptPending: 0, retrying: 0 };
  }
  if (!isRejectedTicket(ticket)) {
    await markSubmissionUnknown(db, job, claimed, nowMs, new Error('Malformed provider ticket'));
    return { submissionUnknown: true };
  }
  const code = ticket.details.error.slice(0, 80);
  const retryable = RETRYABLE_TICKET_ERRORS.has(code) && Number(current.attemptNumber || 1) < Number(job.maxAttempts || 8);
  await transitionDeliveryAttempt(db, claimed.attemptId || current.attemptId, current, {
    status: retryable ? 'retrying' : 'ticket_rejected', ticketStatus: 'ticket_rejected',
    receiptStatus: 'not_requested', retryable,
    availableAtMs: retryable ? nowMs + calculateRetryDelayMs(Number(current.attemptNumber || 1), job.priorityClass) : nowMs,
    submissionLease: null, retryLease: null, safeErrorCode: code,
  }, nowMs);
  if (code === 'DeviceNotRegistered') await compareAndClearTokenByHash(db, {
    installationUid: recipient.authUid, tokenHash: recipient.tokenHash, requestStartedAtMs: current.requestStartedAtMs,
  }, code, nowMs);
  if (CONFIGURATION_TICKET_ERRORS.has(code)) await db.ref(`notification_delivery_warnings_v2/${job.jobId}`).update({ jobId: job.jobId, severity: 'critical', code, status: 'open', updatedAtMs: nowMs });
  return { ticketAccepted: 0, ticketRejected: 0, receiptPending: 0, retrying: 0 };
};

/** Mark an externally ambiguous submission terminal: automatic retry could duplicate delivery. */
const markSubmissionUnknown = async (db, job, claimed, nowMs, error) => {
  const current = claimed.attempt;
  if (!current || current.status !== 'request_started') return { transitioned: false };
  await transitionDeliveryAttempt(db, claimed.attemptId || current.attemptId, current, {
    status: 'submission_unknown', ticketStatus: 'submission_unknown', receiptStatus: 'not_requested',
    retryable: false, submissionLease: null, retryLease: null, safeErrorCode: 'SUBMISSION_UNKNOWN',
  }, nowMs);
  await db.ref(`notification_delivery_warnings_v2/${job.jobId}`).update({
    jobId: job.jobId, severity: job.priorityClass === 'critical' ? 'critical' : 'warning',
    code: 'SUBMISSION_UNKNOWN', status: 'open', updatedAtMs: nowMs,
  });
  log.error('Notification submission outcome is unknown; automatic resend suppressed', error, { jobId: job.jobId, attemptId: claimed.attemptId });
  return { transitioned: true };
};

/** @param {any} db @param {any} job @param {any} claimed @param {number} nowMs @param {any} error */
const handleExpoRequestFailure = async (db, job, claimed, nowMs, error) => {
  const classification = classifyExpoRequestError(error);
  if (classification.outcome === 'unknown') {
    await markSubmissionUnknown(db, job, claimed, nowMs, error);
    return classification;
  }
  const current = claimed.attempt;
  if (!current || current.status !== 'request_started') return { ...classification, transitioned: false };
  const maxAttempts = Number(job.maxAttempts || 8);
  const exhausted = classification.outcome === 'retryable'
    && Number(current.attemptNumber || 1) >= maxAttempts;
  const retryable = classification.outcome === 'retryable' && !exhausted;
  const safeErrorCode = exhausted ? 'REQUEST_RETRY_EXHAUSTED' : classification.safeErrorCode;
  await transitionDeliveryAttempt(db, claimed.attemptId || current.attemptId, current, {
    status: retryable ? 'retrying' : 'ticket_rejected',
    ticketStatus: 'ticket_rejected',
    receiptStatus: 'not_requested',
    retryable,
    availableAtMs: retryable
      ? nowMs + calculateRetryDelayMs(Number(current.attemptNumber || 1), job.priorityClass)
      : nowMs,
    submissionLease: null,
    retryLease: null,
    safeErrorCode,
  }, nowMs);
  if (classification.configuration) {
    await db.ref(`notification_delivery_warnings_v2/${job.jobId}`).update({
      jobId: job.jobId, severity: 'critical', code: 'INVALID_CREDENTIALS', status: 'open', updatedAtMs: nowMs,
    });
  } else if (classification.outcome === 'retryable' && job.priorityClass === 'critical') {
    await db.ref(`notification_delivery_warnings_v2/${job.jobId}`).update({
      jobId: job.jobId, tourId: job.tourId || null, eventId: job.eventId || null,
      severity: 'critical', code: safeErrorCode, status: 'open', updatedAtMs: nowMs,
    });
  }
  return { ...classification, exhausted, retryable, transitioned: true };
};

const markRequestStarted = async (db, claimed, nowMs) => {
  const current = claimed.attempt;
  const started = await transitionDeliveryAttempt(db, claimed.attemptId || current.attemptId, current, {
    status: 'request_started', requestStartedAtMs: nowMs,
  }, nowMs);
  claimed.attempt = started;
  return started;
};

const { claimAudienceCandidate, prepareDeliveryPage } = createNotificationAudiencePreparation({
  buildExpoPushMessage,
  claimDeliveryAttempt,
  mapWithConcurrency,
  transitionDeliveryAttempt,
});

// Once Expo has been called every known outcome matters. A write failure for
// one installation must not turn the rest of the chunk into unknown sends.
const settleChunk = async (items, settle) => {
  let failure;
  for (const [index, item] of items.entries()) {
    try { await settle(item, index); } catch (error) { failure ||= { error }; }
  }
  if (failure) throw failure.error;
};

const recoverUnsentChunk = async (db, items, nowMs) => {
  await settleChunk(items, async ({ claimed }) => {
    const expected = claimed.attempt;
    const actual = (await db.ref(`notification_delivery_attempts_v2/${claimed.attemptId}`).once('value')).val();
    if (actual?.status !== 'request_started' || !expected.submissionLease?.ownerId
      || actual.submissionLease?.ownerId !== expected.submissionLease.ownerId) return;
    await transitionDeliveryAttempt(db, claimed.attemptId, actual, {
      status: 'retrying', retryable: true, submissionLease: null, requestStartedAtMs: null,
      attemptNumber: 0, availableAtMs: nowMs, safeErrorCode: 'PRE_REQUEST_RECOVERY',
    }, nowMs);
  });
};

const sendPreparedChunks = async (db, job, prepared, expo, nowMs, providerClock = Date.now, confirmLease = null) => {
  for (const chunk of expo.chunkPushNotifications(prepared.map((item) => item.message))) {
    const items = chunk.map((message) => prepared.find((item) => item.message === message)).filter(Boolean);
    if (!items.length) continue;
    // Persist all request intentions before the final budget reservation. No
    // network request is made if preparation or budget publication fails.
    try {
      for (const item of items) await markRequestStarted(db, item.claimed, nowMs);
      // The preceding per-attempt writes can take longer than the job lease.
      if (confirmLease) await confirmLease();
    } catch (error) {
      await recoverUnsentChunk(db, items, nowMs);
      throw error;
    }
    const budget = await admitProviderRequest({ db, count: items.length, marketing: job.audienceType === 'marketing', providerClock });
    if (!budget.granted) {
      await settleChunk(items, item => transitionDeliveryAttempt(db, item.claimed.attemptId, item.claimed.attempt, {
        status: 'retrying', retryable: true, submissionLease: null, requestStartedAtMs: null,
        attemptNumber: 0, availableAtMs: budget.retryAtMs, safeErrorCode: budget.safeErrorCode,
      }, nowMs));
      continue;
    }
    let tickets;
    try {
      tickets = await expo.sendPushNotificationsAsync(chunk);
    } catch (error) {
      await settleChunk(items, item => handleExpoRequestFailure(db, job, item.claimed, nowMs, error));
      continue;
    }
    // Ticket persistence is intentionally outside the provider-request catch.
    // A later database error cannot rewrite an already accepted ticket as an
    // ambiguous provider submission.
    await settleChunk(items, (item, index) => persistTicketResult({ db, job,
      claimed: item.claimed, recipient: item.recipient,
      ticket: Array.isArray(tickets) && tickets.length === items.length ? tickets[index] : null, nowMs }));
  }
};

const { acquireNotificationRetrySubmissionFence, releaseNotificationRetrySubmissionFence,
  retryNotificationDeliveryAttempt } = createNotificationRetrySubmission({
  buildExpoPushMessage,
  handleExpoRequestFailure,
  persistTicketResult,
  renewNotificationJobSubmissionFence,
  transitionDeliveryAttempt,
});

/** @param {{ db?: any, jobRef: any, job: any, nowMs?: number, expo?: any, leaseOwnerId?: string | null, syncSourceStatus?: Function, publishCriticalWarning?: Function, providerClock?: () => number, metrics?: any }} options */
const processNotificationJobPage = async ({ db = admin.database(), jobRef, job, nowMs = Date.now(), expo = getExpoPushClient(), leaseOwnerId = null, syncSourceStatus = syncNotificationSourceStatus, publishCriticalWarning = publishCriticalFanoutWarning, metrics = null, providerClock = Date.now }) => {
  const startedAtMs = Date.now();
  if (job.supersededByJobId || Number(job.expiresAtMs) <= nowMs) {
    return expireLeasedNotificationJob({ db, jobRef, job, leaseOwnerId, nowMs, syncSourceStatus, publishCriticalWarning });
  }
  const expectedCursor = job.afterRecipientId || null;
  const pageId = buildAudiencePageId(job.jobId, expectedCursor);
  const page = await enumerateNotificationAudiencePage({ db, job, cursor: expectedCursor, metrics });
  const { prepared, skipReasons, eligibleCount, audienceCount, audienceComparison } = await prepareDeliveryPage(
    db, job, page.candidates, pageId, nowMs, metrics, page.shadowIndexedCandidates || [],
  );
  const increments = { audience: audienceCount, eligible: eligibleCount, skipped: Object.values(skipReasons).reduce((sum, count) => sum + count, 0) };
  const confirmLease = async () => {
    const checkedAtMs = nowMs + Math.max(0, Date.now() - startedAtMs);
    if (Number(job.expiresAtMs) <= checkedAtMs || !(await renewNotificationJobSubmissionFence({
      jobRef, leaseOwnerId, nowMs: checkedAtMs, requiredStatus: 'fanout_in_progress',
    }))) {
      throw Object.assign(new Error('Notification job lease changed before provider submission'), { code: 'NOTIFICATION_JOB_LEASE_LOST' });
    }
  };
  await confirmLease();
  await sendPreparedChunks(db, job, prepared, expo, nowMs, providerClock, confirmLease);
  const committed = await commitNotificationAudiencePage(jobRef, {
    pageId, expectedCursor, nextCursor: page.nextCursor, increments, skipReasons, audienceComparison, nowMs, leaseOwnerId,
  });
  const latest = committed.job || (await jobRef.once('value')).val() || job;
  if (!committed.committed) return { status: latest.status, fanoutComplete: Boolean(latest.fanoutCompletedAtMs), replayed: true, increments: {}, skipReasons: {} };
  if (page.nextCursor) {
    await syncSourceStatus(db, latest, nowMs);
    return { status: 'queued', fanoutComplete: false, nextCursor: page.nextCursor, increments, skipReasons };
  }
  await finalizeAndScheduleCompletedFanout(db, latest, nowMs, syncSourceStatus, publishCriticalWarning);
  return { status: latest.status, fanoutComplete: true, increments, skipReasons };
};

const canRecoverFailedNotificationPage = (current, leased, leaseOwnerId, nowMs) => (
  current.lease?.ownerId === leaseOwnerId && Number(current.lease?.expiresAtMs || 0) > nowMs
  && !isNotificationLifecycleRetentionFenced(current, nowMs)
  && (current.afterRecipientId || null) === (leased.afterRecipientId || null)
  && current.lastCommittedPageId === leased.lastCommittedPageId
);

/** @param {{ db?: any, jobId: string, nowMs?: number, expo?: any, queueKey?: string, queueVersion?: number, queueOwnerId?: string, queueLeaseExpiresAtMs?: number, syncSourceStatus?: Function, publishCriticalWarning?: Function, providerClock?: () => number, metrics?: any }} options */
// eslint-disable-next-line complexity -- lease recovery and durable rescheduling must remain one worker transaction boundary
const runNotificationJob = async ({ db = admin.database(), jobId, nowMs = Date.now(), expo, queueKey, queueVersion, queueOwnerId, queueLeaseExpiresAtMs, syncSourceStatus = syncNotificationSourceStatus, publishCriticalWarning = publishCriticalFanoutWarning, providerClock = Date.now }) => {
  const jobRef = db.ref(`notification_jobs_v2/${jobId}`);
  const queueRef = queueKey ? db.ref(`${QUEUE_ROOTS.fanout}/${queueKey}`) : null;
  const before = (await jobRef.once('value')).val();
  if (isNotificationLifecycleRetentionFenced(before, nowMs)) {
    if (queueRef && queueOwnerId) {
      await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs + 2 * 60 * 1000);
    }
    return { acquired: false, status: 'retention_fenced' };
  }
  if (queueKey && (!before || before.queueKey !== queueKey || Number(before.queueVersion) !== Number(queueVersion))) {
    // A failure CAS can commit before publishing its replacement queue leaf.
    // The retained old pointer is the durable continuation for this handoff.
    if (before && TERMINAL_NOTIFICATION_JOB_STATUSES.has(before.status)) {
      await finalizeAndScheduleCompletedFanout(db, before, nowMs, syncSourceStatus, publishCriticalWarning);
    } else if (before) await ensureNotificationFanoutQueue(db, before);
    if (queueOwnerId) await removeClaimedQueueEntry(queueRef, queueOwnerId);
    return { acquired: false, status: 'stale_queue' };
  }
  const leaseOwnerId = queueOwnerId || randomUUID();
  const lease = await acquireNotificationJobLease({
    jobRef,
    nowMs,
    ownerId: leaseOwnerId,
    ...(queueLeaseExpiresAtMs ? { leaseExpiresAtMs: queueLeaseExpiresAtMs } : {}),
  });
  if (!lease.acquired) {
    if (isNotificationLifecycleRetentionFenced(lease.job, nowMs)) {
      if (queueRef && queueOwnerId) {
        await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs + 2 * 60 * 1000);
      }
      return { acquired: false, status: 'retention_fenced' };
    }
    if (lease.job?.fanoutCompletedAtMs && (!queueKey || lease.job.queueKey === queueKey)) {
      try {
        await finalizeAndScheduleCompletedFanout(db, lease.job, nowMs, syncSourceStatus, publishCriticalWarning);
        const retired = await settleCompletedFanoutQueue({ jobRef, queueRef, queueKey, queueOwnerId, nowMs });
        return { acquired: false, status: retired ? lease.job.status : 'retention_fenced', fanoutComplete: true };
      } catch (error) {
        if (queueRef && queueOwnerId) await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs);
        log.error('Notification source status publication retry failed after fanout completion', error, { jobId });
        return { acquired: false, status: lease.job.status, fanoutComplete: true, sourceStatusPending: true };
      }
    }
    const terminal = lease.job && (TERMINAL_NOTIFICATION_JOB_STATUSES.has(lease.job.status)
      || lease.job.supersededByJobId || Number(lease.job.expiresAtMs || 0) <= nowMs);
    if (terminal) {
      await finalizeAndScheduleCompletedFanout(db, lease.job, nowMs, syncSourceStatus, publishCriticalWarning);
      await settleCompletedFanoutQueue({ jobRef, queueRef, queueKey, queueOwnerId, nowMs });
    } else if (queueRef && queueOwnerId && lease.job?.lease?.expiresAtMs) {
      // A competing live worker still owns the page. Keep the only recovery
      // pointer and make it claimable at that exact job-lease boundary.
      await releaseClaimedQueueEntry(queueRef, queueOwnerId, Number(lease.job.lease.expiresAtMs));
    } else if (queueRef && queueOwnerId && Number(lease.job?.availableAtMs || 0) > nowMs) {
      await transitionQueuedRecord(db, {
        targetPath: `notification_jobs_v2/${jobId}`, current: lease.job, patch: {},
        queueKind: 'fanout', dueAtMs: Number(lease.job.availableAtMs), targetId: jobId,
      });
    } else if (queueRef && queueOwnerId) {
      await removeClaimedQueueEntry(queueRef, queueOwnerId);
    }
    return { acquired: false, status: lease.job?.status || 'missing' };
  }
  try {
    const result = await processNotificationJobPage({ db, jobRef, job: lease.job, nowMs, leaseOwnerId, syncSourceStatus, publishCriticalWarning, providerClock, ...(expo ? { expo } : {}) });
    if (queueRef && queueOwnerId) {
      if (result.fanoutComplete) {
        await settleCompletedFanoutQueue({ jobRef, queueRef, queueKey, queueOwnerId, nowMs });
      } else if (result.status === 'queued') await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs);
      else if (result.status === 'retention_fenced') {
        await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs + 2 * 60 * 1000);
      }
    }
    return { acquired: true, ...result };
  } catch (error) {
    const observed = (await jobRef.once('value')).val() || lease.job;
    if (isNotificationLifecycleRetentionFenced(observed, nowMs)) {
      if (queueRef && queueOwnerId) {
        await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs + 2 * 60 * 1000);
      }
      return { acquired: true, status: 'retention_fenced' };
    }
    if (observed.fanoutCompletedAtMs || TERMINAL_NOTIFICATION_JOB_STATUSES.has(observed.status)) {
      try {
        await scheduleNotificationRetentionIfEligible(db, observed, nowMs);
      } catch (scheduleError) {
        log.error('Notification retention scheduling failed after fanout completion', scheduleError, { jobId });
      }
      if (queueRef && queueOwnerId) await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs);
      log.error('Notification source status publication failed after fanout completion', error, { jobId });
      return { acquired: true, status: observed.status, sourceStatusPending: true };
    }
    if ((observed.afterRecipientId || null) !== (lease.job.afterRecipientId || null)
      || observed.lastCommittedPageId !== lease.job.lastCommittedPageId) {
      if (queueRef && queueOwnerId) await releaseClaimedQueueEntry(queueRef, queueOwnerId, nowMs);
      log.error('Notification source status publication failed after page commit', error, { jobId });
      return { acquired: true, status: observed.status, sourceStatusPending: true };
    }
    const nextAttempt = Number(lease.job.attemptCount || 0) + 1;
    const expired = nextAttempt >= Number(lease.job.maxAttempts || 8) || Number(lease.job.expiresAtMs) <= nowMs;
    const dueAtMs = expired ? nowMs : nowMs + calculateRetryDelayMs(nextAttempt, lease.job.priorityClass);
    const failure = await transactExistingRecord(jobRef, (current) => {
      if (!canRecoverFailedNotificationPage(current, lease.job, leaseOwnerId, nowMs)) return undefined;
      const queueVersion = Number(current.queueVersion || 0) + 1;
      return { ...current, status: expired ? 'expired' : 'queued', attemptCount: nextAttempt,
        availableAtMs: dueAtMs, lease: null, queueKind: expired ? null : 'fanout', queueVersion,
        queueKey: expired ? null : buildNotificationQueueKey(dueAtMs, jobId, queueVersion),
        ...(expired ? { completedAtMs: Number(current.completedAtMs || nowMs) } : {}),
        lastErrorCode: String(error?.code || 'WORKER_FAILED').slice(0, 80), updatedAtMs: nowMs };
    });
    if (!failure.applied) return { acquired: false, status: 'lease_lost' };
    // The job CAS owns the state and pointer revision. Publishing only its queue
    // leaf cannot rewrite a successor; stale/orphan pointers fail version checks.
    const failedJob = failure.snapshot.val();
    if (expired) await finalizeAndScheduleCompletedFanout(db, failedJob, nowMs, syncSourceStatus, publishCriticalWarning);
    else await ensureNotificationFanoutQueue(db, failedJob);
    if (queueRef && queueOwnerId) await removeClaimedQueueEntry(queueRef, queueOwnerId);
    const latest = (await jobRef.once('value')).val();
    if (latest) await syncSourceStatus(db, latest, nowMs);
    if (expired && lease.job.priorityClass === 'critical') await db.ref(`notification_delivery_warnings_v2/${jobId}`).update({ jobId, tourId: lease.job.tourId || null, eventId: lease.job.eventId || null, severity: 'critical', code: 'EXPIRED', status: 'open', updatedAtMs: nowMs });
    log.error('Notification job page failed', error, { jobId });
    return { acquired: true, status: expired ? 'expired' : 'queued' };
  }
};

const processNotificationDeliveryJob = onValueWritten({
  ref: '/notification_job_fanout_queue_v2/{queueKey}', region: 'europe-west1', secrets: [expoAccessTokenSecret], maxInstances: 20, concurrency: 1, timeoutSeconds: 90,
}, async (event) => {
  const nowMs = Date.now();
  const entry = event.data.after.val();
  if (!entry || Number(entry.dueAtMs || 0) > nowMs) return null;
  const claimed = await claimQueueEntry(event.data.after.ref, nowMs);
  if (!claimed.claimed) return null;
  return runNotificationJob({
    jobId: claimed.entry.targetId,
    nowMs,
    queueKey: event.params.queueKey,
    queueVersion: claimed.entry.version,
    queueOwnerId: claimed.ownerId,
    queueLeaseExpiresAtMs: claimed.entry.lease.expiresAtMs,
  });
});

const recoverNotificationDeliveryJobs = onSchedule({ schedule: 'every 1 minutes', timeZone: 'Europe/London', region: 'europe-west1', secrets: [expoAccessTokenSecret], maxInstances: 1, concurrency: 1, timeoutSeconds: 90 }, async () => {
  const db = admin.database();
  const due = await loadFairDueQueueEntries(db, 'fanout', Date.now(), 30);
  let processed = 0;
  await mapWithConcurrency(due, 5, async ([queueKey]) => {
    const nowMs = Date.now();
    const claimed = await claimQueueEntry(db.ref(`${QUEUE_ROOTS.fanout}/${queueKey}`), nowMs);
    if (!claimed.claimed) return;
    processed += 1;
    await runNotificationJob({ db, jobId: claimed.entry.targetId, nowMs, queueKey, queueVersion: claimed.entry.version, queueOwnerId: claimed.ownerId, queueLeaseExpiresAtMs: claimed.entry.lease.expiresAtMs });
  });
  return { scanned: due.length, processed };
});

module.exports = { MAX_EXPO_PAYLOAD_BYTES, RECEIPT_DUE_DELAY_MS, buildAttemptCountDeltaUpdates,
  buildAudiencePageId, buildDeliveryAttemptId, buildExpoPushMessage, claimAudienceCandidate, claimDeliveryAttempt,
  commitNotificationAudiencePage, handleExpoRequestFailure, mapWithConcurrency, markSubmissionUnknown,
  persistTicketResult, prepareDeliveryPage, processNotificationDeliveryJob, processNotificationJobPage,
  recoverNotificationDeliveryJobs, retryNotificationDeliveryAttempt, acquireNotificationRetrySubmissionFence,
  releaseNotificationRetrySubmissionFence, renewNotificationJobSubmissionFence, runNotificationJob,
  sendPreparedChunks, transitionDeliveryAttempt };
