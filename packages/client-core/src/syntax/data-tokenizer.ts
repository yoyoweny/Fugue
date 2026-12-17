import {
  isDigit,
  isIdentChar,
  isIdentStart,
  nextNonSpaceChar,
  pushToken,
  readNumberEnd,
  readQuotedEnd
} from './scan-helpers.js';
import type { SyntaxToken } from './types.js';

export function tokenizeJsonLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;
  while (i < len) {
    const ch = line[i] ?? '';
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(tokens, 'comment', line.slice(i));
      break;
    }
    if (ch === '"') {
      const end = readQuotedEnd(line, i, '"');
      const isKey = nextNonSpaceChar(line, end) === ':';
      pushToken(tokens, isKey ? 'prop' : 'string', line.slice(i, end));
      i = end;
      continue;
    }
    if ((ch === '-' && isDigit(line[i + 1] ?? '')) || isDigit(ch)) {
      const end = readNumberEnd(line, ch === '-' ? i + 1 : i);
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < len && isIdentChar(line[end] ?? '')) end += 1;
      const word = line.slice(i, end);
      pushToken(tokens, word === 'true' || word === 'false' || word === 'null' ? 'keyword' : 'plain', word);
      i = end;
      continue;
    }
    if ('{}[],:'.includes(ch)) {
      pushToken(tokens, 'op', ch);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', ch);
    i += 1;
  }
  return tokens;
}

function tokenizeYamlValue(segment: string, tokens: SyntaxToken[]): void {
  let i = 0;
  const len = segment.length;
  while (i < len) {
    const ch = segment[i] ?? '';
    if (ch === '#' && (i === 0 || segment[i - 1] === ' ' || segment[i - 1] === '\t')) {
      pushToken(tokens, 'comment', segment.slice(i));
      break;
    }
    if (ch === '"' || ch === "'") {
      const end = readQuotedEnd(segment, i, ch);
      pushToken(tokens, 'string', segment.slice(i, end));
      i = end;
      continue;
    }
    if ((ch === '-' && isDigit(segment[i + 1] ?? '')) || isDigit(ch)) {
      const end = readNumberEnd(segment, ch === '-' ? i + 1 : i);
      pushToken(tokens, 'number', segment.slice(i, end));
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < len && isIdentChar(segment[end] ?? '')) end += 1;
      const word = segment.slice(i, end);
      const lower = word.toLowerCase();
      pushToken(
        tokens,
        lower === 'true' || lower === 'false' || lower === 'null' || lower === 'yes' || lower === 'no'
          ? 'keyword'
          : 'plain',
        word
      );
      i = end;
      continue;
    }
    pushToken(tokens, 'plain', ch);
    i += 1;
  }
}

export function tokenizeYamlOrTomlLine(line: string, lang: 'yaml' | 'toml'): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const trimmedStart = line.length - line.trimStart().length;
  if (trimmedStart > 0) pushToken(tokens, 'plain', line.slice(0, trimmedStart));
  const rest = line.slice(trimmedStart);
  if (!rest) return tokens;
  if (rest.startsWith('#')) {
    pushToken(tokens, 'comment', rest);
    return tokens;
  }
  if (lang === 'toml' && rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close > 0) {
      pushToken(tokens, 'type', rest.slice(0, close + 1));
      if (close + 1 < rest.length) pushToken(tokens, 'plain', rest.slice(close + 1));
      return tokens;
    }
  }

  const sep = lang === 'toml' ? '=' : ':';
  const sepIdx = rest.indexOf(sep);
  if (sepIdx > 0 && !rest.startsWith('"') && !rest.startsWith("'")) {
    const keyPart = rest.slice(0, sepIdx);
    if (/^-?\s*[A-Za-z0-9_.-]+(\s+[A-Za-z0-9_.-]+)?\s*$/.test(keyPart)) {
      const dashMatch = /^(\s*-\s+)(.*)$/.exec(keyPart);
      if (dashMatch) {
        pushToken(tokens, 'op', dashMatch[1] ?? '');
        pushToken(tokens, 'prop', dashMatch[2] ?? '');
      } else {
        pushToken(tokens, 'prop', keyPart);
      }
      pushToken(tokens, 'op', sep);
      tokenizeYamlValue(rest.slice(sepIdx + 1), tokens);
      return tokens;
    }
  }

  tokenizeYamlValue(rest, tokens);
  return tokens;
}

export function tokenizeMarkdownLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  if (/^\s*#{1,6}\s/.test(line)) {
    pushToken(tokens, 'keyword', line);
    return tokens;
  }
  if (/^\s*```/.test(line) || /^\s*>\s?/.test(line)) {
    pushToken(tokens, 'comment', line);
    return tokens;
  }
  let i = 0;
  const len = line.length;
  while (i < len) {
    const ch = line[i] ?? '';
    if (ch === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i) {
        pushToken(tokens, 'string', line.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    if (ch === '[' || ch === ']' || ch === '(' || ch === ')') {
      pushToken(tokens, 'op', ch);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', ch);
    i += 1;
  }
  return tokens;
}
