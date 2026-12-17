import fs from 'node:fs';
import path from 'node:path';
import {
  extractShellTargetPaths,
  resolveCandidateTargetPath
} from './shell-target-paths.js';

export interface DirectoryScopeMatchOptions {
  /** When true (default), resolves symlinks along the path/ancestors to defeat symlink escapes. */
  resolveSymlinks?: boolean;
  /** Optional base directory used when resolving relative paths. */
  workspaceRoot?: string;
}

export interface DirectoryGrantOptions {
  workspaceRoot?: string;
  resolveSymlinks?: boolean;
}

export interface DirectoryGrantStoreOptions {
  workspaceRoot?: string;
  resolveSymlinks?: boolean;
}

const MAX_SYMLINK_HOPS = 32;

function stripTrailingSeparators(resolvedPath: string): string {
  const root = path.parse(resolvedPath).root;
  if (resolvedPath === root) {
    return root;
  }
  let end = resolvedPath.length;
  while (end > root.length && (resolvedPath[end - 1] === '/' || resolvedPath[end - 1] === '\\')) {
    end -= 1;
  }
  return resolvedPath.slice(0, end);
}

/**
 * Resolves a path to its canonical realpath when possible.
 * If the target does not exist yet (e.g. a new file or dangling symlink), walks up to the
 * deepest existing ancestor, resolves symlink hops (including dangling symlinks), and
 * re-appends the non-existent suffix so symlink escapes are always caught.
 */
function resolveCanonicalPath(absPath: string, depth = 0): string {
  if (depth > MAX_SYMLINK_HOPS) {
    throw new Error('Exceeded maximum symlink resolution depth.');
  }

  const normalized = stripTrailingSeparators(path.resolve(absPath));
  try {
    return stripTrailingSeparators(fs.realpathSync(normalized));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw err;
    }
  }

  const suffix: string[] = [];
  let cursor = normalized;
  const root = path.parse(cursor).root;

  while (true) {
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(cursor);
        const resolvedLink = path.resolve(path.dirname(cursor), linkTarget);
        const combined = suffix.length > 0 ? path.join(resolvedLink, ...suffix) : resolvedLink;
        return resolveCanonicalPath(combined, depth + 1);
      }
      const realAncestor = stripTrailingSeparators(fs.realpathSync(cursor));
      return suffix.length > 0
        ? stripTrailingSeparators(path.join(realAncestor, ...suffix))
        : realAncestor;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw err;
      }
      if (cursor === root) {
        return normalized;
      }
      suffix.unshift(path.basename(cursor));
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return normalized;
      }
      cursor = parent;
    }
  }
}

/**
 * Normalizes a directory scope path safely using `path.resolve` and optional `fs.realpathSync`,
 * stripping trailing slashes except filesystem root. Rejects empty strings or null bytes.
 */
export function normalizeDirectoryScope(
  dirPath: string,
  workspaceRoot?: string,
  options?: { resolveSymlinks?: boolean }
): string {
  if (typeof dirPath !== 'string' || dirPath.includes('\0')) {
    throw new Error('Directory scope path must be a valid string without null bytes.');
  }
  const trimmed = dirPath.trim();
  if (trimmed.length === 0) {
    throw new Error('Directory scope path must not be empty.');
  }
  if (workspaceRoot !== undefined && workspaceRoot.includes('\0')) {
    throw new Error('Workspace root must not contain null bytes.');
  }

  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : workspaceRoot && workspaceRoot.trim().length > 0
      ? path.resolve(workspaceRoot, trimmed)
      : path.resolve(trimmed);

  const shouldResolveSymlinks = options?.resolveSymlinks ?? true;
  if (!shouldResolveSymlinks) {
    return stripTrailingSeparators(resolved);
  }
  return resolveCanonicalPath(resolved);
}

/**
 * Strictly checks whether `targetPath` falls inside `grantedDir` at a path boundary.
 * Blocks sibling prefix spoofing (`/repo/src` vs `/repo/src-other`), `../` traversal,
 * and symlink escapes (when `resolveSymlinks` is true, which is the default).
 */
