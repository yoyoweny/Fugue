import { createHash } from 'node:crypto';
import type { TemporalDocStatus } from '@consumagent/protocol';

export interface ChunkerOptions {
  /** Minimum preferred tokens before proactively splitting at a block boundary (default: 400). */
  minTokens?: number;
  /** Target chunk size in tokens (default: 550). */
  targetTokens?: number;
  /** Hard maximum tokens per chunk before forced block/table splitting (default: 750). */
  maxTokens?: number;
  /** Intra-section sliding overlap in tokens for consecutive prose chunks (default: 64). */
  overlapTokens?: number;
}

export interface ChunkDocumentContext {
  title: string;
  version: string;
  status: TemporalDocStatus;
  effectiveFrom: string;
  effectiveUntil?: string;
}

export interface ParsedSection {
  sectionId: string;
  sectionPath: string;
  heading: string;
  level: number;
  startLine: number;
  endLine: number;
  rawContent: string;
}

export interface StructuredChunk {
  chunkIndex: number;
  sectionId: string;
  sectionPath: string;
  startLine: number;
  endLine: number;
  rawContent: string;
  contextualText: string;
  tokenCount: number;
}

export interface ChunkedDocumentResult {
  sections: ParsedSection[];
  chunks: StructuredChunk[];
}

const DEFAULT_MIN_TOKENS = 400;
const DEFAULT_TARGET_TOKENS = 550;
const DEFAULT_MAX_TOKENS = 750;
const DEFAULT_OVERLAP_TOKENS = 64;

function isCjkOrFullwidth(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function isAsciiAlphanumeric(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  );
}

/**
 * Lightweight zero-vocab token estimator aligned with the Layer 3 CJK/ASCII heuristic.
 */
export function estimateTextTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }

  let weighted = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        weighted += 1.25;
        i += 1;
        continue;
      }
    }

    if (code <= 0x7f) {
      if (isAsciiAlphanumeric(code)) {
        weighted += 0.25;
      } else if (code === 0x0a || code === 0x0d) {
        weighted += 0.35;
      } else if (code === 0x20 || code === 0x09) {
        weighted += 0.15;
      } else {
        weighted += 0.55;
      }
    } else if (isCjkOrFullwidth(code)) {
      weighted += 0.85;
    } else {
      weighted += 0.6;
    }
  }

  return Math.max(1, Math.ceil(weighted));
}

export function buildContextualHeader(ctx: ChunkDocumentContext, sectionPath: string): string {
  const effectiveLabel = ctx.effectiveUntil
    ? `effective=${ctx.effectiveFrom}..${ctx.effectiveUntil}`
    : `effective=${ctx.effectiveFrom}`;
  return `[知识源: ${ctx.title} | 版本: ${ctx.version} (status=${ctx.status}, ${effectiveLabel}) | 章节: ${sectionPath}]`;
}

export function buildContextualText(
  ctx: ChunkDocumentContext,
  sectionPath: string,
  rawContent: string
): string {
  return `${buildContextualHeader(ctx, sectionPath)}\n${rawContent}`;
}

interface LineEntry {
  lineNo: number; // 1-based inclusive
  text: string;
}

interface RawSection {
  sectionId: string;
  sectionPath: string;
  heading: string;
  level: number;
  headingLine?: LineEntry;
  bodyLines: LineEntry[];
  startLine: number;
  endLine: number;
}

interface FenceMarker {
  char: '`' | '~';
  length: number;
  openingLine: string;
}

function parseFenceOpening(line: string): FenceMarker | undefined {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  if (!match) {
    return undefined;
  }
  const seq = match[1];
  if (!seq || seq.length < 3) {
    return undefined;
  }
  const ch = seq[0];
  if (ch !== '`' && ch !== '~') {
    return undefined;
  }
  // Backtick info strings cannot contain backticks in CommonMark
  if (ch === '`' && line.slice(match[0].length).includes('`')) {
    return undefined;
  }
  return { char: ch, length: seq.length, openingLine: line };
}

function isFenceClosing(line: string, fence: FenceMarker): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fence.char) {
      return false;
    }
  }
  return true;
}

