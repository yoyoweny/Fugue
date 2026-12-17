import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileStrings } from '../i18n/mobile-i18n';
import {
  resolveSyntaxTokenColor,
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../theme/monochrome-studio';
import {
  flattenInlineSpans,
  parseMarkdownAst,
  prettifyLatexMath,
  type InlineSpan,
  type MarkdownBlockNode,
  type MarkdownCodeBlockNode,
  type MarkdownListItem,
  type MarkdownTableNode
} from '../utils/markdown-ast';
import { copyTextToClipboard, triggerSelectionHaptic } from '../utils/native-bridge';
import {
  detectSyntaxLanguage,
  formatSyntaxLanguageLabel,
  tokenizeCodeLines
} from '../utils/syntax-highlight';
import {
  CheckboxCheckedIcon,
  CheckboxUncheckedIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ExpandIcon
} from './MobileIcons';

export interface RichMarkdownProps {
  text: string;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  textColorOverride?: string;
}

interface ExpandedCodeModalState {
  languageLabel: string;
  languageRaw: string;
  code: string;
  lineCount: number;
}

function estimateVisualWidth(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // CJK ideographs & fullwidth forms take roughly 1.8x ASCII width
    units += code > 0x2e7f ? 1.8 : 1;
  }
  return units;
}

function computeTableColumnWidths(node: MarkdownTableNode, scaleFactor: number): number[] {
  const colCount = node.headers.length;
  const widths: number[] = [];

  for (let col = 0; col < colCount; col += 1) {
    const headerPlain = flattenInlineSpans(node.headers[col] ?? []);
    let maxUnits = Math.max(4, estimateVisualWidth(headerPlain));

    for (const row of node.rows) {
      const cellPlain = flattenInlineSpans(row[col] ?? []);
      const cellUnits = estimateVisualWidth(cellPlain);
      if (cellUnits > maxUnits) {
        maxUnits = cellUnits;
      }
    }

    const estimatedPt = Math.round((maxUnits * 8.4 + 24) * scaleFactor);
    widths.push(Math.max(80, Math.min(248, estimatedPt)));
  }

  return widths;
}

interface FencedCodeSurfaceProps {
  node: MarkdownCodeBlockNode;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onExpand: (state: ExpandedCodeModalState) => void;
}

