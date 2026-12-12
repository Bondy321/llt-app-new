import { useCallback, useEffect, useRef } from 'react';
import * as Haptics from '../../services/hapticsService';
import { sendInternalDriverMessage, sendMessage } from '../../services/chatService';
import { checkTextForObjectionableContent } from '../../services/contentModerationService';
import { MAX_MESSAGE_LENGTH, mergeOutgoing } from '../../utils/chatComposer';

export default function useChatTextSending(context, late) {
  const {
    buildChatSenderInfo, draft, inputText, internalDriverChat, isConnected, isDriver,
    logSenderIdentityPath, passengerStableId, replyingToMessage, requiresPassengerStableIdForWrites,
    scrollToBottom, setDraftRestored, setInputText, setMessages, setReplyingToMessage,
    setSending, showTransientFeedback, stopTyping, tourId, userName
  } = context;
  const lock = useRef(null);
  const active = useRef(false);
  const revision = draft.snapshot();
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const handleSendMessage = useCallback(async () => {
    if (!active.current || lock.current || revision !== draft.snapshot()) return;
    const trimmed = inputText.trim();
    if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) return;
    const warn = message => {
      showTransientFeedback({ type: 'warning', icon: 'message-alert-outline', message });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    };
    const moderation = checkTextForObjectionableContent(trimmed);
    if (!moderation.allowed) return warn(moderation.message);
    if ((requiresPassengerStableIdForWrites && !passengerStableId) || !tourId) {
      return warn('Your chat is still loading. Please try again in a moment.');
    }

    const sender = buildChatSenderInfo();
    logSenderIdentityPath();
    const id = `${internalDriverChat ? 'int' : 'msg'}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const optimistic = {
      id, idempotencyKey: id, text: trimmed, senderName: userName, senderId: sender.userId,
      ...(passengerStableId ? { senderStableId: passengerStableId } : {}),
      timestamp: new Date().toISOString(), isDriver, status: 'sending', type: 'text',
      ...(replyingToMessage ? { replyTo: replyingToMessage } : {})
    };
    lock.current = id;
    setSending(true);
    stopTyping();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setMessages(current => [...current, optimistic]);
    scrollToBottom(true);

    let durable = false;
    const release = () => {
      if (lock.current !== id) return;
      lock.current = null;
      if (active.current) setSending(false);
    };
    const onDurable = () => {
      if (durable) return;
      durable = true;
      // The phone has a durable copy. Allow another send while this one waits for the network.
      if (draft.clearIfCurrent(revision) && active.current) {
        setInputText('');
        setDraftRestored(false);
      }
      if (active.current) setReplyingToMessage(value => value === replyingToMessage ? null : value);
      release();
    };
    const send = internalDriverChat ? sendInternalDriverMessage : sendMessage;
    let result;
    try {
      result = await send(tourId, trimmed, sender, undefined, {
        messageId: id, idempotencyKey: id, replyTo: replyingToMessage || undefined, onDurable, online: isConnected
      });
    } catch {
      result = { success: false };
    } finally {
      release();
    }
    if (result?.success || result?.durable) onDurable();
    if (!active.current) return;
    if (result?.success && result.message) {
      setMessages(current => mergeOutgoing(current, {
        ...result.message, status: result.queued ? 'queued' : 'sent'
      }));
    } else if (durable) {
      // Keep the exact id for retry. Restoring a durable failure into the input would
      // create a second message while the first one still exists in the offline queue.
      setMessages(current => mergeOutgoing(current, { ...optimistic, status: 'failed' }));
      warn('Message not sent. Tap retry on the message to try again.');
    } else {
      setMessages(current => current.filter(message => message.id !== id));
      warn(/queue is full/i.test(result?.error || '')
        ? 'Your sending queue is full. Reconnect to sync your messages, then try again.'
        : 'Could not save your message. Please try again.');
    }
  }, [buildChatSenderInfo, draft, inputText, internalDriverChat, isConnected, isDriver, logSenderIdentityPath,
    passengerStableId, replyingToMessage, requiresPassengerStableIdForWrites, revision, scrollToBottom,
    setDraftRestored, setInputText, setMessages, setReplyingToMessage, setSending, showTransientFeedback,
    stopTyping, tourId, userName]);
  Object.assign(late.current, { handleSendMessage });
  return { handleSendMessage };
}