export function isPathWithinDirectoryScope(
  targetPath: string,
  grantedDir: string,
  options?: DirectoryScopeMatchOptions
): boolean {
  if (
    typeof targetPath !== 'string' ||
    typeof grantedDir !== 'string' ||
    targetPath.includes('\0') ||
    grantedDir.includes('\0')
  ) {
    return false;
  }

  const trimmedTarget = targetPath.trim();
  const trimmedGrant = grantedDir.trim();
  if (trimmedTarget.length === 0 || trimmedGrant.length === 0) {
    return false;
  }

  const resolveSymlinks = options?.resolveSymlinks ?? true;
  const workspaceRoot = options?.workspaceRoot;

  try {
    const normGrant = normalizeDirectoryScope(trimmedGrant, workspaceRoot, { resolveSymlinks });
    const normTarget = normalizeDirectoryScope(trimmedTarget, workspaceRoot, { resolveSymlinks });
    const rel = path.relative(normGrant, normTarget);
    if (rel === '') {
      return true;
    }
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Extracts resolved filesystem target paths for a tool invocation so directory-scoped
 * session grants can verify strict containment of every path touched by the call.
 */
export function extractToolTargetPaths(
  toolName: string,
  args: Record<string, unknown>,
  workspaceRoot: string
): string[] {
  if (toolName === 'edit_file' || toolName === 'write_file' || toolName === 'read_file') {
    const raw = args['path'] ?? args['filePath'] ?? args['targetPath'];
    if (typeof raw !== 'string') {
      return [];
    }
    const resolved = resolveCandidateTargetPath(raw, workspaceRoot);
    return resolved ? [resolved] : [];
  }

  if (toolName === 'list_dir') {
    const raw = args['path'] ?? '.';
    if (typeof raw !== 'string') {
      return [];
    }
    const resolved = resolveCandidateTargetPath(raw.trim() || '.', workspaceRoot);
    return resolved ? [resolved] : [];
  }

  if (toolName === 'search_files' || toolName === 'find_files') {
    const raw = args['subPath'] ?? args['path'] ?? '.';
    if (typeof raw !== 'string') {
      return [];
    }
    const resolved = resolveCandidateTargetPath(raw.trim() || '.', workspaceRoot);
    return resolved ? [resolved] : [];
  }

  if (toolName === 'run_shell') {
    return extractShellTargetPaths(args, workspaceRoot);
  }

  const genericPath = args['path'] ?? args['filePath'] ?? args['targetPath'];
  if (typeof genericPath === 'string' && genericPath.trim().length > 0) {
    const resolved = resolveCandidateTargetPath(genericPath, workspaceRoot);
    return resolved ? [resolved] : [];
  }

  return [];
}

/**
 * Finds the most specific directory grant containing ALL `targetPaths`, or `undefined`
 * if `targetPaths` is empty or any target falls outside every granted directory.
 */
export function findMatchingDirectoryGrant(
  targetPaths: readonly string[],
  grantedDirectories: readonly string[],
  options?: DirectoryScopeMatchOptions
): string | undefined {
  if (targetPaths.length === 0 || grantedDirectories.length === 0) {
    return undefined;
  }

  const resolveSymlinks = options?.resolveSymlinks ?? true;
  const workspaceRoot = options?.workspaceRoot;

  const normalizedGrants: string[] = [];
  const seen = new Set<string>();
  for (const rawGrant of grantedDirectories) {
    try {
      const norm = normalizeDirectoryScope(rawGrant, workspaceRoot, { resolveSymlinks });
      if (!seen.has(norm)) {
        seen.add(norm);
        normalizedGrants.push(norm);
      }
    } catch {
      // Ignore malformed grant entries safely (fail closed).
    }
  }

  normalizedGrants.sort((a, b) => b.length - a.length);

  for (const grantDir of normalizedGrants) {
    const allContained = targetPaths.every((target) =>
      isPathWithinDirectoryScope(target, grantDir, { resolveSymlinks, workspaceRoot })
    );
    if (allContained) {
      return grantDir;
    }
  }

  return undefined;
}

/**
 * In-memory registry of session-scoped granted directories with normalized canonical storage
 * and symlink-safe containment queries.
 */
export class DirectoryGrantStore {
  private readonly grants = new Set<string>();
  private readonly defaultWorkspaceRoot: string | undefined;
  private readonly defaultResolveSymlinks: boolean;

  constructor(options?: DirectoryGrantStoreOptions) {
    this.defaultWorkspaceRoot = options?.workspaceRoot;
    this.defaultResolveSymlinks = options?.resolveSymlinks ?? true;
  }

  grantDirectory(dirPath: string, options?: DirectoryGrantOptions): string {
    const normalized = normalizeDirectoryScope(
      dirPath,
      options?.workspaceRoot ?? this.defaultWorkspaceRoot,
      { resolveSymlinks: options?.resolveSymlinks ?? this.defaultResolveSymlinks }
    );
    this.grants.add(normalized);
    return normalized;
  }

  revokeDirectory(dirPath: string, options?: DirectoryGrantOptions): boolean {
    let removed = false;
    try {
      const normalized = normalizeDirectoryScope(
        dirPath,
        options?.workspaceRoot ?? this.defaultWorkspaceRoot,
        { resolveSymlinks: options?.resolveSymlinks ?? this.defaultResolveSymlinks }
      );
      removed = this.grants.delete(normalized) || removed;
    } catch {
      // Fall through to lexical removal if symlink target disappeared.
    }
    try {
      const lexical = normalizeDirectoryScope(
        dirPath,
        options?.workspaceRoot ?? this.defaultWorkspaceRoot,
        { resolveSymlinks: false }
      );
      removed = this.grants.delete(lexical) || removed;
    } catch {
      // Invalid input -> nothing removed.
    }
    return removed;
  }

  listGrantedDirectories(): string[] {
    return Array.from(this.grants);
  }

  findMatchingGrant(targetPath: string, options?: DirectoryScopeMatchOptions): string | undefined {
    return findMatchingDirectoryGrant([targetPath], this.listGrantedDirectories(), {
      resolveSymlinks: options?.resolveSymlinks ?? this.defaultResolveSymlinks,
      workspaceRoot: options?.workspaceRoot ?? this.defaultWorkspaceRoot
    });
  }

  isPathGranted(targetPath: string, options?: DirectoryScopeMatchOptions): boolean {
    return this.findMatchingGrant(targetPath, options) !== undefined;
  }

  clear(): void {
    this.grants.clear();
  }

  get size(): number {
    return this.grants.size;
  }
}

export { DirectoryGrantStore as SessionDirectoryGrants };
