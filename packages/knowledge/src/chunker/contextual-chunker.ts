import { parseMarkdownSections, parseSectionBlocks } from './heading-parser.js';
import {
  selectOverlapLines,
  splitOversizedCodeBlock,
  splitOversizedProse,
  splitOversizedTable
} from './table-splitter.js';
import {
  buildContextualText,
  estimateTextTokens,
  type ChunkDocumentContext,
  type ChunkedDocumentResult,
  type ChunkerOptions,
  type EmittedPiece,
  type LineEntry,
  type ParsedSection,
  type StructuredChunk
} from './types.js';

const DEFAULT_MIN_TOKENS = 400;
const DEFAULT_TARGET_TOKENS = 550;
const DEFAULT_MAX_TOKENS = 750;
const DEFAULT_OVERLAP_TOKENS = 64;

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
