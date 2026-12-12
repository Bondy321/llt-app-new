const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { create, act } = require('react-test-renderer');
const nativeMocks = require('./helpers/passengerTripNativeMocks');
require('@babel/register')({ extensions: ['.js', '.jsx'], presets: ['babel-preset-expo'], ignore: [/node_modules/], cache: false });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
globalThis.cancelAnimationFrame = clearTimeout;
const noop = () => {};
const success = async () => ({ success: true, data: [] });
const host = (name) => ({ children, ...props }) => React.createElement(name, props, children);
const identity = { principalId: 'passenger:test', stablePassengerId: 'test', authUid: 'test-auth', principalType: 'passenger' };
const storage = { getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} };
let manifestBookings = [];
let interceptBoardingSave = null;
let reports = [];
let enqueued = [];
let ownerRefreshes = 0;
let photos = [];
let mapPoint = null;
let mapError = false;
let interceptLocation = null;
let setMapConnection;
let messages = [];
let subscriptionError = false;
const subscribe = (_tour, callback, _db, options) => { if (subscriptionError) options.onError(new Error('offline')); else callback(messages); return noop; };
const offline = {
  getPhotoUploadActions: success,
  normalizeSessionScope: (value) => value || null, getLastSuccessAt: success, getQueuedActions: success,
  subscribeQueuedActions: () => noop, replayQueue: success, enqueueAction: async (action) => { enqueued.push(action); return { success: true }; }, updateAction: success, removeAction: success,
};
nativeMocks.install({ resolveModule(request) {
  if (request === '@react-native-community/netinfo') return { fetch: async () => ({ isConnected: true, type: 'wifi' }) };
  if (request === 'expo-media-library') return {};
  if (request === 'expo-image') return { Image: host('ExpoImage') };
  if (request === 'expo-image-picker') return { requestMediaLibraryPermissionsAsync: async () => ({ status: 'granted' }), launchImageLibraryAsync: async () => ({ canceled: false, assets: [{ uri: 'file:///test.jpg' }] }) };
  if (request === 'expo-file-system/legacy') return { getInfoAsync: async () => ({ exists: true }) };
  if (request === '@react-native-clipboard/clipboard') return { setString: noop };
  if (request === 'expo-clipboard') return { setStringAsync: async () => {} };
  if ((request.endsWith('/services/persistenceProvider') || request === './persistenceProvider')) return { createPersistenceProvider: () => storage };
  if (request.endsWith('/services/driverManifestCacheService')) return {};
  if (request.endsWith('/services/bookingServiceRealtime')) return {
    MANIFEST_STATUS: { BOARDED: 'BOARDED', PENDING: 'PENDING', NO_SHOW: 'NO_SHOW', PARTIAL: 'PARTIAL' },
    getTourManifest: async () => ({ bookings: manifestBookings, stats: {} }),
    updateManifestBooking: async (_tour, id, statuses) => {
      if (interceptBoardingSave) return interceptBoardingSave(_tour, id, statuses);
      manifestBookings = manifestBookings.map((booking) => booking.id === id ? { ...booking, status: statuses[0], passengerStatus: statuses } : booking);
      return { status: statuses[0], passengerStatus: statuses };
    },
  };
  if (request.endsWith('/services/authStateService')) return { getCurrentAuthUser: () => ({ uid: 'test-auth' }), updateCurrentAuthUserProfile: async () => { ownerRefreshes += 1; return { success: true }; } };
  if (request.endsWith('/services/imageOptimizationService')) return { optimizeSourcePhotoForUpload: async (photo) => ({ uploadUri: photo.uri }), formatBytes: String };
  if (request === 'react-native-maps') return { __esModule: true, default: host('MapView'), Marker: host('Marker'), Polyline: host('Polyline'), Circle: host('Circle') };
  if (request === 'expo-location') return { getForegroundPermissionsAsync: async () => ({ status: 'denied' }) };
  if (request.endsWith('/services/mapRealtimeService')) return {
    getRealtimeConnectionRef: () => ({
      on: (_event, callback) => {
        setMapConnection = connected => callback({ val: () => connected });
        setMapConnection(true);
      },
      off: noop,
    }),
    getDriverLocationRef: tourId => interceptLocation ? interceptLocation(tourId) : ({
      on: (_event, callback, onError) => {
        if (mapError) onError(new Error('offline'));
        else callback({ exists: () => Boolean(mapPoint), val: () => mapPoint });
      },
      off: noop,
    }),
  };
  if (request.endsWith('/services/photoService')) return {
    fetchPrivatePhotosPage: async () => ({ items: photos, hasMore: false }),
    fetchTourPhotosPage: async () => ({ items: photos, hasMore: false }),
    subscribeToPrivatePhotos: () => noop, subscribeToTourPhotos: () => noop,
  };
  if (request.endsWith('/services/contentModerationService')) return { checkTextForObjectionableContent: () => ({ allowed: true }), createContentReport: async (report) => { reports.push(report); return { success: true }; } };
  if (request.endsWith('/services/offlineSyncService')) return { __esModule: true, default: offline, ...offline };
  if (request.endsWith('/services/chatService')) return {
    subscribeToChatMessages: subscribe, subscribeToInternalDriverChat: subscribe,
    subscribeToTypingIndicators: () => noop, subscribeToPresence: () => noop,
    sendMessage: async (_tour, text, _sender, _db, options) => ({ success: true, message: { id: options.messageId, text, timestamp: Date.now() } }),
    sendInternalDriverMessage: async (_tour, text, _sender, _db, options) => ({ success: true, message: { id: options.messageId, text, timestamp: Date.now() } }),
    markChatAsRead: success, markInternalChatAsRead: success, setTypingStatus: success, setOnlinePresence: success,
    getChatMessagesPage: async () => ({ success: true, messages: [{ id: 'older', text: 'Earlier update', timestamp: 1000 }], hasMore: false }),
  };
  return undefined;
} });
test.after(() => nativeMocks.restore());

