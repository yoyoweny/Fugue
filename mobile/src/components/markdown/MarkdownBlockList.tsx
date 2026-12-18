import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import {
  prettifyLatexMath,
  type MarkdownBlockNode,
  type MarkdownListItem,
  type MarkdownTableNode
} from '../../utils/markdown-ast';
import { CheckboxCheckedIcon, CheckboxUncheckedIcon } from '../MobileIcons';
import { InlineSpanText } from './InlineSpanText';
import { MarkdownCodeCard } from './MarkdownCodeCard';
import { MarkdownInlineTable } from './MarkdownTableModal';
import {
  markdownStyles as styles,
  type ExpandedCodeModalState
} from './markdown-styles';

export interface MarkdownBlockListProps {
  blocks: readonly MarkdownBlockNode[];
  blockKeys: readonly string[];
  baseInk: string;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onExpandCode: (state: ExpandedCodeModalState) => void;
  onExpandTable: (node: MarkdownTableNode) => void;
}

function renderListItems(
  items: readonly MarkdownListItem[],
  ordered: boolean,
  startNum: number,
  keyPrefix: string,
  baseInk: string,
  palette: StudioPalette,
  typography: StudioTypographyScale,
  hapticsEnabled: boolean
): React.ReactNode {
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
              <InlineSpanText
                spans={item.spans}
                keyPrefix={itemKey}
                baseInk={isTask && isChecked ? palette.inkSecondary : baseInk}
                palette={palette}
                typography={typography}
                hapticsEnabled={hapticsEnabled}
              />
            </Text>

            {item.items.length > 0 ? (
              <View style={styles.nestedListCol}>
                {renderListItems(
                  item.items,
                  false,
                  1,
                  `${itemKey}-sub`,
                  baseInk,
                  palette,
                  typography,
                  hapticsEnabled
                )}
              </View>
            ) : null}
          </View>
        </View>
      </View>
    );
  });
}

function MarkdownBlockListInner({
  blocks,
  blockKeys,
  baseInk,
  palette,
  typography,
  t,
  hapticsEnabled,
  onExpandCode,
  onExpandTable
}: MarkdownBlockListProps) {
  const total = blocks.length;

  return (
    <>
      {blocks.map((node, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === total - 1;
        const blockKey = blockKeys[idx] ?? `md-b-${idx}`;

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
                  (node.level === 1 ? 18 : node.level === 2 ? 14 : 10) *
                    typography.scaleFactor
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
                <InlineSpanText
                  spans={node.spans}
                  keyPrefix={blockKey}
                  baseInk={baseInk}
                  palette={palette}
                  typography={typography}
                  hapticsEnabled={hapticsEnabled}
                />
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
                <InlineSpanText
                  spans={node.spans}
                  keyPrefix={blockKey}
                  baseInk={baseInk}
                  palette={palette}
                  typography={typography}
                  hapticsEnabled={hapticsEnabled}
                />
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
                <MarkdownCodeCard
                  node={node}
                  palette={palette}
                  typography={typography}
                  t={t}
                  hapticsEnabled={hapticsEnabled}
                  onExpand={onExpandCode}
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
                {renderListItems(
                  node.items,
                  node.ordered,
                  node.start,
                  blockKey,
                  baseInk,
                  palette,
                  typography,
                  hapticsEnabled
                )}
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
                      <InlineSpanText
                        spans={lineSpans}
                        keyPrefix={`${blockKey}-ql-${lineIdx}`}
                        baseInk={palette.inkSecondary}
                        palette={palette}
                        typography={typography}
                        hapticsEnabled={hapticsEnabled}
                      />
                    </Text>
                  ))}
                </View>
              </View>
            );

          case 'table':
            return (
              <MarkdownInlineTable
                key={blockKey}
                node={node}
                blockKey={blockKey}
                baseInk={baseInk}
                palette={palette}
                typography={typography}
                t={t}
                hapticsEnabled={hapticsEnabled}
                marginBottom={isLast ? 0 : typography.paragraphGap}
                onExpandTable={onExpandTable}
              />
            );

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
      })}
    </>
  );
}

export const MarkdownBlockList = React.memo(MarkdownBlockListInner);
