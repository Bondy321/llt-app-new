'use strict';

// @ts-check

const { isTerminalNotificationJobStatus } = require('./notificationJobStatus');

const projectionSequence = job => Object.values(job.attemptAccounting || {}).reduce(
  (sum, shard) => sum + Number(shard.revision || 0), Number(job.counts?.audience || 0));
const statusRank = status => isTerminalNotificationJobStatus(status) ? 4
  : status === 'receipt_pending' ? 3 : status === 'retrying' ? 2 : status === 'fanout_in_progress' ? 1 : 0;
const projectedStatus = value => value.deliveryStatus || value.notificationDeliveryStatus || value.notificationStatus;
const projectionTime = value => Number(value.deliveryUpdatedAtMs || value.notificationUpdatedAtMs || 0);

const buildDelivery = (job, nowMs) => {
  const counts = job.counts || {};
  const providerAccepted = Number(counts.receiptAccepted || 0);
  const rejected = Number(counts.receiptRejected || 0) + Number(counts.ticketRejected || 0);
  const submissionUnknown = Number(counts.submissionUnknown || 0);
  const delivery = {
    deliverySequence: projectionSequence(job),
    deliveryStatus: job.status,
    deliveryJobId: job.jobId,
    deliveryUpdatedAtMs: nowMs,
    recipientCount: Number(counts.eligible || 0),
    ticketAcceptedCount: Number(counts.ticketAccepted || 0),
    receiptPendingCount: Number(counts.receiptPending || 0),
    providerAcceptedCount: providerAccepted,
    successCount: providerAccepted,
    rejectedCount: rejected,
    errorCount: rejected,
    submissionUnknownCount: submissionUnknown,
    skipReasons: job.skipReasons || {},
  };
  if (isTerminalNotificationJobStatus(job.status)) {
    delivery.deliveryCompletedAtMs = Number(job.completedAtMs || nowMs);
  }
  return delivery;
};
const isOlderProjection = (current, patch) => {
  const previous = Number(current.deliverySequence || 0);
  const next = Number(patch.deliverySequence || 0);
  if (next !== previous) return next < previous;
  const rank = statusRank(projectedStatus(patch)) - statusRank(projectedStatus(current));
  if (rank !== 0) return rank < 0;
  return Boolean(current.deliveryJobId || current.notificationDeliveryJobId)
    && projectionTime(current) > projectionTime(patch);
};

const guardedDeliveryMerge = (ref, jobId, patch, noticeId = null) => ref.transaction((current) => {
  if (!current) return current;
  if (noticeId && current.noticeId !== noticeId) return current;
  if (current.deliveryJobId && current.deliveryJobId !== jobId) return current;
  if (current.notificationDeliveryJobId && current.notificationDeliveryJobId !== jobId) return current;
  if (isOlderProjection(current, patch)) return current;
  const completedAtMs = current.deliveryCompletedAtMs && patch.deliveryCompletedAtMs
    ? Math.min(Number(current.deliveryCompletedAtMs), Number(patch.deliveryCompletedAtMs))
    : (current.deliveryCompletedAtMs || patch.deliveryCompletedAtMs);
  return { ...current, ...patch, ...(completedAtMs ? { deliveryCompletedAtMs: completedAtMs } : {}) };
});
const syncBroadcastStatus = (db, job, delivery, _nowMs) => guardedDeliveryMerge(db.ref(`broadcasts/${job.tourId}/${job.navigation.messageId}`), job.jobId, delivery);
const syncMarketingStatus = (db, job, delivery, nowMs) => Promise.all([guardedDeliveryMerge(db.ref(`category_broadcasts/${job.categoryKey}/${job.navigation.broadcastId}`), job.jobId, delivery), guardedDeliveryMerge(db.ref(`marketing_notification_details/${job.navigation.broadcastId}`), job.jobId, { deliveryJobId: job.jobId, deliverySequence: delivery.deliverySequence, deliveryStatus: job.status, deliveryUpdatedAtMs: nowMs, updatedAtMs: nowMs })]);
const syncPackStatus = (db, job, delivery, nowMs) => guardedDeliveryMerge(db.ref(`driver_tour_pack_changes/${job.departureKey}/latest`), job.jobId, {
      deliverySequence: delivery.deliverySequence,
      notificationStatus: job.status,
      notificationRecipientCount: delivery.recipientCount,
      notificationTicketAcceptedCount: delivery.ticketAcceptedCount,
      notificationReceiptPendingCount: delivery.receiptPendingCount,
      notificationProviderAcceptedCount: delivery.providerAcceptedCount,
      notificationSuccessCount: delivery.successCount,
      notificationRejectedCount: delivery.rejectedCount,
      notificationErrorCount: delivery.errorCount,
      notificationSubmissionUnknownCount: delivery.submissionUnknownCount,
      notificationSkipReasons: delivery.skipReasons,
      notificationUpdatedAtMs: nowMs,
      deliveryJobId: job.jobId,
    }, job.navigation?.noticeId);