for (const internalDriverChat of [false, true]) {
  for (const state of ['empty', 'messages', 'error']) {
    test(`chat renders ${state}, search and reply controls (driver=${internalDriverChat})`, async () => {
      messages = state === 'messages' ? [{ id: 'm1', text: 'Meet at the coach', timestamp: Date.now(), senderId: 'other', senderName: 'Tour member', senderType: 'passenger' }] : [];
      subscriptionError = state === 'error';
      const Screen = require('../components/chat/ChatController').default;
      const View = require('../components/chat/ChatView').default;
      let renderer;
      try {
        await act(async () => { renderer = create(React.createElement(Screen, { tourId: 'TEST', canonicalIdentity: internalDriverChat ? { principalId: 'driver:test', authUid: 'test-auth', principalType: 'driver' } : identity, bookingData: { id: 'TEST123', isDriver: internalDriverChat }, internalDriverChat })); });
        const view = () => renderer.root.findByType(View).props;
        assert.equal(view().loading, false);
        assert.equal(Boolean(view().chatLoadError), state === 'error');
        assert.equal(view().messages.length, messages.length);
        await act(async () => { view().setIsSearchOpen(true); view().setSearchQuery('coach'); });
        if (state === 'messages') {
          assert.equal(view().filteredSearchResults.length, 1);
          await act(async () => view().handleLoadOlderMessages());
          assert.ok(view().messages.some((message) => message.id === 'older'));
          await act(async () => view().handleReplyToMessage(messages[0]));
          await act(async () => view().handleTextChange('Test reply'));
          await act(async () => view().handleSendMessage());
          assert.ok(view().messages.some((message) => message.text === 'Test reply' && message.status === 'sent'));
        }
      } finally { if (renderer) await act(async () => renderer.unmount()); }
    });
  }
}

for (const group of [false, true]) {
  for (const populated of [false, true]) {
    test(`photobook renders and opens upload controls (group=${group}, populated=${populated})`, async () => {
      photos = populated ? [{ id: 'photo1', url: 'https://example.com/photo.jpg', thumbnailUrl: 'https://example.com/thumb.jpg', timestamp: Date.now(), userId: 'passenger:test', caption: 'Tour photo' }] : [];
      const Screen = require(group ? '../components/group-photobook/GroupPhotobookController' : '../components/photobook/PhotobookController').default;
      const View = require(group ? '../components/group-photobook/GroupPhotobookView' : '../components/photobook/PhotobookView').default;
      let renderer;
      try {
        await act(async () => { renderer = create(React.createElement(Screen, { tourId: 'TEST', canonicalIdentity: identity, privatePhotoOwnerId: 'test', stablePassengerId: 'test', userId: 'passenger:test' })); });
        const view = () => renderer.root.findByType(View).props;
        assert.equal(view().loadingPhotos, false);
        assert.ok(view().thumbnailTileStyle);
        if (group) await act(async () => view().showUploadOptions());
        enqueued = [];
        const beforeOwnerRefreshes = ownerRefreshes;
        await act(async () => view().handlePickFromGallery());
        await act(async () => view().handleUpload());
        assert.equal(enqueued.length, 1);
        assert.equal(enqueued[0].payload.visibility, group ? 'group' : 'private');
        if (!group) assert.equal(ownerRefreshes, beforeOwnerRefreshes, 'photo screens must not rewrite server-owned identity');
        if (populated) {
          await act(async () => group ? view().openViewer(0, 0) : view().openViewer('photo1'));
          assert.equal(view().viewerVisible, true);
          if (group) {
            reports = [];
            await act(async () => view().handleReportPhoto(photos[0], 'spam'));
            assert.equal(reports[0].reporterAuthUid, 'test-auth');
          }
        }
      } finally { if (renderer) await act(async () => renderer.unmount()); }
    });
  }
}
for (const state of ['empty', 'live', 'error']) {
  test(`map renders ${state} without location permission`, async () => {
    mapPoint = state === 'live' ? { latitude: 56, longitude: -4, timestamp: Date.now(), source: 'live', updatedBy: 'Test driver' } : null;
    mapError = state === 'error';
    const Screen = require('../components/map/MapScreenController').default;
    const View = require('../components/map/MapScreenView').default;
    let renderer;
    try {
      await act(async () => { renderer = create(React.createElement(Screen, { tourId: 'TEST' })); });
      const props = renderer.root.findByType(View).props;
      assert.equal(props.loading, false);
      assert.equal(Boolean(props.errorMsg), mapError);
      assert.ok(props.freshnessConfig.label);
      assert.equal(Boolean(props.driverLocation), state === 'live');
    } finally { if (renderer) await act(async () => renderer.unmount()); }
  });
}

