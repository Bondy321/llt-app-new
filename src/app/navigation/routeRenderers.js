'use strict';

import LoginScreen from '../../../screens/LoginScreen';
import TourHomeScreen from '../../../screens/TourHomeScreen';
import PhotobookScreen from '../../../screens/PhotobookScreen';
import GroupPhotobookScreen from '../../../screens/GroupPhotobookScreen';
import ItineraryScreen from '../../../screens/ItineraryScreen';
import ChatScreen from '../../../screens/ChatScreen';
import MapScreen from '../../../screens/MapScreen';
import NotificationPreferencesScreen from '../../../screens/NotificationPreferencesScreen';
import AccountPrivacyScreen from '../../../screens/AccountPrivacyScreen';
import DriverHomeScreen from '../../../screens/DriverHomeScreen';
import PassengerManifestScreen from '../../../screens/PassengerManifestScreen';
import SafetySupportScreen from '../../../screens/SafetySupportScreen';
import DriverItineraryScreen from '../../../screens/DriverItineraryScreen';
import DriverTourPackScreen from '../../../screens/DriverTourPackScreen';
import MarketingNotificationDetailScreen from '../../../screens/MarketingNotificationDetailScreen';
import SafetyAlertDetailScreen from '../../../screens/SafetyAlertDetailScreen';
import { resolveAuthScopedUserId, toRealtimeKeySegment } from '../../../services/identityService';
import { resolveTourId } from '../../../services/tourIdentityService';

const commonScreenProps = (context) => ({ isConnected: context.isConnected, logger: context.logger });

const renderLogin = (context) => (
  <LoginScreen
    {...commonScreenProps(context)}
    onLoginSuccess={context.handleLoginSuccess}
    resolveOfflineLogin={context.resolveOfflineLogin}
    onManageFutureTourAlerts={() => context.navigateTo('NotificationPreferences', {
      audience: 'marketing',
      returnTo: 'Login',
    })}
  />
);

const renderDriverHome = (context) => (
  <DriverHomeScreen
    driverData={context.bookingData}
    locationSessionScope={context.offlineSessionScope}
    driverTracking={context.driverTracking}
    onLogout={context.handleLogout}
    onNavigate={context.navigateTo}
    onDriverAssignmentChange={context.handleDriverAssignmentChange}
    driverTourPackState={context.driverTourPackState}
    driverTourPackFeature={context.driverTourPackFeature}
  />
);

const renderDriverTourPack = (context) => {
  if (!context.driverTourPackFeature.enabled) return renderDriverHome(context);
  return (
    <DriverTourPackScreen
      packState={context.driverTourPackState}
      actionState={context.driverTourPackActions}
      isConnected={context.isConnected}
      tourData={context.tourData}
      driverData={context.bookingData}
      onBack={() => context.navigateBack('DriverHome')}
      onNavigate={context.navigateTo}
    />
  );
};

const renderSafetySupport = (context) => (
  <SafetySupportScreen
    onBack={() => context.navigateBack(context.screenParams?.from || 'TourHome')}
    tourData={context.tourData}
    bookingData={context.bookingData}
    userId={context.user?.uid}
    principalId={context.canonicalIdentity?.principalId}
    offlineCacheOwnerId={context.bookingData?.id}
    mode={context.screenParams?.mode || 'passenger'}
    isConnected={context.isConnected}
  />
);

const renderPassengerManifest = (context) => (
  <PassengerManifestScreen
    driverTourPack={context.driverTourPackState?.pack || null}
    isConnected={context.isConnected}
    route={{
      params: {
        ...context.screenParams,
        actorPrincipalId: context.canonicalIdentity?.principalId,
        authUid: context.canonicalIdentity?.authUid,
        offlineCacheOwnerId: context.bookingData?.id,
        sessionGeneration: context.driverSessionGeneration,
      },
    }}
    navigation={{
      navigate: context.navigateTo,
      goBack: () => context.navigateBack(context.screenParams?.from || 'DriverHome'),
    }}
  />
);

const renderTourHome = (context) => (
  <TourHomeScreen
    {...commonScreenProps(context)}
    tourCode={context.tourCode}
    tourData={context.tourData}
    bookingData={context.bookingData}
    passengerTrip={context.passengerTrip}
    onNavigate={context.navigateTo}
    onLogout={context.handleLogout}
  />
);

const renderPhotobook = (context) => (
  <PhotobookScreen
    {...commonScreenProps(context)}
    onBack={() => context.navigateBack('TourHome')}
    onViewerVisibilityChange={context.handleViewerVisibilityChange}
    tourId={context.tourData?.id}
    privatePhotoOwnerId={context.canonicalIdentity?.principalId}
    stablePassengerId={context.canonicalIdentity?.stablePassengerId || null}
    canonicalIdentity={context.canonicalIdentity}
  />
);

const renderGroupPhotobook = (context) => (
  <GroupPhotobookScreen
    {...commonScreenProps(context)}
    onBack={() => context.navigateBack('TourHome')}
    onViewerVisibilityChange={context.handleViewerVisibilityChange}
    userId={context.canonicalIdentity?.principalId}
    tourId={context.tourData?.id}
    userName={context.bookingData?.passengerNames?.[0] || 'Tour Member'}
    canonicalIdentity={context.canonicalIdentity}
  />
);

const renderItinerary = (context) => {
  const isDriver = context.canonicalIdentity?.principalType
    ? context.canonicalIdentity.principalType === 'driver'
    : context.isDriverSession === true || context.bookingData?.id?.startsWith('D-');
  return (
    <ItineraryScreen
      {...commonScreenProps(context)}
      onBack={() => context.navigateBack(isDriver ? 'DriverHome' : 'TourHome')}
      onBooking={() => context.navigateTo('TourHome', {}, { reset: true })}
      tourId={context.screenParams.tourId || context.tourData?.id}
      tourName={context.tourData?.name}
      startDate={context.tourData?.startDate}
      isDriver={isDriver}
      passengerTrip={isDriver ? null : context.passengerTrip}
      offlineCacheOwnerId={context.bookingData?.id}
    />
  );
};

