const test = require('node:test');
const assert = require('node:assert');
const {
  sendMessage,
  sendMessageDirect,
  sendImageMessage,
  sendInternalDriverMessage,
  markChatAsRead,
  markInternalChatAsRead,
  toggleReaction,
  addReaction,
  removeReaction,
  subscribeToChatMessages,
  subscribeToInternalDriverChat,
  subscribeToTypingIndicators,
  subscribeToPresence,
  setTypingStatus,
  setOnlinePresence,
  getChatMessageById,
  getChatMessagesPage,
  hydrateGroupPhotoMessages,
  deleteMessage,
} = require('../services/chatService');

test('path-only chat photo references are hydrated in memory without mutating stored messages', async () => {
  const stored = [{ id: 'm1', type: 'image', photoId: 'p1' }, { id: 'm2', type: 'text', text: 'Hello' }];
  const hydrated = await hydrateGroupPhotoMessages('TOUR_1', stored, async ({ tourId, photos }) => {
    assert.equal(tourId, 'TOUR_1');
    assert.deepEqual(photos, [{ id: 'p1' }]);
    return [{ id: 'p1', viewerUrl: 'https://signed.test/viewer', thumbnailUrl: 'https://signed.test/thumb' }];
  });
  assert.equal(hydrated[0].imageUrl, 'https://signed.test/viewer');
  assert.equal(hydrated[0].thumbnailUrl, 'https://signed.test/thumb');
  assert.equal(stored[0].imageUrl, undefined);
});

test('sendImageMessage applies the same moderation gate as text chat', async () => {
  const result = await sendImageMessage(
    'tour-123',
    { photoId: 'photo-1' },
    'kys',
    { name: 'Alex', userId: 'driver:alex', principalType: 'driver', isDriver: true },
    createMockRealtimeDb(),
    { photoId: 'photo-1' },
  );

  assert.equal(result.success, false);
  assert.match(result.error, /Caption contains wording/);
});

test('sendImageMessage creates a captionless path-only photo message with Auth when App Check is unavailable', async () => {
  const sender = {
    name: 'Alex',
    principalId: 'driver:alex',
    principalType: 'driver',
    isDriver: true,
  };
  const result = await sendImageMessage(
    'tour-photo',
    { photoId: 'photo-1' },
    '',
    sender,
    null,
    {
      messageId: 'img-stable-1',
      idempotencyKey: 'img-stable-1',
      photoId: 'photo-1',
      endpoint: 'https://functions.test/createGroupPhotoChatMessage',
      authInstance: { currentUser: { getIdToken: async () => 'id-token' } },
      appCheckTokenFn: async () => null,
      fetchFn: async (_url, options) => {
        const payload = JSON.parse(options.body);
        assert.equal(payload.photoId, 'photo-1');
        assert.equal(options.headers.Authorization, 'Bearer id-token');
        assert.equal(Object.prototype.hasOwnProperty.call(options.headers, 'x-firebase-appcheck'), false);
        return { ok: true, json: async () => ({ success: true, message: {
          id: 'img-stable-1', schemaVersion: 2, type: 'image', text: '',
          idempotencyKey: 'img-stable-1', photoId: 'photo-1', timestamp: 123,
        } }) };
      },
    },
  );
  await result.serverPromise;

  assert.equal(result.success, true, result.error);
  assert.equal(result.message.photoId, 'photo-1');
  assert.equal(result.message.imageUrl, undefined);
});

