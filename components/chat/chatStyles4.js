import { StyleSheet } from "react-native";
import COLORS from './chatTheme';
import { RADIUS, SHADOWS, SPACING, COLORS as THEME } from "../../theme";
export default StyleSheet.create({
  swipeReplyFeedbackTextReady: {
    color: THEME.success
  },
  attachmentMenu: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: COLORS.white,
    paddingVertical: SPACING.lg,
    paddingHorizontal: SPACING.xl,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl
  },
  attachmentOption: {
    alignItems: 'center',
    gap: 8
  },
  attachmentIconBg: {
    width: 52,
    height: 52,
    borderRadius: 26,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border
  },
  attachmentLabel: {
    fontSize: 13,
    color: COLORS.darkText,
    fontWeight: '500'
  },
  // Modals
  actionMenuOverlay: {
    flex: 1,
    backgroundColor: COLORS.overlay,
    justifyContent: 'flex-end'
  },
  actionMenuSheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl,
    paddingTop: SPACING.sm,
    paddingHorizontal: SPACING.md,
    ...SHADOWS.xl,
    borderWidth: 1,
    borderColor: COLORS.border
  },
  actionMenuHandle: {
    width: 44,
    height: 4,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.border,
    alignSelf: 'center',
    marginBottom: SPACING.md
  },
  actionMessagePreviewCard: {
    borderRadius: RADIUS.lg,
    padding: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSecondary,
    marginBottom: SPACING.sm
  },
  actionMessagePreviewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.xs,
    gap: SPACING.sm
  },
  actionMessageSender: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.darkText,
    flex: 1
  },
  actionMessageTime: {
    fontSize: 12,
    color: COLORS.secondaryText,
    fontWeight: '500'
  },
  actionMessagePreviewText: {
    fontSize: 14,
    lineHeight: 19,
    color: COLORS.darkText,
    fontWeight: '500'
  },
  actionQuickReactionRow: {
    flexWrap: 'wrap',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.sm,
    gap: SPACING.xs
  },
  actionQuickReaction: {
    width: 44,
    height: 44,
    borderRadius: 21,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center'
  },
  actionQuickReactionEmoji: {
    fontSize: 22
  },
  actionMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 13,
    paddingHorizontal: 10,
    gap: 14,
    borderRadius: RADIUS.md
  },
  actionMenuText: {
    fontSize: 16,
    color: COLORS.darkText,
    fontWeight: '500'
  },
  // Image Viewer
  imageViewerOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.95)',
    justifyContent: 'center',
    alignItems: 'center'
  },
  imageViewerClose: {
    position: 'absolute',
    top: 50,
    right: 20,
    zIndex: 10,
    padding: 10
  },
  fullScreenImage: { width: '100%', height: '100%' },
  viewerText: { fontSize: 16, fontWeight: '600', textAlign: 'center', color: COLORS.white },
  viewerRetry: { padding: 20, margin: 20, borderRadius: 16, backgroundColor: COLORS.primaryBlue }
});
