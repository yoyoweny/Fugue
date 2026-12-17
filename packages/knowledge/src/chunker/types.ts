import type { TemporalDocStatus } from '@fugue/protocol';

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

export interface LineEntry {
  lineNo: number; // 1-based inclusive
  text: string;
}

export interface RawSection {
  sectionId: string;
  sectionPath: string;
  heading: string;
  level: number;
  headingLine?: LineEntry;
  bodyLines: LineEntry[];
  startLine: number;
  endLine: number;
}

export interface FenceMarker {
  char: '`' | '~';
  length: number;
  openingLine: string;
}

export type SectionBlock =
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

export interface EmittedPiece {
  text: string;
  startLine: number;
  endLine: number;
  /** Whether this piece is an atomic table or code block continuation (disables prose overlap prepend). */
  disableOverlapBefore: boolean;
  /** Trailing prose lines eligible for intra-section overlap into the next chunk. */
  overlapCandidates: LineEntry[];
}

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
