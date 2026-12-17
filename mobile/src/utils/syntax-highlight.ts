/**
 * Pure TypeScript zero-dependency lexical syntax tokenizer for Fugue Go v0.8.
 * Kept 100% free of `react-native` / `expo-*` imports so Node Vitest can unit-test directly.
 */

export type SyntaxLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'rust'
  | 'go'
  | 'json'
  | 'css'
  | 'html'
  | 'yaml'
  | 'toml'
  | 'markdown'
  | 'shell'
  | 'sql'
  | 'plain';

export type SyntaxTokenType =
  | 'keyword'
  | 'string'
  | 'number'
  | 'comment'
  | 'fn'
  | 'type'
  | 'prop'
  | 'op'
  | 'plain';

export interface SyntaxToken {
  type: SyntaxTokenType;
  text: string;
}

export type MultilineSyntaxState =
  | { kind: 'none' }
  | { kind: 'block_comment'; close: string }
  | { kind: 'multiline_string'; quote: string };

const MAX_HIGHLIGHT_LINES = 4500;
const MAX_HIGHLIGHT_LINE_LENGTH = 1400;

const KNOWN_SYNTAX_LANGUAGES = new Set<string>([
  'typescript',
  'javascript',
  'python',
  'rust',
  'go',
  'json',
  'css',
  'html',
  'yaml',
  'toml',
  'markdown',
  'shell',
  'sql',
  'plain'
]);

export function detectSyntaxLanguage(filePathOrLang?: string): SyntaxLanguage {
  if (!filePathOrLang) {
    return 'plain';
  }
  const clean = filePathOrLang.trim().toLowerCase();
  if (!clean) {
    return 'plain';
  }
  if (KNOWN_SYNTAX_LANGUAGES.has(clean)) {
    return clean as SyntaxLanguage;
  }

  const base = clean.split('/').pop() ?? clean;
  if (base === 'dockerfile' || base === 'makefile') {
    return 'shell';
  }
  if (base === '.env' || base.startsWith('.env.')) {
    return 'shell';
  }

  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot + 1) : base;

  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
    case 'typescript':
    case 'kt':
    case 'kts':
    case 'kotlin':
    case 'swift':
    case 'java':
    case 'dart':
    case 'c':
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'h':
    case 'hpp':
    case 'cs':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
    case 'javascript':
      return 'javascript';
    case 'py':
    case 'pyi':
    case 'python':
      return 'python';
    case 'rs':
    case 'rust':
      return 'rust';
    case 'go':
    case 'golang':
      return 'go';
    case 'json':
    case 'jsonc':
    case 'json5':
      return 'json';
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
    case 'vue':
    case 'svelte':
      return 'html';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'toml':
      return 'toml';
    case 'md':
    case 'mdx':
    case 'markdown':
      return 'markdown';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'shell':
    case 'console':
      return 'shell';
    case 'sql':
      return 'sql';
    default:
      return 'plain';
  }
}

export function formatSyntaxLanguageLabel(langOrHint?: SyntaxLanguage | string): string {
  const raw = (langOrHint ?? '').trim().toLowerCase();
  switch (raw) {
    case 'tsx':
      return 'TSX';
    case 'jsx':
      return 'JSX';
    case 'kt':
    case 'kts':
    case 'kotlin':
      return 'Kotlin';
    case 'swift':
      return 'Swift';
    case 'java':
      return 'Java';
    case 'dart':
      return 'Dart';
    case 'c':
      return 'C';
    case 'cc':
    case 'cpp':
    case 'cxx':
    case 'hpp':
      return 'C++';
    case 'cs':
      return 'C#';
    case 'mermaid':
      return 'Mermaid';
    case 'svg':
      return 'SVG';
    case 'diff':
    case 'patch':
      return 'Diff';
  }

  const lang = detectSyntaxLanguage(langOrHint);
  switch (lang) {
    case 'typescript':
      return 'TypeScript';
    case 'javascript':
      return 'JavaScript';
    case 'python':
      return 'Python';
    case 'rust':
      return 'Rust';
    case 'go':
      return 'Go';
    case 'json':
      return 'JSON';
    case 'css':
      return 'CSS';
    case 'html':
      return 'HTML';
    case 'yaml':
      return 'YAML';
    case 'toml':
      return 'TOML';
    case 'markdown':
      return 'Markdown';
    case 'shell':
      return 'Shell';
    case 'sql':
      return 'SQL';
    case 'plain':
    default:
      return raw ? raw : 'Plain Text';
  }
}

