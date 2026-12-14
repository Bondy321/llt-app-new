'use strict';

// @ts-check

/** @param {any[]} items @param {number} concurrency @param {(item: any) => Promise<any>} callback */
const mapWithConcurrency = async (items, concurrency, callback) => {
  const results = new Array(items.length); let nextIndex = 0; let failed = false; let failure;
  const worker = async () => {
    while (!failed && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try { results[index] = await callback(items[index]); } catch (error) {
        if (!failed) { failed = true; failure = error; }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failed) throw failure;
  return results;
};

// A slow audience can still be enumerating when its first receipts arrive.
// Use the same final state here and when receipt/retry workers reconcile.
const resolveFanoutStatus = (counts) => {
  if (Number(counts.retrying || 0) > 0) return 'retrying';
  if (Number(counts.receiptPending || 0) > 0) return 'receipt_pending';
  const accepted = Number(counts.receiptAccepted || 0);
  const rejected = Number(counts.receiptRejected || 0);
  const ticketRejected = Number(counts.ticketRejected || 0);
  // An accepted ticket with no conclusive receipt is still an unknown outcome.
  if (Number(counts.submissionUnknown || 0) > 0) return accepted + rejected + ticketRejected > 0 ? 'partial' : 'submission_unknown';
  if (accepted > 0) return rejected + ticketRejected > 0 ? 'partial' : 'provider_accepted';
  if (rejected > 0) return 'provider_rejected';
  if (ticketRejected > 0) return 'ticket_rejected';
  return Number(counts.eligible || 0) === 0 ? 'no_recipients' : 'ticket_rejected';
};

// Expo documents a 4 KiB payload ceiling. Keep headroom for provider-added
// envelope fields that are not represented by the SDK message object.
const MAX_EXPO_PAYLOAD_BYTES = 3800;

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

module.exports = { MAX_EXPO_PAYLOAD_BYTES, buildExpoPushMessage, mapWithConcurrency, resolveFanoutStatus };
