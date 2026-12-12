import { StyleSheet } from 'react-native';
import COLORS from './chatTheme';
import { RADIUS, SPACING, COLORS as THEME } from "../../theme";
export default StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.chatScreenBackground
  },
  unavailable: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 28, gap: 12 },
  unavailableTitle: { fontSize: 21, fontWeight: '700', color: COLORS.darkText },
  unavailableBody: { fontSize: 16, textAlign: 'center', color: COLORS.secondaryText },
  backHome: { paddingVertical: 13, paddingHorizontal: 24, backgroundColor: COLORS.primaryBlue, borderRadius: 22 },
  backHomeText: { color: COLORS.white, fontWeight: '700' },
  jumpBar: {
    position: 'absolute', bottom: 10, right: 12, maxWidth: '92%', flexDirection: 'row',
    alignItems: 'center', borderRadius: 24, backgroundColor: COLORS.primaryDark,
    shadowColor: COLORS.darkText, shadowRadius: 5, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.22, elevation: 3,
  },
  jumpAction: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center',
    flexDirection: 'row', paddingHorizontal: 12, gap: 6, flexShrink: 1 },
  jumpDivider: { borderLeftWidth: 1, borderLeftColor: '#FFFFFF55' },
  jumpLabel: { fontSize: 14, fontWeight: '600', color: COLORS.white, flexShrink: 1 },
  timelineArea: { flex: 1, minHeight: 0 },
  header: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 9,
  },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitleContainer: { flex: 1, minWidth: 0, marginHorizontal: 4, gap: 2 },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerTitle: { flexShrink: 1, fontSize: 19, fontWeight: '700', color: COLORS.white },
  syncNowBtn: {
    width: 44,
    height: 44,
    borderRadius: 22, alignItems: 'center', justifyContent: 'center',
  },
  onlineCount: { color: '#EFF6FF', fontSize: 13, fontWeight: '500' },
  liveErrorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    marginHorizontal: SPACING.md,
    marginTop: SPACING.xs,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderWidth: 1,
    borderColor: THEME.sync.critical.border,
    backgroundColor: THEME.sync.critical.background,
    borderRadius: RADIUS.md
  },
  liveErrorBannerText: {
    flex: 1,
    color: THEME.sync.critical.foreground,
    fontSize: 12,
    fontWeight: '600'
  },
  liveErrorBannerAction: {
    color: COLORS.primaryBlue,
    fontSize: 12,
    fontWeight: '800'
  },
  feedbackHost: {
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.xs,
    gap: SPACING.xs
  },
  feedbackPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    borderWidth: 1,
    borderColor: `${COLORS.primaryBlue}25`,
    backgroundColor: THEME.primaryMuted,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm
  },
  feedbackPillError: {
    borderColor: THEME.sync.critical.border,
    backgroundColor: THEME.sync.critical.background
  },
  feedbackPillSuccess: {
    borderColor: THEME.sync.success.border,
    backgroundColor: THEME.sync.success.background
  },
  feedbackPillText: {
    flex: 1,
    color: COLORS.primaryBlue,
    fontSize: 12,
    fontWeight: '700'
  },
  feedbackPillTextError: {
    color: THEME.sync.critical.foreground
  },
  feedbackPillTextSuccess: {
    color: THEME.sync.success.foreground
  },
  feedbackPillAction: {
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 5,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border
  },
  feedbackPillActionText: {
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.primaryBlue
  },
  keyboardAvoidingContainer: {
    flex: 1
  },
  searchPanel: {
    flexShrink: 0, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6,
    backgroundColor: COLORS.white, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  searchInputRow: {
    flexDirection: 'row', alignItems: 'center', borderRadius: 14, backgroundColor: COLORS.appBackground,
    paddingLeft: 12, paddingRight: 3,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 16, color: COLORS.darkText, paddingVertical: 6 },
  searchMetaRow: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  searchOlder: { color: COLORS.primaryBlue, fontWeight: '700', fontSize: 14, paddingVertical: 7 },
  searchMetaText: { flexShrink: 1, color: COLORS.secondaryText, fontSize: 14 },
  searchNavBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  searchNavBtnDisabled: { opacity: 0.35 },
  searchFiltersRow: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingTop: 6 },
  searchFilterChip: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 11, borderRadius: 18 },
  searchFilterChipActive: { backgroundColor: COLORS.primaryBlue },
  searchFilterLabel: { fontSize: 14, fontWeight: '600', color: COLORS.primaryBlue },
  searchFilterLabelActive: { color: COLORS.white },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.xxl
  },
  loadingText: {
    marginTop: 12,
    fontSize: 16,
    color: COLORS.secondaryText
  },
  skeletonContainer: {
    flex: 1,
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.xl,
    backgroundColor: COLORS.chatScreenBackground
  },
  skeletonRow: {
    flexDirection: 'row',
    marginBottom: SPACING.md
  },
  skeletonRowOther: {
    justifyContent: 'flex-start'
  },
  skeletonRowSelf: {
    justifyContent: 'flex-end'
  },
  skeletonBubble: {
    width: '52%',
    height: 54,
    borderRadius: RADIUS.lg,
    backgroundColor: '#E2E8F0',
    opacity: 0.75
  },
  skeletonBubbleWide: {
    width: '68%'
  }
});
