import { StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const swarmSheetStyles = StyleSheet.create({
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject },
  sheet: {
    maxHeight: '84%',
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingBottom: STUDIO_SPACING.section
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
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  segmentedBar: {
    flex: 1,
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusMd,
    padding: STUDIO_SPACING.xs
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.sm,
    gap: STUDIO_SPACING.sm
  },
  segmentText: { fontSize: 12.5, fontWeight: '600', flexShrink: 1 },
  closeBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: STUDIO_SPACING.xl },
  bodyContent: { paddingBottom: STUDIO_SPACING.xl },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: STUDIO_SPACING.section,
    textAlign: 'center'
  },
  swarmSection: { gap: STUDIO_SPACING.xs },
  swarmMetaHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.sm
  },
  swarmTitleCol: { flex: 1, gap: STUDIO_SPACING.xs, minWidth: 0 },
  swarmTitleRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  swarmTitle: { fontSize: 15.5, fontWeight: '600', flexShrink: 1 },
  swarmCompletedCount: { fontSize: 12, fontVariant: ['tabular-nums'] },
  swarmGoal: { fontSize: 13, lineHeight: 18 },
  stopSwarmBtn: {
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.sm
  },
  stopSwarmText: { fontSize: 12.5, fontWeight: '600' },
  hairline: { height: STUDIO_METRICS.hairlineWidth, marginVertical: STUDIO_SPACING.md },
  listCol: { gap: STUDIO_SPACING.xs },
  workerRow: { paddingVertical: STUDIO_SPACING.xs, gap: STUDIO_SPACING.xs },
  workerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  workerNameGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    minWidth: 0
  },
  workerStatusBadge: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.xs },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  workerStateLabel: { fontSize: 11.5, fontWeight: '600' },
  workerName: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  workerModel: { fontSize: 11.5 },
  workerTelemetry: { fontSize: 11.5, fontVariant: ['tabular-nums'] },
  workerRole: { fontSize: 13, lineHeight: 18 },
  boardEntryRow: { paddingVertical: STUDIO_SPACING.xs, gap: STUDIO_SPACING.xs },
  boardMetaTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  boardAuthorGroup: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.sm },
  boardSeq: { fontSize: 11.5, fontVariant: ['tabular-nums'] },
  boardAuthor: { fontSize: 13, fontWeight: '600' },
  boardTimestamp: { fontSize: 11.5, fontVariant: ['tabular-nums'] },
  boardContent: { fontSize: 13, lineHeight: 19 },
  mentionToken: { fontWeight: '600' }
});
