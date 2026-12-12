import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getMarketingNotificationDetail } from '../services/notifications/notificationDeviceApiService';

export default function MarketingNotificationDetailScreen({ broadcastId, categoryKey, onBack }) {
  return <MarketingDetail key={JSON.stringify([categoryKey, broadcastId])} {...{ broadcastId, categoryKey, onBack }} />;
}

function MarketingDetail({ broadcastId, categoryKey, onBack }) {
  const [state, setState] = useState({ loading: true, detail: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    getMarketingNotificationDetail({ broadcastId, categoryKey })
      .then(({ detail }) => {
        if (!active) return;
        if (detail?.broadcastId !== broadcastId || detail?.categoryKey !== categoryKey) throw new Error('Invalid detail');
        setState({ loading: false, detail, error: null });
      })
      .catch((error) => active && setState({ loading: false, detail: null, error: error?.code || 'UNAVAILABLE' }));
    return () => { active = false; };
  }, [broadcastId, categoryKey, attempt]);
  const unavailable = ['EXPIRED', 'NOT_FOUND', 'INVALID_INPUT', 'CONSENT_REQUIRED'].includes(state.error);
  const retry = () => {
    setState({ loading: true, detail: null, error: null });
    setAttempt((value) => value + 1);
  };
  return <SafeAreaView style={{ flex: 1, padding: 20 }}><ScrollView>
    <TouchableOpacity onPress={onBack} accessibilityRole="button"><Text>Back</Text></TouchableOpacity>
    {state.loading ? <ActivityIndicator /> : state.detail ? (
      <View>
        <Text style={{ fontSize: 24, fontWeight: '700' }}>{state.detail.title}</Text>
        <Text style={{ marginTop: 12 }}>{state.detail.body}</Text>
      </View>
    ) : unavailable ? <Text>This notification is no longer available.</Text> : (
      <View>
        <Text accessibilityRole="alert">We couldn’t load this notification. Check your connection and try again.</Text>
        <TouchableOpacity accessibilityRole="button" onPress={retry}><Text>Try again</Text></TouchableOpacity>
      </View>
    )}
  </ScrollView></SafeAreaView>;
}
