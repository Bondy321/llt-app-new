import { useEffect, useRef } from 'react';
import { subscribeToChatMessages, subscribeToInternalDriverChat } from '../../services/chatService';
import logger from '../../services/loggerService';
import {
  mergeMessagesById, LIVE_CHAT_MESSAGE_LIMIT, summarizeMessagesForReactionDebug, logChatReactionDebug,
  getMessageModerationSenderKey, isMessageOwnedByCurrentSession
} from './chatShared';

const STARTUP_TIMEOUT_MS = 12000;
const RETRY_DELAYS = [2000, 6000, 15000];

export default function useChatSubscriptionLifecycle(context, late) {
  const {
    authUid, principalId, currentReactionUserIds, getMessageTimestamp, internalDriverChat,
    isAtBottomRef, lastLiveMessageCursorRef, scrollToBottom, setChatLoadError,
    setHasMoreHistory, setLoading, setMessages, setNewMessagesCount,
    subscriptionRevision, tourId, isConnected = true,
  } = context;
  const scopeKey = JSON.stringify([authUid, principalId, tourId, internalDriverChat]);
  const activeScope = useRef(scopeKey);
  activeScope.current = scopeKey;
  const previousLive = useRef(null);
  const historyCursorRef = useRef(null);
  const knownScope = useRef(null);
  const latestContext = useRef(context);
  latestContext.current = context;

  useEffect(() => {
    if (knownScope.current !== scopeKey) {
      knownScope.current = scopeKey;
      previousLive.current = null;
      historyCursorRef.current = null;
      lastLiveMessageCursorRef.current = null;
      isAtBottomRef.current = true;
      setMessages([]);
      setHasMoreHistory(false);
      setNewMessagesCount(0);
      setLoading(Boolean(tourId && isConnected));
      setChatLoadError('');
    }
    if (!tourId) return undefined;
    let active = true;
    let generation = 0;
    let failures = 0;
    let timer;
    let unsubscribe;
    const subscribeFn = internalDriverChat ? subscribeToInternalDriverChat : subscribeToChatMessages;
    const inScope = () => active && activeScope.current === scopeKey;
    const receive = newMessages => {
      clearTimeout(timer);
      failures = 0;
      setChatLoadError('');
      logChatReactionDebug('chat_reaction_subscription_received', {
        tourId,
        chatType: internalDriverChat ? 'internal' : 'group',
        ...summarizeMessagesForReactionDebug(newMessages, currentReactionUserIds)
      });
      const previous = previousLive.current;
      const oldest = newMessages[0];
      const live = new Map(newMessages.map(row => [row.id, row]));
      const retired = new Set();
      let overlap = false;
      previous?.forEach((row, id) => {
        if (live.has(id)) {
          overlap = true;
          return;
        }
        // Rows evicted at the oldest edge of a full query remain loaded history.
        if (newMessages.length < LIVE_CHAT_MESSAGE_LIMIT || getMessageTimestamp(row) > getMessageTimestamp(oldest)
          || (getMessageTimestamp(row) === getMessageTimestamp(oldest) && id >= oldest.id)) retired.add(id);
      });
      previousLive.current = live;
      setMessages(existing => mergeMessagesById(existing.filter(row => !retired.has(row.id)), newMessages));

      // A notification can fetch a single very old message. Page from the
      // contiguous live/history boundary, never that detached row or a draft.
      if (!previous || !overlap || (!historyCursorRef.current?.paged && retired.has(historyCursorRef.current?.beforeMessageId))) {
        historyCursorRef.current = oldest ? {
          beforeTimestamp: oldest.timestampRaw ?? oldest.timestamp,
          beforeMessageId: oldest.id,
        } : null;
        setHasMoreHistory(newMessages.length >= LIVE_CHAT_MESSAGE_LIMIT);
      }
      setLoading(false);
      const latest = newMessages[newMessages.length - 1];
      const last = lastLiveMessageCursorRef.current;
      const newer = row => !last || getMessageTimestamp(row) >= last.timestamp;
      if (!isAtBottomRef.current && previous) {
        const { canonicalIdentity, hiddenMessageIds, mutedSenderIds } = latestContext.current;
        const added = newMessages.filter(row =>
          !previous.has(row.id) && newer(row) && !row.deleted && !row.isDeleted
          && !hiddenMessageIds?.[row.id] && !mutedSenderIds?.[getMessageModerationSenderKey(row)]
          && !isMessageOwnedByCurrentSession(row, canonicalIdentity)
        ).length;
        if (added > 0) setNewMessagesCount(count => count + added);
      }
      if (latest && newer(latest)) {
        lastLiveMessageCursorRef.current = { id: latest.id, timestamp: getMessageTimestamp(latest) };
        if (isAtBottomRef.current && !previous?.has(latest.id) && !late.current.isJumpingToMessage?.()) {
          scrollToBottom(Boolean(previous));
        }
      }
    };
    const connect = () => {
      if (!inScope()) return;
      unsubscribe?.();
      const attempt = ++generation;
      const current = () => inScope() && attempt === generation;
      const failed = error => {
        if (!current()) return;
        clearTimeout(timer);
        generation += 1;
        unsubscribe?.();
        logger.warn('ChatScreen', 'Chat live subscription failed', {
          chatType: internalDriverChat ? 'internal' : 'group', code: error?.code || 'unknown'
        });
        setLoading(false);
        setChatLoadError('Messages are temporarily unavailable. Check your connection and retry.');
        if (isConnected && failures < RETRY_DELAYS.length) {
          timer = setTimeout(connect, RETRY_DELAYS[failures++]);
        }
      };
      // Listen offline too, so cached data can still be displayed.
      if (isConnected) timer = setTimeout(() => failed({ code: 'startup_timeout' }), STARTUP_TIMEOUT_MS);
      else if (!previousLive.current) {
        setLoading(false);
        setChatLoadError('');
      }
      try {
        unsubscribe = subscribeFn(tourId, rows => { if (current()) receive(rows); }, undefined, {
          limit: LIVE_CHAT_MESSAGE_LIMIT, onError: failed,
        });
      } catch (error) {
        failed(error);
      }
    };
    connect();
    return () => {
      active = false;
      clearTimeout(timer);
      unsubscribe?.();
    };
  }, [scopeKey, tourId, internalDriverChat, isConnected, scrollToBottom, late, getMessageTimestamp,
    currentReactionUserIds, subscriptionRevision, lastLiveMessageCursorRef, setMessages,
    setHasMoreHistory, setNewMessagesCount, setLoading, setChatLoadError, isAtBottomRef]);

  Object.assign(late.current, { historyCursorRef, chatRoomKey: scopeKey });
  return { historyCursorRef };
}
