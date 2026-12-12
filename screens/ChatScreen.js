import { Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import ChatController from '../components/chat/ChatController';
import styles from '../components/chat/chatStyles';

export default function ChatScreen(props) {
  const { tourId, internalDriverChat, canonicalIdentity, onBack } = props;
  // Never start listeners, read local history or accept a draft for an invalid route.
  if (!tourId || (internalDriverChat && canonicalIdentity?.principalType !== 'driver')) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.unavailable}>
          <Text style={styles.unavailableTitle}>{tourId ? 'Driver chat is private' : 'No tour selected'}</Text>
          <Text style={styles.unavailableBody}>{tourId
            ? 'Only drivers assigned to this tour can open this conversation.'
            : 'Open a tour to see its messages.'}</Text>
          <TouchableOpacity onPress={onBack} accessibilityRole="button" style={styles.backHome}>
            <Text style={styles.backHomeText}>Go back</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }
  return <ChatController {...props} />;
}
