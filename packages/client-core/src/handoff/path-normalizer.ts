/**
 * Pure-TS UTF-8 byte length, surrogate-safe truncation, and repo-relative POSIX path
 * normalization helpers. Zero Node/external dependencies so Desktop, Daemon, and
 * Mobile (RN Hermes) share identical deterministic normalization and budget invariants.
 */

const FILE_URI_PREFIX_RE = /^file:\/\/(?:localhost)?/i;
const WIN_EXTENDED_UNC_PREFIX_RE = /^\/\/[?.]\/UNC\/[^/]+\/[^/]+(?:\/|$)/i;
const WIN_EXTENDED_PREFIX_RE = /^\/\/[?.]\//;
const WIN_DRIVE_PREFIX_RE = /^[A-Za-z]:\//;
const WIN_USER_HOME_RE = /^[A-Za-z]:\/Users\/[^/]+(?:\/|$)/i;
const MAC_USER_HOME_RE = /^\/(?:private\/)?Users\/[^/]+(?:\/|$)/i;
const LINUX_USER_HOME_RE = /^\/home\/[^/]+(?:\/|$)/i;
const UNC_SHARE_PREFIX_RE = /^\/\/[^/]+\/[^/]+(?:\/|$)/;

const FREE_TEXT_FILE_URI_RE = /file:\/\/(?:localhost)?\/[^\s"'`<>|)\],;]+/gi;
const FREE_TEXT_QUOTED_PATH_RE = /(["'`])([^\r\n"'`]+)\1/g;
const QUOTED_PATH_PREFIX_RE =
  /^(?:file:\/\/(?:localhost)?\/|\\\\[?.]\\|\/\/[?.]\/|\\\\[^\\/\s]+\\[^\\/\s]+|[A-Za-z]:[\\/]|\/(?:private\/)?Users\/|\/home\/)/i;
const QUOTED_MULTI_PATH_OR_URL_RE =
  /(?:https?:\/\/|;|\s(?:[A-Za-z]:[\\/]|\\\\[?.]\\|file:\/\/|\/(?:private\/)?Users\/|\/home\/))/i;
const QUOTED_BARE_HOME_WITH_SPACE_RE =
  /^(?:(?:\\\\[?.]\\|\/\/[?.]\/)?[A-Za-z]:[\\/]+Users[\\/]+|\/(?:private\/)?Users\/|\/home\/)[^\\/]*\s[^\\/]*$/i;
const FREE_TEXT_WIN_EXT_UNC_RE =
  /\\\\[?.]\\UNC\\[^\\/\s"'`<>|]+\\[^\\/\s"'`<>|]+(?:\\[^\s"'`<>|)\],;]*)?/gi;
const FREE_TEXT_UNC_RE =
  /(?<!:)\\\\[^\\/\s"'`<>|.?][^\\/\s"'`<>|]*\\[^\\/\s"'`<>|]+(?:\\[^\s"'`<>|)\],;]*)?/g;
const WIN_SEG_CHAR = '[^\\s\\\\/:;,?!*"\'`<>|()\\[\\]{}]';
const WIN_CONNECTOR_GUARD =
  '(?!(?:and|or|to|in|at|on|for|from|with|see|via|by|of|the|docs?|is|are|was|were|has|have|had|failed|cannot|could|will|would|should|must|not|unreachable|missing|error)\\b)';
const WIN_USER_SEG = `(?:${WIN_SEG_CHAR}+(?: ${WIN_CONNECTOR_GUARD}${WIN_SEG_CHAR}+)?)`;
const WIN_CHILD_PATTERN = `(?:${WIN_SEG_CHAR}+(?: ${WIN_CONNECTOR_GUARD}${WIN_SEG_CHAR}+){0,2}[\\\\/]+)*[^\\s"'` + '`' + `<>|)\\],;]*`;
const FREE_TEXT_WIN_USER_WITH_CHILD_RE = new RegExp(
  `(?<![A-Za-z0-9._/\\\\-])(?:\\\\\\\\[?.]\\\\|\\/{2}[?.]\\/)?[A-Za-z]:[\\\\/]+Users[\\\\/]+${WIN_USER_SEG}[\\\\/]+(${WIN_CHILD_PATTERN})`,
  'gi'
);
const FREE_TEXT_WIN_USER_BARE_RE =
  /(?<![A-Za-z0-9._/\\-])(?:\\\\[?.]\\|\/\/[?.]\/)?[A-Za-z]:[\\/]+Users[\\/]+[^\s\\/:;,?!*"'`<>|()[\]{}]+/gi;
const FREE_TEXT_WIN_DRIVE_PATH_RE =
  /(?<![A-Za-z0-9._/\\-])(?:\\\\[?.]\\|\/\/[?.]\/)?[A-Za-z]:[\\/]+([^\s"'`<>|)\],;]*)/g;
const POSIX_PATH_LEFT_BOUNDARY = '(?<![A-Za-z0-9._/\\\\-~)\\]])';
const FREE_TEXT_POSIX_USER_WITH_CHILD_RE =
  /(?<![A-Za-z0-9._/\\-~)\]])(?:\/(?:private\/)?Users\/[^/\s"'`<>|]+\/|\/home\/[^/\s"'`<>|]+\/)([^\s"'`<>|)\],;]*)/gi;
const FREE_TEXT_POSIX_USER_BARE_RE =
  /(?<![A-Za-z0-9._/\\-~)\]])(?:\/(?:private\/)?Users\/[^/\s"'`<>|)\],;]+|\/home\/[^/\s"'`<>|)\],;]+)/gi;

function isQuotedSinglePathCandidate(trimmed: string): boolean {
  if (!QUOTED_PATH_PREFIX_RE.test(trimmed) || QUOTED_MULTI_PATH_OR_URL_RE.test(trimmed)) {
    return false;
  }
  if (QUOTED_BARE_HOME_WITH_SPACE_RE.test(trimmed)) {
    return false;
  }
  const lastSep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (lastSep >= 0) {
    const tail = trimmed.slice(lastSep + 1);
    if ((tail.match(/\s+/g)?.length ?? 0) >= 2) {
      return false;
    }
  }
  return true;
}

function decodeUriSafe(value: string): string {
  if (!value.includes('%')) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/%20/gi, ' ');
  }
}

function splitTrailingSentencePunct(raw: string): { core: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '!' || ch === '?') {
      end -= 1;
    } else {
      break;
    }
  }
  return { core: raw.slice(0, end), trailing: raw.slice(end) };
}

