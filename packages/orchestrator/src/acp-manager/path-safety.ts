import * as fsSync from 'node:fs';
import { lstat, readdir, rm } from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import type { AcpOfficialConfigRelPaths, AcpPresetId } from '@fugue/protocol';

const MAX_DIR_WALK_DEPTH = 16;

/**
 * Hardcoded, security-audited allowlist of official CLI config/auth paths relative to `$HOME`
 * permitted for optional purge during managed ACP agent uninstallation.
 * No remote manifest or RPC parameter can ever delete paths outside this allowlist.
 */
export const ALLOWED_OFFICIAL_CONFIG_PATHS: Readonly<Record<AcpPresetId, ReadonlySet<string>>> = {
  'claude-code': new Set(['.claude', '.claude.json', '.config/claude']),
  codex: new Set(['.codex', '.config/codex']),
  gemini: new Set(['.gemini', '.config/gemini']),
  opencode: new Set(['.opencode', '.config/opencode', '.local/share/opencode']),
  dsh: new Set(['.dsh', '.config/dsh'])
};

function normalizeRelPosix(raw: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('~')) return undefined;
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) return undefined;
  const posix = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  const segments = posix.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return undefined;
  }
  return segments.join('/');
}

/**
 * Returns the canonical relative POSIX path iff `relPath` passes strict traversal checks
 * AND belongs to the hardcoded allowlist for `presetId`.
 */
export function validateOfficialConfigRelPath(
  presetId: string,
  relPath: string
): string | undefined {
  const normalized = normalizeRelPosix(relPath);
  if (!normalized) return undefined;
  if (!Object.hasOwn(ALLOWED_OFFICIAL_CONFIG_PATHS, presetId)) {
    return undefined;
  }
  const allowlist = ALLOWED_OFFICIAL_CONFIG_PATHS[presetId as AcpPresetId];
  return allowlist.has(normalized) ? normalized : undefined;
}

function isFilesystemRoot(resolvedPath: string): boolean {
  const parsed = path.parse(resolvedPath);
  return parsed.root === resolvedPath || resolvedPath === '/' || /^[a-zA-Z]:\\?$/.test(resolvedPath);
}

/**
 * Verifies that `candidate` is strictly contained within `homeDir`, is NOT a filesystem root,
 * exists on disk, and neither `candidate` nor any intermediate segment below `homeDir` is a
 * symlink (preventing symlink-escape deletion attacks).
 */
