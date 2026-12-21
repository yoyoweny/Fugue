import React, { useMemo } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import {
  tokenizeCodeBlock,
  type DiffHunkDecision,
  type ParsedDiffHunk,
  type ParsedDiffLine,
  type SyntaxLanguage
} from '../../core';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CheckIcon, RefreshIcon } from '../MobileIcons';
import { type DiffLineAnnotationTarget, type DiffLocalizedLabels } from './diff-parse-helpers';
import { diffViewerStyles as styles } from './diff-styles';

export interface DiffHunkBlockProps {
  diffId: string;
  filePath: string;
  language: SyntaxLanguage;
  hunk: ParsedDiffHunk;
  decision: DiffHunkDecision;
  palette: StudioPalette;
  labels: DiffLocalizedLabels;
  codeFontSize: number;
  codeLineHeight: number;
  hapticsEnabled: boolean;
  readOnlyOffline?: boolean;
  onKeepHunk: (hunkId: string) => void;
  onRevertHunk: (hunkId: string, hunkIndexOneBased: number) => void;
  onAnnotateLine?: (target: DiffLineAnnotationTarget) => void;
  onLayoutY?: (y: number) => void;
}

function formatCompactHunkHeader(header: string): string {
  const match = /^(@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@)(.*)$/.exec(header.trim());
  if (!match) return header;
  const range = match[1] ?? header;
  const suffix = (match[2] ?? '').trim();
  return suffix ? `${range} ${suffix}` : range;
}