const TS_JS_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'fun',
  'func',
  'function',
  'get',
  'guard',
  'if',
  'implements',
  'import',
  'in',
  'infer',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'let',
  'namespace',
  'new',
  'nil',
  'null',
  'of',
  'override',
  'package',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'set',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'val',
  'var',
  'void',
  'when',
  'while',
  'with',
  'yield'
]);

const TS_JS_TYPES = new Set([
  'Array',
  'Boolean',
  'Date',
  'Error',
  'Map',
  'Number',
  'Object',
  'Partial',
  'Pick',
  'Omit',
  'Promise',
  'Readonly',
  'ReadonlyArray',
  'ReadonlySet',
  'Record',
  'RegExp',
  'Required',
  'Set',
  'String',
  'Symbol',
  'any',
  'bigint',
  'boolean',
  'never',
  'number',
  'object',
  'string',
  'symbol',
  'unknown'
]);

const PYTHON_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'case',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'match',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield'
]);

const PYTHON_TYPES = new Set([
  'Any',
  'Callable',
  'Dict',
  'List',
  'Optional',
  'Sequence',
  'Set',
  'Tuple',
  'Union',
  'bool',
  'bytes',
  'dict',
  'float',
  'int',
  'list',
  'object',
  'set',
  'str',
  'tuple'
]);

const RUST_KEYWORDS = new Set([
  'Self',
  'as',
  'async',
  'await',
  'break',
  'const',
  'continue',
  'crate',
  'dyn',
  'else',
  'enum',
  'extern',
  'false',
  'fn',
  'for',
  'if',
  'impl',
  'in',
  'let',
  'loop',
  'match',
  'mod',
  'move',
  'mut',
  'pub',
  'ref',
  'return',
  'self',
  'static',
  'struct',
  'super',
  'trait',
  'true',
  'type',
  'unsafe',
  'use',
  'where',
  'while'
]);

const RUST_TYPES = new Set([
  'Arc',
  'Box',
  'Duration',
  'HashMap',
  'HashSet',
  'Instant',
  'Mutex',
  'Option',
  'Path',
  'PathBuf',
  'Rc',
  'Result',
  'String',
  'Vec',
  'bool',
  'char',
  'f32',
  'f64',
  'i8',
  'i16',
  'i32',
  'i64',
  'i128',
  'isize',
  'str',
  'u8',
  'u16',
  'u32',
  'u64',
  'u128',
  'usize'
]);

const GO_KEYWORDS = new Set([
  'break',
  'case',
  'chan',
  'const',
  'continue',
  'default',
  'defer',
  'else',
  'fallthrough',
  'false',
  'for',
  'func',
  'go',
  'goto',
  'if',
  'import',
  'interface',
  'iota',
  'map',
  'nil',
  'package',
  'range',
  'return',
  'select',
  'struct',
  'switch',
  'true',
  'type',
  'var'
]);

const GO_TYPES = new Set([
  'any',
  'bool',
  'byte',
  'comparable',
  'error',
  'float32',
  'float64',
  'int',
  'int8',
  'int16',
  'int32',
  'int64',
  'rune',
  'string',
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'uintptr'
]);

const SHELL_KEYWORDS = new Set([
  'case',
  'do',
  'done',
  'elif',
  'else',
  'esac',
  'export',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'local',
  'readonly',
  'return',
  'set',
  'shift',
  'then',
  'unset',
  'until',
  'while'
]);

