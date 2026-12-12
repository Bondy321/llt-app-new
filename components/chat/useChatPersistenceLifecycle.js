// screens/ChatScreen.js - Premium Chat Experience
import { useEffect } from 'react';
import useChatDraft from './useChatDraft';
import { subscribeToTypingIndicators, subscribeToPresence } from '../../services/chatService';
export default function useChatPersistenceLifecycle(context, late) {
  const {
    chatScope,
    draftStorage,
    draftStorageKey,
    markActiveChatRead,
    chatLoadError,
    isSearchOpen,
    loading,
    isConnected,
    subscriptionRevision,
    statusActorId,
    setDraftRestored,
    setInputText,
    setPresenceInfo,
    setShowSwipeReplyHint,
    setTypingUsers,
    swipeReplyHintStorageKey,
    tourId,
    uxHintStorage
  } = context;
  const draft = useChatDraft({ draftStorage, draftStorageKey, setDraftRestored, setInputText });
  Object.assign(late.current, { draft });
  useEffect(() => {
    let active = true;
    if (!swipeReplyHintStorageKey) {
      setShowSwipeReplyHint(false);
      return;
    }
    const restoreHintState = async () => {
      try {
        const seenValue = await uxHintStorage.getItemAsync(swipeReplyHintStorageKey);
        if (!active) return;
        setShowSwipeReplyHint(seenValue !== '1');
      } catch (_error) {
        if (active) setShowSwipeReplyHint(true);
      }
    };
    restoreHintState();
    return () => {
      active = false;
    };
  }, [setShowSwipeReplyHint, swipeReplyHintStorageKey, uxHintStorage]);

  useEffect(() => {
    markActiveChatRead();
  }, [markActiveChatRead, chatLoadError, isSearchOpen, loading]);

  useEffect(() => {
    let active = true;
    const reset = () => { if (active) setTypingUsers([]); };
    reset();
    if (!tourId || !statusActorId || !isConnected) return undefined;
    const unsubscribe = subscribeToTypingIndicators(tourId, statusActorId, users => {
      if (active) setTypingUsers(users);
    }, undefined, { scope: chatScope, onError: reset });
    return () => { active = false; unsubscribe(); };
  }, [chatScope, tourId, statusActorId, setTypingUsers, isConnected, subscriptionRevision]);

  useEffect(() => {
    let active = true;
    const reset = () => {
      if (active) setPresenceInfo({ onlineCount: 0, totalCount: 0, users: [] });
    };
    reset();
    if (!tourId || !isConnected) return undefined;
    const unsubscribe = subscribeToPresence(tourId, info => {
      if (active) setPresenceInfo(info);
    }, undefined, { scope: chatScope, onError: reset });
    return () => { active = false; unsubscribe(); };
  }, [chatScope, setPresenceInfo, tourId, isConnected, subscriptionRevision]);
  return {};
}
