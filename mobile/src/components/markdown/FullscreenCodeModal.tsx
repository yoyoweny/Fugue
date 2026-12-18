import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from '../AndroidSafeModal';
import { WebView } from 'react-native-webview';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic } from '../../utils/native-bridge';
import { detectSyntaxLanguage, tokenizeCodeLines } from '../../utils/syntax-highlight';
import { CheckIcon, CloseIcon, CopyIcon } from '../MobileIcons';
import {
  buildMermaidStandaloneHtml,
  markdownStyles as styles,
  type ExpandedCodeModalState
} from './markdown-styles';

export interface FullscreenCodeModalProps {
  modalState: ExpandedCodeModalState | null;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

/**
 * Fullscreen Code & Mermaid Diagram Preview Modal (`statusBarTranslucent={true}`,
 * strictly single-layer safe area via `useSafeAreaInsets` — never wrapped in `<SafeAreaView>`).
 */
export function FullscreenCodeModal({
  modalState,
  palette,
  typography,
  t,
  hapticsEnabled,
  onClose
}: FullscreenCodeModalProps) {
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<'code' | 'mermaid'>('code');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isMermaid = modalState?.languageRaw.trim().toLowerCase() === 'mermaid';

  useEffect(() => {
    setCopied(false);
    setViewMode(
      modalState?.languageRaw.trim().toLowerCase() === 'mermaid'
        ? (modalState.initialView ?? 'mermaid')
        : 'code'
    );
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, [modalState]);

  const tokenLines = useMemo(() => {
    if (!modalState) return [];
    const detected = detectSyntaxLanguage(modalState.languageRaw);
    return tokenizeCodeLines(modalState.code, detected);
  }, [modalState]);

  const mermaidHtml = useMemo(() => {
    if (!modalState || !isMermaid) return '';
    return buildMermaidStandaloneHtml(modalState.code, palette);
  }, [modalState, isMermaid, palette]);

  if (!modalState) {
    return null;
  }

  const handleCopy = () => {
    triggerSelectionHaptic(hapticsEnabled);
    void copyTextToClipboard(modalState.code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1500);
    });
  };

  return (
    <AndroidSafeModal
      visible
      statusBarTranslucent={true}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={[styles.modalRoot, { backgroundColor: palette.codeSurface }]}>
        <View
          style={[
            styles.fullscreenTopBar,
            {
              backgroundColor: palette.rail,
              borderBottomColor: palette.hairline,
              paddingTop: Math.max(STUDIO_SPACING.md, insets.top + STUDIO_SPACING.sm)
            }
          ]}
        >
          <View style={styles.fullscreenTopRow}>
            <View style={styles.fullscreenTitleGroup}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.fullscreenLang,
                  {
                    color: palette.inkPrimary,
                    fontFamily: STUDIO_METRICS.monoFont
                  }
                ]}
              >
                {modalState.languageLabel}
              </Text>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.codeLineCount, { color: palette.inkMuted }]}
              >
                {t.codeBlockLines(modalState.lineCount)}
              </Text>
            </View>

            <View style={styles.fullscreenActions}>
              <Pressable
                onPress={handleCopy}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={copied ? t.copied : t.copyCode}
                style={[
                  styles.fullscreenCopyBtn,
                  {
                    backgroundColor: palette.elevated,
                    borderColor: palette.hairline
                  }
                ]}
              >
                {copied ? (
                  <CheckIcon size={14} color={palette.emerald} />
                ) : (
                  <CopyIcon size={14} color={palette.inkPrimary} />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.fullscreenCopyText,
                    { color: copied ? palette.emerald : palette.inkPrimary }
                  ]}
                >
                  {copied ? t.copied : t.copyCode}
                </Text>
              </Pressable>

              <Pressable
                onPress={onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                style={styles.fullscreenCloseBtn}
              >
                <CloseIcon size={19} color={palette.inkPrimary} />
              </Pressable>
            </View>
          </View>

          {isMermaid ? (
            <View style={[styles.mermaidSegmented, { backgroundColor: palette.elevated }]}>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setViewMode('mermaid');
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: viewMode === 'mermaid' }}
                style={[
                  styles.mermaidSegItem,
                  viewMode === 'mermaid' ? { backgroundColor: palette.field } : null
                ]}
              >
                <Text
                  style={[
                    styles.mermaidSegLabel,
                    {
                      color:
                        viewMode === 'mermaid' ? palette.inkPrimary : palette.inkSecondary
                    }
                  ]}
                >
                  {t.artifactPreviewTab}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setViewMode('code');
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: viewMode === 'code' }}
                style={[
                  styles.mermaidSegItem,
                  viewMode === 'code' ? { backgroundColor: palette.field } : null
                ]}
              >
                <Text
                  style={[
                    styles.mermaidSegLabel,
                    {
                      color:
                        viewMode === 'code' ? palette.inkPrimary : palette.inkSecondary
                    }
                  ]}
                >
                  {t.artifactSourceTab}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {isMermaid && viewMode === 'mermaid' ? (
          <View style={{ flex: 1, paddingBottom: insets.bottom }}>
            <WebView
              originWhitelist={['*']}
              source={{ html: mermaidHtml }}
              style={{ flex: 1, backgroundColor: palette.canvas }}
              javaScriptEnabled
              domStorageEnabled
            />
          </View>
        ) : (
          <ScrollView
            style={styles.fullscreenVerticalScroll}
            contentContainerStyle={[
              styles.fullscreenVerticalContent,
              { paddingBottom: Math.max(STUDIO_SPACING.xl, insets.bottom) }
            ]}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator
              contentContainerStyle={styles.fullscreenHorizontalContent}
            >
              <View style={styles.fullscreenCodeTable}>
                {tokenLines.map((lineTokens, idx) => (
                  <View key={idx} style={styles.fullscreenCodeRow}>
                    <Text
                      style={[
                        styles.fullscreenLineNo,
                        {
                          color: palette.inkMuted,
                          fontFamily: STUDIO_METRICS.monoFont,
                          fontSize: typography.codeSize,
                          lineHeight: typography.codeLineHeight
                        }
                      ]}
                    >
                      {idx + 1}
                    </Text>
                    <Text
                      selectable
                      style={{
                        fontFamily: STUDIO_METRICS.monoFont,
                        fontSize: typography.codeSize,
                        lineHeight: typography.codeLineHeight,
                        color: palette.inkPrimary
                      }}
                    >
                      {lineTokens.length === 0
                        ? ' '
                        : lineTokens.map((tok, tokIdx) => (
                            <Text
                              key={tokIdx}
                              style={{ color: resolveSyntaxTokenColor(palette, tok.type) }}
                            >
                              {tok.text}
                            </Text>
                          ))}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          </ScrollView>
        )}
      </View>
    </AndroidSafeModal>
  );
}
