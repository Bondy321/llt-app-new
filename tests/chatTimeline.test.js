const test = require('node:test');
const assert = require('node:assert');
const {
  buildChatTimelineItems,
  getOldestMessageCursor,
  mergeMessagesById,
  shouldShowSenderForMessage,
} = require('../utils/chatTimeline');

test('buildChatTimelineItems groups by date and injects unread separator once', () => {
  const messages = [
    { id: 'a', senderId: 'user-a', senderName: 'A', timestamp: '2026-03-18T09:00:00.000Z', text: 'before' },
    { id: 'b', senderId: 'user-b', senderName: 'B', timestamp: '2026-03-18T09:05:00.000Z', text: 'after' },
    { id: 'c', senderId: 'user-b', senderName: 'B', timestamp: '2026-03-19T09:00:00.000Z', text: 'next day' },
  ];

  const timeline = buildChatTimelineItems(messages, {
    lastSeenTimestamp: '2026-03-18T09:02:00.000Z',
    isMessageOwned: (message) => message.senderId === 'user-a',
  });

  assert.equal(timeline.filter((item) => item.type === 'date').length, 2);
  assert.equal(timeline.filter((item) => item.type === 'unread-separator').length, 1);
  assert.deepEqual(
    timeline.filter((item) => item.type === 'message').map((item) => item.data.id),
    ['a', 'b', 'c']
  );
});

test('buildChatTimelineItems places unread separator before the first incoming message, not an outgoing message', () => {
  const timeline = buildChatTimelineItems([
    { id: 'before', senderId: 'other', timestamp: '2026-03-18T09:00:00.000Z', text: 'before' },
    { id: 'mine', senderId: 'me', timestamp: '2026-03-18T09:03:00.000Z', text: 'sent by me' },
    { id: 'incoming', senderId: 'other', timestamp: '2026-03-18T09:04:00.000Z', text: 'new for me' },
  ], {
    lastSeenTimestamp: '2026-03-18T09:01:00.000Z',
    isMessageOwned: (message) => message.senderId === 'me',
  });

  const separatorIndex = timeline.findIndex((item) => item.type === 'unread-separator');
  const incomingIndex = timeline.findIndex((item) => item.type === 'message' && item.data.id === 'incoming');
  const mineIndex = timeline.findIndex((item) => item.type === 'message' && item.data.id === 'mine');

  assert.equal(separatorIndex, incomingIndex - 1);
  assert.equal(separatorIndex > mineIndex, true);
});

test('shouldShowSenderForMessage only shows first incoming message in a short sender cluster', () => {
  const first = { id: 'first', senderId: 'guide-1', senderName: 'Guide', timestamp: '2026-03-18T09:00:00.000Z' };
  const second = { id: 'second', senderId: 'guide-1', senderName: 'Guide', timestamp: '2026-03-18T09:04:00.000Z' };
  const later = { id: 'later', senderId: 'guide-1', senderName: 'Guide', timestamp: '2026-03-18T09:10:30.000Z' };

  assert.equal(shouldShowSenderForMessage(first, null, { isOwnMessage: false }), true);
  assert.equal(shouldShowSenderForMessage(second, first, { isOwnMessage: false, previousIsOwnMessage: false }), false);
  assert.equal(shouldShowSenderForMessage(later, second, { isOwnMessage: false, previousIsOwnMessage: false }), true);
});

test('mergeMessagesById de-dupes optimistic and server messages by idempotency key', () => {
  const existing = [
    { id: 'local-1', idempotencyKey: 'msg-1', text: 'Hello', status: 'sending', timestamp: '2026-03-18T09:00:00.000Z' },
    { id: 'other', text: 'Other', status: 'sent', timestamp: '2026-03-18T09:01:00.000Z' },
  ];
  const incoming = [
    { id: 'msg-1', idempotencyKey: 'msg-1', text: 'Hello', status: 'sent', timestamp: '2026-03-18T09:00:01.000Z' },
  ];

  const merged = mergeMessagesById(existing, incoming);

  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'msg-1');
  assert.equal(merged[0].status, 'sent');
  assert.deepEqual(merged.map((message) => message.id), ['msg-1', 'other']);
});

