import { StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const diffViewerStyles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject
  },
  sheet: {
    maxHeight: '88%',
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
    paddingTop: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  headerTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    minWidth: 0
  },
  headerTitle: {
    fontSize: 15.5,
    fontWeight: '600',
    flexShrink: 1
  },
  headerStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  statAdd: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  statDel: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  copyPatchBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  copyPatchText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  closeBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pillsContainer: {
    position: 'relative',
    paddingBottom: STUDIO_SPACING.sm
  },
  pillsScrollContent: {
    paddingLeft: STUDIO_SPACING.xl,
    paddingRight: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.sm
  },
  pillsRightFade: {
    position: 'absolute',
    top: 0,
    bottom: STUDIO_SPACING.sm,
    right: 0,
    width: 24,
    flexDirection: 'row'
  },
  pillsRightFadeStop: {
    flex: 1
  },
  filePill: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.md + 2,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs + 2
  },
  filePillName: {
    fontSize: 12,
    fontWeight: '600',
    maxWidth: 148
  },
  filePillStat: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  fileToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.sm,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.sm
  },
  filePathWrap: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  fullPathText: {
    fontSize: 11.5,
    lineHeight: 16
  },
  toolbarRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    flexShrink: 0
  },
  metaToggleBtn: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusXs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  metaToggleText: {
    fontSize: 11.5,
    fontWeight: '500'
  },
  hunkNavGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  },
  hunkNavBtn: {
    width: 36,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusXs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  hunkNavCounter: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    paddingHorizontal: 2
  },
  metaExpandedBox: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  metaLineText: {
    fontSize: 11,
    lineHeight: 16
  },
  diffVerticalScroll: {
    maxHeight: 470
  },
  diffVerticalContent: {
    paddingBottom: STUDIO_SPACING.section
  },
  hunkContainer: {
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  hunkHeaderBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.sm
  },
  hunkHeaderInfo: {
    flex: 1,
    minWidth: 0
  },
  hunkHeaderRange: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  hunkActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    flexShrink: 0
  },
  hunkDecisionPill: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4
  },
  hunkDecisionText: {
    fontSize: 12,
    fontWeight: '600'
  },
  hunkBodySplitRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    width: '100%'
  },
  fixedGutterColumn: {
    flexShrink: 0,
    borderRightWidth: STUDIO_METRICS.hairlineWidth
  },
  gutterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4
  },
  gutterLineNo: {
    width: 25,
    textAlign: 'right',
    fontVariant: ['tabular-nums']
  },
  gutterSign: {
    width: 14,
    textAlign: 'center',
    fontWeight: '700'
  },
  codeScrollColumn: {
    flex: 1,
    minWidth: 0
  },
  codeHorizontalContent: {
    minWidth: '100%'
  },
  codeTableInner: {
    minWidth: '100%'
  },
  codeLineRow: {
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md,
    minWidth: '100%'
  },
  undoToastBar: {
    position: 'absolute',
    left: STUDIO_SPACING.xl,
    right: STUDIO_SPACING.xl,
    minHeight: 48,
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.sm,
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  undoToastText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500'
  },
  undoActionBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  undoActionLabel: {
    fontSize: 13,
    fontWeight: '700'
  },
  emptyBox: {
    paddingVertical: STUDIO_SPACING.section,
    paddingHorizontal: STUDIO_SPACING.xl,
    alignItems: 'center'
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center'
  }
});
