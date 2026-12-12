import { useCallback } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import Icon from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import { COLORS } from '../../theme';
import styles from './chatTimelineStyles';
import chatStyles from './chatStyles';

export default function useChatEmptyRenderer(context, late) {
  const { chatLoadError, internalDriverChat, isConnected, setSubscriptionRevision } = context;
  const renderEmptyMessages = useCallback(() => {
    const offline = !isConnected && !chatLoadError;
    const title = chatLoadError ? 'Messages unavailable' : offline ? 'You’re offline'
      : internalDriverChat ? 'Driver chat' : 'Say hello to your group';
    const body = chatLoadError || (offline ? 'Messages will appear when you reconnect.'
      : internalDriverChat ? 'Use this chat for handovers and meeting points with the other drivers on your tour. Passengers can’t see these messages.'
        : 'Passengers and drivers on this tour can see the messages and photos you share.');
    const icon = chatLoadError || offline ? 'cloud-off-outline' : internalDriverChat ? 'steering' : 'chat-processing-outline';
    return (
      <View style={styles.empty}>
        <View style={styles.emptyIcon}><Icon name={icon} size={32} color={COLORS.primary} /></View>
        <Text style={styles.emptyTitle} accessibilityRole={chatLoadError ? 'alert' : 'header'}>{title}</Text>
        <Text style={styles.emptyBody}>{body}</Text>
        {!!chatLoadError && (
          <TouchableOpacity style={chatStyles.emptyRetryButton} onPress={() => setSubscriptionRevision(current => current + 1)}
            accessibilityRole="button" accessibilityLabel="Retry loading messages">
            <Icon name="refresh" size={18} color={COLORS.white} />
            <Text style={chatStyles.emptyRetryButtonText}>Retry</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  }, [chatLoadError, internalDriverChat, isConnected, setSubscriptionRevision]);
  Object.assign(late.current, { renderEmptyMessages });
  return { renderEmptyMessages };
}