export function isSafeRemovableHomeDescendant(homeDir: string, candidate: string): boolean {
  const resolvedHome = path.resolve(homeDir);
  const resolvedCandidate = path.resolve(candidate);
  if (!resolvedHome || isFilesystemRoot(resolvedHome) || isFilesystemRoot(resolvedCandidate)) {
    return false;
  }
  const rel = path.relative(resolvedHome, resolvedCandidate);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }

  const segments = rel.split(path.sep).filter((s) => s.length > 0);
  if (segments.length === 0) return false;

  let cursor = resolvedHome;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let st: fsSync.Stats;
    try {
      st = fsSync.lstatSync(cursor);
    } catch {
      return false;
    }
    if (st.isSymbolicLink()) {
      return false;
    }
  }

  try {
    const realHome = fsSync.realpathSync(resolvedHome);
    const realTarget = fsSync.realpathSync(resolvedCandidate);
    const realRel = path.relative(realHome, realTarget);
    if (!realRel || realRel === '.' || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}

export function selectPlatformOfficialConfigRelPaths(
  relPaths?: AcpOfficialConfigRelPaths,
  platform: NodeJS.Platform = process.platform
): readonly string[] {
  if (!relPaths) return [];
  if (Array.isArray(relPaths)) return relPaths;
  if (platform === 'win32') {
    return relPaths.win32 ?? relPaths.posix ?? [];
  }
  return relPaths.posix ?? [];
}

/**
 * Resolves the exact list of existing, allowlisted, symlink-safe official CLI config/auth paths
 * under `homeDir` for `presetId`.
 */
export function resolveSafeRemovableConfigPaths(params: {
  presetId: string;
  relPaths?: AcpOfficialConfigRelPaths;
  homeDir?: string;
  platform?: NodeJS.Platform;
}): string[] {
  const homeDir = params.homeDir?.trim() || os.homedir();
  if (!homeDir || isFilesystemRoot(path.resolve(homeDir))) {
    return [];
  }
  const candidates = selectPlatformOfficialConfigRelPaths(
    params.relPaths,
    params.platform ?? process.platform
  );
  const seen = new Set<string>();
  const resolvedList: string[] = [];

  for (const rawRel of candidates) {
    const safeRel = validateOfficialConfigRelPath(params.presetId, rawRel);
    if (!safeRel) continue;
    const absPath = path.resolve(homeDir, ...safeRel.split('/'));
    if (seen.has(absPath)) continue;
    if (!isSafeRemovableHomeDescendant(homeDir, absPath)) continue;
    seen.add(absPath);
    resolvedList.push(absPath);
  }
  return resolvedList;
}

/**
 * Computes the disk footprint in bytes of a file or directory without following symlinks.
 */
export function computePathSizeBytes(targetPath: string, depth = 0): number {
  if (depth > MAX_DIR_WALK_DEPTH) return 0;
  let st: fsSync.Stats;
  try {
    st = fsSync.lstatSync(targetPath);
  } catch {
    return 0;
  }
  if (st.isSymbolicLink()) return 0;
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;

  let total = 0;
  let entries: fsSync.Dirent[];
  try {
    entries = fsSync.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const child = path.join(targetPath, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isFile()) {
      try {
        total += fsSync.lstatSync(child).size;
      } catch {
        // Ignore transient race
      }
    } else if (entry.isDirectory()) {
      total += computePathSizeBytes(child, depth + 1);
    }
  }
  return total;
}

/**
 * Non-blocking async disk footprint calculator using `fs/promises`, avoiding
 * event-loop stalls on large `node_modules` trees (`10,000+` files).
 */
export async function computePathSizeBytesAsync(targetPath: string, depth = 0): Promise<number> {
  if (depth > MAX_DIR_WALK_DEPTH) return 0;
  let st: fsSync.Stats;
  try {
    st = await lstat(targetPath);
  } catch {
    return 0;
  }
  if (st.isSymbolicLink()) return 0;
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;

  let entries: fsSync.Dirent[];
  try {
    entries = await readdir(targetPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    const child = path.join(targetPath, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isFile()) {
      try {
        total += (await lstat(child)).size;
      } catch {
        // Ignore transient race
      }
    } else if (entry.isDirectory()) {
      total += await computePathSizeBytesAsync(child, depth + 1);
    }
  }
  return total;
}

/**
 * Async variant of `removeSafeOfficialConfigPaths` keeping official config purge non-blocking.
 */
export async function removeSafeOfficialConfigPathsAsync(params: {
  presetId: string;
  relPaths?: AcpOfficialConfigRelPaths;
  homeDir?: string;
  platform?: NodeJS.Platform;
}): Promise<{ removedPaths: string[]; freedBytes: number }> {
  const homeDir = params.homeDir?.trim() || os.homedir();
  const safePaths = resolveSafeRemovableConfigPaths(params);
  const removedPaths: string[] = [];
  let freedBytes = 0;

  for (const target of safePaths) {
    if (!isSafeRemovableHomeDescendant(homeDir, target)) continue;
    const size = await computePathSizeBytesAsync(target);
    try {
      await rm(target, { recursive: true, force: true });
      removedPaths.push(target);
      freedBytes += size;
    } catch {
      // Best-effort skip locked file
    }
  }
  return { removedPaths, freedBytes };
}

/**
 * Safely deletes allowlisted, symlink-verified official config/auth paths under `homeDir`,
 * returning the exact removed absolute paths and total reclaimed bytes.
 */
export function removeSafeOfficialConfigPaths(params: {
  presetId: string;
  relPaths?: AcpOfficialConfigRelPaths;
  homeDir?: string;
  platform?: NodeJS.Platform;
}): { removedPaths: string[]; freedBytes: number } {
  const homeDir = params.homeDir?.trim() || os.homedir();
  const safePaths = resolveSafeRemovableConfigPaths(params);
  const removedPaths: string[] = [];
  let freedBytes = 0;

  for (const target of safePaths) {
    // Re-verify right before deletion to close TOCTOU window
    if (!isSafeRemovableHomeDescendant(homeDir, target)) continue;
    const size = computePathSizeBytes(target);
    try {
      fsSync.rmSync(target, { recursive: true, force: true });
      removedPaths.push(target);
      freedBytes += size;
    } catch {
      // Best-effort skip locked file
    }
  }

  return { removedPaths, freedBytes };
}
