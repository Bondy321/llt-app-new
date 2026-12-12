import { Keyboard, KeyboardAvoidingView, Platform, Text, TouchableOpacity, View } from 'react-native';
import ChatSearch from './ChatSearch';
import { SafeAreaView } from 'react-native-safe-area-context';
import MaterialCommunityIcons from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import * as Haptics from '../../services/hapticsService';
import { COLORS as THEME } from '../../theme';
import { TypingIndicator, isMessageOwnedByCurrentSession, getMessageModerationSenderKey } from "./chatShared";
import { SwipeReplyHint } from "./ChatMessageActions";
import { ImageViewerModal, AttachmentTray, ChatActionSheet, ChatHeader, ChatFeedbackHost, ChatFloatingJump } from "./ChatChrome";
import { ChatTimeline, ChatComposer } from "./ChatTimeline";
import styles from "./chatStyles";
export default function ChatView(props) {
  const {
    canonicalIdentity,
    chatLoadError,
    composerBottomInset,
    dismissSwipeReplyHint,
    draftRestored,
    groupedMessages,
    handleCopyFirstLink,
    handleCopyMessage,
    handleDeleteMessage,
    handleLoadOlderMessages,
    handleManualSync,
    handleMuteSender,
    handleOpenFirstLink,
    handlePickImage,
    handleReaction,
    handleRefresh,
    handleReplyToMessage,
    handleRetryImageSend,
    handleScroll,
    handleScrollToIndexFailed,
    isAtBottom,
    handleScrollBeginDrag,
    handleSendMessage,
    handleTakePhoto,
    handleTextChange,
    hasMoreHistory,
    imageSendState,
    inputHeight,
    inputText,
    insets,
    internalDriverChat,
    isAtBottomRef,
    isConnected,
    isSearchOpen,
    jumpToUnread,
    keyExtractor,
    lastSuccessfulSyncAt,
    listBottomSpacerHeight,
    listContentHeightRef,
    listViewportHeightRef,
    loading,
    loadingOlderMessages,
    markActiveChatRead,
    messageListRef,
    messages,
    newMessagesCount,
    onBack,
    presenceInfo,
    preserveScrollAfterPrependRef,
    queueStats,
    reactionFeedbackMessage,
    refreshing,
    renderEmptyMessages,
    renderMessageRow,
    replyJumpFeedbackMessage,
    replyingToMessage,
    scrollToBottom,
    selectedMessage,
    sending,
    setComposerHeight,
    setInputHeight,
    setIsSearchOpen,
    setNewMessagesCount,
    setReplyingToMessage,
    setSearchFilter,
    setSearchQuery,
    setSelectedMessage,
    setShowActionMenu,
    setShowAttachmentMenu,
    setSubscriptionRevision,
    setViewingImage,
    showActionMenu,
    showAttachmentMenu,
    showJumpToUnread,
    showSwipeReplyHint,
    syncBannerContract,
    syncBannerOutcomeText,
    transientFeedback,
    typingUsers,
    unreadSummary,
    viewingImage,
    visibleMessages
  } = props;
  const own = isMessageOwnedByCurrentSession(selectedMessage, canonicalIdentity);
  const other = Boolean(selectedMessage?.id && !selectedMessage.deleted && !own);
  return <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <ChatHeader mutedCount={Object.keys(props.mutedSenderIds).length} onUnmute={props.handleUnmuteSenders}
        chatLoadError={chatLoadError} internalDriverChat={internalDriverChat} isSearchOpen={isSearchOpen} onBack={onBack}
        onToggleSearch={() => {
          if (isSearchOpen) Keyboard.dismiss();
          setShowAttachmentMenu(false);
          setIsSearchOpen(!isSearchOpen);
          setSearchQuery('');
          setSearchFilter('all');
          props.setActiveSearchResultIndex(0);
        }} onSync={() => handleManualSync({ retryFailedOnly: queueStats.failed > 0 })} onlineCount={presenceInfo.onlineCount} queueStats={queueStats} isConnected={isConnected} />

      {chatLoadError && messages.length > 0 ? <View style={styles.liveErrorBanner} accessibilityRole="alert">
          <MaterialCommunityIcons name="cloud-alert-outline" size={17} color={THEME.error} />
          <Text style={styles.liveErrorBannerText} numberOfLines={2}>
            Live updates paused. Your existing messages are still available.
          </Text>
          <TouchableOpacity onPress={() => setSubscriptionRevision(current => current + 1)} accessibilityRole="button" accessibilityLabel="Retry live chat updates">
            <Text style={styles.liveErrorBannerAction}>Retry</Text>
          </TouchableOpacity>
        </View> : null}

      {isSearchOpen && <ChatSearch {...props} />}

      <SwipeReplyHint visible={!isSearchOpen && !props.isKeyboardVisible && showSwipeReplyHint && visibleMessages.length > 0} onDismiss={dismissSwipeReplyHint} />

      <ChatFeedbackHost syncState={syncBannerContract} syncOutcomeText={syncBannerOutcomeText} lastSuccessfulSyncAt={lastSuccessfulSyncAt} onRetrySync={() => handleManualSync({
      retryFailedOnly: true
    })} reactionFeedbackMessage={reactionFeedbackMessage} replyJumpFeedbackMessage={replyJumpFeedbackMessage} transientFeedback={transientFeedback} imageSendState={imageSendState} onRetryImage={handleRetryImageSend} draftRestored={draftRestored} />

      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.keyboardAvoidingContainer} keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}>
        <View style={styles.timelineArea}>
        <ChatTimeline onViewableItemsChanged={props.onViewableItemsChanged} loading={loading} messageListRef={messageListRef} groupedMessages={groupedMessages} keyExtractor={keyExtractor} renderMessageRow={renderMessageRow} renderEmptyMessages={renderEmptyMessages} listBottomSpacerHeight={listBottomSpacerHeight} onLayout={event => {
        listViewportHeightRef.current = event.nativeEvent.layout.height;
      }} onContentSizeChange={(_, contentHeight) => {
        const preserveRequest = preserveScrollAfterPrependRef.current;
        const previousContentHeight = listContentHeightRef.current;
        listContentHeightRef.current = contentHeight;
        if (preserveRequest) {
          preserveScrollAfterPrependRef.current = null;
          const delta = Math.max(contentHeight - preserveRequest.previousContentHeight, 0);
          messageListRef.current?.scrollToOffset({
            offset: preserveRequest.previousScrollY + delta,
            animated: false
          });
          return;
        }
        if (isAtBottomRef.current && !props.isJumpingToMessage?.() && contentHeight >= previousContentHeight) {
          scrollToBottom(false);
        }
      }} onScroll={handleScroll} onScrollBeginDrag={handleScrollBeginDrag} onScrollToIndexFailed={handleScrollToIndexFailed} refreshing={refreshing} onRefresh={handleRefresh} hasMoreHistory={hasMoreHistory && !(isSearchOpen && (props.searchQuery.trim() || props.searchFilter !== 'all'))} loadingOlderMessages={loadingOlderMessages} onLoadOlderMessages={handleLoadOlderMessages} />

        {!loading && !isSearchOpen && <ChatFloatingJump
          mode={showJumpToUnread ? 'unread' : newMessagesCount > 0 ? 'new' : !isAtBottom ? 'latest' : 'none'}
          count={newMessagesCount} summary={unreadSummary} onJumpToUnread={jumpToUnread} onJumpToLatest={() => {
        scrollToBottom(true);
        setNewMessagesCount(0);
        markActiveChatRead({
          force: true
        });
      }} />}

        </View>
        {!loading && !isSearchOpen && <TypingIndicator typingUsers={typingUsers} />}
        <AttachmentTray visible={!internalDriverChat && showAttachmentMenu} onClose={() => setShowAttachmentMenu(false)} onPickImage={handlePickImage} onTakePhoto={handleTakePhoto} />

        {!isSearchOpen && <ChatComposer isConnected={isConnected} isKeyboardVisible={props.isKeyboardVisible}
          imageSendState={imageSendState} onConfirmPhoto={props.handleConfirmPhoto} onCancelPhoto={props.handleCancelPhoto}
          composerBottomInset={composerBottomInset} inputHeight={inputHeight} inputText={inputText} sending={sending} replyingToMessage={replyingToMessage} showAttachmentMenu={showAttachmentMenu} attachmentsEnabled={!internalDriverChat} onComposerLayout={event => {
        const nextHeight = Math.ceil(event.nativeEvent.layout.height);
        setComposerHeight(prev => prev === nextHeight ? prev : nextHeight);
      }} onCancelReply={() => setReplyingToMessage(null)} onToggleAttachments={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        Keyboard.dismiss();
        setShowAttachmentMenu(prev => !prev);
      }} onTextChange={handleTextChange} onInputContentSizeChange={event => setInputHeight(event.nativeEvent.contentSize.height)} onSendMessage={handleSendMessage} />}
      </KeyboardAvoidingView>

      {/* Modals */}
      {showActionMenu && <ChatActionSheet key={selectedMessage?.id} visible onClose={() => {
      setShowActionMenu(false);
      setSelectedMessage(null);
    }} message={selectedMessage} onCopy={handleCopyMessage} onReply={handleReplyToMessage} onReact={emoji => {
      setShowActionMenu(false);
      if (selectedMessage?.id && emoji) {
        handleReaction(selectedMessage.id, emoji);
      }
    }} onCopyLink={handleCopyFirstLink} onOpenLink={handleOpenFirstLink}
      onDelete={handleDeleteMessage} onReport={props.submitSelectedMessageReport} onMuteSender={handleMuteSender}
      canDelete={!internalDriverChat && own} canReport={other}
      canMuteSender={other && Boolean(getMessageModerationSenderKey(selectedMessage))}
      allowReactions={!internalDriverChat} insets={insets} />}

      {viewingImage && <ImageViewerModal key={viewingImage} imageUrl={viewingImage}
        onClose={() => setViewingImage(null)} onRetry={() => {
          const row = visibleMessages.find(message => message.imageUrl === viewingImage || message.thumbnailUrl === viewingImage);
          setViewingImage(null);
          if (row?.photoId) props.retryMessageMedia(row);
        }} />}
    </SafeAreaView>;
}
