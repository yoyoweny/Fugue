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
import type { PersistedToolStep } from '../core';
import { translateToolActionVerb, type MobileStrings } from '../i18n/mobile-i18n';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic } from '../utils/native-bridge';
import { tokenizeCodeLines } from '../utils/syntax-highlight';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ShieldAlertIcon,
  TerminalIcon
} from './MobileIcons';

export interface ToolDetailSheetProps {
  visible: boolean;
  step: PersistedToolStep | null;
  palette: StudioPalette;
  typography?: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

function formatDurationBadge(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return null;
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1000).toFixed(2)}s`;
}

export function ToolDetailSheet({
  visible,
  step,
  palette,
  typography,
  t,
  hapticsEnabled,
  onClose
}: ToolDetailSheetProps) {
  const insets = useSafeAreaInsets();
  const safeBottomPadding = Math.max(20, insets.bottom + 12);
  const [copiedTarget, setCopiedTarget] = useState<'args' | 'output' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopiedTarget(null);
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, [step, visible]);

  const formattedArgs = useMemo(() => {
    if (!step) return '{}';
    try {
      return JSON.stringify(step.args ?? {}, null, 2);
    } catch {
      return String(step.args ?? '');
    }
  }, [step]);

  const argsTokenLines = useMemo(
    () => tokenizeCodeLines(formattedArgs, 'json'),
    [formattedArgs]
  );

  const outputText = useMemo(() => {
    if (!step) return '';
    return step.outputPreview || step.diffPreview || '';
  }, [step]);

  const isDiffOutput = Boolean(step && !step.outputPreview && step.diffPreview);

  if (!step) {
    return null;
  }

  const actionVerb = translateToolActionVerb(step.toolName, t);
  const durationLabel = formatDurationBadge(step.durationMs);
  const codeFontSize = typography?.codeSize ?? 12.5;
  const codeLineHeight = typography?.codeLineHeight ?? 19;

  const handleCopy = (kind: 'args' | 'output', content: string) => {
    triggerSelectionHaptic(hapticsEnabled);
    void copyTextToClipboard(content).then((ok) => {
      if (!ok) return;
      setCopiedTarget(kind);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedTarget(null);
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

          {/* Header: Human Action Verb + Status + Duration + Close */}
          <View style={styles.headerRow}>
            <View style={styles.headerMain}>
              <View style={styles.titleLine}>
                <TerminalIcon size={17} color={palette.inkPrimary} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.titleText, { color: palette.inkPrimary }]}
                >
                  {actionVerb}
                </Text>

                {step.status === 'completed' ? (
                  <CheckIcon size={15} color={palette.emerald} />
                ) : step.status === 'failed' ? (
                  <ShieldAlertIcon size={15} color={palette.rose} />
                ) : (
                  <View
                    style={[styles.runningDot, { backgroundColor: palette.emerald }]}
                  />
                )}

                {durationLabel ? (
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.durationText, { color: palette.inkMuted }]}
                  >
                    {durationLabel}
                  </Text>
                ) : null}
              </View>

              <Text
                numberOfLines={1}
                selectable
                style={[
                  styles.rawToolMeta,
                  {
                    color: palette.inkSecondary,
                    fontFamily: STUDIO_METRICS.monoFont
                  }
                ]}
              >
                {step.filePath ? `${step.toolName} · ${step.filePath}` : step.toolName}
              </Text>
            </View>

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

          <View style={[styles.divider, { backgroundColor: palette.hairline }]} />

          <ScrollView
            style={styles.bodyScroll}
            contentContainerStyle={[
              styles.bodyContent,
              { paddingBottom: safeBottomPadding }
            ]}
            showsVerticalScrollIndicator={false}
          >
            {/* Section 1: Formatted JSON Arguments */}
            <View style={styles.sectionBlock}>
              <View style={styles.sectionHeader}>
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.sectionLabel, { color: palette.inkSecondary }]}
                >
                  {t.toolDetailInputLabel}
                </Text>

                <Pressable
                  onPress={() => handleCopy('args', formattedArgs)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={copiedTarget === 'args' ? t.copied : t.copyCode}
                  style={({ pressed }) => [
                    styles.copyBtn,
                    pressed ? { backgroundColor: palette.pressed } : null
                  ]}
                >
                  {copiedTarget === 'args' ? (
                    <CheckIcon size={13} color={palette.emerald} />
                  ) : (
                    <CopyIcon size={13} color={palette.inkSecondary} />
                  )}
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[
                      styles.copyLabel,
                      {
                        color:
                          copiedTarget === 'args'
                            ? palette.emerald
                            : palette.inkSecondary
                      }
                    ]}
                  >
                    {copiedTarget === 'args' ? t.copied : t.copyCode}
                  </Text>
                </Pressable>
              </View>

              <View
                style={[
                  styles.codeSurface,
                  {
                    backgroundColor: palette.codeSurface,
                    borderColor: palette.hairline
                  }
                ]}
              >
                <ScrollView
                  horizontal
                  nestedScrollEnabled
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.codeScrollContent}
                >
                  <View>
                    {argsTokenLines.map((tokens, lineIdx) => (
                      <Text
                        key={lineIdx}
                        selectable
                        style={{
                          fontFamily: STUDIO_METRICS.monoFont,
                          fontSize: codeFontSize,
                          lineHeight: codeLineHeight,
                          color: palette.inkPrimary
                        }}
                      >
                        {tokens.length === 0
                          ? ' '
                          : tokens.map((tok, tokIdx) => (
                              <Text
                                key={tokIdx}
                                style={{
                                  color: resolveSyntaxTokenColor(palette, tok.type)
                                }}
                              >
                                {tok.text}
                              </Text>
                            ))}
                      </Text>
                    ))}
                  </View>
                </ScrollView>
              </View>
            </View>

            {/* Section 2: Execution Output / Diff Preview */}
            {outputText ? (
              <View style={styles.sectionBlock}>
                <View style={styles.sectionHeader}>
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.sectionLabel, { color: palette.inkSecondary }]}
                  >
                    {t.toolDetailOutputLabel}
                  </Text>

                  <Pressable
                    onPress={() => handleCopy('output', outputText)}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={copiedTarget === 'output' ? t.copied : t.copyCode}
                    style={({ pressed }) => [
                      styles.copyBtn,
                      pressed ? { backgroundColor: palette.pressed } : null
                    ]}
                  >
                    {copiedTarget === 'output' ? (
                      <CheckIcon size={13} color={palette.emerald} />
                    ) : (
                      <CopyIcon size={13} color={palette.inkSecondary} />
                    )}
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[
                        styles.copyLabel,
                        {
                          color:
                            copiedTarget === 'output'
                              ? palette.emerald
                              : palette.inkSecondary
                        }
                      ]}
                    >
                      {copiedTarget === 'output' ? t.copied : t.copyCode}
                    </Text>
                  </Pressable>
                </View>

                <View
                  style={[
                    styles.codeSurface,
                    {
                      backgroundColor: palette.codeSurface,
                      borderColor: palette.hairline
                    }
                  ]}
                >
                  <ScrollView
                    horizontal
                    nestedScrollEnabled
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.codeScrollContent}
                  >
                    {isDiffOutput ? (
                      <View>
                        {outputText.split('\n').map((line, idx) => {
                          const isAdd = line.startsWith('+') && !line.startsWith('+++');
                          const isDel = line.startsWith('-') && !line.startsWith('---');
                          return (
                            <Text
                              key={idx}
                              selectable
                              style={{
                                fontFamily: STUDIO_METRICS.monoFont,
                                fontSize: codeFontSize,
                                lineHeight: codeLineHeight,
                                color: isAdd
                                  ? palette.emerald
                                  : isDel
                                    ? palette.rose
                                    : palette.inkPrimary,
                                backgroundColor: isAdd
                                  ? palette.emeraldSoft
                                  : isDel
                                    ? palette.roseSoft
                                    : 'transparent'
                              }}
                            >
                              {line || ' '}
                            </Text>
                          );
                        })}
                      </View>
                    ) : (
                      <Text
                        selectable
                        style={{
                          fontFamily: STUDIO_METRICS.monoFont,
                          fontSize: codeFontSize,
                          lineHeight: codeLineHeight,
                          color:
                            step.status === 'failed'
                              ? palette.rose
                              : palette.inkPrimary
                        }}
                      >
                        {outputText}
                      </Text>
                    )}
                  </ScrollView>
                </View>
              </View>
            ) : null}
          </ScrollView>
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
    maxHeight: '84%',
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
    paddingBottom: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  headerMain: {
    flex: 1,
    gap: STUDIO_SPACING.xs,
    minWidth: 0
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  titleText: {
    fontSize: 16,
    fontWeight: '600',
    flexShrink: 1
  },
  runningDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  durationText: {
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  rawToolMeta: {
    fontSize: 12
  },
  closeBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center'
  },
  divider: {
    height: STUDIO_METRICS.hairlineWidth
  },
  bodyScroll: {
    paddingHorizontal: STUDIO_SPACING.xl
  },
  bodyContent: {
    paddingVertical: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xl
  },
  sectionBlock: {
    gap: STUDIO_SPACING.md
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  sectionLabel: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    paddingHorizontal: STUDIO_SPACING.md,
    height: 28,
    borderRadius: STUDIO_METRICS.radiusXs
  },
  copyLabel: {
    fontSize: 12,
    fontWeight: '500'
  },
  codeSurface: {
    borderRadius: 12,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  codeScrollContent: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg
  }
});