const createMockRealtimeDb = (initialData = {}) => {
  const refCalls = [];
  const data = JSON.parse(JSON.stringify(initialData));
  const listeners = new Map();
  const errorListeners = new Map();

  const normalizePath = (path = '') => path.split('/').filter(Boolean);
  const getValue = (path) => normalizePath(path).reduce((acc, part) => (acc == null ? undefined : acc[part]), data);
  const cloneValue = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
  const parseTime = (value) => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const numeric = Number(value);
      if (Number.isFinite(numeric)) return numeric;
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  };
  const applyQuery = (value, queryState = {}) => {
    if (!value || typeof value !== 'object' || !queryState.orderByChild) {
      return value;
    }

    let entries = Object.entries(value).sort((a, b) => {
      const aValue = a[1]?.[queryState.orderByChild];
      const bValue = b[1]?.[queryState.orderByChild];
      const timeDelta = parseTime(aValue) - parseTime(bValue);
      if (timeDelta !== 0) return timeDelta;
      return a[0].localeCompare(b[0]);
    });

    if (queryState.endAt !== undefined) {
      const endMs = parseTime(queryState.endAt);
      entries = entries.filter(([, childValue]) => parseTime(childValue?.[queryState.orderByChild]) <= endMs);
    }

    if (queryState.limitToLast !== undefined) {
      entries = entries.slice(-queryState.limitToLast);
    }

    return entries.reduce((accumulator, [key, childValue]) => {
      accumulator[key] = childValue;
      return accumulator;
    }, {});
  };
  const setValue = (path, value) => {
    const parts = normalizePath(path);
    if (parts.length === 0) {
      throw new Error('Root writes are not supported in test mock');
    }

    let cursor = data;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const key = parts[i];
      if (!cursor[key] || typeof cursor[key] !== 'object') {
        cursor[key] = {};
      }
      cursor = cursor[key];
    }

    const lastKey = parts[parts.length - 1];
    if (value === null) {
      delete cursor[lastKey];
    } else {
      cursor[lastKey] = cloneValue(value);
    }
  };

  const buildSnapshot = (path, queryState = {}) => {
    const value = applyQuery(getValue(path), queryState);
    return {
      key: normalizePath(path).slice(-1)[0] || null,
      val: () => cloneValue(value),
      exists: () => value !== undefined && value !== null,
      forEach: (callback) => {
        if (!value || typeof value !== 'object') return false;
        Object.entries(value).forEach(([childKey, childValue]) => {
          callback({
            key: childKey,
            val: () => cloneValue(childValue),
            exists: () => childValue !== undefined && childValue !== null,
          });
        });
        return false;
      },
    };
  };

  const notifyValueListeners = (path) => {
    const parts = normalizePath(path);
    for (let i = parts.length; i >= 1; i -= 1) {
      const candidate = parts.slice(0, i).join('/');
      const callbacks = listeners.get(candidate) || [];
      callbacks.forEach((callback) => callback(buildSnapshot(candidate)));
    }
  };

  return {
    refCalls,
    data,
    emitListenerError(path, error) {
      (errorListeners.get(path) || []).forEach((callback) => callback(error));
    },
    ref(path) {
      const context = { path, setCalls: [], removeCalls: 0, updateCalls: [], transactionCalls: [], pushCalls: [] };

      context.set = async (value) => {
        context.setCalls.push(cloneValue(value));
        setValue(path, value);
        notifyValueListeners(path);
        return value;
      };

      context.update = async (patch) => {
        context.updateCalls.push(cloneValue(patch));
        const current = getValue(path);
        setValue(path, { ...(current && typeof current === 'object' ? current : {}), ...patch });
        notifyValueListeners(path);
        return patch;
      };

      context.remove = async () => {
        context.removeCalls += 1;
        setValue(path, null);
        notifyValueListeners(path);
      };

      context.once = async () => buildSnapshot(path, context.queryState);

      context.transaction = async (updater) => {
        const current = cloneValue(getValue(path));
        const next = updater(current);
        context.transactionCalls.push({ current, next: cloneValue(next) });
        if (next === undefined) {
          return { committed: false, snapshot: buildSnapshot(path) };
        }
        setValue(path, next === null ? null : next);
        notifyValueListeners(path);
        return { committed: true, snapshot: buildSnapshot(path) };
      };

      context.queryState = {};

      context.on = (eventType, callback, cancelCallback) => {
        assert.equal(eventType, 'value');
        const callbacks = listeners.get(path) || [];
        callbacks.push(callback);
        listeners.set(path, callbacks);
        if (typeof cancelCallback === 'function') {
          const errorCallbacks = errorListeners.get(path) || [];
          errorCallbacks.push(cancelCallback);
          errorListeners.set(path, errorCallbacks);
        }
        callback(buildSnapshot(path, context.queryState));
        return callback;
      };

      context.off = (eventType, callback) => {
        assert.equal(eventType, 'value');
        const callbacks = listeners.get(path) || [];
        listeners.set(path, callbacks.filter((candidate) => candidate !== callback));
      };

      context.orderByChild = (child) => {
        context.queryState.orderByChild = child;
        return context;
      };
      context.endAt = (value) => {
        context.queryState.endAt = value;
        return context;
      };
      context.limitToLast = (limit) => {
        context.queryState.limitToLast = limit;
        return context;
      };
      context.onDisconnect = () => ({
        remove: async () => {
          context.onDisconnectRemove = true;
        },
        cancel: async () => {
          context.onDisconnectCancel = true;
        },
        update: async (patch) => {
          context.onDisconnectUpdate = cloneValue(patch);
          return patch;
        },
      });

      context.push = () => {
        const key = `msg-${context.pushCalls.length + 1}`;
        const refObject = {
          key,
          async set(value) {
            context.setCalls.push(cloneValue(value));
            setValue(`${path}/${key}`, value);
            notifyValueListeners(`${path}/${key}`);
            return value;
          },
        };

        context.pushCalls.push(refObject);
        return refObject;
      };

      refCalls.push(context);
      return context;
    },
  };
};

test('notification target lookup reads one exact message without scanning chat history', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-target': {
        messages: {
          'message-target': {
            text: 'Important pickup update',
            timestamp: '2026-08-13T08:00:00.000Z',
          },
        },
      },
    },
  });

  const result = await getChatMessageById({
    tourId: 'tour-target',
    messageId: 'message-target',
    dbInstance: mockDb,
  });

  assert.equal(result.success, true);
  assert.equal(result.message.id, 'message-target');
  assert.equal(result.message.text, 'Important pickup update');
  assert.equal(mockDb.refCalls.length, 1);
  assert.equal(mockDb.refCalls[0].path, 'chats/tour-target/messages/message-target');

  const unsafe = await getChatMessageById({
    tourId: 'tour-target',
    messageId: '../message-target',
    dbInstance: mockDb,
  });
  assert.equal(unsafe.success, false);
});

