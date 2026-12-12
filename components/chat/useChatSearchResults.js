// screens/ChatScreen.js - Premium Chat Experience
import { useMemo } from 'react';
import { URL_REGEX, isMessageOwnedByCurrentSession } from "./chatShared";
export default function useChatSearchResults(context, late) {
  const {
    activeSearchResultIndex,
    canonicalIdentity,
    messageLookupById,
    searchFilter,
    visibleMessages,
    searchQuery,
    searchResults
  } = context;
  const filteredSearchResults = useMemo(() => {
    const candidates = searchFilter !== 'all' && !searchQuery.trim()
      ? visibleMessages.map(message => ({ id: message.id }))
      : searchResults;
    return candidates.filter(result => {
      const message = messageLookupById.get(result.id);
      if (!message || message.deleted) return false;
      switch (searchFilter) {
        case 'drivers':
          return message.isDriver === true;
        case 'mine':
          return isMessageOwnedByCurrentSession(message, canonicalIdentity);
        case 'links':
          return typeof message.text === 'string' && new RegExp(URL_REGEX).test(message.text);
        case 'media':
          return message.type === 'image' || Boolean(message.imageUrl);
        case 'all':
        default:
          return true;
      }
    }).reverse();
  }, [visibleMessages, searchQuery, searchResults, messageLookupById, searchFilter, canonicalIdentity]);
  const activeSearchResultMessageId = useMemo(() => {
    if (filteredSearchResults.length === 0) return null;
    const safeIndex = Math.min(Math.max(activeSearchResultIndex, 0), filteredSearchResults.length - 1);
    return filteredSearchResults[safeIndex]?.id || null;
  }, [filteredSearchResults, activeSearchResultIndex]);
  const result = { filteredSearchResults, activeSearchResultMessageId };
  Object.assign(late.current, result);
  return result;
}
