import { StyleSheet } from "react-native";
import COLORS from './chatTheme';
import { RADIUS, SHADOWS, SPACING, COLORS as THEME } from "../../theme";
export default StyleSheet.create({
  searchHighlight: {
    backgroundColor: `${COLORS.coralAccent}40`,
    color: COLORS.darkText,
    fontWeight: '700'
  },
  searchHighlightSelf: {
    backgroundColor: THEME.sync.warning.background,
    color: THEME.sync.warning.foregroundMuted
  },
  emptyRetryButton: {
    alignSelf: 'center',
    marginTop: SPACING.md,
    minHeight: 44,
    paddingHorizontal: SPACING.lg,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primaryBlue,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.xs
  },
  emptyRetryButtonText: {
    color: COLORS.white,
    fontWeight: '700'
  },
  // Date Separator
  dateSeparator: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: SPACING.md,
    marginBottom: SPACING.xs
  },
  dateSeparatorLine: {
    flex: 1,
    height: 1,
    backgroundColor: COLORS.border
  },
  dateSeparatorBadge: {
    flexShrink: 1,
    backgroundColor: COLORS.white,
    paddingHorizontal: SPACING.md,
    paddingVertical: 4,
    borderRadius: RADIUS.full,
    marginHorizontal: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.border
  },
  dateSeparatorText: {
    textAlign: 'center',
    fontSize: 12,
    color: COLORS.secondaryText,
    fontWeight: '600'
  },
  // Unread Separator

  unreadSeparator: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: SPACING.md,
    marginBottom: SPACING.xs
  },
  unreadSeparatorLine: {
    flex: 1,
    height: 1,
    backgroundColor: COLORS.coralAccent,
    opacity: 0.5
  },
  unreadSeparatorBadge: {
    flexShrink: 1,
    backgroundColor: COLORS.coralMuted,
    borderWidth: 1,
    borderColor: COLORS.driverMessageBorder,
    paddingHorizontal: SPACING.md,
    paddingVertical: 4,
    borderRadius: RADIUS.full,
    marginHorizontal: SPACING.sm
  },
  unreadSeparatorText: {
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '700',
    color: '#9A3412'
  },
  // Typing Indicator
  typingContainer: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm
  },
  typingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.white,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm + 2,
    borderRadius: RADIUS.lg,
    alignSelf: 'flex-start',
    ...SHADOWS.sm,
    borderWidth: 1,
    borderColor: COLORS.border
  },
  typingDots: {
    flexDirection: 'row',
    marginRight: 8,
    gap: 3
  },
  typingDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.typingIndicator
  },
  typingText: {
    flexShrink: 1,
    fontSize: 13,
    color: COLORS.typingIndicator,
    fontStyle: 'italic'
  },
  swipeReplyHint: {
    minHeight: 44,
    marginHorizontal: SPACING.lg,
    marginTop: SPACING.sm,
    marginBottom: SPACING.xs,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.full,
    backgroundColor: THEME.primaryMuted,
    borderWidth: 1,
    borderColor: `${COLORS.primaryBlue}25`,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs
  },
  swipeReplyHintText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.primaryBlue,
    fontWeight: '600'
  },
  swipeReplyRowContainer: {
    position: 'relative'
  },
  swipeReplyFeedback: {
    position: 'absolute',
    left: SPACING.lg + 4,
    top: '50%',
    marginTop: -12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: THEME.primaryMuted,
    borderColor: `${COLORS.primaryBlue}20`,
    borderWidth: 1,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 5
  },
  swipeReplyFeedbackReady: {
    backgroundColor: `${THEME.success}20`,
    borderColor: `${THEME.success}60`
  },
  swipeReplyFeedbackText: {
    fontSize: 11,
    color: COLORS.primaryBlue,
    fontWeight: '700'
  }
});
