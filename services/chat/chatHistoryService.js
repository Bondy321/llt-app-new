const { boundedNetworkDecision } = require('../boundedNetworkDecision');
const {
  DEFAULT_LIVE_MESSAGE_LIMIT,
  DEFAULT_PAGE_MESSAGE_LIMIT,
  getRealtimeActorContext,
  logChatEvent,
  logReactionEvent,
  maskUserId,
  normalizeMessageLimit,
  parseTimestampToMillis,
  resolveRealtimeDb,
  summarizeErrorForDbLog,
  summarizeMessagesForReactionDebug,
  validateCallback,
  validateMessageId,
  validateTourId,
} = require('./chatServiceContext');
const {
  buildTimestampQuery,
  getChatMessagesPath,
  hydrateGroupPhotoMessages,
  photoPlaceholders,
  normalizeChatScope,
  normalizeStoredMessage,
  readMessagesFromSnapshot,
} = require('./chatMessageModel');

// Realtime Database places every string after every number. A single
// limitToLast would stop surfacing new server timestamps as soon as one
// window of legacy ISO messages existed, regardless of their actual dates.
const timestampWindows = (ref, { limit, beforeTimestamp, beforeMessageId, overfetch = 0 }) => {
  const options = { limit, beforeTimestamp, beforeMessageId, overfetch };
  if (typeof ref.startAt !== 'function' || typeof ref.endAt !== 'function') {
    return [buildTimestampQuery(ref, options)];
  }
  const beforeMs = parseTimestampToMillis(beforeTimestamp);
  const dated = Number.isFinite(beforeMs);
  return [
    buildTimestampQuery(ref, {
      ...options, startTimestamp: 0, beforeTimestamp: dated ? beforeMs : Number.MAX_SAFE_INTEGER,
    }),
    buildTimestampQuery(ref, {
      ...options, startTimestamp: '',
      beforeTimestamp: dated ? new Date(beforeMs).toISOString() : null,
    }),
  ];
};