const SQL_KEYWORDS = new Set([
  'ADD',
  'ALL',
  'ALTER',
  'AND',
  'AS',
  'ASC',
  'BEGIN',
  'BETWEEN',
  'BY',
  'CASE',
  'COMMIT',
  'CREATE',
  'DEFAULT',
  'DELETE',
  'DESC',
  'DISTINCT',
  'DROP',
  'ELSE',
  'END',
  'EXISTS',
  'FOREIGN',
  'FROM',
  'GROUP',
  'HAVING',
  'IF',
  'IN',
  'INDEX',
  'INNER',
  'INSERT',
  'INTO',
  'IS',
  'JOIN',
  'KEY',
  'LEFT',
  'LIKE',
  'LIMIT',
  'NOT',
  'NULL',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'OUTER',
  'PRAGMA',
  'PRIMARY',
  'REFERENCES',
  'RIGHT',
  'ROLLBACK',
  'SELECT',
  'SET',
  'TABLE',
  'THEN',
  'TRANSACTION',
  'UNION',
  'UNIQUE',
  'UPDATE',
  'VALUES',
  'WHEN',
  'WHERE',
  'WITH'
]);

const SQL_TYPES = new Set([
  'BIGINT',
  'BLOB',
  'BOOLEAN',
  'CHAR',
  'DATE',
  'DATETIME',
  'DECIMAL',
  'DOUBLE',
  'FLOAT',
  'INT',
  'INTEGER',
  'JSON',
  'JSONB',
  'NUMERIC',
  'REAL',
  'SERIAL',
  'SMALLINT',
  'TEXT',
  'TIMESTAMP',
  'UUID',
  'VARCHAR'
]);

function pushToken(tokens: SyntaxToken[], type: SyntaxTokenType, text: string): void {
  if (!text) {
    return;
  }
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    tokens.push({ type, text });
  }
}

function isIdentStart(ch: string): boolean {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    ch === '_' ||
    ch === '$'
  );
}

function isIdentChar(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isHexDigit(ch: string): boolean {
  return (
    isDigit(ch) ||
    (ch >= 'a' && ch <= 'f') ||
    (ch >= 'A' && ch <= 'F')
  );
}

function readNumberEnd(line: string, start: number): number {
  let i = start;
  const len = line.length;
  if (line[i] === '0' && (line[i + 1] === 'x' || line[i + 1] === 'X')) {
    i += 2;
    while (i < len && (isHexDigit(line[i] ?? '') || line[i] === '_')) {
      i += 1;
    }
    return i;
  }
  while (i < len && (isDigit(line[i] ?? '') || line[i] === '_')) {
    i += 1;
  }
  if (line[i] === '.' && isDigit(line[i + 1] ?? '')) {
    i += 1;
    while (i < len && (isDigit(line[i] ?? '') || line[i] === '_')) {
      i += 1;
    }
  }
  if ((line[i] === 'e' || line[i] === 'E') && i < len) {
    const sign = line[i + 1];
    let j = i + 1;
    if (sign === '+' || sign === '-') {
      j += 1;
    }
    if (isDigit(line[j] ?? '')) {
      i = j;
      while (i < len && (isDigit(line[i] ?? '') || line[i] === '_')) {
        i += 1;
      }
    }
  }
  return i;
}

function readQuotedEnd(line: string, start: number, quote: string): number {
  let i = start + 1;
  const len = line.length;
  while (i < len) {
    const ch = line[i] ?? '';
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i += 1;
  }
  return len;
}

function nextNonSpaceChar(line: string, index: number): string {
  let i = index;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
    i += 1;
  }
  return line[i] ?? '';
}

