import type { SyntaxToken, SyntaxTokenType } from './types.js';

export function pushToken(tokens: SyntaxToken[], type: SyntaxTokenType, text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    tokens.push({ type, text });
  }
}

export function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

export function isIdentChar(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

export function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

export function isHexDigit(ch: string): boolean {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

export function readNumberEnd(line: string, start: number): number {
  let i = start;
  const len = line.length;
  if (line[i] === '0' && (line[i + 1] === 'x' || line[i + 1] === 'X')) {
    i += 2;
    while (i < len && (isHexDigit(line[i] ?? '') || line[i] === '_')) i += 1;
    return i;
  }
  while (i < len && (isDigit(line[i] ?? '') || line[i] === '_')) i += 1;
  if (line[i] === '.' && isDigit(line[i + 1] ?? '')) {
    i += 1;
    while (i < len && (isDigit(line[i] ?? '') || line[i] === '_')) i += 1;
  }
  if ((line[i] === 'e' || line[i] === 'E') && i < len) {
    const sign = line[i + 1];
    let j = i + 1;
    if (sign === '+' || sign === '-') j += 1;
    if (isDigit(line[j] ?? '')) {
      i = j;
      while (i < len && (isDigit(line[i] ?? '') || line[i] === '_')) i += 1;
    }
  }
  return i;
}

export function readQuotedEnd(line: string, start: number, quote: string): number {
  let i = start + 1;
  const len = line.length;
  while (i < len) {
    const ch = line[i] ?? '';
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return len;
}

export function nextNonSpaceChar(line: string, index: number): string {
  let i = index;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
  return line[i] ?? '';
}
