import { memo, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import katex from 'katex';
import { isDesktopShell } from '../services/desktop-bridge';
import { openExternalUrl } from '../services/updater-client';
import { parseCitations } from '../state/inspector-metrics';
import {
  detectSyntaxLanguage,
  SYNTAX_TOKEN_CLASS,
  tokenizeCodeLines
} from '../utils/syntax-highlight';

export type PreviewableArtifactLanguage = 'html' | 'svg' | 'mermaid';

export function resolvePreviewableArtifactLang(
  rawLang: string
): PreviewableArtifactLanguage | null {
  const normalized = rawLang.trim().toLowerCase();
  if (normalized === 'html' || normalized === 'htm') {
    return 'html';
  }
  if (normalized === 'svg') {
    return 'svg';
  }
  if (normalized === 'mermaid') {
    return 'mermaid';
  }
  return null;
}

export interface MarkdownContentProps {
  text: string;
  compact?: boolean;
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void;
  onPreviewArtifact?: (lang: PreviewableArtifactLanguage, code: string) => void;
  previewArtifactLabel?: string;
  copyLabel?: string;
  copiedLabel?: string;
}

export type TableAlign = 'left' | 'center' | 'right';

export interface MarkdownListItem {
  text: string;
  children?: MarkdownListBlock;
}

export interface MarkdownListBlock {
  type: 'list';
  ordered: boolean;
  items: MarkdownListItem[];
}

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
const TABLE_DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function matchOpeningFence(line: string): { markerChar: '`' | '~'; markerLen: number; lang: string } | null {
  const backtickMatch = line.match(/^\s*(`{3,})([^`]*)$/);
  if (backtickMatch && backtickMatch[1]) {
    const info = (backtickMatch[2] ?? '').trim();
    const lang = info.split(/\s+/)[0] ?? '';
    return {
      markerChar: '`',
      markerLen: backtickMatch[1].length,
      lang
    };
  }
  const tildeMatch = line.match(/^\s*(~{3,})(.*)$/);
  if (tildeMatch && tildeMatch[1]) {
    const info = (tildeMatch[2] ?? '').trim();
    const lang = info.split(/\s+/)[0] ?? '';
    return {
      markerChar: '~',
      markerLen: tildeMatch[1].length,
      lang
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

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inCode = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? '';
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(delimiterLine: string): TableAlign[] {
  return splitTableRow(delimiterLine).map((raw) => {
    const cell = raw.trim();
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) {
      return 'center';
    }
    if (right) {
      return 'right';
    }
    return 'left';
  });
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index];
  const delimLine = lines[index + 1];
  if (!headerLine || !delimLine) {
    return false;
  }
  if (!headerLine.includes('|')) {
    return false;
  }
  if (!TABLE_DELIM_RE.test(delimLine)) {
    return false;
  }
  if (!delimLine.includes('|') && !headerLine.trim().startsWith('|')) {
    return false;
  }
  const headerCells = splitTableRow(headerLine);
  const delimCells = splitTableRow(delimLine);
  return headerCells.length > 0 && headerCells.length === delimCells.length;
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let k = index - 1; k >= 0 && text[k] === '\\'; k -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findUnescapedDelimiter(text: string, delimiter: string, fromIndex: number): number {
  let pos = fromIndex;
  while (pos < text.length) {
    const found = text.indexOf(delimiter, pos);
    if (found === -1) {
      return -1;
    }
    if (!isEscapedAt(text, found)) {
      return found;
    }
    pos = found + delimiter.length;
  }
  return -1;
}

function matchDisplayMathBlock(
  lines: readonly string[],
  startIndex: number
): { tex: string; nextIndex: number } | null {
  const rawLine = lines[startIndex] ?? '';
  const trimmed = rawLine.trim();

  // Case 1: $$ ... $$ (single-line or multi-line display math)
  if (trimmed.startsWith('$$')) {
    // Check if closed on the same line with no trailing prose
    if (trimmed.length > 4) {
      const closePos = findUnescapedDelimiter(trimmed, '$$', 2);
      if (closePos !== -1) {
        if (closePos === trimmed.length - 2) {
          const tex = trimmed.slice(2, -2).trim();
          if (tex.length > 0) {
            return { tex, nextIndex: startIndex + 1 };
          }
        }
        // Multiple $$ expressions or trailing text on the same line -> let inline parser handle it
        return null;
      }
    }

    // Multi-line $$ block
    const mathLines: string[] = [];
    const firstRest = trimmed.slice(2).trim();
    if (firstRest.length > 0) {
      mathLines.push(firstRest);
    }

    let j = startIndex + 1;
    let foundClose = false;
    while (j < lines.length) {
      const nextRaw = lines[j] ?? '';
      const nextTrimmed = nextRaw.trim();
      if (nextTrimmed === '$$') {
        foundClose = true;
        j += 1;
        break;
      }
      const closePos = findUnescapedDelimiter(nextTrimmed, '$$', 0);
      if (closePos !== -1 && closePos === nextTrimmed.length - 2) {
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

    // Only tolerate unclosed EOF during streaming when the opening line is a bare `$$`
    if (foundClose || trimmed === '$$') {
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

  // Case 2: \[ ... \] (single-line or multi-line display math)
  if (trimmed.startsWith('\\[')) {
    if (trimmed.length > 4) {
      const closePos = findUnescapedDelimiter(trimmed, '\\]', 2);
      if (closePos !== -1) {
        if (closePos === trimmed.length - 2) {
          const tex = trimmed.slice(2, -2).trim();
          if (tex.length > 0) {
            return { tex, nextIndex: startIndex + 1 };
          }
        }
        return null;
      }
    }

    const mathLines: string[] = [];
    const firstRest = trimmed.slice(2).trim();
    if (firstRest.length > 0) {
      mathLines.push(firstRest);
    }

    let j = startIndex + 1;
    let foundClose = false;
    while (j < lines.length) {
      const nextRaw = lines[j] ?? '';
      const nextTrimmed = nextRaw.trim();
      if (nextTrimmed === '\\]') {
        foundClose = true;
        j += 1;
        break;
      }
      const closePos = findUnescapedDelimiter(nextTrimmed, '\\]', 0);
      if (closePos !== -1 && closePos === nextTrimmed.length - 2) {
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

    if (foundClose || trimmed === '\\[') {
      const tex = mathLines.join('\n').trim();
      if (tex.length > 0) {
        return { tex, nextIndex: j };
      }
      if (foundClose) {
        return { tex: '', nextIndex: j };
      }
    }
  }

  return null;
}

const KATEX_CACHE_MAX_ENTRIES = 512;
const katexHtmlCache = new Map<string, string>();

export function renderKatexHtml(tex: string, displayMode: boolean): string {
  const cacheKey = `${displayMode ? 'D' : 'I'}:${tex}`;
  const cached = katexHtmlCache.get(cacheKey);
  if (cached !== undefined) {
    // Refresh recency for true LRU eviction
    katexHtmlCache.delete(cacheKey);
    katexHtmlCache.set(cacheKey, cached);
    return cached;
  }
  try {
    const html = katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false
    });
    if (katexHtmlCache.size >= KATEX_CACHE_MAX_ENTRIES) {
      const oldestKey = katexHtmlCache.keys().next().value;
      if (oldestKey !== undefined) {
        katexHtmlCache.delete(oldestKey);
      }
    }
    katexHtmlCache.set(cacheKey, html);
    return html;
  } catch {
    return '';
  }
}

function findInlineDollarMathEnd(text: string, openIndex: number): number {
  if (text[openIndex] !== '$' || text[openIndex + 1] === '$') {
    return -1;
  }
  if (isEscapedAt(text, openIndex)) {
    return -1;
  }
  // Protect patterns like US$10, foo$bar$baz, and currency ranges like 10-$20 / 10~$20 while allowing CJK (e.g. 其中$\rho > 0$)
  const prevChar = openIndex > 0 ? (text[openIndex - 1] ?? '') : '';
  if (prevChar && /[A-Za-z0-9]/.test(prevChar)) {
    return -1;
  }
  if (
    openIndex >= 2 &&
    /[-–—/~,]/.test(prevChar) &&
    /[0-9]/.test(text[openIndex - 2] ?? '')
  ) {
    return -1;
  }
  const firstChar = text[openIndex + 1] ?? '';
  if (!firstChar || /\s/.test(firstChar)) {
    return -1;
  }

  for (let k = openIndex + 1; k < text.length; k += 1) {
    const ch = text[k] ?? '';
    if (ch === '\\') {
      k += 1;
      continue;
    }
    if (ch === '\n' || ch === '`') {
      return -1;
    }
    if (ch === '$') {
      if (text[k + 1] === '$') {
        return -1;
      }
      if (k <= openIndex + 1) {
        return -1;
      }
      const beforeClose = text[k - 1] ?? '';
      if (/\s/.test(beforeClose)) {
        return -1;
      }
      // Golden currency guard: never close on `$` immediately followed by a digit ($10-$20, $10/$20, $50,$100)
      const afterClose = text[k + 1] ?? '';
      if (afterClose && /[0-9]/.test(afterClose)) {
        return -1;
      }
      const inner = text.slice(openIndex + 1, k);
      // Reject prose/currency spans starting with digits followed by prose words, closing delimiters, or CJK punctuation/text
      if (/^\d[\d.,]*(?:\s+[A-Za-z]{2,}|[)\]}]|[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef])/.test(inner)) {
        return -1;
      }
      return k;
    }
  }
  return -1;
}

/**
 * Returns true when a user message contains LaTeX math or rich Markdown constructs
 * that benefit from KaTeX / Markdown rendering inside the user message bubble.
 */
export function hasRichMarkdownOrMath(text: string): boolean {
  if (!text) {
    return false;
  }
  if (
    text.includes('$$') ||
    text.includes('\\[') ||
    text.includes('\\(') ||
    text.includes('```') ||
    text.includes('~~~') ||
    text.includes('**') ||
    text.includes('~~')
  ) {
    return true;
  }
  if (/`[^`\n]+`/.test(text)) {
    return true;
  }
  if (/^#{1,6}\s+\S/m.test(text)) {
    return true;
  }
  if (/\[[^\]]+\]\(https?:\/\/[^)\s]+\)/.test(text)) {
    return true;
  }
  if (text.includes('|') && text.split('\n').some((line) => TABLE_DELIM_RE.test(line))) {
    return true;
  }
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '$' && findInlineDollarMathEnd(text, i) !== -1) {
      return true;
    }
  }
  return false;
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

interface RawListEntry {
  indent: number;
  ordered: boolean;
  text: string;
}

function measureIndent(rawWhitespace: string): number {
  let width = 0;
  for (let i = 0; i < rawWhitespace.length; i += 1) {
    width += rawWhitespace[i] === '\t' ? 2 : 1;
  }
  return width;
}

function buildNestedList(entries: readonly RawListEntry[]): MarkdownListBlock {
  const first = entries[0]!;
  const root: MarkdownListBlock = {
    type: 'list',
    ordered: first.ordered,
    items: []
  };

  interface StackFrame {
    indent: number;
    list: MarkdownListBlock;
  }
  const stack: StackFrame[] = [{ indent: first.indent, list: root }];

  for (const entry of entries) {
    while (stack.length > 1 && entry.indent < stack[stack.length - 1]!.indent) {
      stack.pop();
    }

    const top = stack[stack.length - 1]!;
    if (entry.indent > top.indent && top.list.items.length > 0) {
      const parentItem = top.list.items[top.list.items.length - 1]!;
      if (!parentItem.children) {
        parentItem.children = {
          type: 'list',
          ordered: entry.ordered,
          items: []
        };
      }
      stack.push({ indent: entry.indent, list: parentItem.children });
      parentItem.children.items.push({ text: entry.text });
    } else {
      top.list.items.push({ text: entry.text });
    }
  }

  return root;
}

/**
 * Streaming-safe block Markdown parser supporting code fences (any info string),
 * H1-H6 headings, GFM tables, blockquotes, nested ul/ol lists, horizontal rules,
 * and paragraphs. Guarantees strictly monotonic line consumption (zero infinite loops).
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

    // Fenced code block (tolerates unclosed fence during streaming and arbitrary info strings)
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

    // Block-level display math ($$...$$ or \[...\], single-line or multi-line)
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
        if (
          rowLine.trim() === '' ||
          !rowLine.includes('|') ||
          isNonTableBlockStart(rowLine)
        ) {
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

    const firstListMatch = line.match(LIST_ITEM_RE);
    if (firstListMatch) {
      const entries: RawListEntry[] = [];
      while (i < lines.length) {
        const itemLine = lines[i] ?? '';
        const itemMatch = itemLine.match(LIST_ITEM_RE);
        if (!itemMatch) {
          break;
        }
        const indent = measureIndent(itemMatch[1] ?? '');
        const ordered = Boolean(itemMatch[3]);
        const itemText = itemMatch[4] ?? '';
        // Split top-level ul vs ol into separate list blocks cleanly.
        if (
          entries.length > 0 &&
          indent <= entries[0]!.indent &&
          ordered !== entries[0]!.ordered
        ) {
          break;
        }
        entries.push({ indent, ordered, text: itemText });
        i += 1;
      }
      blocks.push(buildNestedList(entries));
      continue;
    }

    // Paragraph: always consume at least one line (paraLines.length > 0 guard guarantees termination).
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

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function handleExternalLinkClick(event: MouseEvent<HTMLAnchorElement>, url: string): void {
  if (!isDesktopShell()) {
    return;
  }
  event.preventDefault();
  void openExternalUrl(url).catch(() => {
    window.open(url, '_blank', 'noopener,noreferrer');
  });
}

function findMatchingBracket(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function findMatchingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      return -1;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

const MAX_INLINE_DEPTH = 4;

function renderInlineNodes(
  text: string,
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void,
  depth = 0
): ReactNode[] {
  const out: ReactNode[] = [];
  let plainBuffer = '';
  let i = 0;
  let tokenIdx = 0;

  const flushPlain = () => {
    if (plainBuffer.length > 0) {
      out.push(plainBuffer);
      plainBuffer = '';
    }
  };

  while (i < text.length) {
    // 1. Inline code span (`...` or ``...``) — literal, never recurse inside.
    if (text[i] === '`') {
      let ticks = 0;
      while (text[i + ticks] === '`') {
        ticks += 1;
      }
      const delimiter = '`'.repeat(ticks);
      const closePos = text.indexOf(delimiter, i + ticks);
      if (closePos !== -1) {
        const inner = text.slice(i + ticks, closePos);
        if (!inner.includes('\n')) {
          flushPlain();
          out.push(
            <code key={`${keyPrefix}-c-${tokenIdx++}`} className="md-inline-code">
              {ticks > 1 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0
                ? inner.slice(1, -1)
                : inner}
            </code>
          );
          i = closePos + ticks;
          continue;
        }
      }
    }

    // 1b. Escaped dollar sign (`\$`) -> literal `$`, never opens inline math.
    if (text[i] === '\\' && text[i + 1] === '$') {
      plainBuffer += '$';
      i += 2;
      continue;
    }

    // 2. Inline knowledge citation badge (`[[cite:docId#Lstart-Lend]]`)
    if (text.startsWith('[[cite:', i)) {
      const endPos = text.indexOf(']]', i + 7);
      if (endPos !== -1) {
        const candidate = text.slice(i, endPos + 2);
        const parsed = parseCitations(candidate);
        if (parsed.length === 1 && parsed[0]?.type === 'citation') {
          const seg = parsed[0];
          flushPlain();
          out.push(
            <button
              key={`${keyPrefix}-cite-${tokenIdx++}`}
              type="button"
              className="cite-badge"
              onClick={() => onOpenCitation?.(seg.docId, seg.startLine, seg.endLine)}
              title={seg.label}
              aria-label={seg.label}
            >
              <span aria-hidden="true">§</span>
              <span>{seg.label}</span>
            </button>
          );
          i = endPos + 2;
          continue;
        }
      }
    }

    // 2b. Embedded display math (`$$...$$` or `\[...\]`) inside paragraphs/lists/tables
    if (text.startsWith('$$', i) && !isEscapedAt(text, i)) {
      const closePos = findUnescapedDelimiter(text, '$$', i + 2);
      if (closePos > i + 2) {
        const tex = text.slice(i + 2, closePos).trim();
        if (tex.length > 0) {
          flushPlain();
          const html = renderKatexHtml(tex, true);
          out.push(
            html ? (
              <span
                key={`${keyPrefix}-dm-${tokenIdx++}`}
                className="fg-math-display fg-no-scrollbar"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <code key={`${keyPrefix}-dm-${tokenIdx++}`} className="md-inline-code">
                {tex}
              </code>
            )
          );
          i = closePos + 2;
          continue;
        }
      }
    }

    if (text.startsWith('\\[', i) && !isEscapedAt(text, i)) {
      const closePos = findUnescapedDelimiter(text, '\\]', i + 2);
      if (closePos > i + 2) {
        const tex = text.slice(i + 2, closePos).trim();
        if (tex.length > 0) {
          flushPlain();
          const html = renderKatexHtml(tex, true);
          out.push(
            html ? (
              <span
                key={`${keyPrefix}-bm-${tokenIdx++}`}
                className="fg-math-display fg-no-scrollbar"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <code key={`${keyPrefix}-bm-${tokenIdx++}`} className="md-inline-code">
                {tex}
              </code>
            )
          );
          i = closePos + 2;
          continue;
        }
      }
    }

    // 2c. Inline LaTeX math (`\(...\)`)
    if (text.startsWith('\\(', i) && !isEscapedAt(text, i)) {
      const closePos = findUnescapedDelimiter(text, '\\)', i + 2);
      if (closePos > i + 2) {
        const tex = text.slice(i + 2, closePos).trim();
        if (tex.length > 0) {
          flushPlain();
          const html = renderKatexHtml(tex, false);
          out.push(
            html ? (
              <span
                key={`${keyPrefix}-im-${tokenIdx++}`}
                className="fg-math-inline"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <code key={`${keyPrefix}-im-${tokenIdx++}`} className="md-inline-code">
                {tex}
              </code>
            )
          );
          i = closePos + 2;
          continue;
        }
      }
    }

    // 2d. Inline dollar math (`$...$`) with strict currency & boundary protection
    if (text[i] === '$') {
      const closePos = findInlineDollarMathEnd(text, i);
      if (closePos !== -1) {
        const tex = text.slice(i + 1, closePos);
        flushPlain();
        const html = renderKatexHtml(tex, false);
        out.push(
          html ? (
            <span
              key={`${keyPrefix}-sm-${tokenIdx++}`}
              className="fg-math-inline"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <code key={`${keyPrefix}-sm-${tokenIdx++}`} className="md-inline-code">
              {tex}
            </code>
          )
        );
        i = closePos + 1;
        continue;
      }
    }

    if (depth < MAX_INLINE_DEPTH) {
      // 3. Markdown link `[label](url)` with nested inline formatting in label
      if (text[i] === '[') {
        const closeBracket = findMatchingBracket(text, i);
        if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
          const closeParen = findMatchingParen(text, closeBracket + 1);
          if (closeParen > closeBracket + 2) {
            const labelText = text.slice(i + 1, closeBracket);
            const url = text.slice(closeBracket + 2, closeParen);
            if (isSafeHttpUrl(url)) {
              flushPlain();
              const linkKey = `${keyPrefix}-a-${tokenIdx++}`;
              out.push(
                <a
                  key={linkKey}
                  href={url}
                  target="_blank"
                  rel="noreferrer noopener"
                  onClick={(event) => handleExternalLinkClick(event, url)}
                  className="md-link"
                >
                  {renderInlineNodes(labelText, linkKey, onOpenCitation, depth + 1)}
                </a>
              );
              i = closeParen + 1;
              continue;
            }
          }
        }
      }

      // 4. Bold + italic (`***...***`)
      if (text.startsWith('***', i) && text[i + 3] && !/\s/.test(text[i + 3]!)) {
        const closePos = text.indexOf('***', i + 3);
        if (closePos > i + 3 && !/\s/.test(text[closePos - 1]!)) {
          flushPlain();
          const biKey = `${keyPrefix}-bi-${tokenIdx++}`;
          out.push(
            <strong key={biKey}>
              <em>
                {renderInlineNodes(text.slice(i + 3, closePos), biKey, onOpenCitation, depth + 1)}
              </em>
            </strong>
          );
          i = closePos + 3;
          continue;
        }
      }

      // 5. Bold (`**...**`)
      if (text.startsWith('**', i) && !text.startsWith('***', i) && text[i + 2] && !/\s/.test(text[i + 2]!)) {
        let closePos = text.indexOf('**', i + 2);
        if (closePos > i + 2 && text[closePos + 2] === '*') {
          closePos += 1;
        }
        if (closePos > i + 2 && !/\s/.test(text[closePos - 1]!)) {
          flushPlain();
          const bKey = `${keyPrefix}-b-${tokenIdx++}`;
          out.push(
            <strong key={bKey}>
              {renderInlineNodes(text.slice(i + 2, closePos), bKey, onOpenCitation, depth + 1)}
            </strong>
          );
          i = closePos + 2;
          continue;
        }
      }

      // 6. Strikethrough (`~~...~~`)
      if (text.startsWith('~~', i) && text[i + 2] && !/\s/.test(text[i + 2]!)) {
        const closePos = text.indexOf('~~', i + 2);
        if (closePos > i + 2 && !/\s/.test(text[closePos - 1]!)) {
          flushPlain();
          const delKey = `${keyPrefix}-del-${tokenIdx++}`;
          out.push(
            <del key={delKey} className="md-del">
              {renderInlineNodes(text.slice(i + 2, closePos), delKey, onOpenCitation, depth + 1)}
            </del>
          );
          i = closePos + 2;
          continue;
        }
      }

      // 7. Italic (`*...*`)
      if (
        text[i] === '*' &&
        text[i + 1] !== '*' &&
        text[i + 1] &&
        !/\s/.test(text[i + 1]!)
      ) {
        let searchFrom = i + 1;
        let closePos = -1;
        while (searchFrom < text.length) {
          const candidate = text.indexOf('*', searchFrom);
          if (candidate === -1) {
            break;
          }
          if (text[candidate + 1] === '*') {
            searchFrom = candidate + 2;
            continue;
          }
          if (candidate > i + 1 && !/\s/.test(text[candidate - 1]!)) {
            closePos = candidate;
            break;
          }
          searchFrom = candidate + 1;
        }
        if (closePos > i + 1) {
          flushPlain();
          const iKey = `${keyPrefix}-i-${tokenIdx++}`;
          out.push(
            <em key={iKey}>
              {renderInlineNodes(text.slice(i + 1, closePos), iKey, onOpenCitation, depth + 1)}
            </em>
          );
          i = closePos + 1;
          continue;
        }
      }
    }

    plainBuffer += text[i] ?? '';
    i += 1;
  }

  flushPlain();
  return out;
}

