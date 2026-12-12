import { StyleSheet } from "react-native";
import COLORS from './chatTheme';
import { RADIUS, SHADOWS, SPACING } from "../../theme";
export default StyleSheet.create({
  messagesScrollContainer: {
    paddingTop: SPACING.xs,
    paddingBottom: SPACING.sm,
    paddingHorizontal: SPACING.md,
    flexGrow: 1
  },
  loadOlderButton: {
    minHeight: 44,
    marginTop: SPACING.sm,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    marginBottom: SPACING.xs,
    borderWidth: 1,
    borderColor: `${COLORS.primaryBlue}25`,
    backgroundColor: COLORS.white,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    ...SHADOWS.sm
  },
  loadOlderButtonText: {
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.primaryBlue
  },
});
