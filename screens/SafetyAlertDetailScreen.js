import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getSafetyAlertDetail } from '../services/notifications/notificationDeviceApiService';

export default function SafetyAlertDetailScreen({ tourId, eventId, onBack }) {
  // A second tap may replace the event while this route is still mounted.
  // Never render actions for one event next to another event's summary.
  return <SafetyDetail key={JSON.stringify([tourId, eventId])} {...{ tourId, eventId, onBack }} />;
}

function SafetyDetail({ tourId, eventId, onBack }) {
  const [state, setState] = useState({ loading: true, alert: null, actionError: null, actionLoading: false });
  const [attempt, setAttempt] = useState(0);
  const activeRef = useRef(false);
  const busyRef = useRef(false);
  useEffect(() => {
    let active = true;
    activeRef.current = true;
    getSafetyAlertDetail({ tourId, eventId }).then(({ alert }) => {
      if (!active) return;
      if (alert?.tourId !== tourId || alert?.eventId !== eventId) throw new Error('Invalid alert');
      setState((current) => ({ ...current, loading: false, alert }));
    }).catch(() => active && setState((current) => ({ ...current, loading: false, alert: null })));
    return () => { active = false; activeRef.current = false; };
  }, [eventId, tourId, attempt]);
  const retry = () => {
    setState({ loading: true, alert: null, actionError: null, actionLoading: false });
    setAttempt((value) => value + 1);
  };
  const updateStatus = async (action) => {
    if (!activeRef.current || busyRef.current) return;
    busyRef.current = true;
    setState((current) => ({ ...current, actionLoading: true, actionError: null }));
    try {
      const result = await getSafetyAlertDetail({ tourId, eventId, action });
      if (!activeRef.current) return;
      if (result.alert?.tourId !== tourId || result.alert?.eventId !== eventId) throw new Error('Invalid alert');
      setState((current) => ({ ...current, alert: result.alert, actionLoading: false }));
    } catch (_error) {
      if (activeRef.current) setState((current) => ({ ...current, alert: null, actionLoading: false,
        actionError: 'We could not confirm the change. Refresh the alert to check its current status.' }));
    } finally {
      busyRef.current = false;
    }
  };
  const confirmResolve = () => Alert.alert(
    'Resolve this safety alert?',
    'Only mark this resolved when the response is complete. This cannot be moved back to an earlier status.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Mark resolved', style: 'destructive', onPress: () => updateStatus('resolve') },
    ],
  );
  return (
    <SafeAreaView style={{ flex: 1, padding: 20 }}>
      <ScrollView>
        <TouchableOpacity onPress={onBack} accessibilityRole="button"><Text>Back</Text></TouchableOpacity>
        {state.loading ? <ActivityIndicator /> : state.alert ? (
          <View>
            <Text style={{ fontSize: 24, fontWeight: '700' }}>Safety alert</Text>
            <Text style={{ marginTop: 12 }}>{state.alert.summary}</Text>
            <Text style={{ marginTop: 12 }}>Status: {state.alert.status}</Text>
            {state.alert.resolved ? <Text style={{ marginTop: 16 }}>This alert has been resolved.</Text> : (
              <View style={{ gap: 12, marginTop: 20 }}>
                {state.alert.status !== 'acknowledged' && state.alert.status !== 'in_progress' ? (
                  <TouchableOpacity disabled={state.actionLoading} onPress={() => updateStatus('acknowledge')} accessibilityRole="button">
                    <Text>Acknowledge alert</Text>
                  </TouchableOpacity>
                ) : null}
                {state.alert.status !== 'in_progress' ? (
                  <TouchableOpacity disabled={state.actionLoading} onPress={() => updateStatus('start_response')} accessibilityRole="button">
                    <Text>Start response</Text>
                  </TouchableOpacity>
                ) : null}
                {state.alert.status !== 'escalated' ? (
                  <TouchableOpacity disabled={state.actionLoading} onPress={() => updateStatus('escalate')} accessibilityRole="button">
                    <Text>Escalate alert</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity disabled={state.actionLoading} onPress={confirmResolve} accessibilityRole="button">
                  <Text>Mark resolved</Text>
                </TouchableOpacity>
                {state.actionLoading ? <ActivityIndicator /> : null}
              </View>
            )}
          </View>
        ) : (
          <View>
            <Text accessibilityRole="alert">{state.actionError || 'This safety alert is unavailable or you no longer have access.'}</Text>
            <TouchableOpacity accessibilityRole="button" onPress={retry}><Text>Refresh alert</Text></TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
