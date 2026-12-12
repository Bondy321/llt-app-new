import { useCallback, useEffect, useRef } from 'react';
import { getChatMessageById } from '../../services/chatService';
import { collectMessageIdCandidates, resolveReplyTargetIndex, mergeMessagesById, ESTIMATED_MESSAGE_ROW_HEIGHT } from './chatShared';

const MAX_SCROLL_RETRIES = 3;

export default function useChatMessageNavigation(context, late) {
  const {
    chatRoomKey, groupedMessages, initialMessageId, internalDriverChat, loading,
    messageListRef, notificationTargetRef, pendingJumpIndexRef,
    setHighlightedReplyTargetMessageId, setMessages, setReplyJumpFeedbackMessage,
    tourId, isConnected, subscriptionRevision,
  } = context;
  const mediaRequests = useRef(new Map());
  const jump = useRef(null);
  const cancelMessageJump = useCallback(() => {
    clearTimeout(jump.current?.timer);
    jump.current = null;
    pendingJumpIndexRef.current = null;
  }, [pendingJumpIndexRef]);

  useEffect(() => {
    const requests = mediaRequests.current;
    return () => {
      requests.clear();
      cancelMessageJump();
    };
  }, [chatRoomKey, cancelMessageJump]);

  const retryMessageMedia = useCallback(async message => {
    if (!message?.id || message.deleted || internalDriverChat || mediaRequests.current.has(message.id)) return;
    const token = {};
    mediaRequests.current.set(message.id, token);
    const isCurrent = () => mediaRequests.current.get(message.id) === token;
    const update = (fn, start = false) => setMessages(rows => rows.map(row =>
      row.id === message.id && row.photoId === message.photoId && !row.deleted && (start
        ? row.imageUrl === message.imageUrl && row.thumbnailUrl === message.thumbnailUrl
        : row.mediaState === 'loading' && !row.imageUrl)
        ? fn(row) : row));
    update(row => ({ ...row, imageUrl: null, thumbnailUrl: null, mediaState: 'loading' }), true);
    try {
      const result = await getChatMessageById({ tourId, messageId: message.id, scope: 'group', isCurrent });
      if (!isCurrent()) return;
      if (!result?.success) throw new Error('Photo unavailable');
      const latest = result.message;
      if (!latest || latest.deleted || latest.isDeleted || latest.photoId !== message.photoId) {
        update(row => ({ ...row, deleted: true, imageUrl: null, thumbnailUrl: null, text: '' }));
        return;
      }
      update(row => ({ ...row, imageUrl: latest.imageUrl, thumbnailUrl: latest.thumbnailUrl, mediaState: latest.mediaState }));
    } catch {
      if (isCurrent()) update(row => ({ ...row, mediaState: 'retryable' }));
    } finally {
      if (isCurrent()) mediaRequests.current.delete(message.id);
    }
  }, [tourId, internalDriverChat, setMessages]);

  const scrollToTarget = useCallback(request => {
    if (jump.current !== request) return false;
    const { replyTargetIndex, groupedMessages: rows, cancelBottomScroll, isAtBottomRef, setIsAtBottom } = late.current;
    const index = request.candidates.map(id => resolveReplyTargetIndex(id, replyTargetIndex)).find(value => value >= 0);
    const target = rows[index]?.data;
    if (!target) return false;
    cancelBottomScroll();
    if (index < rows.length - 1 && (!late.current.listContentHeightRef.current
      || late.current.listContentHeightRef.current > late.current.listViewportHeightRef.current)) {
      isAtBottomRef.current = false;
      setIsAtBottom(false);
    }
    pendingJumpIndexRef.current = index;
    setReplyJumpFeedbackMessage('');
    setHighlightedReplyTargetMessageId(target.id);
    request.fetching = false;
    request.timer = null;
    messageListRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.45 });
    return true;
  }, [late, messageListRef, pendingJumpIndexRef, setHighlightedReplyTargetMessageId, setReplyJumpFeedbackMessage]);

  // FlatList can only jump directly to measured cells. Approximate using the
  // device's actual row height, then resolve the ID again after layout.
  const handleScrollToIndexFailed = useCallback(({ index, averageItemLength }) => {
    const request = jump.current;
    if (!request || index !== pendingJumpIndexRef.current) return;
    clearTimeout(request.timer);
    if (request.attempts >= MAX_SCROLL_RETRIES) {
      cancelMessageJump();
      setReplyJumpFeedbackMessage('Could not scroll to that message. Please try again.');
      return;
    }
    request.attempts += 1;
    const rowHeight = averageItemLength > 0 ? averageItemLength : ESTIMATED_MESSAGE_ROW_HEIGHT;
    messageListRef.current?.scrollToOffset({ offset: Math.max(index * rowHeight - 80, 0), animated: false });
    request.timer = setTimeout(() => {
      if (!scrollToTarget(request) && jump.current === request) cancelMessageJump();
    }, 110 * request.attempts);
  }, [cancelMessageJump, messageListRef, pendingJumpIndexRef, scrollToTarget, setReplyJumpFeedbackMessage]);

  const jumpToMessageById = useCallback((messageId, fallbackId = null, { notification = false } = {}) => {
    cancelMessageJump();
    const candidates = [...new Set([...collectMessageIdCandidates(messageId), ...collectMessageIdCandidates(fallbackId)])];
    if (!candidates.length) return false;
    const request = { candidates, attempts: 0, notification, fetching: true };
    jump.current = request;
    if (scrollToTarget(request)) return true;
    const isCurrent = () => jump.current === request;
    const unavailable = () => {
      if (!isCurrent()) return;
      cancelMessageJump();
      setReplyJumpFeedbackMessage('This message is no longer available in this chat.');
    };
    // Never reveal a message hidden by local moderation through a reply tap.
    if (late.current.messages.some(row => candidates.includes(row.id))) {
      unavailable();
      return false;
    }
    const fetchTarget = async () => {
      for (const id of [...new Set([messageId, fallbackId].filter(Boolean))]) {
        const result = await getChatMessageById({
          tourId, messageId: id, isCurrent, scope: internalDriverChat ? 'internal' : 'group'
        });
        if (!isCurrent()) return;
        if (!result?.success) throw new Error('Target unavailable');
        if (!result.message) continue;
        if (scrollToTarget(request)) return;
        request.loadedId = result.message.id;
        setMessages(current => mergeMessagesById([result.message], current));
        return;
      }
      unavailable();
    };
    fetchTarget().catch(() => {
      if (!isCurrent()) return;
      if (notification) notificationTargetRef.current.status = 'retryable';
      cancelMessageJump();
      setReplyJumpFeedbackMessage('Could not load that message. Check your connection and try again.');
    });
    return false;
  }, [cancelMessageJump, internalDriverChat, late, notificationTargetRef, scrollToTarget,
    setMessages, setReplyJumpFeedbackMessage, tourId]);

  useEffect(() => {
    const request = jump.current;
    if (!request?.loadedId) return;
    request.loadedId = null;
    if (!scrollToTarget(request)) {
      cancelMessageJump();
      setReplyJumpFeedbackMessage('This message is no longer available in this chat.');
    }
  }, [groupedMessages, cancelMessageJump, scrollToTarget, setReplyJumpFeedbackMessage]);

  const notificationTargetKey = initialMessageId && tourId ? JSON.stringify([chatRoomKey, initialMessageId]) : null;
  useEffect(() => {
    notificationTargetRef.current = { key: notificationTargetKey, status: 'idle' };
    return () => { if (jump.current?.notification) cancelMessageJump(); };
  }, [notificationTargetKey, notificationTargetRef, cancelMessageJump]);
  useEffect(() => {
    if (!notificationTargetKey || loading) return;
    const target = notificationTargetRef.current;
    if (target.status === 'complete' || (target.status === 'retryable' && !isConnected)) return;
    target.status = 'complete';
    jumpToMessageById(initialMessageId, null, { notification: true });
  }, [initialMessageId, isConnected, jumpToMessageById, loading, notificationTargetKey, notificationTargetRef, subscriptionRevision]);

  const isJumpingToMessage = useCallback(() => Boolean(jump.current?.timer || jump.current?.fetching), []);
  Object.assign(late.current, {
    isJumpingToMessage, jumpToMessageById, retryMessageMedia, notificationTargetKey, handleScrollToIndexFailed, cancelMessageJump
  });
  return { jumpToMessageById, notificationTargetKey, handleScrollToIndexFailed };
}
