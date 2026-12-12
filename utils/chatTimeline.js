const DEFAULT_CLUSTER_WINDOW_MS = 5 * 60 * 1000;
const { parseTimestampMs: parseStrictTimestampMs } = require('../services/timeUtils');

const parseTimestampMs = (value) => {
  const parsed = parseStrictTimestampMs(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const getMessageTimestampMs = (message) => (
  message?.timestampMs ?? parseTimestampMs(message?.timestamp)
);

const getMessageSenderKey = (message = {}) => {
  if (typeof message.senderStableId === 'string' && message.senderStableId.trim()) {
    return message.senderStableId.trim();
  }
  if (typeof message.senderId === 'string' && message.senderId.trim()) {
    return message.senderId.trim();
  }
  return null;
};

const sameCluster = (message, comparison, options = {}) => {
  if (!message || !comparison || message.deleted || comparison.deleted) return false;
  if (message.messageType === 'ADMIN_BROADCAST' || comparison.messageType === 'ADMIN_BROADCAST') return false;
  const clusterWindowMs = options.clusterWindowMs || DEFAULT_CLUSTER_WINDOW_MS;
  if (Boolean(message.isDriver) !== Boolean(comparison.isDriver)) return false;
  const key = getMessageSenderKey(message);
  if (!key || key !== getMessageSenderKey(comparison)) return false;

  const messageMs = getMessageTimestampMs(message);
  const comparisonMs = getMessageTimestampMs(comparison);
  if (!Number.isFinite(messageMs) || !Number.isFinite(comparisonMs)) return false;

  return Math.abs(messageMs - comparisonMs) <= clusterWindowMs;
};

const shouldShowSenderForMessage = (message, previousMessage, options = {}) => {
  if (!message || message.deleted || options.isOwnMessage) return false;
  if (!previousMessage) return true;
  if (options.previousIsOwnMessage) return true;
  return !sameCluster(message, previousMessage, options);
};

const getMessageAliases = (message = {}) => {
  const aliases = new Set();
  if (typeof message.id === 'string' && message.id.trim()) aliases.add(message.id.trim());
  if (typeof message.idempotencyKey === 'string' && message.idempotencyKey.trim()) {
    aliases.add(message.idempotencyKey.trim());
  }
  return Array.from(aliases);
};

const sortMessagesAscending = (messages = []) => [...messages].sort((a, b) => {
  const aMs = getMessageTimestampMs(a) ?? 0;
  const bMs = getMessageTimestampMs(b) ?? 0;
  if (aMs !== bMs) return aMs - bMs;
  const aId = String(a?.id || '');
  const bId = String(b?.id || '');
  return aId < bId ? -1 : aId > bId ? 1 : 0;
});

const isPendingMessage = (message) => ['sending', 'queued', 'failed'].includes(message?.status);

const reconcileMessage = (previous, incoming) => {
  // A delayed local acknowledgement must never undo a deletion or confirmed delivery.
  if (incoming.deleted) return incoming;
  if (previous.deleted || (['sent', 'delivered'].includes(previous.status) && isPendingMessage(incoming))) {
    return previous;
  }
  // A new signing attempt may replace an expired preview. Never retain its URI
  // after a failed refresh, or reuse another photo's content behind a placeholder.
  if (incoming.type === 'image' && incoming.photoId && !incoming.imageUrl) {
    if (incoming.mediaState === 'loading' && previous.photoId === incoming.photoId
      && previous.mediaState === 'ready' && previous.imageUrl) {
      return { ...incoming, imageUrl: previous.imageUrl, thumbnailUrl: previous.thumbnailUrl, mediaState: 'ready' };
    }
    return incoming;
  }
  return { ...previous, ...incoming };
};

const mergeMessagesById = (existingMessages = [], incomingMessages = []) => {
  const merged = [];
  const aliasToIndex = new Map();

  const upsert = (message) => {
    if (!message || typeof message !== 'object') return;
    const aliases = getMessageAliases(message);
    const existingIndex = aliases.find((alias) => aliasToIndex.has(alias));

    if (existingIndex) {
      const targetIndex = aliasToIndex.get(existingIndex);
      merged[targetIndex] = reconcileMessage(merged[targetIndex], message);
      getMessageAliases(merged[targetIndex]).forEach((alias) => aliasToIndex.set(alias, targetIndex));
      return;
    }

    const nextIndex = merged.length;
    merged.push(message);
    aliases.forEach((alias) => aliasToIndex.set(alias, nextIndex));
  };

  existingMessages.forEach(upsert);
  incomingMessages.forEach(upsert);

  return sortMessagesAscending(merged);
};

const getOldestMessageCursor = (messages = []) => {
  const sorted = sortMessagesAscending(messages);
  const oldest = sorted.find((message) => message?.id && !isPendingMessage(message));
  if (!oldest?.id) return null;

  return {
    beforeTimestamp: oldest.timestampRaw ?? oldest.timestamp,
    beforeMessageId: oldest.id,
  };
};

const formatChatTimestamp = (timestamp) => {
  const timestampMs = parseTimestampMs(timestamp);
  if (!Number.isFinite(timestampMs)) return '';
  return new Date(timestampMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
};

const resolveOwnership = (message, isMessageOwned) => {
  if (!message || typeof message !== 'object') return false;
  if (typeof isMessageOwned === 'function') return Boolean(isMessageOwned(message));
  return false;
};

const buildChatTimelineItems = (messages = [], options = {}) => {
  const sortedMessages = sortMessagesAscending(Array.isArray(messages) ? messages.filter(message => message && typeof message === 'object') : []);
  const lastSeenMs = parseTimestampMs(options.lastSeenTimestamp);
  const isMessageOwned = options.isMessageOwned;
  const items = [];
  let currentDate = null;
  let unreadInjected = false;

  sortedMessages.forEach((message, index) => {
    const messageMs = getMessageTimestampMs(message);
    const isOwnMessage = resolveOwnership(message, isMessageOwned);
    const messageDate = Number.isFinite(messageMs)
      ? new Date(messageMs).toDateString()
      : 'Unknown date';

    if (messageDate !== currentDate) {
      items.push({
        type: 'date',
        id: `date-${messageDate}`,
        date: messageMs ?? message?.timestamp ?? null,
      });
      currentDate = messageDate;
    }

    if (
      !unreadInjected
      && !message.deleted
      && !isOwnMessage
      && Number.isFinite(lastSeenMs)
      && Number.isFinite(messageMs)
      && messageMs > lastSeenMs
    ) {
      items.push({ type: 'unread-separator', id: `unread-${message?.id || index}` });
      unreadInjected = true;
    }

    // Join only adjacent message rows. Dates, unread boundaries and tombstones
    // need a fresh visible sender even when the same person speaks again.
    const previous = items[items.length - 1];
    const joinsPrevious = previous?.type === 'message'
      && previous.presentation.isOwnMessage === isOwnMessage && sameCluster(message, previous.data);
    if (joinsPrevious) {
      previous.presentation.clusterPosition = previous.presentation.clusterPosition === 'last' ? 'middle' : 'first';
    }
    items.push({
      type: 'message',
      id: message?.id ? `message-${message.id}` : `message-${index}`,
      data: message,
      presentation: {
        isOwnMessage,
        showSender: !isOwnMessage && !joinsPrevious && !message.deleted,
        clusterPosition: joinsPrevious ? 'last' : 'single',
      },
    });
  });

  return items;
};

const shouldShowUnreadJump = (unreadIndex, visibleIndices) => (
  unreadIndex >= 0 && visibleIndices.length > 0 && !visibleIndices.includes(unreadIndex)
);

module.exports = {
  shouldShowUnreadJump,
  isPendingMessage,
  DEFAULT_CLUSTER_WINDOW_MS,
  buildChatTimelineItems,
  formatChatTimestamp,
  getOldestMessageCursor,
  mergeMessagesById,
  parseTimestampMs,
  shouldShowSenderForMessage,
  sortMessagesAscending,
};