function parseAtxHeading(line: string): { level: number; title: string } | undefined {
  const match = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/.exec(line);
  if (!match) {
    return undefined;
  }
  const hashes = match[1];
  if (!hashes) {
    return undefined;
  }
  const rawTitle = (match[2] ?? '').trim();
  if (rawTitle.length === 0) {
    return undefined;
  }
  return { level: hashes.length, title: rawTitle };
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) {
    return false;
  }
  // Standard GFM table delimiter row: | --- | :---: | ---: |
  return /^\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?$/.test(trimmed) ||
    /^\|\s*:?-{3,}:?\s*\|$/.test(trimmed);
}

function looksLikeTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.includes('|');
}

function makeSectionId(index: number, sectionPath: string): string {
  const hash = createHash('sha256').update(`${index}:${sectionPath}`).digest('hex').slice(0, 8);
  return `sec_${index}_${hash}`;
}

/**
 * Splits a Markdown document into an ordered flat list of hierarchical sections
 * while preserving exact 1-based line numbers and ignoring '#' comments inside code fences.
 */
function parseMarkdownSections(content: string, defaultTitle: string): RawSection[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.trim().length === 0) {
    return [];
  }

  const lines = normalized.split('\n');
  const rootTitle = defaultTitle.trim().length > 0 ? defaultTitle.trim() : 'Document';

  const headingStack: Array<{ level: number; title: string }> = [];
  const rawSections: RawSection[] = [];

  let activeFence: FenceMarker | undefined;
  let current: RawSection | undefined;

  const ensurePreambleSection = (firstLineNo: number): RawSection => {
    if (!current) {
      const idx = rawSections.length;
      current = {
        sectionId: makeSectionId(idx, rootTitle),
        sectionPath: rootTitle,
        heading: rootTitle,
        level: 0,
        bodyLines: [],
        startLine: firstLineNo,
        endLine: firstLineNo
      };
      rawSections.push(current);
    }
    return current;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const text = lines[i] ?? '';

    if (activeFence) {
      const sec = ensurePreambleSection(lineNo);
      sec.bodyLines.push({ lineNo, text });
      sec.endLine = lineNo;
      if (isFenceClosing(text, activeFence)) {
        activeFence = undefined;
      }
      continue;
    }

    const openedFence = parseFenceOpening(text);
    if (openedFence) {
      activeFence = openedFence;
      const sec = ensurePreambleSection(lineNo);
      sec.bodyLines.push({ lineNo, text });
      sec.endLine = lineNo;
      continue;
    }

    const heading = parseAtxHeading(text);
    if (heading) {
      while (headingStack.length > 0) {
        const top = headingStack[headingStack.length - 1];
        if (top && top.level >= heading.level) {
          headingStack.pop();
        } else {
          break;
        }
      }
      headingStack.push({ level: heading.level, title: heading.title });
      const sectionPath = headingStack.map((h) => h.title).join(' > ');
      const idx = rawSections.length;
      current = {
        sectionId: makeSectionId(idx, sectionPath),
        sectionPath,
        heading: heading.title,
        level: heading.level,
        headingLine: { lineNo, text },
        bodyLines: [],
        startLine: lineNo,
        endLine: lineNo
      };
      rawSections.push(current);
      continue;
    }

    if (!current && text.trim().length === 0) {
      continue;
    }

    const sec = ensurePreambleSection(lineNo);
    sec.bodyLines.push({ lineNo, text });
    sec.endLine = lineNo;
  }

  // Trim trailing blank lines from each section so line bounds stay tight
  const cleaned: RawSection[] = [];
  for (const sec of rawSections) {
    while (sec.bodyLines.length > 0) {
      const last = sec.bodyLines[sec.bodyLines.length - 1];
      if (last && last.text.trim().length === 0) {
        sec.bodyLines.pop();
      } else {
        break;
      }
    }
    while (sec.bodyLines.length > 0) {
      const first = sec.bodyLines[0];
      if (first && first.text.trim().length === 0) {
        sec.bodyLines.shift();
      } else {
        break;
      }
    }

    const hasBody = sec.bodyLines.length > 0;
    const lastBody = sec.bodyLines[sec.bodyLines.length - 1];
    if (sec.headingLine) {
      sec.startLine = sec.headingLine.lineNo;
      sec.endLine = lastBody ? lastBody.lineNo : sec.headingLine.lineNo;
    } else if (hasBody) {
      const firstBody = sec.bodyLines[0];
      sec.startLine = firstBody ? firstBody.lineNo : sec.startLine;
      sec.endLine = lastBody ? lastBody.lineNo : sec.endLine;
    }

    if (hasBody || sec.headingLine) {
      cleaned.push(sec);
    }
  }

  return cleaned;
}

