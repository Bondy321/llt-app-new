// screens/ChatScreen.js - Premium Chat Experience
import React from 'react';
import { ActivityIndicator, Image, Modal, Text, TouchableOpacity, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import * as Haptics from '../../services/hapticsService';
import { COLORS as THEME } from '../../theme';
import SyncStatusBanner from '../../components/SyncStatusBanner';
import { COLORS } from "./chatShared";
import { MessageActionMenu } from "./ChatMessageActions";
import styles from "./chatStyles";
export
// ==================== ATTACHMENT MENU ====================
const AttachmentMenu = ({
  visible,
  onClose,
  onPickImage,
  onTakePhoto
}) => {
  if (!visible) return null;
  return <View style={styles.attachmentMenu}>
      <TouchableOpacity style={styles.attachmentOption} accessibilityRole="button" onPress={() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      onPickImage();
    }} activeOpacity={0.7}>
        <View style={[styles.attachmentIconBg, {
        backgroundColor: THEME.primaryMuted
      }]}>
          <MaterialCommunityIcons name="image" size={24} color={COLORS.primaryBlue} />
        </View>
        <Text style={styles.attachmentLabel}>Gallery</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.attachmentOption} accessibilityRole="button" onPress={() => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      onTakePhoto();
    }} activeOpacity={0.7}>
        <View style={[styles.attachmentIconBg, {
        backgroundColor: THEME.errorLight
      }]}>
          <MaterialCommunityIcons name="camera" size={24} color={THEME.error} />
        </View>
        <Text style={styles.attachmentLabel}>Camera</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.attachmentOption} accessibilityRole="button" onPress={onClose} activeOpacity={0.7}>
        <View style={[styles.attachmentIconBg, {
        backgroundColor: COLORS.surfaceSecondary
      }]}>
          <MaterialCommunityIcons name="close" size={24} color={COLORS.secondaryText} />
        </View>
        <Text style={styles.attachmentLabel}>Cancel</Text>
      </TouchableOpacity>
    </View>;
};

