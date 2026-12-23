import { StyleSheet } from 'react-native';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export const drawerStyles = StyleSheet.create({
  container: { flex: 1 },
  topToolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingTop: STUDIO_SPACING.xs,
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  splitTopToolbarRow: {
    height: STUDIO_METRICS.topBarHeight,
    paddingTop: 0,
    paddingBottom: 0,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  searchBar: {
    flex: 1,
    height: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  searchInput: { flex: 1, fontSize: 13.5, paddingVertical: 0 },
  searchClearBtn: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  toolbarNewChatBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.xl,
    gap: 2
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs
  },
  sectionTitle: { fontSize: 12, fontWeight: '600', letterSpacing: 0.3 },
  hostsGestureBlock: { gap: 2 },
  zeroHostConnectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  zeroHostConnectLabel: { flex: 1, fontSize: 14, fontWeight: '500' },
  compactAddHostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm,
    marginTop: 2
  },
  compactAddHostText: { fontSize: 12.5, fontWeight: '500' },
  hostTreeBlock: { gap: 2 },
  hostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingLeft: STUDIO_SPACING.md,
    paddingRight: STUDIO_SPACING.xs,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  hostRowMainPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: STUDIO_SPACING.md
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  hostRowName: { flex: 1, fontSize: 13.5, fontWeight: '600' },
  transportMicroText: { fontSize: 11, fontVariant: ['tabular-nums'] },
  hostChevronBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  projectSubTree: { paddingLeft: STUDIO_SPACING.xl, gap: 2 },
  projectCaptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.sm,
    paddingTop: STUDIO_SPACING.xs,
    paddingBottom: 2,
    gap: STUDIO_SPACING.xs
  },
  projectCaptionText: { flex: 1, fontSize: 11.5, fontWeight: '500' },
  agentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 42,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm
  },
  agentStateDot: { width: 6, height: 6, borderRadius: 3 },
  agentRowTitle: { flex: 1, fontSize: 13.5 },
  acpBadgeText: { fontSize: 11, fontWeight: '500' },
  unreadPill: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: STUDIO_SPACING.xs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unreadPillText: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums']
  },
  offlineGroup: { marginTop: STUDIO_SPACING.xs, gap: 2 },
  offlineHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.xs
  },
  offlineHeaderText: { fontSize: 12, fontWeight: '500' },
  offlineHostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 42,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md,
    opacity: 0.8
  },
  offlineHostName: { flex: 1, fontSize: 13 },
  sectionHairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.sm,
    marginHorizontal: STUDIO_SPACING.md
  },
  timeGroupBlock: { gap: 2 },
  timeGroupLabel: {
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: STUDIO_SPACING.md,
    paddingTop: STUDIO_SPACING.sm,
    paddingBottom: 2
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 42,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  sessionRowTitle: { flex: 1, fontSize: 13.5 },
  swipeDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    marginLeft: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.xs
  },
  swipeDeleteText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingTop: STUDIO_SPACING.md,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.md
  },
  accountFooterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.minTouchTarget,
    gap: STUDIO_SPACING.md
  },
  avatarCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  avatarInitialText: { fontSize: 13.5, fontWeight: '700' },
  footerDivider: { width: STUDIO_METRICS.hairlineWidth, height: 22 },
  accountTextCol: { flex: 1, gap: 2 },
  accountPrimaryText: { fontSize: 13.5, fontWeight: '600' },
  accountSubText: { fontSize: 11.5 },
  settingsGearBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  updateDot: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  renameModalRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xxl
  },
  renameScrim: { ...StyleSheet.absoluteFillObject },
  renameSheet: {
    width: '100%',
    maxWidth: 360,
    borderRadius: STUDIO_METRICS.radiusLg,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    padding: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.lg
  },
  renameTitle: { fontSize: 16, fontWeight: '600' },
  renameInput: {
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 14.5
  },
  renameActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  renameDeleteBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  renameRightBtns: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: STUDIO_SPACING.md },
  renameSecondaryBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  renameSecondaryText: { fontSize: 14, fontWeight: '500' },
  renamePrimaryBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  renamePrimaryText: { fontSize: 14, fontWeight: '600' }
});