test('the native map retires old coach markers and offers pickup directions through a failed subscription', async () => {
  const Screen = require('../components/map/MapScreenController').default;
  const View = require('../components/map/MapScreenView').default;
  const subscriptions = [];
  interceptLocation = tourId => ({
    on: (_event, update, error) => subscriptions.push({ tourId, update, error }),
    off: (_event, update) => { subscriptions.find(item => item.update === update).closed = true; },
  });
  const point = { latitude: 56, longitude: -4, timestamp: Date.now(), mode: 'live' };
  const publish = (subscription, data) => act(async () => {
    subscription.update({ exists: () => Boolean(data), val: () => data });
  });
  const screen = tourId => React.createElement(Screen, { tourId, bookingData: { pickupLocation: 'Glasgow' } });
  let renderer;
  const view = () => renderer.root.findByType(View).props;
  try {
    await act(async () => { renderer = create(screen('FIRST')); });
    const first = subscriptions.at(-1);
    await publish(first, point);
    assert.equal(view().driverLocationPresentation.actionable, true);
    await act(async () => setMapConnection(false));
    assert.equal(view().driverLocationPoint, null);
    assert.equal(view().connectionStatus, 'offline');
    await act(async () => setMapConnection(true));
    assert.equal(view().driverLocationPoint, null, 'reconnection alone cannot revive the old live marker');
    await publish(first, point);
    assert.equal(view().driverLocationPresentation.actionable, true);
    await act(async () => renderer.update(screen('NEXT')));
    assert.equal(first.closed, true);
    await publish(first, point);
    assert.equal(view().driverLocationPoint, null);
    const second = subscriptions.at(-1);
    assert.equal(second.tourId, 'NEXT');
    await publish(second, point);
    await act(async () => second.error(new Error('permission denied')));
    assert.equal(view().driverLocationPoint, null);
    assert.ok(renderer.root.findByProps({ accessibilityLabel: 'Directions to your booked pickup' }));
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Retry driver location connection' }).props.onPress());
    assert.equal(second.closed, true);
    await publish(second, point);
    assert.equal(view().driverLocationPoint, null);
    await publish(subscriptions.at(-1), null);
    assert.equal(view().connectionStatus, 'waiting');
    assert.equal(view().errorMsg, null);
    await publish(subscriptions.at(-1), { ...point, mode: 'pickup' });
    await act(async () => setMapConnection(false));
    assert.equal(view().driverLocationPresentation.mode, 'pickup');
    assert.equal(view().driverLocationPresentation.actionable, true);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    interceptLocation = null;
  }
});

