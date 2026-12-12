import { useState } from 'react';
import { ActivityIndicator, Image, Text, TouchableOpacity, View } from 'react-native';
import Icon from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import { COLORS } from '../../theme';
import { getExternalLinkDomain, getReactionUserIds, openChatExternalLink } from './chatShared';
import { isPendingMessage } from '../../utils/chatTimeline';
import styles from './chatTimelineStyles';

export function MessageReactions({ reactions, onReactionPress, messageId, currentUserId, currentUserIds = [] }) {
  if (!reactions) return null;
  const visible = Object.entries(reactions)
    .map(([emoji, users]) => ({ emoji, ids: getReactionUserIds(users) }))
    .filter(({ ids }) => ids.length > 0);
  if (!visible.length) return null;
  const aliases = new Set([currentUserId, ...currentUserIds].filter(Boolean));
  return (
    <View style={styles.reactionRow}>
      {visible.map(({ emoji, ids }) => {
        const selected = ids.some(id => aliases.has(id));
        return (
          <TouchableOpacity key={emoji} style={styles.reactionTarget} onPress={() => onReactionPress(messageId, emoji)}
            accessibilityRole="button" accessibilityState={{ selected }}
            accessibilityLabel={`${emoji}, ${ids.length} reaction${ids.length === 1 ? '' : 's'}`}
            accessibilityHint={selected ? 'Remove your reaction' : 'Add your reaction'}>
            <View style={[styles.reaction, selected && styles.reacted]}>
              <Text style={styles.emoji}>{emoji}</Text>
              <Text style={[styles.count, selected && styles.reactedCount]}>{ids.length}</Text>
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export function ImageMessage({ message, onOpen, onRetry, onLongPress, imageSize }) {
  const [previewState, setPreviewState] = useState('loading');
  const { thumbnailUrl, imageUrl, mediaState } = message;
  const uri = thumbnailUrl || imageUrl;
  const resolving = mediaState === 'loading';
  const failed = !resolving && (mediaState === 'retryable' || !uri || previewState === 'error');
  const busy = resolving || (!failed && previewState === 'loading');
  if (failed && !message.photoId && isPendingMessage(message)) {
    return (
      <View style={[styles.media, { width: imageSize, minHeight: 92 }]} accessible accessibilityLabel="Photo preview unavailable">
        <Icon name="image-outline" size={30} color={COLORS.textSecondary} />
        <Text style={styles.photoError}>Photo preview unavailable</Text>
      </View>
    );
  }
  const retry = () => {
    setPreviewState('loading');
    if (message.photoId || !uri) onRetry(message);
  };
  const label = busy ? 'Loading photo' : failed ? 'Retry loading photo' : 'Open photo';
  return (
    <TouchableOpacity style={[styles.media, { width: imageSize, height: imageSize }]}
      accessibilityActions={busy ? [] : [{ name: 'actions', label: 'Message actions' }]}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'actions') onLongPress(); }}
      onPress={failed ? retry : () => onOpen(imageUrl || uri)}
      disabled={busy} activeOpacity={0.88} onLongPress={onLongPress} delayLongPress={350}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy, disabled: busy }}>
      {failed ? (
        <View style={styles.mediaOverlay}>
          <Icon name="image-broken" size={28} color={COLORS.textSecondary} />
          <Text style={styles.photoError}>Photo unavailable</Text>
          <Text style={styles.photoRetry}>Tap to retry</Text>
        </View>
      ) : !resolving && uri ? (
        <Image source={{ uri }} resizeMode="cover" style={{ width: imageSize, height: imageSize }}
          onLoad={() => setPreviewState('ready')} onError={() => setPreviewState('error')} />
      ) : null}
      {busy && <View style={styles.mediaOverlay}><ActivityIndicator color={COLORS.primary} /></View>}
    </TouchableOpacity>
  );
}

export function LinkPreview({ url }) {
  const domain = getExternalLinkDomain(url);
  if (domain === 'unknown') return null;
  return (
    <TouchableOpacity style={styles.preview} onPress={() => openChatExternalLink(url)}
      accessibilityRole="link" accessibilityLabel={`Open ${domain}`}>
      <Icon name="link-variant" size={16} color={COLORS.primary} />
      <Text style={styles.previewLabel} numberOfLines={1}>{domain}</Text>
      <Icon name="open-in-new" size={15} color={COLORS.primary} />
    </TouchableOpacity>
  );
}

export function ReplyPreview({ reply, isSelf, onJump, unavailable }) {
  const sender = unavailable ? null : typeof reply.senderName === 'string' && reply.senderName.trim() || 'Participant';
  const preview = unavailable ? 'Original message unavailable' : typeof reply.previewText === 'string' && reply.previewText.trim() || 'Message';
  return (
    <TouchableOpacity style={[styles.reply, isSelf && styles.ownReply]} activeOpacity={0.8}
      onPress={() => onJump(reply.messageId, reply.idempotencyKey)} disabled={unavailable}
      accessibilityRole={unavailable ? 'text' : 'button'}
      accessibilityLabel={unavailable ? preview : `Go to message from ${sender}. ${preview}`}>
      <View style={styles.quote}>
        {!!sender && <Text numberOfLines={1} style={[styles.quoteName, isSelf && styles.ownText]}>{sender}</Text>}
        <Text numberOfLines={2} style={[styles.quotePreview, isSelf && styles.ownTime]}>{preview}</Text>
      </View>
      {!unavailable && <Icon name="arrow-top-right" size={16} color={isSelf ? COLORS.white : COLORS.textSecondary} />}
    </TouchableOpacity>
  );
}

// The server confirms persistence. It cannot prove someone read the message.
const deliveryStates = {
  sending: ['clock-outline', 'Sending'],
  queued: ['clock-outline', 'Queued'],
  failed: ['alert-circle-outline', 'Not sent'],
  sent: ['check', 'Sent'],
  delivered: ['check', 'Sent'],
};

export function MessageStatus({ status, compact }) {
  if (!Object.prototype.hasOwnProperty.call(deliveryStates, status)) return null;
  const [icon, label] = deliveryStates[status];
  return (
    <View style={styles.status} accessible accessibilityLabel={label} accessibilityLiveRegion="polite">
      <Icon name={icon} color={COLORS.white} size={15} />
      {(!compact || label !== 'Sent') && <Text style={styles.statusText}>{label}</Text>}
    </View>
  );
}