export function ImageViewerModal({ imageUrl, onClose, onRetry }) {
  const [status, setStatus] = React.useState('loading');
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.imageViewerOverlay}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close photo" style={styles.imageViewerClose} onPress={onClose}>
          <MaterialCommunityIcons name="close" size={28} color={COLORS.white} />
        </TouchableOpacity>
        {status === 'failed' ? (
          <TouchableOpacity accessibilityRole="button" onPress={onRetry} style={styles.viewerRetry}>
            <Text style={styles.viewerText}>Photo unavailable. Return to chat and reload</Text>
          </TouchableOpacity>
        ) : (
          <Image source={{ uri: imageUrl }} accessibilityLabel="Shared photo" style={styles.fullScreenImage}
            resizeMode="contain" onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} />
        )}
        {status === 'loading' && <ActivityIndicator accessibilityLabel="Loading photo" style={{ position: 'absolute' }}
          size="large" color={COLORS.white} />}
      </View>
    </Modal>
  );
}
export const AttachmentTray = AttachmentMenu;
export const ChatActionSheet = MessageActionMenu;
export const ChatHeader = React.memo(({
  internalDriverChat, isSearchOpen, onBack, onToggleSearch, onSync,
  onlineCount, queueStats, isConnected, chatLoadError, onUnmute, mutedCount,
}) => {
  const failed = queueStats.failed > 0;
  const waiting = queueStats.pending + queueStats.syncing;
  const status = !isConnected ? 'Offline' : chatLoadError ? 'Updates paused'
    : onlineCount > 0 ? `${onlineCount} online` : '';
  const audience = internalDriverChat ? 'Drivers only' : 'Passengers and drivers';
  const details = failed ? `${queueStats.failed} unsent`
    : waiting ? `${waiting} ${isConnected ? 'sending' : 'queued'}` : status;
  return (
    <LinearGradient colors={internalDriverChat ? ['#10273F', '#184759'] : [COLORS.primaryDark, COLORS.primaryBlue]}
      start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.header}>
      <TouchableOpacity onPress={onBack} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Go back">
        <MaterialCommunityIcons name="arrow-left" size={26} color={COLORS.white} />
      </TouchableOpacity>
      <View style={styles.headerTitleContainer}>
        <View style={styles.headerTitleRow}>
          <MaterialCommunityIcons name={internalDriverChat ? 'lock-outline' : 'account-group-outline'} size={19} color={COLORS.white} />
          <Text style={styles.headerTitle} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.84}>
            {internalDriverChat ? 'Driver chat' : 'Group chat'}
          </Text>
        </View>
        <Text style={styles.onlineCount} numberOfLines={2} accessibilityLiveRegion="polite">
          {[audience, details].filter(Boolean).join('  ·  ')}
        </Text>
      </View>
      {mutedCount > 0 && <TouchableOpacity style={styles.syncNowBtn} onPress={onUnmute}
        accessibilityRole="button" accessibilityLabel={`Unmute senders in this chat (${mutedCount})`}>
        <MaterialCommunityIcons name="account-off-outline" size={21} color={COLORS.white} />
      </TouchableOpacity>}
      {(failed || waiting > 0) && <TouchableOpacity style={styles.syncNowBtn} onPress={onSync}
        accessibilityRole="button" accessibilityLabel={failed ? 'Retry unsent messages' : 'Sync queued messages'}>
        <MaterialCommunityIcons name={failed ? 'alert-circle-outline' : 'cloud-sync-outline'} size={23} color={failed ? '#FFDD9B' : COLORS.white} />
      </TouchableOpacity>}
      <TouchableOpacity style={styles.syncNowBtn} onPress={onToggleSearch}
        accessibilityRole="button" accessibilityLabel={isSearchOpen ? 'Close search' : 'Search chat messages'}>
        <MaterialCommunityIcons name={isSearchOpen ? 'close' : 'magnify'} size={25} color={COLORS.white} />
      </TouchableOpacity>
    </LinearGradient>
  );
});
export const ChatFeedbackHost = React.memo(({
  syncState,
  syncOutcomeText,
  lastSuccessfulSyncAt,
  onRetrySync,
  reactionFeedbackMessage,
  replyJumpFeedbackMessage,
  transientFeedback,
  imageSendState,
  onRetryImage,
  draftRestored
}) => {
  const feedbackRows = [];
  if (reactionFeedbackMessage) {
    feedbackRows.push({
      key: 'reaction',
      type: 'error',
      icon: 'wifi-alert',
      message: reactionFeedbackMessage
    });
  }
  if (replyJumpFeedbackMessage) {
    feedbackRows.push({
      key: 'reply-jump',
      type: 'info',
      icon: 'message-alert-outline',
      message: replyJumpFeedbackMessage
    });
  }
  if (transientFeedback?.message) {
    feedbackRows.push({
      key: 'transient',
      type: transientFeedback.type || 'info',
      icon: transientFeedback.icon || 'information-outline',
      message: transientFeedback.message
    });
  }
  if (draftRestored) {
    feedbackRows.push({
      key: 'draft',
      type: 'info',
      icon: 'content-save-edit-outline',
      message: 'Draft restored'
    });
  }
  if (imageSendState?.status && !['idle', 'preview'].includes(imageSendState.status)) {
    feedbackRows.push({
      key: 'image',
      type: imageSendState.status === 'failed' ? 'error' : imageSendState.status === 'success' ? 'success' : 'info',
      icon: imageSendState.status === 'failed' ? 'alert-circle-outline' : imageSendState.status === 'success' ? 'check-circle-outline' : 'image',
      message: imageSendState.message || 'Sending photo...',
      actionLabel: imageSendState.status === 'failed' && imageSendState.retryUri ? 'Retry' : '',
      onAction: imageSendState.status === 'failed' ? onRetryImage : null,
      loading: imageSendState.status === 'uploading'
    });
  }
  if (!syncState && feedbackRows.length === 0) return null;
  return <View style={styles.feedbackHost} accessibilityLiveRegion="polite">
      {syncState ? <SyncStatusBanner state={syncState} outcomeText={syncOutcomeText} lastSyncAt={lastSuccessfulSyncAt} onRetry={syncState?.canRetry ? onRetrySync : null} compact /> : null}
      {feedbackRows.map(item => <View key={item.key} style={[styles.feedbackPill, item.type === 'error' && styles.feedbackPillError, item.type === 'success' && styles.feedbackPillSuccess]}>
          {item.loading ? <ActivityIndicator size="small" color={COLORS.primaryBlue} /> : <MaterialCommunityIcons name={item.icon} size={16} color={item.type === 'error' ? THEME.error : item.type === 'success' ? THEME.success : COLORS.primaryBlue} />}
          <Text style={[styles.feedbackPillText, item.type === 'error' && styles.feedbackPillTextError, item.type === 'success' && styles.feedbackPillTextSuccess]}>
            {item.message}
          </Text>
          {item.actionLabel && item.onAction ? <TouchableOpacity style={styles.feedbackPillAction} onPress={item.onAction} activeOpacity={0.8}>
              <Text style={styles.feedbackPillActionText}>{item.actionLabel}</Text>
            </TouchableOpacity> : null}
        </View>)}
    </View>;
});
export const ChatLoadingSkeleton = () => <View style={styles.skeletonContainer}>
    {[0, 1, 2, 3, 4, 5].map(item => <View key={`chat-skeleton-${item}`} style={[styles.skeletonRow, item % 3 === 2 ? styles.skeletonRowSelf : styles.skeletonRowOther]}>
        <View style={[styles.skeletonBubble, item % 2 === 0 && styles.skeletonBubbleWide]} />
      </View>)}
  </View>;
export const LoadOlderControl = React.memo(({
  visible,
  loading,
  onPress
}) => {
  if (!visible) return null;
  return <TouchableOpacity style={styles.loadOlderButton} onPress={onPress} activeOpacity={0.86} disabled={loading} accessibilityRole="button" accessibilityLabel={loading ? 'Loading older messages' : 'Load older messages'}>
      {loading ? <ActivityIndicator size="small" color={COLORS.primaryBlue} /> : <MaterialCommunityIcons name="chevron-up" size={18} color={COLORS.primaryBlue} />}
      <Text style={styles.loadOlderButtonText}>{loading ? 'Loading older messages' : 'Load older messages'}</Text>
    </TouchableOpacity>;
});
export const ChatFloatingJump = React.memo(({ mode, count, summary, onJumpToUnread, onJumpToLatest }) => {
  if (mode === 'none') return null;
  const unread = mode === 'unread' && summary?.count > 0;
  return (
    <View style={styles.jumpBar}>
      {unread && <TouchableOpacity style={styles.jumpAction} accessibilityRole="button" onPress={onJumpToUnread}
        accessibilityLabel={`Jump to first unread message, ${summary.count} unread`}>
        <Text style={styles.jumpLabel} numberOfLines={1}>{summary.count} unread</Text>
      </TouchableOpacity>}
      <TouchableOpacity style={[styles.jumpAction, unread && styles.jumpDivider]} accessibilityRole="button"
        accessibilityLabel="Jump to latest message" onPress={onJumpToLatest}>
        {mode === 'new' && <Text style={styles.jumpLabel} numberOfLines={1}>{count} new</Text>}
        <MaterialCommunityIcons name="arrow-down" size={20} color={COLORS.white} />
      </TouchableOpacity>
    </View>
  );
});
