import { StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const messageListStyles = StyleSheet.create({
  streamContainer: { flex: 1 },
  listContentContainer: { paddingTop: STUDIO_SPACING.lg, paddingBottom: 88 },
  bottomFadeOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bottomFadeStop: { height: 6 },
  readingColumn: {
    width: '100%',
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center',
    paddingHorizontal: STUDIO_SPACING.xl
  },
  loadEarlierWrap: {
    alignItems: 'center',
    paddingTop: STUDIO_SPACING.xs,
    paddingBottom: STUDIO_SPACING.lg
  },
  loadEarlierBtn: {
    height: 30,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: 999,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  loadEarlierText: { fontSize: 12, fontWeight: '500' },
  systemRow: { alignItems: 'center', paddingVertical: STUDIO_SPACING.xs },
  systemText: { fontSize: 12, textAlign: 'center' },
  handoffDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    marginBottom: STUDIO_SPACING.lg
  },
  handoffLine: { flex: 1, height: STUDIO_METRICS.hairlineWidth },
  handoffDividerLabel: { fontSize: 11.5, fontWeight: '500', textAlign: 'center' },
  userTurnRow: { alignItems: 'flex-end' },
  userBubble: {
    maxWidth: '82%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 6,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  userImageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: STUDIO_SPACING.md },
  userThumbnail: { width: 96, height: 96, borderRadius: 12 },
  userDocRow: { flexDirection: 'row', flexWrap: 'wrap', gap: STUDIO_SPACING.sm },
  userDocChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    borderRadius: STUDIO_METRICS.radiusXs,
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs,
    maxWidth: 210
  },
  userDocName: { fontSize: 12.5, fontWeight: '500', flexShrink: 1 },
  footerAuxCol: { marginTop: STUDIO_SPACING.xl, gap: STUDIO_SPACING.lg },
  remoteGenRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  thinkingAccentDot: { width: 6, height: 6, borderRadius: 3 },
  remoteGenText: { fontSize: 13 },
  scrollToBottomPill: {
    position: 'absolute',
    right: STUDIO_SPACING.xl,
    bottom: 22,
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
