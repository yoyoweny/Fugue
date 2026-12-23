import React from 'react';
import { Linking, Text } from 'react-native';
import {
  STUDIO_METRICS,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { prettifyLatexMath, type InlineSpan } from '../../utils/markdown-ast';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { markdownStyles as styles } from './markdown-styles';

export interface InlineSpanTextProps {
  spans: readonly InlineSpan[];
  keyPrefix: string;
  baseInk: string;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  hapticsEnabled: boolean;
}

/**
 * Extra safeguard ensuring numeric currency spans (e.g. `$10 - $20`) are never styled as KaTeX/math.
 * (`parseMarkdownAstCached` already rejects currency boundaries during tokenization.)
 */
const CURRENCY_RANGE_RE = /^\d+(?:[.,]\d+)*(?:\s*[-–~]\s*\$?\d+(?:[.,]\d+)*)?$/;

function openExternalUrl(rawUrl: string, hapticsEnabled: boolean): void {
  const trimmed = rawUrl.trim();
  if (!trimmed) return;
  triggerSelectionHaptic(hapticsEnabled);
  const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  void Linking.openURL(normalized).catch(() => undefined);
}

export function renderInlineSpanNodes(
  spans: readonly InlineSpan[],
  keyPrefix: string,
  baseInk: string,
  palette: StudioPalette,
  typography: StudioTypographyScale,
  hapticsEnabled: boolean
): React.ReactNode {
  return spans.map((span, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (span.type) {
      case 'text':
        return span.text;

      case 'bold':
        return (
          <Text key={key} style={[styles.boldText, { color: baseInk }]}>
            {renderInlineSpanNodes(
              span.children,
              key,
              baseInk,
              palette,
              typography,
              hapticsEnabled
            )}
          </Text>
        );

      case 'italic':
        return (
          <Text key={key} style={styles.italicText}>
            {renderInlineSpanNodes(
              span.children,
              key,
              baseInk,
              palette,
              typography,
              hapticsEnabled
            )}
          </Text>
        );

      case 'strikethrough':
        return (
          <Text key={key} style={[styles.strikeText, { color: palette.inkMuted }]}>
            {renderInlineSpanNodes(
              span.children,
              key,
              baseInk,
              palette,
              typography,
              hapticsEnabled
            )}
          </Text>
        );

      case 'code':
        return (
          <Text
            key={key}
            style={[
              styles.inlineCode,
              {
                backgroundColor: palette.inlineCodeBg,
                color: palette.inlineCodeInk,
                fontFamily: STUDIO_METRICS.monoFont,
                fontSize: typography.inlineCodeSize,
                lineHeight: typography.bodyLineHeight
              }
            ]}
          >
            {`\u00A0${span.text}\u00A0`}
          </Text>
        );

      case 'link':
        return (
          <Text
            key={key}
            onPress={() => openExternalUrl(span.url, hapticsEnabled)}
            style={[styles.linkText, { color: palette.accentTint }]}
          >
            {renderInlineSpanNodes(
              span.children,
              key,
              baseInk,
              palette,
              typography,
              hapticsEnabled
            )}
          </Text>
        );

      case 'math_inline': {
        if (CURRENCY_RANGE_RE.test(span.expression.trim())) {
          return `$${span.expression}$`;
        }
        return (
          <Text
            key={key}
            style={[
              styles.inlineMath,
              {
                backgroundColor: palette.inlineCodeBg,
                color: palette.inlineCodeInk,
                fontFamily: STUDIO_METRICS.monoFont,
                fontSize: typography.inlineCodeSize,
                lineHeight: typography.bodyLineHeight
              }
            ]}
          >
            {`\u00A0${span.text || prettifyLatexMath(span.expression)}\u00A0`}
          </Text>
        );
      }
    }
  });
}

function InlineSpanTextInner({
  spans,
  keyPrefix,
  baseInk,
  palette,
  typography,
  hapticsEnabled
}: InlineSpanTextProps) {
  return (
    <>
      {renderInlineSpanNodes(
        spans,
        keyPrefix,
        baseInk,
        palette,
        typography,
        hapticsEnabled
      )}
    </>
  );
}

export const InlineSpanText = React.memo(InlineSpanTextInner);