const assertNoReactionParentWrites = (refCalls, tourId, messageId, emoji) => {
  const forbiddenPaths = new Set([
    `chats/${tourId}/messages/${messageId}`,
    `chats/${tourId}/messages/${messageId}/reactions`,
    `chats/${tourId}/messages/${messageId}/reactions/${emoji}`,
  ]);

  refCalls.forEach((refCall) => {
    const performedWrite = refCall.setCalls.length > 0
      || refCall.removeCalls > 0
      || refCall.updateCalls.length > 0;
    if (!performedWrite) {
      return;
    }

    assert.equal(
      forbiddenPaths.has(refCall.path),
      false,
      `Forbidden parent write used: ${refCall.path}`
    );
  });
};

test('sendMessage builds payload with sender info and driver flag', async () => {
  const mockDb = createMockRealtimeDb();
  const senderInfo = { name: 'Alex', userId: 'driver:alex', principalType: 'driver', isDriver: true };

  const result = await sendMessage('tour-123', ' Hello ', senderInfo, mockDb);

  assert.equal(result.success, true);
  assert.ok(result.message.id);
  assert.equal(result.message.text, 'Hello');
  assert.equal(result.message.senderName, 'Alex');
  assert.equal(result.message.senderId, 'driver:alex');
  assert.equal(result.message.senderStableId, 'driver:alex');
  assert.equal(result.message.isDriver, true);
  assert.ok(new Date(result.message.timestamp).getTime());

  const refCall = mockDb.refCalls[0];
  assert.ok(refCall);
  const written = refCall.transactionCalls[0].next;
  assert.equal(written.schemaVersion, 2);
  assert.equal(written.text, 'Hello');
  assert.equal(written.senderName, 'Alex');
  assert.equal(written.senderId, 'driver:alex');
  assert.equal(written.senderStableId, 'driver:alex');
  assert.deepEqual(written.timestamp, { '.sv': 'timestamp' });
  assert.equal(written.idempotencyKey, result.message.id);
  assert.equal(written.isDriver, true);
});

test('sendMessage rejects empty content', async () => {
  const mockDb = createMockRealtimeDb();

  const result = await sendMessage('tour-abc', '   ', { name: 'Tester' }, mockDb);

  assert.equal(result.success, false);
  assert.ok(mockDb.refCalls.length === 0);
});

