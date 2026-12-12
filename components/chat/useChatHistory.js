import { useCallback, useEffect, useRef } from 'react';
import { getChatMessagesPage } from '../../services/chatService';
import { mergeMessagesById, formatChatTimestamp, CHAT_PAGE_MESSAGE_LIMIT } from './chatShared';

export default function useChatHistory(context, late) {
  const {
    chatRoomKey, currentScrollYRef, handleManualSync, historyCursorRef, internalDriverChat,
    isConnected, listContentHeightRef, preserveScrollAfterPrependRef, setHasMoreHistory,
    setLoadingOlderMessages, setMessages, setRefreshing, showTransientFeedback, tourId,
  } = context;
  const loadingPage = useRef(null);
  const refreshingRef = useRef(null);
  useEffect(() => {
    setLoadingOlderMessages(false);
    setRefreshing(false);
    return () => {
      loadingPage.current = null;
      refreshingRef.current = null;
      preserveScrollAfterPrependRef.current = null;
    };
  }, [chatRoomKey, isConnected, preserveScrollAfterPrependRef, setLoadingOlderMessages, setRefreshing]);

  const handleRefresh = useCallback(async () => {
    if (refreshingRef.current) return;
    const request = {};
    refreshingRef.current = request;
    setRefreshing(true);
    try {
      await handleManualSync();
    } finally {
      if (refreshingRef.current === request) {
        refreshingRef.current = null;
        setRefreshing(false);
      }
    }
  }, [handleManualSync, setRefreshing]);

  const handleLoadOlderMessages = useCallback(async () => {
    const cursor = historyCursorRef.current;
    if (!tourId || loadingPage.current || !cursor) return;
    const warn = message => showTransientFeedback({ type: 'warning', icon: 'cloud-alert-outline', message });
    if (!isConnected) {
      warn('Reconnect to load earlier messages.');
      return;
    }
    const request = {};
    loadingPage.current = request;
    const isCurrent = () => loadingPage.current === request && historyCursorRef.current === cursor;
    setLoadingOlderMessages(true);
    try {
      const result = await getChatMessagesPage({
        tourId, scope: internalDriverChat ? 'internal' : 'group',
        beforeTimestamp: cursor.beforeTimestamp, beforeMessageId: cursor.beforeMessageId,
        limit: CHAT_PAGE_MESSAGE_LIMIT, isCurrent,
      });
      if (!isCurrent()) return;
      if (!result?.success) throw new Error('History unavailable');
      const page = result.messages || [];
      const next = result.nextCursor;
      const hasMore = Boolean(result.hasMore && next && next.beforeMessageId !== cursor.beforeMessageId);
      historyCursorRef.current = hasMore ? { ...next, paged: true } : null;
      setHasMoreHistory(hasMore);
      if (!page.length) return;
      // Sample the current viewport after the fetch, not at tap time. Loading
      // indicators and live messages can change the dimensions while waiting.
      const existing = new Set(late.current.messages.map(row => row.id));
      if (page.some(row => !existing.has(row.id))) {
        preserveScrollAfterPrependRef.current = {
          previousContentHeight: listContentHeightRef.current,
          previousScrollY: currentScrollYRef.current
        };
      }
      setMessages(previous => mergeMessagesById(page, previous));
    } catch {
      if (isCurrent()) warn('Could not load earlier messages. Please try again.');
    } finally {
      if (loadingPage.current === request) {
        loadingPage.current = null;
        setLoadingOlderMessages(false);
      }
    }
  }, [currentScrollYRef, historyCursorRef, internalDriverChat, isConnected, late, listContentHeightRef,
    preserveScrollAfterPrependRef, setHasMoreHistory, setLoadingOlderMessages, setMessages, showTransientFeedback, tourId]);

  const formatTime = useCallback(timestamp => formatChatTimestamp(timestamp), []);
  Object.assign(late.current, { handleRefresh, handleLoadOlderMessages, formatTime });
  return { handleRefresh, handleLoadOlderMessages, formatTime };
}
