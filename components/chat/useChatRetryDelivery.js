import { useCallback, useEffect, useRef } from 'react';
import * as Haptics from '../../services/hapticsService';
import { sendInternalDriverMessage, sendMessage } from '../../services/chatService';
import { mergeOutgoing } from '../../utils/chatComposer';

export default function useChatRetryDelivery(context, late) {
  const {
    buildChatSenderInfo, canRetryFailedMessageForCurrentSession, internalDriverChat,
    isConnected, logSenderIdentityPath, passengerStableId, principalId,
    requiresPassengerStableIdForWrites, setMessages, setRetryingMessageIds,
    showTransientFeedback, tourId
  } = context;
  const inFlight = useRef(new Set());
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const handleRetryFailedMessage = useCallback(async message => {
    if (!active.current || !tourId || !principalId || !canRetryFailedMessageForCurrentSession(message)) return;
    if (inFlight.current.has(message.id)) return;
    if (requiresPassengerStableIdForWrites && !passengerStableId) {
      showTransientFeedback({ type: 'warning', message: 'Your chat is still loading. Please try again in a moment.' });
      return;
    }
    const sender = buildChatSenderInfo();
    logSenderIdentityPath();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    inFlight.current.add(message.id);
    setRetryingMessageIds(prev => ({ ...prev, [message.id]: true }));
    setMessages(current => mergeOutgoing(current, { ...message, status: 'sending' }));
    const send = internalDriverChat ? sendInternalDriverMessage : sendMessage;
    let result;
    try {
      result = await send(tourId, message.text.trim(), sender, undefined, {
        messageId: message.id, idempotencyKey: message.idempotencyKey || message.id,
        replyTo: message.replyTo || undefined, online: isConnected
      });
    } catch {
      result = { success: false };
    } finally {
      inFlight.current.delete(message.id);
    }
    if (!active.current) return;
    setRetryingMessageIds(prev => {
      const next = { ...prev };
      delete next[message.id];
      return next;
    });
    if (result?.success && result.message) {
      setMessages(current => mergeOutgoing(current, { ...result.message, status: result.queued ? 'queued' : 'sent' }));
    } else {
      setMessages(current => mergeOutgoing(current, { ...message, status: 'failed' }));
      showTransientFeedback({ type: 'warning', message: 'Your message still hasn’t sent. Please try again.' });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
  }, [canRetryFailedMessageForCurrentSession, tourId, principalId, setRetryingMessageIds, setMessages,
    requiresPassengerStableIdForWrites, passengerStableId, buildChatSenderInfo, logSenderIdentityPath,
    internalDriverChat, showTransientFeedback, isConnected]);
  Object.assign(late.current, { handleRetryFailedMessage });
  return { handleRetryFailedMessage };
}
