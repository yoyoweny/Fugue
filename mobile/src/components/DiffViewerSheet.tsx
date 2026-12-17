import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileDiffEntry } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic } from '../utils/native-bridge';
import { CheckIcon, CloseIcon, CopyIcon, GitDiffIcon } from './MobileIcons';

export interface DiffViewerSheetProps {
  visible: boolean;
  diffs: MobileDiffEntry[];
  initialDiffId?: string | null;
  palette: StudioPalette;
  typography?: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

interface ParsedDiffLine {
  kind: 'add' | 'del' | 'hunk' | 'meta' | 'context';
  oldLineNo: string;
  newLineNo: string;
  text: string;
}

const HUNK_HEADER_REGEX = /^@@\s*-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s*@@/;

function extractBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function parseUnifiedDiffLines(diffText: string): ParsedDiffLine[] {
  if (!diffText) {
    return [];
  }
  const rawLines = diffText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const hasHunkHeaders = rawLines.some((l) => HUNK_HEADER_REGEX.test(l));
  let oldCounter = 1;
  let newCounter = 1;
  const parsed: ParsedDiffLine[] = [];

  for (const line of rawLines) {
    const hunkMatch = HUNK_HEADER_REGEX.exec(line);
    if (hunkMatch) {
      oldCounter = Number.parseInt(hunkMatch[1] ?? '1', 10) || 1;
      newCounter = Number.parseInt(hunkMatch[2] ?? '1', 10) || 1;
      parsed.push({
        kind: 'hunk',
        oldLineNo: '··',
        newLineNo: '··',
        text: line
      });
      continue;
    }

    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('\\ No newline')
    ) {
      parsed.push({
        kind: 'meta',
        oldLineNo: '',
        newLineNo: '',
        text: line
      });
      continue;
    }

    if (line.startsWith('+')) {
      parsed.push({
        kind: 'add',
        oldLineNo: '',
        newLineNo: String(newCounter),
        text: line
      });
      newCounter += 1;
      continue;
    }

    if (line.startsWith('-')) {
      parsed.push({
        kind: 'del',
        oldLineNo: String(oldCounter),
        newLineNo: '',
        text: line
      });
      oldCounter += 1;
      continue;
    }

    parsed.push({
      kind: 'context',
      oldLineNo: hasHunkHeaders ? String(oldCounter) : '',
      newLineNo: String(newCounter),
      text: line
    });
    oldCounter += 1;
    newCounter += 1;
  }

  return parsed;
}

