import React, { useCallback, useRef } from 'react';
import { ActivityIndicator, FlatList, Platform, Pressable, RefreshControl, Text, TouchableOpacity, View } from 'react-native';
import Icon from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import { COLORS } from '../../theme';
import { isPendingMessage } from '../../utils/chatTimeline';
import {
  DOUBLE_TAP_REACTION_DELAY_MS, HEART_REACTION, openChatExternalLink, DateSeparator, UnreadSeparator,
} from './chatShared';
import { SwipeToReplyMessageWrapper } from './ChatMessageActions';
import { ImageMessage, LinkPreview, MessageStatus, MessageReactions, ReplyPreview } from './ChatMessageContent';
import { ChatLoadingSkeleton, LoadOlderControl } from './ChatChrome';
import chatStyles from './chatStyles';
import styles from './chatTimelineStyles';

export { default as ChatComposer } from './ChatComposer';

function Sender({ name, isDriver, announcement }) {
  return (
    <View style={styles.header}>
      {announcement && <Icon name="bullhorn-outline" size={16} color={COLORS.primaryDark} />}
      <Text style={styles.author} numberOfLines={2}>{name}</Text>
      {isDriver && !announcement && (
        <View style={styles.badge}>
          <Icon name="steering" size={13} color={COLORS.sync.warning.foregroundMuted} />
          <Text style={styles.badgeText}>Driver</Text>
        </View>
      )}
    </View>
  );
}

export const MessageBubble = React.memo(({
  message, isSelf, showSender, clusterPosition, highlighted, replyUnavailable,
  currentUserId, currentUserIds, internalDriverChat, canRetry, isRetrying,
  onRetry, onLongPress, onReactionPress, onDoubleTapReaction, onOpenImage,
  onRetryMedia, onJumpToMessage, renderHighlightedText, formatTime, parseMessageText,
  chatImageSize, replyBubbleMinWidth,
}) => {
  const lastTapAtRef = useRef(0);
  const canReact = !internalDriverChat && !isPendingMessage(message);
  const handlePress = useCallback(() => {
    if (!canReact || !message.id) return;
    const now = Date.now();
    if (lastTapAtRef.current && now - lastTapAtRef.current <= DOUBLE_TAP_REACTION_DELAY_MS) {
      lastTapAtRef.current = 0;
      onDoubleTapReaction(message.id, HEART_REACTION);
    } else {
      lastTapAtRef.current = now;
    }
  }, [canReact, message.id, onDoubleTapReaction]);
  const showActions = useCallback(() => {
    lastTapAtRef.current = 0;
    onLongPress(message);
  }, [message, onLongPress]);
  const row = [styles.row, isSelf && styles.ownRow];
  if (message.deleted) {
    return (
      <View style={row}>
        <View style={styles.deleted} accessible accessibilityLabel="This message was deleted">
          <Icon name="cancel" size={15} color={COLORS.textSecondary} />
          <Text style={styles.deletedText}>This message was deleted</Text>
        </View>
      </View>
    );
  }
  const joinsAbove = clusterPosition === 'middle' || clusterPosition === 'last';
  const joinsBelow = clusterPosition === 'first' || clusterPosition === 'middle';
  const announcement = message.messageType === 'ADMIN_BROADCAST' && message.senderId === 'admin_hq_broadcast';
  const driver = message.isDriver === true && !internalDriverChat && !announcement;
  const sender = typeof message.senderName === 'string' && message.senderName.trim()
    ? message.senderName : message.isDriver ? 'Driver' : 'Tour member';
  const content = typeof message.text === 'string' ? message.text : '';
  const textParts = parseMessageText(content);
  const link = !isSelf && textParts.find(part => part.type === 'link');
  const time = formatTime(message.timestamp);
  const author = isSelf ? 'You' : driver ? `${sender}, driver` : sender;
  const reply = typeof message.replyTo?.messageId === 'string' && message.replyTo.messageId ? message.replyTo : null;

  return (
    <View style={[row, joinsAbove && styles.continuous]}>
      <View style={[styles.column, isSelf && styles.ownRow]}>
        <Pressable accessible={false} onPress={handlePress} onLongPress={showActions} delayLongPress={350}
          style={[
            styles.bubble, isSelf && styles.own, driver && !isSelf && styles.driver,
            announcement && styles.announcement,
            joinsAbove && (isSelf ? styles.joinAboveRight : styles.joinAboveLeft),
            joinsBelow && (isSelf ? styles.joinBelowRight : styles.joinBelowLeft),
            reply && { minWidth: replyBubbleMinWidth },
            isSelf && message.status === 'failed' && styles.failed,
            highlighted && styles.highlighted,
          ]}>
          {showSender && <Sender name={sender} isDriver={driver} announcement={announcement} />}
          {reply && <ReplyPreview reply={reply} isSelf={isSelf} onJump={onJumpToMessage} unavailable={replyUnavailable} />}
          {message.type === 'image' && !internalDriverChat && (
            <ImageMessage key={message.thumbnailUrl || message.imageUrl || message.id}
              message={message} onOpen={onOpenImage} onRetry={onRetryMedia}
              onLongPress={showActions} imageSize={chatImageSize} />
          )}
          {!!content && (
            <Text style={[styles.text, isSelf && styles.ownText]}
              accessible accessibilityLabel={`${author}. ${content}`}
              accessibilityHint="Activate for message actions"
              accessibilityActions={[{ name: 'activate', label: 'Message actions' }]}
              onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'activate') showActions(); }}>
              {textParts.map((part, index) => part.type === 'link' ? (
                <Text key={index} accessibilityRole="link" style={[styles.link, isSelf && styles.ownText]}
                  onPress={() => openChatExternalLink(part.content)}>{part.content}</Text>
              ) : <Text key={index}>{renderHighlightedText(part.content, isSelf)}</Text>)}
            </Text>
          )}
          {link && <LinkPreview url={link.content} />}
          <View style={styles.footer}>
            {!!time && <Text style={[styles.time, isSelf && styles.ownTime]}>{time}</Text>}
            {isSelf && <MessageStatus status={message.status} compact={joinsBelow} />}
          </View>
          {canRetry && (
            <TouchableOpacity style={styles.retry} onPress={() => onRetry(message)} disabled={isRetrying}
              accessibilityRole="button" accessibilityState={{ disabled: isRetrying, busy: isRetrying }}
              accessibilityLabel={isRetrying ? 'Retrying message' : 'Retry sending failed message'}>
              {isRetrying ? <ActivityIndicator size="small" color={COLORS.error} /> : <Icon name="refresh" size={17} color={COLORS.error} />}
              <Text style={styles.retryText}>{isRetrying ? 'Retrying…' : 'Try again'}</Text>
            </TouchableOpacity>
          )}
        </Pressable>
        {canReact && <MessageReactions reactions={message.reactions} onReactionPress={onReactionPress}
          messageId={message.id} currentUserId={currentUserId} currentUserIds={currentUserIds} />}
      </View>
    </View>
  );
});

