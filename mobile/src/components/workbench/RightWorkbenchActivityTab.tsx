import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutAnimation, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AgentPlanSnapshot, PersistedToolStep, SwarmSessionSnapshot } from '../../core';
import {
  translateToolActionVerb,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { copyTextToClipboard, triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import { tokenizeCodeLines } from '../../utils/syntax-highlight';
import { HoverablePressable } from '../HoverablePressable';
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ShieldAlertIcon
} from '../MobileIcons';
import { SwarmBoardMessagesList, SwarmWorkersList } from '../swarm-sheet/SwarmLists';
import { ToolDetailCodeSection } from '../tool-detail/ToolCodeBlock';
import { summarizeToolTarget } from '../composer/ComposerCapsuleParts';

export interface RightWorkbenchActivityTabProps {
  plan?: AgentPlanSnapshot | null;
  activeSwarm?: SwarmSessionSnapshot | null;
  toolSteps: readonly PersistedToolStep[];
  selectedToolCallId?: string | null;
  isRunning: boolean;
  palette: StudioPalette;
  typography?: StudioTypographyScale;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  onConfirmExecutePlan?: () => void;
  onAdjustPlanInComposer?: () => void;
  onStopAllSwarm?: () => void;
}

function formatDurationBadge(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return null;
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

/**
 * Activity tab inside `RightWorkbenchPanel` unifying Execution Plan, active Swarm collaboration
 * (shown strictly when an active swarm session exists), and inline-expandable Tool Timeline.
 */
export function RightWorkbenchActivityTab({
  plan,
  activeSwarm,
  toolSteps,
  selectedToolCallId,
  isRunning,
  palette,
  typography,
  t,
  locale,
  hapticsEnabled,
  onConfirmExecutePlan,
  onAdjustPlanInComposer,
  onStopAllSwarm
}: RightWorkbenchActivityTabProps) {
  const [expandedCallId, setExpandedCallId] = useState<string | null>(selectedToolCallId ?? null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (selectedToolCallId) setExpandedCallId(selectedToolCallId);
  }, [selectedToolCallId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const codeFontSize = typography?.codeSize ?? 12;
  const codeLineHeight = typography?.codeLineHeight ?? 18;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const isZh = locale === 'zh-CN';

  const hasPlan = Boolean(plan && plan.steps.length > 0);
  const hasSwarm = Boolean(activeSwarm);
  const orderedTools = useMemo(() => [...toolSteps].reverse(), [toolSteps]);

  const handleCopy = (key: string, text: string) => {
    triggerSelectionHaptic(hapticsEnabled);
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1500);
    });
  };

  if (!hasPlan && !hasSwarm && orderedTools.length === 0) {
    return (
      <View style={styles.emptyCentered}>
        <View style={[styles.emptyIconBox, { backgroundColor: palette.field }]}>
          <BoltIcon size={20} color={palette.inkMuted} />
        </View>
        <Text style={[styles.emptyTitle, { color: palette.inkPrimary }]}>
          {t.workbenchEmptyActivityTitle}
        </Text>
        <Text style={[styles.emptyBody, { color: palette.inkSecondary }]}>
          {t.workbenchEmptyActivityBody}
        </Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {hasPlan && plan ? (
        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.sectionHeading, { color: palette.inkSecondary }]}
            >
              {t.workbenchPlanSectionTitle}
            </Text>
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.sectionCount, { color: palette.inkMuted }]}
            >
              {`${plan.steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length}/${plan.steps.length}`}
            </Text>
          </View>

          {plan.steps.map((step) => {
            const isCompleted = step.status === 'completed';
            const isSkipped = step.status === 'skipped';
            const isInProgress = step.status === 'in_progress';
            return (
              <View key={step.id} style={styles.planStepRow}>
                {isCompleted ? (
                  <CheckIcon size={14} color={palette.emerald} />
                ) : isInProgress ? (
                  <View style={[styles.dot, { backgroundColor: palette.accentTint }]} />
                ) : (
                  <View style={[styles.ring, { borderColor: palette.inkMuted }]} />
                )}
                <Text
                  style={[
                    styles.planStepText,
                    {
                      color:
                        isCompleted || isSkipped
                          ? palette.inkMuted
                          : isInProgress
                            ? palette.inkPrimary
                            : palette.inkSecondary
                    }
                  ]}
                >
                  {step.title}
                </Text>
              </View>
            );
          })}

          {plan.awaitingApproval && (onConfirmExecutePlan || onAdjustPlanInComposer) ? (
            <View style={styles.planActionsRow}>
              {onConfirmExecutePlan ? (
                <Pressable
                  onPress={() => {
                    triggerLightImpactHaptic(hapticsEnabled);
                    onConfirmExecutePlan();
                  }}
                  accessibilityRole="button"
                  style={[styles.primaryPillBtn, { backgroundColor: palette.ctaBg }]}
                >
                  <Text
                    maxFontSizeMultiplier={maxMult}
                    style={[styles.primaryPillText, { color: palette.ctaFg }]}
                  >
                    {isZh ? '确认执行' : 'Approve & Build'}
                  </Text>
                </Pressable>
              ) : null}
              {onAdjustPlanInComposer ? (
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    onAdjustPlanInComposer();
                  }}
                  accessibilityRole="button"
                  style={[
                    styles.secondaryPillBtn,
                    { backgroundColor: palette.elevated, borderColor: palette.hairline }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={maxMult}
                    style={[styles.secondaryPillText, { color: palette.inkPrimary }]}
                  >
                    {isZh ? '调整方案' : 'Adjust'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {hasSwarm && activeSwarm ? (
        <View style={[styles.section, hasPlan ? [styles.sectionDivider, { borderTopColor: palette.hairline }] : null]}>
          <View style={styles.sectionHeaderRow}>
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.sectionHeading, { color: palette.inkSecondary }]}
            >
              {activeSwarm.title || t.swarmHiveTabMembers}
            </Text>
            {activeSwarm.status === 'active' && onStopAllSwarm ? (
              <Pressable onPress={onStopAllSwarm} hitSlop={6}>
                <Text style={[styles.stopAllText, { color: palette.rose }]}>
                  {t.stopAllSwarm}
                </Text>
              </Pressable>
            ) : null}
          </View>
          <SwarmWorkersList workers={activeSwarm.workers} palette={palette} t={t} />
          {activeSwarm.boardMessages.length > 0 ? (
            <SwarmBoardMessagesList boardMessages={activeSwarm.boardMessages} palette={palette} t={t} />
          ) : null}
        </View>
      ) : null}

      {orderedTools.length > 0 ? (
        <View
          style={[
            styles.section,
            hasPlan || hasSwarm ? [styles.sectionDivider, { borderTopColor: palette.hairline }] : null
          ]}
        >
          <View style={styles.sectionHeaderRow}>
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.sectionHeading, { color: palette.inkSecondary }]}
            >
              {t.workbenchToolsSectionTitle}
            </Text>
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.sectionCount, { color: palette.inkMuted }]}
            >
              {String(orderedTools.length)}
            </Text>
          </View>

          {orderedTools.map((step) => {
            const expanded = expandedCallId === step.callId;
            const target = summarizeToolTarget(step);
            const verb = translateToolActionVerb(step.toolName, t);
            const dur = formatDurationBadge(step.durationMs);
            const argsJson = expanded
              ? (() => {
                  try {
                    return JSON.stringify(step.args ?? {}, null, 2);
                  } catch {
                    return String(step.args ?? '');
                  }
                })()
              : '';
            const outputText = step.outputPreview || step.diffPreview || '';
            const isDiffOut = Boolean(!step.outputPreview && step.diffPreview);

            return (
              <View key={step.callId} style={[styles.toolRowBlock, { borderBottomColor: palette.hairline }]}>
                <HoverablePressable
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                    setExpandedCallId((cur) => (cur === step.callId ? null : step.callId));
                  }}
                  hoverColor={palette.pressed}
                  pressedColor={palette.pressed}
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  style={styles.toolSummaryRow}
                >
                  {step.status === 'completed' ? (
                    <CheckIcon size={13} color={palette.emerald} />
                  ) : step.status === 'failed' ? (
                    <ShieldAlertIcon size={13} color={palette.rose} />
                  ) : (
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: isRunning ? palette.emerald : palette.amber }
                      ]}
                    />
                  )}
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={maxMult}
                    style={[styles.toolTitleText, { color: palette.inkPrimary }]}
                  >
                    {target ? `${verb} · ${target}` : verb}
                  </Text>
                  {dur ? (
                    <Text
                      maxFontSizeMultiplier={maxMult}
                      style={[styles.toolDurText, { color: palette.inkMuted }]}
                    >
                      {dur}
                    </Text>
                  ) : null}
                  {expanded ? (
                    <ChevronDownIcon size={14} color={palette.inkMuted} />
                  ) : (
                    <ChevronRightIcon size={14} color={palette.inkMuted} />
                  )}
                </HoverablePressable>

                {expanded ? (
                  <View style={styles.toolDetailInline}>
                    <ToolDetailCodeSection
                      label={t.toolDetailInputLabel}
                      copied={copiedKey === `${step.callId}:args`}
                      t={t}
                      palette={palette}
                      codeFontSize={codeFontSize}
                      codeLineHeight={codeLineHeight}
                      tokenLines={tokenizeCodeLines(argsJson, 'json')}
                      onCopy={() => handleCopy(`${step.callId}:args`, argsJson)}
                    />
                    {outputText ? (
                      <ToolDetailCodeSection
                        label={t.toolDetailOutputLabel}
                        copied={copiedKey === `${step.callId}:out`}
                        t={t}
                        palette={palette}
                        codeFontSize={codeFontSize}
                        codeLineHeight={codeLineHeight}
                        diffLines={isDiffOut ? outputText.split('\n') : undefined}
                        plainText={isDiffOut ? undefined : outputText}
                        isFailed={step.status === 'failed'}
                        onCopy={() => handleCopy(`${step.callId}:out`, outputText)}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: STUDIO_SPACING.section },
  section: { paddingHorizontal: STUDIO_SPACING.xl, paddingVertical: STUDIO_SPACING.lg, gap: STUDIO_SPACING.md },
  sectionDivider: { borderTopWidth: STUDIO_METRICS.hairlineWidth },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionHeading: { fontSize: 12, fontWeight: '600', letterSpacing: 0.3, textTransform: 'uppercase' },
  sectionCount: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  stopAllText: { fontSize: 12, fontWeight: '600' },
  planStepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: STUDIO_SPACING.md },
  dot: { width: 7, height: 7, borderRadius: 3.5, marginTop: 6 },
  ring: { width: 9, height: 9, borderRadius: 4.5, borderWidth: 1.5, marginTop: 5 },
  planStepText: { flex: 1, fontSize: 13.5, lineHeight: 19 },
  planActionsRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md, marginTop: STUDIO_SPACING.xs },
  primaryPillBtn: { minHeight: 34, paddingHorizontal: STUDIO_SPACING.lg, borderRadius: STUDIO_METRICS.radiusPill, alignItems: 'center', justifyContent: 'center' },
  primaryPillText: { fontSize: 12.5, fontWeight: '600' },
  secondaryPillBtn: { minHeight: 34, paddingHorizontal: STUDIO_SPACING.lg, borderRadius: STUDIO_METRICS.radiusPill, borderWidth: STUDIO_METRICS.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  secondaryPillText: { fontSize: 12.5, fontWeight: '600' },
  toolRowBlock: { borderBottomWidth: STUDIO_METRICS.hairlineWidth },
  toolSummaryRow: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md, paddingHorizontal: STUDIO_SPACING.xs, borderRadius: STUDIO_METRICS.radiusXs },
  toolTitleText: { flex: 1, fontSize: 13, fontWeight: '500' },
  toolDurText: { fontSize: 11.5, fontVariant: ['tabular-nums'] },
  toolDetailInline: { gap: STUDIO_SPACING.md, paddingVertical: STUDIO_SPACING.md },
  emptyCentered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: STUDIO_SPACING.xxl, gap: STUDIO_SPACING.sm },
  emptyIconBox: { width: 44, height: 44, borderRadius: STUDIO_METRICS.radiusMd, alignItems: 'center', justifyContent: 'center', marginBottom: STUDIO_SPACING.xs },
  emptyTitle: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
  emptyBody: { fontSize: 13, lineHeight: 19, textAlign: 'center' }
});
