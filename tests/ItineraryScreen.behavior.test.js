const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { act } = TestRenderer;

require('@babel/register')({
  extensions: ['.js', '.jsx'],
  presets: ['babel-preset-expo'],
  ignore: [/node_modules/],
  cache: false,
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const actualItineraryService = require('../services/itineraryService');
const createHost = (name) => {
  const Component = ({ children, ...props }) => React.createElement(name, props, children);
  Component.displayName = name;
  return Component;
};

const extractText = (children) => {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(extractText).join('');
  return '';
};

const allText = (root) => root
  .findAll((node) => node.type === 'Text')
  .map((node) => extractText(node.props.children))
  .filter(Boolean);

const waitForEffects = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const baseItinerary = {
  title: 'Loch Lomond tour',
  days: [{ day: 1, content: '09:00 Depart for Luss' }],
  revision: 2,
  updatedAt: 1787200000000,
  updatedBy: 'driver-one',
};

let cachedItinerary = baseItinerary;
let networkMode = 'success';
let networkRequest;
let activeListener;
let saveResult = { success: true, itinerary: baseItinerary };

const originalLoad = Module._load;
Module._load = function mockLoader(request, parent, isMain) {
  if (request === 'react-native') {
    const immediateAnimation = () => ({ start: (callback) => callback?.() });
    class AnimatedValue {
      interpolate() { return 1; }
    }
    return {
      StyleSheet: { create: (styles) => styles },
      Text: createHost('Text'),
      View: createHost('View'),
      TouchableOpacity: createHost('TouchableOpacity'),
      ScrollView: createHost('ScrollView'),
      TextInput: createHost('TextInput'),
      ActivityIndicator: createHost('ActivityIndicator'),
      RefreshControl: createHost('RefreshControl'),
      Alert: { alert: () => {} },
      Animated: { Value: AnimatedValue, View: createHost('AnimatedView'), timing: immediateAnimation },
      LayoutAnimation: { configureNext: () => {}, Presets: { easeInEaseOut: {} } },
      UIManager: { setLayoutAnimationEnabledExperimental: () => {} },
      Platform: { OS: 'ios' },
      Share: { share: async () => ({}) },
    };
  }
  if (request === 'react-native-safe-area-context') {
    return { SafeAreaView: createHost('SafeAreaView') };
  }
  if (request === 'expo-linear-gradient') {
    return { LinearGradient: createHost('LinearGradient') };
  }
  if (request === '@expo/vector-icons/build/MaterialCommunityIcons.js') {
    return createHost('MaterialCommunityIcons');
  }
  if (request.endsWith('/services/bookingServiceRealtime') || request === '../services/bookingServiceRealtime') {
    return {
      getTourItinerary: async () => {
        if (networkRequest) return networkRequest;
        if (networkMode === 'failure') throw new Error('network unavailable');
        return baseItinerary;
      },
    };
  }
  if (request.endsWith('/itineraryService') || request === '../services/itineraryService') {
    return {
      ...actualItineraryService,
      saveItineraryWithConflictGuard: async () => saveResult,
    };
  }
  if (request.endsWith('/services/offlineSyncService') || request === '../services/offlineSyncService') {
    return {
      __esModule: true,
      default: {
        getTourPack: async () => ({ success: true, data: cachedItinerary ? { itinerary: cachedItinerary } : null }),
        getTourPackMeta: async () => ({
          success: true,
          data: { itineraryLastSyncedAt: '2026-08-20T09:00:00.000Z' },
        }),
        saveTourPack: async () => ({ success: true }),
        setTourPackMeta: async () => ({ success: true }),
        getStalenessLabel: () => ({ bucket: 'fresh', label: 'Updated 2 min ago' }),
      },
    };
  }
  if (request.endsWith('/services/loggerService') || request === '../services/loggerService') {
    return {
      __esModule: true,
      default: {
        trackScreen: () => {},
        info: () => {},
        warn: () => {},
        error: () => {},
        debug: () => {},
      },
    };
  }
  if (request.endsWith('/firebase') || request === '../firebase') {
    return {
      auth: { currentUser: { uid: 'driver-one' } },
      realtimeDb: {
        ref: () => ({
          on: (_event, update) => { activeListener = update; },
          off: (_event, update) => { if (activeListener === update) activeListener = null; },
        }),
      },
    };
  }
  return originalLoad(request, parent, isMain);
};

const renderScreen = async ({ isDriver = false, passengerTrip = null } = {}) => {
  const ItineraryScreen = require('../screens/ItineraryScreen').default;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(ItineraryScreen, {
      onBack: () => {},
      tourId: 'TOUR_1',
      tourName: 'Loch Lomond tour',
      startDate: '20/08/2026',
      isDriver,
      passengerTrip,
      offlineCacheOwnerId: isDriver ? 'D-ONE' : 'BOOKING-ONE',
    }));
  });
  await waitForEffects();
  return renderer;
};