function FencedCodeSurface({
  node,
  palette,
  typography,
  t,
  hapticsEnabled,
  onExpand
}: FencedCodeSurfaceProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const handleExpand = () => {
    triggerSelectionHaptic(hapticsEnabled);
    onExpand({
      languageLabel,
      languageRaw: node.language,
      code: node.code,
      lineCount: node.lineCount
    });
  };

  return (
    <View
      style={[
        styles.codeBlock,
        {
          backgroundColor: palette.codeSurface,
          borderColor: palette.hairline
        }
      ]}
    >
      <View
        style={[
          styles.codeHeader,
          {
            borderBottomColor: palette.hairline
          }
        ]}
      >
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
            onPress={handleExpand}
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

interface FullscreenCodeModalProps {
  modalState: ExpandedCodeModalState | null;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

function FullscreenCodeModal({
  modalState,
  palette,
  typography,
  t,
  hapticsEnabled,
  onClose
}: FullscreenCodeModalProps) {
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopied(false);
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
    <Modal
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
      </View>
    </Modal>
  );
}

export function RichMarkdown({
  text,
  palette,
  typography,
  t,
  hapticsEnabled,
  textColorOverride
}: RichMarkdownProps) {
  const [expandedCode, setExpandedCode] = useState<ExpandedCodeModalState | null>(null);

  const ast = useMemo(() => parseMarkdownAst(text), [text]);
  const baseInk = textColorOverride ?? palette.inkPrimary;

  const handleOpenLink = (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    triggerSelectionHaptic(hapticsEnabled);
    const normalized =
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
    void Linking.openURL(normalized).catch(() => undefined);
  };

  const renderInlineSpans = (spans: readonly InlineSpan[], keyPrefix: string): React.ReactNode => {
    return spans.map((span, idx) => {
      const key = `${keyPrefix}-${idx}`;
      switch (span.type) {
        case 'text':
          return span.text;

        case 'bold':
          return (
            <Text key={key} style={[styles.boldText, { color: baseInk }]}>
              {renderInlineSpans(span.children, key)}
            </Text>
          );

        case 'italic':
          return (
            <Text key={key} style={styles.italicText}>
              {renderInlineSpans(span.children, key)}
            </Text>
          );

        case 'strikethrough':
          return (
            <Text key={key} style={[styles.strikeText, { color: palette.inkMuted }]}>
              {renderInlineSpans(span.children, key)}
            </Text>
          );

        case 'code':
          return (
            <Text
              key={key}
              style={[
                styles.inlineCode,
                {
                  backgroundColor: palette.codeSurface,
                  color: palette.inkPrimary,
                  fontFamily: STUDIO_METRICS.monoFont,
                  fontSize: typography.inlineCodeSize
                }
              ]}
            >
              {` ${span.text} `}
            </Text>
          );

        case 'link':
          return (
            <Text
              key={key}
              onPress={() => handleOpenLink(span.url)}
              style={[styles.linkText, { color: palette.accentTint }]}
            >
              {renderInlineSpans(span.children, key)}
            </Text>
          );

        case 'math_inline':
          return (
            <Text
              key={key}
              style={[
                styles.inlineMath,
                {
                  backgroundColor: palette.codeSurface,
                  color: palette.inkPrimary,
                  fontFamily: STUDIO_METRICS.monoFont,
                  fontSize: typography.inlineCodeSize
                }
              ]}
            >
              {` ${span.text || prettifyLatexMath(span.expression)} `}
            </Text>
          );
      }
    });
  };

  const renderListItems = (
    items: readonly MarkdownListItem[],
    ordered: boolean,
    startNum: number,
    keyPrefix: string
  ): React.ReactNode => {
    return items.map((item, idx) => {
      const itemKey = `${keyPrefix}-li-${idx}`;
      const isTask = item.checked !== undefined;
      const isChecked = item.checked === true;

      return (
        <View key={itemKey} style={styles.listItemGroup}>
          <View style={styles.listItemRow}>
            <View style={styles.listMarkerBox}>
              {isTask ? (
                <View style={styles.checkboxAlign}>
                  {isChecked ? (
                    <CheckboxCheckedIcon size={16} color={palette.emerald} />
                  ) : (
                    <CheckboxUncheckedIcon size={16} color={palette.inkMuted} />
                  )}
                </View>
              ) : ordered ? (
                <Text
                  style={[
                    styles.orderedMarker,
                    {
                      color: palette.inkSecondary,
                      fontSize: typography.bodySize,
                      lineHeight: typography.bodyLineHeight
                    }
                  ]}
                >
                  {startNum + idx}.
                </Text>
              ) : (
                <View
                  style={[
                    styles.bulletDot,
                    item.depth === 1
                      ? { backgroundColor: palette.inkSecondary }
                      : item.depth === 2
                        ? {
                            borderWidth: 1.4,
                            borderColor: palette.inkSecondary,
                            backgroundColor: 'transparent'
                          }
                        : {
                            width: 4,
                            height: 4,
                            borderRadius: 1,
                            backgroundColor: palette.inkMuted
                          },
                    { marginTop: Math.round(typography.bodyLineHeight * 0.42) }
                  ]}
                />
              )}
            </View>

            <View style={styles.listItemContent}>
              <Text
                selectable
                style={{
                  color: isTask && isChecked ? palette.inkSecondary : baseInk,
                  fontSize: typography.bodySize,
                  lineHeight: typography.bodyLineHeight
                }}
              >
                {renderInlineSpans(item.spans, itemKey)}
              </Text>

              {item.items.length > 0 ? (
                <View style={styles.nestedListCol}>
                  {renderListItems(item.items, false, 1, `${itemKey}-sub`)}
                </View>
              ) : null}
            </View>
          </View>
        </View>
      );
    });
  };

  const renderBlock = (node: MarkdownBlockNode, idx: number, total: number): React.ReactNode => {
    const isFirst = idx === 0;
    const isLast = idx === total - 1;
    const blockKey = `md-b-${idx}`;

    switch (node.type) {
      case 'heading': {
        const headingSize =
          node.level === 1
            ? typography.h1Size
            : node.level === 2
              ? typography.h2Size
              : typography.h3Size;
        const headingLineHeight =
          node.level === 1
            ? typography.h1LineHeight
            : node.level === 2
              ? typography.h2LineHeight
              : typography.h3LineHeight;
        const topMargin = isFirst
          ? 0
          : Math.round(
              (node.level === 1 ? 18 : node.level === 2 ? 14 : 10) * typography.scaleFactor
            );

        return (
          <Text
            key={blockKey}
            selectable
            accessibilityRole="header"
            style={{
              color: baseInk,
              fontSize: headingSize,
              lineHeight: headingLineHeight,
              fontWeight: node.level === 1 ? '700' : '600',
              letterSpacing: node.level === 1 ? -0.4 : node.level === 2 ? -0.2 : 0,
              marginTop: topMargin,
              marginBottom: isLast ? 0 : STUDIO_SPACING.sm
            }}
          >
            {renderInlineSpans(node.spans, blockKey)}
          </Text>
        );
      }

      case 'paragraph':
        return (
          <Text
            key={blockKey}
            selectable
            style={{
              color: baseInk,
              fontSize: typography.bodySize,
              lineHeight: typography.bodyLineHeight,
              marginBottom: isLast ? 0 : typography.paragraphGap
            }}
          >
            {renderInlineSpans(node.spans, blockKey)}
          </Text>
        );

      case 'code_block':
        return (
          <View
            key={blockKey}
            style={{
              marginTop: isFirst ? 0 : STUDIO_SPACING.xs,
              marginBottom: isLast ? 0 : typography.paragraphGap
            }}
          >
            <FencedCodeSurface
              node={node}
              palette={palette}
              typography={typography}
              t={t}
              hapticsEnabled={hapticsEnabled}
              onExpand={setExpandedCode}
            />
          </View>
        );

      case 'list':
        return (
          <View
            key={blockKey}
            style={[
              styles.listBlock,
              { marginBottom: isLast ? 0 : typography.paragraphGap }
            ]}
          >
            {renderListItems(node.items, node.ordered, node.start, blockKey)}
          </View>
        );

      case 'blockquote':
        return (
          <View
            key={blockKey}
            style={[
              styles.blockquoteRow,
              { marginBottom: isLast ? 0 : typography.paragraphGap }
            ]}
          >
            <View
              style={[
                styles.blockquoteBar,
                { backgroundColor: palette.hairlineStrong }
              ]}
            />
            <View style={styles.blockquoteContent}>
              {node.lines.map((lineSpans, lineIdx) => (
                <Text
                  key={`${blockKey}-ql-${lineIdx}`}
                  selectable
                  style={{
                    color: palette.inkSecondary,
                    fontSize: typography.bodySize,
                    lineHeight: typography.bodyLineHeight
                  }}
                >
                  {renderInlineSpans(lineSpans, `${blockKey}-ql-${lineIdx}`)}
                </Text>
              ))}
            </View>
          </View>
        );

      case 'table': {
        const colWidths = computeTableColumnWidths(node, typography.scaleFactor);
        return (
          <ScrollView
            key={blockKey}
            horizontal
            nestedScrollEnabled
            showsHorizontalScrollIndicator={false}
            style={{ marginBottom: isLast ? 0 : typography.paragraphGap }}
          >
            <View
              style={[
                styles.tableSurface,
                {
                  borderColor: palette.hairline
                }
              ]}
            >
              {/* Subtle Header Row */}
              <View
                style={[
                  styles.tableHeaderRow,
                  {
                    backgroundColor: palette.codeSurface,
                    borderBottomColor: palette.hairlineStrong
                  }
                ]}
              >
                {node.headers.map((headerSpans, colIdx) => {
                  const align = node.alignments[colIdx] ?? 'left';
                  const isNumeric = Boolean(node.numericColumns[colIdx]);
                  const resolvedAlign =
                    isNumeric && align === 'left' ? 'right' : align;
                  return (
                    <View
                      key={`${blockKey}-th-${colIdx}`}
                      style={[
                        styles.tableCell,
                        { width: colWidths[colIdx] ?? 120 }
                      ]}
                    >
                      <Text
                        selectable
                        style={[
                          styles.tableHeaderText,
                          {
                            color: palette.inkPrimary,
                            fontSize: typography.captionSize,
                            textAlign: resolvedAlign
                          },
                          isNumeric ? styles.tabularNums : null
                        ]}
                      >
                        {renderInlineSpans(headerSpans, `${blockKey}-th-${colIdx}`)}
                      </Text>
                    </View>
                  );
                })}
              </View>

              {/* Horizontal Hairline Data Rows (Zero Heavy Vertical Grid Lines) */}
              {node.rows.map((rowCells, rowIdx) => (
                <View
                  key={`${blockKey}-tr-${rowIdx}`}
                  style={[
                    styles.tableDataRow,
                    rowIdx > 0
                      ? {
                          borderTopWidth: STUDIO_METRICS.hairlineWidth,
                          borderTopColor: palette.hairline
                        }
                      : null
                  ]}
                >
                  {node.headers.map((_, colIdx) => {
                    const cellSpans = rowCells[colIdx] ?? [];
                    const align = node.alignments[colIdx] ?? 'left';
                    const isNumeric = Boolean(node.numericColumns[colIdx]);
                    const resolvedAlign =
                      isNumeric && align === 'left' ? 'right' : align;
                    return (
                      <View
                        key={`${blockKey}-td-${rowIdx}-${colIdx}`}
                        style={[
                          styles.tableCell,
                          { width: colWidths[colIdx] ?? 120 }
                        ]}
                      >
                        <Text
                          selectable
                          style={[
                            {
                              color: palette.inkPrimary,
                              fontSize: typography.captionSize,
                              lineHeight: Math.round(typography.captionSize * 1.45),
                              textAlign: resolvedAlign
                            },
                            isNumeric ? styles.tabularNums : null
                          ]}
                        >
                          {renderInlineSpans(
                            cellSpans,
                            `${blockKey}-td-${rowIdx}-${colIdx}`
                          )}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ))}
            </View>
          </ScrollView>
        );
      }

      case 'math_block': {
        const displayFormula =
          node.prettified || prettifyLatexMath(node.expression) || node.expression;
        return (
          <View
            key={blockKey}
            style={[
              styles.mathBlock,
              {
                backgroundColor: palette.codeSurface,
                borderColor: palette.hairline,
                marginBottom: isLast ? 0 : typography.paragraphGap
              }
            ]}
          >
            <ScrollView
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.mathBlockScroll}
            >
              <Text
                selectable
                style={[
                  styles.mathBlockText,
                  {
                    color: palette.inkPrimary,
                    fontFamily: STUDIO_METRICS.monoFont,
                    fontSize: typography.bodySize,
                    lineHeight: typography.bodyLineHeight
                  }
                ]}
              >
                {displayFormula}
              </Text>
            </ScrollView>
          </View>
        );
      }

      case 'thematic_break':
        return (
          <View
            key={blockKey}
            style={[
              styles.thematicBreak,
              {
                backgroundColor: palette.hairline,
                marginBottom: isLast ? 0 : typography.paragraphGap
              }
            ]}
          />
        );
    }
  };

  if (ast.length === 0) {
    return null;
  }

  return (
    <View style={styles.container}>
      {ast.map((block, idx) => renderBlock(block, idx, ast.length))}
      <FullscreenCodeModal
        modalState={expandedCode}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={hapticsEnabled}
        onClose={() => setExpandedCode(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%'
  },
  boldText: {
    fontWeight: '700'
  },
  italicText: {
    fontStyle: 'italic'
  },
  strikeText: {
    textDecorationLine: 'line-through'
  },
  linkText: {
    textDecorationLine: 'underline'
  },
  inlineCode: {
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    overflow: 'hidden'
  },
  inlineMath: {
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    overflow: 'hidden'
  },
  codeBlock: {
    borderRadius: 12,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  codeHeader: {
    height: 34,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  codeHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    flex: 1,
    minWidth: 0
  },
  codeLangLabel: {
    fontSize: 12,
    fontWeight: '600'
  },
  codeMetaDot: {
    fontSize: 12
  },
  codeLineCount: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  codeHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  codeActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    paddingHorizontal: STUDIO_SPACING.sm,
    height: 26,
    borderRadius: STUDIO_METRICS.radiusXs
  },
  codeActionLabel: {
    fontSize: 11.5,
    fontWeight: '500'
  },
  codeIconBtn: {
    width: 28,
    height: 26,
    borderRadius: STUDIO_METRICS.radiusXs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  codeBodyScroll: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg
  },
  codeLinesCol: {
    alignItems: 'flex-start'
  },
  listBlock: {
    gap: STUDIO_SPACING.sm
  },
  listItemGroup: {
    width: '100%'
  },
  listItemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start'
  },
  listMarkerBox: {
    width: 18,
    alignItems: 'flex-start'
  },
  checkboxAlign: {
    marginTop: STUDIO_SPACING.xs
  },
  orderedMarker: {
    fontVariant: ['tabular-nums'],
    fontWeight: '500'
  },
  bulletDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5
  },
  listItemContent: {
    flex: 1,
    minWidth: 0
  },
  nestedListCol: {
    marginTop: STUDIO_SPACING.sm,
    gap: STUDIO_SPACING.sm
  },
  blockquoteRow: {
    flexDirection: 'row',
    alignItems: 'stretch'
  },
  blockquoteBar: {
    width: 2.5,
    borderRadius: 2
  },
  blockquoteContent: {
    flex: 1,
    paddingLeft: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.xs
  },
  tableSurface: {
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  tableHeaderRow: {
    flexDirection: 'row',
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  tableDataRow: {
    flexDirection: 'row'
  },
  tableCell: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    justifyContent: 'center'
  },
  tableHeaderText: {
    fontWeight: '600'
  },
  tabularNums: {
    fontVariant: ['tabular-nums']
  },
  mathBlock: {
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingVertical: STUDIO_SPACING.lg,
    paddingHorizontal: STUDIO_SPACING.xl,
    alignItems: 'center'
  },
  mathBlockScroll: {
    flexGrow: 1,
    justifyContent: 'center'
  },
  mathBlockText: {
    textAlign: 'center'
  },
  thematicBreak: {
    height: STUDIO_METRICS.hairlineWidth,
    marginTop: STUDIO_SPACING.xs
  },
  modalRoot: {
    flex: 1
  },
  fullscreenTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.lg
  },
  fullscreenTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    minWidth: 0
  },
  fullscreenLang: {
    fontSize: 14.5,
    fontWeight: '600'
  },
  fullscreenActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  fullscreenCopyBtn: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  fullscreenCopyText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  fullscreenCloseBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  fullscreenVerticalScroll: {
    flex: 1
  },
  fullscreenVerticalContent: {
    paddingVertical: STUDIO_SPACING.xl
  },
  fullscreenHorizontalContent: {
    paddingHorizontal: STUDIO_SPACING.xl
  },
  fullscreenCodeTable: {
    alignItems: 'flex-start'
  },
  fullscreenCodeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start'
  },
  fullscreenLineNo: {
    minWidth: 40,
    paddingRight: STUDIO_SPACING.lg,
    textAlign: 'right',
    fontVariant: ['tabular-nums']
  }
});
