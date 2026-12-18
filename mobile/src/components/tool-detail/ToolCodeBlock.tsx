import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  type StudioPalette
} from '../../theme/monochrome-studio';
import type { SyntaxToken } from '../../utils/syntax-highlight';
import { CheckIcon, CopyIcon } from '../MobileIcons';
import { toolDetailStyles as styles } from './tool-detail-styles';

export interface ToolDetailCodeSectionProps {
  label: string;
  copied: boolean;
  t: MobileStrings;
  palette: StudioPalette;
  codeFontSize: number;
  codeLineHeight: number;
  tokenLines?: SyntaxToken[][];
  diffLines?: string[];
  plainText?: string;
  isFailed?: boolean;
  onCopy: () => void;
}

export function ToolDetailCodeSection({
  label,
  copied,
  t,
  palette,
  codeFontSize,
  codeLineHeight,
  tokenLines,
  diffLines,
  plainText,
  isFailed,
  onCopy
}: ToolDetailCodeSectionProps) {
  return (
    <View style={styles.sectionBlock}>
      <View style={styles.sectionHeader}>
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.sectionLabel, { color: palette.inkSecondary }]}
        >
          {label}
        </Text>

        <Pressable
          onPress={onCopy}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={copied ? t.copied : t.copyCode}
          style={({ pressed }) => [
            styles.copyBtn,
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
              styles.copyLabel,
              { color: copied ? palette.emerald : palette.inkSecondary }
            ]}
          >
            {copied ? t.copied : t.copyCode}
          </Text>
        </Pressable>
      </View>

      <View
        style={[
          styles.codeSurface,
          { backgroundColor: palette.codeSurface, borderColor: palette.hairline }
        ]}
      >
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.codeScrollContent}
        >
          {tokenLines ? (
            <View>
              {tokenLines.map((tokens, lineIdx) => (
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
                          style={{ color: resolveSyntaxTokenColor(palette, tok.type) }}
                        >
                          {tok.text}
                        </Text>
                      ))}
                </Text>
              ))}
            </View>
          ) : diffLines ? (
            <View>
              {diffLines.map((line, idx) => {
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
                color: isFailed ? palette.rose : palette.inkPrimary
              }}
            >
              {plainText ?? ''}
            </Text>
          )}
        </ScrollView>
      </View>
    </View>
  );
}