type SectionBlock =
  | {
      kind: 'prose';
      lines: LineEntry[];
    }
  | {
      kind: 'code';
      fence: FenceMarker;
      lines: LineEntry[];
    }
  | {
      kind: 'table';
      headerLine: LineEntry;
      separatorLine: LineEntry;
      bodyRows: LineEntry[];
    };

function parseSectionBlocks(bodyLines: readonly LineEntry[]): SectionBlock[] {
  const blocks: SectionBlock[] = [];
  let i = 0;

  while (i < bodyLines.length) {
    const entry = bodyLines[i];
    if (!entry) {
      i += 1;
      continue;
    }

    if (entry.text.trim().length === 0) {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fence = parseFenceOpening(entry.text);
    if (fence) {
      const codeLines: LineEntry[] = [entry];
      i += 1;
      while (i < bodyLines.length) {
        const next = bodyLines[i];
        if (!next) {
          break;
        }
        codeLines.push(next);
        i += 1;
        if (isFenceClosing(next.text, fence)) {
          break;
        }
      }
      blocks.push({ kind: 'code', fence, lines: codeLines });
      continue;
    }

    // 2. Markdown table block (header + delimiter + rows)
    const nextEntry = bodyLines[i + 1];
    if (looksLikeTableRow(entry.text) && nextEntry && isTableSeparatorLine(nextEntry.text)) {
      const headerLine = entry;
      const separatorLine = nextEntry;
      const bodyRows: LineEntry[] = [];
      i += 2;
      while (i < bodyLines.length) {
        const row = bodyLines[i];
        if (!row || row.text.trim().length === 0 || !looksLikeTableRow(row.text)) {
          break;
        }
        bodyRows.push(row);
        i += 1;
      }
      blocks.push({ kind: 'table', headerLine, separatorLine, bodyRows });
      continue;
    }

    // 3. Prose / list paragraph block
    const proseLines: LineEntry[] = [];
    while (i < bodyLines.length) {
      const cur = bodyLines[i];
      if (!cur || cur.text.trim().length === 0) {
        break;
      }
      if (parseFenceOpening(cur.text)) {
        break;
      }
      const peek = bodyLines[i + 1];
      if (looksLikeTableRow(cur.text) && peek && isTableSeparatorLine(peek.text)) {
        break;
      }
      proseLines.push(cur);
      i += 1;
    }
    if (proseLines.length > 0) {
      blocks.push({ kind: 'prose', lines: proseLines });
    }
  }

  return blocks;
}

interface EmittedPiece {
  text: string;
  startLine: number;
  endLine: number;
  /** Whether this piece is an atomic table or code block continuation (disables prose overlap prepend). */
  disableOverlapBefore: boolean;
  /** Trailing prose lines eligible for intra-section overlap into the next chunk. */
  overlapCandidates: LineEntry[];
}

function splitOversizedTable(
  block: Extract<SectionBlock, { kind: 'table' }>,
  maxTokens: number
): EmittedPiece[] {
  const headerText = `${block.headerLine.text}\n${block.separatorLine.text}`;
  const headerTokens = estimateTextTokens(headerText);

  if (block.bodyRows.length === 0) {
    return [
      {
        text: headerText,
        startLine: block.headerLine.lineNo,
        endLine: block.separatorLine.lineNo,
        disableOverlapBefore: true,
        overlapCandidates: []
      }
    ];
  }

  const pieces: EmittedPiece[] = [];
  let batchRows: LineEntry[] = [];
  let batchTokens = headerTokens;

  const flushTableBatch = (isFirstPiece: boolean): void => {
    if (batchRows.length === 0) {
      return;
    }
    const firstRow = batchRows[0];
    const lastRow = batchRows[batchRows.length - 1];
    if (!firstRow || !lastRow) {
      return;
    }
    const text = [
      block.headerLine.text,
      block.separatorLine.text,
      ...batchRows.map((r) => r.text)
    ].join('\n');
    pieces.push({
      text,
      startLine: isFirstPiece ? block.headerLine.lineNo : firstRow.lineNo,
      endLine: lastRow.lineNo,
      disableOverlapBefore: true,
      overlapCandidates: []
    });
    batchRows = [];
    batchTokens = headerTokens;
  };

  for (const row of block.bodyRows) {
    const rowTokens = estimateTextTokens(row.text) + 1;
    if (batchRows.length > 0 && batchTokens + rowTokens > maxTokens) {
      flushTableBatch(pieces.length === 0);
    }
    batchRows.push(row);
    batchTokens += rowTokens;
  }

  flushTableBatch(pieces.length === 0);
  return pieces;
}

function splitOversizedCodeBlock(
  block: Extract<SectionBlock, { kind: 'code' }>,
  maxTokens: number
): EmittedPiece[] {
  const lines = block.lines;
  const firstLine = lines[0];
  const lastLine = lines[lines.length - 1];
  if (!firstLine || !lastLine) {
    return [];
  }

  const hasClosing = lines.length > 1 && isFenceClosing(lastLine.text, block.fence);
  const closingText = hasClosing ? lastLine.text : block.fence.char.repeat(block.fence.length);
  const innerLines = hasClosing ? lines.slice(1, -1) : lines.slice(1);
  const wrapperTokens =
    estimateTextTokens(block.fence.openingLine) + estimateTextTokens(closingText) + 2;

  if (innerLines.length === 0) {
    return [
      {
        text: lines.map((l) => l.text).join('\n'),
        startLine: firstLine.lineNo,
        endLine: lastLine.lineNo,
        disableOverlapBefore: true,
        overlapCandidates: []
      }
    ];
  }

  const pieces: EmittedPiece[] = [];
  let batch: LineEntry[] = [];
  let batchTokens = wrapperTokens;

  const flush = (isFirst: boolean, isLast: boolean): void => {
    if (batch.length === 0) {
      return;
    }
    const startEntry = batch[0];
    const endEntry = batch[batch.length - 1];
    if (!startEntry || !endEntry) {
      return;
    }
    const text = [
      block.fence.openingLine,
      ...batch.map((l) => l.text),
      closingText
    ].join('\n');
    pieces.push({
      text,
      startLine: isFirst ? firstLine.lineNo : startEntry.lineNo,
      endLine: isLast && hasClosing ? lastLine.lineNo : endEntry.lineNo,
      disableOverlapBefore: true,
      overlapCandidates: []
    });
    batch = [];
    batchTokens = wrapperTokens;
  };

  for (let i = 0; i < innerLines.length; i += 1) {
    const line = innerLines[i];
    if (!line) {
      continue;
    }
    const lineTokens = estimateTextTokens(line.text) + 1;
    if (batch.length > 0 && batchTokens + lineTokens > maxTokens) {
      flush(pieces.length === 0, false);
    }
    batch.push(line);
    batchTokens += lineTokens;
  }

  flush(pieces.length === 0, true);
  return pieces;
}

function splitLongSingleLine(entry: LineEntry, maxTokens: number): EmittedPiece[] {
  // Split by sentence punctuation (CJK & Latin) first, then character budget fallback
  const sentenceRegex = /[^。！？；.!?\n]+[。！？；.!?]*/g;
  const segments: string[] = [];
  let match: RegExpExecArray | null = sentenceRegex.exec(entry.text);
  while (match !== null) {
    if (match[0].length > 0) {
      segments.push(match[0]);
    }
    match = sentenceRegex.exec(entry.text);
  }
  if (segments.length === 0) {
    segments.push(entry.text);
  }

  const pieces: EmittedPiece[] = [];
  let current = '';

  const pushCurrent = (): void => {
    const trimmed = current.trim();
    if (trimmed.length === 0) {
      current = '';
      return;
    }
    pieces.push({
      text: trimmed,
      startLine: entry.lineNo,
      endLine: entry.lineNo,
      disableOverlapBefore: false,
      overlapCandidates: [{ lineNo: entry.lineNo, text: trimmed }]
    });
    current = '';
  };

  for (const seg of segments) {
    const candidate = current.length === 0 ? seg : `${current}${seg}`;
    if (current.length > 0 && estimateTextTokens(candidate) > maxTokens) {
      pushCurrent();
    }

    if (estimateTextTokens(seg) > maxTokens) {
      // Character-level fallback for huge run-on strings without punctuation
      let start = 0;
      while (start < seg.length) {
        let end = Math.min(seg.length, start + Math.max(32, maxTokens * 2));
        while (end > start + 16 && estimateTextTokens(seg.slice(start, end)) > maxTokens) {
          end = start + Math.floor((end - start) * 0.75);
        }
        const slice = seg.slice(start, end).trim();
        if (slice.length > 0) {
          pieces.push({
            text: slice,
            startLine: entry.lineNo,
            endLine: entry.lineNo,
            disableOverlapBefore: false,
            overlapCandidates: [{ lineNo: entry.lineNo, text: slice }]
          });
        }
        start = end;
      }
      continue;
    }

    current = current.length === 0 ? seg : `${current}${seg}`;
  }

  pushCurrent();
  return pieces;
}

function splitOversizedProse(
  block: Extract<SectionBlock, { kind: 'prose' }>,
  maxTokens: number
): EmittedPiece[] {
  const pieces: EmittedPiece[] = [];
  let batch: LineEntry[] = [];
  let batchTokens = 0;

  const flush = (): void => {
    if (batch.length === 0) {
      return;
    }
    const first = batch[0];
    const last = batch[batch.length - 1];
    if (!first || !last) {
      return;
    }
    pieces.push({
      text: batch.map((l) => l.text).join('\n'),
      startLine: first.lineNo,
      endLine: last.lineNo,
      disableOverlapBefore: false,
      overlapCandidates: [...batch]
    });
    batch = [];
    batchTokens = 0;
  };

  for (const line of block.lines) {
    const lineTokens = estimateTextTokens(line.text) + 1;
    if (lineTokens > maxTokens) {
      flush();
      pieces.push(...splitLongSingleLine(line, maxTokens));
      continue;
    }
    if (batch.length > 0 && batchTokens + lineTokens > maxTokens) {
      flush();
    }
    batch.push(line);
    batchTokens += lineTokens;
  }

  flush();
  return pieces;
}

function selectOverlapLines(
  candidates: readonly LineEntry[],
  overlapBudgetTokens: number
): LineEntry[] {
  if (overlapBudgetTokens <= 0 || candidates.length === 0) {
    return [];
  }

  const chosen: LineEntry[] = [];
  let tokens = 0;

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const entry = candidates[i];
    if (!entry) {
      continue;
    }
    const entryTokens = estimateTextTokens(entry.text) + 1;
    if (chosen.length > 0 && tokens + entryTokens > overlapBudgetTokens) {
      break;
    }
    if (chosen.length === 0 && entryTokens > overlapBudgetTokens * 1.5) {
      // Take tail slice of a single long line to honor overlap budget
      const approxChars = Math.max(24, Math.min(entry.text.length, overlapBudgetTokens * 2));
      const tail = entry.text.slice(entry.text.length - approxChars).trim();
      if (tail.length > 0) {
        chosen.unshift({ lineNo: entry.lineNo, text: tail });
      }
      break;
    }
    chosen.unshift(entry);
    tokens += entryTokens;
  }

  return chosen;
}