const renderDriverItinerary = (context) => (
  <DriverItineraryScreen
    {...commonScreenProps(context)}
    onBack={() => context.navigateBack('DriverHome')}
    tourId={context.screenParams.tourId || context.tourData?.id}
    tourName={context.tourData?.name}
    offlineCacheOwnerId={context.bookingData?.id}
  />
);

const renderChat = (context) => {
  const chatTourId = resolveTourId(context.screenParams.tourId, context.tourData?.id, context.tourData?.tourCode);
  // A notification may switch between team and group chat without leaving
  // Chat. Keep compose text, replies, images and message state in one thread.
  const threadKey = JSON.stringify([context.appSession?.sessionId, context.canonicalIdentity?.principalId,
    context.canonicalIdentity?.authUid, chatTourId, context.screenParams.internalDriverChat === true]);
  const isDriver = context.screenParams.isDriver
    || (context.bookingData?.id && context.bookingData.id.startsWith('D-'));
  const effectiveBookingData = isDriver
    ? { isDriver: true, passengerNames: [context.bookingData?.name || context.screenParams.driverName || 'Driver'] }
    : { ...(context.bookingData || {}) };
  return (
    <ChatScreen
      key={threadKey}
      {...commonScreenProps(context)}
      onBack={() => context.navigateBack(isDriver ? 'DriverHome' : 'TourHome')}
      tourId={chatTourId}
      bookingData={effectiveBookingData}
      tourData={context.tourData || { name: 'Tour Chat' }}
      internalDriverChat={context.screenParams.internalDriverChat === true}
      initialMessageId={context.screenParams.messageId || null}
      identityBinding={context.identityBinding}
      canonicalIdentity={context.canonicalIdentity}
      offlineSessionScope={context.offlineSessionScope}
    />
  );
};

const renderMap = (context) => {
  const returnTarget = context.screenParams?.from
    || (context.isDriverSession ? 'DriverHome' : 'TourHome');
  return (
    <MapScreen
      {...commonScreenProps(context)}
      onBack={() => context.navigateBack(returnTarget)}
      tourId={resolveTourId(context.screenParams.tourId, context.tourData?.id, context.tourData?.tourCode)}
      tourData={context.tourData}
      bookingData={context.bookingData}
    />
  );
};

const renderNotificationPreferences = (context) => {
  const returnTarget = context.screenParams?.returnTo
    || (context.isDriverSession ? 'DriverHome' : (context.bookingData ? 'TourHome' : 'Login'));
  const userId = resolveAuthScopedUserId({ canonicalIdentity: context.canonicalIdentity, authUser: context.user });
  return (
    <NotificationPreferencesScreen
      appSession={context.appSession}
      passengerTrip={context.passengerTrip}
      onBack={() => context.navigateBack(returnTarget, { from: 'NotificationPreferences' })}
      userId={userId}
      isOnboarding={context.screenParams?.isOnboarding === true}
      audience={context.screenParams?.audience || (context.isDriverSession ? 'driver' : context.bookingData ? 'passenger' : 'marketing')}
      returnTo={returnTarget}
      onComplete={context.handleNotificationOnboardingComplete}
      tourId={context.tourData?.id}
      cacheOwnerId={toRealtimeKeySegment(context.canonicalIdentity?.principalId) || userId}
      initialMarketingCategoryKey={context.screenParams?.categoryKey || null}
      onNavigate={context.navigateTo}
    />
  );
};

const renderMarketingNotificationDetail = (context) => (
  <MarketingNotificationDetailScreen
    broadcastId={context.screenParams?.broadcastId}
    categoryKey={context.screenParams?.categoryKey}
    onBack={() => context.navigateBack('Login')}
  />
);

const renderSafetyAlertDetail = (context) => (
  <SafetyAlertDetailScreen
    tourId={context.screenParams?.tourId || context.tourData?.id}
    eventId={context.screenParams?.eventId}
    onBack={() => context.navigateBack(
      context.screenParams?.from || (context.isDriverSession ? 'DriverHome' : 'Login'),
    )}
  />
);

const renderAccountPrivacy = (context) => (
  <AccountPrivacyScreen
    onBack={() => context.navigateBack(context.screenParams?.from || context.homeScreen)}
    onLogout={context.handleLogout}
    onDeleteAccount={context.handleStartAccountDeletion}
    bookingData={context.bookingData}
    isDriverSession={context.isDriverSession}
  />
);

export const APP_ROUTE_RENDERERS = Object.freeze({
  AccountPrivacy: renderAccountPrivacy,
  Chat: renderChat,
  DriverHome: renderDriverHome,
  DriverItinerary: renderDriverItinerary,
  DriverTourPack: renderDriverTourPack,
  GroupPhotobook: renderGroupPhotobook,
  Itinerary: renderItinerary,
  Login: renderLogin,
  Map: renderMap,
  MarketingNotificationDetail: renderMarketingNotificationDetail,
  NotificationPreferences: renderNotificationPreferences,
  PassengerManifest: renderPassengerManifest,
  Photobook: renderPhotobook,
  SafetySupport: renderSafetySupport,
  SafetyAlertDetail: renderSafetyAlertDetail,
  TourHome: renderTourHome,
});

export const APP_ROUTE_NAMES = Object.freeze(Object.keys(APP_ROUTE_RENDERERS));
