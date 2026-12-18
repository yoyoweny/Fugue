import { groupToolItems } from '@fugue/client-core';
import React, { useMemo, useState } from 'react';
import { LayoutAnimation, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ShieldAlertIcon
} from '../../components/MobileIcons';
import type { PersistedToolStep, ToolGroupItem } from '../../core';
import {
  translateToolActionVerb,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { extractToolTargetSummary, formatStepDuration } from './chat-helpers';

export interface ToolBatchCardProps {
  messageId: string;
  steps: readonly PersistedToolStep[];
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  onSelectStep: (step: PersistedToolStep) => void;
}

/**
 * Isomorphic Tool Batch Timeline (`mobile-v1-spec.zh-CN.md` §5):
 * - Consumes `groupToolItems` from `@fugue/client-core` so consecutive `>= 2` non-failed
 *   tool calls collapse into a single-line summary;
 * - Failed tool steps (`status === 'failed'`) remain automatically expanded and highlighted
 *   in `palette.rose` with an immediate error snippet;
 * - Tapping any individual step opens `ToolDetailSheet` (`onSelectStep`).
 */
export function ToolBatchCard({
  messageId,
  steps,
  palette,
  t,
  locale,
  hapticsEnabled,
  onSelectStep
}: ToolBatchCardProps) {
  const [expandedGroupIds, setExpandedGroupIds] = useState<Record<string, boolean>>({});

  const stepByCallId = useMemo(() => {
    const map = new Map<string, PersistedToolStep>();
    for (const s of steps) {
      map.set(s.callId, s);
    }
    return map;
  }, [steps]);

  const groups = useMemo(() => {
    const items: ToolGroupItem[] = steps.map((step) => {
      const summary = extractToolTargetSummary(step);
      return {
        callId: step.callId,
        toolName: step.toolName,
        status: step.status,
        ...(summary !== undefined ? { summary } : {}),
        ...(step.filePath ? { filePath: step.filePath } : {}),
        ...(step.outputPreview ? { outputPreview: step.outputPreview } : {}),
        ...(step.diffPreview ? { diffPreview: step.diffPreview } : {}),
        ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {})
      };
    });
    return groupToolItems(items, {
      collapseThreshold: 2,
      locale: locale === 'zh-CN' ? 'zh' : 'en',
      idPrefix: messageId
    });
  }, [steps, locale, messageId]);

  if (groups.length === 0) {
    return null;
  }

  const toggleGroup = (groupId: string, defaultExpanded: boolean) => {
    triggerSelectionHaptic(hapticsEnabled);
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpandedGroupIds((prev) => {
      const current = prev[groupId] ?? defaultExpanded;
      return { ...prev, [groupId]: !current };
    });
  };

  const renderStepRow = (item: ToolGroupItem, emphasizeFailure = false) => {
    const fullStep = stepByCallId.get(item.callId);
    const verb = translateToolActionVerb(item.toolName, t);
    const target = item.summary ?? item.filePath ?? item.toolName;
    const dur = formatStepDuration(item.durationMs);
    const isFailed = item.status === 'failed';
    const isRunning = item.status === 'running';
    const errorSnippet =
      emphasizeFailure && isFailed && item.outputPreview
        ? item.outputPreview.trim().split('\n').slice(0, 2).join(' ').trim()
        : '';

    return (
      <Pressable
        key={item.callId}
        onPress={() => {
          if (!fullStep) return;
          triggerSelectionHaptic(hapticsEnabled);
          onSelectStep(fullStep);
        }}
        hitSlop={4}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.stepPressable,
          emphasizeFailure
            ? {
                borderLeftWidth: 2,
                borderLeftColor: palette.rose,
                paddingLeft: STUDIO_SPACING.md
              }
            : null,
          pressed ? { backgroundColor: palette.pressed } : null
        ]}
      >
        <View style={styles.stepMainRow}>
          <View style={styles.stepLeft}>
            {isRunning ? (
              <View style={[styles.pulseDot, { backgroundColor: palette.emerald }]} />
            ) : isFailed ? (
              <ShieldAlertIcon size={14} color={palette.rose} />
            ) : (
              <CheckIcon size={13} color={palette.emerald} />
            )}
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.stepVerb,
                { color: isFailed ? palette.rose : palette.inkPrimary }
              ]}
            >
              {isRunning ? t.toolRunningAction(verb, target) : verb}
            </Text>
          </View>

          {!isRunning ? (
            <Text
              numberOfLines={1}
              style={[
                styles.stepTarget,
                {
                  color: isFailed ? palette.rose : palette.inkSecondary,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            >
              {target}
            </Text>
          ) : (
            <View style={styles.flexSpacer} />
          )}

          {dur ? (
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.stepDuration, { color: palette.inkMuted }]}
            >
              {dur}
            </Text>
          ) : null}

          <ChevronRightIcon
            size={13}
            color={isFailed ? palette.rose : palette.inkMuted}
          />
        </View>

        {errorSnippet ? (
          <Text
            numberOfLines={2}
            style={[
              styles.failedPreviewText,
              {
                color: palette.rose,
                fontFamily: STUDIO_METRICS.monoFont
              }
            ]}
          >
            {errorSnippet}
          </Text>
        ) : null}
      </Pressable>
    );
  };

  return (
    <View style={styles.container}>
      {groups.map((group) => {
        // Failed tool step: default expanded & highlighted in rose
        if (group.status === 'failed') {
          const failedItem = group.items[0];
          return failedItem ? renderStepRow(failedItem, true) : null;
        }

        // Single standalone non-failed tool step: direct 1-line row
        if (group.items.length === 1) {
          const singleItem = group.items[0];
          return singleItem ? renderStepRow(singleItem, false) : null;
        }

        // Aggregated batch (`>= 2` consecutive non-failed tools): collapsed by default
        const defaultExpanded = !group.collapsedByDefault;
        const isExpanded = expandedGroupIds[group.id] ?? defaultExpanded;
        const runningItem = [...group.items]
          .reverse()
          .find((it) => it.status === 'running');
        const completedCount = group.items.filter((it) => it.status !== 'running').length;

        return (
          <View key={group.id} style={styles.batchGroup}>
            <Pressable
              onPress={() => toggleGroup(group.id, defaultExpanded)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityState={{ expanded: isExpanded }}
              style={styles.batchSummaryRow}
            >
              {runningItem ? (
                <>
                  <View
                    style={[styles.pulseDot, { backgroundColor: palette.emerald }]}
                  />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.batchSummaryText, { color: palette.inkSecondary }]}
                  >
                    {t.toolRunningAction(
                      translateToolActionVerb(runningItem.toolName, t),
                      runningItem.summary
                    )}
                  </Text>
                  {completedCount > 0 ? (
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.batchMicroCount, { color: palette.inkMuted }]}
                    >
                      {t.toolCompletedStepsMicro(completedCount)}
                    </Text>
                  ) : null}
                </>
              ) : (
                <>
                  <CheckIcon size={14} color={palette.emerald} />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.batchSummaryText, { color: palette.inkSecondary }]}
                  >
                    {group.summary}
                  </Text>
                </>
              )}

              {isExpanded ? (
                <ChevronDownIcon size={13} color={palette.inkSecondary} />
              ) : (
                <ChevronRightIcon size={13} color={palette.inkSecondary} />
              )}
            </Pressable>

            {isExpanded ? (
              <View
                style={[
                  styles.timelineCol,
                  { borderLeftColor: palette.hairlineStrong }
                ]}
              >
                {group.items.map((it) => renderStepRow(it, false))}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: STUDIO_SPACING.xs
  },
  batchGroup: {
    gap: STUDIO_SPACING.xs
  },
  batchSummaryRow: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  batchSummaryText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  batchMicroCount: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  timelineCol: {
    borderLeftWidth: STUDIO_METRICS.hairlineWidth,
    marginLeft: STUDIO_SPACING.sm,
    paddingLeft: STUDIO_SPACING.lg,
    gap: 2
  },
  stepPressable: {
    minHeight: 36,
    borderRadius: STUDIO_METRICS.radiusXs,
    paddingHorizontal: STUDIO_SPACING.xs,
    paddingVertical: STUDIO_SPACING.xs,
    justifyContent: 'center',
    gap: STUDIO_SPACING.xs
  },
  stepMainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  stepLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  pulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  stepVerb: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  stepTarget: {
    flex: 1,
    fontSize: 12,
    textAlign: 'right'
  },
  flexSpacer: {
    flex: 1
  },
  stepDuration: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  failedPreviewText: {
    fontSize: 11.5,
    lineHeight: 16
  }
});
