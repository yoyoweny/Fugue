import {
  dedentLines,
  detectFileEol,
  detectRelativeIndentUnit,
  findAllOccurrences,
  lineNumberAtOffset,
  normalizeByIndentUnit,
  parseRawLines,
  parseTargetLines,
  reindentReplacement
} from './indent-utils.js';
import type { NormalizedMatchOutcome } from './types.js';

export function tryCrlfNormalizedMatch(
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
  const adaptedReplacement = replacement.replace(/\r\n/g, '\n').replace(/\n/g, fileEol);

  return {
    status: 'unique',
    newContent:
      originalContent.slice(0, origStart) +
      adaptedReplacement +
      originalContent.slice(origEnd)
  };
}

export function tryIndentNormalizedMatch(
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

  interface CandidateMatch {
    startIdx: number;
    matchedCommonIndent: string;
    unitConversion?: { fromUnit: string; toUnit: string };
  }

  // Pass 1: Exact relative-indentation match after stripping common indentation offset.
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
