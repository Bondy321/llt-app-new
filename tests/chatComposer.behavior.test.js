const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { act, create } = require('react-test-renderer');
const { createChatStorage } = require('../services/chat/chatLocalStorage');
const { queuedMessages, mergeQueued, MAX_MESSAGE_LENGTH } = require('../utils/chatComposer');
const native = require('./helpers/passengerTripNativeMocks');
require('@babel/register')({ extensions: ['.js'], presets: ['babel-preset-expo'], ignore: [/node_modules/], cache: false });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
let send;
let pick;
let state;
native.install({ resolveModule(request) {
  if (request.endsWith('/services/hapticsService')) return {
    notificationAsync: noop, impactAsync: noop, ImpactFeedbackStyle: {}, NotificationFeedbackType: {},
  };
  if (request.endsWith('/services/chatService')) return {
    sendMessage: (...args) => send(...args),
    sendInternalDriverMessage: (...args) => send(...args),
    setTypingStatus: noop, setOnlinePresence: noop,
  };
  if (request.endsWith('/services/offlineSyncService')) return { subscribeQueuedActions: () => noop };
  if (request === 'expo-image-picker') return {
    requestMediaLibraryPermissionsAsync: async () => ({ status: 'granted' }),
    launchImageLibraryAsync: () => pick(),
  };
  return undefined;
} });
test.after(() => native.restore());

const Composer = require('../components/chat/ChatComposer').default;
const useDraft = require('../components/chat/useChatDraft').default;
const useSending = require('../components/chat/useChatTextSending').default;
const useTyping = require('../components/chat/useChatDraftTypingLifecycle').default;
const useRetry = require('../components/chat/useChatRetryDelivery').default;
const usePicker = require('../components/chat/useChatImagePicker').default;
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const makeStorage = (entries = []) => {
  const map = new Map(entries);
  return { map, health: { durable: true }, getItemAsync: async key => map.get(key) ?? null,
    setItemAsync: async (key, text) => map.set(key, text), deleteItemAsync: async key => map.delete(key) };
};
function TestRoom({ storage, driver = false, isConnected = true, sendPhoto = noop }) {
  const [inputText, setInputText] = React.useState('');
  const [draftRestored, setDraftRestored] = React.useState(false);
  const [messages, setMessages] = React.useState([]);
  const [replyingToMessage, setReplyingToMessage] = React.useState(null);
  const [sending, setSending] = React.useState(false);
  const [imageSendState, setImageSendState] = React.useState({ status: 'idle' });
  const [warning, notify] = React.useState(null);
  const draft = useDraft({ draftStorage: storage, draftStorageKey: driver ? 'private' : 'group', setDraftRestored, setInputText });
  const late = React.useRef({});
  const context = {
    ...late.current, tourId: 'T', principalId: 'P', draft, inputText, setInputText, draftRestored, setDraftRestored,
    isConnected, internalDriverChat: driver, isDriver: driver, setMessages, setSending,
    typingTimeoutRef: React.useRef(null), isAtBottomRef: React.useRef(false), setQueueStats: noop,
    replyingToMessage, setReplyingToMessage, setRetryingMessageIds: noop, canRetryFailedMessageForCurrentSession: () => true,
    userName: 'Alice', buildChatSenderInfo: () => ({ userId: 'P' }),
    logSenderIdentityPath: noop, scrollToBottom: noop, showTransientFeedback: notify,
    handleSendImage: sendPhoto, setShowAttachmentMenu: noop, imageSendState, setImageSendState, traceChatImageSend: noop,
  };
  Object.assign(context, useTyping(context, late));
  Object.assign(context, useSending(context, late));
  Object.assign(context, useRetry(context, late));
  Object.assign(context, usePicker(context, late));
  state = { ...context, messages, warning, sending };
  return React.createElement(Composer, {
    inputText, isConnected, sending, imageSendState, replyingToMessage, attachmentsEnabled: !driver,
    onConfirmPhoto: context.handleConfirmPhoto, onCancelPhoto: context.handleCancelPhoto,
    onSendMessage: context.handleSendMessage, onTextChange: context.handleTextChange,
  });
}
async function mount(t, props = {}) {
  let screen;
  await act(async () => { screen = create(React.createElement(TestRoom, { storage: makeStorage(), ...props }), { unstable_strictMode: true }); });
  t.after(async () => { await act(async () => { screen.unmount(); }); });
  return screen;
}