export const MessageRow = React.memo(({ item, onSwipeReply, ...bubbleProps }) => {
  if (item.type === 'date') return <DateSeparator date={item.date} />;
  if (item.type === 'unread-separator') return <UnreadSeparator />;
  return (
    <SwipeToReplyMessageWrapper onSwipeReply={() => onSwipeReply(item.data, 'swipe')}
      disabled={!!item.data.deleted || isPendingMessage(item.data)}>
      <MessageBubble message={item.data} isSelf={item.presentation.isOwnMessage}
        showSender={item.presentation.showSender} clusterPosition={item.presentation.clusterPosition}
        {...bubbleProps} />
    </SwipeToReplyMessageWrapper>
  );
});

export const ChatTimeline = React.memo(({
  loading, messageListRef, groupedMessages, keyExtractor, renderMessageRow, renderEmptyMessages,
  listBottomSpacerHeight, onLayout, onContentSizeChange, onViewableItemsChanged, onScroll,
  onScrollBeginDrag, onScrollToIndexFailed, refreshing, onRefresh,
  hasMoreHistory, loadingOlderMessages, onLoadOlderMessages,
}) => {
  if (loading) return <ChatLoadingSkeleton />;
  return (
    <FlatList ref={messageListRef} contentContainerStyle={chatStyles.messagesScrollContainer}
      data={groupedMessages} keyExtractor={keyExtractor} renderItem={renderMessageRow}
      ListEmptyComponent={renderEmptyMessages}
      ListHeaderComponent={<LoadOlderControl visible={hasMoreHistory && groupedMessages.length > 0}
        loading={loadingOlderMessages} onPress={onLoadOlderMessages} />}
      ListFooterComponent={<View style={{ height: listBottomSpacerHeight }} />}
      removeClippedSubviews={Platform.OS === 'android'} initialNumToRender={20}
      maxToRenderPerBatch={12} updateCellsBatchingPeriod={24} windowSize={7}
      onLayout={onLayout} onContentSizeChange={onContentSizeChange} onViewableItemsChanged={onViewableItemsChanged}
      onScroll={onScroll} onScrollBeginDrag={onScrollBeginDrag} scrollEventThrottle={16}
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'} keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false} onScrollToIndexFailed={onScrollToIndexFailed}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh}
        colors={[COLORS.primary]} tintColor={COLORS.primary} />} />
  );
});
