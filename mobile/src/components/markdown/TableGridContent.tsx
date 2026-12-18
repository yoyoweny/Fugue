import React from 'react';
import { Text, View } from 'react-native';
import {
  STUDIO_METRICS,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import type { MarkdownTableNode } from '../../utils/markdown-ast';
import { InlineSpanText } from './InlineSpanText';
import { markdownStyles as styles } from './markdown-styles';

export interface TableGridContentProps {
  node: MarkdownTableNode;
  colWidths: number[];
  blockKey: string;
  baseInk: string;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  hapticsEnabled: boolean;
}

export function TableGridContent({
  node,
  colWidths,
  blockKey,
  baseInk,
  palette,
  typography,
  hapticsEnabled
}: TableGridContentProps) {
  return (
    <View>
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
          const resolvedAlign = isNumeric && align === 'left' ? 'right' : align;
          return (
            <View
              key={`${blockKey}-th-${colIdx}`}
              style={[styles.tableCell, { width: colWidths[colIdx] ?? 120 }]}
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
                <InlineSpanText
                  spans={headerSpans}
                  keyPrefix={`${blockKey}-th-${colIdx}`}
                  baseInk={palette.inkPrimary}
                  palette={palette}
                  typography={typography}
                  hapticsEnabled={hapticsEnabled}
                />
              </Text>
            </View>
          );
        })}
      </View>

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
            const resolvedAlign = isNumeric && align === 'left' ? 'right' : align;
            return (
              <View
                key={`${blockKey}-td-${rowIdx}-${colIdx}`}
                style={[styles.tableCell, { width: colWidths[colIdx] ?? 120 }]}
              >
                <Text
                  selectable
                  style={[
                    {
                      color: baseInk,
                      fontSize: typography.captionSize,
                      lineHeight: Math.round(typography.captionSize * 1.45),
                      textAlign: resolvedAlign
                    },
                    isNumeric ? styles.tabularNums : null
                  ]}
                >
                  <InlineSpanText
                    spans={cellSpans}
                    keyPrefix={`${blockKey}-td-${rowIdx}-${colIdx}`}
                    baseInk={baseInk}
                    palette={palette}
                    typography={typography}
                    hapticsEnabled={hapticsEnabled}
                  />
                </Text>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}