test('driver manifest saves a boarding update and offers the next unresolved booking', async () => {
  manifestBookings = ['TEST1', 'TEST2'].map((id) => ({ id, passengerNames: ['Test passenger'], status: 'PENDING', passengerStatus: ['PENDING'] }));
  const Screen = require('../components/passenger-manifest/PassengerManifestController').default;
  const View = require('../components/passenger-manifest/PassengerManifestView').default;
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Screen, { route: { params: { tourId: 'TEST', actorPrincipalId: 'driver:test', authUid: 'test-auth' } }, navigation: { goBack: noop } })); });
    const view = () => renderer.root.findByType(View).props;
    assert.equal(view().loading, false);
    await act(async () => view().handleOpenBooking(manifestBookings[0]));
    await act(async () => view().handleSetAll('BOARDED'));
    assert.equal(view().statusFeedback.variant, 'success');
    assert.equal(manifestBookings[0].status, 'BOARDED');
    assert.equal(view().statusFeedback.nextBooking.id, 'TEST2');
    await act(async () => view().handleOpenBooking(view().statusFeedback.nextBooking));
    assert.equal(view().selectedBooking.id, 'TEST2');
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('driver boards in displayed pickup order and skips fully accounted mixed parties', async () => {
  const party = (id, pickupLocation, pickupTime, status, passengerStatus) => ({
    id, pickupLocation, pickupTime, status, passengerStatus, hasPassengerStatuses: true,
    passengerNames: passengerStatus.map((_, index) => `Guest ${index + 1}`),
  });
  manifestBookings = [
    party('MIXED', 'Ayr', '06:00', 'PARTIAL', ['BOARDED', 'NO_SHOW']),
    party('LATE', 'Edinburgh', '12:00', 'PENDING', ['PENDING']),
    party('Z-FIRST', 'Glasgow', '08:00', 'PARTIAL', ['BOARDED', 'PENDING']),
    party('A-OTHER', 'Stirling', '08:00', 'PENDING', ['PENDING']),
  ];
  const Screen = require('../components/passenger-manifest/PassengerManifestController').default;
  const View = require('../components/passenger-manifest/PassengerManifestView').default;
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Screen, {
      route: { params: { tourId: 'TEST', actorPrincipalId: 'driver:test', authUid: 'test-auth' } },
      navigation: { goBack: noop },
    })); });
    const view = () => renderer.root.findByType(View).props;
    assert.equal(view().nextPriorityBooking.id, 'Z-FIRST');
    assert.equal(view().resolutionStats.unresolved, 3);
    assert.deepEqual(view().sectionListData.map(({ pickupLocation, waiting, totalPax }) => [pickupLocation, waiting, totalPax]), [
      ['Glasgow', 1, 2], ['Stirling', 1, 1], ['Edinburgh', 1, 1], ['Ayr', 0, 2],
    ]);
    await act(async () => view().setStatusFilter('AWAITING'));
    assert.deepEqual(view().sectionListData.map(section => section.data[0].id), ['Z-FIRST', 'A-OTHER', 'LATE']);
    await act(async () => view().handleOpenBooking(view().nextPriorityBooking));
    await act(async () => view().handleSetAll('BOARDED'));
    assert.equal(view().statusFeedback.nextBooking.id, 'A-OTHER');
    assert.match(view().statusFeedback.message, /2 unresolved bookings/);
    await act(async () => view().setSearchQuery('Edinburgh'));
    assert.equal(view().nextPriorityBooking.id, 'LATE');
    assert.equal(view().statusFeedback.nextBooking.id, 'LATE');
    await act(async () => view().handleOpenBooking(view().statusFeedback.nextBooking));
    await act(async () => view().handleSetAll('BOARDED'));
    assert.equal(view().statusFeedback.nextBooking, null);
    assert.equal(view().sortedFilteredBookings.length, 0);
    assert.equal(view().totalStats.noShows, 1);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

test('reassignment closes an open boarding sheet and rejects its late save and callbacks', async () => {
  const Controller = require('../components/passenger-manifest/PassengerManifestController').default;
  const View = require('../components/passenger-manifest/PassengerManifestView').default;
  const screen = tourId => React.createElement(Controller, {
    route: { params: { authUid: 'phone', actorPrincipalId: 'driver:test', tourId } },
    navigation: { goBack: noop },
  });
  const booking = name => ({ id: 'SHARED', passengerNames: [name], status: 'PENDING', passengerStatus: ['PENDING'] });
  const writes = [];
  let renderer, finish;
  interceptBoardingSave = (...args) => {
    writes.push(args);
    return new Promise(resolve => { finish = resolve; });
  };
  try {
    manifestBookings = [booking('First tour')];
    await act(async () => { renderer = create(screen('FIRST')); });
    const view = () => renderer.root.findByType(View).props;
    await act(async () => view().handleOpenBooking(manifestBookings[0]));
    const oldSheet = view();
    await act(async () => oldSheet.handleSetAll('BOARDED'));
    assert.equal(view().actionLoading, true);
    manifestBookings = [booking('Second tour')];
    await act(async () => renderer.update(screen('SECOND')));
    assert.equal(view().selectedBooking, null);
    assert.equal(view().modalVisible, false);
    assert.equal(view().actionLoading, false);
    await act(async () => oldSheet.handleSetAll('NO_SHOW'));
    assert.equal(writes.length, 1);
    await act(async () => view().handleOpenBooking(manifestBookings[0]));
    await act(async () => finish({ status: 'BOARDED', passengerStatus: ['BOARDED'] }));
    assert.equal(view().selectedBooking.passengerNames[0], 'Second tour');
    assert.equal(view().modalVisible, true);
    assert.equal(view().statusFeedback, null);
    assert.equal(view().manifestData.bookings[0].status, 'PENDING');
  } finally {
    interceptBoardingSave = null;
    if (renderer) await act(async () => renderer.unmount());
  }
});
