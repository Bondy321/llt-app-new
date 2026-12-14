'use strict';

const administration = require('./domains/administration/administrationFunctions');
const { mutateTour } = require('./domains/administration/tourMutationFunction');
const { manageItineraryRelease } = require('./domains/administration/itineraryReviewFunction');
const adminDashboard = require('./domains/admin-dashboard/dashboardProjectionFunctions');
const coachTracking = require('./domains/admin-dashboard/coachTrackingFunctions');
const accountDeletion = require('./domains/account-deletion/accountDeletionFunctions');
const sessions = require('./domains/app-sessions/sessionFunctions');
const roleTransitionClaims = require('./domains/app-sessions/roleTransitionClaimFunctions');
const assignment = require('./domains/driver-assignment/driverAssignmentFunction');
const staffEnrolment = require('./domains/driver-auth/staffEnrolmentFunctions');
const driverAuth = require('./domains/driver-auth/driverLoginFunction');
const driverDevicePolicy = require('./domains/driver-auth/driverDevicePolicyFunctions');
const driverTourPacks = require('./domains/driver-tour-packs/ingestionFunction');
const liveState = require('./domains/live-state/liveStateFunctions');
const liveStateRollout = require('./domains/live-state/liveStateRolloutFunctions');
const driverLocationPickup = require('./domains/live-state/driverLocationPickupFunctions');
const driverTrackingStop = require('./domains/live-state/driverTrackingStopFunctions');
const scheduledCleanup = require('./domains/maintenance/scheduledCleanupFunctions');
const tourIndexes = require('./domains/maintenance/tourIndexFunctions');
const manifests = require('./domains/manifests/manifestFunction');
const groupMedia = require('./domains/media/groupMediaFunctions');
const photoVariants = require('./domains/media/photoVariantFunction');
const privateMedia = require('./domains/media/privateMediaFunctions');
const mediaUploadCleanup = require('./domains/media/mediaUploadCleanup');
const broadcasts = require('./domains/notifications/broadcastFunctions');
const chatNotifications = require('./domains/notifications/chatNotificationFunctions');
const driverTourPackNotifications = require('./domains/notifications/driverTourPackNotificationFunction');
const itineraryNotifications = require('./domains/notifications/itineraryNotificationFunction');
const notificationReads = require('./domains/notifications/notificationReadFunctions');
const notificationWorker = require('./domains/notifications/notificationWorker');
const notificationReceipts = require('./domains/notifications/notificationReceipts');
const notificationDevices = require('./domains/notifications/notificationDeviceFunctions');
const notificationAdmin = require('./domains/notifications/notificationAdminFunctions');
const notificationMarketingAudience = require('./domains/notifications/notificationMarketingAudienceProjection');
const safetyNotifications = require('./domains/notifications/safetyNotificationFunction');
const passengerTripDomain = require('./domains/passenger-trip/public');
const passengerTrip = passengerTripDomain.createPassengerTripSignalFunctions({
  reconcileItinerary: itineraryNotifications.reconcileItineraryPublication,
});
const passengerAuth = require('./domains/passenger-auth/passengerLoginFunction');
const safety = require('./domains/safety/safetyFunction');
const testableRegistry = require('./testableRegistry');

