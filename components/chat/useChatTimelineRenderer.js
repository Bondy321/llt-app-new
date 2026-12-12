import { useCallback, useMemo } from 'react';
import { MessageRow } from './ChatTimeline';

export default function useChatTimelineRenderer(context, late) {
  const {
    activeSearchResultMessageId, canRetryFailedMessageForCurrentSession, chatImageSize,
    currentReactionUserIds, formatTime, handleHeartReactionDoubleTap, handleMessageLongPress,
    handleReaction, handleRetryFailedMessage, hiddenMessageIds, highlightedReplyTargetMessageId,
    internalDriverChat, jumpToMessageById, messages, messageLookupById, parseMessageText,
    realtimeActorId, renderHighlightedText, replyBubbleMinWidth, retryingMessageIds,
    retryMessageMedia, setViewingImage, startReplyComposer,
  } = context;
  const keyExtractor = useCallback(item => item.id, []);
  // Do not reintroduce deleted or locally muted messages via a reply quotation.
  const unavailableIds = useMemo(() => {
    const ids = new Set(Object.keys(hiddenMessageIds).filter(id => hiddenMessageIds[id]));
    for (const message of messages) {
      if (message.deleted || !messageLookupById.has(message.id)) {
        ids.add(message.id);
        if (message.idempotencyKey) ids.add(message.idempotencyKey);
      }
    }
    return ids;
  }, [hiddenMessageIds, messages, messageLookupById]);

  const renderMessageRow = useCallback(({ item }) => {
    if (item.type !== 'message') return <MessageRow item={item} />;
    const { id, replyTo } = item.data;
    return (
      <MessageRow item={item} onSwipeReply={startReplyComposer}
        highlighted={activeSearchResultMessageId === id || highlightedReplyTargetMessageId === id}
        replyUnavailable={!!replyTo && (unavailableIds.has(replyTo.messageId) || unavailableIds.has(replyTo.idempotencyKey))}
        currentUserId={realtimeActorId} currentUserIds={currentReactionUserIds} internalDriverChat={internalDriverChat}
        canRetry={canRetryFailedMessageForCurrentSession(item.data)} isRetrying={!!retryingMessageIds[id]}
        onRetry={handleRetryFailedMessage} onLongPress={handleMessageLongPress}
        onReactionPress={handleReaction} onDoubleTapReaction={handleHeartReactionDoubleTap}
        onOpenImage={setViewingImage} onRetryMedia={retryMessageMedia} onJumpToMessage={jumpToMessageById}
        renderHighlightedText={renderHighlightedText} formatTime={formatTime} parseMessageText={parseMessageText}
        chatImageSize={chatImageSize} replyBubbleMinWidth={replyBubbleMinWidth} />
    );
  }, [activeSearchResultMessageId, highlightedReplyTargetMessageId, unavailableIds, realtimeActorId,
    currentReactionUserIds, internalDriverChat, canRetryFailedMessageForCurrentSession, retryingMessageIds,
    handleRetryFailedMessage, handleMessageLongPress, handleReaction, handleHeartReactionDoubleTap,
    setViewingImage, retryMessageMedia, jumpToMessageById, renderHighlightedText, formatTime, parseMessageText,
    chatImageSize, replyBubbleMinWidth, startReplyComposer]);

  Object.assign(late.current, { keyExtractor, renderMessageRow });
  return { keyExtractor, renderMessageRow };
}
