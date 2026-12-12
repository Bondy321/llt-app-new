const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { create, act } = require('react-test-renderer');
const nativeMocks = require('./helpers/passengerTripNativeMocks');

require('@babel/register')({ extensions: ['.js'], presets: ['babel-preset-expo'], ignore: [/node_modules/], cache: false });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
nativeMocks.install();
test.after(() => nativeMocks.restore());

const useChatMessageGrouping = require('../components/chat/useChatMessageGrouping').default;
const useChatTimelineRenderer = require('../components/chat/useChatTimelineRenderer').default;
const useChatEmptyRenderer = require('../components/chat/useChatEmptyRenderer').default;
const { ChatTimeline } = require('../components/chat/ChatTimeline');
const { URL_REGEX } = require('../components/chat/chatShared');
const row = { id: 'a', senderName: 'Alex', senderId: 'other', type: 'text', timestamp: 1000, text: 'Meet by the coach' };
const Harness = ({ context, capture }) => {
  const late = React.useRef({});
  Object.assign(late.current, context);
  useChatMessageGrouping(late.current, late);
  useChatTimelineRenderer(late.current, late);
  useChatEmptyRenderer(late.current, late);
  capture.current = late.current;
  return React.createElement(ChatTimeline, late.current);
};

const mount = async (t, messages, overrides = {}) => {
  const capture = {};
  const context = {
    messages, visibleMessages: messages, canonicalIdentity: { principalType: 'driver', principalId: 'me' },
    sessionUnreadBoundaryTimestamp: 100, lastSeenTimestamp: 100, setShowJumpToUnread: () => {},
    hiddenMessageIds: {}, retryingMessageIds: {}, realtimeActorId: 'me', searchQuery: '', isConnected: true,
    formatTime: () => '08:00', renderHighlightedText: text => text, getMessageTimestamp: message => message.timestamp,
    canRetryFailedMessageForCurrentSession: message => message.status === 'failed',
    ...overrides,
  };
  let renderer;
  const render = () => React.createElement(Harness, { context, capture });
  await act(async () => { renderer = create(render()); });
  t.after(() => act(async () => renderer.unmount()));
  return {
    capture, renderer,
    update: async patch => act(async () => { Object.assign(context, patch); renderer.update(render()); }),
    buttons: () => renderer.root.findAllByType('TouchableOpacity'),
    text: () => renderer.root.findAllByType('Text').map(node => node.props.children).filter(value => typeof value === 'string'),
  };
};

test('queued and failed sends expose their true state and retry the original ID', async t => {
  const sent = { ...row, id: 'b', senderId: 'me', status: 'delivered' };
  const failed = { ...sent, id: 'c', status: 'failed' };
  const retried = [];
  const view = await mount(t, [{ ...sent, id: 'a', status: 'queued' }, sent, failed], {
    handleRetryFailedMessage: message => retried.push(message.id),
  });
  assert.ok(view.text().includes('Queued'));
  assert.ok(view.text().includes('Not sent'));
  assert.equal(view.text().includes('Read'), false);
  const retry = view.buttons().find(node => node.props.accessibilityLabel === 'Retry sending failed message');
  await act(async () => retry.props.onPress());
  assert.deepEqual(retried, ['c']);
  await view.update({ retryingMessageIds: { c: true } });
  assert.equal(view.buttons().find(node => node.props.accessibilityLabel === 'Retrying message').props.disabled, true);
  await view.update({ messages: [sent], visibleMessages: [sent] });
  assert.ok(view.text().includes('Sent'));
});

test('group reactions identify my selection and a double tap is suppressed in driver chat', async t => {
  const actions = [];
  const driver = { ...row, isDriver: true, reactions: { '👍': { me: true, other: true } } };
  const view = await mount(t, [driver], {
    handleReaction: (...args) => actions.push(args),
    handleHeartReactionDoubleTap: id => actions.push([id]),
  });
  const reaction = view.buttons().find(button => button.props.accessibilityLabel === '👍, 2 reactions');
  assert.equal(reaction.props.accessibilityState.selected, true);
  await act(async () => reaction.props.onPress());
  const doubleTap = () => {
    const bubble = view.renderer.root.findByType('Pressable');
    bubble.props.onPress();
    bubble.props.onPress();
  };
  doubleTap();
  assert.ok(view.text().includes('Driver'));
  await view.update({ internalDriverChat: true });
  assert.ok(!view.text().includes('Driver'));
  assert.ok(!view.text().includes('👍'));
  doubleTap();
  assert.deepEqual(actions, [['a', '👍'], ['a']]);
});