function renderListBlock(
  list: MarkdownListBlock,
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void
): ReactNode {
  const Tag = list.ordered ? 'ol' : 'ul';
  const className = list.ordered ? 'md-list md-list-ordered' : 'md-list';
  return (
    <Tag key={keyPrefix} className={className}>
      {list.items.map((item, idx) => {
        const itemKey = `${keyPrefix}-li-${idx}`;
        return (
          <li key={itemKey}>
            {renderInlineNodes(item.text, itemKey, onOpenCitation)}
            {item.children && renderListBlock(item.children, `${itemKey}-sub`, onOpenCitation)}
          </li>
        );
      })}
    </Tag>
  );
}

const CodeBlock = memo(function CodeBlock({
  lang,
  code,
  copyLabel,
  copiedLabel,
  onPreviewArtifact,
  previewArtifactLabel
}: {
  lang: string;
  code: string;
  copyLabel: string;
  copiedLabel: string;
  onPreviewArtifact?: (lang: PreviewableArtifactLanguage, code: string) => void;
  previewArtifactLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const previewLang = useMemo(() => resolvePreviewableArtifactLang(lang), [lang]);
  const syntaxLang = useMemo(() => detectSyntaxLanguage(lang), [lang]);
  const tokenizedLines = useMemo(
    () => (syntaxLang === 'plain' ? null : tokenizeCodeLines(code, syntaxLang)),
    [code, syntaxLang]
  );

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        if (resetTimerRef.current !== null) {
          clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = setTimeout(() => {
          resetTimerRef.current = null;
          setCopied(false);
        }, 1600);
      })
      .catch(() => {
        // Ignore clipboard denial in restricted WebViews.
      });
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang font-mono">{lang || 'text'}</span>
        <div className="flex items-center gap-1.5">
          {previewLang && onPreviewArtifact && (
            <button
              type="button"
              data-testid="artifact-preview-btn"
              onClick={() => onPreviewArtifact(previewLang, code)}
              className="inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
            >
              <span>{previewArtifactLabel ?? 'Preview in Canvas ↗'}</span>
            </button>
          )}
          <button
            type="button"
            className="md-copy-btn inline-flex items-center gap-1"
            onClick={handleCopy}
          >
            {copied ? (
              <Check size={12} weight="bold" aria-hidden="true" />
            ) : (
              <Copy size={12} weight="regular" aria-hidden="true" />
            )}
            <span>{copied ? copiedLabel : copyLabel}</span>
          </button>
        </div>
      </div>
      <pre className="md-code-pre font-mono" data-syntax-lang={syntaxLang}>
        <code>
          {tokenizedLines
            ? tokenizedLines.map((tokens, lineIdx) => (
                <span key={`ln-${lineIdx}`}>
                  {tokens.map((token, tokIdx) =>
                    token.type === 'plain' ? (
                      token.text
                    ) : (
                      <span
                        key={`t-${tokIdx}`}
                        className={SYNTAX_TOKEN_CLASS[token.type]}
                      >
                        {token.text}
                      </span>
                    )
                  )}
                  {lineIdx < tokenizedLines.length - 1 ? '\n' : ''}
                </span>
              ))
            : code}
        </code>
      </pre>
    </div>
  );
});

