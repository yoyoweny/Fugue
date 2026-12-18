import type { ILink, ILinkProvider } from '@xterm/xterm';

export interface TerminalFileLineMatch {
  rawText: string;
  rawPath: string;
  line: number;
  column?: number;
  startIndex: number;
  endIndex: number;
}

export type TerminalTextSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'link';
      text: string;
      filePath: string;
      rawPath: string;
      line: number;
      column?: number;
    };

export interface TerminalLineBufferLike {
  buffer: {
    active: {
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
    };
  };
}

const MAX_LINE_NUMBER = 1_000_000;

const KNOWN_FILE_EXTENSIONS = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc',
  'md', 'mdx', 'markdown', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte', 'astro',
  'py', 'pyi', 'rs', 'go', 'java', 'kt', 'kts', 'swift', 'c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp',
  'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
  'sql', 'graphql', 'gql', 'proto', 'xml', 'svg', 'txt', 'log', 'gradle', 'cmake',
  'tf', 'hcl', 'lua', 'zig', 'ex', 'exs', 'erl', 'hs', 'ml', 'mli', 'scala', 'dart', 'r', 'jl'
]);

const KNOWN_EXTENSIONLESS_FILENAMES = new Set([
  'makefile', 'dockerfile', 'jenkinsfile', 'procfile', 'justfile',
  'gemfile', 'rakefile', 'vagrantfile', 'brewfile'
]);

const NON_FILE_WEB_TLDS = new Set(['com', 'org', 'net', 'edu', 'gov', 'io', 'dev', 'app', 'local']);

const NON_FILE_SCHEME_RE =
  /\b(?:https?|wss?|ftp|mailto|data|blob|about|chrome|devtools|node):[^\s"'<>)\]]+/gi;

const PYTHON_FILE_LINE_RE = /File\s+["']([^"'\r\n]+)["'],\s*line\s+(\d+)/g;

const PATH_SEGMENT = '[^\\s"\'`<>|(){}\\[\\]:;,/\\\\]+';

const PATH_ATOM =
  `(?:file:\\/\\/\\/(?:[A-Za-z]:[\\\\/])?|[A-Za-z]:[\\\\/]|\\/|\\.{1,2}[\\\\/])?(?:${PATH_SEGMENT}[\\\\/])*${PATH_SEGMENT}`;

const PAREN_FILE_LINE_RE = new RegExp(`(${PATH_ATOM})\\((\\d+)(?:,\\s*(\\d+))?\\)`, 'g');
const COLON_FILE_LINE_RE = new RegExp(`(${PATH_ATOM}):(\\d+)(?::(\\d+))?(?![/\\\\\\w])`, 'g');

function isValidLineNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_LINE_NUMBER;
}

function isLikelyFilePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.startsWith('//') || /^<[^>]+>$/.test(trimmed)) {
    return false;
  }

  const withoutFileScheme = trimmed.replace(/^file:\/\//i, '');
  const normalized = withoutFileScheme.replace(/\\/g, '/');
  const hasSeparator = normalized.includes('/');
  const lastSlash = normalized.lastIndexOf('/');
  const baseName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;

  if (!baseName || baseName === '.' || baseName === '..' || !/[A-Za-z]/.test(baseName)) {
    return false;
  }

  const lowerBase = baseName.toLowerCase();
  const dotIdx = lowerBase.lastIndexOf('.');
  const ext = dotIdx > 0 && dotIdx < lowerBase.length - 1 ? lowerBase.slice(dotIdx + 1) : '';

  if (hasSeparator) {
    if (ext && NON_FILE_WEB_TLDS.has(ext)) {
      return false;
    }
    return true;
  }

  if (ext) {
    return KNOWN_FILE_EXTENSIONS.has(ext);
  }
  return KNOWN_EXTENSIONLESS_FILENAMES.has(lowerBase);
}

