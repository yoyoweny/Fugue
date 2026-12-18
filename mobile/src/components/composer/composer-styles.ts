import { StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const composerStyles = StyleSheet.create({
  dockOuter: { paddingTop: STUDIO_SPACING.xs },
  queuedStrip: {
    marginHorizontal: STUDIO_SPACING.lg,
    marginBottom: STUDIO_SPACING.sm,
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  queuedTopRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  queuedBadge: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  queuedBadgeText: { fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
  queuedPreviewText: { flex: 1, fontSize: 13, fontWeight: '500' },
  queuedActionsRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  queueChipPrimary: {
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  queueChipPrimaryText: { fontSize: 12, fontWeight: '600' },
  queueChip: {
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  queueChipText: { fontSize: 12, fontWeight: '500' },
  liveStrip: {
    height: STUDIO_METRICS.liveStripHeight,
    marginHorizontal: STUDIO_SPACING.xl,
    marginBottom: STUDIO_SPACING.md,
    borderRadius: 17,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  liveStripMainBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  livePulseDot: { width: 6, height: 6, borderRadius: 3 },
  liveActionText: { flex: 1, fontSize: 12.5, fontWeight: '500' },
  liveStripRight: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  swarmBoardLink: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  swarmBoardLinkText: { fontSize: 12, fontWeight: '600' },
  liveTimerText: { fontSize: 12, fontVariant: ['tabular-nums'] },
  liveVoiceStrip: {
    marginHorizontal: STUDIO_SPACING.lg + 2,
    marginBottom: 8,
    minHeight: 38,
    borderRadius: 18,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  liveVoiceLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  liveVoiceTitle: { fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  miniWaveRow: { flexDirection: 'row', alignItems: 'center', height: 16, gap: 2.5 },
  miniWaveBar: { width: 2.5, borderRadius: 1.25 },
  liveVoiceCancelBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  liveVoiceCancelText: { fontSize: 12.5, fontWeight: '500' },
  voiceNoticeStrip: {
    marginHorizontal: STUDIO_SPACING.lg + 2,
    marginBottom: 8,
    minHeight: 42,
    borderRadius: 16,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.sm,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  voiceNoticeText: { flex: 1, fontSize: 12.5, lineHeight: 17, fontWeight: '500' },
  voiceNoticeActionPill: {
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center'
  },
  voiceNoticeActionText: { fontSize: 12, fontWeight: '600' },
  voiceNoticeCloseBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  rightActionsRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  inlineMicBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  transcribingCenterRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.sm },
  contextChipRow: { alignItems: 'flex-start', paddingHorizontal: STUDIO_SPACING.lg + 4, marginBottom: 6 },
  contextChip: {
    height: 30,
    maxWidth: 260,
    borderRadius: 15,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  contextChipDot: { width: 6, height: 6, borderRadius: 3 },
  contextChipText: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  readonlySetupCapsule: {
    minHeight: STUDIO_METRICS.composerHeight,
    marginHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.ctaPillRadius,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.md
  },
  readonlySetupText: { fontSize: 14, fontWeight: '600' },
  capsule: {
    marginHorizontal: STUDIO_SPACING.lg,
    minHeight: STUDIO_METRICS.composerHeight,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    justifyContent: 'center'
  },
  attachmentStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingTop: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.md
  },
  thumbWrapper: { width: 44, height: 44 },
  thumbImage: { width: 44, height: 44, borderRadius: STUDIO_METRICS.radiusSm },
  thumbRemoveBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center'
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 36,
    maxWidth: 184,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm
  },
  fileChipName: { flexShrink: 1, fontSize: 12, fontWeight: '500' },
  singleRowCore: {
    minHeight: STUDIO_METRICS.composerHeight,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.sm,
    gap: STUDIO_SPACING.xs
  },
  plusCircleBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  textInput: {
    flex: 1,
    minHeight: 40,
    maxHeight: STUDIO_METRICS.composerMaxHeight,
    paddingHorizontal: STUDIO_SPACING.xs,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15.5,
    lineHeight: 21
  },
  rightActionCircle: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  voiceWaveformRow: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  waveformBarsGroup: { flexDirection: 'row', alignItems: 'center', height: 26, gap: 3 },
  waveBar: { width: 3, borderRadius: 1.5 },
  voiceTimerText: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  voiceStatusText: { flex: 1, fontSize: 12.5, fontWeight: '500' },
  sheetModalRoot: { flex: 1, justifyContent: 'flex-end' },
  sheetScrim: { ...StyleSheet.absoluteFillObject },
  plusSheet: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.lg
  },
  handleRow: { alignItems: 'center', paddingVertical: STUDIO_SPACING.xs },
  dragHandle: { width: 36, height: 4, borderRadius: 2 },
  mediaTilesRow: { flexDirection: 'row', gap: STUDIO_SPACING.md },
  mediaTile: {
    flex: 1,
    minHeight: 68,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.sm,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  mediaTileLabel: { fontSize: 12.5, fontWeight: '600' },
  sheetHairline: { height: STUDIO_METRICS.hairlineWidth },
  slashList: { gap: STUDIO_SPACING.xs },
  slashRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.lg
  },
  slashRowText: { fontSize: 14.5, fontWeight: '500' }
});
