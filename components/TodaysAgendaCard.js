import { useMemo } from 'react';
import { StyleSheet, View, Text, TouchableOpacity } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import { LinearGradient } from 'expo-linear-gradient';
import {
  COLORS as THEME,
  SPACING,
  RADIUS,
  SHADOWS,
  FONT_WEIGHT,
} from '../theme';
import { buildItineraryItems } from '../utils/itineraryPresentation';
import { getTourDayContext } from '../services/itineraryDateParser';
import { itineraryWindow } from '../services/passenger-trip/itineraryRelease';
import { getTripPartPresentation } from './tour-home/TripDataStatus';

const COLORS = {
  primary: THEME.primary,
  primaryDark: THEME.primaryDark,
  primaryMuted: THEME.primaryMuted,
  white: THEME.white,
  surface: THEME.surface,
  background: THEME.background,
  border: THEME.border,
  text: THEME.textPrimary,
  success: THEME.success,
  successLight: THEME.successLight,
};

export default function TodaysAgendaCard({ tourData, itineraryPart, nowMs, onNudge }) {
  const dayContext = useMemo(() => {
    if (!itineraryWindow(tourData?.startDate, nowMs)?.open || !tourData?.itinerary?.days) {
      return null;
    }

    const context = getTourDayContext({
      startDate: tourData.startDate,
      itineraryDays: tourData.itinerary.days,
      now: new Date(Number.isFinite(nowMs) ? nowMs : Date.now()),
    });

    if (context.status === 'INVALID_START_DATE' || context.status === 'NO_ITINERARY_DAYS') {
      return null;
    }

    return context;
  }, [nowMs, tourData]);

  const itineraryStatus = getTripPartPresentation(itineraryPart, nowMs);

  if (!dayContext || dayContext.status === 'COMPLETED') {
    return null;
  }

  const upcoming = dayContext.status === 'FUTURE';
  const dayNumber = upcoming ? 1 : dayContext.dayNumber;
  const day = upcoming ? tourData.itinerary.days[0] : dayContext.data;
  const highlights = buildItineraryItems(day?.content).slice(0, 4);
  const heading = upcoming
    ? (dayContext.daysToGo === 1 ? 'You depart tomorrow' : `You depart in ${dayContext.daysToGo} days`)
    : 'Today’s agenda';

  return (
    <View style={styles.container}>
      <View style={styles.titleRow}>
        <Text style={styles.sectionTitle}>{heading}</Text>
        {itineraryPart ? (
          <View style={styles.livePill}>
            <MaterialCommunityIcons name={itineraryStatus.icon} size={12} color={itineraryStatus.tone} />
            <Text style={[styles.livePillText, { color: itineraryStatus.tone }]}>{itineraryStatus.text}</Text>
          </View>
        ) : null}
      </View>

      <TouchableOpacity
        activeOpacity={0.95}
        onPress={onNudge}
        style={styles.cardTouchable}
        accessibilityLabel={`Day ${dayNumber} agenda card`}
        accessibilityHint="Double tap to open the full itinerary"
        accessibilityRole="button"
      >
        <LinearGradient
          colors={[COLORS.surface, COLORS.background]}
          style={styles.card}
        >
          <View style={styles.cardTopGlow} pointerEvents="none" />

          <View style={styles.cardHeader}>
            <View style={styles.dayPill}>
              <MaterialCommunityIcons name="calendar-today" size={14} color={COLORS.primary} />
              <Text style={styles.dayPillText}>Day {dayNumber}</Text>
            </View>

            <View style={styles.viewCta}>
              <Text style={styles.viewCtaText}>Open full itinerary</Text>
              <MaterialCommunityIcons name="chevron-right" size={16} color={COLORS.primary} />
            </View>
          </View>

          {highlights.length ? (
            <View style={styles.highlightsWrap}>
              {highlights.map((highlight) => (
                <View key={highlight.id} style={styles.highlightCard}>
                  <View style={styles.highlightLeading}>
                    <View style={styles.highlightIconWrap}>
                      <MaterialCommunityIcons
                        name={highlight.iconKey}
                        size={14}
                        color={COLORS.primary}
                      />
                    </View>

                    <View style={styles.highlightTextWrap}>
                      <Text style={styles.highlightText} numberOfLines={2}>
                        {highlight.text}
                      </Text>
                    </View>
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          {!highlights.length ? (
            <Text style={styles.dayContent} numberOfLines={6}>
              {upcoming ? 'No detailed plan has been published for your first day yet.' : 'No detailed plan has been published for today yet.'}
            </Text>
          ) : null}
        </LinearGradient>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginBottom: SPACING.xl,
  },
  titleRow: {
    marginBottom: SPACING.sm,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: SPACING.xs,
  },
  sectionTitle: {
    fontSize: 20,
    color: COLORS.text,
    fontWeight: FONT_WEIGHT.bold,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    borderWidth: 1,
    borderColor: COLORS.success,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.successLight,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 5,
  },
  livePillText: {
    fontSize: 11,
    color: COLORS.success,
    fontWeight: FONT_WEIGHT.bold,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  cardTouchable: {
    borderRadius: RADIUS.xl,
  },
  card: {
    borderRadius: RADIUS.xl,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.lg,
    ...SHADOWS.lg,
    overflow: 'hidden',
  },
  cardTopGlow: {
    position: 'absolute',
    top: -42,
    right: -22,
    width: 130,
    height: 130,
    borderRadius: RADIUS.full,
    backgroundColor: 'rgba(59,130,246,0.16)',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  dayPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.primaryMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
  },
  dayPillText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: FONT_WEIGHT.bold,
  },
  viewCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  viewCtaText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: FONT_WEIGHT.semibold,
  },
  highlightsWrap: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  highlightCard: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surface,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  highlightLeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    flex: 1,
  },
  highlightIconWrap: {
    width: 24,
    height: 24,
    borderRadius: RADIUS.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryMuted,
  },
  highlightTextWrap: {
    flex: 1,
  },
  highlightText: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: FONT_WEIGHT.medium,
    lineHeight: 18,
  },
  dayContent: {
    marginTop: SPACING.md,
    color: COLORS.text,
    fontSize: 14,
    lineHeight: 21,
  },
});
