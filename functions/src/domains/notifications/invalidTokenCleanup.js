'use strict';

// @ts-check

const { log } = require('../../infrastructure/logging/safeLogger');
const { removeInvalidToken } = require('./notificationPolicy');
const { hashPushToken } = require('./notificationAudiencePage');
const { removeMarketingAudienceForRevision } = require('./notificationMarketingAudience');
const { transactExistingRecord } = require('../../infrastructure/database/existingRecordTransaction');

// A transaction callback may run more than once. Only the server-accepted
// revision can authorise marketing cleanup, never an abandoned proposal.
const compareAndClearTokenByHash = async (db, attempt, reason, nowMs) => {
  const uid = attempt.installationUid || attempt.recipientUid;
  if (!uid || !attempt.tokenHash) return false;
  const invalidated = await transactExistingRecord(db.ref(`notification_devices/${uid}`), device => {
    if (device.tokenHash !== attempt.tokenHash) return undefined;
    if (attempt.requestStartedAtMs && device.updatedAtMs > attempt.requestStartedAtMs) return undefined;
    return {
      ...device, pushToken: null, tokenHash: null, status: 'invalid', invalidReason: reason,
      operationalEligible: false, operationalTourId: null, operationalSessionId: null,
      operationalSessionRevision: null, marketingEligible: false,
      registrationRevision: Number(device.registrationRevision || 0) + 1, updatedAtMs: nowMs,
    };
  });
  if (invalidated.applied) {
    await removeMarketingAudienceForRevision({
      db, authUid: uid, registrationRevision: invalidated.snapshot.val().registrationRevision,
    });
  }
  const legacy = await transactExistingRecord(db.ref(`users/${uid}`), profile => {
    const token = String(profile.pushToken || '').trim();
    if (!token || hashPushToken(token) !== attempt.tokenHash) return undefined;
    return { ...profile, pushToken: null, pushTokenStatus: 'INVALID', pushTokenInvalidReason: reason,
      pushTokenUpdatedAt: new Date(nowMs).toISOString() };
  });
  return invalidated.applied || legacy.applied;
};

/** @type {(...args: any[]) => Promise<{ attempted: number, failed: number }>} */
const cleanupInvalidTokens = async (invalidTokens = [], remover = removeInvalidToken) => {
  if (!Array.isArray(invalidTokens) || invalidTokens.length === 0) {
    return { attempted: 0, failed: 0 };
  }
  const results = await Promise.allSettled(invalidTokens.map(({ userId, token, reason }) => (
    remover(userId, token, reason ? { reason } : undefined)
  )));
  const failed = results.filter((result) => result.status === 'rejected');
  if (failed.length > 0) {
    log.error('Invalid push token cleanup completed with failures', {
      attempted: results.length,
      failed: failed.length,
    });
  }
  return { attempted: results.length, failed: failed.length };
};

module.exports = { cleanupInvalidTokens, compareAndClearTokenByHash };