/**
 * Computes exact UTF-8 byte length for any JS string (including astral surrogate pairs)
 * without relying on Node `Buffer` or `TextEncoder`.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Surrogate-safe UTF-16 code-unit truncation that never splits a high/low surrogate pair.
 */
export function truncateCharsSafe(text: string, maxChars: number, suffix = '...'): string {
  if (maxChars === Number.POSITIVE_INFINITY) {
    return text;
  }
  const safeMax = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0;
  if (text.length <= safeMax) {
    return text;
  }
  if (safeMax === 0) {
    return '';
  }
  const effectiveSuffix = suffix.length < safeMax ? suffix : '';
  let cut = safeMax - effectiveSuffix.length;
  if (cut > 0 && cut < text.length) {
    const prevCode = text.charCodeAt(cut - 1);
    if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
      cut -= 1;
    }
  }
  return `${text.slice(0, Math.max(0, cut)).trimEnd()}${effectiveSuffix}`;
}

/**
 * Truncates a string so its UTF-8 encoding never exceeds `maxBytes`,
 * preserving valid Unicode code-point boundaries (never splitting surrogate pairs).
 */
export function truncateUtf8ToBytes(text: string, maxBytes: number, suffix = '...'): string {
  if (maxBytes === Number.POSITIVE_INFINITY) {
    return text;
  }
  const safeMax = Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : 0;
  if (utf8ByteLength(text) <= safeMax) {
    return text;
  }
  if (safeMax === 0) {
    return '';
  }
  const suffixBytes = utf8ByteLength(suffix);
  const contentLimit = suffixBytes < safeMax ? safeMax - suffixBytes : safeMax;
  const effectiveSuffix = suffixBytes < safeMax ? suffix : '';

  let bytes = 0;
  let endIndex = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    let charBytes = 3;
    let step = 1;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        charBytes = 4;
        step = 2;
      }
    }
    if (bytes + charBytes > contentLimit) {
      break;
    }
    bytes += charBytes;
    endIndex = i + step;
    if (step === 2) {
      i += 1;
    }
  }
  return `${text.slice(0, endIndex).trimEnd()}${effectiveSuffix}`;
}