function collectExcludedUrlSpans(lineText: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  NON_FILE_SCHEME_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NON_FILE_SCHEME_RE.exec(lineText)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

function overlapsExcludedSpan(
  start: number,
  end: number,
  excluded: ReadonlyArray<{ start: number; end: number }>
): boolean {
  return excluded.some((span) => start < span.end && end > span.start);
}

export function normalizeTerminalFilePath(rawPath: string, cwd: string): string {
  let cleaned = rawPath.trim().replace(/^["']+|["']+$/g, '');
  if (!cleaned) {
    return '';
  }

  if (/^file:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^file:\/\//i, '');
    if (/^\/[A-Za-z]:\//.test(cleaned)) {
      cleaned = cleaned.slice(1);
    }
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // Preserve raw path when percent-encoding is malformed.
    }
  }

  cleaned = cleaned.replace(/\\/g, '/').replace(/\/{2,}/g, '/');

  while (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2);
  }

  const normalizedCwd = cwd.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  if (normalizedCwd && normalizedCwd !== '.' && normalizedCwd !== '/') {
    const prefix = `${normalizedCwd}/`;
    const isWindowsDrive = /^[A-Za-z]:\//.test(normalizedCwd);
    const matchesPrefix = isWindowsDrive
      ? cleaned.toLowerCase().startsWith(prefix.toLowerCase())
      : cleaned.startsWith(prefix);
    if (matchesPrefix && cleaned.length > prefix.length) {
      cleaned = cleaned.slice(prefix.length);
    }
  }

  return cleaned;
}

export function extractFileLineMatches(lineText: string): TerminalFileLineMatch[] {
  if (!lineText) {
    return [];
  }

  const excluded = collectExcludedUrlSpans(lineText);
  const candidates: TerminalFileLineMatch[] = [];

  const pushCandidate = (
    rawText: string,
    rawPath: string,
    lineRaw: string | undefined,
    colRaw: string | undefined,
    startIndex: number,
    endIndex: number
  ) => {
    if (overlapsExcludedSpan(startIndex, endIndex, excluded)) {
      return;
    }
    if (!lineRaw || !isLikelyFilePath(rawPath)) {
      return;
    }
    const line = Number.parseInt(lineRaw, 10);
    if (!isValidLineNumber(line)) {
      return;
    }
    const column = colRaw ? Number.parseInt(colRaw, 10) : undefined;
    candidates.push({
      rawText,
      rawPath,
      line,
      ...(column !== undefined && Number.isInteger(column) && column >= 1 ? { column } : {}),
      startIndex,
      endIndex
    });
  };

  // 1. Python traceback: File "src/main.py", line 88
  PYTHON_FILE_LINE_RE.lastIndex = 0;
  let pyMatch: RegExpExecArray | null;
  while ((pyMatch = PYTHON_FILE_LINE_RE.exec(lineText)) !== null) {
    const rawPath = pyMatch[1];
    const lineStr = pyMatch[2];
    if (rawPath) {
      pushCandidate(
        pyMatch[0],
        rawPath,
        lineStr,
        undefined,
        pyMatch.index,
        pyMatch.index + pyMatch[0].length
      );
    }
  }

  // 2. Parenthesized diagnostics: apps/desktop/src/Stage.tsx(143,68)
  PAREN_FILE_LINE_RE.lastIndex = 0;
  let parenMatch: RegExpExecArray | null;
  while ((parenMatch = PAREN_FILE_LINE_RE.exec(lineText)) !== null) {
    const rawPath = parenMatch[1];
    if (rawPath) {
      pushCandidate(
        parenMatch[0],
        rawPath,
        parenMatch[2],
        parenMatch[3],
        parenMatch.index,
        parenMatch.index + parenMatch[0].length
      );
    }
  }

  // 3. Colon diagnostics & stack traces: src/App.tsx:42:7, /workspace/app/src/index.ts:19
  COLON_FILE_LINE_RE.lastIndex = 0;
  let colonMatch: RegExpExecArray | null;
  while ((colonMatch = COLON_FILE_LINE_RE.exec(lineText)) !== null) {
    const rawPath = colonMatch[1];
    if (rawPath) {
      pushCandidate(
        colonMatch[0],
        rawPath,
        colonMatch[2],
        colonMatch[3],
        colonMatch.index,
        colonMatch.index + colonMatch[0].length
      );
    }
  }

  // Keep non-overlapping matches ordered left-to-right (preferring longer match at same index).
  candidates.sort((a, b) =>
    a.startIndex !== b.startIndex
      ? a.startIndex - b.startIndex
      : b.endIndex - b.startIndex - (a.endIndex - a.startIndex)
  );

  const accepted: TerminalFileLineMatch[] = [];
  let lastEnd = -1;
  for (const candidate of candidates) {
    if (candidate.startIndex >= lastEnd) {
      accepted.push(candidate);
      lastEnd = candidate.endIndex;
    }
  }
  return accepted;
}

export function splitTerminalLineIntoSegments(
  lineText: string,
  cwd: string
): TerminalTextSegment[] {
  const matches = extractFileLineMatches(lineText);
  if (matches.length === 0) {
    return [{ kind: 'text', text: lineText }];
  }

  const segments: TerminalTextSegment[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.startIndex > cursor) {
      segments.push({ kind: 'text', text: lineText.slice(cursor, match.startIndex) });
    }
    segments.push({
      kind: 'link',
      text: match.rawText,
      filePath: normalizeTerminalFilePath(match.rawPath, cwd),
      rawPath: match.rawPath,
      line: match.line,
      ...(match.column !== undefined ? { column: match.column } : {})
    });
    cursor = match.endIndex;
  }
  if (cursor < lineText.length) {
    segments.push({ kind: 'text', text: lineText.slice(cursor) });
  }
  return segments;
}

export function buildTerminalLineLinks(
  lineText: string,
  bufferLineNumber: number,
  cwd: string,
  onOpenFileAtLine?: (filePath: string, line?: number) => void,
  onHoverHint?: (hint: string | null) => void
): ILink[] {
  const matches = extractFileLineMatches(lineText);
  if (matches.length === 0) {
    return [];
  }

  return matches.map((match) => {
    const normalizedPath = normalizeTerminalFilePath(match.rawPath, cwd);
    return {
      text: match.rawText,
      range: {
        start: { x: match.startIndex + 1, y: bufferLineNumber },
        end: { x: match.endIndex, y: bufferLineNumber }
      },
      decorations: {
        pointerCursor: true,
        underline: true
      },
      activate(event: MouseEvent) {
        if (!(event.metaKey || event.ctrlKey)) {
          return;
        }
        event.preventDefault();
        onOpenFileAtLine?.(normalizedPath, match.line);
      },
      hover() {
        onHoverHint?.(`${normalizedPath}:${match.line}`);
      },
      leave() {
        onHoverHint?.(null);
      }
    };
  });
}

export function createTerminalPathLinkProvider(
  terminal: TerminalLineBufferLike,
  cwd: string,
  onOpenFileAtLine?: (filePath: string, line?: number) => void,
  onHoverHint?: (hint: string | null) => void
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const bufferLine = terminal.buffer.active.getLine(bufferLineNumber - 1);
      if (!bufferLine) {
        callback(undefined);
        return;
      }
      const lineText = bufferLine.translateToString(true);
      const links = buildTerminalLineLinks(
        lineText,
        bufferLineNumber,
        cwd,
        onOpenFileAtLine,
        onHoverHint
      );
      callback(links.length > 0 ? links : undefined);
    }
  };
}
