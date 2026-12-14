import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import MaterialCommunityIcons from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import { COLORS, FONT_WEIGHT, RADIUS, SHADOWS, SPACING } from '../../theme';

const PINE = '#102E64';
const notices = {
  pending: {
    icon: 'calendar-clock-outline',
    title: 'We’re finalising your itinerary',
    body: 'Your day-by-day plan will appear here once it’s ready. You can still check your pickup details on your booking.',
  },
  mystery: {
    icon: 'map-marker-question-outline',
    title: 'Your destination is a surprise',
    body: 'That’s part of the fun of a mystery trip. Your pickup details are on your booking.',
  },
  offline: {
    icon: 'cloud-off-outline',
    title: 'You’re offline',
    body: 'Connect to the internet to check your itinerary. Your saved booking details are still available.',
  },
  error: {
    icon: 'cloud-alert',
    title: 'We couldn’t check your itinerary',
    body: 'Please try again in a moment. You can still open your booking and check your pickup details.',
  },
  checking: {
    title: 'Checking your itinerary…',
  },
};

// The landscape has its own clipped space, so dynamic text never collides with it.
function Highlands() {
  return (
    <View style={styles.scene} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={styles.sun} />
      <View style={[styles.peak, styles.left]} />
      <View style={[styles.peak, styles.distant]} />
      <View style={[styles.peak, styles.right]} />
      <View style={styles.loch} />
      <View style={styles.verge}>
        <MaterialCommunityIcons name="pine-tree" size={46} color={PINE} />
        <MaterialCommunityIcons name="pine-tree" size={31} color={PINE} />
        <View style={styles.road} />
        <MaterialCommunityIcons name="bus-side" size={58} color={COLORS.white} style={styles.coach} />
        <View style={styles.road} />
        <MaterialCommunityIcons name="pine-tree" size={36} color={PINE} />
      </View>
      <View style={styles.ground} />
    </View>
  );
}

function Countdown({ availability }) {
  const { days, release, departure } = availability;
  return (
    <>
      <LinearGradient colors={[COLORS.primaryDark, COLORS.primary, '#5089DF']} style={styles.hero}>
        <View accessible accessibilityLabel={`${days} ${days === 1 ? 'day' : 'days'} until your itinerary`} style={styles.counter}>
          <Text style={styles.number} adjustsFontSizeToFit numberOfLines={1}>{days}</Text>
          <Text style={styles.countLabel}>{days === 1 ? 'day' : 'days'} until your itinerary</Text>
        </View>
        <Highlands />
      </LinearGradient>
      <View style={styles.content}>
        <View style={styles.stop}>
          <MaterialCommunityIcons name="calendar-clock-outline" size={24} color={COLORS.primary} />
          <View style={styles.dates}>
            <Text style={styles.label}>Check your itinerary from</Text>
            <Text style={styles.date}>{release}</Text>
          </View>
        </View>
        <View style={styles.divider} />
        <View style={styles.stop}>
          <MaterialCommunityIcons name="bus-side" size={24} color={COLORS.primary} />
          <View style={styles.dates}>
            <Text style={styles.label}>Your tour starts</Text>
            <Text style={styles.date}>{departure}</Text>
          </View>
        </View>
      </View>
    </>
  );
}