/**
 * Structure-aware Markdown chunker with:
 * - Hierarchical H1..H6 section breadcrumbs (`sectionPath`) & stable `sectionId`
 * - Exact 1-based `startLine`/`endLine` traceability
 * - Atomic fenced code block & Markdown table preservation
 * - Automatic header + separator repetition when oversized tables span multiple chunks
 * - Intra-section sliding overlap (~64 tokens default)
 * - Contextual header prepending for FTS5 and dense vector indexing
 */
export function chunkMarkdownDocument(
  content: string,
  docCtx: ChunkDocumentContext,
  options: ChunkerOptions = {}
): ChunkedDocumentResult {
  const maxTokens = Math.max(40, options.maxTokens ?? DEFAULT_MAX_TOKENS);
  const targetTokens = Math.min(
    maxTokens,
    Math.max(30, options.targetTokens ?? Math.min(DEFAULT_TARGET_TOKENS, maxTokens))
  );
  const minTokens = Math.min(
    targetTokens,
    Math.max(16, options.minTokens ?? Math.min(DEFAULT_MIN_TOKENS, targetTokens))
  );
  const overlapTokens = Math.min(
    Math.floor(maxTokens / 3),
    Math.max(0, options.overlapTokens ?? DEFAULT_OVERLAP_TOKENS)
  );

  const rawSections = parseMarkdownSections(content, docCtx.title);
  if (rawSections.length === 0) {
    return { sections: [], chunks: [] };
  }

  const parsedSections: ParsedSection[] = [];
  const chunks: StructuredChunk[] = [];

  for (let secIdx = 0; secIdx < rawSections.length; secIdx += 1) {
    const sec = rawSections[secIdx];
    if (!sec) {
      continue;
    }

    const fullSectionLines: string[] = [];
    if (sec.headingLine) {
      fullSectionLines.push(sec.headingLine.text);
    }
    for (const line of sec.bodyLines) {
      fullSectionLines.push(line.text);
    }
    const sectionRawContent = fullSectionLines.join('\n').trim();

    parsedSections.push({
      sectionId: sec.sectionId,
      sectionPath: sec.sectionPath,
      heading: sec.heading,
      level: sec.level,
      startLine: sec.startLine,
      endLine: sec.endLine,
      rawContent: sectionRawContent
    });

    // Skip heading-only container sections when followed by deeper child subsections
    const nextSec = rawSections[secIdx + 1];
    if (sec.bodyLines.length === 0 && nextSec && nextSec.level > sec.level) {
      continue;
    }

    const blocks = parseSectionBlocks(sec.bodyLines);
    const atomicPieces: EmittedPiece[] = [];

    for (const block of blocks) {
      if (block.kind === 'table') {
        const fullTableText = [
          block.headerLine.text,
          block.separatorLine.text,
          ...block.bodyRows.map((r) => r.text)
        ].join('\n');
        const tableTokens = estimateTextTokens(fullTableText);
        if (tableTokens <= maxTokens) {
          const lastRow = block.bodyRows[block.bodyRows.length - 1];
          atomicPieces.push({
            text: fullTableText,
            startLine: block.headerLine.lineNo,
            endLine: lastRow ? lastRow.lineNo : block.separatorLine.lineNo,
            disableOverlapBefore: false,
            overlapCandidates: []
          });
        } else {
          atomicPieces.push(...splitOversizedTable(block, maxTokens));
        }
      } else if (block.kind === 'code') {
        const fullCodeText = block.lines.map((l) => l.text).join('\n');
        const codeTokens = estimateTextTokens(fullCodeText);
        const first = block.lines[0];
        const last = block.lines[block.lines.length - 1];
        if (codeTokens <= maxTokens && first && last) {
          atomicPieces.push({
            text: fullCodeText,
            startLine: first.lineNo,
            endLine: last.lineNo,
            disableOverlapBefore: false,
            overlapCandidates: []
          });
        } else {
          atomicPieces.push(...splitOversizedCodeBlock(block, maxTokens));
        }
      } else {
        const fullProseText = block.lines.map((l) => l.text).join('\n');
        const proseTokens = estimateTextTokens(fullProseText);
        const first = block.lines[0];
        const last = block.lines[block.lines.length - 1];
        if (proseTokens <= maxTokens && first && last) {
          atomicPieces.push({
            text: fullProseText,
            startLine: first.lineNo,
            endLine: last.lineNo,
            disableOverlapBefore: false,
            overlapCandidates: [...block.lines]
          });
        } else {
          atomicPieces.push(...splitOversizedProse(block, maxTokens));
        }
      }
    }

    // Handle heading-only leaf section
    if (atomicPieces.length === 0 && sec.headingLine) {
      const rawText = sec.headingLine.text;
      const contextualText = buildContextualText(docCtx, sec.sectionPath, rawText);
      chunks.push({
        chunkIndex: chunks.length,
        sectionId: sec.sectionId,
        sectionPath: sec.sectionPath,
        startLine: sec.headingLine.lineNo,
        endLine: sec.headingLine.lineNo,
        rawContent: rawText,
        contextualText,
        tokenCount: estimateTextTokens(rawText)
      });
      continue;
    }

    // Pack atomic pieces into target-sized chunks with intra-section overlap
    let curTexts: string[] = [];
    let curHasBody = false;
    let curStartLine: number | undefined;
    let curEndLine: number | undefined;
    let curTokens = 0;
    let curOverlapCandidates: LineEntry[] = [];
    let isFirstChunkInSection = true;

    const prependHeadingIfFirst = (): void => {
      if (isFirstChunkInSection && sec.headingLine && curTexts.length === 0) {
        curTexts.push(sec.headingLine.text);
        curStartLine = sec.headingLine.lineNo;
        curEndLine = sec.headingLine.lineNo;
        curTokens = estimateTextTokens(sec.headingLine.text);
      }
    };

    const flushChunk = (): LineEntry[] => {
      const savedOverlap = curOverlapCandidates;
      if (curTexts.length > 0 && curStartLine !== undefined && curEndLine !== undefined) {
        const rawText = curTexts.join('\n\n');
        const contextualText = buildContextualText(docCtx, sec.sectionPath, rawText);
        chunks.push({
          chunkIndex: chunks.length,
          sectionId: sec.sectionId,
          sectionPath: sec.sectionPath,
          startLine: curStartLine,
          endLine: curEndLine,
          rawContent: rawText,
          contextualText,
          tokenCount: estimateTextTokens(rawText)
        });
        isFirstChunkInSection = false;
      }
      curTexts = [];
      curHasBody = false;
      curStartLine = undefined;
      curEndLine = undefined;
      curTokens = 0;
      curOverlapCandidates = [];
      return savedOverlap;
    };

    for (const piece of atomicPieces) {
      prependHeadingIfFirst();
      const pieceTokens = estimateTextTokens(piece.text);

      // Avoid emitting a heading-only orphan chunk when the very first body piece is near maxTokens.
      const wouldExceedMax = curHasBody && curTokens + pieceTokens + 2 > maxTokens;
      const reachedSweetSpot =
        curHasBody && curTokens >= minTokens && curTokens + pieceTokens + 2 > targetTokens;

      if (wouldExceedMax || reachedSweetSpot) {
        const prevCandidates = flushChunk();
        if (!piece.disableOverlapBefore && overlapTokens > 0 && prevCandidates.length > 0) {
          const overlapLines = selectOverlapLines(prevCandidates, overlapTokens);
          if (overlapLines.length > 0) {
            const overlapText = overlapLines.map((l) => l.text).join('\n');
            const overlapTok = estimateTextTokens(overlapText);
            if (overlapTok + pieceTokens + 2 <= maxTokens) {
              const firstOv = overlapLines[0];
              const lastOv = overlapLines[overlapLines.length - 1];
              curTexts.push(overlapText);
              curStartLine = firstOv?.lineNo;
              curEndLine = lastOv?.lineNo;
              curTokens = overlapTok;
            }
          }
        }
      }

      curTexts.push(piece.text);
      curHasBody = true;
      curStartLine =
        curStartLine === undefined ? piece.startLine : Math.min(curStartLine, piece.startLine);
      curEndLine = curEndLine === undefined ? piece.endLine : Math.max(curEndLine, piece.endLine);
      curTokens += pieceTokens + (curTexts.length > 1 ? 2 : 0);
      curOverlapCandidates = piece.overlapCandidates;

      // If this piece came from an oversized table/code split, flush immediately so each
      // table slice remains cleanly bounded and retains its repeated header at the top.
      if (piece.disableOverlapBefore) {
        flushChunk();
      }
    }

    flushChunk();
  }

  return { sections: parsedSections, chunks };
}
