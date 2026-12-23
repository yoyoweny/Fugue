import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  EditPencilIcon,
  RefreshIcon,
  ShareIcon,
  SwarmNodesIcon
} from '../../components/MobileIcons';
import { formatEngineBadgeLabel, type MobileChatMessage } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette, type StudioTypographyScale } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { partViewStyles as styles } from './part-view-styles';

export interface AssistantFooterBarProps {
  item: MobileChatMessage;
  metaParts: string[];
  copiedState: 'turn' | 'error_code' | null;
  isLatestAssistant: boolean;
  isRunning: boolean;
  canRegenerate: boolean;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onCopyTurn: () => void;
  onOpenShareSheet: () => void;
  onRegenerate: () => void;
  onQuoteMessage?: () => void;
  onForkFromMessage?: () => void;
  onRetryWithEngine?: () => void;
  onSelectVersion?: (versionIndex: number) => void;
}

export function AssistantFooterBar({
  item,
  metaParts,
  copiedState,
  isLatestAssistant,
  isRunning,
  canRegenerate,
  palette,
  typography,
  t,
  hapticsEnabled,
  onCopyTurn,
  onOpenShareSheet,
  onRegenerate,
  onQuoteMessage,
  onForkFromMessage,
  onRetryWithEngine,
  onSelectVersion
}: AssistantFooterBarProps) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const versions = item.responseVersions ?? [];
  const hasMultipleVersions = versions.length > 1;
  const activeIdx = Math.max(0, Math.min(versions.length - 1, item.activeVersionIndex ?? versions.length - 1));
  const currentVersion = versions[activeIdx];
  let prevWorkingIdx = -1;
  for (let i = versions.length - 1; i >= 0; i -= 1) {
    if (i !== activeIdx && !versions[i]?.failedDetail) {
      prevWorkingIdx = i;
      break;
    }
  }
  if (prevWorkingIdx < 0 && hasMultipleVersions) {
    prevWorkingIdx = activeIdx > 0 ? activeIdx - 1 : 0;
  }
  const showErrorRecoveryStrip = hasMultipleVersions && item.kind === 'error' && Boolean(onSelectVersion) && !isRunning;
  const retryHandler = onRetryWithEngine ?? (canRegenerate ? onRegenerate : undefined);
  const versionEngineLabel =
    currentVersion?.engineLabel ??
    (currentVersion?.originEngineType === 'direct'
      ? (currentVersion.modelId ?? 'Direct')
      : currentVersion?.originEngineType
        ? formatEngineBadgeLabel(currentVersion.originEngineType)
        : currentVersion?.modelId);

  return (
    <View style={localStyles.footerCol}>
      {item.retryStatusNotice === 'cancelled' ? (
        <Text maxFontSizeMultiplier={maxMult} style={[localStyles.cancelledNotice, { color: palette.inkMuted }]}>
          {t.retryCancelledNotice}
        </Text>
      ) : null}

      {hasMultipleVersions && onSelectVersion ? (
        <View style={[localStyles.versionBar, { backgroundColor: palette.field, borderColor: palette.hairline }]}>
          <Pressable
            onPress={() => {
              if (activeIdx > 0) {
                triggerSelectionHaptic(hapticsEnabled);
                onSelectVersion(activeIdx - 1);
              }
            }}
            disabled={activeIdx <= 0}
            hitSlop={8}
            accessibilityRole="button"
            style={({ pressed }) => [localStyles.verArrowBtn, { opacity: activeIdx <= 0 ? 0.35 : pressed ? 0.65 : 1 }]}
          >
            <ChevronLeftIcon size={13} color={palette.inkPrimary} />
          </Pressable>
          <Text maxFontSizeMultiplier={maxMult} style={[localStyles.verLabel, { color: palette.inkSecondary }]}>
            {`${activeIdx + 1} / ${versions.length}${versionEngineLabel ? ` · ${versionEngineLabel}` : ''}`}
          </Text>
          <Pressable
            onPress={() => {
              if (activeIdx < versions.length - 1) {
                triggerSelectionHaptic(hapticsEnabled);
                onSelectVersion(activeIdx + 1);
              }
            }}
            disabled={activeIdx >= versions.length - 1}
            hitSlop={8}
            accessibilityRole="button"
            style={({ pressed }) => [
              localStyles.verArrowBtn,
              { opacity: activeIdx >= versions.length - 1 ? 0.35 : pressed ? 0.65 : 1 }
            ]}
          >
            <ChevronRightIcon size={13} color={palette.inkPrimary} />
          </Pressable>
        </View>
      ) : null}

      {showErrorRecoveryStrip && onSelectVersion ? (
        <View style={localStyles.recoveryRow}>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onSelectVersion(prevWorkingIdx);
            }}
            hitSlop={6}
            accessibilityRole="button"
            style={({ pressed }) => [
              localStyles.recoveryBtn,
              {
                backgroundColor: palette.field,
                borderColor: palette.hairline,
                opacity: pressed ? 0.72 : 1
              }
            ]}
          >
            <Text maxFontSizeMultiplier={maxMult} style={[localStyles.recoveryBtnText, { color: palette.inkPrimary }]}>
              {t.retryBackToPreviousVersion(prevWorkingIdx + 1, versions.length)}
            </Text>
          </Pressable>
          {retryHandler ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                retryHandler();
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={({ pressed }) => [
                localStyles.recoveryBtn,
                {
                  backgroundColor: 'transparent',
                  borderColor: palette.hairline,
                  opacity: pressed ? 0.72 : 1
                }
              ]}
            >
              <Text maxFontSizeMultiplier={maxMult} style={[localStyles.recoveryBtnText, { color: palette.inkSecondary }]}>
                {t.retryRetryAgain}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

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
            onPress={onCopyTurn}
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

          {onQuoteMessage ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onQuoteMessage();
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.quoteActionLabel}
              style={({ pressed }) => [styles.footerIconBtn, pressed ? { backgroundColor: palette.pressed } : null]}
            >
              <EditPencilIcon size={14} color={palette.inkMuted} />
            </Pressable>
          ) : null}

          {onForkFromMessage ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onForkFromMessage();
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.forkFromTurnActionLabel}
              style={({ pressed }) => [styles.footerIconBtn, pressed ? { backgroundColor: palette.pressed } : null]}
            >
              <SwarmNodesIcon size={14} color={palette.inkMuted} />
            </Pressable>
          ) : null}

          {!isRunning && canRegenerate && onRetryWithEngine ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onRetryWithEngine();
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.retryWithEngineActionLabel}
              style={({ pressed }) => [styles.footerIconBtn, pressed ? { backgroundColor: palette.pressed } : null]}
            >
              <RefreshIcon size={15} color={palette.inkSecondary} />
            </Pressable>
          ) : isLatestAssistant && !isRunning && canRegenerate ? (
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

          <Pressable
            onPress={onOpenShareSheet}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t.turnShare}
            style={({ pressed }) => [styles.footerIconBtn, pressed ? { backgroundColor: palette.pressed } : null]}
          >
            <ShareIcon size={15} color={palette.inkMuted} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const localStyles = StyleSheet.create({
  footerCol: { gap: 6 },
  versionBar: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    height: 26,
    borderRadius: 999,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: 6,
    gap: 6
  },
  verArrowBtn: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center'
  },
  verLabel: {
    fontSize: 11.5,
    fontWeight: '500',
    paddingHorizontal: STUDIO_SPACING.xs
  },
  cancelledNotice: {
    fontSize: 11.5,
    fontWeight: '400'
  },
  recoveryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8
  },
  recoveryBtn: {
    height: 26,
    borderRadius: 999,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: 10,
    justifyContent: 'center',
    alignItems: 'center'
  },
  recoveryBtnText: {
    fontSize: 11.5,
    fontWeight: '500'
  }
});