test('sendMessage persists sanitized reply context metadata', async () => {
  const mockDb = createMockRealtimeDb();
  const senderInfo = {
    name: 'Jamie',
    userId: 'passenger-9',
    principalType: 'passenger',
    stablePassengerId: 'passenger-9',
    isDriver: false,
  };

  const result = await sendMessage('tour-reply', 'Following up', senderInfo, mockDb, {
    replyTo: {
      messageId: 'msg-42',
      idempotencyKey: 'offline-msg-42',
      senderName: 'Driver Bondy',
      previewText: '  Please be at the pickup point by 08:15 AM.  ',
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.message.replyTo.messageId, 'msg-42');
  assert.equal(result.message.replyTo.idempotencyKey, 'offline-msg-42');
  assert.equal(result.message.replyTo.senderName, 'Driver Bondy');
  assert.equal(result.message.replyTo.previewText, 'Please be at the pickup point by 08:15 AM.');

  const refCall = mockDb.refCalls[0];
  assert.ok(refCall);
  assert.deepEqual(refCall.transactionCalls[0].next.replyTo, {
    messageId: 'msg-42',
    idempotencyKey: 'offline-msg-42',
    senderName: 'Driver Bondy',
    previewText: 'Please be at the pickup point by 08:15 AM.',
  });
});

test('sendMessage rejects passenger writes without stable sender identity once principal is known', async () => {
  const mockDb = createMockRealtimeDb();
  const senderInfo = {
    name: 'Morgan',
    userId: 'uid-missing-stable-1',
    principalType: 'passenger',
    isDriver: false,
  };

  const result = await sendMessage('tour-missing-stable', 'Hello', senderInfo, mockDb);

  assert.equal(result.success, false);
  assert.match(result.error, /senderStableId is required/i);
  assert.equal(mockDb.refCalls.length, 0);
});

test('sendInternalDriverMessage writes senderStableId for driver principals when explicit stable id is not provided', async () => {
  const mockDb = createMockRealtimeDb();
  const senderInfo = {
    name: 'Driver Bondy',
    principalId: 'driver:BONDY',
    principalType: 'driver',
    isDriver: true,
  };

  const result = await sendInternalDriverMessage('tour-internal', 'Ops check-in', senderInfo, mockDb, {
    messageId: 'int-driver-1',
  });

  assert.equal(result.success, true);
  const writeRef = mockDb.refCalls.find((refCall) => refCall.path === 'internal_chats/tour-internal/messages/int-driver-1');
  assert.ok(writeRef);
  assert.equal(writeRef.transactionCalls.length, 1);
  assert.equal(writeRef.transactionCalls[0].next.senderType, 'driver');
  assert.equal(writeRef.transactionCalls[0].next.senderStableId, 'driver:BONDY');
});


test('markChatAsRead writes timestamp to chat lastRead path', async () => {
  const mockDb = createMockRealtimeDb();

  const result = await markChatAsRead('tour-77', 'user-22', mockDb);

  assert.equal(result.success, true);
  const refCall = mockDb.refCalls[0];
  assert.equal(refCall.path, 'chats/tour-77/lastRead/user-22');
  assert.deepEqual(refCall.setCalls[0], { '.sv': 'timestamp' });
});

test('markInternalChatAsRead writes timestamp to internal chat lastRead path', async () => {
  const mockDb = createMockRealtimeDb();

  const result = await markInternalChatAsRead('tour-88', 'driver:D-3', mockDb);

  assert.equal(result.success, true);
  const refCall = mockDb.refCalls[0];
  assert.equal(refCall.path, 'internal_chats/tour-88/lastRead/driver:D-3');
  assert.deepEqual(refCall.setCalls[0], { '.sv': 'timestamp' });
});

test('chat replay uses one deterministic Firebase key and never duplicates an acknowledged message', async () => {
  const mockDb = createMockRealtimeDb();
  const senderInfo = {
    name: 'Jamie',
    principalId: 'passenger-9',
    principalType: 'passenger',
    stablePassengerId: 'passenger-9',
  };
  const payload = {
    tourId: 'tour-idempotent',
    messageId: 'msg-stable-1',
    idempotencyKey: 'msg-stable-1',
    text: 'Only once',
    timestamp: '2026-08-13T09:00:00.000Z',
    senderInfo,
  };

  const first = await sendMessageDirect(payload, mockDb);
  const replay = await sendMessageDirect(payload, mockDb);

  assert.equal(first.success, true);
  assert.equal(replay.success, true);
  assert.deepEqual(Object.keys(mockDb.data.chats['tour-idempotent'].messages), ['msg-stable-1']);
  const writes = mockDb.refCalls.filter((call) => call.path === 'chats/tour-idempotent/messages/msg-stable-1');
  assert.equal(writes.length, 2);
  assert.equal(writes[0].transactionCalls[0].next.idempotencyKey, 'msg-stable-1');
  assert.equal(writes[1].transactionCalls[0].next, null);
});

test('chat rejects mismatched message and idempotency identities before writing', async () => {
  const mockDb = createMockRealtimeDb();
  const result = await sendMessageDirect({
    tourId: 'tour-idempotent',
    messageId: 'msg-one',
    idempotencyKey: 'msg-two',
    text: 'Mismatch',
    senderInfo: {
      name: 'Jamie',
      principalId: 'passenger-9',
      principalType: 'passenger',
      stablePassengerId: 'passenger-9',
    },
  }, mockDb);

  assert.equal(result.success, false);
  assert.match(result.error, /idempotency key must match/i);
  assert.equal(mockDb.refCalls.length, 0);
});

test('message deletion is owner-only and clears retained photo download URLs', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-delete': {
        messages: {
          'img-1': {
            senderId: 'passenger-1',
            senderStableId: 'passenger-1',
            text: '',
            type: 'image',
            imageUrl: 'https://example.com/full.jpg',
            thumbnailUrl: 'https://example.com/thumb.jpg',
          },
        },
      },
    },
  });

  const denied = await deleteMessage('tour-delete', 'img-1', 'driver:BONDY', true, mockDb);
  assert.equal(denied.success, false);

  const allowed = await deleteMessage('tour-delete', 'img-1', 'passenger-1', false, mockDb);
  assert.equal(allowed.success, true);
  const messageRefs = mockDb.refCalls.filter((call) => call.path === 'chats/tour-delete/messages/img-1');
  assert.equal(messageRefs[0].updateCalls.length, 0);
  assert.deepEqual(messageRefs[1].updateCalls[0], {
    deleted: true,
    text: '',
    imageUrl: null,
    thumbnailUrl: null,
    deletedAt: messageRefs[1].updateCalls[0].deletedAt,
    deletedBy: 'passenger-1',
  });
});

test('internal driver typing and presence use internal chat status paths', async () => {
  const mockDb = createMockRealtimeDb();
  const sessionId = 'sess_v1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const statusOptions = {
    scope: 'internal',
    sessionScope: {
      authUid: 'uid_driver_bondy',
      sessionId,
      principalId: 'driver:BONDY',
      role: 'driver',
      tourId: 'tour-internal',
    },
  };

  const typingResult = await setTypingStatus(
    'tour-internal',
    'driver:BONDY',
    'Driver Bondy',
    true,
    true,
    mockDb,
    statusOptions
  );
  const presenceResult = await setOnlinePresence(
    'tour-internal',
    'driver:BONDY',
    'Driver Bondy',
    true,
    true,
    mockDb,
    statusOptions
  );

  assert.equal(typingResult.success, true);
  assert.equal(presenceResult.success, true);
  assert.equal(mockDb.refCalls[0].path, `chat_typing_sessions/internal/${sessionId}`);
  assert.equal(mockDb.refCalls[1].path, `chat_presence_sessions/internal/${sessionId}`);
  assert.equal(mockDb.refCalls[0].setCalls[0].isDriver, true);
  assert.equal(mockDb.refCalls[1].setCalls[0].isDriver, true);
  assert.equal(mockDb.refCalls[0].setCalls[0].actorKey, 'driver:BONDY');
  assert.equal(mockDb.refCalls[1].onDisconnectRemove, true);
});

