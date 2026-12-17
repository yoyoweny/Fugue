import { isFenceClosing } from './heading-parser.js';
import {
  estimateTextTokens,
  type EmittedPiece,
  type LineEntry,
  type SectionBlock
} from './types.js';

export function splitOversizedTable(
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

export function splitOversizedCodeBlock(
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

export function splitOversizedProse(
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

export function selectOverlapLines(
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
