/**
 * Pure-TS UTF-8 byte length & repo-relative POSIX path normalization helpers.
 * Zero Node/external dependencies so Desktop, Daemon, and Mobile (RN Hermes) share
 * identical deterministic normalization and byte-budget invariants.
 */

const FILE_URI_PREFIX_RE = /^file:\/\//i;
const WIN_EXTENDED_PREFIX_RE = /^\/\/[?.]\//;
const WIN_DRIVE_PREFIX_RE = /^[A-Za-z]:\//;
const WIN_USER_HOME_RE = /^[A-Za-z]:\/Users\/[^/]+\//i;
const MAC_USER_HOME_RE = /^\/(?:private\/)?Users\/[^/]+\//i;
const LINUX_USER_HOME_RE = /^\/home\/[^/]+\//i;
const UNC_SHARE_PREFIX_RE = /^\/\/[^/]+\/[^/]+\//;

const INLINE_PERSONAL_PATH_RE =
  /(?:\/(?:private\/)?Users\/[^/\s"'`<>|]+\/|\/home\/[^/\s"'`<>|]+\/|[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`<>|]+[\\/]+)/gi;
const INLINE_WIN_DRIVE_RE = /\b[A-Za-z]:[\\/]+/g;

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
 * Truncates a string so its UTF-8 encoding never exceeds `maxBytes`,
 * preserving valid Unicode code-point boundaries (never splitting surrogate pairs).
 */
export function truncateUtf8ToBytes(text: string, maxBytes: number, suffix = '...'): string {
  const safeMax = Math.max(0, Math.floor(maxBytes));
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
    s = s.replace(FILE_URI_PREFIX_RE, '');
    // `file:///C:/foo` -> `C:/foo`
    if (/^\/[A-Za-z]:[\\/]/.test(s)) {
      s = s.slice(1);
    }
  }
  s = s.replace(/\\/g, '/');
  s = s.replace(WIN_EXTENDED_PREFIX_RE, '');
  if (!UNC_SHARE_PREFIX_RE.test(s)) {
    s = s.replace(/\/{2,}/g, '/');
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
 * Normalizes any file reference (macOS, Linux, Windows backslash/drive, `file://` URI,
 * or relative path) into a clean repo-relative POSIX path without personal home directories
 * or Windows drive prefixes.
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

  if (WIN_USER_HOME_RE.test(candidate)) {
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

/**
 * Removes workspace-root absolute prefixes and personal OS home/drive prefixes from
 * free-form text fields before persisting into portable StateCards or cross-engine handoffs.
 */
export function scrubPersonalPathsInText(text: string, workspaceRoot?: string): string {
  if (!text) {
    return '';
  }
  let result = text;
  if (workspaceRoot && workspaceRoot.trim().length > 0) {
    const rootPosix = toRawPosixPath(workspaceRoot);
    if (rootPosix.length > 1) {
      const rootWin = rootPosix.replace(/\//g, '\\');
      const escapedPosix = rootPosix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedWin = rootWin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const flags = WIN_DRIVE_PREFIX_RE.test(rootPosix) ? 'gi' : 'g';
      result = result.replace(new RegExp(`${escapedPosix}[\\\\/]`, flags), '');
      if (escapedWin !== escapedPosix) {
        result = result.replace(new RegExp(`${escapedWin}[\\\\/]`, flags), '');
      }
    }
  }
  result = result.replace(INLINE_PERSONAL_PATH_RE, '');
  result = result.replace(INLINE_WIN_DRIVE_RE, '');
  return result;
}
