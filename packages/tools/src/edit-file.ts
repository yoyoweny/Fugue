import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@consumagent/protocol';
import {
  atomicWriteFile,
  withMutationLock,
  writePreEditSnapshot
} from './file-mutation.js';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';
import {
  computeSha256,
  formatNumberedLines,
  splitFileLines
} from './utils.js';

export type EditMatchLevel = 'L1_EXACT' | 'L2_NORMALIZED';

export interface RollbackSnapshotOptions {
  workspaceRoot?: string;
  fileHashTracker?: Map<string, string>;
}

export interface RollbackSnapshotResult {
  restoredPath: string;
  fileSha256: string;
}

interface RawLine {
  text: string;
  eol: string;
  startOffset: number;
  endOffset: number;
}

interface ParsedTarget {
  lines: string[];
  hasTrailingNewline: boolean;
}

interface NormalizedMatchOutcome {
  status: 'unique' | 'ambiguous' | 'none';
  newContent?: string;
  matchLines?: number[];
}

function parseRawLines(content: string): RawLine[] {
  const result: RawLine[] = [];
  let cursor = 0;

  while (cursor < content.length) {
    const lfIdx = content.indexOf('\n', cursor);
    if (lfIdx === -1) {
      result.push({
        text: content.slice(cursor),
        eol: '',
        startOffset: cursor,
        endOffset: content.length
      });
      break;
    }

    const isCrlf = lfIdx > cursor && content[lfIdx - 1] === '\r';
    const textEnd = isCrlf ? lfIdx - 1 : lfIdx;
    result.push({
      text: content.slice(cursor, textEnd),
      eol: isCrlf ? '\r\n' : '\n',
      startOffset: cursor,
      endOffset: lfIdx + 1
    });
    cursor = lfIdx + 1;
  }

  return result;
}

function parseTargetLines(text: string): ParsedTarget {
  if (text.length === 0) {
    return { lines: [], hasTrailingNewline: false };
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const hasTrailingNewline = normalized.endsWith('\n');
  const lines = normalized.split('\n');
  if (hasTrailingNewline) {
    lines.pop();
  }
  return { lines, hasTrailingNewline };
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  if (needle.length === 0) {
    return [];
  }
  const indices: number[] = [];
  let fromIndex = 0;
  while (fromIndex <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, fromIndex);
    if (idx === -1) {
      break;
    }
    indices.push(idx);
    fromIndex = idx + 1;
  }
  return indices;
}

function detectFileEol(content: string, preferredLines?: readonly RawLine[]): string {
  if (preferredLines !== undefined) {
    for (const line of preferredLines) {
      if (line.eol === '\r\n') {
        return '\r\n';
      }
      if (line.eol === '\n') {
        return '\n';
      }
    }
  }
  return content.includes('\r\n') ? '\r\n' : '\n';
}

function longestCommonPrefix(a: string, b: string): string {
  const maxLen = Math.min(a.length, b.length);
  let i = 0;
  while (i < maxLen && a[i] === b[i]) {
    i += 1;
  }
  return a.slice(0, i);
}

function leadingWhitespace(line: string): string {
  const match = /^[ \t]*/.exec(line);
  return match?.[0] ?? '';
}

function computeCommonIndent(lines: readonly string[]): string {
  let common: string | undefined;
  for (const line of lines) {
    if (line.trim().length === 0) {
      continue;
    }
    const ws = leadingWhitespace(line);
    common = common === undefined ? ws : longestCommonPrefix(common, ws);
    if (common.length === 0) {
      break;
    }
  }
  return common ?? '';
}

