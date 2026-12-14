import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export type SandboxAccessMode = 'read' | 'write';

export type SandboxViolationCode =
  | 'INVALID_PATH'
  | 'OUTSIDE_WORKSPACE'
  | 'PROTECTED_GIT_PATH';

export class SandboxViolationError extends Error {
  readonly code: SandboxViolationCode;
  readonly targetPath: string;

  constructor(code: SandboxViolationCode, targetPath: string, message: string) {
    super(message);
    this.name = 'SandboxViolationError';
    this.code = code;
    this.targetPath = targetPath;
  }
}

const MAX_SYMLINK_HOPS = 40;

function isErrnoWithCode(err: unknown, codes: readonly string[]): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

/**
 * Resolves a candidate path to its canonical realpath even when the leaf (or intermediate
 * directories) do not exist yet, while also dereferencing dangling symlinks so a dangling
 * symlink pointing outside the workspace can never bypass sandbox checks.
 */
async function resolveCanonicalCandidate(
  candidate: string,
  hops = 0
): Promise<string> {
  if (hops > MAX_SYMLINK_HOPS) {
    throw new SandboxViolationError(
      'INVALID_PATH',
      candidate,
      `Too many symbolic link levels while resolving path: ${candidate}`
    );
  }

  try {
    return await fs.realpath(candidate);
  } catch (err) {
    if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
      throw new SandboxViolationError(
        'INVALID_PATH',
        candidate,
        `Failed to resolve path "${candidate}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const missingSegments: string[] = [];
  let current = candidate;

  while (true) {
    try {
      const lstat = await fs.lstat(current);
      if (lstat.isSymbolicLink()) {
        const linkTarget = await fs.readlink(current);
        const resolvedLink = path.resolve(path.dirname(current), linkTarget);
        const nextCandidate =
          missingSegments.length > 0
            ? path.resolve(resolvedLink, ...missingSegments)
            : resolvedLink;
        return resolveCanonicalCandidate(nextCandidate, hops + 1);
      }

      // `current` exists and is not a symlink; resolve its realpath (resolving symlink ancestors).
      const realCurrent = await fs.realpath(current);
      return missingSegments.length > 0
        ? path.resolve(realCurrent, ...missingSegments)
        : realCurrent;
    } catch (err) {
      if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        throw new SandboxViolationError(
          'INVALID_PATH',
          candidate,
          `Failed to inspect ancestor "${current}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      throw new SandboxViolationError(
        'INVALID_PATH',
        candidate,
        `Could not locate an existing ancestor directory for path: ${candidate}`
      );
    }

    missingSegments.unshift(path.basename(current));
    current = parent;

    try {
      const realParent = await fs.realpath(parent);
      return path.resolve(realParent, ...missingSegments);
    } catch (err) {
      if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        throw new SandboxViolationError(
          'INVALID_PATH',
          candidate,
          `Failed to resolve parent "${parent}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }
}

function isProtectedGitWritePath(relativePath: string): boolean {
  if (relativePath === '') {
    return false;
  }

  const segments = relativePath
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.toLowerCase());

  for (let i = 0; i < segments.length; i++) {
    if (segments[i] !== '.git') {
      continue;
    }
    const next = segments[i + 1];
    if (
      next === undefined ||
      next === 'hooks' ||
      next === 'config' ||
      next === 'config.worktree'
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Resolves `targetPath` relative to `workspaceRoot` using `fs.realpath` (and nearest
 * existing ancestor resolution for not-yet-created files), enforcing:
 * 1. Canonical path strictly stays within canonical `workspaceRoot` (blocks traversal & symlinks).
 * 2. When `mode === 'write'`, blocks writes to `.git`, `.git/hooks/**`, and `.git/config`.
 */
export async function assertPathInSandbox(
  workspaceRoot: string,
  targetPath: string,
  mode: SandboxAccessMode = 'read'
): Promise<string> {
  if (workspaceRoot.trim().length === 0 || workspaceRoot.includes('\0')) {
    throw new SandboxViolationError(
      'INVALID_PATH',
      targetPath,
      'Workspace root path is invalid.'
    );
  }

  if (targetPath.includes('\0')) {
    throw new SandboxViolationError(
      'INVALID_PATH',
      targetPath,
      'Target path must not contain NUL bytes.'
    );
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  } catch (err) {
    throw new SandboxViolationError(
      'INVALID_PATH',
      targetPath,
      `Workspace root does not exist or is inaccessible: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const effectiveTarget = targetPath.length === 0 ? '.' : targetPath;
  const candidate = path.resolve(canonicalRoot, effectiveTarget);
  const canonicalTarget = await resolveCanonicalCandidate(candidate);

  const relativePath = path.relative(canonicalRoot, canonicalTarget);
  const isOutside =
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath);

  if (isOutside) {
    throw new SandboxViolationError(
      'OUTSIDE_WORKSPACE',
      targetPath,
      `Access denied: "${targetPath}" resolves outside workspace root "${canonicalRoot}".`
    );
  }

  if (mode === 'write' && isProtectedGitWritePath(relativePath)) {
    throw new SandboxViolationError(
      'PROTECTED_GIT_PATH',
      targetPath,
      `Write access denied to protected Git path: "${relativePath}".`
    );
  }

  return canonicalTarget;
}