function tokenizeJsonLine(line: string): SyntaxToken[] {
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
      while (end < len && isIdentChar(line[end] ?? '')) {
        end += 1;
      }
      const word = line.slice(i, end);
      pushToken(
        tokens,
        word === 'true' || word === 'false' || word === 'null' ? 'keyword' : 'plain',
        word
      );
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
      while (end < len && isIdentChar(segment[end] ?? '')) {
        end += 1;
      }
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

function tokenizeYamlOrTomlLine(line: string, lang: 'yaml' | 'toml'): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const trimmedStart = line.length - line.trimStart().length;
  if (trimmedStart > 0) {
    pushToken(tokens, 'plain', line.slice(0, trimmedStart));
  }
  const rest = line.slice(trimmedStart);
  if (!rest) {
    return tokens;
  }
  if (rest.startsWith('#')) {
    pushToken(tokens, 'comment', rest);
    return tokens;
  }
  if (lang === 'toml' && rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close > 0) {
      pushToken(tokens, 'type', rest.slice(0, close + 1));
      if (close + 1 < rest.length) {
        pushToken(tokens, 'plain', rest.slice(close + 1));
      }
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
      const valPart = rest.slice(sepIdx + 1);
      tokenizeYamlValue(valPart, tokens);
      return tokens;
    }
  }

  tokenizeYamlValue(rest, tokens);
  return tokens;
}

function tokenizeMarkdownLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  if (/^\s*#{1,6}\s/.test(line)) {
    pushToken(tokens, 'keyword', line);
    return tokens;
  }
  if (/^\s*```/.test(line)) {
    pushToken(tokens, 'comment', line);
    return tokens;
  }
  if (/^\s*>\s?/.test(line)) {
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
  while (i < len && /[A-Za-z0-9:_-]/.test(tag[i] ?? '')) {
    i += 1;
  }
  if (i > nameStart) {
    pushToken(tokens, 'keyword', tag.slice(nameStart, i));
  }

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
      while (end < len && /[A-Za-z0-9_:@.-]/.test(tag[end] ?? '')) {
        end += 1;
      }
      pushToken(tokens, 'prop', tag.slice(i, end));
      i = end;
      continue;
    }
    pushToken(tokens, 'plain', ch);
    i += 1;
  }
}

function tokenizeHtmlLine(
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

function tokenizeCssLine(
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
      while (end < len && /[A-Za-z0-9_-]/.test(line[end] ?? '')) {
        end += 1;
      }
      pushToken(tokens, 'keyword', line.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '#' && isHexDigit(line[i + 1] ?? '')) {
      let end = i + 1;
      while (end < len && isHexDigit(line[end] ?? '')) {
        end += 1;
      }
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }
    if (isDigit(ch)) {
      let end = readNumberEnd(line, i);
      while (end < len && /[a-zA-Z%]/.test(line[end] ?? '')) {
        end += 1;
      }
      pushToken(tokens, 'number', line.slice(i, end));
      i = end;
      continue;
    }
    if ((ch === '-' && line[i + 1] === '-') || /[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_-]/.test(line[end] ?? '')) {
        end += 1;
      }
      const word = line.slice(i, end);
      const after = nextNonSpaceChar(line, end);
      if (word.startsWith('--') || after === ':') {
        pushToken(tokens, 'prop', word);
      } else if (after === '(') {
        pushToken(tokens, 'fn', word);
      } else {
        pushToken(tokens, 'plain', word);
      }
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

export function tokenizeCodeLineStateful(
  line: string,
  lang: SyntaxLanguage,
  state: MultilineSyntaxState = { kind: 'none' }
): { tokens: SyntaxToken[]; nextState: MultilineSyntaxState } {
  if (lang === 'plain' || line.length > MAX_HIGHLIGHT_LINE_LENGTH) {
    return { tokens: line ? [{ type: 'plain', text: line }] : [], nextState: state };
  }
  if (lang === 'json') {
    return { tokens: tokenizeJsonLine(line), nextState: { kind: 'none' } };
  }
  if (lang === 'yaml' || lang === 'toml') {
    return { tokens: tokenizeYamlOrTomlLine(line, lang), nextState: { kind: 'none' } };
  }
  if (lang === 'markdown') {
    return { tokens: tokenizeMarkdownLine(line), nextState: { kind: 'none' } };
  }
  if (lang === 'html') {
    return tokenizeHtmlLine(line, state);
  }
  if (lang === 'css') {
    return tokenizeCssLine(line, state);
  }

  const tokens: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;
  let curState = state;

  const isHashCommentLang = lang === 'python' || lang === 'shell';
  const isSlashCommentLang =
    lang === 'typescript' || lang === 'javascript' || lang === 'rust' || lang === 'go';
  const isSql = lang === 'sql';

  const keywords =
    lang === 'typescript' || lang === 'javascript'
      ? TS_JS_KEYWORDS
      : lang === 'python'
        ? PYTHON_KEYWORDS
        : lang === 'rust'
          ? RUST_KEYWORDS
          : lang === 'go'
            ? GO_KEYWORDS
            : lang === 'shell'
              ? SHELL_KEYWORDS
              : SQL_KEYWORDS;

  const types =
    lang === 'typescript' || lang === 'javascript'
      ? TS_JS_TYPES
      : lang === 'python'
        ? PYTHON_TYPES
        : lang === 'rust'
          ? RUST_TYPES
          : lang === 'go'
            ? GO_TYPES
            : lang === 'sql'
              ? SQL_TYPES
              : null;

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

    if (curState.kind === 'multiline_string') {
      const closeIdx = line.indexOf(curState.quote, i);
      if (closeIdx < 0) {
        pushToken(tokens, 'string', line.slice(i));
        return { tokens, nextState: curState };
      }
      pushToken(tokens, 'string', line.slice(i, closeIdx + curState.quote.length));
      i = closeIdx + curState.quote.length;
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
      if (!closed) {
        return { tokens, nextState: { kind: 'multiline_string', quote: '`' } };
      }
      i = j;
      continue;
    }

    if (lang === 'rust' && ch === "'") {
      if (isIdentStart(line[i + 1] ?? '') && line[i + 2] !== "'") {
        let end = i + 2;
        while (end < len && isIdentChar(line[end] ?? '')) {
          end += 1;
        }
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
        while (end < len && isIdentChar(line[end] ?? '')) {
          end += 1;
        }
      }
      pushToken(tokens, 'prop', line.slice(i, end));
      i = end;
      continue;
    }

    if ((lang === 'python' || lang === 'typescript') && ch === '@' && isIdentStart(line[i + 1] ?? '')) {
      let end = i + 2;
      while (end < len && (isIdentChar(line[end] ?? '') || line[end] === '.')) {
        end += 1;
      }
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
      while (end < len && isIdentChar(line[end] ?? '')) {
        end += 1;
      }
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
        (lang === 'typescript' ||
          lang === 'javascript' ||
          lang === 'rust' ||
          lang === 'go' ||
          lang === 'python') &&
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

/**
 * Tokenizes a single code line (`SyntaxToken[]`). Accepts either a `SyntaxLanguage` or raw hint (`'ts'`, `'file.py'`).
 */
export function tokenizeCodeLine(
  line: string,
  langOrHint?: SyntaxLanguage | string
): SyntaxToken[] {
  const lang = detectSyntaxLanguage(langOrHint);
  return tokenizeCodeLineStateful(line, lang, { kind: 'none' }).tokens;
}

/**
 * Tokenizes an entire multi-line code block (`SyntaxToken[][]`) while preserving block-comment & template-literal state.
 */
export function tokenizeCodeBlock(
  source: string,
  langOrHint?: SyntaxLanguage | string
): SyntaxToken[][] {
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

/** Desktop-compatible aliases */
export const tokenizeSingleLine = tokenizeCodeLine;
export const tokenizeCodeLines = tokenizeCodeBlock;
