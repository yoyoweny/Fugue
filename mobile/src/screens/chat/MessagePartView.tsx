import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useRef, useState } from 'react';
import { LayoutAnimation, Pressable, Text, View } from 'react-native';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EngineBrandIcon,
  RefreshIcon,
  ShareIcon
} from '../../components/MobileIcons';
import { RichMarkdown } from '../../components/RichMarkdown';
import type {
  MobileArtifactItem,
  MobileChatMessage,
  MobileDiffEntry,
  PersistedToolStep,
  SwarmSessionSnapshot
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { DeliverableCards } from './DeliverableCards';
import { ToolBatchCard } from './ToolBatchCard';
import {
  formatCompactTokens,
  formatThinkingSeconds,
  formatTurnDurationSeconds,
  pickThinkingTailPreview
} from './chat-helpers';
import { partViewStyles as styles } from './part-view-styles';

export interface MessagePartViewProps {
  item: MobileChatMessage;
  modelShortLabel: string;
  showOriginAttribution?: boolean;
  originAttributionLabel?: string;
  liveNowMs: number;
  frozenThinkingMs?: number;
  turnDiffs: readonly MobileDiffEntry[];
  artifacts: readonly MobileArtifactItem[];
  activeSwarm: SwarmSessionSnapshot | null | undefined;
  showSwarmCard: boolean;
  isLatestAssistant: boolean;
  isRunning: boolean;
  canRegenerate: boolean;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  onSelectToolStep: (step: PersistedToolStep) => void;
  onOpenDiffs: (diffs: MobileDiffEntry[], initialDiffId: string | null) => void;
  onOpenArtifact: (artifact: MobileArtifactItem) => void;
  onOpenSwarm: () => void;
  onOpenShareSheet: (message: MobileChatMessage) => void;
  onRegenerate: () => void;
}

/**
 * Full-width borderless Assistant Turn & Part Renderer (`mobile-v1-spec.zh-CN.md` §1, §4, §5):
 * - Auto-collapsing Thinking block with live/frozen elapsed duration;
 * - Isomorphic `ToolBatchCard` (`>= 2` consecutive tools auto-folded, failed steps expanded in rose);
 * - Full-width borderless assistant prose via `RichMarkdown` + single-layer code snippet silent
 *   `expo-clipboard` copy (strictly NEVER calling `Share.share` on copy);
 * - Single-layer flat `DeliverableCards` and quiet Turn Footer.
 */
export function MessagePartView({
  item,
  modelShortLabel,
  showOriginAttribution = false,
  originAttributionLabel,
  liveNowMs,
  frozenThinkingMs,
  turnDiffs,
  artifacts,
  activeSwarm,
  showSwarmCard,
  isLatestAssistant,
  isRunning,
  canRegenerate,
  palette,
  typography,
  t,
  locale,
  hapticsEnabled,
  onSelectToolStep,
  onOpenDiffs,
  onOpenArtifact,
  onOpenSwarm,
  onOpenShareSheet,
  onRegenerate
}: MessagePartViewProps) {
  const [thinkingManuallyOpen, setThinkingManuallyOpen] = useState(false);
  const [copiedState, setCopiedState] = useState<'turn' | 'error_code' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const toolSteps = item.toolSteps ?? [];
  const hasProseOrToolsOrDone = Boolean(item.text) || toolSteps.length > 0 || !item.streaming;
  const isLiveThinkingOnly = Boolean(item.thinking && !hasProseOrToolsOrDone);
  const hasRunningTool = toolSteps.some((s) => s.status === 'running');
  const thinkingDurationText = formatThinkingSeconds(item, liveNowMs, frozenThinkingMs);
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  const handleSilentCopy = (content: string, kind: 'turn' | 'error_code') => {
    triggerSelectionHaptic(hapticsEnabled);
    void Clipboard.setStringAsync(content)
      .then(() => {
        setCopiedState(kind);
        if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopiedState((cur) => (cur === kind ? null : cur));
        }, 1500);
      })
      .catch(() => undefined);
  };

  const toggleThinking = () => {
    triggerSelectionHaptic(hapticsEnabled);
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setThinkingManuallyOpen((prev) => !prev);
  };

  const metaParts: string[] = [modelShortLabel];
  const turnSecLabel = formatTurnDurationSeconds(item);
  if (turnSecLabel) metaParts.push(turnSecLabel);
  if (item.usage) {
    const totalTok = item.usage.inputTokens + item.usage.outputTokens;
    if (totalTok > 0) metaParts.push(formatCompactTokens(totalTok));
  }

  const trimmedErrorDetail =
    item.errorDetail && item.errorDetail.trim() !== item.text.trim()
      ? item.errorDetail.trim()
      : '';

  return (
    <View style={styles.assistantTurnBlock}>
      {showOriginAttribution && originAttributionLabel ? (
        <View style={styles.attributionRow}>
          <EngineBrandIcon
            engineType={item.originEngineType ?? 'direct'}
            size={13}
            color={palette.accentTint}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.attributionLabel, { color: palette.inkMuted }]}
          >
            {originAttributionLabel}
          </Text>
        </View>
      ) : null}

      {/* 1. Smart Auto-Collapsing Thinking with Elapsed Duration */}
      {item.thinking ? (
        isLiveThinkingOnly ? (
          <View style={styles.liveThinkingBlock}>
            <View style={styles.liveThinkingHeader}>
              <View style={[styles.accentDot, { backgroundColor: palette.accentTint }]} />
              <Text maxFontSizeMultiplier={maxMult} style={[styles.disclosureLabel, { color: palette.inkMuted }]}>
                {thinkingDurationText ? t.thinkingLiveHeader(thinkingDurationText) : t.liveThinking}
              </Text>
            </View>
            <View style={[styles.thinkingLeftRule, { borderLeftColor: palette.hairlineStrong }]}>
              <Text numberOfLines={4} style={[styles.thinkingPreviewText, { color: palette.inkSecondary }]}>
                {pickThinkingTailPreview(item.thinking, 4)}
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.disclosureGroup}>
            <Pressable
              onPress={toggleThinking}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityState={{ expanded: thinkingManuallyOpen }}
              style={styles.disclosureTrigger}
            >
              <Text maxFontSizeMultiplier={maxMult} style={[styles.disclosureLabel, { color: palette.inkMuted }]}>
                {t.thinkingCollapsedLabel(thinkingDurationText)}
              </Text>
              {thinkingManuallyOpen ? (
                <ChevronDownIcon size={13} color={palette.inkMuted} />
              ) : (
                <ChevronRightIcon size={13} color={palette.inkMuted} />
              )}
            </Pressable>

            {thinkingManuallyOpen ? (
              <View style={[styles.thinkingLeftRule, { borderLeftColor: palette.hairlineStrong }]}>
                <Text selectable style={[styles.thinkingFullText, { color: palette.inkSecondary }]}>
                  {item.thinking}
                </Text>
              </View>
            ) : null}
          </View>
        )
      ) : null}

      {/* 2. Isomorphic Auto-Collapsing Tool Batch Timeline */}
      {toolSteps.length > 0 ? (
        <ToolBatchCard
          messageId={item.id}
          steps={toolSteps}
          palette={palette}
          t={t}
          locale={locale}
          hapticsEnabled={hapticsEnabled}
          onSelectStep={onSelectToolStep}
        />
      ) : null}

      {/* 3. Full-Width Borderless Assistant Body via RichMarkdown */}
      {item.text.trim().length > 0 ? (
        <RichMarkdown
          text={item.text}
          palette={palette}
          typography={typography}
          t={t}
          hapticsEnabled={hapticsEnabled}
          {...(item.kind === 'error' ? { textColorOverride: palette.rose } : {})}
        />
      ) : item.streaming && !isLiveThinkingOnly && !hasRunningTool ? (
        <View style={styles.streamingCursorRow}>
          <View style={[styles.streamingDot, { backgroundColor: palette.accentTint }]} />
        </View>
      ) : null}

      {/* Single-Layer Diagnostic Code Block with Silent `expo-clipboard` Copy */}
      {trimmedErrorDetail ? (
        <View
          style={[
            styles.singleLayerCodeCard,
            { backgroundColor: palette.codeSurface, borderColor: palette.hairline }
          ]}
        >
          <View style={[styles.codeCardHeader, { borderBottomColor: palette.hairline }]}>
            <Text maxFontSizeMultiplier={maxMult} style={[styles.codeLangLabel, { color: palette.inkMuted }]}>
              LOG
            </Text>
            <Pressable
              onPress={() => handleSilentCopy(trimmedErrorDetail, 'error_code')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={copiedState === 'error_code' ? t.copied : t.copyCode}
              style={styles.codeCopyBtn}
            >
              {copiedState === 'error_code' ? (
                <CheckIcon size={14} color={palette.emerald} />
              ) : (
                <CopyIcon size={14} color={palette.inkSecondary} />
              )}
              <Text
                maxFontSizeMultiplier={maxMult}
                style={[
                  styles.codeCopyText,
                  { color: copiedState === 'error_code' ? palette.emerald : palette.inkSecondary }
                ]}
              >
                {copiedState === 'error_code' ? t.copied : t.copyCode}
              </Text>
            </Pressable>
          </View>
          <Text
            selectable
            style={[
              styles.codeBodyText,
              {
                color: palette.inkSecondary,
                fontFamily: STUDIO_METRICS.monoFont,
                fontSize: typography.codeSize,
                lineHeight: typography.codeLineHeight
              }
            ]}
          >
            {trimmedErrorDetail}
          </Text>
        </View>
      ) : null}

      {/* 4. Flat Single-Layer Deliverable Cards */}
      <DeliverableCards
        turnDiffs={turnDiffs}
        artifacts={artifacts}
        activeSwarm={activeSwarm}
        showSwarmCard={showSwarmCard}
        palette={palette}
        t={t}
        locale={locale}
        hapticsEnabled={hapticsEnabled}
        onOpenDiffs={onOpenDiffs}
        onOpenArtifact={onOpenArtifact}
        onOpenSwarm={onOpenSwarm}
      />

      {/* 5. Quiet Turn Footer */}
      {!item.streaming ? (
        <View style={styles.turnFooterRow}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.turnFooterMeta, { color: palette.inkMuted, fontSize: typography.metaSize }]}
          >
            {metaParts.join(' · ')}
          </Text>

          <View style={styles.turnFooterActions}>
            <Pressable
              onPress={() => handleSilentCopy(item.text, 'turn')}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={copiedState === 'turn' ? t.turnCopied : t.turnCopy}
              style={({ pressed }) => [styles.footerIconBtn, pressed ? { backgroundColor: palette.pressed } : null]}
            >
              {copiedState === 'turn' ? (
                <CheckIcon size={15} color={palette.emerald} />
              ) : (
                <CopyIcon size={15} color={palette.inkMuted} />
              )}
            </Pressable>

            <Pressable
              onPress={() => onOpenShareSheet(item)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.turnShare}
              style={({ pressed }) => [styles.footerIconBtn, pressed ? { backgroundColor: palette.pressed } : null]}
            >
              <ShareIcon size={15} color={palette.inkMuted} />
            </Pressable>

            {isLatestAssistant && !isRunning && canRegenerate ? (
              <Pressable
                onPress={onRegenerate}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t.turnRegenerate}
                style={({ pressed }) => [styles.footerIconBtn, pressed ? { backgroundColor: palette.pressed } : null]}
              >
                <RefreshIcon size={15} color={palette.inkMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
