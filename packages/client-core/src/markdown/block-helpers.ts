import { flattenInlineSpans } from './inline-parser.js';
import type { InlineSpan, MarkdownTableAlignment } from './types.js';

export interface ParsedRawListLine {
  indent: number;
  ordered: boolean;
  orderNumber: number;
  content: string;
}

export function expandLeadingTabs(line: string): string {
  let i = 0;
  let prefix = '';
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ') {
      prefix += ' ';
      i += 1;
    } else if (ch === '\t') {
      prefix += '  ';
      i += 1;
    } else {
      break;
    }
  }
  return prefix + line.slice(i);
}

export function isThematicBreakLine(line: string): boolean {
  return /^ {0,3}(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/.test(line);
}

export function matchFenceOpen(
  line: string
): { fenceChar: '`' | '~'; fenceLen: number; language: string } | null {
  const m = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!m) return null;
  const seq = m[1] ?? '';
  const info = (m[2] ?? '').trim();
  const firstChar = seq[0];
  if (firstChar !== '`' && firstChar !== '~') return null;
  if (firstChar === '`' && info.includes('`')) return null;
  return {
    fenceChar: firstChar,
    fenceLen: seq.length,
    language: info.split(/\s+/)[0] ?? ''
  };
}

export function isFenceClose(line: string, fenceChar: '`' | '~', minLen: number): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  if (!m) return false;
  const seq = m[1] ?? '';
  return seq[0] === fenceChar && seq.length >= minLen;
}

export function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? '';
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

export function parseTableDelimiterRow(line: string | undefined): MarkdownTableAlignment[] | null {
  if (!line || !line.includes('|')) return null;
  const cells = splitTableCells(line);
  if (cells.length === 0) return null;
  const alignments: MarkdownTableAlignment[] = [];
  for (const raw of cells) {
    const c = raw.trim();
    if (!/^:?-{1,}:?$/.test(c)) return null;
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : 'left');
  }
  return alignments;
}

export function isTableStartAt(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index];
  const delimLine = lines[index + 1];
  if (!headerLine || !delimLine || !headerLine.includes('|')) return false;
  const alignments = parseTableDelimiterRow(delimLine);
  if (!alignments) return false;
  const headerCells = splitTableCells(headerLine);
  return headerCells.length === alignments.length && headerCells.length >= 1;
}

export function detectNumericTableColumns(
  colCount: number,
  rows: readonly InlineSpan[][][]
): boolean[] {
  const numericPattern =
    /^[+-]?[$€£¥]?\d[\d,.]*(?:\s*(?:%|k|M|B|G|TB|MB|KB|ms|s|pt|px|dp|tok|x))?$/i;
  const result: boolean[] = [];
  for (let col = 0; col < colCount; col += 1) {
    let nonEmptyCount = 0;
    let allNumeric = true;
    for (const row of rows) {
      const cell = row[col];
      if (!cell) continue;
      const plain = flattenInlineSpans(cell).trim();
      if (!plain || plain === '-' || plain === '—' || plain.toLowerCase() === 'n/a') continue;
      nonEmptyCount += 1;
      if (!numericPattern.test(plain)) {
        allNumeric = false;
        break;
      }
    }
    result.push(nonEmptyCount > 0 && allNumeric);
  }
  return result;
}

export function matchListLine(rawLine: string): ParsedRawListLine | null {
  if (isThematicBreakLine(rawLine)) return null;
  const expanded = expandLeadingTabs(rawLine);
  const unordered = /^(\s*)([-*+])\s+(.*)$/.exec(expanded);
  if (unordered) {
    return {
      indent: (unordered[1] ?? '').length,
      ordered: false,
      orderNumber: 1,
      content: unordered[3] ?? ''
    };
  }
  const ordered = /^(\s*)(\d{1,9})[.)]\s+(.*)$/.exec(expanded);
  if (ordered) {
    const parsedNum = Number.parseInt(ordered[2] ?? '1', 10);
    return {
      indent: (ordered[1] ?? '').length,
      ordered: true,
      orderNumber: Number.isFinite(parsedNum) ? parsedNum : 1,
      content: ordered[3] ?? ''
    };
  }
  return null;
}

export function extractTaskCheckbox(content: string): { checked?: boolean; cleanContent: string } {
  const taskMatch = /^\[([ xX])\](\s+.*|$)/.exec(content);
  if (!taskMatch) return { cleanContent: content };
  const box = (taskMatch[1] ?? ' ').toLowerCase();
  return {
    checked: box === 'x',
    cleanContent: (taskMatch[2] ?? '').replace(/^\s+/, '')
  };
}

export function isSpecialBlockStart(lines: readonly string[], index: number): boolean {
  const line = lines[index];
  if (line === undefined) return false;
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (matchFenceOpen(line)) return true;
  if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) return true;
  if (/^ {0,3}#{1,6}(?:\s|$)/.test(line)) return true;
  if (isThematicBreakLine(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (isTableStartAt(lines, index)) return true;
  if (matchListLine(line)) return true;
  return false;
}
