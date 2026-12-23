import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import type { MobileArtifactItem } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic } from '../../utils/native-bridge';
import { tokenizeCodeLines } from '../../utils/syntax-highlight';
import {
  CanvasSparkleIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ShareIcon
} from '../MobileIcons';
import {
  artifactModalStyles as styles,
  buildStandaloneCanvasHtml
} from './artifact-html';

export interface ArtifactPreviewContentProps {
  visible?: boolean;
  embedded?: boolean;
  artifact: MobileArtifactItem | null;
  artifacts?: readonly MobileArtifactItem[];
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onSelectArtifact?: (artifact: MobileArtifactItem) => void;
  onClose?: () => void;
}

/**
 * Shared HTML/SVG/Mermaid Canvas preview & syntax-highlighted source viewer,
 * reused by Phone `MobileArtifactModal` and iPad/Mac `RightWorkbenchPanel`.
 */
export function ArtifactPreviewContent({
  visible = true,
  embedded = false,
  artifact,
  artifacts = [],
  palette,
  t,
  hapticsEnabled,
  onSelectArtifact,
  onClose
}: ArtifactPreviewContentProps) {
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
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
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
    if (!embedded) return null;
    return (
      <View style={extraStyles.emptyCentered}>
        <View style={[extraStyles.emptyIconBox, { backgroundColor: palette.field }]}>
          <CanvasSparkleIcon size={20} color={palette.inkMuted} />
        </View>
        <Text style={[extraStyles.emptyTitle, { color: palette.inkPrimary }]}>
          {t.workbenchEmptyCanvasTitle}
        </Text>
        <Text style={[extraStyles.emptyBody, { color: palette.inkSecondary }]}>
          {t.workbenchEmptyCanvasBody}
        </Text>
      </View>
    );
  }

  const handleCopy = () => {
    triggerSelectionHaptic(hapticsEnabled);
    void copyTextToClipboard(artifact.code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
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
    <View style={[styles.modalRoot, { backgroundColor: embedded ? palette.settingsBg : palette.canvas }]}>
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: embedded ? palette.settingsBg : palette.rail,
            borderBottomColor: palette.hairline,
            paddingTop: embedded
              ? STUDIO_SPACING.md
              : Math.max(STUDIO_SPACING.md, insets.top + STUDIO_SPACING.sm)
          }
        ]}
      >
        {embedded && artifacts.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={extraStyles.switcherRow}
          >
            {artifacts.map((item) => {
              const selected = item.id === artifact.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    onSelectArtifact?.(item);
                  }}
                  style={[
                    extraStyles.switcherPill,
                    {
                      backgroundColor: selected ? palette.accentSoft : palette.field,
                      borderColor: selected ? palette.accentTint : palette.hairline
                    }
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[
                      extraStyles.switcherText,
                      { color: selected ? palette.accentTint : palette.inkSecondary }
                    ]}
                  >
                    {item.title}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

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

            {!embedded && onClose ? (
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
            ) : null}
          </View>
        </View>

        <View style={[styles.segmented, { backgroundColor: palette.elevated }]}>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              setMode('preview');
            }}
            hitSlop={4}
            accessibilityRole="tab"
            accessibilityState={{ selected: mode === 'preview' }}
            style={[styles.segItem, mode === 'preview' ? { backgroundColor: palette.field } : null]}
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
            style={[styles.segItem, mode === 'source' ? { backgroundColor: palette.field } : null]}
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
        <View style={[styles.previewWrap, { paddingBottom: embedded ? 0 : insets.bottom }]}>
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
            { paddingBottom: embedded ? STUDIO_SPACING.xl : Math.max(STUDIO_SPACING.lg, insets.bottom) }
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
                      { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
                    ]}
                  >
                    {idx + 1}
                  </Text>
                  <Text
                    selectable
                    style={[
                      styles.sourceCode,
                      { color: palette.inkPrimary, fontFamily: STUDIO_METRICS.monoFont }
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
  );
}

const extraStyles = StyleSheet.create({
  emptyCentered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xxl,
    gap: STUDIO_SPACING.sm
  },
  emptyIconBox: {
    width: 44,
    height: 44,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: STUDIO_SPACING.xs
  },
  emptyTitle: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
  emptyBody: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  switcherRow: { gap: STUDIO_SPACING.sm, paddingBottom: STUDIO_SPACING.xs },
  switcherPill: {
    height: 30,
    maxWidth: 180,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    justifyContent: 'center'
  },
  switcherText: { fontSize: 12, fontWeight: '600' }
});
