import type { ParsedTarget, RawLine } from './types.js';

export function parseRawLines(content: string): RawLine[] {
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

export function parseTargetLines(text: string): ParsedTarget {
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

export function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

export function findAllOccurrences(haystack: string, needle: string): number[] {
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

export function detectFileEol(content: string, preferredLines?: readonly RawLine[]): string {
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

export function longestCommonPrefix(a: string, b: string): string {
  const maxLen = Math.min(a.length, b.length);
  let i = 0;
  while (i < maxLen && a[i] === b[i]) {
    i += 1;
  }
  return a.slice(0, i);
}

export function leadingWhitespace(line: string): string {
  const match = /^[ \t]*/.exec(line);
  return match?.[0] ?? '';
}

export function computeCommonIndent(lines: readonly string[]): string {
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

export function dedentLines(lines: readonly string[]): {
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

export function detectRelativeIndentUnit(dedentedLines: readonly string[]): string | undefined {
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

export function normalizeByIndentUnit(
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

export function reindentReplacement(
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

    const prefixToStrip = longestCommonPrefix(leadingWhitespace(line), targetCommonIndent);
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
