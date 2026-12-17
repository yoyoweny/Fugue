import {
  isDigit,
  isHexDigit,
  nextNonSpaceChar,
  pushToken,
  readNumberEnd,
  readQuotedEnd
} from './scan-helpers.js';
import type { MultilineSyntaxState, SyntaxToken } from './types.js';

function tokenizeHtmlTag(tag: string, tokens: SyntaxToken[]): void {
  let i = 0;
  const len = tag.length;
  if (tag.startsWith('</')) {
    pushToken(tokens, 'op', '</');
    i = 2;
  } else if (tag.startsWith('<')) {
    pushToken(tokens, 'op', '<');
    i = 1;
  }

  const nameStart = i;
  while (i < len && /[A-Za-z0-9:_-]/.test(tag[i] ?? '')) i += 1;
  if (i > nameStart) pushToken(tokens, 'keyword', tag.slice(nameStart, i));

  while (i < len) {
    const ch = tag[i] ?? '';
    if (ch === '"' || ch === "'") {
      const end = readQuotedEnd(tag, i, ch);
      pushToken(tokens, 'string', tag.slice(i, end));
      i = end;
      continue;
    }
    if (tag.startsWith('/>', i)) {
      pushToken(tokens, 'op', '/>');
      i += 2;
      continue;
    }
    if (ch === '>' || ch === '=') {
      pushToken(tokens, 'op', ch);
      i += 1;
      continue;
    }
    if (/[A-Za-z_:@-]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_:@.-]/.test(tag[end] ?? '')) end += 1;
      pushToken(tokens, 'prop', tag.slice(i, end));
      i = end;
      continue;
    }
    pushToken(tokens, 'plain', ch);
    i += 1;
  }
}

export function tokenizeHtmlLine(
  line: string,
  state: MultilineSyntaxState
): { tokens: SyntaxToken[]; nextState: MultilineSyntaxState } {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;
  let curState = state;

  while (i < len) {
    if (curState.kind === 'block_comment') {
      const closeIdx = line.indexOf(curState.close, i);
      if (closeIdx < 0) {
        pushToken(tokens, 'comment', line.slice(i));
        return { tokens, nextState: curState };
      }
      pushToken(tokens, 'comment', line.slice(i, closeIdx + curState.close.length));
      i = closeIdx + curState.close.length;
      curState = { kind: 'none' };
      continue;
    }
    if (line.startsWith('<!--', i)) {
      const closeIdx = line.indexOf('-->', i + 4);
      if (closeIdx < 0) {
        pushToken(tokens, 'comment', line.slice(i));
        return { tokens, nextState: { kind: 'block_comment', close: '-->' } };
      }
      pushToken(tokens, 'comment', line.slice(i, closeIdx + 3));
      i = closeIdx + 3;
      continue;
    }
    if (line[i] === '<') {
      const endTag = line.indexOf('>', i + 1);
      const tagSlice = endTag >= 0 ? line.slice(i, endTag + 1) : line.slice(i);
      tokenizeHtmlTag(tagSlice, tokens);
      i += tagSlice.length;
      continue;
    }
    const nextLt = line.indexOf('<', i);
    if (nextLt < 0) {
      pushToken(tokens, 'plain', line.slice(i));
      break;
    }
    pushToken(tokens, 'plain', line.slice(i, nextLt));
    i = nextLt;
  }
  return { tokens, nextState: curState };
}

export function tokenizeCssLine(
  line: string,
  state: MultilineSyntaxState
): { tokens: SyntaxToken[]; nextState: MultilineSyntaxState } {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;
  let curState = state;

  while (i < len) {
    if (curState.kind === 'block_comment') {
      const closeIdx = line.indexOf('*/', i);
      if (closeIdx < 0) {
        pushToken(tokens, 'comment', line.slice(i));
        return { tokens, nextState: curState };
      }
      pushToken(tokens, 'comment', line.slice(i, closeIdx + 2));
      i = closeIdx + 2;
      curState = { kind: 'none' };
      continue;
    }
    const ch = line[i] ?? '';
    if (ch === '/' && line[i + 1] === '*') {
      const closeIdx = line.indexOf('*/', i + 2);
      if (closeIdx < 0) {
        pushToken(tokens, 'comment', line.slice(i));
        return { tokens, nextState: { kind: 'block_comment', close: '*/' } };
      }
      pushToken(tokens, 'comment', line.slice(i, closeIdx + 2));
      i = closeIdx + 2;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(tokens, 'comment', line.slice(i));
      break;
    }
    if (ch === '"' || ch === "'") {
      const end = readQuotedEnd(line, i, ch);
      pushToken(tokens, 'string', line.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '@') {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_-]/.test(line[end] ?? '')) end += 1;
      pushToken(tokens, 'keyword', line.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '#' && isHexDigit(line[i + 1] ?? '')) {
      let end = i + 1;
      while (end < len && isHexDigit(line[end] ?? '')) end += 1;
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }
    if (isDigit(ch)) {
      let end = readNumberEnd(line, i);
      while (end < len && /[a-zA-Z%]/.test(line[end] ?? '')) end += 1;
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }
    if ((ch === '-' && line[i + 1] === '-') || /[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_-]/.test(line[end] ?? '')) end += 1;
      const word = line.slice(i, end);
      const after = nextNonSpaceChar(line, end);
      if (word.startsWith('--') || after === ':') pushToken(tokens, 'prop', word);
      else if (after === '(') pushToken(tokens, 'fn', word);
      else pushToken(tokens, 'plain', word);
      i = end;
      continue;
    }
    if ('{}();:,.>+~'.includes(ch)) {
      pushToken(tokens, 'op', ch);
      i += 1;
      continue;
    }
    pushToken(tokens, 'plain', ch);
    i += 1;
  }
  return { tokens, nextState: curState };
}