test('a slow restore cannot replace an edit, and leaving immediately flushes the latest draft', async t => {
  const read = deferred();
  const storage = makeStorage();
  storage.getItemAsync = () => read.promise;
  const screen = await mount(t, { storage });
  await act(async () => state.handleTextChange('Fresh text'));
  await act(async () => read.resolve('Yesterday'));
  assert.equal(state.inputText, 'Fresh text');
  assert.equal(state.draftRestored, false);
  await act(async () => screen.unmount());
  assert.equal(storage.map.get('group'), 'Fresh text');
});

for (const driver of [false, true]) {
  test(`room-specific input, length feedback and offline action (driver=${driver})`, async t => {
    const screen = await mount(t, { driver, isConnected: false });
    const input = screen.root.findByType('TextInput');
    assert.equal(input.props.accessibilityLabel, driver ? 'Message the drivers' : 'Message the group');
    const button = () => screen.root.findByProps({ accessibilityLabel: 'Queue message until online' });
    assert.equal(button().props.disabled, true);
    assert.equal(screen.root.findAllByProps({ accessibilityLabel: 'Open attachments' }).length > 0, !driver);
    await act(async () => input.props.onChangeText('x'.repeat(MAX_MESSAGE_LENGTH + 1)));
    assert.equal(button().props.disabled, true);
    assert.ok(screen.root.findByProps({ accessibilityRole: 'alert' }));
    await act(async () => input.props.onChangeText('Latest'));
    assert.equal(button().props.disabled, false);
  });

  test(`double taps and late delivery never replace a new draft or turn one failed send into two (driver=${driver})`, async t => {
    const storage = makeStorage([[driver ? 'private' : 'group', 'Hello']]);
    await mount(t, { storage, driver });
    assert.equal(state.inputText, 'Hello');
    const first = deferred();
    let attempts = 0;
    let options;
    send = (_tour, _text, _sender, _db, value) => { attempts++; options = value; return first.promise; };
    let sending;
    const reply = { messageId: 'initial', senderName: 'Driver' };
    await act(async () => state.setReplyingToMessage(reply));
    await act(async () => { sending = state.handleSendMessage(); state.handleSendMessage(); });
    assert.deepEqual(options.replyTo, reply);
    assert.equal(attempts, 1);
    assert.equal(state.sending, true);
    await act(async () => options.onDurable());
    assert.equal(state.sending, false);
    assert.equal(state.inputText, '');
    assert.equal(state.draftRestored, false);
    assert.equal(state.replyingToMessage, null);
    assert.equal(storage.map.size, 0);
    await act(async () => state.handleTextChange('Keep this'));
    await act(async () => { first.resolve({ success: false, durable: true }); await sending; });
    assert.equal(state.inputText, 'Keep this');
    assert.equal(state.messages.length, 1);
    const failed = state.messages[0];
    assert.equal(failed.id, options.messageId);
    assert.equal(failed.status, 'failed');
    send = async (_tour, _text, _sender, _db, value) => {
      attempts++;
      assert.equal(value.messageId, failed.id);
      assert.deepEqual(value.replyTo, reply);
      return { success: true, message: { id: value.messageId } };
    };
    await act(async () => Promise.all([state.handleRetryFailedMessage(failed), state.handleRetryFailedMessage(failed)]));
    assert.equal(attempts, 2);
    assert.equal(state.messages.length, 1);
    assert.equal(state.messages[0].status, 'sent');
    assert.equal(state.inputText, 'Keep this');
  });
}

