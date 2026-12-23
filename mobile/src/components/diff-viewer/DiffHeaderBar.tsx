import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { CheckIcon, CloseIcon, CopyIcon, GitDiffIcon } from '../MobileIcons';
import type { DiffLocalizedLabels } from './diff-parse-helpers';
import { diffViewerStyles as styles } from './diff-styles';

export interface DiffHeaderBarProps {
  diffCount: number;
  totalAdditions: number;
  totalDeletions: number;
  hasActiveDiff: boolean;
  copiedPatch: boolean;
  readOnlyOffline?: boolean;
  hideCloseButton?: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onCopyPatch: () => void;
  onClose: () => void;
}

export function DiffHeaderBar({
  diffCount,
  totalAdditions,
  totalDeletions,
  hasActiveDiff,
  copiedPatch,
  readOnlyOffline = false,
  hideCloseButton = false,
  palette,
  t,
  onCopyPatch,
  onClose
}: DiffHeaderBarProps) {
  return (
    <View style={styles.headerRow}>
      <View style={styles.headerTitleGroup}>
        <GitDiffIcon size={17} color={palette.inkPrimary} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.headerTitle, { color: palette.inkPrimary }]}
        >
          {t.diffCardTitle(diffCount)}
        </Text>
        {diffCount > 0 ? (
          <View style={styles.headerStatsRow}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.statAdd, { color: palette.emerald }]}
            >
              +{totalAdditions}
            </Text>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.statDel, { color: palette.rose }]}
            >
              -{totalDeletions}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.headerActions}>
        {readOnlyOffline ? (
          <View style={[styles.copyPatchBtn, { backgroundColor: palette.field, borderColor: palette.hairline }]}>
            <Text maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.copyPatchText, { color: palette.inkMuted }]}>
              {t.diffOfflineReadonlyTag}
            </Text>
          </View>
        ) : null}
        {hasActiveDiff ? (
          <Pressable
            onPress={onCopyPatch}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={copiedPatch ? t.copied : t.diffViewerCopyPatch}
            style={({ pressed }) => [
              styles.copyPatchBtn,
              {
                backgroundColor: pressed ? palette.field : palette.elevated,
                borderColor: palette.hairline
              }
            ]}
          >
            {copiedPatch ? (
              <CheckIcon size={14} color={palette.emerald} />
            ) : (
              <CopyIcon size={14} color={palette.inkPrimary} />
            )}
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.copyPatchText,
                { color: copiedPatch ? palette.emerald : palette.inkPrimary }
              ]}
            >
              {copiedPatch ? t.copied : t.diffViewerCopyPatch}
            </Text>
          </Pressable>
        ) : null}

        {!hideCloseButton ? (
          <Pressable
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t.close}
            style={styles.closeBtn}
          >
            <CloseIcon size={18} color={palette.inkSecondary} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export interface DiffUndoToastBarProps {
  hunkIndexOneBased: number;
  bottomOffset: number;
  palette: StudioPalette;
  labels: DiffLocalizedLabels;
  onUndo: () => void;
}

export function DiffUndoToastBar({
  hunkIndexOneBased,
  bottomOffset,
  palette,
  labels,
  onUndo
}: DiffUndoToastBarProps) {
  return (
    <View
      style={[
        styles.undoToastBar,
        {
          bottom: bottomOffset,
          backgroundColor: palette.elevated,
          borderColor: palette.hairlineStrong
        }
      ]}
    >
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
        style={[styles.undoToastText, { color: palette.inkPrimary }]}
      >
        {labels.hunkRevertedToast(hunkIndexOneBased)}
      </Text>

      <Pressable
        onPress={onUndo}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={labels.undo}
        style={({ pressed }) => [
          styles.undoActionBtn,
          { backgroundColor: pressed ? palette.pressed : palette.field }
        ]}
      >
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.undoActionLabel, { color: palette.accentTint }]}
        >
          {labels.undo}
        </Text>
      </Pressable>
    </View>
  );
}
