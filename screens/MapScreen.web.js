import { useEffect, useState } from 'react';
import useWebCoachLocation from '../components/map/useWebCoachLocation';
import { Alert, ScrollView, StyleSheet, Text, TouchableOpacity, View, Linking } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS, SPACING, RADIUS } from '../theme';
import { getDriverLocationPresentation } from '../utils/driverLocation';
const { buildDirectionsUrls } = require('../utils/directions');
const { resolvePrimaryPickup } = require('../utils/pickupPresentation');

export default function MapScreen({ onBack, tourId, tourData, bookingData, isConnected = true }) {
  const { record, status, retry } = useWebCoachLocation(tourId, isConnected);
  const [, refreshAge] = useState(0);
  useEffect(() => {
    if (!record) return undefined;
    const timer = setInterval(() => refreshAge(age => age + 1), 30000);
    return () => clearInterval(timer);
  }, [record]);
  const presentation = getDriverLocationPresentation(record);
  const primaryPickup = resolvePrimaryPickup(bookingData);
  const pickupMapsUrl = buildDirectionsUrls(primaryPickup.destination, 'web')?.webUrl || null;

  const handleOpenInMaps = async () => {
    const point = getDriverLocationPresentation(record);
    if (!point.actionable) {
      refreshAge(age => age + 1);
      return;
    }
    const mapsUrl = `https://www.google.com/maps?q=${point.coordinates.latitude},${point.coordinates.longitude}`;
    try {
      await Linking.openURL(mapsUrl);
    } catch {
      Alert.alert('Maps unavailable', 'Could not open Google Maps from this browser.');
    }
  };

  const handleOpenPickupInMaps = async () => {
    if (!pickupMapsUrl) return;
    try {
      await Linking.openURL(pickupMapsUrl);
    } catch {
      Alert.alert('Maps unavailable', 'Could not open your pickup in Google Maps from this browser.');
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.title}>Find my bus</Text>
          {status === 'error' ? (
            <>
              <Text style={styles.description}>Unable to load the coach location.</Text>
              <TouchableOpacity style={styles.secondaryButton} accessibilityRole="button" onPress={retry}>
                <Text style={styles.secondaryButtonText}>Retry coach location</Text>
              </TouchableOpacity>
            </>
          ) : status === 'offline' || status === 'loading' ? (
            <Text style={styles.description}>
              {status === 'offline' ? 'Reconnect to see the latest coach location.' : 'Checking the coach location...'}
            </Text>
          ) : presentation.available ? (
            <>
              <Text style={styles.locationStatus}>
                {presentation.mode === 'pickup' ? 'The driver has shared a pickup point.' : presentation.actionable ? 'The driver is sharing the coach location.' : 'Last reported coach location'}
              </Text>
              {presentation.actionable ? (
                <TouchableOpacity
                  style={styles.primaryButton}
                  onPress={handleOpenInMaps}
                  accessibilityRole="button"
                  accessibilityLabel="Open the latest bus location in Google Maps"
                >
                  <Text style={styles.primaryButtonText}>Open bus location in Google Maps</Text>
                </TouchableOpacity>
              ) : (
                <Text style={styles.description}>
                  {presentation.freshness === 'low_accuracy'
                    ? 'The driver GPS accuracy is too low for safe directions. Wait for a clearer update.'
                    : 'This live update is too old to navigate to safely. Wait for the driver to share again.'}
                </Text>
              )}
            </>
          ) : (
            <Text style={styles.description}>
              {presentation.freshness === 'expired'
                ? 'The previous live location has expired. Wait for a fresh driver update.'
                : 'No driver pickup point or live location has been published yet.'}
            </Text>
          )}

          {pickupMapsUrl ? (
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={handleOpenPickupInMaps}
              accessibilityRole="button"
              accessibilityLabel="Directions to your booked pickup"
            >
              <Text style={styles.primaryButtonText}>Directions to your pickup</Text>
            </TouchableOpacity>
          ) : null}

          {tourData?.driverPhone ? (
            <TouchableOpacity
              style={styles.secondaryButton}
              accessibilityRole="button"
              accessibilityLabel="Call your assigned driver"
              onPress={() => Linking.openURL(`tel:${tourData.driverPhone.replace(/[^+\d]/g, '')}`)
                .catch(() => Alert.alert('Phone unavailable', 'Please contact operations if you need help.'))}
            >
              <Text style={styles.secondaryButtonText}>Call {tourData.driverName || 'your driver'}</Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            style={styles.secondaryButton}
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Back to the tour screen"
          >
            <Text style={styles.secondaryButtonText}>Back</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.xl,
    gap: SPACING.md,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  description: {
    fontSize: 15,
    lineHeight: 22,
    color: COLORS.textSecondary,
  },
  locationStatus: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  primaryButton: {
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.lg,
    alignItems: 'center',
  },
  primaryButtonText: {
    color: COLORS.textInverse,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryButton: {
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.lg,
    alignItems: 'center',
  },
  secondaryButtonText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
});