test('internal chat status subscriptions read internal typing and presence paths', () => {
  const mockDb = createMockRealtimeDb({
    internal_chats: {
      'tour-internal': {
        typing: {
          'driver:BONDY': {
            name: 'Driver Bondy',
            isDriver: true,
            timestamp: Date.now(),
          },
        },
        presence: {
          'driver:BONDY': {
            name: 'Driver Bondy',
            isDriver: true,
            online: true,
            lastSeen: Date.now(),
          },
        },
      },
    },
  });

  const typingUpdates = [];
  const presenceUpdates = [];
  const unsubscribeTyping = subscribeToTypingIndicators('tour-internal', 'driver:OTHER', (users) => {
    typingUpdates.push(users);
  }, mockDb, { scope: 'internal' });
  const unsubscribePresence = subscribeToPresence('tour-internal', (presence) => {
    presenceUpdates.push(presence);
  }, mockDb, { scope: 'internal' });

  assert.equal(mockDb.refCalls[0].path, 'internal_chats/tour-internal/typing');
  assert.equal(mockDb.refCalls[1].path, 'internal_chats/tour-internal/presence');
  assert.deepEqual(typingUpdates[0].map((user) => user.userId), ['driver:BONDY']);
  assert.equal(presenceUpdates[0].onlineCount, 1);

  unsubscribeTyping();
  unsubscribePresence();
});

test('toggleReaction toggles exclusively from canonical user leaf and never writes message parent', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-1': {
        messages: {
          'msg-1': {
            text: 'Hello',
            reactions: {
              '👍': { 'user-1': true },
            },
          },
        },
      },
    },
  });

  const addResult = await toggleReaction('tour-1', 'msg-1', '👍', 'user-2', mockDb);
  assert.equal(addResult.success, true);
  assert.equal(addResult.action, 'added');
  assert.ok(
    mockDb.refCalls.some(
      (refCall) =>
        refCall.path === 'chats/tour-1/messages/msg-1/reactions/👍/user-2'
        && refCall.setCalls.includes(true)
    )
  );
  assert.ok(addResult.users.includes('user-1'));
  assert.ok(addResult.users.includes('user-2'));
  assert.deepEqual(addResult.reactions, { '👍': ['user-1', 'user-2'] });

  const removeResult = await toggleReaction('tour-1', 'msg-1', '👍', 'user-1', mockDb);
  assert.equal(removeResult.success, true);
  assert.equal(removeResult.action, 'removed');
  assert.ok(
    mockDb.refCalls.some(
      (refCall) =>
        refCall.path === 'chats/tour-1/messages/msg-1/reactions/👍/user-1'
        && refCall.removeCalls === 1
    )
  );
  assert.ok(
    mockDb.refCalls.every(
      (refCall) => refCall.path !== 'chats/tour-1/messages/msg-1'
    )
  );
});

test('toggleReaction forceAction add keeps an existing reaction applied', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-force': {
        messages: {
          'msg-heart': {
            text: 'Hello',
            reactions: {
              heart: {
                'user-1': true,
              },
            },
          },
        },
      },
    },
  });

  const result = await toggleReaction(
    'tour-force',
    'msg-heart',
    'heart',
    'user-1',
    mockDb,
    { forceAction: 'add' }
  );

  assert.equal(result.success, true);
  assert.equal(result.action, 'added');
  assert.equal(
    mockDb.data.chats['tour-force'].messages['msg-heart'].reactions.heart['user-1'],
    true
  );
  assert.ok(
    mockDb.refCalls.some(
      (refCall) =>
        refCall.path === 'chats/tour-force/messages/msg-heart/reactions/heart/user-1'
        && refCall.setCalls.includes(true)
    )
  );
  assert.ok(
    mockDb.refCalls.every(
      (refCall) =>
        refCall.path !== 'chats/tour-force/messages/msg-heart/reactions/heart/user-1'
        || refCall.removeCalls === 0
    )
  );
});