function dedentLines(lines: readonly string[]): {
  commonIndent: string;
  dedented: string[];
  hasNonBlank: boolean;
} {
  let hasNonBlank = false;
  for (const line of lines) {
    if (line.trim().length > 0) {
      hasNonBlank = true;
      break;
    }
  }
  const commonIndent = computeCommonIndent(lines);
  const dedented = lines.map((line) => {
    if (line.trim().length === 0) {
      return '';
    }
    return line.slice(commonIndent.length);
  });
  return { commonIndent, dedented, hasNonBlank };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function detectRelativeIndentUnit(dedentedLines: readonly string[]): string | undefined {
  let hasTabs = false;
  let hasSpaces = false;
  let spaceGcd = 0;

  for (const line of dedentedLines) {
    if (line.length === 0) {
      continue;
    }
    const ws = leadingWhitespace(line);
    if (ws.length === 0) {
      continue;
    }
    if (/^\t+$/.test(ws)) {
      hasTabs = true;
    } else if (/^ +$/.test(ws)) {
      hasSpaces = true;
      spaceGcd = spaceGcd === 0 ? ws.length : gcd(spaceGcd, ws.length);
    } else {
      return undefined;
    }
  }

  if (hasTabs && hasSpaces) {
    return undefined;
  }
  if (hasTabs) {
    return '\t';
  }
  if (hasSpaces && spaceGcd > 0) {
    return ' '.repeat(spaceGcd);
  }
  return undefined;
}

function normalizeByIndentUnit(
  dedentedLines: readonly string[],
  unit: string
): string[] | undefined {
  const unitLen = unit.length;
  if (unitLen === 0) {
    return undefined;
  }

  const normalized: string[] = [];
  for (const line of dedentedLines) {
    if (line.length === 0) {
      normalized.push('');
      continue;
    }
    const ws = leadingWhitespace(line);
    if (ws.length === 0) {
      normalized.push(line);
      continue;
    }
    if (ws.length % unitLen !== 0) {
      return undefined;
    }
    const levels = ws.length / unitLen;
    if (unit.repeat(levels) !== ws) {
      return undefined;
    }
    normalized.push(`${'\t'.repeat(levels)}${line.slice(ws.length)}`);
  }
  return normalized;
}

function tryCrlfNormalizedMatch(
  originalContent: string,
  target: string,
  replacement: string
): NormalizedMatchOutcome {
  const normChars: string[] = [];
  const normStartOffsets: number[] = [];
  const normEndOffsets: number[] = [];

  for (let i = 0; i < originalContent.length; i++) {
    const ch = originalContent[i];
    if (ch === '\r' && originalContent[i + 1] === '\n') {
      normChars.push('\n');
      normStartOffsets.push(i);
      normEndOffsets.push(i + 2);
      i += 1;
    } else if (ch !== undefined) {
      normChars.push(ch);
      normStartOffsets.push(i);
      normEndOffsets.push(i + 1);
    }
  }

  const normContent = normChars.join('');
  const normTarget = target.replace(/\r\n/g, '\n');
  const indices = findAllOccurrences(normContent, normTarget);

  if (indices.length === 0) {
    return { status: 'none' };
  }
  if (indices.length > 1) {
    return {
      status: 'ambiguous',
      matchLines: indices.map((idx) => lineNumberAtOffset(normContent, idx))
    };
  }

  const matchIdx = indices[0];
  if (matchIdx === undefined) {
    return { status: 'none' };
  }

  const origStart = normStartOffsets[matchIdx];
  const origEnd = normEndOffsets[matchIdx + normTarget.length - 1];
  if (origStart === undefined || origEnd === undefined) {
    return { status: 'none' };
  }

  const matchedSlice = originalContent.slice(origStart, origEnd);
  const fileEol = matchedSlice.includes('\r\n')
    ? '\r\n'
    : originalContent.includes('\r\n')
      ? '\r\n'
      : '\n';
  const adaptedReplacement = replacement
    .replace(/\r\n/g, '\n')
    .replace(/\n/g, fileEol);

  return {
    status: 'unique',
    newContent:
      originalContent.slice(0, origStart) +
      adaptedReplacement +
      originalContent.slice(origEnd)
  };
}

function reindentReplacement(
  replacement: string,
  targetCommonIndent: string,
  matchedCommonIndent: string,
  fileEol: string,
  unitConversion?: { fromUnit: string; toUnit: string }
): string {
  if (replacement.length === 0) {
    return '';
  }

  const parsed = parseTargetLines(replacement);
  const transformedLines = parsed.lines.map((line) => {
    if (line.trim().length === 0) {
      return '';
    }

    const prefixToStrip = longestCommonPrefix(
      leadingWhitespace(line),
      targetCommonIndent
    );
    let remainder = line.slice(prefixToStrip.length);

    if (unitConversion !== undefined && unitConversion.fromUnit !== unitConversion.toUnit) {
      const ws = leadingWhitespace(remainder);
      const fromUnit = unitConversion.fromUnit;
      let count = 0;
      while (
        fromUnit.length > 0 &&
        remainder.slice(count * fromUnit.length, (count + 1) * fromUnit.length) === fromUnit
      ) {
        count += 1;
      }
      if (count > 0 && count * fromUnit.length <= ws.length) {
        remainder =
          unitConversion.toUnit.repeat(count) + remainder.slice(count * fromUnit.length);
      }
    }

    return `${matchedCommonIndent}${remainder}`;
  });

  const joined = transformedLines.join(fileEol);
  return parsed.hasTrailingNewline ? `${joined}${fileEol}` : joined;
}

function tryIndentNormalizedMatch(
  originalContent: string,
  target: string,
  replacement: string
): NormalizedMatchOutcome {
  const rawLines = parseRawLines(originalContent);
  const parsedTarget = parseTargetLines(target);
  const windowSize = parsedTarget.lines.length;

  if (windowSize === 0 || windowSize > rawLines.length) {
    return { status: 'none' };
  }

  const targetInfo = dedentLines(parsedTarget.lines);
  if (!targetInfo.hasNonBlank) {
    return { status: 'none' };
  }

  // Pass 1: Exact relative-indentation match after stripping common indentation offset.
  interface CandidateMatch {
    startIdx: number;
    matchedCommonIndent: string;
    unitConversion?: { fromUnit: string; toUnit: string };
  }

  const exactIndentMatches: CandidateMatch[] = [];
  for (let start = 0; start <= rawLines.length - windowSize; start++) {
    const windowTexts: string[] = [];
    for (let k = 0; k < windowSize; k++) {
      const row = rawLines[start + k];
      if (row !== undefined) {
        windowTexts.push(row.text);
      }
    }
    const windowInfo = dedentLines(windowTexts);
    if (windowInfo.dedented.length !== targetInfo.dedented.length) {
      continue;
    }

    let equal = true;
    for (let k = 0; k < windowSize; k++) {
      if (windowInfo.dedented[k] !== targetInfo.dedented[k]) {
        equal = false;
        break;
      }
    }
    if (equal) {
      exactIndentMatches.push({
        startIdx: start,
        matchedCommonIndent: windowInfo.commonIndent
      });
    }
  }

  let selectedMatches = exactIndentMatches;

  // Pass 2: Tab-vs-space indent-unit normalized match (only if Pass 1 found 0 matches).
  if (selectedMatches.length === 0) {
    const targetUnit = detectRelativeIndentUnit(targetInfo.dedented);
    const targetCanonical =
      targetUnit !== undefined
        ? normalizeByIndentUnit(targetInfo.dedented, targetUnit)
        : undefined;

    if (targetUnit !== undefined && targetCanonical !== undefined) {
      const unitMatches: CandidateMatch[] = [];
      for (let start = 0; start <= rawLines.length - windowSize; start++) {
        const windowTexts: string[] = [];
        for (let k = 0; k < windowSize; k++) {
          const row = rawLines[start + k];
          if (row !== undefined) {
            windowTexts.push(row.text);
          }
        }
        const windowInfo = dedentLines(windowTexts);
        const windowUnit = detectRelativeIndentUnit(windowInfo.dedented);
        if (windowUnit === undefined) {
          continue;
        }
        const windowCanonical = normalizeByIndentUnit(windowInfo.dedented, windowUnit);
        if (windowCanonical === undefined || windowCanonical.length !== targetCanonical.length) {
          continue;
        }

        let equal = true;
        for (let k = 0; k < windowSize; k++) {
          if (windowCanonical[k] !== targetCanonical[k]) {
            equal = false;
            break;
          }
        }
        if (equal) {
          unitMatches.push({
            startIdx: start,
            matchedCommonIndent: windowInfo.commonIndent,
            unitConversion: { fromUnit: targetUnit, toUnit: windowUnit }
          });
        }
      }
      selectedMatches = unitMatches;
    }
  }

  if (selectedMatches.length === 0) {
    return { status: 'none' };
  }
  if (selectedMatches.length > 1) {
    return {
      status: 'ambiguous',
      matchLines: selectedMatches.map((m) => m.startIdx + 1)
    };
  }

  const match = selectedMatches[0];
  if (match === undefined) {
    return { status: 'none' };
  }

  const firstRaw = rawLines[match.startIdx];
  const lastRaw = rawLines[match.startIdx + windowSize - 1];
  if (firstRaw === undefined || lastRaw === undefined) {
    return { status: 'none' };
  }

  const matchedSliceLines = rawLines.slice(match.startIdx, match.startIdx + windowSize);
  const fileEol = detectFileEol(originalContent, matchedSliceLines);

  const spanStart = firstRaw.startOffset;
  const spanEnd = parsedTarget.hasTrailingNewline
    ? lastRaw.endOffset
    : lastRaw.startOffset + lastRaw.text.length;

  const formattedReplacement = reindentReplacement(
    replacement,
    targetInfo.commonIndent,
    match.matchedCommonIndent,
    fileEol,
    match.unitConversion
  );

  return {
    status: 'unique',
    newContent:
      originalContent.slice(0, spanStart) +
      formattedReplacement +
      originalContent.slice(spanEnd)
  };
}

function bigramDiceSimilarity(aRaw: string, bRaw: string): number {
  const a = aRaw.trim().slice(0, 200);
  const b = bRaw.trim().slice(0, 200);

  if (a === b) {
    return a.length === 0 ? 0.5 : 1;
  }
  if (a.length === 0 || b.length === 0) {
    return 0;
  }
  if (a.length === 1 || b.length === 1) {
    return a.includes(b) || b.includes(a) ? 0.5 : 0;
  }

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const gram = a.slice(i, i + 2);
    bigramsA.set(gram, (bigramsA.get(gram) ?? 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const gram = b.slice(i, i + 2);
    const count = bigramsA.get(gram);
    if (count !== undefined && count > 0) {
      intersection += 1;
      bigramsA.set(gram, count - 1);
    }
  }

  return (2 * intersection) / (a.length - 1 + (b.length - 1));
}

function buildClosestRegionDiagnostic(
  content: string,
  target: string,
  contextRadius = 20
): { startLine: number; endLine: number; score: number; snippet: string } {
  const fileLines = splitFileLines(content);
  if (fileLines.length === 0) {
    return {
      startLine: 1,
      endLine: 1,
      score: 0,
      snippet: '(file is empty)'
    };
  }

  const targetLines = splitFileLines(target);
  const sampledIndices: number[] = [];
  for (let i = 0; i < targetLines.length; i++) {
    const line = targetLines[i];
    if (line !== undefined && line.trim().length > 0) {
      sampledIndices.push(i);
    }
  }

  // Cap sampled target lines for O(N) responsiveness on huge files.
  const maxSamples = 15;
  const activeIndices: number[] = [];
  if (sampledIndices.length <= maxSamples) {
    activeIndices.push(...sampledIndices);
  } else {
    for (let s = 0; s < maxSamples; s++) {
      const idx = Math.round((s * (sampledIndices.length - 1)) / (maxSamples - 1));
      const targetIdx = sampledIndices[idx];
      if (targetIdx !== undefined) {
        activeIndices.push(targetIdx);
      }
    }
  }

  const windowSize = Math.max(1, Math.min(targetLines.length || 1, fileLines.length));
  let bestStart = 0;
  let bestEnd = windowSize - 1;
  let bestScore = -1;

  if (activeIndices.length > 0) {
    for (let start = 0; start <= fileLines.length - windowSize; start++) {
      let sum = 0;
      for (const relIdx of activeIndices) {
        const targetLine = targetLines[relIdx] ?? '';
        const candidateIdx = Math.min(start + relIdx, fileLines.length - 1);
        const fileLine = fileLines[candidateIdx] ?? '';
        sum += bigramDiceSimilarity(targetLine, fileLine);
      }
      const avgScore = sum / activeIndices.length;
      if (avgScore > bestScore) {
        bestScore = avgScore;
        bestStart = start;
        bestEnd = start + windowSize - 1;
      }
    }

    // Also check single best line match in case line insertions/deletions shifted the block.
    let singleBestLine = 0;
    let singleBestScore = -1;
    for (let i = 0; i < fileLines.length; i++) {
      const fileLine = fileLines[i] ?? '';
      for (const relIdx of activeIndices) {
        const targetLine = targetLines[relIdx] ?? '';
        const score = bigramDiceSimilarity(targetLine, fileLine);
        if (score > singleBestScore) {
          singleBestScore = score;
          singleBestLine = i;
        }
      }
    }

    if (singleBestScore > bestScore * 1.25 && bestScore < 0.35) {
      bestScore = singleBestScore;
      bestStart = singleBestLine;
      bestEnd = singleBestLine;
    }
  } else {
    bestScore = 0;
  }

  const snippetStartIdx = Math.max(0, bestStart - contextRadius);
  const snippetEndIdx = Math.min(fileLines.length - 1, bestEnd + contextRadius);
  const snippetLines = fileLines.slice(snippetStartIdx, snippetEndIdx + 1);

  return {
    startLine: snippetStartIdx + 1,
    endLine: snippetEndIdx + 1,
    score: Math.max(0, bestScore),
    snippet: formatNumberedLines(snippetLines, snippetStartIdx + 1)
  };
}

/**
 * Atomically restores a file from a previously created Copy-on-Write snapshot.
 */
export async function rollbackSnapshot(
  snapshotPath: string,
  targetPath: string,
  options?: RollbackSnapshotOptions
): Promise<RollbackSnapshotResult> {
  const resolvedTarget =
    options?.workspaceRoot !== undefined
      ? await assertPathInSandbox(options.workspaceRoot, targetPath, 'write')
      : path.resolve(targetPath);

  const snapshotBytes = await fs.readFile(snapshotPath);
  const existingStat = await fs.stat(resolvedTarget).catch(() => undefined);
  await fs.mkdir(path.dirname(resolvedTarget), { recursive: true });
  await atomicWriteFile(
    resolvedTarget,
    snapshotBytes,
    existingStat !== undefined ? existingStat.mode & 0o777 : undefined
  );

  const fileSha256 = computeSha256(snapshotBytes);
  options?.fileHashTracker?.set(resolvedTarget, fileSha256);

  return {
    restoredPath: resolvedTarget,
    fileSha256
  };
}

export function createEditFileTool(): SandboxedTool {
  return {
    definition: {
      name: 'edit_file',
      description:
        'Apply a targeted text replacement to an existing UTF-8 file inside the project workspace. Enforces optimistic concurrency control (OCC), 3-level tolerant matching (exact, line-ending/indentation normalized, and line-similarity diagnostic fallback), copy-on-write snapshot backup, and atomic replacement.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Relative or workspace-contained path of the file to edit.'
          },
          target: {
            type: 'string',
            description: 'Exact existing text block to replace.'
          },
          replacement: {
            type: 'string',
            description: 'Replacement text block (may be empty to delete target).'
          }
        },
        required: ['path', 'target', 'replacement'],
        additionalProperties: false
      },
      defaultPermission: 'ask_user',
      readOnly: false
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      if (ctx.signal?.aborted) {
        return { ok: false, output: 'ABORTED: edit_file was aborted.' };
      }

      const rawPath = args['path'];
      const target = args['target'];
      const replacement = args['replacement'];

      if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "path" must be a non-empty string.'
        };
      }
      if (typeof target !== 'string' || target.length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "target" must be a non-empty string.'
        };
      }
      if (typeof replacement !== 'string') {
        return {
          ok: false,
          output: 'INVALID_ARGS: "replacement" must be a string.'
        };
      }

      let canonicalPath: string;
      try {
        canonicalPath = await assertPathInSandbox(ctx.workspaceRoot, rawPath, 'write');
      } catch (err) {
        if (err instanceof SandboxViolationError) {
          return { ok: false, output: `${err.code}: ${err.message}` };
        }
        return {
          ok: false,
          output: `SANDBOX_ERROR: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      try {
        return await withMutationLock(
          ctx,
          canonicalPath,
          async (): Promise<ToolExecutionResult> => {
            if (ctx.signal?.aborted) {
              return { ok: false, output: 'ABORTED: edit_file was aborted.' };
            }

            let originalStat: Stats;
            try {
              originalStat = await fs.stat(canonicalPath);
            } catch (err) {
              const code = (err as NodeJS.ErrnoException).code;
              if (code === 'ENOENT') {
                return {
                  ok: false,
                  output: `FILE_NOT_FOUND: Cannot edit non-existent file: ${rawPath}`
                };
              }
              return {
                ok: false,
                output: `FS_ERROR: Unable to stat "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            if (!originalStat.isFile()) {
              return {
                ok: false,
                output: `NOT_A_FILE: Path is not a regular file: ${rawPath}`
              };
            }

            let originalBuffer: Buffer;
            try {
              originalBuffer = await fs.readFile(canonicalPath);
            } catch (err) {
              return {
                ok: false,
                output: `FS_ERROR: Failed to read "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            if (originalBuffer.includes(0)) {
              return {
                ok: false,
                output: `BINARY_FILE_REJECTED: Refusing to edit binary file containing NUL bytes: ${rawPath}`
              };
            }

            const currentSha256 = computeSha256(originalBuffer);
            const originalContent = originalBuffer.toString('utf8');

            // Optimistic Concurrency Control (OCC)
            const trackedSha256 = ctx.fileHashTracker?.get(canonicalPath);
            if (trackedSha256 !== undefined && trackedSha256 !== currentSha256) {
              const diagnostic = buildClosestRegionDiagnostic(originalContent, target, 20);
              return {
                ok: false,
                fileSha256: currentSha256,
                output: [
                  `STALE_FILE_STATE: "${rawPath}" was modified on disk since your last read.`,
                  `Expected sha256: ${trackedSha256}`,
                  `Current sha256:  ${currentSha256}`,
                  `Latest surrounding lines (${diagnostic.startLine}-${diagnostic.endLine}):`,
                  '',
                  diagnostic.snippet
                ].join('\n')
              };
            }

            // Level 1: Exact byte/string unique match
            let newContent: string | undefined;
            let matchLevel: EditMatchLevel | undefined;

            const exactIndices = findAllOccurrences(originalContent, target);
            if (exactIndices.length > 1) {
              const matchLines = exactIndices.map((idx) =>
                lineNumberAtOffset(originalContent, idx)
              );
              return {
                ok: false,
                fileSha256: currentSha256,
                output: `AMBIGUOUS_MATCH: Found ${exactIndices.length} exact occurrences of target in "${rawPath}" (lines ${matchLines.join(', ')}). Include at least 3 surrounding context lines above and below to uniquely identify the edit target.`
              };
            }

            if (exactIndices.length === 1) {
              const matchIdx = exactIndices[0];
              if (matchIdx !== undefined) {
                newContent =
                  originalContent.slice(0, matchIdx) +
                  replacement +
                  originalContent.slice(matchIdx + target.length);
                matchLevel = 'L1_EXACT';
              }
            }

            // Level 2: CRLF/LF and common indentation normalized unique match
            if (newContent === undefined) {
              const crlfOutcome = tryCrlfNormalizedMatch(
                originalContent,
                target,
                replacement
              );
              if (crlfOutcome.status === 'ambiguous') {
                return {
                  ok: false,
                  fileSha256: currentSha256,
                  output: `AMBIGUOUS_MATCH: Found ${crlfOutcome.matchLines?.length ?? 2} line-ending-normalized occurrences of target in "${rawPath}" (lines ${(crlfOutcome.matchLines ?? []).join(', ')}). Include at least 3 surrounding context lines above and below to uniquely identify the edit target.`
                };
              }
              if (crlfOutcome.status === 'unique' && crlfOutcome.newContent !== undefined) {
                newContent = crlfOutcome.newContent;
                matchLevel = 'L2_NORMALIZED';
              }
            }

            if (newContent === undefined) {
              const indentOutcome = tryIndentNormalizedMatch(
                originalContent,
                target,
                replacement
              );
              if (indentOutcome.status === 'ambiguous') {
                return {
                  ok: false,
                  fileSha256: currentSha256,
                  output: `AMBIGUOUS_MATCH: Found ${indentOutcome.matchLines?.length ?? 2} indentation-normalized occurrences of target in "${rawPath}" (lines ${(indentOutcome.matchLines ?? []).join(', ')}). Include at least 3 surrounding context lines above and below to uniquely identify the edit target.`
                };
              }
              if (
                indentOutcome.status === 'unique' &&
                indentOutcome.newContent !== undefined
              ) {
                newContent = indentOutcome.newContent;
                matchLevel = 'L2_NORMALIZED';
              }
            }

            // Level 3: Line-similarity closest region diagnostic (+/- 20 lines)
            if (newContent === undefined || matchLevel === undefined) {
              const diagnostic = buildClosestRegionDiagnostic(originalContent, target, 20);
              return {
                ok: false,
                fileSha256: currentSha256,
                output: [
                  `TARGET_NOT_FOUND: Failed to locate target in "${rawPath}" after L1 (exact) and L2 (line-ending & indentation normalized) matching.`,
                  `Closest matching region (lines ${diagnostic.startLine}-${diagnostic.endLine}, similarity ${Math.round(diagnostic.score * 100)}%):`,
                  '',
                  diagnostic.snippet
                ].join('\n')
              };
            }

            // Copy-on-Write snapshot before atomic replacement
            let snapshotPath: string;
            try {
              snapshotPath = await writePreEditSnapshot(
                ctx.snapshotDir,
                ctx.runId,
                canonicalPath,
                originalBuffer,
                currentSha256
              );
            } catch (err) {
              return {
                ok: false,
                fileSha256: currentSha256,
                output: `SNAPSHOT_ERROR: Failed to write pre-edit snapshot for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            // Atomic write via same-directory temporary file + fs.rename
            const newBuffer = Buffer.from(newContent, 'utf8');
            try {
              await atomicWriteFile(canonicalPath, newBuffer, originalStat.mode & 0o777);
            } catch (err) {
              return {
                ok: false,
                snapshotPath,
                fileSha256: currentSha256,
                output: `WRITE_ERROR: Atomic write failed for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            const newSha256 = computeSha256(newBuffer);
            ctx.fileHashTracker?.set(canonicalPath, newSha256);

            return {
              ok: true,
              snapshotPath,
              fileSha256: newSha256,
              output: `Edited "${rawPath}" successfully (match=${matchLevel}, sha256=${newSha256.slice(0, 12)}, snapshot=${snapshotPath}).`
            };
          }
        );
      } catch (err) {
        if (ctx.signal?.aborted) {
          return { ok: false, output: 'ABORTED: edit_file was aborted while awaiting file lease.' };
        }
        return {
          ok: false,
          output: `FILE_LEASE_ERROR: Failed to acquire write lease for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  };
}
