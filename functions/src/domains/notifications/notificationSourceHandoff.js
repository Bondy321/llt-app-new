'use strict';

// @ts-check

/**
 * Durable three-stage producer handoff. A retry repeats idempotent source writes,
 * deterministic enqueue, and status publication in that order.
 * @param {{persistSource: Function, enqueue: Function, publishStatus: Function}} input
 */
const runNotificationSourceHandoff = async ({ persistSource, enqueue, publishStatus }) => {
  await persistSource();
  const result = await enqueue();
  await publishStatus(result);
  return result;
};

// CloudEvent time belongs to the original RTDB write. Redelivery must not
// grant another full TTL or move an older update to the front of the inbox.
const sourceTimeMs = (event, fallbackMs, nowMs = Date.now()) => {
  const timestamp = Date.parse(event?.time || '');
  const fallback = Number.isSafeInteger(fallbackMs) && fallbackMs > 0 ? fallbackMs : nowMs;
  return Math.min(nowMs, Number.isFinite(timestamp) && timestamp > 0 ? timestamp : fallback);
};

module.exports = { runNotificationSourceHandoff, sourceTimeMs };