test('photo thumbnails retry resolution and open the full viewer only after loading', async t => {
  const photo = { ...row, type: 'image', photoId: 'test', text: '', imageUrl: 'viewer', thumbnailUrl: 'preview', mediaState: 'ready' };
  const actions = [];
  const view = await mount(t, [photo], {
    retryMessageMedia: message => actions.push(message.id),
    setViewingImage: url => actions.push(url),
  });
  const image = () => view.renderer.root.findByType('Image');
  assert.equal(image().props.source.uri, 'preview');
  assert.equal(view.buttons()[0].props.disabled, true);
  await act(async () => image().props.onError());
  assert.equal(view.buttons()[0].props.accessibilityLabel, 'Retry loading photo');
  await act(async () => view.buttons()[0].props.onPress());
  assert.deepEqual(actions, ['a']);
  await act(async () => image().props.onLoad());
  await act(async () => view.buttons()[0].props.onPress());
  assert.deepEqual(actions, ['a', 'viewer']);
});

test('a local photo with no preview does not offer to fetch an unsent remote message', async t => {
  const photo = { ...row, type: 'image', senderId: 'me', status: 'queued', text: '' };
  const view = await mount(t, [photo]);
  assert.ok(view.text().includes('Photo preview unavailable'));
  assert.ok(view.text().includes('Queued'));
  assert.ok(!view.buttons().some(button => button.props.accessibilityLabel === 'Retry loading photo'));
});

test('visible replies never restore muted, hidden or deleted content', async t => {
  const reply = { ...row, id: 'b', replyTo: { messageId: 'a', senderName: 'Sam', previewText: 'Hidden comment' } };
  const view = await mount(t, [row, reply], { visibleMessages: [reply] });
  assert.ok(!view.text().includes('Hidden comment'));
  assert.ok(view.text().includes('Original message unavailable'));
  await view.update({ messages: [reply], hiddenMessageIds: { a: true } });
  assert.ok(!view.text().includes('Hidden comment'));
  const deleted = [{ ...row, deleted: true }, reply];
  await view.update({ messages: deleted, visibleMessages: deleted, hiddenMessageIds: {} });
  assert.ok(!view.text().includes('Hidden comment'));
  const jumps = [];
  await view.update({ messages: [row, reply], visibleMessages: [row, reply], jumpToMessageById: id => jumps.push(id) });
  assert.ok(view.text().includes('Hidden comment'));
  await act(async () => view.buttons().find(button => button.props.accessibilityLabel?.includes('Go to message')).props.onPress());
  assert.deepEqual(jumps, ['a']);
});

test('unread jumps use visible indices, skip deleted messages and stay stable across new snapshots', async t => {
  const jumps = [];
  let show = false;
  const incoming = { ...row, id: 'b', timestamp: 2000 };
  const view = await mount(t, [{ ...row, deleted: true }, incoming], {
    jumpToMessageById: id => jumps.push(id), setShowJumpToUnread: value => { show = value; },
  });
  const onViewable = view.renderer.root.findByType('FlatList').props.onViewableItemsChanged;
  onViewable({ viewableItems: [{ index: 1 }] });
  assert.equal(show, true);
  assert.equal(view.capture.current.unreadSummary.count, 1);
  view.capture.current.jumpToUnread();
  assert.deepEqual(jumps, ['b']);
  onViewable({ viewableItems: [{ index: view.capture.current.unreadAnchorIndex }] });
  assert.equal(show, false);
  await view.update({ lastSeenTimestamp: 2000 });
  assert.equal(view.capture.current.unreadSummary, null);
  assert.equal(view.renderer.root.findByType('FlatList').props.onViewableItemsChanged, onViewable);
  assert.equal(view.text().filter(value => value === 'Unread messages').length, 1);
});

test('driver empty state does not promise photo uploads or reactions', async t => {
  const view = await mount(t, [], { internalDriverChat: true });
  assert.ok(view.text().includes('Driver chat'));
  assert.doesNotMatch(view.text().join(' '), /photo|react/i);
  await view.update({ isConnected: false });
  assert.ok(view.text().includes('You’re offline'));
});

test('shared URL detection handles pasted links, uppercase schemes and sentence punctuation', () => {
  const text = 'Read HTTPS://example.org/a?x=3, then “https://example.org/b”.';
  assert.deepEqual(text.match(URL_REGEX), ['HTTPS://example.org/a?x=3', 'https://example.org/b']);
});
