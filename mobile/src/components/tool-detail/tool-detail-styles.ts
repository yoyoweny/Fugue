import { StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const toolDetailStyles = StyleSheet.create({
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject },
  sheet: {
    maxHeight: '84%',
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginTop: STUDIO_SPACING.md
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  headerMain: { flex: 1, gap: STUDIO_SPACING.xs, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  titleText: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  runningDot: { width: 6, height: 6, borderRadius: 3 },
  durationText: { fontSize: 12, fontVariant: ['tabular-nums'] },
  rawToolMeta: { fontSize: 12 },
  closeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  divider: { height: STUDIO_METRICS.hairlineWidth },
  bodyScroll: { paddingHorizontal: STUDIO_SPACING.xl },
  bodyContent: {
    paddingVertical: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xl
  },
  sectionBlock: { gap: STUDIO_SPACING.md },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  sectionLabel: { fontSize: 12.5, fontWeight: '600' },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    paddingHorizontal: STUDIO_SPACING.md,
    minHeight: 32,
    borderRadius: STUDIO_METRICS.radiusXs
  },
  copyLabel: { fontSize: 12, fontWeight: '500' },
  codeSurface: {
    borderRadius: 12,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  codeScrollContent: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg
  }
});