export function DiffHunkBlock({
  diffId,
  filePath,
  language,
  hunk,
  decision,
  palette,
  labels,
  codeFontSize,
  codeLineHeight,
  hapticsEnabled,
  readOnlyOffline = false,
  onKeepHunk,
  onRevertHunk,
  onAnnotateLine,
  onLayoutY
}: DiffHunkBlockProps) {
  const rowHeight = Math.max(20, Math.round(codeLineHeight + 2));
  const isKept = decision === 'kept';
  const isReverted = decision === 'reverted';

  const tokenizedLines = useMemo(() => {
    if (hunk.lines.length === 0) return [];
    const blockSource = hunk.lines.map((line) => line.text).join('\n');
    return tokenizeCodeBlock(blockSource, language);
  }, [hunk.lines, language]);

  const handleLineLongPress = (line: ParsedDiffLine) => {
    if (!onAnnotateLine) return;
    triggerSelectionHaptic(hapticsEnabled);
    onAnnotateLine({
      diffId,
      filePath,
      hunkId: hunk.id,
      hunkHeader: hunk.header,
      lineKind: line.kind,
      oldLineNumber: line.oldLineNumber,
      newLineNumber: line.newLineNumber,
      lineText: line.text
    });
  };

  return (
    <View
      onLayout={(e) => onLayoutY?.(e.nativeEvent.layout.y)}
      style={[styles.hunkContainer, { borderBottomColor: palette.hairline }]}
    >
      {/* Hunk Header with >= 44pt Inline Keep / Revert Capsules */}
      <View
        style={[
          styles.hunkHeaderBar,
          {
            backgroundColor: palette.elevated,
            borderBottomColor: palette.hairline
          }
        ]}
      >
        <View style={styles.hunkHeaderInfo}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.hunkHeaderRange,
              {
                color: palette.accentTint,
                fontFamily: STUDIO_METRICS.monoFont
              }
            ]}
          >
            {formatCompactHunkHeader(hunk.header)}
          </Text>
        </View>

        <View style={styles.hunkActionsRow}>
          <Pressable
            disabled={readOnlyOffline}
            onPress={() => {
              if (readOnlyOffline) return;
              triggerSelectionHaptic(hapticsEnabled);
              onKeepHunk(hunk.id);
            }}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityState={{ selected: isKept, disabled: readOnlyOffline }}
            accessibilityLabel={isKept ? labels.keptHunk : labels.keepHunk}
            style={({ pressed }) => [
              styles.hunkDecisionPill,
              {
                opacity: readOnlyOffline ? 0.42 : 1,
                backgroundColor: isKept
                  ? palette.emeraldSoft
                  : pressed && !readOnlyOffline
                    ? palette.pressed
                    : palette.field,
                borderColor: isKept ? palette.emerald : palette.hairline
              }
            ]}
          >
            <CheckIcon
              size={13}
              color={isKept ? palette.emerald : palette.inkSecondary}
            />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.hunkDecisionText,
                { color: isKept ? palette.emerald : palette.inkPrimary }
              ]}
            >
              {isKept ? labels.keptHunk : labels.keepHunk}
            </Text>
          </Pressable>

          <Pressable
            disabled={readOnlyOffline}
            onPress={() => {
              if (readOnlyOffline) return;
              triggerSelectionHaptic(hapticsEnabled);
              onRevertHunk(hunk.id, hunk.index + 1);
            }}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityState={{ selected: isReverted, disabled: readOnlyOffline }}
            accessibilityLabel={isReverted ? labels.revertedHunk : labels.revertHunk}
            style={({ pressed }) => [
              styles.hunkDecisionPill,
              {
                opacity: readOnlyOffline ? 0.42 : 1,
                backgroundColor: isReverted
                  ? palette.roseSoft
                  : pressed && !readOnlyOffline
                    ? palette.pressed
                    : palette.field,
                borderColor: isReverted ? palette.rose : palette.hairline
              }
            ]}
          >
            <RefreshIcon
              size={12}
              color={isReverted ? palette.rose : palette.inkSecondary}
            />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.hunkDecisionText,
                { color: isReverted ? palette.rose : palette.inkPrimary }
              ]}
            >
              {isReverted ? labels.revertedHunk : labels.revertHunk}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* 360dp Pinned Left Gutter + Smooth Horizontally Scrollable Syntax-Highlighted Code */}
      <View
        style={[
          styles.hunkBodySplitRow,
          isReverted ? { opacity: 0.52 } : null
        ]}
      >
        {/* Fixed Left Gutter: Line Numbers + `+ / -` Sign Never Squish or Scroll Away */}
        <View
          style={[
            styles.fixedGutterColumn,
            {
              backgroundColor: palette.codeSurface,
              borderRightColor: palette.hairline
            }
          ]}
        >
          {hunk.lines.map((line, lineIdx) => {
            const isAdd = line.kind === 'addition';
            const isDel = line.kind === 'deletion';
            const rowBg = isAdd
              ? palette.emeraldSoft
              : isDel
                ? palette.roseSoft
                : 'transparent';
            const sign = isAdd ? '+' : isDel ? '-' : ' ';
            const signColor = isAdd
              ? palette.emerald
              : isDel
                ? palette.rose
                : palette.inkMuted;

            return (
              <Pressable
                key={lineIdx}
                disabled={readOnlyOffline || !onAnnotateLine}
                onLongPress={() => {
                  if (!readOnlyOffline) handleLineLongPress(line);
                }}
                delayLongPress={320}
                style={[
                  styles.gutterRow,
                  {
                    height: rowHeight,
                    backgroundColor: rowBg
                  }
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.gutterLineNo,
                    {
                      color: palette.inkMuted,
                      fontFamily: STUDIO_METRICS.monoFont,
                      fontSize: Math.max(10, codeFontSize - 1.5),
                      lineHeight: codeLineHeight
                    }
                  ]}
                >
                  {line.oldLineNumber !== undefined ? String(line.oldLineNumber) : ''}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.gutterLineNo,
                    {
                      color: palette.inkMuted,
                      fontFamily: STUDIO_METRICS.monoFont,
                      fontSize: Math.max(10, codeFontSize - 1.5),
                      lineHeight: codeLineHeight
                    }
                  ]}
                >
                  {line.newLineNumber !== undefined ? String(line.newLineNumber) : ''}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.gutterSign,
                    {
                      color: signColor,
                      fontFamily: STUDIO_METRICS.monoFont,
                      fontSize: codeFontSize,
                      lineHeight: codeLineHeight
                    }
                  ]}
                >
                  {sign}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Horizontally Scrollable Syntax-Highlighted Code Column */}
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          style={styles.codeScrollColumn}
          contentContainerStyle={styles.codeHorizontalContent}
        >
          <View style={styles.codeTableInner}>
            {hunk.lines.map((line, lineIdx) => {
              const isAdd = line.kind === 'addition';
              const isDel = line.kind === 'deletion';
              const isNoNewline = line.kind === 'no_newline';
              const rowBg = isAdd
                ? palette.emeraldSoft
                : isDel
                  ? palette.roseSoft
                  : 'transparent';
              const tokens = tokenizedLines[lineIdx] ?? [];

              return (
                <Pressable
                  key={lineIdx}
                  disabled={!onAnnotateLine}
                  onLongPress={() => handleLineLongPress(line)}
                  delayLongPress={320}
                  style={[
                    styles.codeLineRow,
                    {
                      height: rowHeight,
                      backgroundColor: rowBg
                    }
                  ]}
                >
                  <Text
                    selectable
                    numberOfLines={1}
                    style={{
                      fontFamily: STUDIO_METRICS.monoFont,
                      fontSize: codeFontSize,
                      lineHeight: codeLineHeight,
                      color: isNoNewline ? palette.inkMuted : palette.inkPrimary
                    }}
                  >
                    {isNoNewline || tokens.length === 0
                      ? line.text || ' '
                      : tokens.map((tok, tokIdx) => {
                          const tokenColor =
                            tok.type === 'plain'
                              ? isAdd
                                ? palette.emerald
                                : isDel
                                  ? palette.rose
                                  : palette.inkPrimary
                              : resolveSyntaxTokenColor(palette, tok.type);
                          return (
                            <Text key={tokIdx} style={{ color: tokenColor }}>
                              {tok.text}
                            </Text>
                          );
                        })}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}
