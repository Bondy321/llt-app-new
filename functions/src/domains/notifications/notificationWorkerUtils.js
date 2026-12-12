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

module.exports = { mapWithConcurrency, resolveFanoutStatus };
