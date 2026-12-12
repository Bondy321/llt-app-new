// screens/ChatScreen.js - Premium Chat Experience
import { useCallback, useEffect, useRef } from 'react';
import { AppState, Keyboard, Platform } from 'react-native';
import { setTypingStatus, setOnlinePresence } from '../../services/chatService';
import { mergeQueued, queuedMessages } from '../../utils/chatComposer';
import offlineSyncService from '../../services/offlineSyncService';
const CHAT_PRESENCE_HEARTBEAT_MS = 2 * 60 * 1000;
export default function useChatDraftTypingLifecycle(context, late) {
  const {
    chatQueueScope,
    chatScope,
    draft,
    draftRestored,
    internalDriverChat,
    isConnected = true,
    principalId,
    setMessages,
    inputText,
    isAtBottomRef,
    isDriver,
    offlineSessionScope,
    statusActorId,
    scrollToBottom,
    setDraftRestored,
    setInputText,
    setIsKeyboardVisible,
    setKeyboardHeight,
    setQueueStats,
    summarizeChatQueueActions,
    tourId,
    typingTimeoutRef,
    userName
  } = context;
  const displayNameRef = useRef(userName);
  displayNameRef.current = userName;
  // Subscribe to offline queue state updates
  useEffect(() => {
    if (!tourId || !chatQueueScope) {
      setQueueStats({
        pending: 0,
        syncing: 0,
        failed: 0,
        total: 0
      });
      return;
    }
    let active = true;
    const unsubscribe = offlineSyncService.subscribeQueuedActions(actions => {
      if (!active) return;
      setQueueStats(summarizeChatQueueActions(actions));
      const pending = queuedMessages(actions, { tourId, principalId, internalDriverChat });
      if (pending.length) setMessages(current => mergeQueued(current, pending));
    }, { scope: chatQueueScope });
    return () => { active = false; unsubscribe(); };
  }, [chatQueueScope, internalDriverChat, principalId, setMessages, setQueueStats, summarizeChatQueueActions, tourId]);

  const lastTyping = useRef(0);
  const stopTyping = useCallback(() => {
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = null;
    if (!lastTyping.current) return;
    lastTyping.current = 0;
    setTypingStatus(tourId, statusActorId, displayNameRef.current, false, isDriver, undefined, {
      scope: chatScope,
      sessionScope: offlineSessionScope
    });
  }, [chatScope, isDriver, offlineSessionScope, statusActorId, tourId, typingTimeoutRef]);

  useEffect(() => {
    if (!tourId || !statusActorId || !isConnected) return;
    const publishPresence = online => setOnlinePresence(tourId, statusActorId, displayNameRef.current, online, isDriver, undefined, {
      scope: chatScope,
      sessionScope: offlineSessionScope
    });
    let heartbeat;
    const updatePresence = next => {
      if (next === 'active' && !heartbeat) {
        publishPresence(true);
        heartbeat = setInterval(() => publishPresence(true), CHAT_PRESENCE_HEARTBEAT_MS);
      } else if (next !== 'active' && heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
        stopTyping();
        publishPresence(false);
      }
    };
    updatePresence(AppState.currentState || 'active');
    const listener = AppState.addEventListener('change', updatePresence);
    return () => {
      listener.remove();
      updatePresence('background');
    };
  }, [chatScope, tourId, statusActorId, isDriver, isConnected, offlineSessionScope, stopTyping]);

  // Keyboard listeners
  useEffect(() => {
    const keyboardShowEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const keyboardHideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(keyboardShowEvent, event => {
      setIsKeyboardVisible(true);
      const nextKeyboardHeight = event?.endCoordinates?.height || 0;
      setKeyboardHeight(nextKeyboardHeight);
      if (isAtBottomRef.current) {
        requestAnimationFrame(() => scrollToBottom(true));
      }
    });
    const hideSub = Keyboard.addListener(keyboardHideEvent, () => {
      setIsKeyboardVisible(false);
      setKeyboardHeight(0);
      if (isAtBottomRef.current) {
        requestAnimationFrame(() => scrollToBottom(true));
      }
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [isAtBottomRef, scrollToBottom, setIsKeyboardVisible, setKeyboardHeight]);

  const handleTextChange = useCallback(text => {
    if (draftRestored && text !== inputText) setDraftRestored(false);
    draft.edit(text);
    setInputText(text);
    if (!tourId || !statusActorId || !isConnected || !text.trim() || (AppState.currentState && AppState.currentState !== 'active')) {
      stopTyping();
      return;
    }
    // One heartbeat per burst. The server typing lease lasts ten seconds.
    if (!lastTyping.current || Date.now() - lastTyping.current >= 2500) {
      lastTyping.current = Date.now();
      setTypingStatus(tourId, statusActorId, userName, true, isDriver, undefined, {
        scope: chatScope,
        sessionScope: offlineSessionScope
      });
    }
    clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(stopTyping, 3000);
  }, [draft, draftRestored, inputText, setInputText, tourId, statusActorId, typingTimeoutRef, setDraftRestored, userName, isDriver, chatScope, offlineSessionScope, isConnected, stopTyping]);

  Object.assign(late.current, { handleTextChange, stopTyping });
  return { handleTextChange, stopTyping };
}