export function DiffViewerSheet({
  visible,
  diffs,
  initialDiffId,
  palette,
  typography,
  t,
  hapticsEnabled,
  onClose
}: DiffViewerSheetProps) {
  const insets = useSafeAreaInsets();
  const safeBottomPadding = Math.max(20, insets.bottom + 12);
  const [selectedDiffId, setSelectedDiffId] = useState<string | null>(initialDiffId ?? null);
  const [copiedPatch, setCopiedPatch] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (visible) {
      setSelectedDiffId(initialDiffId ?? diffs[0]?.id ?? null);
      setCopiedPatch(false);
    }
  }, [visible, initialDiffId, diffs]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activeDiff = useMemo(() => {
    if (diffs.length === 0) return null;
    return diffs.find((d) => d.id === selectedDiffId) ?? diffs[0] ?? null;
  }, [diffs, selectedDiffId]);

  const parsedLines = useMemo(
    () => (activeDiff ? parseUnifiedDiffLines(activeDiff.diffPreview) : []),
    [activeDiff]
  );

  const totalAdditions = useMemo(
    () => diffs.reduce((sum, d) => sum + d.additions, 0),
    [diffs]
  );
  const totalDeletions = useMemo(
    () => diffs.reduce((sum, d) => sum + d.deletions, 0),
    [diffs]
  );

  const codeFontSize = typography?.codeSize ?? 12.5;
  const codeLineHeight = typography?.codeLineHeight ?? 19;

  const handleCopyPatch = () => {
    if (!activeDiff) return;
    triggerSelectionHaptic(hapticsEnabled);
    const patchHeader = activeDiff.diffPreview.startsWith('diff --git')
      ? activeDiff.diffPreview
      : `--- a/${activeDiff.filePath}\n+++ b/${activeDiff.filePath}\n${activeDiff.diffPreview}`;
    void copyTextToClipboard(patchHeader).then((ok) => {
      if (!ok) return;
      setCopiedPatch(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedPatch(false);
      }, 1500);
    });
  };

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.modalRoot}>
        <Pressable
          style={[styles.backdrop, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.rail,
              borderTopColor: palette.hairline
            }
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: palette.hairlineStrong }]} />

          {/* Header: Diff Summary + Copy Patch + Close */}
          <View style={styles.headerRow}>
            <View style={styles.headerTitleGroup}>
              <GitDiffIcon size={17} color={palette.inkPrimary} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.headerTitle, { color: palette.inkPrimary }]}
              >
                {t.diffCardTitle(diffs.length)}
              </Text>
              {diffs.length > 0 ? (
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
              {activeDiff ? (
                <Pressable
                  onPress={handleCopyPatch}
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

              <Pressable
                onPress={onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                style={styles.closeBtn}
              >
                <CloseIcon size={18} color={palette.inkSecondary} />
              </Pressable>
            </View>
          </View>

          {diffs.length === 0 || !activeDiff ? (
            <View style={[styles.emptyBox, { paddingBottom: safeBottomPadding }]}>
              <Text style={[styles.emptyText, { color: palette.inkSecondary }]}>
                {t.noDiffsYet}
              </Text>
            </View>
          ) : (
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
                          setSelectedDiffId(item.id);
                          setCopiedPatch(false);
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
                          style={[styles.filePillAdd, { color: palette.emerald }]}
                        >
                          +{item.additions}
                        </Text>
                        <Text
                          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                          style={[styles.filePillDel, { color: palette.rose }]}
                        >
                          -{item.deletions}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>

              {/* Quiet Full Relative File Path Bar */}
              <View
                style={[
                  styles.filePathBar,
                  {
                    borderTopColor: palette.hairline,
                    borderBottomColor: palette.hairline
                  }
                ]}
              >
                <Text
                  numberOfLines={1}
                  selectable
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

              {/* Line-Numbered Horizontal + Vertical Diff Code Surface */}
              <ScrollView
                style={[styles.diffVerticalScroll, { backgroundColor: palette.codeSurface }]}
                contentContainerStyle={[
                  styles.diffVerticalContent,
                  { paddingBottom: safeBottomPadding }
                ]}
              >
                <ScrollView
                  horizontal
                  nestedScrollEnabled
                  showsHorizontalScrollIndicator
                  contentContainerStyle={styles.diffHorizontalContent}
                >
                  <View style={styles.diffTable}>
                    {parsedLines.map((row, idx) => {
                      const rowBg =
                        row.kind === 'add'
                          ? palette.emeraldSoft
                          : row.kind === 'del'
                            ? palette.roseSoft
                            : row.kind === 'hunk'
                              ? palette.accentSoft
                              : 'transparent';
                      const textColor =
                        row.kind === 'add'
                          ? palette.emerald
                          : row.kind === 'del'
                            ? palette.rose
                            : row.kind === 'hunk'
                              ? palette.accentTint
                              : row.kind === 'meta'
                                ? palette.inkMuted
                                : palette.inkPrimary;

                      return (
                        <View
                          key={idx}
                          style={[styles.diffLineRow, { backgroundColor: rowBg }]}
                        >
                          <View
                            style={[
                              styles.gutterGroup,
                              { borderRightColor: palette.hairline }
                            ]}
                          >
                            <Text
                              style={[
                                styles.gutterCell,
                                {
                                  color: palette.inkMuted,
                                  fontFamily: STUDIO_METRICS.monoFont,
                                  fontSize: codeFontSize - 1,
                                  lineHeight: codeLineHeight
                                }
                              ]}
                            >
                              {row.oldLineNo}
                            </Text>
                            <Text
                              style={[
                                styles.gutterCell,
                                {
                                  color: palette.inkMuted,
                                  fontFamily: STUDIO_METRICS.monoFont,
                                  fontSize: codeFontSize - 1,
                                  lineHeight: codeLineHeight
                                }
                              ]}
                            >
                              {row.newLineNo}
                            </Text>
                          </View>

                          <Text
                            selectable
                            style={[
                              styles.diffCodeText,
                              {
                                color: textColor,
                                fontFamily: STUDIO_METRICS.monoFont,
                                fontSize: codeFontSize,
                                lineHeight: codeLineHeight
                              }
                            ]}
                          >
                            {row.text || ' '}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </ScrollView>
              </ScrollView>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject
  },
  sheet: {
    maxHeight: '86%',
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginTop: STUDIO_SPACING.md
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  headerTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    minWidth: 0
  },
  headerTitle: {
    fontSize: 15.5,
    fontWeight: '600',
    flexShrink: 1
  },
  headerStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  statAdd: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  statDel: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  copyPatchBtn: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  copyPatchText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  closeBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pillsContainer: {
    paddingBottom: STUDIO_SPACING.md
  },
  pillsScrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.md
  },
  filePill: {
    height: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  filePillName: {
    fontSize: 12.5,
    fontWeight: '600',
    maxWidth: 168
  },
  filePillAdd: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  filePillDel: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  filePathBar: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.md,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  fullPathText: {
    fontSize: 12
  },
  diffVerticalScroll: {
    maxHeight: 460
  },
  diffVerticalContent: {
    paddingVertical: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.section
  },
  diffHorizontalContent: {
    minWidth: '100%'
  },
  diffTable: {
    minWidth: '100%'
  },
  diffLineRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    minWidth: '100%'
  },
  gutterGroup: {
    flexDirection: 'row',
    borderRightWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.sm,
    gap: STUDIO_SPACING.xs
  },
  gutterCell: {
    minWidth: 28,
    textAlign: 'right',
    fontVariant: ['tabular-nums']
  },
  diffCodeText: {
    paddingHorizontal: STUDIO_SPACING.lg
  },
  emptyBox: {
    paddingVertical: STUDIO_SPACING.section,
    paddingHorizontal: STUDIO_SPACING.xl,
    alignItems: 'center'
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center'
  }
});
