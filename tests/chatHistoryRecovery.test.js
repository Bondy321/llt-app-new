'use strict';

process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getChatMessagesPage, getChatMessageById, subscribeToChatMessages, subscribeToInternalDriverChat,
} = require('../services/chatService');
const queue = require('../services/offlineSyncService');

const snapshot = entries => ({
  exists: () => entries.length > 0,
  forEach: fn => entries.forEach(([key, value]) => fn({ key, val: () => value })),
});
const compare = (a, b) => {
  if (typeof a !== typeof b) return typeof a === 'number' ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

// Model RTDB's type-first ordering and inclusive (timestamp, key) bounds,
// not a JS Date sort that silently makes legacy mixed data look correct.
const database = entries => {
  const queries = [];
  const ref = path => ({
    startAt() {}, endAt() {},
    orderByChild(field) {
      assert.equal(field, 'timestamp');
      const query = {
        path,
        startAt(value) { this.start = value; return this; },
        endAt(value, key) { this.end = value; this.key = key; return this; },
        limitToLast(limit) { this.limit = limit; return this; },
        read() {
          assert.ok(this.limit > 0 && this.limit <= 252);
          const rows = entries.filter(([id, { timestamp }]) => {
            if (this.start !== undefined && compare(timestamp, this.start) < 0) return false;
            if (this.end === undefined) return true;
            return compare(timestamp, this.end) < 0 || (timestamp === this.end && (!this.key || id <= this.key));
          });
          return snapshot(rows.sort(([a, x], [b, y]) => compare(x.timestamp, y.timestamp) || compare(a, b)).slice(-this.limit));
        },
        async once() { return this.read(); },
        on(_event, fn, fail) { this.callback = fn; this.fail = fail; return fn; },
        off(_event, fn) { assert.equal(fn, this.callback); this.stopped = true; },
      };
      queries.push(query);
      return query;
    },
  });
  return { queries, ref };
};

for (const scope of ['group', 'internal']) {
  test(`${scope} live window combines ISO and numeric timestamps before publishing, then stops both listeners`, () => {
    const rows = [
      ['a', { timestamp: '2026-01-01T00:00:00.000Z' }],
      ['b', { timestamp: '2026-01-02T00:00:00.000Z' }],
      ['c', { timestamp: Date.UTC(2026, 0, 3), id: 'spoofed' }],
    ];
    const db = database(rows);
    const seen = [];
    const errors = [];
    const subscribe = scope === 'group' ? subscribeToChatMessages : subscribeToInternalDriverChat;
    const stop = subscribe('TOUR_A', items => seen.push(items.map(row => row.id)), db, {
      limit: 2, onError: err => errors.push(err),
    });
    const [numeric, legacy] = db.queries;
    assert.equal(numeric.path, scope === 'group' ? 'chats/TOUR_A/messages' : 'internal_chats/TOUR_A/messages');
    legacy.callback(legacy.read());
    assert.deepEqual(seen, []);
    numeric.callback(numeric.read());
    assert.deepEqual(seen, [['b', 'c']]);
    rows.push(['d', { timestamp: Date.UTC(2026, 0, 4) }]);
    numeric.callback(numeric.read());
    assert.deepEqual(seen[1], ['c', 'd']);
    legacy.fail(new Error('connection dropped'));
    assert.equal(errors.length, 1);
    assert.ok(numeric.stopped && legacy.stopped);
    numeric.callback(snapshot([]));
    assert.equal(seen.length, 2);
    stop();
  });

  test(`${scope} older pages traverse timestamp ties across formats without repeating rows`, async () => {
    const ts = Date.UTC(2026, 0, 3);
    const rows = Array.from({ length: 91 }, (_, index) => [
      'M' + String(index).padStart(3, '0'),
      { timestamp: index % 3 ? ts : new Date(ts).toISOString() },
    ]);
    const db = database(rows);
    const expected = rows.map(([key]) => key);
    const actual = [];
    let cursor = {};
    for (let i = 0; i < 20; i += 1) {
      const result = await getChatMessagesPage({ tourId: 'TOUR_A', scope, dbInstance: db, limit: 7, ...cursor });
      assert.equal(result.success, true);
      actual.unshift(...result.messages.map(row => row.id));
      if (!result.hasMore) break;
      cursor = result.nextCursor;
    }
    assert.deepEqual(actual, expected);
    assert.ok(db.queries.every(query => query.limit === 9));
  });
}

test('history timeout, setup failure and a scope change all fail without stale messages', async () => {
  const failures = [];
  for (const subscribe of [subscribeToChatMessages, subscribeToInternalDriverChat]) {
    const stop = subscribe('TOUR_A', () => assert.fail(), { ref() { throw new Error('unavailable'); } },
      { onError: error => failures.push(error.message) });
    stop();
  }
  assert.deepEqual(failures, ['unavailable', 'unavailable']);
  const stalled = { ref: () => ({ once: () => new Promise(() => {}) }) };
  const timedOut = await getChatMessagesPage({ tourId: 'TOUR_A', dbInstance: stalled, timeoutMs: 10 });
  assert.equal(timedOut.success, false);
  const changed = await getChatMessagesPage({
    tourId: 'TOUR_A', dbInstance: database([['a', { timestamp: 1 }]]), isCurrent: () => false,
  });
  assert.equal(changed.success, false);
  assert.deepEqual(changed.messages, []);
});

test('a deleted photo cannot leak copied text, stale URLs or trigger signing', async () => {
  const row = { timestamp: 1, type: 'image', photoId: 'p1', isDeleted: true, text: 'old text', imageUrl: 'stale' };
  let signed = false;
  const resolveGroupPhotoMediaFn = () => { signed = true; };
  const page = await getChatMessagesPage({ tourId: 'TOUR_A', dbInstance: database([['a', row]]), resolveGroupPhotoMediaFn });
  const targeted = await getChatMessageById({
    tourId: 'TOUR_A', messageId: 'a', resolveGroupPhotoMediaFn,
    dbInstance: { ref: () => ({ once: async () => ({ exists: () => true, val: () => row }) }) },
  });
  assert.equal(signed, false);
  for (const message of [page.messages[0], targeted.message]) {
    assert.equal(message.deleted, true);
    assert.equal(message.text, '');
    assert.equal(message.imageUrl, undefined);
    assert.equal(message.photoId, undefined);
  }
});

test('manual group replay cannot restart personal photos, group albums or driver messages', async () => {
  const scope = { tourId: 'TOUR_A', role: 'driver', principalId: 'driver:D-ONE', authUid: 'one', cacheOwnerId: 'D-ONE' };
  await queue.setActiveSessionScope(scope);
  await queue.purgeActionsForScope({ scope });
  const sent = [];
  const services = {
    chatService: {
      sendMessageDirect: async () => { sent.push('group'); return { success: true }; },
      sendInternalMessageDirect: async () => { sent.push('internal'); return { success: true }; },
      sendImageMessage: async () => { sent.push('message'); return { success: true }; },
    },
    photoService: { uploadPhotoDirect: async payload => { sent.push(payload.jobId); return { success: true, data: { id: 'photo' } }; } },
  };
  try {
    for (const [id, type, payload] of [
      ['driver', 'INTERNAL_CHAT_MESSAGE', {}],
      ['text', 'CHAT_MESSAGE', {}],
      ['private', 'PHOTO_UPLOAD', { visibility: 'private' }],
      ['album', 'PHOTO_UPLOAD', { visibility: 'group' }],
      ['photo', 'PHOTO_UPLOAD', { visibility: 'group', chatMessage: { messageId: 'test-photo' } }],
    ]) {
      const result = await queue.enqueueAction({ scope, tourId: scope.tourId, type, payload, id, status: 'failed' });
      assert.equal(result.success, true);
    }
    const retried = await queue.retryFailedActions({ scope, chatRoom: 'group' });
    assert.equal(retried.data.retriedCount, 2);
    await queue.retryFailedActions({ scope });
    await queue.replayQueue({ scope, services, chatRoom: 'group' });
    assert.deepEqual(sent, ['group', 'photo', 'message']);
    await queue.replayQueue({ scope, services, chatRoom: 'internal' });
    assert.deepEqual(sent, ['group', 'photo', 'message', 'internal']);
    await queue.replayQueue({ scope, services });
    assert.deepEqual(sent.slice(-2), ['private', 'album']);
  } finally {
    await queue.purgeActionsForScope({ scope });
  }
});

test('mounted room preserves history across retry, counts real arrivals and fences late history and reply taps', async () => {
  require('@babel/register')({ extensions: ['.js'], presets: ['babel-preset-expo'], ignore: [/node_modules/], cache: false });
  const React = require('react');
  const { act, create } = require('react-test-renderer');
  const Module = require('node:module');
  const originalLoad = Module._load;
  const callbacks = [];
  const pageRequests = [];
  const targetRequests = [];
  const subscribe = (_tour, onRows, _db, options) => {
    const listener = { onRows, fail: options.onError };
    callbacks.push(listener);
    return () => { listener.stopped = true; };
  };
  const noop = () => {};
  const service = {
    subscribeToChatMessages: subscribe,
    subscribeToInternalDriverChat: subscribe,
    getChatMessagesPage: args => new Promise(resolve => pageRequests.push({ ...args, resolve })),
    getChatMessageById: args => new Promise(resolve => targetRequests.push({ ...args, resolve })),
  };
  const shared = {
    ...require('../utils/chatTimeline'), ...require('../utils/chatReplyNavigation'),
    LIVE_CHAT_MESSAGE_LIMIT: 2, CHAT_PAGE_MESSAGE_LIMIT: 2,
    summarizeMessagesForReactionDebug: () => ({}), logChatReactionDebug: noop,
    getMessageModerationSenderKey: row => row.senderId,
    isMessageOwnedByCurrentSession: row => row.senderId === 'me',
  };
  Module._load = function(request, parent, main) {
    if (request === '../../services/chatService') return service;
    if (request === '../../services/loggerService') return { __esModule: true, default: { warn: noop } };
    if (request === './chatShared') return shared;
    return originalLoad(request, parent, main);
  };
  let useSubscription, useHistory, useNavigation;
  try {
    useSubscription = require('../components/chat/useChatSubscriptionLifecycle').default;
    useHistory = require('../components/chat/useChatHistory').default;
    useNavigation = require('../components/chat/useChatMessageNavigation').default;
  } finally { Module._load = originalLoad; }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const scrolls = [];
  const outputs = {
    authUid: 'test', principalId: 'owner', tourId: 'T1', isConnected: true,
    mutedSenderIds: { muted: true }, getMessageTimestamp: row => row.timestamp,
    currentReactionUserIds: [], isAtBottomRef: { current: true }, lastLiveMessageCursorRef: { current: null },
    setChatLoadError: noop, setLoading: noop, setLoadingOlderMessages: noop, setRefreshing: noop,
    setHighlightedReplyTargetMessageId: noop, setReplyJumpFeedbackMessage: noop, setIsAtBottom: noop,
    scrollToBottom: noop, cancelBottomScroll: noop, setHasMoreHistory: noop,
    currentScrollYRef: { current: 0 }, listContentHeightRef: { current: 800 },
    listViewportHeightRef: { current: 300 }, preserveScrollAfterPrependRef: { current: null },
    pendingJumpIndexRef: { current: null }, notificationTargetRef: { current: {} },
    messageListRef: { current: { scrollToIndex: args => scrolls.push(args), scrollToOffset: noop } },
  };
  const late = { current: outputs };
  function Harness(props) {
    const [messages, setMessages] = React.useState([]);
    const [count, setNewMessagesCount] = React.useState(0);
    const groupedMessages = shared.buildChatTimelineItems(messages);
    Object.assign(outputs, props, { messages, setMessages, count, setNewMessagesCount,
      groupedMessages, replyTargetIndex: shared.buildReplyTargetIndex(groupedMessages) });
    useSubscription(outputs, late);
    useHistory(outputs, late);
    useNavigation(outputs, late);
    return null;
  }
  const render = (revision, internal = false) => React.createElement(Harness, {
    subscriptionRevision: revision, internalDriverChat: internal,
  });
  const row = (id, timestamp, senderId = 'other') => ({ id, timestamp, senderId });
  const rows = [row('a', 1), row('b', 2)];
  let renderer;
  try {
    await act(async () => { renderer = create(render(0)); });
    await act(async () => callbacks[0].onRows(rows));
    outputs.isAtBottomRef.current = false;
    await act(async () => callbacks[0].fail(new Error('temporary')));
    await act(async () => renderer.update(render(1)));
    assert.equal(outputs.messages.length, 2);
    await act(async () => callbacks[0].onRows([]));
    assert.equal(outputs.messages.length, 2);
    await act(async () => callbacks[1].onRows([rows[1], row('c', 2)]));
    assert.equal(outputs.count, 1);
    await act(async () => callbacks[1].onRows([row('c', 2), row('d', 3, 'me')]));
    await act(async () => callbacks[1].onRows([row('d', 3, 'me'), row('e', 4, 'muted')]));
    assert.equal(outputs.count, 1);
    await act(async () => { outputs.jumpToMessageById('old'); });
    assert.equal(targetRequests[0].scope, 'group');
    await act(async () => targetRequests[0].resolve({ success: true, message: row('old', 0) }));
    assert.equal(outputs.messages[0].id, 'old');
    assert.equal(scrolls.length, 1);
    await act(async () => { outputs.handleLoadOlderMessages(); outputs.handleLoadOlderMessages(); });
    assert.equal(pageRequests.length, 1);
    assert.equal(pageRequests[0].beforeMessageId, 'a');
    await act(async () => { outputs.jumpToMessageById('another'); });
    await act(async () => renderer.update(render(2, true)));
    assert.equal(pageRequests[0].isCurrent(), false);
    assert.equal(targetRequests[1].isCurrent(), false);
    await act(async () => {
      callbacks.at(-1).onRows([row('driver', 30)]);
      pageRequests[0].resolve({ success: true, messages: [row('late', 0)] });
      targetRequests[1].resolve({ success: true, message: row('another', 0) });
    });
    assert.deepEqual(outputs.messages.map(item => item.id), ['driver']);
    assert.equal(outputs.count, 0);
  } finally {
    await act(async () => renderer?.unmount());
  }
});

test('read progress ignores unsent, background and paused updates and coalesces scroll events', async () => {
  require('@babel/register')({ extensions: ['.js'], presets: ['babel-preset-expo'], ignore: [/node_modules/], cache: false });
  const React = require('react');
  const { act, create } = require('react-test-renderer');
  const Module = require('node:module');
  const originalLoad = Module._load;
  const acknowledgements = [];
  const saved = [];
  const noop = () => {};
  let onAppState;
  const originalFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = noop;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  Module._load = function(request, parent, main) {
    if (request === 'react-native') return { AppState: { currentState: 'active', addEventListener: (_, fn) => {
      onAppState = fn;
      return { remove: noop };
    } } };
    if (request === '../../services/chatService') return {
      markChatAsRead: () => new Promise(resolve => acknowledgements.push(resolve)),
    };
    if (request === '../../services/loggerService') return { __esModule: true, default: { info: noop, warn: noop }, maskIdentifier: noop };
    if (request === './chatShared') return {
      normalizeTimestamp: Number, getMessageModerationSenderKey: row => row.senderId, isMessageOwnedByCurrentSession: () => false,
    };
    return originalLoad(request, parent, main);
  };
  let useReadState;
  try { useReadState = require('../components/chat/useChatModerationReadState').default; }
  finally { Module._load = originalLoad; }
  const context = {
    tourId: 'T1', realtimeActorId: 'one', readStateRestored: true, isConnected: true,
    isAtBottomRef: { current: true }, lastReadMarkAtRef: { current: 0 },
    readStateStorageKey: 'room', readStateStorage: { setItemAsync: async (key, value) => saved.push([key, value]) },
    hiddenMessageIds: {}, mutedSenderIds: { muted: true },
    messages: [
      { id: 'a', timestamp: 100, status: 'sent' },
      { id: 'b', timestamp: 101, senderId: 'muted' },
      { id: 'c', timestamp: 102, status: 'queued' },
      { id: 'd', timestamp: 103, deleted: true },
    ],
  };
  const late = { current: context };
  function Harness() {
    const [lastSeenTimestamp, setLastSeenTimestamp] = React.useState(null);
    Object.assign(context, { lastSeenTimestamp, setLastSeenTimestamp });
    useReadState(context, late);
    return null;
  }
  const mark = () => { context.markActiveChatRead({ force: true }); };
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Harness)); });
    onAppState('background');
    mark();
    assert.equal(acknowledgements.length, 0);
    context.chatLoadError = 'paused';
    onAppState('active');
    mark();
    assert.equal(acknowledgements.length, 0);
    context.chatLoadError = '';
    context.isAtBottomRef.current = false;
    mark();
    assert.equal(acknowledgements.length, 0);
    context.isAtBottomRef.current = true;
    mark();
    mark();
    assert.equal(acknowledgements.length, 1);
    await act(async () => acknowledgements[0]({ success: true }));
    assert.equal(context.lastSeenTimestamp, 100);
    assert.deepEqual(saved, [['room', '100']]);
  } finally {
    await act(async () => renderer?.unmount());
    globalThis.requestAnimationFrame = originalFrame;
  }
});