module.exports = {
  staffDeviceEnrolment: staffEnrolment.staffDeviceEnrolment,
  getPassengerTripSnapshot: passengerTripDomain.getPassengerTripSnapshot,
  projectPassengerTripBooking: passengerTrip.projectPassengerTripBooking,
  projectPassengerTripItinerary: passengerTrip.projectPassengerTripItinerary,
  projectPassengerTripTourName: passengerTrip.projectPassengerTripTourName,
  projectPassengerTripTourTourCode: passengerTrip.projectPassengerTripTourTourCode,
  projectPassengerTripTourDestination: passengerTrip.projectPassengerTripTourDestination,
  projectPassengerTripTourStartDate: passengerTrip.projectPassengerTripTourStartDate,
  projectPassengerTripTourEndDate: passengerTrip.projectPassengerTripTourEndDate,
  projectPassengerTripTourDuration: passengerTrip.projectPassengerTripTourDuration,
  projectPassengerTripTourActive: passengerTrip.projectPassengerTripTourActive,
  projectPassengerTripTourCurrentParticipants: passengerTrip.projectPassengerTripTourCurrentParticipants,
  projectPassengerTripTourMaxParticipants: passengerTrip.projectPassengerTripTourMaxParticipants,
  projectPassengerTripTourDriverName: passengerTrip.projectPassengerTripTourDriverName,
  projectPassengerTripTourDriverPhone: passengerTrip.projectPassengerTripTourDriverPhone,
  projectPassengerTripTourAssignmentRevision: passengerTrip.projectPassengerTripTourAssignmentRevision,
  __testables: testableRegistry,
  getAccountDeletionStatus: accountDeletion.getAccountDeletionStatus,
  projectDashboardDriver: adminDashboard.projectDashboardDriver,
  projectDashboardManifestAssignment: adminDashboard.projectDashboardManifestAssignment,
  projectDashboardManifestAssignmentCode: adminDashboard.projectDashboardManifestAssignmentCode,
  projectDashboardManifestBooking: adminDashboard.projectDashboardManifestBooking,
  projectDashboardParticipant: adminDashboard.projectDashboardParticipant,
  projectDashboardRecentBroadcast: adminDashboard.projectDashboardRecentBroadcast,
  projectDashboardSafetyAttention: adminDashboard.projectDashboardSafetyAttention,
  projectDashboardTourActive: adminDashboard.projectDashboardTourActive,
  projectDashboardTourAssignmentRevision: adminDashboard.projectDashboardTourAssignmentRevision,
  projectDashboardTourBookedCount: adminDashboard.projectDashboardTourBookedCount,
  projectDashboardTourCapacity: adminDashboard.projectDashboardTourCapacity,
  projectDashboardTourCode: adminDashboard.projectDashboardTourCode,
  projectDashboardTourCreated: adminDashboard.projectDashboardTourCreated,
  projectDashboardTourDeleted: adminDashboard.projectDashboardTourDeleted,
  projectDashboardTourDriverName: adminDashboard.projectDashboardTourDriverName,
  projectDashboardTourEndIndex: adminDashboard.projectDashboardTourEndIndex,
  projectDashboardTourName: adminDashboard.projectDashboardTourName,
  projectDashboardTourManifestCount: adminDashboard.projectDashboardTourManifestCount,
  projectDashboardTourManualCount: adminDashboard.projectDashboardTourManualCount,
  projectDashboardTourPassengerScalar: adminDashboard.projectDashboardTourPassengerScalar,
  projectDashboardTourSold: adminDashboard.projectDashboardTourSold,
  projectDashboardTourStartDate: adminDashboard.projectDashboardTourStartDate,
  projectDashboardTourStartIndex: adminDashboard.projectDashboardTourStartIndex,
  refreshDashboardTimeWindows: adminDashboard.refreshDashboardTimeWindowsScheduled,
  projectCoachTrackingDriverCurrentTour: coachTracking.projectCoachTrackingDriverCurrentTour,
  projectCoachTrackingDriverName: coachTracking.projectCoachTrackingDriverName,
  projectCoachTrackingLocation: coachTracking.projectCoachTrackingLocation,
  projectCoachTrackingTourActive: coachTracking.projectCoachTrackingTourActive,
  projectCoachTrackingTourCode: coachTracking.projectCoachTrackingTourCode,
  projectCoachTrackingTourEndIndex: coachTracking.projectCoachTrackingTourEndIndex,
  projectCoachTrackingTourName: coachTracking.projectCoachTrackingTourName,
  projectCoachTrackingTourStartIndex: coachTracking.projectCoachTrackingTourStartIndex,
  projectNotificationMarketingAudienceConsent: notificationMarketingAudience.projectNotificationMarketingAudienceOnConsentWrite,
  projectNotificationMarketingAudience: notificationMarketingAudience.projectNotificationMarketingAudienceOnDeviceWrite,
  processAccountDeletionJobs: accountDeletion.processAccountDeletionJobs,
  requestAccountDeletion: accountDeletion.requestAccountDeletion,
  retryAccountDeletion: accountDeletion.retryAccountDeletion,
  assignDriverToTour: assignment.assignDriverToTour,
  cleanupExpiredAppSessions: scheduledCleanup.cleanupExpiredAppSessions,
  cleanupExpiredChatStatusSessions: liveState.cleanupExpiredChatStatusSessions,
  cleanupExpiredDriverLocations: scheduledCleanup.cleanupExpiredDriverLocations,
  cleanupExpiredDriverTourPacks: scheduledCleanup.cleanupExpiredDriverTourPacks,
  cleanupExpiredLoginRateLimits: scheduledCleanup.cleanupExpiredLoginRateLimits,
  cleanupPendingMediaUploads: mediaUploadCleanup.cleanupPendingMediaUploads,
  cleanupDriverLoginPolicySessions: driverDevicePolicy.cleanupDriverLoginPolicySessions,
  cleanupNotificationReadState: notificationReads.cleanupNotificationReadState,
  cleanupNotificationDeliveryData: notificationReceipts.cleanupNotificationDeliveryData,
  createGroupPhotoChatMessage: groupMedia.createGroupPhotoChatMessage,
  createManualPassengerBooking: administration.createManualPassengerBooking,
  mutateTour,
  manageItineraryRelease,
  deleteGroupPhoto: groupMedia.deleteGroupPhoto,
  deletePrivatePhoto: privateMedia.deletePrivatePhoto,
  deleteTourData: administration.deleteTourData,
  endAppSession: sessions.endAppSession,
  generatePhotoVariants: photoVariants.generatePhotoVariants,
  getTourManifest: manifests.getTourManifest,
  getMarketingNotificationDetail: notificationDevices.getMarketingNotificationDetail,
  getDriverLoginPolicy: driverDevicePolicy.getDriverLoginPolicy,
  getLiveStateRollout: liveStateRollout.getLiveStateRollout,
  getSafetyAlertDetail: notificationDevices.getSafetyAlertDetail,
  ingestDriverTourPacks: driverTourPacks.ingestDriverTourPacks,
  normalizeTourDateIndexes: tourIndexes.normalizeTourDateIndexes,
  normalizeTourEndDateIndex: tourIndexes.normalizeTourEndDateIndex,
  processBroadcastWrite: broadcasts.processBroadcastWrite,
  processCategoryBroadcastWrite: broadcasts.processCategoryBroadcastWrite,
  processNotificationDeliveryJob: notificationWorker.processNotificationDeliveryJob,
  processNotificationReceipts: notificationReceipts.processNotificationReceipts,
  projectChatPresenceSession: liveState.projectChatPresenceSession,
  projectChatTypingSession: liveState.projectChatTypingSession,
  projectDriverLocationPickup: liveState.projectDriverLocationPickup,
  projectDriverLocationSession: liveState.projectDriverLocationSession,
  projectDriverTrackingSession: liveState.projectDriverTrackingSession,
  processNotificationReadMigrationRequest: notificationReads.processNotificationReadMigrationRequest,
  projectDriverTourPackActionState: tourIndexes.projectDriverTourPackActionState,
  removeReportedPhoto: administration.removeReportedPhoto,
  recoverNotificationDeliveryJobs: notificationWorker.recoverNotificationDeliveryJobs,
  requeueNotificationJob: notificationAdmin.requeueNotificationJob,
  resolveGroupPhotoMedia: groupMedia.resolveGroupPhotoMedia,
  resolvePrivatePhotoMedia: privateMedia.resolvePrivatePhotoMedia,
  revokeAppSession: sessions.revokeAppSession,
  reconcilePassengerRoleClaims: roleTransitionClaims.reconcilePassengerRoleClaims,
  sendChatNotification: chatNotifications.sendChatNotification,
  sendDriverTourPackChangeNotification: driverTourPackNotifications.sendDriverTourPackChangeNotification,
  sendInternalChatNotification: chatNotifications.sendInternalChatNotification,
  sendItineraryNotification: itineraryNotifications.sendItineraryNotification,
  reconcileItineraryDecision: itineraryNotifications.reconcileItineraryDecision,
  reconcileItinerarySource: itineraryNotifications.reconcileItinerarySource,
  reconcileItineraryMetadata: itineraryNotifications.reconcileItineraryMetadata,
  reconcileItineraryNotes: itineraryNotifications.reconcileItineraryNotes,
  reconcileItineraryLifecycle: itineraryNotifications.reconcileItineraryLifecycle,
  reconcileItineraryDate: itineraryNotifications.reconcileItineraryDate,
  reconcileItineraryRoster: itineraryNotifications.reconcileItineraryRoster,
  releasePassengerItineraries: itineraryNotifications.releasePassengerItineraries,
  sendSafetyAlertNotification: safetyNotifications.sendSafetyAlertNotification,
  setDriverLoginPolicy: driverDevicePolicy.setDriverLoginPolicy,
  setLiveStateRollout: liveStateRollout.setLiveStateRollout,
  submitSafetyReport: safety.submitSafetyReport,
  createServerTestNotification: notificationAdmin.createServerTestNotification,
  previewNotificationAudience: notificationAdmin.previewNotificationAudience,
  updateNotificationDeviceRegistration: notificationDevices.updateNotificationDeviceRegistration,
  updateDriverLocationPickup: driverLocationPickup.updateDriverLocationPickup,
  stopDriverTrackingSession: driverTrackingStop.stopDriverTrackingSession,
  uploadGroupPhoto: groupMedia.uploadGroupPhoto,
  uploadPrivatePhoto: privateMedia.uploadPrivatePhoto,
  verifyDriverLogin: driverAuth.verifyDriverLogin,
  verifyPassengerLogin: passengerAuth.verifyPassengerLogin,
};
