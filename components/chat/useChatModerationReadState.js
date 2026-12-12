// screens/ChatScreen.js - Premium Chat Experience
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';
import { markChatAsRead, markInternalChatAsRead } from '../../services/chatService';
import logger, { maskIdentifier } from '../../services/loggerService';
import { SCROLL_BOTTOM_THRESHOLD, normalizeTimestamp, isMessageOwnedByCurrentSession, getMessageModerationSenderKey } from "./chatShared";
export default function useChatModerationReadState(context, late) {
  const {
    canonicalIdentity,
    composerHeight,
    currentScrollYRef,
    hiddenMessageIds,
    identityBinding,
    identityBindingSource,
    internalDriverChat,
    isAtBottom,
    isAtBottomRef,
    lastReadMarkAtRef,
    lastSeenTimestamp,
    listBottomSpacerHeight,
    listContentHeightRef,
    listViewportHeightRef,
    messageListRef,
    messages,
    mutedSenderIds,
    passengerStableId,
    principalId,
    readStateRestored,
    readStateStorage,
    readStateStorageKey,
    realtimeActorId,
    setIsAtBottom,
    setLastSeenTimestamp,
    setNewMessagesCount,
    isConnected,
    tourId
  } = context;
  useEffect(() => {
    logger.info('ChatScreen', 'identity_binding_source_selected', {
      source: identityBindingSource,
      hasStableBinding: Boolean(identityBinding?.stablePassengerId),
      tourId,
      principalId: maskIdentifier(principalId),
      passengerStableId: maskIdentifier(passengerStableId)
    });
  }, [identityBinding?.stablePassengerId, identityBindingSource, passengerStableId, principalId, tourId]);
  const canRetryFailedMessageForCurrentSession = useCallback(message => {
    if (!isMessageOwnedByCurrentSession(message, canonicalIdentity)) return false;
    if (!message || typeof message !== 'object') return false;
    if (message.deleted) return false;
    if (message.status !== 'failed') return false;
    if ((message.type || 'text') !== 'text') return false;
    if (typeof message.text !== 'string' || message.text.trim().length === 0) return false;
    return true;
  }, [canonicalIdentity]);
  const getMessageTimestamp = useCallback(message => {
    if (!message) return null;
    return normalizeTimestamp(message.timestampMs ?? message.timestamp);
  }, []);
  const visibleMessages = useMemo(() => messages.filter(message => {
    if (!message?.id) return true;
    if (hiddenMessageIds[message.id]) return false;
    if (isMessageOwnedByCurrentSession(message, canonicalIdentity)) return true;
    const senderKey = getMessageModerationSenderKey(message);
    return !senderKey || mutedSenderIds[senderKey] !== true;
  }), [canonicalIdentity, hiddenMessageIds, messages, mutedSenderIds]);
  const active = useRef(AppState?.currentState == null || AppState.currentState === 'active');
  const readInFlight = useRef(null);
  const readTimer = useRef(null);
  const scrollGeneration = useRef(0);
  const cancelBottomScroll = useCallback(() => { scrollGeneration.current += 1; }, []);
  const markActiveChatRead = useCallback(async ({ force = false } = {}) => {
    if (!tourId || !realtimeActorId || !readStateRestored || !isConnected || !active.current) return;
    if (late.current.loading || late.current.chatLoadError || late.current.isJumpingToMessage?.() || late.current.isSearchOpen) return;
    if (late.current.initialMessageId && late.current.notificationTargetRef.current.status === 'idle') return;
    if (!force && !isAtBottomRef.current) return;
    // A forced jump skips throttling only once scrolling really reaches the bottom.
    if (readInFlight.current || (force && !isAtBottomRef.current)) return;
    let latestTimestamp = null;
    for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
      const row = visibleMessages[index];
      if (row.deleted || row.isDeleted || (row.status && row.status !== 'sent' && row.status !== 'delivered')) continue;
      latestTimestamp = getMessageTimestamp(row);
      if (Number.isFinite(latestTimestamp)) break;
    }
    if (!Number.isFinite(latestTimestamp) || latestTimestamp <= (lastSeenTimestamp || 0)) return;
    clearTimeout(readTimer.current);
    const delay = lastReadMarkAtRef.current + 1500 - Date.now();
    if (!force && delay > 0) {
      readTimer.current = setTimeout(() => late.current.markActiveChatRead(), delay);
      return;
    }
    const request = {};
    readInFlight.current = request;
    lastReadMarkAtRef.current = Date.now();
    try {
      const markRead = internalDriverChat ? markInternalChatAsRead : markChatAsRead;
      const result = await markRead(tourId, realtimeActorId);
      if (!result?.success || readInFlight.current !== request || !active.current
        || !isAtBottomRef.current || late.current.chatLoadError) return;
      setLastSeenTimestamp(previous => Math.max(previous || 0, latestTimestamp));
      if (readStateStorageKey) await readStateStorage.setItemAsync(readStateStorageKey, String(latestTimestamp));
    } catch {
      logger.warn('ChatScreen', 'Could not save chat read progress');
    } finally {
      if (readInFlight.current === request) {
        readInFlight.current = null;
        // A second message may have arrived during the first acknowledgement.
        if (late.current.visibleMessages !== visibleMessages) late.current.markActiveChatRead();
      }
    }
  }, [tourId, realtimeActorId, readStateRestored, isConnected, isAtBottomRef, visibleMessages,
    getMessageTimestamp, lastSeenTimestamp, lastReadMarkAtRef, internalDriverChat,
    readStateStorageKey, setLastSeenTimestamp, readStateStorage, late]);
  useEffect(() => {
    const subscription = AppState?.addEventListener?.('change', next => {
      active.current = next === 'active';
      if (active.current) late.current.markActiveChatRead();
    });
    return () => {
      subscription?.remove();
      readInFlight.current = null;
      clearTimeout(readTimer.current);
      cancelBottomScroll();
    };
  }, [readStateStorageKey, isConnected, late, cancelBottomScroll]);
  const scrollToBottom = useCallback((animated = true) => {
    if (animated) late.current.cancelMessageJump?.();
    if (!animated && late.current.isJumpingToMessage?.()) return;
    const generation = ++scrollGeneration.current;
    requestAnimationFrame(() => {
      if (generation !== scrollGeneration.current) return;
      const viewportHeight = listViewportHeightRef.current || 0;
      const contentHeight = listContentHeightRef.current || 0;
      const targetOffset = Math.max(contentHeight - viewportHeight, 0);
      messageListRef.current?.scrollToOffset({
        offset: targetOffset,
        animated
      });
    });
  }, [listContentHeightRef, listViewportHeightRef, messageListRef, late]);
  useEffect(() => {
    if (isAtBottom && isAtBottomRef.current) {
      scrollToBottom(false);
    }
  }, [composerHeight, isAtBottom, isAtBottomRef, listBottomSpacerHeight, scrollToBottom]);

  // Handle scroll position tracking
  const handleScroll = useCallback(event => {
    const {
      layoutMeasurement,
      contentOffset,
      contentSize
    } = event.nativeEvent;
    listViewportHeightRef.current = layoutMeasurement.height;
    listContentHeightRef.current = contentSize.height;
    currentScrollYRef.current = contentOffset.y;
    const isBottom = layoutMeasurement.height + contentOffset.y >= contentSize.height - SCROLL_BOTTOM_THRESHOLD;
    isAtBottomRef.current = isBottom;
    setIsAtBottom(prev => prev === isBottom ? prev : isBottom);
    if (isBottom && !late.current.isJumpingToMessage?.()) {
      setNewMessagesCount(0);
      markActiveChatRead();
    }
  }, [currentScrollYRef, isAtBottomRef, late, listContentHeightRef, listViewportHeightRef, markActiveChatRead, setIsAtBottom, setNewMessagesCount]);
  Object.assign(late.current, {
    cancelBottomScroll,
    canRetryFailedMessageForCurrentSession,
    getMessageTimestamp,
    visibleMessages,
    markActiveChatRead,
    scrollToBottom,
    handleScroll
  });
  return {
    canRetryFailedMessageForCurrentSession,
    getMessageTimestamp,
    visibleMessages,
    markActiveChatRead,
    scrollToBottom,
    handleScroll
  };
}
