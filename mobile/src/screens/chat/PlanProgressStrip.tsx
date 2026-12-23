import React, { useState } from 'react';
import { LayoutAnimation, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon
} from '../../components/MobileIcons';
import type { AgentPlanSnapshot } from '../../core';
import type { ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../../utils/native-bridge';

export interface PlanProgressStripProps {
  plan: AgentPlanSnapshot | undefined;
  isRunning: boolean;
  palette: StudioPalette;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  onInspectInWorkbench?: () => void;
  onConfirmExecutePlan?: () => void;
  onAdjustPlanInComposer?: () => void;
}

/**
 * Sticky single-row Plan -> Build progress bar positioned directly below TopBar
 * (`mobile-v1-spec.zh-CN.md` §5):
 * - Displays live phase & progress (`方案确认 · 3 步` / `执行中 · 2/4` / `已完成 · 4/4`);
 * - Tapping expands/collapses a flat step checklist (zero nested boxes);
 * - When `plan.awaitingApproval` is true, surfaces thumb-friendly `确认执行` & `打字/语音调整` actions.
 */
export function PlanProgressStrip({
  plan,
  isRunning,
  palette,
  locale,
  hapticsEnabled,
  onInspectInWorkbench,
  onConfirmExecutePlan,
  onAdjustPlanInComposer
}: PlanProgressStripProps) {
  const [expanded, setExpanded] = useState(false);

  if (!plan || plan.steps.length === 0) {
    return null;
  }

  const isZh = locale === 'zh-CN';
  const totalCount = plan.steps.length;
  const completedCount = plan.steps.filter(
    (s) => s.status === 'completed' || s.status === 'skipped'
  ).length;
  const activeStep = plan.steps.find((s) => s.status === 'in_progress');
  const nextPendingStep = plan.steps.find((s) => s.status === 'pending');

  const isAwaitingConfirm =
    Boolean(plan.awaitingApproval) ||
    (completedCount === 0 && !activeStep && !isRunning);
  const isAllDone =
    !plan.awaitingApproval && completedCount >= totalCount && totalCount > 0;

  const phaseProgressLabel = isAwaitingConfirm
    ? isZh
      ? `方案确认 · ${totalCount} 步`
      : `Plan review · ${totalCount} steps`
    : isAllDone
      ? isZh
        ? `已完成 · ${completedCount}/${totalCount}`
        : `Completed · ${completedCount}/${totalCount}`
      : isZh
        ? `执行中 · ${completedCount}/${totalCount}`
        : `Executing · ${completedCount}/${totalCount}`;

  const headlineStepTitle =
    activeStep?.title ?? plan.title ?? nextPendingStep?.title ?? plan.steps[0]?.title ?? '';

  const statusDotColor = isAwaitingConfirm
    ? palette.amber
    : isAllDone
      ? palette.emerald
      : palette.accentTint;

  const handleToggle = () => {
    triggerSelectionHaptic(hapticsEnabled);
    if (onInspectInWorkbench) {
      onInspectInWorkbench();
      return;
    }
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpanded((prev) => !prev);
  };

  return (
    <View
      style={[
        styles.outer,
        {
          backgroundColor: palette.rail,
          borderBottomColor: palette.hairline
        }
      ]}
    >
      <View style={styles.inner}>
        <Pressable
          onPress={handleToggle}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          style={styles.summaryRow}
        >
          <View style={[styles.phaseDot, { backgroundColor: statusDotColor }]} />

          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.phaseLabel, { color: palette.inkPrimary }]}
          >
            {phaseProgressLabel}
          </Text>

          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.currentStepTitle, { color: palette.inkSecondary }]}
          >
            {headlineStepTitle}
          </Text>

          {expanded ? (
            <ChevronDownIcon size={14} color={palette.inkMuted} />
          ) : (
            <ChevronRightIcon size={14} color={palette.inkMuted} />
          )}
        </Pressable>

        {expanded ? (
          <View style={styles.stepsList}>
            {plan.steps.map((step) => {
              const isCompleted = step.status === 'completed';
              const isSkipped = step.status === 'skipped';
              const isInProgress = step.status === 'in_progress';

              return (
                <View key={step.id} style={styles.stepRow}>
                  {isCompleted ? (
                    <CheckIcon size={13} color={palette.emerald} />
                  ) : isInProgress ? (
                    <View
                      style={[
                        styles.stepActiveDot,
                        { backgroundColor: palette.accentTint }
                      ]}
                    />
                  ) : (
                    <View
                      style={[
                        styles.stepPendingRing,
                        { borderColor: palette.inkMuted }
                      ]}
                    />
                  )}
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.stepText,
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
              <View style={styles.confirmActionsRow}>
                {onConfirmExecutePlan ? (
                  <Pressable
                    onPress={() => {
                      triggerLightImpactHaptic(hapticsEnabled);
                      onConfirmExecutePlan();
                    }}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.confirmPrimaryBtn,
                      {
                        backgroundColor: palette.ctaBg,
                        opacity: pressed ? 0.86 : 1
                      }
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.confirmPrimaryText, { color: palette.ctaFg }]}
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
                    style={({ pressed }) => [
                      styles.confirmSecondaryBtn,
                      {
                        backgroundColor: pressed ? palette.field : palette.elevated,
                        borderColor: palette.hairline
                      }
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.confirmSecondaryText, { color: palette.inkPrimary }]}
                    >
                      {isZh ? '语音/打字调整' : 'Adjust plan'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  inner: {
    width: '100%',
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center',
    paddingHorizontal: STUDIO_SPACING.xl
  },
  summaryRow: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  phaseDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  phaseLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  currentStepTitle: {
    flex: 1,
    fontSize: 12.5
  },
  stepsList: {
    paddingBottom: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    paddingVertical: 2
  },
  stepActiveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginHorizontal: 3.5
  },
  stepPendingRing: {
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.4,
    marginHorizontal: 2.5
  },
  stepText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19
  },
  confirmActionsRow: {
    marginTop: STUDIO_SPACING.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  confirmPrimaryBtn: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  confirmPrimaryText: {
    fontSize: 13,
    fontWeight: '600'
  },
  confirmSecondaryBtn: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  confirmSecondaryText: {
    fontSize: 13,
    fontWeight: '500'
  }
});
