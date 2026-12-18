import { Platform, StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const actionSheetStyles = StyleSheet.create({
  tray: {
    marginHorizontal: STUDIO_SPACING.lg,
    marginBottom: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  headerRow: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  titleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    minWidth: 0
  },
  flexOne: { flex: 1 },
  headerTitle: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  toolBadge: {
    paddingHorizontal: STUDIO_SPACING.sm,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusXs,
    maxWidth: 132
  },
  toolBadgeText: { fontSize: 11.5, fontWeight: '600' },
  headerRightControls: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  headerNoteToggleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  },
  queueCounter: { fontSize: 12, fontWeight: '500', fontVariant: ['tabular-nums'] },
  commandScroll: {
    flexShrink: 1,
    maxHeight: 88,
    backgroundColor: 'transparent',
    borderLeftWidth: 2
  },
  commandScrollContent: {
    paddingLeft: 10,
    paddingRight: STUDIO_SPACING.xs,
    paddingVertical: STUDIO_SPACING.xs
  },
  commandText: { fontSize: 12.5, lineHeight: 18 },
  rejectInput: {
    flexShrink: 0,
    minHeight: 42,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 13
  },
  actionsStack: { flexShrink: 0, gap: STUDIO_SPACING.sm },
  actionsBottomRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.sm },
  primaryBtn: {
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.lg
  },
  primaryBtnText: { fontSize: 14, fontWeight: '600' },
  secondaryBtn: {
    flex: 1.45,
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '500' },
  rejectBtn: {
    flex: 0.72,
    minWidth: 72,
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  rejectBtnText: { fontSize: 13.5, fontWeight: '600' },
  optionsScroll: { flexShrink: 1 },
  optionsScrollContent: { gap: STUDIO_SPACING.sm },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  optionIndex: {
    width: 18,
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  optionTextCol: { flex: 1, gap: 2 },
  optionLabel: { fontSize: 14, fontWeight: '500' },
  optionDesc: { fontSize: 12, lineHeight: 16 },
  choiceFooter: { flexShrink: 0, gap: STUDIO_SPACING.sm },
  multiSubmitBtn: {
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.lg
  },
  customHint: { fontSize: 12 }
});
