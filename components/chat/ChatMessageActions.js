// screens/ChatScreen.js - Premium Chat Experience
import { useCallback, useMemo, useRef, useState } from 'react';
import { Animated, Modal, PanResponder, Pressable, ScrollView, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import * as Haptics from '../../services/hapticsService';
import { COLORS as THEME, SPACING } from '../../theme';
import {
  buildReplyPreviewText,
  COLORS,
  DEFAULT_CHAT_WINDOW_WIDTH,
  getSwipeReplyDragState,
  normalizeTimestamp,
  QUICK_REACTIONS,
  shouldStartSwipeReplyGesture,
  shouldTriggerSwipeReplyOnRelease,
  URL_REGEX,
} from './chatShared';
import { REPORT_REASON_OPTIONS } from '../../services/contentModerationService';
import { isPendingMessage } from '../../utils/chatTimeline';
import styles from "./chatStyles";
function MenuItem({ icon, label, onPress, danger }) {
  return (
    <TouchableOpacity style={styles.actionMenuItem} accessibilityRole="button" onPress={onPress}>
      <MaterialCommunityIcons name={icon} size={21} color={danger ? THEME.error : COLORS.darkText} />
      <Text style={[styles.actionMenuText, danger && { color: THEME.error }, { flexShrink: 1 }]}>{label}</Text>
    </TouchableOpacity>
  );
}

export function MessageActionMenu({
  visible, onClose, message, onCopy, onReply, onReact, onDelete, onReport, onMuteSender,
  onCopyLink, onOpenLink, canDelete, canReport, canMuteSender, allowReactions, insets,
}) {
  const [page, setPage] = useState('actions');
  if (!visible || !message || message.deleted) return null;
  const pending = isPendingMessage(message);
  const timestamp = normalizeTimestamp(message.timestamp);
  const time = Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString([], {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }) : '';
  const hasLink = typeof message.text === 'string' && new RegExp(URL_REGEX).test(message.text);
  const goBack = () => page === 'actions' ? onClose() : setPage('actions');
  return (
    <Modal transparent visible animationType="fade" onRequestClose={goBack}>
      <View style={styles.actionMenuOverlay}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityRole="button" accessibilityLabel="Dismiss message options" />
        <View style={[styles.actionMenuSheet, { maxHeight: '90%', paddingBottom: Math.max(insets?.bottom || 0, SPACING.md) }]}>
          <View style={styles.actionMenuHandle} />
          <ScrollView key={page} keyboardShouldPersistTaps="handled">
            <View style={styles.actionMessagePreviewCard}>
              <View style={styles.actionMessagePreviewHeader}>
                <Text style={styles.actionMessageSender} numberOfLines={1}>{message.senderName || 'Tour participant'}</Text>
                <Text style={styles.actionMessageTime}>{time}</Text>
              </View>
              <Text style={styles.actionMessagePreviewText} numberOfLines={2}>{buildReplyPreviewText(message).slice(0, 120)}</Text>
            </View>
            {page === 'report' ? <>
              <Text style={styles.actionMenuText} accessibilityRole="header">Select a reason to send this message to Loch Lomond Travel for review.</Text>
              {REPORT_REASON_OPTIONS.map(({ key, label }) =>
                <MenuItem key={key} icon="flag-outline" label={label} onPress={() => onReport(key)} />)}
            </> : page === 'delete' ? <>
              <Text style={styles.actionMenuText} accessibilityRole="header">Delete this message for everyone?</Text>
              <MenuItem icon="delete-outline" label="Delete for everyone" danger onPress={onDelete} />
            </> : <>
              {allowReactions && !pending && <View style={styles.actionQuickReactionRow}>
                {QUICK_REACTIONS.map(emoji => (
                  <TouchableOpacity key={emoji} style={styles.actionQuickReaction} accessibilityRole="button"
                    accessibilityLabel={`React with ${emoji}`} onPress={() => onReact(emoji)}>
                    <Text style={styles.actionQuickReactionEmoji}>{emoji}</Text>
                  </TouchableOpacity>
                ))}
              </View>}
              {!pending && <MenuItem icon="reply-outline" label="Reply" onPress={onReply} />}
              {typeof message.text === 'string' && Boolean(message.text.trim()) && <MenuItem icon="content-copy" label="Copy text" onPress={onCopy} />}
              {hasLink && <>
                <MenuItem icon="open-in-new" label="Open link" onPress={onOpenLink} />
                <MenuItem icon="link-variant" label="Copy link" onPress={onCopyLink} />
              </>}
              {canMuteSender && <MenuItem icon="account-cancel-outline" label="Mute sender" onPress={onMuteSender} />}
              {canReport && <MenuItem icon="flag-outline" label="Report message" onPress={() => setPage('report')} />}
              {canDelete && !pending && <MenuItem icon="delete-outline" label="Delete message" danger onPress={() => setPage('delete')} />}
            </>}
            <MenuItem icon={page === 'actions' ? 'close' : 'arrow-left'} label={page === 'actions' ? 'Cancel' : 'Back'} onPress={goBack} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export const SwipeReplyHint = ({
  visible,
  onDismiss
}) => {
  if (!visible) return null;
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel="Swipe right to reply. Dismiss tip" style={styles.swipeReplyHint} activeOpacity={0.92} onPress={onDismiss}>
      <MaterialCommunityIcons name="gesture-swipe-right" size={16} color={COLORS.primaryBlue} />
      <Text style={styles.swipeReplyHintText}>Swipe right on a message to reply.</Text>
      <MaterialCommunityIcons name="close" size={14} color={COLORS.secondaryText} />
    </TouchableOpacity>;
};
export const SwipeToReplyMessageWrapper = ({
  children,
  onSwipeReply,
  disabled = false
}) => {
  const {
    width: windowWidth
  } = useWindowDimensions();
  const translateX = useRef(new Animated.Value(0)).current;
  const feedbackScale = useRef(new Animated.Value(0.9)).current;
  const feedbackOpacity = useRef(new Animated.Value(0)).current;
  const triggerLatchRef = useRef(false);
  const readyToReplyRef = useRef(false);
  const peakDragRef = useRef(0);
  const [isReadyToReply, setIsReadyToReply] = useState(false);
  const setReadyToReply = useCallback((isReady, shouldPulse = false) => {
    if (isReady === readyToReplyRef.current) return;
    readyToReplyRef.current = isReady;
    setIsReadyToReply(isReady);
    if (isReady && shouldPulse) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  }, []);
  const resetToOrigin = useCallback(({
    unlockTrigger = true
  } = {}) => {
    Animated.parallel([Animated.spring(translateX, {
      toValue: 0,
      useNativeDriver: true,
      speed: 26,
      bounciness: 4
    }), Animated.timing(feedbackOpacity, {
      toValue: 0,
      duration: 120,
      useNativeDriver: true
    }), Animated.timing(feedbackScale, {
      toValue: 0.9,
      duration: 120,
      useNativeDriver: true
    })]).start(() => {
      if (unlockTrigger) {
        triggerLatchRef.current = false;
      }
      readyToReplyRef.current = false;
      peakDragRef.current = 0;
      setIsReadyToReply(false);
    });
  }, [translateX, feedbackOpacity, feedbackScale]);
  const triggerSwipeReply = useCallback((resetOptions = {}) => {
    if (triggerLatchRef.current) return;
    triggerLatchRef.current = true;
    readyToReplyRef.current = true;
    setIsReadyToReply(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    resetToOrigin(resetOptions);
    onSwipeReply?.();
  }, [onSwipeReply, resetToOrigin]);
  const panResponder = useMemo(() => PanResponder.create({
    onPanResponderGrant: () => {
      translateX.stopAnimation();
      feedbackOpacity.stopAnimation();
      feedbackScale.stopAnimation();
      translateX.setValue(0);
      feedbackOpacity.setValue(0);
      feedbackScale.setValue(0.9);
      triggerLatchRef.current = false;
      readyToReplyRef.current = false;
      peakDragRef.current = 0;
      setIsReadyToReply(false);
    },
    onMoveShouldSetPanResponder: (_event, gestureState) => {
      return shouldStartSwipeReplyGesture(gestureState, {
        disabled
      });
    },
    onMoveShouldSetPanResponderCapture: (_event, gestureState) => {
      return shouldStartSwipeReplyGesture(gestureState, {
        disabled
      });
    },
    onPanResponderMove: (_event, gestureState) => {
      if (triggerLatchRef.current) return;
      const dragState = getSwipeReplyDragState(gestureState, {
        screenWidth: windowWidth || DEFAULT_CHAT_WINDOW_WIDTH,
        peakDragX: peakDragRef.current
      });
      peakDragRef.current = dragState.peakDragX;
      translateX.setValue(dragState.dragX);
      feedbackOpacity.setValue(0.18 + dragState.progress * 0.82);
      feedbackScale.setValue(0.9 + dragState.progress * 0.12);
      setReadyToReply(dragState.isReleaseReady, true);
      if (dragState.shouldSnapActivate) {
        triggerSwipeReply({
          unlockTrigger: false
        });
      }
    },
    onPanResponderRelease: (_event, gestureState) => {
      if (triggerLatchRef.current) {
        resetToOrigin({
          unlockTrigger: true
        });
        return;
      }
      if (shouldTriggerSwipeReplyOnRelease(gestureState, {
        peakDragX: peakDragRef.current
      })) {
        triggerSwipeReply({
          unlockTrigger: true
        });
        return;
      }
      resetToOrigin({
        unlockTrigger: true
      });
    },
    onPanResponderTerminate: () => resetToOrigin({
      unlockTrigger: true
    }),
    onPanResponderTerminationRequest: () => false
  }), [disabled, feedbackOpacity, feedbackScale, resetToOrigin, setReadyToReply, translateX, triggerSwipeReply, windowWidth]);
  const feedbackColor = isReadyToReply ? THEME.success : COLORS.primaryBlue;
  return <View style={styles.swipeReplyRowContainer}>
      <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.swipeReplyFeedback, isReadyToReply && styles.swipeReplyFeedbackReady, {
      opacity: feedbackOpacity,
      transform: [{
        scale: feedbackScale
      }]
    }]}>
        <MaterialCommunityIcons name={isReadyToReply ? 'reply' : 'reply-outline'} size={16} color={feedbackColor} />
        <Text style={[styles.swipeReplyFeedbackText, isReadyToReply && styles.swipeReplyFeedbackTextReady]}>
          {isReadyToReply ? 'Reply ready' : 'Reply'}
        </Text>
      </Animated.View>
      <Animated.View style={{
      transform: [{
        translateX
      }]
    }} {...panResponder.panHandlers}>
        {children}
      </Animated.View>
    </View>;
};

// ==================== ATTACHMENT MENU ====================
