export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: readonly string[];
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i;
const NUMERIC_IDENT_RE = /^\d+$/;

/**
 * Parses a SemVer 2.0 version string (with optional leading `v` and optional `+build` metadata).
 * Returns `null` for empty or malformed version strings.
 */
export function parseSemver(raw: string): ParsedSemver | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const match = SEMVER_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const major = Number.parseInt(match[1] ?? '', 10);
  const minor = Number.parseInt(match[2] ?? '', 10);
  const patch = Number.parseInt(match[3] ?? '', 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const prereleaseRaw = match[4];
  const prerelease = prereleaseRaw ? prereleaseRaw.split('.') : [];
  if (prerelease.some((ident) => ident.length === 0)) {
    return null;
  }

  return { major, minor, patch, prerelease };
}

function comparePrereleaseIdentifiers(a: string, b: string): -1 | 0 | 1 {
  if (a === b) {
    return 0;
  }
  const aNum = NUMERIC_IDENT_RE.test(a);
  const bNum = NUMERIC_IDENT_RE.test(b);
  if (aNum && bNum) {
    const diff = Number.parseInt(a, 10) - Number.parseInt(b, 10);
    return diff < 0 ? -1 : diff > 0 ? 1 : 0;
  }
  // SemVer 2.0 §11.4.3: numeric identifiers always have lower precedence than non-numeric.
  if (aNum) {
    return -1;
  }
  if (bNum) {
    return 1;
  }
  return a < b ? -1 : 1;
}

/**
 * Compares two SemVer 2.0 versions per spec §11:
 * - Returns `1` when `a > b`
 * - Returns `0` when `a === b` (ignoring `+build` metadata)
 * - Returns `-1` when `a < b`
 * - Returns `null` if either version cannot be parsed.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return null;
  }

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) {
    return 0;
  }
  // SemVer 2.0 §11.3: a normal release has higher precedence than a prerelease.
  if (aPre.length === 0) {
    return 1;
  }
  if (bPre.length === 0) {
    return -1;
  }

  const minLen = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < minLen; i += 1) {
    const cmp = comparePrereleaseIdentifiers(aPre[i]!, bPre[i]!);
    if (cmp !== 0) {
      return cmp;
    }
  }
  if (aPre.length === bPre.length) {
    return 0;
  }
  return aPre.length > bPre.length ? 1 : -1;
}

/**
 * Returns `true` strictly when `candidate` is a valid SemVer strictly greater than `current`.
 * Fail-closed (`false`) on equal, older, or malformed versions so downgrades are impossible.
 */
export function isNewerSemver(candidate: string, current: string): boolean {
  const cmp = compareSemver(candidate, current);
  return cmp === 1;
}
