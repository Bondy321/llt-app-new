'use strict';

// @ts-check

const { admin } = require('../../bootstrap/firebaseAdmin');
const { isValidFirebaseKey } = require('../database/firebaseKey');
const { log } = require('../logging/safeLogger');
const { getBearerToken } = require('./requestBoundary');
const { verifyHttpAppCheck } = require('./httpAppCheck');
const { isHostedAdminOrigin } = require('../http/adminCors');

// Only handlers that serve operations staff pass the server-owned allowlist
// verifier. A browser origin or a client-supplied role never grants access.
/** @param {any} claims */
const isVerifiedPortalSignIn = claims => claims.email_verified === true
  && claims.firebase?.sign_in_provider === 'password'
  && claims.firebase?.sign_in_second_factor === 'totp';

/** @param {any} req */
const isPortalRequest = req => isHostedAdminOrigin(req.headers?.origin)
  && req.headers?.['x-firebase-appcheck'] === undefined;

/** @param {any} req @param {{ adminAccess?: (input: any) => Promise<boolean> }} [options] */
const verifyRequestAuthUid = async (req, { adminAccess } = {}) => {
  const token = getBearerToken(req);
  if (!token) return { success: false, reason: 'AUTH_TOKEN_MISSING' };
  const portal = Boolean(adminAccess) && isPortalRequest(req);
  if (!portal && !(await verifyHttpAppCheck(req))) {
    return { success: false, reason: 'APP_CHECK_REQUIRED' };
  }
  try {
    // Signature/expiry alone do not reject an administratively disabled or
    // revoked Firebase identity. Privileged HTTP routes share this boundary.
    const decoded = await admin.auth().verifyIdToken(token, true);
    const uid = typeof decoded?.uid === 'string' ? decoded.uid.trim() : '';
    if (!uid || !isValidFirebaseKey(uid)) return { success: false, reason: 'AUTH_UID_INVALID' };
    if (portal) {
      if (!adminAccess || !isVerifiedPortalSignIn(decoded)
        || !(await adminAccess({ authUid: uid, claims: decoded, requireSecondFactor: true }))) {
        return { success: false, reason: 'ADMIN_MFA_REQUIRED' };
      }
      return { success: true, uid, claims: decoded, portalOnly: true };
    }
    return { success: true, uid, claims: decoded, portalOnly: false };
  } catch (error) {
    const details = /** @type {{ code?: unknown, message?: unknown }} */ (error || {});
    log.warn('Request auth token verification failed', {
      reason: details.code || 'AUTH_TOKEN_INVALID',
      error: details.message || String(error),
    });
    return { success: false, reason: 'AUTH_TOKEN_INVALID' };
  }
};

module.exports = { getBearerToken, verifyRequestAuthUid };