const combineWindows = windows => {
  const rows = new Map();
  windows.forEach(window => window.forEach(row => rows.set(row.id, row)));
  return Array.from(rows.values()).sort((a, b) =>
    (a.timestampMs ?? 0) - (b.timestampMs ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
};

const subscribeToRoom = (scope, tourId, onMessagesUpdate, dbInstance, options = {}) => {
  const subscriptions = [];
  let active = true;
  let generation = 0;
  const stop = () => {
    active = false;
    generation += 1;
    for (const { query, listener } of subscriptions.splice(0)) {
      try {
        query.off('value', listener);
      } catch (error) {
        logChatEvent('warn', 'chat_subscription_unsubscribe_failed', {
          scope, error: summarizeErrorForDbLog(error),
        });
      }
    }
  };
  const fail = error => {
    if (!active) return;
    stop();
    logChatEvent('warn', 'chat_subscription_failed', { scope, error: summarizeErrorForDbLog(error) });
    options.onError?.(error);
  };
  try {
    validateCallback(onMessagesUpdate);
    const validatedTourId = validateTourId(tourId);
    const db = dbInstance || resolveRealtimeDb();
    if (!db) throw new Error('Realtime database unavailable');
    const limit = normalizeMessageLimit(options.limit, DEFAULT_LIVE_MESSAGE_LIMIT);
    const queries = timestampWindows(db.ref(getChatMessagesPath(validatedTourId, scope)), { limit });
    const windows = queries.map(() => null);
    for (const [index, query] of queries.entries()) {
      if (!active) break;
      const listener = snapshot => {
        if (!active) return;
        try {
          windows[index] = readMessagesFromSnapshot(snapshot);
          if (windows.some(window => window === null)) return;
          const messages = combineWindows(windows).slice(-limit);
          logReactionEvent('info', 'reaction_subscription_snapshot', {
            tourId: validatedTourId, chatType: scope, ...summarizeMessagesForReactionDebug(messages),
          });
          const currentGeneration = ++generation;
          const isCurrent = () => active && currentGeneration === generation;
          if (scope !== 'group' || !messages.some(row => row.type === 'image' && row.photoId)) {
            onMessagesUpdate(messages);
            return;
          }
          onMessagesUpdate(photoPlaceholders(messages));
          hydrateGroupPhotoMessages(validatedTourId, messages, options.resolveGroupPhotoMediaFn, {
            timeoutMs: options.mediaTimeoutMs, isCurrent,
          }).then(hydrated => {
            if (isCurrent()) onMessagesUpdate(hydrated);
          }).catch(error => { if (isCurrent()) fail(error); });
        } catch (error) {
          fail(error);
        }
      };
      subscriptions.push({ query, listener });
      query.on('value', listener, fail);
    }
  } catch (error) {
    fail(error);
  }
  return stop;
};

const subscribeToChatMessages = (...args) => subscribeToRoom('group', ...args);
const subscribeToInternalDriverChat = (...args) => subscribeToRoom('internal', ...args);

// ==================== READ RECEIPTS ====================

// Mark tour chat as read
const markChatAsRead = async (tourId, userId, dbInstance) => {
  try {
    const validatedTourId = validateTourId(tourId);
    const { actorKey } = getRealtimeActorContext(userId);
    const db = dbInstance || resolveRealtimeDb();
    if (!db) return { success: false };

    const lastReadRef = db.ref(`chats/${validatedTourId}/lastRead/${actorKey}`);
    await lastReadRef.set({ '.sv': 'timestamp' });
    return { success: true };
  } catch (error) {
    logChatEvent('warn', 'chat_mark_read_failed', {
      tourId: typeof tourId === 'string' ? tourId.trim() : null,
      maskedUserId: maskUserId(userId),
      error: summarizeErrorForDbLog(error),
    });
    return { success: false };
  }
};

// Mark internal driver chat as read
const markInternalChatAsRead = async (tourId, userId, dbInstance) => {
  try {
    const validatedTourId = validateTourId(tourId);
    const { actorKey } = getRealtimeActorContext(userId);
    const db = dbInstance || resolveRealtimeDb();
    if (!db) return { success: false };

    const lastReadRef = db.ref(`internal_chats/${validatedTourId}/lastRead/${actorKey}`);
    await lastReadRef.set({ '.sv': 'timestamp' });
    return { success: true };
  } catch (error) {
    logChatEvent('warn', 'internal_chat_mark_read_failed', {
      tourId: typeof tourId === 'string' ? tourId.trim() : null,
      maskedUserId: maskUserId(userId),
      error: summarizeErrorForDbLog(error),
    });
    return { success: false };
  }
};

// Subscribe to read receipts
const subscribeToReadReceipts = (tourId, onReadUpdate, dbInstance) => {
  const db = dbInstance || resolveRealtimeDb();

  if (!db || !tourId || typeof onReadUpdate !== 'function') {
    return () => {};
  }

  const lastReadRef = db.ref(`chats/${tourId}/lastRead`);

  const listener = lastReadRef.on('value', (snapshot) => {
    const readReceipts = {};

    if (snapshot.exists()) {
      snapshot.forEach((child) => {
        readReceipts[child.key] = child.val();
      });
    }

    onReadUpdate(readReceipts);
  });

  return () => {
    try {
      lastReadRef.off('value', listener);
    } catch (error) {
      logChatEvent('warn', 'read_receipts_unsubscribe_failed', {
        tourId,
        error: summarizeErrorForDbLog(error),
      });
    }
  };
};

// ==================== UTILITY FUNCTIONS ====================

// Get initial messages (alternative to subscription for one-time fetch)
const getChatMessages = async (tourId, limit = 50, dbInstance) => {
  try {
    const db = dbInstance || resolveRealtimeDb();
    if (!db) return [];

    const result = await getChatMessagesPage({ tourId, limit, dbInstance: db });
    return result.messages;
  } catch (error) {
    logChatEvent('error', 'chat_messages_fetch_failed', {
      tourId: typeof tourId === 'string' ? tourId.trim() : null,
      limit,
      error: summarizeErrorForDbLog(error),
    });
    return [];
  }
};

const getChatMessageById = async ({
  tourId,
  messageId,
  scope = 'group',
  dbInstance,
  resolveGroupPhotoMediaFn,
  isCurrent = () => true,
  mediaTimeoutMs,
} = {}) => {
  try {
    const db = dbInstance || resolveRealtimeDb();
    if (!db) return { success: false, error: 'Realtime database unavailable', message: null };

    const safeMessageId = validateMessageId(messageId);
    const messagePath = `${getChatMessagesPath(tourId, scope)}/${safeMessageId}`;
    const snapshot = await boundedNetworkDecision(() => db.ref(messagePath).once('value'), mediaTimeoutMs || 8000);
    if (!snapshot?.exists?.()) {
      return { success: true, message: null };
    }

    const raw = snapshot.val();
    if (!raw || typeof raw !== 'object') {
      return { success: true, message: null };
    }

    let normalized = normalizeStoredMessage(safeMessageId, raw);
    let [message] = normalizeChatScope(scope) === 'group'
      ? await hydrateGroupPhotoMessages(tourId, [normalized], resolveGroupPhotoMediaFn, { isCurrent, timeoutMs: mediaTimeoutMs })
      : [normalized];
    if (!isCurrent()) return { success: false, message: null, error: 'Message scope changed' };
    if (normalized.type === 'image' && normalized.photoId) {
      const current = await boundedNetworkDecision(() => db.ref(messagePath).once('value'), mediaTimeoutMs || 8000);
      if (!isCurrent()) return { success: false, message: null, error: 'Message scope changed' };
      if (!current?.exists?.()) return { success: true, message: null };
      const latest = normalizeStoredMessage(safeMessageId, current.val());
      if (latest.deleted || latest.isDeleted || latest.photoId !== normalized.photoId) message = photoPlaceholders([latest], 'retryable')[0];
      else message = { ...latest, imageUrl: message.imageUrl, thumbnailUrl: message.thumbnailUrl, mediaState: message.mediaState };
    }
    return {
      success: true,
      message,
    };
  } catch (error) {
    logChatEvent('warn', 'chat_message_target_fetch_failed', {
      tourId: typeof tourId === 'string' ? tourId.trim() : null,
      messageId: maskUserId(messageId),
      scope: normalizeChatScope(scope),
      error: summarizeErrorForDbLog(error),
    });
    return { success: false, error: 'Message could not be loaded', message: null };
  }
};

const getChatMessagesPage = async ({
  tourId,
  scope = 'group',
  beforeTimestamp = null,
  beforeMessageId = null,
  limit = DEFAULT_PAGE_MESSAGE_LIMIT,
  isCurrent = () => true,
  timeoutMs = 8000,
  resolveGroupPhotoMediaFn,
  dbInstance,
} = {}) => {
  try {
    const db = dbInstance || resolveRealtimeDb();
    if (!db) return { success: false, error: 'Realtime database unavailable', messages: [] };

    const safeLimit = normalizeMessageLimit(limit, DEFAULT_PAGE_MESSAGE_LIMIT);
    const hasCursor = beforeTimestamp !== null && beforeTimestamp !== undefined;
    const cursorMs = parseTimestampToMillis(beforeTimestamp);
    if (hasCursor && !Number.isFinite(cursorMs)) throw new Error('Invalid chat history cursor');
    const ref = db.ref(getChatMessagesPath(tourId, scope));
    // endAt is inclusive. Reserve one row for the cursor and another for hasMore.
    const queries = timestampWindows(ref, {
      limit: safeLimit, beforeTimestamp, beforeMessageId, overfetch: 2,
    });
    const windows = await boundedNetworkDecision(() => Promise.all(queries.map(async query =>
      readMessagesFromSnapshot(await query.once('value')))), timeoutMs);
    if (!isCurrent()) throw new Error('Message scope changed');
    const olderMessages = combineWindows(windows).filter(message => {
      if (!hasCursor) return true;
      if (message.id === beforeMessageId || !Number.isFinite(message.timestampMs)) return false;
      return message.timestampMs < cursorMs
        || (message.timestampMs === cursorMs && (!beforeMessageId || message.id < beforeMessageId));
    });
    let pageMessages = olderMessages.slice(-safeLimit);
    if (normalizeChatScope(scope) === 'group') {
      pageMessages = await hydrateGroupPhotoMessages(tourId, pageMessages, resolveGroupPhotoMediaFn, {
        isCurrent, timeoutMs,
      });
    }
    if (!isCurrent()) throw new Error('Message scope changed');
    const nextCursor = pageMessages.length > 0
      ? {
        beforeTimestamp: pageMessages[0].timestampRaw ?? pageMessages[0].timestamp,
        beforeMessageId: pageMessages[0].id,
      }
      : null;

    return {
      success: true,
      messages: pageMessages,
      hasMore: olderMessages.length > safeLimit,
      nextCursor,
    };
  } catch (error) {
    logChatEvent('error', 'chat_messages_page_fetch_failed', {
      tourId: typeof tourId === 'string' ? tourId.trim() : null,
      scope,
      limit,
      error: summarizeErrorForDbLog(error),
    });
    return {
      success: false,
      error: error?.message || 'Unable to load chat messages',
      messages: [],
      hasMore: false,
      nextCursor: null,
    };
  }
};

// Copy message text to clipboard (returns text for clipboard API)
const getMessageTextForCopy = (message) => {
  if (!message) return '';
  return message.text || '';
};

// Soft-delete a group message owned by the active principal.
const deleteMessage = async (tourId, messageId, requestingUserId, _isDriver = false, dbInstance) => {
  try {
    // Validate inputs
    const validatedTourId = validateTourId(tourId);
    const validatedMessageId = validateMessageId(messageId);

    if (!requestingUserId || typeof requestingUserId !== 'string') {
      return { success: false, error: 'User ID is required to delete a message' };
    }

    const db = dbInstance || resolveRealtimeDb();
    if (!db) return { success: false, error: 'Database unavailable' };

    const messageRef = db.ref(`chats/${validatedTourId}/messages/${validatedMessageId}`);

    // Firebase rules intentionally allow only the original sender to mutate a message.
    const snapshot = await messageRef.once('value');
    if (!snapshot.exists()) {
      return { success: false, error: 'Message not found' };
    }

    const messageData = snapshot.val();
    if (messageData.senderId !== requestingUserId && messageData.senderStableId !== requestingUserId) {
      return { success: false, error: 'You can only delete your own messages' };
    }

    // Instead of deleting, mark as deleted (for better UX)
    await messageRef.update({
      deleted: true,
      text: '',
      imageUrl: null,
      thumbnailUrl: null,
      deletedAt: new Date().toISOString(),
      deletedBy: requestingUserId,
    });

    return { success: true };
  } catch (error) {
    logChatEvent('error', 'chat_message_delete_failed', {
      tourId: typeof tourId === 'string' ? tourId.trim() : null,
      messageId: typeof messageId === 'string' ? messageId.trim() : null,
      maskedUserId: maskUserId(requestingUserId),
      isDriver: Boolean(_isDriver),
      error: summarizeErrorForDbLog(error),
    });
    return { success: false, error: error.message };
  }
};

module.exports = {
  deleteMessage,
  getChatMessageById,
  getChatMessages,
  getChatMessagesPage,
  getMessageTextForCopy,
  markChatAsRead,
  markInternalChatAsRead,
  subscribeToChatMessages,
  subscribeToInternalDriverChat,
  subscribeToReadReceipts,
};
