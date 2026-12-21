import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import type { MarkdownCodeBlockNode } from '../../utils/markdown-ast';
import { copyTextToClipboard, triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  detectSyntaxLanguage,
  formatSyntaxLanguageLabel,
  tokenizeCodeLines
} from '../../utils/syntax-highlight';
import { CanvasSparkleIcon, CheckIcon, CopyIcon, ExpandIcon } from '../MobileIcons';
import { markdownStyles as styles, type ExpandedCodeModalState } from './markdown-styles';

export interface MarkdownCodeCardProps {
  node: MarkdownCodeBlockNode;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onExpand: (state: ExpandedCodeModalState) => void;
}

function MarkdownCodeCardInner({
  node,
  palette,
  typography,
  t,
  hapticsEnabled,
  onExpand
}: MarkdownCodeCardProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMermaid = node.language.trim().toLowerCase() === 'mermaid';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const languageLabel = useMemo(
    () => formatSyntaxLanguageLabel(node.language),
    [node.language]
  );

  const tokenLines = useMemo(() => {
    const detected = detectSyntaxLanguage(node.language);
    return tokenizeCodeLines(node.code, detected);
  }, [node.code, node.language]);

  const handleCopy = () => {
    triggerSelectionHaptic(hapticsEnabled);
    void copyTextToClipboard(node.code).then((ok) => {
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

  const handleExpand = (initialView: 'code' | 'mermaid') => {
    triggerSelectionHaptic(hapticsEnabled);
    onExpand({
      languageLabel,
      languageRaw: node.language,
      code: node.code,
      lineCount: node.lineCount,
      initialView
    });
  };

  return (
    <View
      style={[
        styles.codeBlock,
        {
          backgroundColor: palette.codeSurface,
          borderColor: palette.hairline,
          borderTopColor: palette.specularTopEdge
        }
      ]}
    >
      <View style={[styles.codeHeader, { borderBottomColor: palette.hairline }]}>
        <View style={styles.codeHeaderLeft}>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.codeLangLabel,
              {
                color: palette.inkSecondary,
                fontFamily: STUDIO_METRICS.monoFont
              }
            ]}
          >
            {languageLabel}
          </Text>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.codeMetaDot, { color: palette.inkMuted }]}
          >
            ·
          </Text>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.codeLineCount, { color: palette.inkMuted }]}
          >
            {t.codeBlockLines(node.lineCount)}
          </Text>
        </View>

        <View style={styles.codeHeaderActions}>
          {isMermaid ? (
            <Pressable
              onPress={() => handleExpand('mermaid')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t.artifactDiagramLabel}
              style={({ pressed }) => [
                styles.codeActionBtn,
                pressed ? { backgroundColor: palette.pressed } : null
              ]}
            >
              <CanvasSparkleIcon size={13} color={palette.accentTint} />
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.codeActionLabel, { color: palette.accentTint }]}
              >
                {t.artifactLivePreviewLabel}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={handleCopy}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={copied ? t.copied : t.copyCode}
            style={({ pressed }) => [
              styles.codeActionBtn,
              pressed ? { backgroundColor: palette.pressed } : null
            ]}
          >
            {copied ? (
              <CheckIcon size={13} color={palette.emerald} />
            ) : (
              <CopyIcon size={13} color={palette.inkSecondary} />
            )}
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.codeActionLabel,
                { color: copied ? palette.emerald : palette.inkSecondary }
              ]}
            >
              {copied ? t.copied : t.copyCode}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => handleExpand(isMermaid ? 'mermaid' : 'code')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t.codeBlockExpand}
            style={({ pressed }) => [
              styles.codeIconBtn,
              pressed ? { backgroundColor: palette.pressed } : null
            ]}
          >
            <ExpandIcon size={13} color={palette.inkSecondary} />
          </Pressable>
        </View>
      </View>

      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.codeBodyScroll}
      >
        <View style={styles.codeLinesCol}>
          {tokenLines.map((lineTokens, lineIdx) => (
            <Text
              key={lineIdx}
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
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

export const MarkdownCodeCard = React.memo(MarkdownCodeCardInner);