function toRawPosixPath(input: string): string {
  let s = input.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (FILE_URI_PREFIX_RE.test(s)) {
    s = decodeUriSafe(s.replace(FILE_URI_PREFIX_RE, ''));
    // `file:///C:/foo` or `file://localhost/C:/foo` -> `C:/foo`
    if (/^\/[A-Za-z]:[\\/]/.test(s)) {
      s = s.slice(1);
    }
  }
  s = s.replace(/\\/g, '/');
  if (WIN_EXTENDED_UNC_PREFIX_RE.test(s)) {
    return s;
  }
  s = s.replace(WIN_EXTENDED_PREFIX_RE, '');
  if (!UNC_SHARE_PREFIX_RE.test(s)) {
    s = s.replace(/\/{2,}/g, '/').replace(/^\/private(?=\/Users\/)/i, '');
  }
  while (s.length > 1 && s.endsWith('/') && !/^[A-Za-z]:\/$/.test(s)) {
    s = s.slice(0, -1);
  }
  return s;
}

function collapseRelativePosixSegments(relPath: string): string {
  const parts = relPath.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== '..') {
        resolved.pop();
      }
      continue;
    }
    resolved.push(part);
  }
  return resolved.length > 0 ? resolved.join('/') : '.';
}

/**
 * Normalizes any file reference (macOS, Linux, Windows backslash/drive, `\\?\` extended,
 * UNC `\\server\share`, `file://(localhost)?/` URI with `%20`, or relative path) into a
 * clean repo-relative POSIX path without personal home directories or Windows drive prefixes.
 */
export function normalizeRepoRelativePosixPath(rawPath: string, workspaceRoot?: string): string {
  const normalized = toRawPosixPath(rawPath);
  if (!normalized) {
    return '';
  }

  let candidate = normalized;
  if (workspaceRoot && workspaceRoot.trim().length > 0) {
    const rootNorm = toRawPosixPath(workspaceRoot);
    if (rootNorm.length > 0) {
      const isWinRoot = WIN_DRIVE_PREFIX_RE.test(rootNorm);
      const cmpPath = isWinRoot ? candidate.toLowerCase() : candidate;
      const cmpRoot = isWinRoot ? rootNorm.toLowerCase() : rootNorm;
      if (cmpPath === cmpRoot) {
        return '.';
      }
      const rootWithSlash = cmpRoot.endsWith('/') ? cmpRoot : `${cmpRoot}/`;
      if (cmpPath.startsWith(rootWithSlash)) {
        candidate = candidate.slice(rootWithSlash.length);
      }
    }
  }

  if (WIN_EXTENDED_UNC_PREFIX_RE.test(candidate)) {
    candidate = candidate.replace(WIN_EXTENDED_UNC_PREFIX_RE, '');
  } else if (WIN_USER_HOME_RE.test(candidate)) {
    candidate = candidate.replace(WIN_USER_HOME_RE, '');
  } else if (WIN_DRIVE_PREFIX_RE.test(candidate)) {
    candidate = candidate.replace(WIN_DRIVE_PREFIX_RE, '');
  } else if (MAC_USER_HOME_RE.test(candidate)) {
    candidate = candidate.replace(MAC_USER_HOME_RE, '');
  } else if (LINUX_USER_HOME_RE.test(candidate)) {
    candidate = candidate.replace(LINUX_USER_HOME_RE, '');
  } else if (UNC_SHARE_PREFIX_RE.test(candidate)) {
    candidate = candidate.replace(UNC_SHARE_PREFIX_RE, '');
  }

  while (candidate.startsWith('/')) {
    candidate = candidate.slice(1);
  }
  return collapseRelativePosixSegments(candidate);
}

function normalizeInlinePosixRemainder(remainder: string): string {
  const { core, trailing } = splitTrailingSentencePunct(remainder);
  if (!core) {
    return trailing;
  }
  const posix = core.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+/, '');
  return `${posix}${trailing}`;
}

function normalizeInlineUserChildRemainder(remainder: string): string {
  const { core, trailing } = splitTrailingSentencePunct(remainder);
  if (!core) {
    return `~${trailing}`;
  }
  const posix = core.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+/, '');
  return posix ? `${posix}${trailing}` : `~${trailing}`;
}

/**
 * Removes `file://` URIs, workspace-root absolute prefixes, extended/UNC prefixes,
 * and personal OS home/drive prefixes (including bare home dirs and Windows usernames
 * with spaces) from free-form text, normalizing scrubbed relative paths to POSIX `/`.
 */
