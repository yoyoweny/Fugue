import {
  detectNumericTableColumns,
  expandLeadingTabs,
  extractTaskCheckbox,
  isSpecialBlockStart,
  isThematicBreakLine,
  matchFenceOpen,
  matchListLine,
  parseTableDelimiterRow,
  splitTableCells
} from './block-helpers.js';
import { flattenInlineSpans, parseInlineMarkdown, pushTextSpan } from './inline-parser.js';
import type {
  InlineSpan,
  MarkdownListItem,
  MarkdownListNode,
  MarkdownTableNode
} from './types.js';

export function parseTableBlock(
  lines: readonly string[],
  startIndex: number
): { node: MarkdownTableNode; nextIndex: number } {
  const headerLine = lines[startIndex] ?? '';
  const delimLine = lines[startIndex + 1] ?? '';
  const alignments = parseTableDelimiterRow(delimLine) ?? [];
  const colCount = alignments.length;
  const rawHeaders = splitTableCells(headerLine);
  const headers: InlineSpan[][] = [];
  for (let c = 0; c < colCount; c += 1) {
    headers.push(parseInlineMarkdown(rawHeaders[c] ?? ''));
  }

  let i = startIndex + 2;
  const rows: InlineSpan[][][] = [];
  while (i < lines.length) {
    const rowLine = lines[i] ?? '';
    const rowTrim = rowLine.trim();
    if (
      !rowTrim ||
      !rowTrim.includes('|') ||
      matchFenceOpen(rowLine) !== null ||
      /^ {0,3}#{1,6}(?:\s|$)/.test(rowLine) ||
      isThematicBreakLine(rowLine) ||
      /^ {0,3}>/.test(rowLine)
    ) {
      break;
    }
    const rawCells = splitTableCells(rowLine);
    const parsedRow: InlineSpan[][] = [];
    for (let c = 0; c < colCount; c += 1) {
      parsedRow.push(parseInlineMarkdown(rawCells[c] ?? ''));
    }
    rows.push(parsedRow);
    i += 1;
  }

  return {
    node: {
      type: 'table',
      headers,
      alignments,
      numericColumns: detectNumericTableColumns(colCount, rows),
      rows
    },
    nextIndex: i
  };
}

export function parseListBlock(
  lines: readonly string[],
  startIndex: number
): { node: MarkdownListNode; nextIndex: number } {
  const firstListItem = matchListLine(lines[startIndex] ?? '')!;
  const rootOrdered = firstListItem.ordered;
  const rootStart = firstListItem.ordered ? firstListItem.orderNumber : 1;
  const baseIndent = firstListItem.indent;
  let level2Indent: number | null = null;
  const rootItems: MarkdownListItem[] = [];
  let lastCreatedItem: MarkdownListItem | null = null;
  let i = startIndex;

  while (i < lines.length) {
    const curLine = lines[i] ?? '';
    const curTrim = curLine.trim();

    if (!curTrim) {
      const peekNext = lines[i + 1];
      const nextMatch = peekNext !== undefined ? matchListLine(peekNext) : null;
      if (nextMatch && (nextMatch.indent > baseIndent || nextMatch.ordered === rootOrdered)) {
        i += 1;
        continue;
      }
      break;
    }

    const matched = matchListLine(curLine);
    if (matched) {
      if (matched.indent <= baseIndent && rootItems.length > 0 && matched.ordered !== rootOrdered) {
        break;
      }

      let depth: 1 | 2 | 3 = 1;
      if (matched.indent >= baseIndent + 2) {
        if (level2Indent === null || matched.indent < level2Indent) {
          level2Indent = matched.indent;
        }
        depth = matched.indent >= level2Indent + 2 ? 3 : 2;
      }

      const { checked, cleanContent } = extractTaskCheckbox(matched.content);
      const spans = parseInlineMarkdown(cleanContent);
      const item: MarkdownListItem = {
        spans,
        text: flattenInlineSpans(spans),
        ...(checked !== undefined ? { checked } : {}),
        depth,
        items: []
      };

      if (depth === 1 || rootItems.length === 0) {
        item.depth = 1;
        rootItems.push(item);
      } else if (depth === 2) {
        const parentRoot = rootItems[rootItems.length - 1];
        if (parentRoot) {
          parentRoot.items.push(item);
        } else {
          item.depth = 1;
          rootItems.push(item);
        }
      } else {
        const parentRoot = rootItems[rootItems.length - 1];
        const parentLevel2 = parentRoot?.items[parentRoot.items.length - 1];
        if (parentLevel2) {
          parentLevel2.items.push(item);
        } else if (parentRoot) {
          item.depth = 2;
          parentRoot.items.push(item);
        } else {
          item.depth = 1;
          rootItems.push(item);
        }
      }

      lastCreatedItem = item;
      i += 1;
      continue;
    }

    const expandedCur = expandLeadingTabs(curLine);
    const leadingSpaces = expandedCur.length - expandedCur.trimStart().length;
    if (
      leadingSpaces >= baseIndent + 2 &&
      lastCreatedItem !== null &&
      !isSpecialBlockStart(lines, i)
    ) {
      const extraSpans = parseInlineMarkdown(curTrim);
      pushTextSpan(lastCreatedItem.spans, ' ');
      for (const sp of extraSpans) {
        if (sp.type === 'text') {
          pushTextSpan(lastCreatedItem.spans, sp.text);
        } else {
          lastCreatedItem.spans.push(sp);
        }
      }
      lastCreatedItem.text = flattenInlineSpans(lastCreatedItem.spans);
      i += 1;
      continue;
    }

    break;
  }

  return {
    node: {
      type: 'list',
      ordered: rootOrdered,
      start: rootStart,
      items: rootItems
    },
    nextIndex: i
  };
}