test('failure before persistence keeps the input and an identical edit survives a late acknowledgment', async t => {
  await mount(t);
  send = async () => ({ success: false, error: 'Offline queue is full' });
  await act(async () => { state.handleTextChange('First'); state.setReplyingToMessage({ messageId: 'keep' }); });
  await act(async () => state.handleSendMessage());
  assert.equal(state.messages.length, 0);
  assert.equal(state.replyingToMessage.messageId, 'keep');
  assert.match(state.warning.message, /full/);
  assert.equal(state.inputText, 'First');
  const next = deferred();
  send = () => next.promise;
  let started;
  await act(async () => { started = state.handleSendMessage(); });
  await act(async () => { state.handleTextChange(''); state.handleTextChange('First'); });
  await act(async () => { next.resolve({ success: true, message: { id: state.messages[0].id } }); await started; });
  assert.equal(state.inputText, 'First');
});

test('a photo requires explicit confirmation and cancels without sending or losing the draft', async t => {
  const sent = [];
  const screen = await mount(t, { sendPhoto: photo => sent.push(photo) });
  pick = async () => ({ assets: [{ uri: 'file:///test.jpg' }] });
  await act(async () => state.handleTextChange('My draft'));
  await act(async () => state.handlePickImage());
  assert.ok(screen.root.findByType('Modal'));
  await act(async () => state.handleCancelPhoto());
  assert.equal(sent.length, 0);
  await act(async () => state.handlePickImage());
  await act(async () => { state.handleConfirmPhoto(); state.handleConfirmPhoto(); });
  assert.deepEqual(sent, ['file:///test.jpg']);
  assert.equal(state.inputText, 'My draft');
});

test('picker errors surface an actionable warning and driver chat cannot open a picker', async t => {
  let count = 0;
  pick = async () => { count++; throw new Error('cancelled by platform'); };
  const screen = await mount(t);
  await act(async () => state.handlePickImage());
  assert.match(state.warning.message, /could not open/i);
  await act(async () => screen.update(React.createElement(TestRoom, { driver: true, storage: makeStorage() })));
  await act(async () => state.handlePickImage());
  assert.equal(count, 1);
});

test('recovery respects channel, owner, photo visibility and terminal message state', () => {
  const room = { tourId: 'T', principalId: 'P' };
  const payload = { tourId: 'T', messageId: 'a', text: 'First', senderInfo: { principalId: 'P' } };
  const group = { type: 'CHAT_MESSAGE', tourId: 'T', status: 'failed', payload };
  const internal = { ...group, type: 'INTERNAL_CHAT_MESSAGE', payload: { ...payload, messageId: 'b' } };
  const photo = { ...group, type: 'PHOTO_UPLOAD', payload: { visibility: 'group', chatMessage: { ...payload, messageId: 'c' } } };
  const actions = [group, internal, photo, { ...photo, payload: { ...photo.payload, visibility: 'private' } },
    { ...group, tourId: 'other' }, { ...group, payload: { ...payload, senderInfo: { principalId: 'other' } } }];
  const restored = queuedMessages(actions, room);
  assert.deepEqual(restored.map(item => item.id), ['a', 'c']);
  assert.deepEqual(queuedMessages(actions, { ...room, internalDriverChat: true }).map(item => item.id), ['b']);
  assert.equal(mergeQueued([{ id: 'a', status: 'sent' }], restored).find(item => item.id === 'a').status, 'sent');
});

test('driver draft keys migrate from fallback storage, then stay deleted', async () => {
  const key = 'draft_internal_T_driver:TEST';
  const previous = makeStorage([[key, 'Saved']]);
  const current = makeStorage();
  const store = createChatStorage('test', options => options.preferredStorage ? previous : current);
  assert.equal(await store.getItemAsync(key), 'Saved');
  assert.equal(previous.map.size, 0);
  assert.match(Array.from(current.map.keys())[0], /^[a-zA-Z0-9._-]+$/);
  assert.equal(await store.getItemAsync(key), 'Saved');
  await store.deleteItemAsync(key);
  assert.equal(await store.getItemAsync(key), null);
});
