import { findUnescapedDelimiter } from './katex-utils';
import {
  buildNestedList,
  isTableStart,
  measureIndent,
  parseTableAlignments,
  splitTableRow,
  type MarkdownListBlock,
  type MarkdownListItem,
  type RawListEntry,
  type TableAlign
} from './legacy-table-list';

export type { MarkdownListBlock, MarkdownListItem, TableAlign };

export type MarkdownBlock =
  | { type: 'code'; lang: string; code: string }
  | { type: 'math'; tex: string }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'blockquote'; lines: string[] }
  | MarkdownListBlock
  | { type: 'table'; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | { type: 'hr' }
  | { type: 'paragraph'; lines: string[] };

const HR_RE = /^(?:---+|\*\*\*+|___+)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const BLOCKQUOTE_RE = /^>\s?/;
const LIST_ITEM_RE = /^([ \t]*)(?:([-*+])|(\d+)\.)\s+(.*)$/;

function matchOpeningFence(
  line: string
): { markerChar: '`' | '~'; markerLen: number; lang: string } | null {
  const backtickMatch = line.match(/^\s*(`{3,})([^`]*)$/);
  if (backtickMatch && backtickMatch[1]) {
    const info = (backtickMatch[2] ?? '').trim();
    return {
      markerChar: '`',
      markerLen: backtickMatch[1].length,
      lang: info.split(/\s+/)[0] ?? ''
    };
  }
  const tildeMatch = line.match(/^\s*(~{3,})(.*)$/);
  if (tildeMatch && tildeMatch[1]) {
    const info = (tildeMatch[2] ?? '').trim();
    return {
      markerChar: '~',
      markerLen: tildeMatch[1].length,
      lang: info.split(/\s+/)[0] ?? ''
    };
  }
  return null;
}

function isClosingFence(line: string, markerChar: '`' | '~', markerLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < markerLen) {
    return false;
  }
  for (let idx = 0; idx < trimmed.length; idx += 1) {
    if (trimmed[idx] !== markerChar) {
      return false;
    }
  }
  return true;
}

function matchDelimitedMathBlock(
  lines: readonly string[],
  startIndex: number,
  openSeq: '$$' | '\\[',
  closeSeq: '$$' | '\\]'
): { tex: string; nextIndex: number } | null {
  const trimmed = (lines[startIndex] ?? '').trim();
  if (!trimmed.startsWith(openSeq)) {
    return null;
  }
  if (trimmed.length > openSeq.length + closeSeq.length) {
    const closePos = findUnescapedDelimiter(trimmed, closeSeq, openSeq.length);
    if (closePos !== -1) {
      if (closePos === trimmed.length - closeSeq.length) {
        const tex = trimmed.slice(openSeq.length, -closeSeq.length).trim();
        if (tex.length > 0) {
          return { tex, nextIndex: startIndex + 1 };
        }
      }
      return null;
    }
  }

  const mathLines: string[] = [];
  const firstRest = trimmed.slice(openSeq.length).trim();
  if (firstRest.length > 0) {
    mathLines.push(firstRest);
  }

  let j = startIndex + 1;
  let foundClose = false;
  while (j < lines.length) {
    const nextRaw = lines[j] ?? '';
    const nextTrimmed = nextRaw.trim();
    if (nextTrimmed === closeSeq) {
      foundClose = true;
      j += 1;
      break;
    }
    const closePos = findUnescapedDelimiter(nextTrimmed, closeSeq, 0);
    if (closePos !== -1 && closePos === nextTrimmed.length - closeSeq.length) {
      const beforeClose = nextTrimmed.slice(0, closePos).trimEnd();
      if (beforeClose.length > 0) {
        mathLines.push(beforeClose);
      }
      foundClose = true;
      j += 1;
      break;
    }
    mathLines.push(nextRaw);
    j += 1;
  }

  if (foundClose || trimmed === openSeq) {
    const tex = mathLines.join('\n').trim();
    if (tex.length > 0) {
      return { tex, nextIndex: j };
    }
    if (foundClose) {
      return { tex: '', nextIndex: j };
    }
  }
  return null;
}

function matchDisplayMathBlock(
  lines: readonly string[],
  startIndex: number
): { tex: string; nextIndex: number } | null {
  return (
    matchDelimitedMathBlock(lines, startIndex, '$$', '$$') ??
    matchDelimitedMathBlock(lines, startIndex, '\\[', '\\]')
  );
}

function isNonTableBlockStart(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === '') {
    return true;
  }
  return (
    matchOpeningFence(line) !== null ||
    trimmed === '$$' ||
    trimmed === '\\[' ||
    HR_RE.test(trimmed) ||
    HEADING_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    LIST_ITEM_RE.test(line)
  );
}

/**
 * Legacy block Markdown parser preserved for 100% backward compatibility with callers & tests.
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (trimmed === '') {
      i += 1;
      continue;
    }

    const fence = matchOpeningFence(line);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i] ?? '';
        if (isClosingFence(nextLine, fence.markerChar, fence.markerLen)) {
          i += 1;
          break;
        }
        codeLines.push(nextLine);
        i += 1;
      }
      blocks.push({ type: 'code', lang: fence.lang, code: codeLines.join('\n') });
      continue;
    }

    const mathBlock = matchDisplayMathBlock(lines, i);
    if (mathBlock) {
      if (mathBlock.tex.length > 0) {
        blocks.push({ type: 'math', tex: mathBlock.tex });
      }
      i = mathBlock.nextIndex;
      continue;
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch && headingMatch[1]) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const headingText = (headingMatch[2] ?? '').trim();
      if (headingText.length > 0) {
        blocks.push({ type: 'heading', level, text: headingText });
      }
      i += 1;
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i] ?? '');
      const alignments = parseTableAlignments(lines[i + 1] ?? '');
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? '';
        if (rowLine.trim() === '' || !rowLine.includes('|') || isNonTableBlockStart(rowLine)) {
          break;
        }
        const cells = splitTableRow(rowLine);
        while (cells.length < headers.length) {
          cells.push('');
        }
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      blocks.push({ type: 'table', headers, alignments, rows });
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(BLOCKQUOTE_RE, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    if (LIST_ITEM_RE.test(line)) {
      const entries: RawListEntry[] = [];
      while (i < lines.length) {
        const itemMatch = (lines[i] ?? '').match(LIST_ITEM_RE);
        if (!itemMatch) {
          break;
        }
        const indent = measureIndent(itemMatch[1] ?? '');
        const ordered = Boolean(itemMatch[3]);
        const itemText = itemMatch[4] ?? '';
        if (entries.length > 0 && indent <= entries[0]!.indent && ordered !== entries[0]!.ordered) {
          break;
        }
        entries.push({ indent, ordered, text: itemText });
        i += 1;
      }
      blocks.push(buildNestedList(entries));
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      if (
        paraLines.length > 0 &&
        (isNonTableBlockStart(cur) ||
          isTableStart(lines, i) ||
          matchDisplayMathBlock(lines, i) !== null)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}
