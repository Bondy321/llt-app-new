import { useCallback } from 'react';
import * as Haptics from '../../services/hapticsService';
import { addReaction, removeReaction } from '../../services/chatService';
import { isRealtimeKeySegment } from '../../services/identityService';
import { isPendingMessage } from '../../utils/chatTimeline';
import { normalizeReactionMap } from './chatShared';

// Only change this actor's leaf. A newer listener snapshot or another person's
// reaction must survive both an optimistic update and a rejected write.
function changeReaction(message, emoji, actor, add) {
  const reactions = normalizeReactionMap(message.reactions);
  const users = new Set(reactions[emoji] || []);
  if (add) users.add(actor);
  else users.delete(actor);
  if (users.size) reactions[emoji] = [...users];
  else delete reactions[emoji];
  return { ...message, reactions };
}

export default function useChatReactions(context, late) {
  const {
    currentReactionUserIds, inFlightReactionKeysRef, internalDriverChat, isConnected,
    messagesRef, realtimeActorId, passengerStableId, setMessages, setSelectedMessage,
    showReactionFailureFeedback, tourId,
  } = context;
  const handleReaction = useCallback(async (messageId, emoji, options = {}) => {
    if (!realtimeActorId || !messageId || !emoji || internalDriverChat) return;
    setSelectedMessage(null);
    const row = messagesRef.current.find(message => message.id === messageId);
    if (!row || row.deleted || isPendingMessage(row)) return;
    if (!isConnected) {
      showReactionFailureFeedback('Reconnect before reacting to a message.');
      return;
    }
    const lock = JSON.stringify([messageId, emoji, realtimeActorId]);
    const pending = inFlightReactionKeysRef.current;
    if (pending.has(lock)) return;
    const users = normalizeReactionMap(row.reactions)[emoji] || [];
    const existing = currentReactionUserIds.find(id => users.includes(id) && isRealtimeKeySegment(id));
    if (existing && options.forceAction === 'add') return;
    const actor = existing || (isRealtimeKeySegment(passengerStableId) ? passengerStableId : realtimeActorId);
    const adding = !existing;
    const update = add => setMessages(rows => rows.map(message =>
      message.id === messageId && !message.deleted ? changeReaction(message, emoji, actor, add) : message));
    pending.add(lock);
    update(adding);
    try {
      // Express the desired state directly. A read-toggle-read cycle could
      // invert the tap or claim failure after a successfully committed write.
      const write = adding ? addReaction : removeReaction;
      const result = await write(tourId, messageId, emoji, actor);
      if (!result?.success) throw new Error('Reaction failed');
    } catch {
      update(!adding);
      showReactionFailureFeedback('Could not update reaction. Check your connection and try again.');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    } finally {
      pending.delete(lock);
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, [currentReactionUserIds, inFlightReactionKeysRef, internalDriverChat, isConnected,
    messagesRef, realtimeActorId, passengerStableId, setMessages, setSelectedMessage, showReactionFailureFeedback, tourId]);
  Object.assign(late.current, { handleReaction });
  return { handleReaction };
}