export function scrubPersonalPathsInText(text: string, workspaceRoot?: string): string {
  if (!text) {
    return '';
  }
  let result = text.replace(FREE_TEXT_QUOTED_PATH_RE, (full, quote: string, inner: string) => {
    const trimmed = inner.trim();
    if (!isQuotedSinglePathCandidate(trimmed)) {
      return full;
    }
    const rel = normalizeRepoRelativePosixPath(trimmed, workspaceRoot);
    return `${quote}${rel === '.' ? '~' : rel}${quote}`;
  });
  result = result.replace(FREE_TEXT_FILE_URI_RE, (match) => {
    const { core, trailing } = splitTrailingSentencePunct(match);
    const rel = normalizeRepoRelativePosixPath(core, workspaceRoot);
    return `${rel === '.' ? '~' : rel}${trailing}`;
  });

  if (workspaceRoot && workspaceRoot.trim().length > 0) {
    const rootPosix = toRawPosixPath(workspaceRoot);
    if (rootPosix.length > 1) {
      const rootWin = rootPosix.replace(/\//g, '\\');
      const strippedPrivatePosix = rootPosix.replace(/^\/private(?=\/Users\/)/i, '');
      const escapedPosixCore = strippedPrivatePosix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedPosix = /^\/Users\//i.test(strippedPrivatePosix)
        ? `(?:\\/private)?${escapedPosixCore}`
        : escapedPosixCore;
      const escapedWin = rootWin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const isWinRoot = WIN_DRIVE_PREFIX_RE.test(rootPosix);
      const flags = isWinRoot ? 'gi' : 'g';
      const childPat = isWinRoot ? WIN_CHILD_PATTERN : '[^\\s"\'`<>|)\\],;]*';
      const rootTerminator = '(?=$|[\\s"\'`<>|)\\],;]|[.:!?](?=$|[\\s"\'`<>|)\\],;]))';
      result = result.replace(
        new RegExp(
          `${POSIX_PATH_LEFT_BOUNDARY}(?:\\\\\\\\[?.]\\\\|\\/{2}[?.]\\/)?${escapedPosix}[\\\\/](${childPat})`,
          flags
        ),
        (_m, rest: string) => normalizeInlinePosixRemainder(rest)
      );
      if (escapedWin !== escapedPosixCore) {
        result = result.replace(
          new RegExp(
            `${POSIX_PATH_LEFT_BOUNDARY}(?:\\\\\\\\[?.]\\\\)?${escapedWin}[\\\\/](${WIN_CHILD_PATTERN})`,
            flags
          ),
          (_m, rest: string) => normalizeInlinePosixRemainder(rest)
        );
      }
      result = result.replace(
        new RegExp(
          `${POSIX_PATH_LEFT_BOUNDARY}(?:\\\\\\\\[?.]\\\\|\\/{2}[?.]\\/)?${escapedPosix}${rootTerminator}`,
          flags
        ),
        '.'
      );
      if (escapedWin !== escapedPosixCore) {
        result = result.replace(
          new RegExp(
            `${POSIX_PATH_LEFT_BOUNDARY}(?:\\\\\\\\[?.]\\\\)?${escapedWin}${rootTerminator}`,
            flags
          ),
          '.'
        );
      }
    }
  }

  result = result.replace(FREE_TEXT_WIN_EXT_UNC_RE, (match) => {
    const { core, trailing } = splitTrailingSentencePunct(match);
    const rel = normalizeRepoRelativePosixPath(core, workspaceRoot);
    return `${rel === '.' ? '~' : rel}${trailing}`;
  });
  result = result.replace(FREE_TEXT_UNC_RE, (match) => {
    const { core, trailing } = splitTrailingSentencePunct(match);
    const rel = normalizeRepoRelativePosixPath(core, workspaceRoot);
    return `${rel === '.' ? '~' : rel}${trailing}`;
  });
  result = result.replace(FREE_TEXT_WIN_USER_WITH_CHILD_RE, (_m, rest: string) =>
    normalizeInlineUserChildRemainder(rest)
  );
  result = result.replace(FREE_TEXT_WIN_USER_BARE_RE, (match) => {
    const { trailing } = splitTrailingSentencePunct(match);
    return `~${trailing}`;
  });
  result = result.replace(FREE_TEXT_WIN_DRIVE_PATH_RE, (_m, rest: string) =>
    normalizeInlinePosixRemainder(rest)
  );
  result = result.replace(FREE_TEXT_POSIX_USER_WITH_CHILD_RE, (_m, rest: string) =>
    normalizeInlineUserChildRemainder(rest)
  );
  result = result.replace(FREE_TEXT_POSIX_USER_BARE_RE, (match) => {
    const { trailing } = splitTrailingSentencePunct(match);
    return `~${trailing}`;
  });
  return result;
}