test('a driver network failure keeps the saved itinerary visible and offers an explicit retry', async () => {
  networkMode = 'failure';
  cachedItinerary = baseItinerary;
  const renderer = await renderScreen({ isDriver: true });
  const text = allText(renderer.root);

  assert.ok(text.includes('Saved itinerary'));
  assert.ok(text.includes('09:00 Depart for Luss'));
  assert.ok(renderer.root.findAll((node) => node.props.accessibilityLabel === 'Retry itinerary refresh').length > 0);

  await act(async () => renderer.unmount());
});

test('cache-first edits survive delayed loads and retired listeners, then reset on reassignment', async () => {
  const ItineraryScreen = require('../screens/ItineraryScreen').default;
  const { promise, resolve } = Promise.withResolvers();
  networkRequest = promise;
  cachedItinerary = baseItinerary;
  const renderer = await renderScreen({ isDriver: true });
  try {
    const previousListener = activeListener;
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Edit itinerary' }).props.onPress());
    const editor = () => renderer.root.findByProps({ accessibilityLabel: 'Day 1 content' });
    await act(async () => editor().props.onChangeText('Driver draft'));
    assert.equal(activeListener, null);
    await act(async () => {
      resolve(baseItinerary);
      previousListener({ val: () => baseItinerary });
    });
    assert.equal(editor().props.value, 'Driver draft');
    cachedItinerary = null;
    networkRequest = Promise.resolve(null);
    await act(async () => renderer.update(React.createElement(ItineraryScreen, {
      isDriver: true, tourId: 'TOUR_2', offlineCacheOwnerId: 'D-ONE', tourName: 'Another tour',
    })));
    assert.equal(renderer.root.findAllByProps({ accessibilityLabel: 'Save itinerary' }).length, 0);
    assert.ok(!allText(renderer.root).includes('09:00 Depart for Luss'));
  } finally {
    networkRequest = null;
    await act(async () => renderer.unmount());
  }
});

test('a live itinerary update wins over a delayed initial read', async () => {
  const { promise, resolve } = Promise.withResolvers();
  networkRequest = promise;
  cachedItinerary = null;
  const renderer = await renderScreen({ isDriver: true });
  try {
    const latest = { ...baseItinerary, days: [{ day: 1, content: 'New departure time' }] };
    await act(async () => activeListener({ val: () => latest }));
    assert.ok(allText(renderer.root).includes('New departure time'));
    await act(async () => resolve(baseItinerary));
    assert.ok(allText(renderer.root).includes('New departure time'));
    assert.ok(!allText(renderer.root).includes('09:00 Depart for Luss'));
  } finally {
    networkRequest = null;
    await act(async () => renderer.unmount());
  }
});