test('addReaction and removeReaction are idempotent against map-backed reactions', async () => {
  const mockDb = createMockRealtimeDb();

  const firstAdd = await addReaction('tour-2', 'msg-9', '🎉', 'driver-1', mockDb);
  const secondAdd = await addReaction('tour-2', 'msg-9', '🎉', 'driver-1', mockDb);
  assert.equal(firstAdd.success, true);
  assert.equal(secondAdd.success, true);
  const addLeafWrites = mockDb.refCalls.filter(
    (refCall) => refCall.path === 'chats/tour-2/messages/msg-9/reactions/🎉/driver-1'
  );
  assert.equal(addLeafWrites.length, 2);
  assert.deepEqual(addLeafWrites.map((refCall) => refCall.setCalls), [[true], [true]]);
  assert.ok(
    mockDb.refCalls.every(
      (refCall) => refCall.path !== 'chats/tour-2/messages/msg-9/reactions/🎉'
        && refCall.path !== 'chats/tour-2/messages/msg-9/reactions'
        && refCall.path !== 'chats/tour-2/messages/msg-9'
    )
  );
  assert.deepEqual(mockDb.data.chats['tour-2'].messages['msg-9'].reactions['🎉'], {
    'driver-1': true,
  });

  const firstRemove = await removeReaction('tour-2', 'msg-9', '🎉', 'driver-1', mockDb);
  const secondRemove = await removeReaction('tour-2', 'msg-9', '🎉', 'driver-1', mockDb);
  assert.equal(firstRemove.success, true);
  assert.equal(secondRemove.success, true);
  const removeLeafWrites = mockDb.refCalls.filter(
    (refCall) => refCall.path === 'chats/tour-2/messages/msg-9/reactions/🎉/driver-1'
  );
  assert.equal(removeLeafWrites.length, 4);
  assert.equal(removeLeafWrites[2].removeCalls, 1);
  assert.equal(removeLeafWrites[3].removeCalls, 1);
  assert.ok(
    mockDb.refCalls.every(
      (refCall) => refCall.path !== 'chats/tour-2/messages/msg-9/reactions/🎉'
        && refCall.path !== 'chats/tour-2/messages/msg-9/reactions'
        && refCall.path !== 'chats/tour-2/messages/msg-9'
    )
  );
  assert.ok(
    mockDb.data.chats['tour-2'].messages['msg-9'].reactions?.['🎉'] === undefined
      || Object.keys(mockDb.data.chats['tour-2'].messages['msg-9'].reactions?.['🎉'] || {}).length === 0
  );
});

test('addReaction sets exact reaction leaf ref to true', async () => {
  const mockDb = createMockRealtimeDb();

  const result = await addReaction('tour-10', 'msg-1', '🔥', 'user-7', mockDb);

  assert.equal(result.success, true);
  assert.equal(mockDb.refCalls.length, 1);
  assert.equal(mockDb.refCalls[0].path, 'chats/tour-10/messages/msg-1/reactions/🔥/user-7');
  assert.deepEqual(mockDb.refCalls[0].setCalls, [true]);
});

test('removeReaction removes exact reaction leaf ref', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-10': {
        messages: {
          'msg-1': {
            reactions: {
              '🔥': {
                'user-7': true,
              },
            },
          },
        },
      },
    },
  });

  const result = await removeReaction('tour-10', 'msg-1', '🔥', 'user-7', mockDb);

  assert.equal(result.success, true);
  assert.equal(mockDb.refCalls.length, 1);
  assert.equal(mockDb.refCalls[0].path, 'chats/tour-10/messages/msg-1/reactions/🔥/user-7');
  assert.equal(mockDb.refCalls[0].removeCalls, 1);
  assert.equal(
    mockDb.data.chats['tour-10'].messages['msg-1'].reactions?.['🔥']?.['user-7'],
    undefined
  );
});

test('reaction methods never write to reaction parent or message parent paths', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-guard': {
        messages: {
          'msg-guard': {
            reactions: {
              '👍': {
                'user-a': true,
              },
            },
          },
        },
      },
    },
  });

  await addReaction('tour-guard', 'msg-guard', '👍', 'user-b', mockDb);
  await removeReaction('tour-guard', 'msg-guard', '👍', 'user-a', mockDb);
  await toggleReaction('tour-guard', 'msg-guard', '👍', 'user-c', mockDb);
  await toggleReaction('tour-guard', 'msg-guard', '👍', 'user-c', mockDb);

  const leafPath = 'chats/tour-guard/messages/msg-guard/reactions/👍';
  const allWritePaths = mockDb.refCalls
    .filter((refCall) => refCall.setCalls.length > 0 || refCall.removeCalls > 0 || refCall.updateCalls.length > 0)
    .map((refCall) => refCall.path);

  assert.ok(allWritePaths.every((path) => path.startsWith(`${leafPath}/`)));
  assertNoReactionParentWrites(mockDb.refCalls, 'tour-guard', 'msg-guard', '👍');
});

test('subscribeToChatMessages uses a bounded timestamp query by default', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-bounded': {
        messages: {
          old: { text: 'old', timestamp: '2026-03-18T09:00:00.000Z' },
          recent: { text: 'recent', timestamp: '2026-03-18T10:00:00.000Z' },
        },
      },
    },
  });

  const updates = [];
  const unsubscribe = subscribeToChatMessages('tour-bounded', (messages) => {
    updates.push(messages);
  }, mockDb);

  assert.equal(mockDb.refCalls[0].path, 'chats/tour-bounded/messages');
  assert.equal(mockDb.refCalls[0].queryState.orderByChild, 'timestamp');
  assert.equal(mockDb.refCalls[0].queryState.limitToLast, 80);
  assert.deepEqual(updates[0].map((message) => message.id), ['old', 'recent']);
  unsubscribe();
});