const buildSafetyDeliveryUpdate = (job, delivery, nowMs) => ({
      deliverySequence: delivery.deliverySequence,
      notificationDeliveryStatus: job.status,
      notificationDeliveryJobId: job.jobId,
      notificationRecipientCount: delivery.recipientCount,
      notificationTicketAcceptedCount: delivery.ticketAcceptedCount,
      notificationReceiptPendingCount: delivery.receiptPendingCount,
      notificationProviderAcceptedCount: delivery.providerAcceptedCount,
      notificationSuccessCount: delivery.successCount,
      notificationRejectedCount: delivery.rejectedCount,
      notificationErrorCount: delivery.errorCount,
      notificationSubmissionUnknownCount: delivery.submissionUnknownCount,
      notificationSkipReasons: delivery.skipReasons,
      notificationUpdatedAtMs: nowMs,
    });
const syncSafetyStatus = async (db, job, delivery, nowMs) => {
  const update = buildSafetyDeliveryUpdate(job, delivery, nowMs);
  await Promise.all([
    guardedDeliveryMerge(db.ref(`tours/${job.tourId}/safetyAlerts/${job.eventId}`), job.jobId, update),
    ...(job.sourceType === 'critical_safety_event'
      ? [guardedDeliveryMerge(db.ref(`globalSafetyAlerts/${job.eventId}`), job.jobId, update)]
      : []),
    ...(job.senderAuthUid
      ? [guardedDeliveryMerge(db.ref(`logs/${job.senderAuthUid}/safety/${job.eventId}`), job.jobId, update)]
      : []),
  ]);
};
const syncers = {
  tour_announcement: (db, job, delivery, nowMs) => (job.tourId && job.navigation?.messageId ? syncBroadcastStatus(db, job, delivery, nowMs) : null),
  future_tour_category_broadcast: (db, job, delivery, nowMs) => (job.categoryKey && job.navigation?.broadcastId ? syncMarketingStatus(db, job, delivery, nowMs) : null),
  driver_tour_pack_revision: (db, job, delivery, nowMs) => (job.departureKey ? syncPackStatus(db, job, delivery, nowMs) : null),
  safety_event: (db, job, delivery, nowMs) => (job.tourId && job.eventId ? syncSafetyStatus(db, job, delivery, nowMs) : null),
  critical_safety_event: (db, job, delivery, nowMs) => (job.tourId && job.eventId ? syncSafetyStatus(db, job, delivery, nowMs) : null),
};
/** @param {any} db @param {any} job @param {number} nowMs */
const syncNotificationSourceStatus = async (db, job, nowMs = Date.now()) => {
  if (!job?.jobId || !job?.status) return;
  const delivery = buildDelivery(job, nowMs);
  const sync = syncers[job.sourceType];
  if (sync) return sync(db, job, delivery, nowMs);
};

module.exports = { syncNotificationSourceStatus };
