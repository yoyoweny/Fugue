import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import type { MobileArtifactItem } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic } from '../utils/native-bridge';
import { tokenizeCodeLines } from '../utils/syntax-highlight';
import {
  CanvasSparkleIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ShareIcon
} from './MobileIcons';

export interface MobileArtifactModalProps {
  visible: boolean;
  artifact: MobileArtifactItem | null;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

function buildStandaloneCanvasHtml(artifact: MobileArtifactItem, palette: StudioPalette): string {
  if (artifact.language === 'html') {
    return artifact.code;
  }
  const bg = palette.canvas;
  const fg = palette.inkPrimary;

  if (artifact.language === 'svg') {
    return `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=3" />
  <style>
    html, body {
      margin: 0; padding: 16px; min-height: 100vh;
      background: ${bg}; color: ${fg};
      display: flex; align-items: center; justify-content: center;
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
    svg { max-width: 100%; height: auto; }
  </style>
</head>
<body>${artifact.code}</body>
</html>`;
  }

  const escapedMermaid = artifact.code
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const mermaidTheme = palette.isDark ? 'dark' : 'neutral';

  return `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=3" />
  <style>
    html, body {
      margin: 0; padding: 16px; background: ${bg}; color: ${fg};
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .mermaid { display: flex; justify-content: center; }
  </style>
  <script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>
  <script>
    document.addEventListener('DOMContentLoaded', function () {
      if (window.mermaid) {
        window.mermaid.initialize({ startOnLoad: true, theme: '${mermaidTheme}' });
      }
    });
  </script>
</head>
<body>
  <pre class="mermaid">${escapedMermaid}</pre>
</body>
</html>`;
}

export function MobileArtifactModal({
  visible,
  artifact,
  palette,
  t,
  hapticsEnabled,
  onClose
}: MobileArtifactModalProps) {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (visible) {
      setMode('preview');
      setCopied(false);
    }
  }, [visible, artifact?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const htmlSource = useMemo(() => {
    if (!artifact) return '';
    return buildStandaloneCanvasHtml(artifact, palette);
  }, [artifact, palette]);

  const sourceTokenLines = useMemo(() => {
    if (!artifact || mode !== 'source') return [];
    const syntaxHint = artifact.language === 'mermaid' ? 'plain' : 'html';
    return tokenizeCodeLines(artifact.code, syntaxHint);
  }, [artifact, mode]);

  if (!artifact) {
    return null;
  }

  const handleCopy = () => {
    triggerSelectionHaptic(hapticsEnabled);
    void copyTextToClipboard(artifact.code).then((ok) => {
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

  const handleShare = () => {
    triggerSelectionHaptic(hapticsEnabled);
    void Share.share({
      title: artifact.title,
      message: artifact.code
    }).catch(() => undefined);
  };

  return (
    <Modal
      visible={visible}
      statusBarTranslucent={true}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={[styles.modalRoot, { backgroundColor: palette.canvas }]}>
        <View
          style={[
            styles.topBar,
            {
              backgroundColor: palette.rail,
              borderBottomColor: palette.hairline,
              paddingTop: Math.max(STUDIO_SPACING.md, insets.top + STUDIO_SPACING.sm)
            }
          ]}
        >
          {/* Row 1: Single-line Title + Copy / Share / Close Icon Buttons */}
          <View style={styles.topHeaderRow}>
            <View style={styles.titleRow}>
              <CanvasSparkleIcon size={16} color={palette.inkPrimary} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.title, { color: palette.inkPrimary }]}
              >
                {artifact.title}
              </Text>
            </View>

            <View style={styles.controlsGroup}>
              {/* Silent Native Clipboard Copy */}
              <Pressable
                onPress={handleCopy}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={copied ? t.copied : t.copyCode}
                style={({ pressed }) => [
                  styles.iconActionBtn,
                  {
                    backgroundColor: pressed ? palette.field : palette.elevated,
                    borderColor: palette.hairline
                  }
                ]}
              >
                {copied ? (
                  <CheckIcon size={15} color={palette.emerald} />
                ) : (
                  <CopyIcon size={15} color={palette.inkPrimary} />
                )}
              </Pressable>

              {/* Explicit System Share */}
              <Pressable
                onPress={handleShare}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t.turnShare}
                style={({ pressed }) => [
                  styles.iconActionBtn,
                  {
                    backgroundColor: pressed ? palette.field : palette.elevated,
                    borderColor: palette.hairline
                  }
                ]}
              >
                <ShareIcon size={15} color={palette.inkPrimary} />
              </Pressable>

              {/* Close */}
              <Pressable
                onPress={onClose}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                style={({ pressed }) => [
                  styles.closeBtn,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                <CloseIcon size={19} color={palette.inkPrimary} />
              </Pressable>
            </View>
          </View>

          {/* Row 2: Full-Width Preview | Source Segmented Control */}
          <View style={[styles.segmented, { backgroundColor: palette.elevated }]}>
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                setMode('preview');
              }}
              hitSlop={4}
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'preview' }}
              style={[
                styles.segItem,
                mode === 'preview' ? { backgroundColor: palette.field } : null
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.segLabel,
                  { color: mode === 'preview' ? palette.inkPrimary : palette.inkSecondary }
                ]}
              >
                {t.artifactPreviewTab}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                setMode('source');
              }}
              hitSlop={4}
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'source' }}
              style={[
                styles.segItem,
                mode === 'source' ? { backgroundColor: palette.field } : null
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.segLabel,
                  { color: mode === 'source' ? palette.inkPrimary : palette.inkSecondary }
                ]}
              >
                {t.artifactSourceTab}
              </Text>
            </Pressable>
          </View>
        </View>

        {mode === 'preview' ? (
          <View style={[styles.previewWrap, { paddingBottom: insets.bottom }]}>
            <WebView
              originWhitelist={['*']}
              source={{ html: htmlSource }}
              style={[styles.webview, { backgroundColor: palette.canvas }]}
              javaScriptEnabled
              domStorageEnabled
            />
          </View>
        ) : (
          <ScrollView
            style={[styles.sourceScroll, { backgroundColor: palette.codeSurface }]}
            contentContainerStyle={[
              styles.sourceVerticalContent,
              { paddingBottom: Math.max(STUDIO_SPACING.lg, insets.bottom) }
            ]}
          >
            <ScrollView
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator
              contentContainerStyle={styles.sourceHorizontalContent}
            >
              <View>
                {sourceTokenLines.map((lineTokens, idx) => (
                  <View key={idx} style={styles.sourceLineRow}>
                    <Text
                      style={[
                        styles.sourceLineNo,
                        {
                          color: palette.inkMuted,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
                    >
                      {idx + 1}
                    </Text>
                    <Text
                      selectable
                      style={[
                        styles.sourceCode,
                        {
                          color: palette.inkPrimary,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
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
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1
  },
  topBar: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.md
  },
  topHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    flex: 1,
    minWidth: 0
  },
  title: {
    fontSize: 14.5,
    fontWeight: '600',
    flexShrink: 1
  },
  controlsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  segmented: {
    width: '100%',
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusSm,
    padding: STUDIO_SPACING.xs
  },
  segItem: {
    flex: 1,
    paddingHorizontal: STUDIO_SPACING.md,
    height: 32,
    borderRadius: STUDIO_METRICS.radiusXs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segLabel: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  iconActionBtn: {
    width: 36,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  previewWrap: {
    flex: 1
  },
  webview: {
    flex: 1
  },
  sourceScroll: {
    flex: 1
  },
  sourceVerticalContent: {
    paddingVertical: STUDIO_SPACING.xl
  },
  sourceHorizontalContent: {
    paddingHorizontal: STUDIO_SPACING.xl
  },
  sourceLineRow: {
    flexDirection: 'row',
    alignItems: 'flex-start'
  },
  sourceLineNo: {
    minWidth: 36,
    paddingRight: STUDIO_SPACING.lg,
    textAlign: 'right',
    fontSize: 12,
    lineHeight: 19,
    fontVariant: ['tabular-nums']
  },
  sourceCode: {
    fontSize: 12.5,
    lineHeight: 19
  }
});