test('chat subscriptions accept custom limits and internal chat uses the same bounded query', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-limit': {
        messages: {
          first: { text: 'first', timestamp: '2026-03-18T09:00:00.000Z' },
          second: { text: 'second', timestamp: '2026-03-18T09:01:00.000Z' },
          third: { text: 'third', timestamp: '2026-03-18T09:02:00.000Z' },
        },
      },
    },
    internal_chats: {
      'tour-limit': {
        messages: {
          intFirst: { text: 'first', timestamp: '2026-03-18T09:00:00.000Z' },
          intSecond: { text: 'second', timestamp: '2026-03-18T09:01:00.000Z' },
        },
      },
    },
  });

  const groupUpdates = [];
  const internalUpdates = [];
  const unsubscribeGroup = subscribeToChatMessages('tour-limit', (messages) => {
    groupUpdates.push(messages);
  }, mockDb, { limit: 2 });
  const unsubscribeInternal = subscribeToInternalDriverChat('tour-limit', (messages) => {
    internalUpdates.push(messages);
  }, mockDb, { limit: 1 });

  assert.equal(mockDb.refCalls[0].queryState.limitToLast, 2);
  assert.deepEqual(groupUpdates[0].map((message) => message.id), ['second', 'third']);
  assert.equal(mockDb.refCalls[1].path, 'internal_chats/tour-limit/messages');
  assert.equal(mockDb.refCalls[1].queryState.orderByChild, 'timestamp');
  assert.equal(mockDb.refCalls[1].queryState.limitToLast, 1);
  assert.deepEqual(internalUpdates[0].map((message) => message.id), ['intSecond']);

  unsubscribeGroup();
  unsubscribeInternal();
});

test('getChatMessagesPage returns older normalized messages without duplicating cursor', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-page': {
        messages: {
          msg1: {
            text: 'one',
            timestamp: '2026-03-18T09:00:00.000Z',
            reactions: { '👍': { userA: true } },
          },
          msg2: { text: 'two', timestamp: '2026-03-18T09:01:00.000Z' },
          msg3: { text: 'three', timestamp: '2026-03-18T09:02:00.000Z' },
          msg4: { text: 'four', timestamp: '2026-03-18T09:03:00.000Z' },
        },
      },
    },
  });

  const result = await getChatMessagesPage({
    tourId: 'tour-page',
    beforeTimestamp: '2026-03-18T09:03:00.000Z',
    beforeMessageId: 'msg4',
    limit: 2,
    dbInstance: mockDb,
  });

  assert.equal(result.success, true);
  assert.deepEqual(result.messages.map((message) => message.id), ['msg2', 'msg3']);
  assert.deepEqual(result.messages[0].reactions, {});
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.nextCursor, {
    beforeTimestamp: '2026-03-18T09:01:00.000Z',
    beforeMessageId: 'msg2',
  });
});

test('getChatMessagesPage returns failure contract when database is unavailable', async () => {
  const result = await getChatMessagesPage({
    tourId: 'tour-page',
    dbInstance: null,
  });

  assert.equal(result.success, false);
  assert.deepEqual(result.messages, []);
});

test('subscribeToChatMessages normalizes reaction maps for the UI', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-3': {
        messages: {
          'msg-1': {
            text: 'Hi',
            timestamp: '2026-03-18T09:00:00.000Z',
            reactions: {
              '❤️': {
                'user-1': true,
                'user-2': true,
                ignored: false,
              },
            },
          },
        },
      },
    },
  });

  const updates = [];
  const unsubscribe = subscribeToChatMessages('tour-3', (messages) => {
    updates.push(messages);
  }, mockDb);

  assert.equal(typeof unsubscribe, 'function');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0][0].reactions, {
    '❤️': ['user-1', 'user-2'],
  });

  unsubscribe();
});

test('chat listener errors preserve the last successful conversation snapshot', () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-resilient': {
        messages: {
          'msg-1': {
            text: 'Still visible',
            timestamp: '2026-03-18T09:00:00.000Z',
          },
        },
      },
    },
  });
  const updates = [];
  const errors = [];

  const unsubscribe = subscribeToChatMessages(
    'tour-resilient',
    (messages) => updates.push(messages),
    mockDb,
    { onError: (error) => errors.push(error) },
  );

  mockDb.emitListenerError('chats/tour-resilient/messages', new Error('temporary disconnect'));

  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].map((message) => message.id), ['msg-1']);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /temporary disconnect/);
  unsubscribe();
});

test('internal chat listener errors preserve the last successful conversation snapshot', () => {
  const mockDb = createMockRealtimeDb({
    internal_chats: {
      'tour-internal-resilient': {
        messages: {
          'int-1': {
            text: 'Operational update',
            timestamp: '2026-03-18T09:00:00.000Z',
          },
        },
      },
    },
  });
  const updates = [];
  const errors = [];

  const unsubscribe = subscribeToInternalDriverChat(
    'tour-internal-resilient',
    (messages) => updates.push(messages),
    mockDb,
    { onError: (error) => errors.push(error) },
  );

  mockDb.emitListenerError('internal_chats/tour-internal-resilient/messages', new Error('permission refresh'));

  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].map((message) => message.id), ['int-1']);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /permission refresh/);
  unsubscribe();
});

