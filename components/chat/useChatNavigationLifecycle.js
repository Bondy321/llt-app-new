import { normalizeSearchQuery } from './chatShared';
// screens/ChatScreen.js - Premium Chat Experience
import { useCallback, useEffect, useRef } from 'react';
import { Text } from 'react-native';
import styles from "./chatStyles";
export default function useChatNavigationLifecycle(context, late) {
  const {
    activeSearchResultMessageId,
    filteredSearchResults,
    highlightedReplyTargetMessageId,
    isSearchOpen,
    jumpToMessageById,
    replyJumpFeedbackMessage,
    searchFilter,
    searchQuery,
    setActiveSearchResultIndex,
    setHighlightedReplyTargetMessageId,
    setReplyJumpFeedbackMessage
  } = context;
  useEffect(() => {
    if (!replyJumpFeedbackMessage) return undefined;
    const timeoutId = setTimeout(() => setReplyJumpFeedbackMessage(''), 2600);
    return () => clearTimeout(timeoutId);
  }, [replyJumpFeedbackMessage, setReplyJumpFeedbackMessage]);
  useEffect(() => {
    if (!highlightedReplyTargetMessageId) return undefined;
    const timeoutId = setTimeout(() => setHighlightedReplyTargetMessageId(null), 2200);
    return () => clearTimeout(timeoutId);
  }, [highlightedReplyTargetMessageId, setHighlightedReplyTargetMessageId]);
  const lastJump = useRef(null);
  useEffect(() => {
    if (!isSearchOpen || !activeSearchResultMessageId) {
      lastJump.current = null;
      return undefined;
    }
    const key = JSON.stringify([searchQuery, searchFilter, activeSearchResultMessageId]);
    if (key === lastJump.current) return undefined;
    const timer = setTimeout(() => {
      lastJump.current = key;
      jumpToMessageById(activeSearchResultMessageId);
    }, 160);
    return () => clearTimeout(timer);
  }, [isSearchOpen, searchQuery, searchFilter, activeSearchResultMessageId, jumpToMessageById]);
  const cycleSearchResult = useCallback(direction => {
    const count = filteredSearchResults.length;
    if (!count) return;
    setActiveSearchResultIndex(index => (Math.min(index, count - 1) + direction + count) % count);
  }, [filteredSearchResults.length, setActiveSearchResultIndex]);
  const renderHighlightedText = useCallback((content, isSelf) => {
    const normalizedQuery = normalizeSearchQuery(searchQuery);
    if (!normalizedQuery || typeof content !== 'string') {
      return <Text>{content}</Text>;
    }
    const matcher = new RegExp(`(${normalizedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig');
    const segments = content.split(matcher);
    return <Text>
        {segments.map((segment, index) => {
        const isMatch = segment.toLowerCase() === normalizedQuery;
        return <Text key={`${segment}-${index}`} style={isMatch ? [styles.searchHighlight, isSelf && styles.searchHighlightSelf] : undefined}>
              {segment}
            </Text>;
      })}
      </Text>;
  }, [searchQuery]);

  // Render a single message
  Object.assign(late.current, {
    cycleSearchResult,
    renderHighlightedText
  });
  return {
    cycleSearchResult,
    renderHighlightedText
  };
}
