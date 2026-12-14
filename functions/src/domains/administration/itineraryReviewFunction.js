'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { authorizeAdminMutation } = require('./administrationFunctions');
const { manageReview } = require('./itineraryReview');
const { log } = require('../../infrastructure/logging/safeLogger');

const manageItineraryRelease = onRequest({
  region: 'europe-west1', maxInstances: 5, timeoutSeconds: 60, memory: '512MiB',
}, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const access = await authorizeAdminMutation({ req, res });
  if (!access.allowed) return access.response;
  try {
    const result = await manageReview({ db: access.db, authUid: access.authUid, body: req.body });
    if (req.body.action === 'review') {
      log.info('Itinerary review committed', { tourId: req.body.tourId, mode: req.body.mode, authUid: access.authUid });
    }
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    const reason = error?.code;
    if (['ITINERARY_CHANGED', 'ITINERARY_NOT_READY', 'INVALID_INPUT'].includes(reason)) {
      return res.status(reason === 'INVALID_INPUT' ? 400 : 409).json({ success: false, reason });
    }
    log.error('Itinerary review failed', error);
    return res.status(500).json({ success: false, reason: 'INTERNAL_ERROR' });
  }
});

module.exports = { manageItineraryRelease };