test('a conflicting save keeps the draft intact until the driver explicitly chooses a version', async () => {
  networkMode = 'success';
  cachedItinerary = baseItinerary;
  const serverItinerary = {
    ...baseItinerary,
    days: [{ day: 1, content: '10:00 New server departure' }],
    revision: 3,
  };
  saveResult = { success: false, conflict: true, serverItinerary };
  const renderer = await renderScreen({ isDriver: true });

  await act(async () => {
    renderer.root.find((node) => node.props.accessibilityLabel === 'Edit itinerary').props.onPress();
  });
  const editor = renderer.root.find((node) => node.type === 'TextInput' && node.props.accessibilityLabel === 'Day 1 content');
  await act(async () => editor.props.onChangeText('09:30 My reviewed draft'));
  await act(async () => {
    await renderer.root.find((node) => node.props.accessibilityLabel === 'Save itinerary').props.onPress();
  });
  await waitForEffects();

  assert.ok(allText(renderer.root).includes('A newer itinerary is already live'));
  assert.equal(
    renderer.root.find((node) => node.type === 'TextInput' && node.props.accessibilityLabel === 'Day 1 content').props.value,
    '09:30 My reviewed draft',
  );
  assert.equal(
    renderer.root.find((node) => node.props.accessibilityLabel === 'Save itinerary').props.accessibilityState.disabled,
    true,
  );

  await act(async () => {
    renderer.root.find((node) => node.props.accessibilityLabel === 'Load latest itinerary').props.onPress();
  });
  assert.equal(
    renderer.root.find((node) => node.type === 'TextInput' && node.props.accessibilityLabel === 'Day 1 content').props.value,
    '10:00 New server departure',
  );
  assert.ok(!allText(renderer.root).includes('A newer itinerary is already live'));

  await act(async () => renderer.unmount());
});


test('passenger can preview the first day before departure and see the current day during travel', async () => {
  const Agenda = require('../components/TodaysAgendaCard').default;
  const tourData = { startDate: '20/08/2026', itinerary: { days: [
    { day: 1, content: '09:00 Visit Blair-Atholl; 12:00 Lunch' },
    { day: 2, content: '09:00 Ferry crossing' },
  ] } };
  let opened = 0;
  const render = day => React.createElement(Agenda, {
    tourData, nowMs: new Date(2026, 7, day, 12).getTime(), onNudge: () => { opened++; },
  });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(render(16)); });
  try {
    assert.equal(renderer.toJSON(), null);
    await act(async () => renderer.update(render(19)));
    assert.ok(allText(renderer.root).includes('You depart tomorrow'));
    assert.ok(allText(renderer.root).includes('09:00 Visit Blair-Atholl'));
    assert.ok(allText(renderer.root).includes('12:00 Lunch'));
    assert.ok(!allText(renderer.root).includes('09:00 Ferry crossing'));
    renderer.root.findByProps({ accessibilityLabel: 'Day 1 agenda card' }).props.onPress();
    assert.equal(opened, 1);
    await act(async () => renderer.update(render(21)));
    assert.ok(allText(renderer.root).includes('Today’s agenda'));
    assert.ok(allText(renderer.root).includes('09:00 Ferry crossing'));
    await act(async () => renderer.update(render(22)));
    assert.equal(renderer.toJSON(), null);
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('passenger itinerary search finds individual activities, numbered days and travel dates offline', async () => {
  const days = Array.from({ length: 10 }, (_, index) => ({
    day: index + 1, content: `Morning stop ${index + 1}\nAfternoon visit ${index + 1}`,
  }));
  days[1].content = '09:00 Visit Blair-Atholl\n12:00 Lunch at hotel';
  const passengerTrip = {
    nowMs: new Date(2026, 7, 19, 12).getTime(),
    parts: { itinerary: { status: 'checked', persisted: true, data: { days } } },
  };
  const renderer = await renderScreen({ passengerTrip });
  const text = () => allText(renderer.root);
  const search = async query => {
    const input = renderer.root.findByProps({ accessibilityLabel: 'Search by activity, day or date' });
    await act(async () => input.props.onChangeText(query));
  };
  try {
    assert.ok(text().includes('Collapse All'));
    assert.ok(!text().includes('Today'));
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Search itinerary' }).props.onPress());
    await search('  BLAIR-atholl ');
    assert.ok(text().includes('09:00 Visit Blair-Atholl'));
    assert.ok(!text().includes('12:00 Lunch at hotel'));
    await search('Day 1');
    assert.ok(text().includes('Morning stop 1'));
    assert.ok(!text().includes('Morning stop 10'));
    await search('21/08/2026');
    assert.ok(text().includes('09:00 Visit Blair-Atholl'));
    assert.ok(text().includes('12:00 Lunch at hotel'));
    await search('unpublished stop');
    assert.ok(text().includes('No Matching Days'));
    await act(async () => renderer.root.findByProps({ accessibilityLabel: 'Clear itinerary search' }).props.onPress());
    assert.ok(text().includes('Morning stop 10'));
  } finally {
    await act(async () => renderer.unmount());
  }
});
