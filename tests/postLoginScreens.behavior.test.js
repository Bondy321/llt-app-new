const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { create, act } = require('react-test-renderer');
const nativeMocks = require('./helpers/passengerTripNativeMocks');
require('@babel/register')({ extensions: ['.js', '.jsx'], presets: ['babel-preset-expo'], ignore: [/node_modules/], cache: false });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const saves = [];
const requests = [];
let registrationPending = false;
let permission = { state: 'denied', granted: false };
let localAlert;
nativeMocks.install({ resolveModule(request) {
  if (request === 'expo-notifications') return { scheduleNotificationAsync: async ({ content }) => { localAlert = content; } };
  if (request.endsWith('/services/notificationService')) return {
    getUserPreferences: async () => ({}),
    subscribeNotificationDeviceReadiness: (_uid, receive) => { receive({ tokenHealthy: false }); return () => {}; },
    primeNotificationPermissions: async (options) => { requests.push(options); return { success: true, data: permission }; },
    saveUserPreferences: async (...args) => { saves.push(args); return { success: true, registrationPending }; },
  };
  if (request === './useNotificationFeedController') return { __esModule: true, default: () => ({
    items: [], unreadCount: 0, formatTimestamp: value => value,
  }) };
  if (request.endsWith('/NotificationFeedCard')) return { __esModule: true, default: () => null };
  return undefined;
} });
test.after(() => nativeMocks.restore());
test.beforeEach(() => {
  saves.length = 0;
  requests.length = 0;
  permission = { state: 'denied', granted: false };
  registrationPending = false;
});

for (const isOnboarding of [true, false]) {
  test(`notification actions keep their session and wait for registration (onboarding=${isOnboarding})`, async () => {
    const Screen = require('../screens/NotificationPreferencesScreen').default;
    const View = require('../components/notification-preferences/NotificationPreferencesView').default;
    const appSession = { sessionId: 'session', sessionRevision: 4, tourId: 'tour', authUid: 'user' };
    const completions = [];
    let renderer;
    try {
      await act(async () => { renderer = create(React.createElement(Screen, { appSession, userId: 'user', isOnboarding,
        onComplete: result => completions.push(result) }), { unstable_strictMode: true }); });
      const view = () => renderer.root.findByType(View);
      assert.equal(view().props.loading, false);
      if (!isOnboarding) {
        await act(async () => view().props.handleSave());
        assert.equal(requests.at(-1).requestIfNeeded, false);
        assert.equal(saves.at(-1)[2].appSession, appSession);
      }
      permission = { state: 'granted', granted: true };
      registrationPending = true;
      await act(async () => view().props.handleEnableNow());
      assert.equal(saves.at(-1)[2].appSession, appSession);
      assert.equal(saves.at(-1)[2].expectedAuthUid, 'user');
      assert.equal(requests.at(-1).requestIfNeeded, true);
      assert.equal(completions.length, 0);
      registrationPending = false;
      await act(async () => view().props.handleEnableNow());
      assert.equal(completions.length, isOnboarding ? 1 : 0);
      if (!isOnboarding) {
        await act(async () => view().props.handleTestNotification());
        assert.equal(requests.at(-1).requestIfNeeded, false);
        assert.match(localAlert.title, /local display test/i);
      }
    } finally { if (renderer) await act(async () => renderer.unmount()); }
  });
}

test('tour home renders its initial loading screen before live data arrives', async () => {
  const TourHomeScreen = require('../screens/TourHomeScreen').default;
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(TourHomeScreen, {
      tourCode: 'TEST1', tourData: { id: 'TEST1', name: 'Test tour' },
      bookingData: { id: 'TEST123' }, onNavigate: () => {}, onLogout: () => {},
    })); });
    assert.ok(renderer.root.findAllByType('View').length > 0);
    assert.ok(renderer.root.findByType('LinearGradient').props.style);
  } finally { if (renderer) await act(async () => renderer.unmount()); }
});

for (const isOnboarding of [true, false]) {
  test(`notification preferences render and accept a custom marketing choice (onboarding=${isOnboarding})`, async () => {
    const Screen = require('../screens/NotificationPreferencesScreen').default;
    const View = require('../components/notification-preferences/NotificationPreferencesView').default;
    let renderer;
    try {
      await act(async () => { renderer = create(React.createElement(Screen, { userId: 'test-user', isOnboarding })); });
      const view = () => renderer.root.findByType(View);
      assert.equal(view().props.loading, false);
      assert.equal(view().props.permissionTone.label, 'Not enabled yet');
      await act(async () => view().props.setMarketingExpanded(true));
      const switches = renderer.root.findAllByType('Switch');
      assert.ok(switches.length > 0);
      await act(async () => switches[switches.length - 1].props.onValueChange(true));
      assert.equal(view().props.activeMarketingPreset, 'custom');
      assert.equal(view().props.hasChanges, true);
    } finally { if (renderer) await act(async () => renderer.unmount()); }
  });
}
