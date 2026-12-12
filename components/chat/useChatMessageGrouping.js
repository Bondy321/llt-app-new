// screens/ChatScreen.js - Premium Chat Experience
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { buildChatTimelineItems, buildReplyTargetIndex, buildUnreadSummary, buildChatSearchResults, URL_REGEX, isMessageOwnedByCurrentSession } from "./chatShared";
import { shouldShowUnreadJump } from '../../utils/chatTimeline';
export default function useChatMessageGrouping(context, late) {
  const {
    canonicalIdentity,
    getMessageTimestamp,
    lastSeenTimestamp,
    searchQuery,
    sessionUnreadBoundaryTimestamp,
    setShowJumpToUnread,
    visibleMessages
  } = context;
  // Parse message text for links
  const parseMessageText = useCallback(text => {
    if (typeof text !== 'string' || !text) return [{
      type: 'text',
      content: ''
    }];
    const parts = [];
    let lastIndex = 0;
    let match;
    const regex = new RegExp(URL_REGEX);
    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push({
          type: 'text',
          content: text.substring(lastIndex, match.index)
        });
      }
      parts.push({
        type: 'link',
        content: match[0]
      });
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < text.length) {
      parts.push({
        type: 'text',
        content: text.substring(lastIndex)
      });
    }
    return parts.length > 0 ? parts : [{
      type: 'text',
      content: text
    }];
  }, []);
  const unreadAnchorMessageId = useMemo(() => {
    if (!lastSeenTimestamp) return null;
    const unreadMessage = visibleMessages.find(message => {
      const timestamp = getMessageTimestamp(message);
      return !message.deleted && timestamp && timestamp > lastSeenTimestamp && !isMessageOwnedByCurrentSession(message, canonicalIdentity);
    });
    return unreadMessage?.id || null;
  }, [visibleMessages, lastSeenTimestamp, getMessageTimestamp, canonicalIdentity]);
  const groupedMessages = useMemo(() => {
    return buildChatTimelineItems(visibleMessages, {
      lastSeenTimestamp: sessionUnreadBoundaryTimestamp,
      isMessageOwned: message => isMessageOwnedByCurrentSession(message, canonicalIdentity)
    });
  }, [visibleMessages, sessionUnreadBoundaryTimestamp, canonicalIdentity]);
  const unreadAnchorIndex = useMemo(() => {
    if (!unreadAnchorMessageId) return -1;
    return groupedMessages.findIndex(item => item.type === 'message' && item.data?.id === unreadAnchorMessageId);
  }, [groupedMessages, unreadAnchorMessageId]);
  const replyTargetIndex = useMemo(() => buildReplyTargetIndex(groupedMessages), [groupedMessages]);
  // Row onLayout coordinates are local to FlatList cells (usually y=0).
  // A stable viewability callback also works before the unread cell is mounted.
  const visibleIndices = useRef([]);
  const onViewableItemsChanged = useCallback(({ viewableItems }) => {
    visibleIndices.current = viewableItems.map(item => item.index).filter(Number.isInteger);
    setShowJumpToUnread(shouldShowUnreadJump(late.current.unreadAnchorIndex, visibleIndices.current));
  }, [late, setShowJumpToUnread]);
  useEffect(() => {
    setShowJumpToUnread(shouldShowUnreadJump(unreadAnchorIndex, visibleIndices.current));
  }, [setShowJumpToUnread, unreadAnchorIndex]);
  const jumpToUnread = useCallback(() => {
    if (unreadAnchorIndex >= 0) late.current.jumpToMessageById(unreadAnchorMessageId);
  }, [late, unreadAnchorMessageId, unreadAnchorIndex]);
  const unreadSummary = useMemo(() => buildUnreadSummary(visibleMessages.filter(message => !message.deleted && !isMessageOwnedByCurrentSession(message, canonicalIdentity)), {
    lastSeenTimestamp,
    currentUserId: null
  }), [visibleMessages, lastSeenTimestamp, canonicalIdentity]);
  const searchResults = useMemo(() => buildChatSearchResults(visibleMessages, searchQuery), [visibleMessages, searchQuery]);
  const messageLookupById = useMemo(() => new Map(visibleMessages.map(entry => [entry?.id, entry])), [visibleMessages]);
  Object.assign(late.current, {
    parseMessageText,
    unreadAnchorMessageId,
    groupedMessages,
    unreadAnchorIndex,
    replyTargetIndex,
    jumpToUnread,
    onViewableItemsChanged,
    unreadSummary,
    searchResults,
    messageLookupById
  });
  return {
    parseMessageText,
    unreadAnchorMessageId,
    groupedMessages,
    unreadAnchorIndex,
    replyTargetIndex,
    jumpToUnread,
    onViewableItemsChanged,
    unreadSummary,
    searchResults,
    messageLookupById
  };
}
