'use strict';

import { DELIVERY_STATUS_META } from '../../../utils/notificationDeliveryStatus';
import { toEpochMsStrict } from '../../../utils/dateUtils';
import { getTourNotificationCategoryLabel } from '../../../utils/notificationCategories';

const MAX_BROADCAST_LENGTH = 2000;
const IDEAL_MAX_LENGTH = 240;
const EMPTY_BROADCAST_HISTORY = Object.freeze([]);


const SKIP_REASON_LABELS = {
  no_token: 'no token',
  permission_denied: 'permission denied',
  permission_blocked: 'permission blocked',
  permission_unavailable: 'permission unavailable',
  inactive_token: 'inactive token',
  invalid_token: 'invalid token',
  opted_out: 'opted out',
  inactive_operational_session: 'inactive session',
  wrong_tour: 'wrong tour',
  duplicate_token: 'duplicate token',
  sender_excluded: 'sender excluded',
  expired_job: 'expired job',
  device_deleted: 'device removed',
  stale_audience_index: 'outdated tour assignment',
  stale_marketing_index: 'outdated subscription',
};

const messageTemplates = [
  { value: 'arriving', label: 'Bus Arriving', message: 'The bus is arriving in 5 minutes. Please make your way to the pickup point.' },
  { value: 'delayed', label: 'Delay Notice', message: 'We apologize for the delay. The bus will arrive in approximately 15 minutes.' },
  { value: 'departed', label: 'Departed', message: 'The tour has now departed. Thank you for joining us today!' },
  { value: 'weather', label: 'Weather Update', message: 'Due to weather conditions, please dress appropriately for outdoor activities.' },
  { value: 'reminder', label: 'General Reminder', message: 'This is a reminder for all passengers on this tour.' },
  { value: 'custom', label: 'Custom Message', message: '' },
];

const normalizeTourIdForPath = (value) => {
  if (typeof value !== 'string') return '';
  return value.trim();
};

const isValidFirebaseKeySegment = (value) => {
  return typeof value === 'string' && value.length > 0 && !/[./$#[\]]/.test(value);
};

function normalizeBroadcastTimestamp(timestamp) {
  return toEpochMsStrict(timestamp);
}

function normalizeBroadcastMessage(targetId, broadcastId, payload = {}, targetType = 'tour') {
  const message = typeof payload.message === 'string' ? payload.message : '';
  const normalizedTimestamp = normalizeBroadcastTimestamp(payload.createdAtMs);
  const categoryKey = payload.categoryKey || targetId;
  const targetLabel = targetType === 'category'
    ? payload.categoryLabel || getTourNotificationCategoryLabel(categoryKey)
    : targetId;

  return {
    id: broadcastId,
    tourId: targetType === 'tour' ? targetId : null,
    categoryKey: targetType === 'category' ? categoryKey : null,
    categoryLabel: targetType === 'category' ? targetLabel : null,
    targetType,
    targetLabel,
    message,
    timestamp: normalizedTimestamp ?? payload.createdAtMs ?? null,
    timestampMs: normalizedTimestamp,
    createdByUid: payload.createdByUid || null,
    source: payload.source || null,
    deliveryStatus: payload.deliveryStatus || 'queued',
    recipientCount: Number.isFinite(Number(payload.recipientCount)) ? Number(payload.recipientCount) : null,
    ticketAcceptedCount: Number.isFinite(payload.ticketAcceptedCount) ? payload.ticketAcceptedCount : null,
    providerAcceptedCount: Number.isFinite(payload.providerAcceptedCount) ? payload.providerAcceptedCount : null,
    receiptPendingCount: Number.isFinite(payload.receiptPendingCount) ? payload.receiptPendingCount : null,
    successCount: Number.isFinite(Number(payload.successCount)) ? Number(payload.successCount) : null,
    errorCount: Number.isFinite(Number(payload.errorCount)) ? Number(payload.errorCount) : null,
    submissionUnknownCount: Number.isFinite(Number(payload.submissionUnknownCount)) ? Number(payload.submissionUnknownCount) : null,
    deliveryJobId: typeof payload.deliveryJobId === 'string' ? payload.deliveryJobId : null,
    skipReasons: payload.skipReasons && typeof payload.skipReasons === 'object' ? payload.skipReasons : {},
    lastErrorCode: typeof payload.deliveryErrorCode === 'string' ? payload.deliveryErrorCode : null,
  };
}

const presentSkipReasons = (skipReasons = {}) => Object.entries(skipReasons)
  .filter(([, count]) => Number(count) > 0)
  .slice(0, 4)
  .map(([reason, count]) => `${Number(count)} ${SKIP_REASON_LABELS[reason] || 'skipped'}`)
  .join(', ');

const isBroadcastJobRequeueable = (job) => Boolean(job?.jobId
  && Number(job?.counts?.submissionUnknown || 0) === 0
  && ['ticket_rejected', 'provider_rejected', 'partial'].includes(job.status));

export const canConfirmBroadcast = ({ preview, targetKey, loading, error, nowMs = Date.now() }) => Boolean(
  !loading && !error && targetKey && preview?.targetKey === targetKey
  && preview.previewId && preview.complete === true && Number.isSafeInteger(preview.expiresAtMs)
  && preview.expiresAtMs > nowMs,
);

const getMessageTone = (message) => {
  const trimmed = message.trim();
  if (!trimmed) {
    return {
      label: 'Start drafting your announcement',
      color: 'gray',
      icon: 'info',
      helper: 'Templates are a good baseline for consistent communication.',
    };
  }

  if (trimmed.length < 24) {
    return {
      label: 'Too short for a clear update',
      color: 'yellow',
      icon: 'alert',
      helper: 'Add context such as place/time so passengers know what to do.',
    };
  }

  if (trimmed.length > IDEAL_MAX_LENGTH) {
    return {
      label: 'Long message: consider tightening',
      color: 'orange',
      icon: 'alert',
      helper: 'Push notifications perform best when concise and action-oriented.',
    };
  }

  return {
    label: 'Great length for push notifications',
    color: 'green',
    icon: 'check',
    helper: 'Clear and concise. Ready for passenger delivery.',
  };
};


export {
  DELIVERY_STATUS_META,
  EMPTY_BROADCAST_HISTORY,
  IDEAL_MAX_LENGTH,
  MAX_BROADCAST_LENGTH,
  getMessageTone,
  isValidFirebaseKeySegment,
  isBroadcastJobRequeueable,
  messageTemplates,
  normalizeBroadcastMessage,
  normalizeBroadcastTimestamp,
  presentSkipReasons,
  normalizeTourIdForPath,
};
