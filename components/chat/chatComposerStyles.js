import { StyleSheet } from 'react-native';
import { COLORS } from '../../theme';

export default StyleSheet.create({
  dock: { backgroundColor: COLORS.surface, paddingTop: 8, paddingHorizontal: 10, borderTopWidth: 1, borderTopColor: COLORS.border },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  round: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  selected: { backgroundColor: COLORS.primaryMuted },
  input: {
    flex: 1, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.background,
    borderRadius: 22, color: COLORS.textPrimary, fontSize: 16, lineHeight: 22, paddingHorizontal: 15,
    paddingTop: 10, paddingBottom: 10, textAlignVertical: 'top',
  },
  focused: { borderColor: COLORS.primaryLight, backgroundColor: COLORS.white },
  send: { backgroundColor: COLORS.primary },
  inactive: { backgroundColor: COLORS.border },
  reply: {
    flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 10, paddingVertical: 3,
    marginBottom: 8, borderLeftWidth: 3, borderLeftColor: COLORS.primary, backgroundColor: COLORS.background,
    borderTopRightRadius: 12, borderBottomRightRadius: 12,
  },
  replyText: { flex: 1, gap: 2 },
  replyTitle: { fontSize: 13, fontWeight: '700', color: COLORS.primaryDark },
  excerpt: { fontSize: 14, color: COLORS.textSecondary },
  hint: { fontSize: 13, lineHeight: 18, color: COLORS.textSecondary, textAlign: 'center', marginTop: 6 },
  error: { color: COLORS.error },
  backdrop: { flex: 1, backgroundColor: COLORS.overlay, paddingHorizontal: 16, justifyContent: 'center', alignItems: 'center' },
  preview: { width: '100%', maxWidth: 440, height: '74%', maxHeight: 590, borderRadius: 22, padding: 16, gap: 10, backgroundColor: COLORS.surface },
  heading: { fontSize: 18, fontWeight: '700', color: COLORS.textPrimary, textAlign: 'center' },
  photo: { flex: 1, width: '100%', borderRadius: 12, backgroundColor: COLORS.background },
  photoActions: { flexDirection: 'row', gap: 10, marginTop: 'auto' },
  action: { flex: 1, minHeight: 46, padding: 8, justifyContent: 'center', alignItems: 'center', borderRadius: 16, backgroundColor: COLORS.background },
  cancel: { color: COLORS.primary, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  confirm: { backgroundColor: COLORS.primary },
  confirmText: { color: COLORS.white, fontSize: 16, fontWeight: '700', textAlign: 'center' },
});