test('getOldestMessageCursor uses the oldest message after sorting ascending', () => {
  const cursor = getOldestMessageCursor([
    { id: 'newer', timestamp: '2026-03-18T10:00:00.000Z' },
    { id: 'older', timestamp: '2026-03-18T09:00:00.000Z' },
  ]);

  assert.deepEqual(cursor, {
    beforeTimestamp: '2026-03-18T09:00:00.000Z',
    beforeMessageId: 'older',
  });
});

test('clusters restart at midnight, unread separators, deleted rows and broadcasts', () => {
  const t = new Date(2026, 6, 10, 23, 59).getTime();
  const messages = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id, index) => ({
    id, senderId: 'other', timestamp: t + index * 60_000,
  }));
  messages[5].deleted = true;
  messages[7].messageType = 'ADMIN_BROADCAST';
  const rows = buildChatTimelineItems(messages, { lastSeenTimestamp: t + 60_000 });
  const position = rows.filter(row => row.data).map(row => row.presentation.clusterPosition);
  assert.deepEqual(position, ['single', 'single', 'first', 'middle', 'last', 'single', 'single', 'single', 'single']);
  assert.deepEqual(rows.filter(row => row.presentation?.showSender).map(row => row.data.id), ['a', 'b', 'c', 'g', 'h', 'i']);
  assert.equal(rows.filter(row => row.type === 'date').length, 2);
});

test('a deleted message can neither start an unread section nor bring its old content back', () => {
  const stale = { id: 'original', senderId: 'driver', timestamp: 5000, status: 'sent', text: 'Old pickup' };
  const tombstone = { id: 'original', senderId: 'driver', timestamp: 5000, deleted: true };
  const refreshed = mergeMessagesById([stale], [tombstone]);
  assert.deepEqual(refreshed, [tombstone]);
  assert.deepEqual(mergeMessagesById(refreshed, [stale]), [tombstone]);
  assert.ok(!buildChatTimelineItems(refreshed, { lastSeenTimestamp: 2000 }).some(row => row.type === 'unread-separator'));
});

test('a stale queue refresh cannot downgrade acknowledged delivery', () => {
  const sent = { id: 'a', status: 'sent', timestamp: 4000 };
  for (const status of ['sending', 'queued', 'failed']) {
    assert.deepEqual(mergeMessagesById([sent], [{ ...sent, status, timestamp: 2000 }]), [sent]);
  }
});

test('media refresh keeps the same photo stable while loading, never after denial or replacement', () => {
  const base = { id: 'a', type: 'image', photoId: 'p', timestamp: 5000, mediaState: 'loading' };
  const ready = { ...base, imageUrl: 'full', thumbnailUrl: 'small', mediaState: 'ready' };
  assert.deepEqual(mergeMessagesById([ready], [base]), [ready]);
  for (const next of [{ ...base, mediaState: 'retryable' }, { ...base, photoId: 'different' }]) {
    assert.deepEqual(mergeMessagesById([ready], [next]), [next]);
  }
});

test('tied timestamps use ordinal keys and a pending send never becomes the oldest history cursor', () => {
  const messages = [{ id: 'z', timestamp: 5000 }, { id: 'a', timestamp: 5000 }, { id: 'B', timestamp: 5000 }];
  const queued = { id: 'queued', status: 'queued', timestamp: 1000 };
  assert.deepEqual(mergeMessagesById(messages, []).map(row => row.id), ['B', 'a', 'z']);
  assert.deepEqual(getOldestMessageCursor([queued, ...messages]), { beforeTimestamp: 5000, beforeMessageId: 'B' });
  assert.equal(getOldestMessageCursor([queued]), null);
});
