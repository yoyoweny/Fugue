import { tokenizeJsonLine, tokenizeMarkdownLine, tokenizeYamlOrTomlLine } from './data-tokenizer.js';
import { resolveLanguageKeywords, resolveLanguageTypes } from './keyword-sets.js';
import { detectSyntaxLanguage } from './language-detect.js';
import { tokenizeCssLine, tokenizeHtmlLine } from './markup-tokenizer.js';
import {
  isDigit,
  isIdentChar,
  isIdentStart,
  nextNonSpaceChar,
  pushToken,
  readNumberEnd,
  readQuotedEnd
} from './scan-helpers.js';
import {
  MAX_HIGHLIGHT_LINE_LENGTH,
  MAX_HIGHLIGHT_LINES,
  type MultilineSyntaxState,
  type SyntaxLanguage,
  type SyntaxToken
} from './types.js';

export function tokenizeCodeLineStateful(
  line: string,
  lang: SyntaxLanguage,
  state: MultilineSyntaxState = { kind: 'none' }
): { tokens: SyntaxToken[]; nextState: MultilineSyntaxState } {
  if (lang === 'plain' || line.length > MAX_HIGHLIGHT_LINE_LENGTH) {
    return { tokens: line ? [{ type: 'plain', text: line }] : [], nextState: state };
  }
  if (lang === 'json') return { tokens: tokenizeJsonLine(line), nextState: { kind: 'none' } };
  if (lang === 'yaml' || lang === 'toml') {
    return { tokens: tokenizeYamlOrTomlLine(line, lang), nextState: { kind: 'none' } };
  }
  if (lang === 'markdown') return { tokens: tokenizeMarkdownLine(line), nextState: { kind: 'none' } };
  if (lang === 'html') return tokenizeHtmlLine(line, state);
  if (lang === 'css') return tokenizeCssLine(line, state);

  const tokens: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;
  let curState = state;
  const isHashCommentLang = lang === 'python' || lang === 'shell';
  const isSlashCommentLang =
    lang === 'typescript' || lang === 'javascript' || lang === 'rust' || lang === 'go';
  const isSql = lang === 'sql';
  const keywords = resolveLanguageKeywords(lang);
  const types = resolveLanguageTypes(lang);

  while (i < len) {
    if (curState.kind === 'block_comment' || curState.kind === 'multiline_string') {
      const target = curState.kind === 'block_comment' ? curState.close : curState.quote;
      const tokType = curState.kind === 'block_comment' ? 'comment' : 'string';
      const closeIdx = line.indexOf(target, i);
      if (closeIdx < 0) {
        pushToken(tokens, tokType, line.slice(i));
        return { tokens, nextState: curState };
      }
      pushToken(tokens, tokType, line.slice(i, closeIdx + target.length));
      i = closeIdx + target.length;
      curState = { kind: 'none' };
      continue;
    }

    const ch = line[i] ?? '';
    if (isSlashCommentLang && ch === '/' && line[i + 1] === '/') {
      pushToken(tokens, 'comment', line.slice(i));
      break;
    }
    if ((isSlashCommentLang || isSql) && ch === '/' && line[i + 1] === '*') {
      const closeIdx = line.indexOf('*/', i + 2);
      if (closeIdx < 0) {
        pushToken(tokens, 'comment', line.slice(i));
        return { tokens, nextState: { kind: 'block_comment', close: '*/' } };
      }
      pushToken(tokens, 'comment', line.slice(i, closeIdx + 2));
      i = closeIdx + 2;
      continue;
    }
    if (isSql && ch === '-' && line[i + 1] === '-') {
      pushToken(tokens, 'comment', line.slice(i));
      break;
    }
    if (isHashCommentLang && ch === '#') {
      pushToken(tokens, 'comment', line.slice(i));
      break;
    }

    if (lang === 'python' && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
      const triple = line.slice(i, i + 3);
      const closeIdx = line.indexOf(triple, i + 3);
      if (closeIdx < 0) {
        pushToken(tokens, 'string', line.slice(i));
        return { tokens, nextState: { kind: 'multiline_string', quote: triple } };
      }
      pushToken(tokens, 'string', line.slice(i, closeIdx + 3));
      i = closeIdx + 3;
      continue;
    }

    if ((lang === 'typescript' || lang === 'javascript' || lang === 'go') && ch === '`') {
      let j = i + 1;
      let closed = false;
      while (j < len) {
        if (lang !== 'go' && line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === '`') {
          j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      pushToken(tokens, 'string', line.slice(i, j));
      if (!closed) return { tokens, nextState: { kind: 'multiline_string', quote: '`' } };
      i = j;
      continue;
    }

    if (lang === 'rust' && ch === "'") {
      if (isIdentStart(line[i + 1] ?? '') && line[i + 2] !== "'") {
        let end = i + 2;
        while (end < len && isIdentChar(line[end] ?? '')) end += 1;
        pushToken(tokens, 'type', line.slice(i, end));
        i = end;
        continue;
      }
      const end = readQuotedEnd(line, i, "'");
      pushToken(tokens, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const end = readQuotedEnd(line, i, ch);
      pushToken(tokens, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    if (lang === 'shell' && ch === '$') {
      let end = i + 1;
      if (line[end] === '{') {
        const close = line.indexOf('}', end + 1);
        end = close >= 0 ? close + 1 : len;
      } else {
        while (end < len && isIdentChar(line[end] ?? '')) end += 1;
      }
      pushToken(tokens, 'prop', line.slice(i, end));
      i = end;
      continue;
    }

    if ((lang === 'python' || lang === 'typescript') && ch === '@' && isIdentStart(line[i + 1] ?? '')) {
      let end = i + 2;
      while (end < len && (isIdentChar(line[end] ?? '') || line[end] === '.')) end += 1;
      pushToken(tokens, 'fn', line.slice(i, end));
      i = end;
      continue;
    }

    if (isDigit(ch)) {
      const end = readNumberEnd(line, i);
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }

    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < len && isIdentChar(line[end] ?? '')) end += 1;
      const word = line.slice(i, end);
      const lookup = isSql ? word.toUpperCase() : word;
      const prevChar = i > 0 ? (line[i - 1] ?? '') : '';
      const after = nextNonSpaceChar(line, end);
      const firstChar = word[0];

      if (keywords.has(lookup)) {
        pushToken(tokens, 'keyword', word);
      } else if (types && types.has(lookup)) {
        pushToken(tokens, 'type', word);
      } else if (
        after === '(' ||
        (lang === 'rust' && line[end] === '!' && nextNonSpaceChar(line, end + 1) === '(')
      ) {
        pushToken(tokens, 'fn', word);
      } else if (prevChar === '.' && after !== '(') {
        pushToken(tokens, 'prop', word);
      } else if (
        (lang === 'typescript' || lang === 'javascript' || lang === 'rust' || lang === 'go' || lang === 'python') &&
        word.length > 1 &&
        firstChar !== undefined &&
        firstChar >= 'A' &&
        firstChar <= 'Z' &&
        /[a-z]/.test(word)
      ) {
        pushToken(tokens, 'type', word);
      } else {
        pushToken(tokens, 'plain', word);
      }
      i = end;
      continue;
    }

    if ('=+-*/%&|!<>?:;.,()[]{}'.includes(ch)) {
      pushToken(tokens, 'op', ch);
      i += 1;
      continue;
    }

    pushToken(tokens, 'plain', ch);
    i += 1;
  }

  return { tokens, nextState: curState };
}

export function tokenizeCodeLine(line: string, langOrHint?: SyntaxLanguage | string): SyntaxToken[] {
  const lang = detectSyntaxLanguage(langOrHint);
  return tokenizeCodeLineStateful(line, lang, { kind: 'none' }).tokens;
}

export function tokenizeCodeBlock(source: string, langOrHint?: SyntaxLanguage | string): SyntaxToken[][] {
  const lang = detectSyntaxLanguage(langOrHint);
  const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lang === 'plain' || lines.length > MAX_HIGHLIGHT_LINES) {
    return lines.map((line) => (line ? [{ type: 'plain', text: line }] : []));
  }
  let state: MultilineSyntaxState = { kind: 'none' };
  const result: SyntaxToken[][] = [];
  for (const line of lines) {
    const out = tokenizeCodeLineStateful(line, lang, state);
    result.push(out.tokens);
    state = out.nextState;
  }
  return result;
}

export const tokenizeSingleLine = tokenizeCodeLine;
export const tokenizeCodeLines = tokenizeCodeBlock;