export default function ItineraryReleaseView({ availability, tourName, onBack, onBooking = onBack, refresh }) {
  const { status } = availability;
  const notice = notices[status];
  const retry = refresh && (status === 'pending' || status === 'error');
  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Go back" onPress={onBack} style={styles.back}>
          <MaterialCommunityIcons name="arrow-left" size={26} color={COLORS.primary} />
        </TouchableOpacity>
        <View style={styles.dates}>
          <Text style={styles.eyebrow}>ITINERARY</Text>
          <Text style={styles.title} accessibilityRole="header">{tourName || 'Your tour'}</Text>
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.main}>
          <View style={styles.card} accessibilityLiveRegion="polite">
            {status === 'countdown' ? <Countdown availability={availability} /> : (
              <View style={styles.notice}>
                {notice.icon ? (
                  <View style={styles.icon}><MaterialCommunityIcons name={notice.icon} color={COLORS.primary} size={36} /></View>
                ) : <ActivityIndicator size="large" color={COLORS.primary} />}
                <Text style={styles.noticeTitle}>{notice.title}</Text>
                {notice.body ? <Text style={styles.copy}>{notice.body}</Text> : null}
              </View>
            )}
          </View>
          {status === 'countdown' ? (
            <Text style={styles.copy}>
              We share your plans three days before departure, using UK time. Your booking and pickup details are available now.
            </Text>
          ) : null}
          {retry ? (
            <TouchableOpacity style={styles.button} accessibilityRole="button"
              onPress={() => refresh('manual', ['tour', 'itinerary'])}>
              <Text style={styles.buttonText}>Check again</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity style={retry ? styles.link : styles.button} accessibilityRole="button" onPress={onBooking}>
            <Text style={[styles.buttonText, retry && styles.linkText]}>Back to booking</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.background },
  header: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, padding: SPACING.md },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  eyebrow: { fontSize: 12, letterSpacing: 1.3, fontWeight: FONT_WEIGHT.bold, color: COLORS.primary },
  title: { fontSize: 20, fontWeight: FONT_WEIGHT.extrabold, color: COLORS.textPrimary, marginTop: 2 },
  scroll: { paddingHorizontal: SPACING.xl, paddingTop: SPACING.md, paddingBottom: SPACING.xxxl, alignItems: 'center' },
  main: { width: '100%', maxWidth: 520, gap: SPACING.xl },
  card: { borderRadius: RADIUS.xl, backgroundColor: COLORS.surface, ...SHADOWS.md },
  hero: { borderTopLeftRadius: RADIUS.xl, borderTopRightRadius: RADIUS.xl, overflow: 'hidden' },
  counter: { alignItems: 'center', paddingHorizontal: SPACING.xl, paddingTop: SPACING.lg },
  number: { fontSize: 80, maxWidth: '100%', color: COLORS.white, fontWeight: FONT_WEIGHT.extrabold, fontVariant: ['tabular-nums'] },
  countLabel: { fontSize: 19, color: COLORS.white, textAlign: 'center', fontWeight: FONT_WEIGHT.semibold },
  scene: { height: 100, overflow: 'hidden', marginTop: SPACING.sm },
  sun: { position: 'absolute', width: 38, height: 38, top: 6, right: '23%', borderRadius: 20, backgroundColor: '#FFD49B' },
  peak: { position: 'absolute', width: '54%', aspectRatio: 1, transform: [{ rotate: '45deg' }], borderRadius: 12 },
  left: { left: '-8%', top: '48%', backgroundColor: '#214D9B' },
  distant: { left: '22%', top: '72%', backgroundColor: '#82AFEC' },
  right: { right: '-14%', top: '56%', backgroundColor: '#295AAA' },
  loch: { position: 'absolute', bottom: 0, width: '100%', height: 31, backgroundColor: '#76BAE3' },
  verge: { position: 'absolute', bottom: 1, left: '4%', right: '5%', flexDirection: 'row', alignItems: 'flex-end' },
  road: { flex: 1 },
  coach: { transform: [{ translateY: 6 }] },
  ground: { position: 'absolute', bottom: 0, width: '100%', height: 9, backgroundColor: PINE },
  content: { padding: SPACING.xl, gap: SPACING.lg },
  stop: { flexDirection: 'row', gap: SPACING.md, alignItems: 'center' },
  dates: { flex: 1 },
  label: { color: COLORS.textSecondary, fontSize: 14 },
  date: { color: COLORS.textPrimary, fontWeight: FONT_WEIGHT.bold, fontSize: 17, marginTop: SPACING.xs },
  divider: { height: 1, backgroundColor: COLORS.border },
  notice: { padding: SPACING.xxl, alignItems: 'center', gap: SPACING.lg },
  icon: { backgroundColor: COLORS.primaryMuted, borderRadius: RADIUS.full, padding: SPACING.lg },
  noticeTitle: { textAlign: 'center', fontSize: 22, fontWeight: FONT_WEIGHT.bold, color: COLORS.textPrimary },
  copy: { color: COLORS.textSecondary, fontSize: 16, lineHeight: 24, textAlign: 'center' },
  button: { backgroundColor: COLORS.primary, borderRadius: RADIUS.lg, padding: SPACING.lg },
  buttonText: { textAlign: 'center', color: COLORS.white, fontSize: 17, fontWeight: FONT_WEIGHT.bold },
  link: { minHeight: 48, justifyContent: 'center' },
  linkText: { color: COLORS.primary },
});