test('chat subscriptions normalize canonical maps and ignore malformed reaction payloads', async () => {
  const mockDb = createMockRealtimeDb({
    chats: {
      'tour-4': {
        messages: {
          'msg-array': {
            text: 'array',
            timestamp: '2026-03-18T09:00:00.000Z',
            reactions: {
              '👍': ['user-2', '', ' user-1 ', 'user-2'],
            },
          },
          'msg-map': {
            text: 'map',
            timestamp: '2026-03-18T09:01:00.000Z',
            reactions: {
              '❤️': {
                ' user-3 ': true,
                '': true,
                ignored: false,
              },
            },
          },
          'msg-bad': {
            text: 'bad',
            timestamp: '2026-03-18T09:02:00.000Z',
            reactions: {
              '🎉': 'not-an-array-or-map',
            },
          },
        },
      },
    },
    internal_chats: {
      'tour-4': {
        messages: {
          'int-1': {
            text: 'internal',
            timestamp: '2026-03-18T09:03:00.000Z',
            reactions: {
              '🔥': {
                'driver-b': true,
                'driver-a': true,
              },
            },
          },
        },
      },
    },
  });

  const groupUpdates = [];
  const unsubscribeGroup = subscribeToChatMessages('tour-4', (messages) => {
    groupUpdates.push(messages);
  }, mockDb);

  const internalUpdates = [];
  const unsubscribeInternal = subscribeToInternalDriverChat('tour-4', (messages) => {
    internalUpdates.push(messages);
  }, mockDb);

  assert.equal(groupUpdates.length, 1);
  const latestGroup = groupUpdates[0];
  assert.deepEqual(latestGroup.find((msg) => msg.id === 'msg-array')?.reactions, {});
  assert.deepEqual(latestGroup.find((msg) => msg.id === 'msg-map')?.reactions, {
    '❤️': ['user-3'],
  });
  assert.deepEqual(latestGroup.find((msg) => msg.id === 'msg-bad')?.reactions, {});

  assert.equal(internalUpdates.length, 1);
  assert.deepEqual(internalUpdates[0][0].reactions, {
    '🔥': ['driver-a', 'driver-b'],
  });

  unsubscribeGroup();
  unsubscribeInternal();
});

test('a failed message requeued offline keeps one ID and can replay again', async () => {
  const queue = require('../services/offlineSyncService');
  const scope = { principalId: 'driver:TEST', role: 'driver', tourId: 'TEST_RETRY' };
  const sender = { principalId: scope.principalId, principalType: 'driver', name: 'Test', isDriver: true };
  const db = { ref: () => ({ transaction: async (_updater, _complete, local) => {
    assert.equal(local, false);
    throw new Error('permission denied');
  } }) };
  const options = { messageId: 'retry-once' };
  try {
    const failure = await sendInternalDriverMessage(scope.tourId, 'First', sender, db, options);
    assert.equal(failure.durable, true);
    assert.equal(failure.error, 'permission denied');
    assert.equal((await queue.getQueuedActions({ scope })).data[0].status, 'failed');
    const collision = await sendInternalDriverMessage(scope.tourId, 'Different', sender, db, options);
    assert.equal(collision.success, false);
    const result = await sendInternalDriverMessage(scope.tourId, 'First', sender, db, { ...options, online: false });
    assert.equal(result.queued, true);
    const remaining = (await queue.getQueuedActions({ scope })).data;
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].status, 'queued');
    assert.equal(remaining[0].id, options.messageId);
    assert.equal(result.message.timestamp, failure.message.timestamp);
  } finally {
    await queue.purgeActionsForScope({ scope });
  }
});

test('invalid message identity and passenger requests to the driver room fail before queuing', async () => {
  const sender = { name: 'Test', userId: 'pax', stablePassengerId: 'pax', principalType: 'passenger' };
  const options = { online: false, onDurable: () => assert.fail('invalid action was saved') };
  const rejected = await sendInternalDriverMessage('TEST', 'Private', sender, null, options);
  assert.match(rejected.error, /driver identity/i);
  const mismatch = await sendMessage('TEST', 'Group', sender, null, { ...options, messageId: 'msg-a', idempotencyKey: 'msg-b' });
  assert.match(mismatch.error, /idempotency key/i);
});

test('a queue read failure after persistence cannot turn a saved message into a duplicate draft', async () => {
  const queue = require('../services/offlineSyncService');
  const { storage, QUEUE_KEY } = require('../services/offline-sync/offlineSyncContext');
  const scope = { principalId: 'driver:ACK', role: 'driver', tourId: 'TEST_ACK' };
  const sender = { principalId: scope.principalId, principalType: 'driver', name: 'Test', isDriver: true };
  const read = storage.getItemAsync;
  const write = storage.setItemAsync;
  let published = false;
  let cleared = 0;
  try {
    storage.setItemAsync = async (key, value) => {
      await write(key, value);
      if (key === QUEUE_KEY) published = true;
    };
    storage.getItemAsync = async key => {
      if (published) throw new Error('temporary storage read failure');
      return read(key);
    };
    const result = await sendMessage(scope.tourId, 'Once', sender, undefined, {
      online: false, messageId: 'ack-1', onDurable: () => { cleared++; },
    });
    assert.equal(published, true);
    assert.equal(result.queued, true);
    assert.equal(cleared, 1);
  } finally {
    storage.getItemAsync = read;
    storage.setItemAsync = write;
    await queue.purgeActionsForScope({ scope });
  }
});
