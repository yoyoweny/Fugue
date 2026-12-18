import { StyleSheet } from 'react-native';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import {
  flattenInlineSpans,
  type MarkdownTableNode
} from '../../utils/markdown-ast';

export interface ExpandedCodeModalState {
  languageLabel: string;
  languageRaw: string;
  code: string;
  lineCount: number;
  initialView?: 'code' | 'mermaid';
}

export function estimateVisualWidth(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    units += code > 0x2e7f ? 1.8 : 1;
  }
  return units;
}

export function computeTableColumnWidths(
  node: MarkdownTableNode,
  scaleFactor: number,
  maxColWidth = 248
): number[] {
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
    widths.push(Math.max(80, Math.min(maxColWidth, estimatedPt)));
  }

  return widths;
}

export function formatTableAsMarkdownText(node: MarkdownTableNode): string {
  const headerTexts = node.headers.map((h) => flattenInlineSpans(h));
  const sep = node.headers.map((_, idx) => {
    const align = node.alignments[idx] ?? 'left';
    if (align === 'center') return ':---:';
    if (align === 'right') return '---:';
    return '---';
  });
  const rows = node.rows.map((row) =>
    node.headers.map((_, colIdx) => flattenInlineSpans(row[colIdx] ?? [])).join(' | ')
  );
  return [
    `| ${headerTexts.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...rows.map((r) => `| ${r} |`)
  ].join('\n');
}

export function buildMermaidStandaloneHtml(code: string, palette: StudioPalette): string {
  const escaped = code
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
      margin: 0; padding: 16px; min-height: 100vh; box-sizing: border-box;
      background: ${palette.canvas}; color: ${palette.inkPrimary};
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
  <pre class="mermaid">${escaped}</pre>
</body>
</html>`;
}

export const markdownStyles = StyleSheet.create({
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
    minHeight: 36,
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
    gap: STUDIO_SPACING.sm
  },
  codeActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    paddingHorizontal: STUDIO_SPACING.sm,
    minHeight: 28,
    borderRadius: STUDIO_METRICS.radiusXs
  },
  codeActionLabel: {
    fontSize: 11.5,
    fontWeight: '500'
  },
  codeIconBtn: {
    width: 30,
    height: 28,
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
    minWidth: 22,
    paddingRight: 4,
    alignItems: 'flex-start'
  },
  checkboxAlign: {
    marginTop: STUDIO_SPACING.xs
  },
  orderedMarker: {
    minWidth: 22,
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
  tableWrapper: {
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  tableToolbar: {
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  tableToolbarMeta: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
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
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.md
  },
  fullscreenTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
    fontWeight: '600',
    flexShrink: 1
  },
  fullscreenActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  fullscreenCopyBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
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
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mermaidSegmented: {
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusSm,
    padding: STUDIO_SPACING.xs
  },
  mermaidSegItem: {
    flex: 1,
    height: 34,
    borderRadius: STUDIO_METRICS.radiusXs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mermaidSegLabel: {
    fontSize: 12.5,
    fontWeight: '600'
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
