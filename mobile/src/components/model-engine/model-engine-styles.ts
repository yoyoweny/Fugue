import { StyleSheet } from 'react-native';
import { formatEngineBadgeLabel, type AgentEngineType, type ReasoningEffortLevel } from '../../core';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';

export type ContextSegmentId = 'models' | 'computers';

export const EFFORT_LEVELS: readonly ReasoningEffortLevel[] = [
  'low',
  'medium',
  'high',
  'max'
];

export interface HostEngineOption {
  engineType: AgentEngineType;
  displayName: string;
  modelSubtitle?: string;
  isAcp: boolean;
}

export function formatCompactAcpLabel(engineType: AgentEngineType): string {
  switch (engineType) {
    case 'acp:claude-code':
      return 'Claude';
    case 'acp:codex':
    case 'bridge:codex':
      return 'Codex';
    case 'acp:gemini':
      return 'Gemini';
    case 'acp:dsh':
      return 'DSH';
    case 'acp:opencode':
    case 'bridge:opencode':
      return 'OpenCode';
    case 'native':
      return 'Native';
    default:
      return formatEngineBadgeLabel(engineType);
  }
}

export const modelEngineStyles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  scrim: {
    ...StyleSheet.absoluteFillObject
  },
  sheet: {
    maxHeight: '80%',
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingTop: STUDIO_SPACING.md
  },
  handleRow: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.sm
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '600'
  },
  closeBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  topSegmentWrap: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.md
  },
  effortBlock: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  effortCaption: {
    fontSize: 12,
    fontWeight: '600'
  },
  segmentedTrack: {
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    padding: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.xs
  },
  segmentBtn: {
    flex: 1,
    minHeight: 36,
    borderRadius: STUDIO_METRICS.radiusXs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600'
  },
  scroll: {
    flexShrink: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  vendorGroup: {
    gap: 2
  },
  vendorHeading: {
    fontSize: 11.5,
    fontWeight: '600',
    letterSpacing: 0.3,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.xs
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  modelName: {
    flex: 1,
    fontSize: 14.5
  },
  capabilityTag: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  capabilityTagText: {
    fontSize: 11,
    fontWeight: '600'
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.xs,
    marginHorizontal: STUDIO_SPACING.md
  },
  configureMoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusMd
  },
  actionRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  configureMoreText: {
    fontSize: 14,
    fontWeight: '600'
  },
  acpContainer: {
    gap: STUDIO_SPACING.xs
  },
  switchModeStack: {
    gap: STUDIO_SPACING.xs
  },
  switchModeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  radioOuter: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center'
  },
  radioInner: {
    width: 8,
    height: 8,
    borderRadius: 4
  },
  switchModeText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500'
  },
  engineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.lg
  },
  engineTextCol: {
    flex: 1,
    gap: 2
  },
  engineTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  engineName: {
    fontSize: 15
  },
  engineModelSub: {
    fontSize: 12
  },
  computersContainer: {
    gap: STUDIO_SPACING.xs
  },
  filterBar: {
    height: 36,
    marginHorizontal: STUDIO_SPACING.sm,
    marginVertical: STUDIO_SPACING.xs,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  filterInput: {
    flex: 1,
    fontSize: 13.5,
    paddingVertical: 0
  },
  filterClearBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  generalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.lg
  },
  leadingIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center'
  },
  generalTextCol: {
    flex: 1,
    gap: 2
  },
  generalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  generalTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  generalSubtitle: {
    fontSize: 12,
    lineHeight: 16
  },
  singleConnectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: STUDIO_SPACING.md
  },
  singleConnectText: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600'
  },
  hostsList: {
    gap: STUDIO_SPACING.xs
  },
  hostSectionBlock: {
    gap: 2
  },
  hostHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  hostNameText: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600'
  },
  projectGroup: {
    paddingLeft: STUDIO_SPACING.xxl
  },
  projectSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 38,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm
  },
  projectRowLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    flex: 1
  },
  projectOptionsList: {
    paddingLeft: STUDIO_SPACING.lg,
    gap: 2
  },
  projectOptionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 38,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  projectOptionName: {
    fontSize: 13,
    flex: 1
  },
  recentSessionsList: {
    paddingLeft: STUDIO_SPACING.xxxl,
    gap: 2
  },
  recentSessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  recentSessionTitle: {
    flex: 1,
    fontSize: 13.5
  },
  acpShortBadge: {
    fontSize: 11,
    fontWeight: '500'
  },
  offlineContainer: {
    gap: 2
  },
  offlineToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  offlineToggleText: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  offlineStatusLabel: {
    fontSize: 11.5
  }
});
