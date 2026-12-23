import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { MobileDiffEntry } from '../../core';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { ChevronDownIcon, ChevronUpIcon } from '../MobileIcons';
import { extractBasename, type DiffLocalizedLabels } from './diff-parse-helpers';
import { diffViewerStyles as styles } from './diff-styles';

export interface DiffFileSelectorProps {
  diffs: readonly MobileDiffEntry[];
  activeDiff: MobileDiffEntry;
  metaLines: string[];
  metaExpanded: boolean;
  activeHunkIndex: number;
  totalHunks: number;
  fadeEdgeColor?: string;
  palette: StudioPalette;
  labels: DiffLocalizedLabels;
  hapticsEnabled: boolean;
  onSelectDiff: (diffId: string) => void;
  onToggleMeta: () => void;
  onJumpHunk: (direction: 'prev' | 'next') => void;
}

export function DiffFileSelector({
  diffs,
  activeDiff,
  metaLines,
  metaExpanded,
  activeHunkIndex,
  totalHunks,
  fadeEdgeColor,
  palette,
  labels,
  hapticsEnabled,
  onSelectDiff,
  onToggleMeta,
  onJumpHunk
}: DiffFileSelectorProps) {
  const canJumpPrev = totalHunks > 1 && activeHunkIndex > 0;
  const canJumpNext = totalHunks > 1 && activeHunkIndex < totalHunks - 1;

  return (
    <>
      {/* Horizontal File-Switcher Pills */}
      <View style={styles.pillsContainer}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillsScrollContent}
        >
          {diffs.map((item) => {
            const isSelected = item.id === activeDiff.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onSelectDiff(item.id);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: isSelected }}
                style={[
                  styles.filePill,
                  {
                    backgroundColor: isSelected ? palette.field : palette.elevated,
                    borderColor: isSelected ? palette.hairlineStrong : palette.hairline
                  }
                ]}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.filePillName,
                    {
                      color: isSelected ? palette.inkPrimary : palette.inkSecondary,
                      fontFamily: STUDIO_METRICS.monoFont
                    }
                  ]}
                >
                  {extractBasename(item.filePath)}
                </Text>
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.filePillStat, { color: palette.emerald }]}
                >
                  +{item.additions}
                </Text>
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.filePillStat, { color: palette.rose }]}
                >
                  -{item.deletions}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        {diffs.length > 1 ? (
          <View pointerEvents="none" style={styles.pillsRightFade}>
            {[0.18, 0.52, 0.88].map((opacity, idx) => (
              <View
                key={idx}
                style={[
                  styles.pillsRightFadeStop,
                  { backgroundColor: fadeEdgeColor ?? palette.rail, opacity }
                ]}
              />
            ))}
          </View>
        ) : null}
      </View>

      {/* File Path + Collapsible Git Meta Toggle + Prev/Next Hunk Navigation */}
      <View
        style={[
          styles.fileToolbar,
          {
            borderTopColor: palette.hairline,
            borderBottomColor: palette.hairline
          }
        ]}
      >
        <View style={styles.filePathWrap}>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={[
              styles.fullPathText,
              {
                color: palette.inkSecondary,
                fontFamily: STUDIO_METRICS.monoFont
              }
            ]}
          >
            {activeDiff.filePath}
          </Text>
        </View>

        <View style={styles.toolbarRightGroup}>
          {metaLines.length > 0 ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onToggleMeta();
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={metaExpanded ? labels.hideMeta : labels.showMeta}
              style={({ pressed }) => [
                styles.metaToggleBtn,
                { backgroundColor: pressed ? palette.pressed : palette.elevated }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.metaToggleText, { color: palette.inkSecondary }]}
              >
                {metaExpanded ? labels.hideMeta : labels.showMeta}
              </Text>
              {metaExpanded ? (
                <ChevronUpIcon size={12} color={palette.inkMuted} />
              ) : (
                <ChevronDownIcon size={12} color={palette.inkMuted} />
              )}
            </Pressable>
          ) : null}

          {totalHunks > 0 ? (
            <View style={styles.hunkNavGroup}>
              <Pressable
                onPress={() => {
                  if (!canJumpPrev) return;
                  triggerSelectionHaptic(hapticsEnabled);
                  onJumpHunk('prev');
                }}
                disabled={!canJumpPrev}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={labels.prevHunk}
                style={({ pressed }) => [
                  styles.hunkNavBtn,
                  {
                    backgroundColor: pressed && canJumpPrev ? palette.pressed : 'transparent'
                  }
                ]}
              >
                <ChevronUpIcon
                  size={15}
                  color={canJumpPrev ? palette.inkPrimary : palette.inkMuted}
                />
              </Pressable>

              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.hunkNavCounter, { color: palette.inkSecondary }]}
              >
                {labels.hunkPosition(Math.min(activeHunkIndex + 1, totalHunks), totalHunks)}
              </Text>

              <Pressable
                onPress={() => {
                  if (!canJumpNext) return;
                  triggerSelectionHaptic(hapticsEnabled);
                  onJumpHunk('next');
                }}
                disabled={!canJumpNext}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={labels.nextHunk}
                style={({ pressed }) => [
                  styles.hunkNavBtn,
                  {
                    backgroundColor: pressed && canJumpNext ? palette.pressed : 'transparent'
                  }
                ]}
              >
                <ChevronDownIcon
                  size={15}
                  color={canJumpNext ? palette.inkPrimary : palette.inkMuted}
                />
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>

      {/* Collapsible `diff --git / index` Metadata Block (Hidden by Default) */}
      {metaExpanded && metaLines.length > 0 ? (
        <View
          style={[
            styles.metaExpandedBox,
            {
              backgroundColor: palette.elevated,
              borderBottomColor: palette.hairline
            }
          ]}
        >
          {metaLines.map((line, idx) => (
            <Text
              key={idx}
              selectable
              numberOfLines={1}
              style={[
                styles.metaLineText,
                {
                  color: palette.inkMuted,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            >
              {line}
            </Text>
          ))}
        </View>
      ) : null}
    </>
  );
}
