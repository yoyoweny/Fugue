import { StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const partViewStyles = StyleSheet.create({
  assistantTurnBlock: { gap: STUDIO_SPACING.lg },
  attributionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: -2
  },
  attributionLabel: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1
  },
  liveThinkingBlock: { gap: STUDIO_SPACING.sm },
  liveThinkingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  accentDot: { width: 6, height: 6, borderRadius: 3 },
  thinkingLeftRule: {
    borderLeftWidth: 2,
    paddingLeft: STUDIO_SPACING.lg
  },
  thinkingPreviewText: { fontSize: 13, lineHeight: 19 },
  thinkingFullText: { fontSize: 13, lineHeight: 20 },
  disclosureGroup: { gap: STUDIO_SPACING.sm },
  disclosureTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    minHeight: 32,
    gap: STUDIO_SPACING.xs
  },
  disclosureLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  streamingCursorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  streamingDot: { width: 8, height: 8, borderRadius: 4 },
  singleLayerCodeCard: {
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  codeCardHeader: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  codeLangLabel: { fontSize: 11, fontWeight: '600', letterSpacing: 0.4 },
  codeCopyBtn: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  codeCopyText: { fontSize: 12, fontWeight: '500' },
  codeBodyText: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md
  },
  turnFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  turnFooterMeta: { flex: 1, fontVariant: ['tabular-nums'] },
  turnFooterActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  footerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  }
});

export const deliverableStyles = StyleSheet.create({
  card: {
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  headerRow: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  titleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    minWidth: 0
  },
  cardTitle: { fontSize: 13.5, fontWeight: '600', flexShrink: 1 },
  rightMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  hairline: { height: STUDIO_METRICS.hairlineWidth },
  itemRow: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  diffFileName: { flex: 1, fontSize: 12.5 },
  diffCountHeader: { fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  diffCountSmall: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  moreRow: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.sm,
    borderTopWidth: STUDIO_METRICS.hairlineWidth
  },
  moreFilesText: { fontSize: 12 },
  artifactTitle: { flex: 1, fontSize: 13, fontWeight: '500' },
  artifactMeta: { fontSize: 12 },
  swarmPadding: { padding: STUDIO_SPACING.lg, gap: STUDIO_SPACING.md },
  swarmTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  swarmDoneMeta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  swarmWorkersRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: STUDIO_SPACING.lg
  },
  swarmWorkerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  workerDot: { width: 6, height: 6, borderRadius: 3 },
  swarmWorkerText: { fontSize: 12 }
});
