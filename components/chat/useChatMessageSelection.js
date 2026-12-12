// screens/ChatScreen.js - Premium Chat Experience
import { useCallback, useEffect } from 'react';
import { Keyboard } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import * as Haptics from '../../services/hapticsService';
import { getMessageTextForCopy } from '../../services/chatService';
import { HEART_REACTION, openChatExternalLink, URL_REGEX, buildReplyPreviewText } from "./chatShared";
export default function useChatMessageSelection(context, late) {
  const {
    handleReaction,
    showTransientFeedback,
    internalDriverChat,
    selectedMessage,
    viewingImage,
    setViewingImage,
    visibleMessages,
    replyingToMessage,
    setReplyingToMessage,
    setIsSearchOpen,
    setSearchQuery,
    setSearchFilter,
    setSelectedMessage,
    setShowActionMenu,
    setShowSwipeReplyHint,
    swipeReplyHintStorageKey,
    uxHintStorage
  } = context;
  useEffect(() => {
    const gone = id => id && !visibleMessages.some(row => row.id === id && !row.deleted);
    if (viewingImage && !visibleMessages.some(row => !row.deleted
      && (row.imageUrl === viewingImage || row.thumbnailUrl === viewingImage))) setViewingImage(null);
    if (gone(selectedMessage?.id)) {
      setSelectedMessage(null);
      setShowActionMenu(false);
    }
    if (gone(replyingToMessage?.messageId)) {
      setReplyingToMessage(null);
      showTransientFeedback({ message: 'The original message is no longer available. Your text is still here.' });
    }
  }, [visibleMessages, viewingImage, setViewingImage, replyingToMessage, selectedMessage, setSelectedMessage, setShowActionMenu, setReplyingToMessage, showTransientFeedback]);
  const handleHeartReactionDoubleTap = useCallback(messageId => {
    if (internalDriverChat) return;
    handleReaction(messageId, HEART_REACTION, {
      forceAction: 'add',
      source: 'double_tap'
    });
  }, [handleReaction, internalDriverChat]);

  // Handle message long press
  // Handle message long press
  const handleMessageLongPress = useCallback(message => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (!message || message.deleted) return;
    Keyboard.dismiss();
    setSelectedMessage(message);
    setShowActionMenu(true);
  }, [setSelectedMessage, setShowActionMenu]);
  const dismissSwipeReplyHint = useCallback(async () => {
    setShowSwipeReplyHint(false);
    if (!swipeReplyHintStorageKey) return;
    try {
      await uxHintStorage.setItemAsync(swipeReplyHintStorageKey, '1');
    } catch (_error) {
      // no-op: hint persistence failures should not break chat UX
    }
  }, [setShowSwipeReplyHint, swipeReplyHintStorageKey, uxHintStorage]);
  const startReplyComposer = useCallback((message, source = 'menu') => {
    if (!message || message.deleted) return;
    setIsSearchOpen(false);
    setSearchQuery('');
    setSearchFilter('all');
    setReplyingToMessage({
      messageId: message.id,
      ...(message.idempotencyKey ? {
        idempotencyKey: message.idempotencyKey
      } : {}),
      senderName: message.senderName || 'Participant',
      previewText: buildReplyPreviewText(message)
    });
    if (source === 'swipe') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      dismissSwipeReplyHint();
    }
  }, [dismissSwipeReplyHint, setReplyingToMessage, setIsSearchOpen, setSearchQuery, setSearchFilter]);
  const handleReplyToMessage = useCallback(() => {
    if (!selectedMessage) return;
    startReplyComposer(selectedMessage, 'menu');
    setShowActionMenu(false);
    setSelectedMessage(null);
  }, [selectedMessage, setSelectedMessage, setShowActionMenu, startReplyComposer]);

  // Handle copy message
  // Handle copy message
  const handleCopyMessage = useCallback(() => {
    if (selectedMessage) {
      Clipboard.setString(getMessageTextForCopy(selectedMessage));
      showTransientFeedback({ message: 'Text copied', icon: 'content-copy', autoDismissMs: 1500 });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    setShowActionMenu(false);
    setSelectedMessage(null);
  }, [selectedMessage, setSelectedMessage, setShowActionMenu, showTransientFeedback]);
  const getSelectedMessageFirstLink = useCallback(() => {
    if (!selectedMessage || typeof selectedMessage.text !== 'string') return null;
    const matches = selectedMessage.text.match(URL_REGEX);
    return matches?.[0] || null;
  }, [selectedMessage]);
  const handleCopyFirstLink = useCallback(() => {
    const firstLink = getSelectedMessageFirstLink();
    if (!firstLink) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    Clipboard.setString(firstLink);
    showTransientFeedback({ message: 'Link copied', icon: 'content-copy', autoDismissMs: 1500 });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setShowActionMenu(false);
    setSelectedMessage(null);
  }, [getSelectedMessageFirstLink, setSelectedMessage, setShowActionMenu, showTransientFeedback]);
  const handleOpenFirstLink = useCallback(async () => {
    const firstLink = getSelectedMessageFirstLink();
    if (!firstLink) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    try {
      const opened = await openChatExternalLink(firstLink);
      if (!opened) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        return;
      }
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (_error) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      setShowActionMenu(false);
      setSelectedMessage(null);
    }
  }, [getSelectedMessageFirstLink, setSelectedMessage, setShowActionMenu]);
  Object.assign(late.current, {
    handleHeartReactionDoubleTap,
    handleMessageLongPress,
    dismissSwipeReplyHint,
    startReplyComposer,
    handleReplyToMessage,
    handleCopyMessage,
    getSelectedMessageFirstLink,
    handleCopyFirstLink,
    handleOpenFirstLink
  });
  return {
    handleHeartReactionDoubleTap,
    handleMessageLongPress,
    dismissSwipeReplyHint,
    startReplyComposer,
    handleReplyToMessage,
    handleCopyMessage,
    getSelectedMessageFirstLink,
    handleCopyFirstLink,
    handleOpenFirstLink
  };
}