export const MarkdownContent = memo(function MarkdownContent({
  text,
  compact = false,
  onOpenCitation,
  onPreviewArtifact,
  previewArtifactLabel,
  copyLabel = 'Copy',
  copiedLabel = 'Copied'
}: MarkdownContentProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

  return (
    <div className={compact ? 'md-prose md-prose-compact' : 'md-prose'}>
      {blocks.map((block, index) => {
        const key = `b-${index}`;
        switch (block.type) {
          case 'code':
            return (
              <CodeBlock
                key={key}
                lang={block.lang}
                code={block.code}
                copyLabel={copyLabel}
                copiedLabel={copiedLabel}
                onPreviewArtifact={onPreviewArtifact}
                previewArtifactLabel={previewArtifactLabel}
              />
            );
          case 'math': {
            const html = renderKatexHtml(block.tex, true);
            if (!html) {
              return (
                <pre key={key} className="md-code-pre font-mono">
                  <code>{block.tex}</code>
                </pre>
              );
            }
            return (
              <div
                key={key}
                className="fg-math-display fg-no-scrollbar"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            );
          }
          case 'heading': {
            const content = renderInlineNodes(block.text, key, onOpenCitation);
            if (block.level === 1) {
              return <h2 key={key} className="md-h1">{content}</h2>;
            }
            if (block.level === 2) {
              return <h3 key={key} className="md-h2">{content}</h3>;
            }
            if (block.level === 3) {
              return <h4 key={key} className="md-h3">{content}</h4>;
            }
            if (block.level === 4) {
              return <h5 key={key} className="md-h4">{content}</h5>;
            }
            if (block.level === 5) {
              return <h6 key={key} className="md-h5">{content}</h6>;
            }
            return <h6 key={key} className="md-h6">{content}</h6>;
          }
          case 'table':
            return (
              <div key={key} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {block.headers.map((header, hIdx) => (
                        <th
                          key={`${key}-th-${hIdx}`}
                          style={{ textAlign: block.alignments[hIdx] ?? 'left' }}
                        >
                          {renderInlineNodes(header, `${key}-th-${hIdx}`, onOpenCitation)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {row.map((cell, cIdx) => (
                          <td
                            key={`${key}-td-${rIdx}-${cIdx}`}
                            style={{ textAlign: block.alignments[cIdx] ?? 'left' }}
                          >
                            {renderInlineNodes(cell, `${key}-td-${rIdx}-${cIdx}`, onOpenCitation)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote key={key} className="md-blockquote">
                {block.lines.map((line, lIdx) => (
                  <p key={`${key}-q-${lIdx}`}>
                    {renderInlineNodes(line, `${key}-q-${lIdx}`, onOpenCitation)}
                  </p>
                ))}
              </blockquote>
            );
          case 'list':
            return renderListBlock(block, key, onOpenCitation);
          case 'hr':
            return <hr key={key} className="md-hr" />;
          case 'paragraph':
          default:
            return (
              <p key={key} className="md-p">
                {block.lines.map((line, lIdx) => (
                  <span key={`${key}-l-${lIdx}`}>
                    {lIdx > 0 && <br />}
                    {renderInlineNodes(line, `${key}-l-${lIdx}`, onOpenCitation)}
                  </span>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
});
