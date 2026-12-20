import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ToolResultContentBlock } from '@fugue/protocol';

export const TOOL_CLUE_STUB_PREFIX = '[Tool Clue |';
export const LEGACY_ARCHIVED_STUB_PREFIX = '[Archived Tool Output |';
export const DEFAULT_ARTIFACT_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_ARTIFACT_MAX_FILES = 500;
const CLUE_PREVIEW_MAX_CHARS = 120;
const CLUE_TARGET_MAX_CHARS = 48;

export interface PersistArtifactParams {
  artifactDir: string;
  content: string;
  maxBytes?: number;
  maxFiles?: number;
}

export interface PersistArtifactResult {
  artifactId: string;
  artifactPath: string;
  /** True only when payload fit within budget, persisted to disk, survived LRU bounds, and passed readback verification. */
  persisted: boolean;
  /** Diagnostic reason when `persisted` is false. */
  reason?: string;
}

export interface BuildToolClueStubParams {
  block: ToolResultContentBlock;
  artifactDir: string;
  toolArgs?: Record<string, unknown>;
  maxBytes?: number;
  maxFiles?: number;
}

export interface BuildToolClueStubResult {
  stub: string;
  artifactId: string;
  artifactPath: string;
  /** True only when the underlying cold artifact passed write, budget, and readback verification. */
  persisted: boolean;
  /** Non-empty diagnostic warning when persistence failed so callers keep inline text instead of an unreadable stub. */
  warning?: string;
}

export interface ReadArtifactResult {
  artifactPath: string;
  content: string;
  truncated: boolean;
}

export function isArchivedToolStub(content: string): boolean {
  return (
    content.startsWith(TOOL_CLUE_STUB_PREFIX) ||
    content.startsWith(LEGACY_ARCHIVED_STUB_PREFIX)
  );
}

function sanitizeClueSegment(raw: string, maxChars: number): string {
  const collapsed = raw
    .replace(/\|/g, '/')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(8, maxChars - 3)).trimEnd()}...`;
}

export function extractToolTargetHint(
  toolName: string,
  args?: Record<string, unknown>,
  fallbackContent?: string
): string {
  if (args) {
    const candidateKeys = [
      'path', 'filePath', 'file_path', 'command', 'pattern', 'query', 'url',
      'docId', 'collectionId', 'artifactId', 'subPath'
    ] as const;
    for (const key of candidateKeys) {
      const value = args[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return sanitizeClueSegment(value, CLUE_TARGET_MAX_CHARS);
      }
    }
  }
  if (fallbackContent) {
    const firstLine = fallbackContent
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (firstLine) {
      return sanitizeClueSegment(firstLine, CLUE_TARGET_MAX_CHARS);
    }
  }
  return sanitizeClueSegment(toolName, CLUE_TARGET_MAX_CHARS);
}

export function enforceArtifactDirBounds(
  artifactDir: string,
  maxBytes: number = DEFAULT_ARTIFACT_MAX_BYTES,
  maxFiles: number = DEFAULT_ARTIFACT_MAX_FILES,
  protectedPath?: string
): { removedCount: number; remainingBytes: number; remainingFiles: number } {
  const safeMaxBytes = Math.max(1_024, Math.floor(maxBytes));
  const safeMaxFiles = Math.max(1, Math.floor(maxFiles));
  const resolvedProtected = protectedPath !== undefined ? path.resolve(protectedPath) : undefined;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(artifactDir, { withFileTypes: true });
  } catch {
    return { removedCount: 0, remainingBytes: 0, remainingFiles: 0 };
  }

  interface ArtifactFileStat {
    fullPath: string;
    size: number;
    mtimeMs: number;
    isProtected: boolean;
  }

  const files: ArtifactFileStat[] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    if (!entry.name.endsWith('.txt') && !entry.name.endsWith('.log')) {
      continue;
    }
    const fullPath = path.join(artifactDir, entry.name);
    try {
      const st = fs.statSync(fullPath);
      files.push({
        fullPath,
        size: st.size,
        mtimeMs: st.mtimeMs,
        isProtected: resolvedProtected !== undefined && path.resolve(fullPath) === resolvedProtected
      });
      totalBytes += st.size;
    } catch {
      // Ignore concurrently removed files.
    }
  }

  if (files.length <= safeMaxFiles && totalBytes <= safeMaxBytes) {
    return { removedCount: 0, remainingBytes: totalBytes, remainingFiles: files.length };
  }

  // LRU eviction: oldest mtime first, evicting non-protected files strictly before protectedPath
  files.sort((a, b) => {
    if (a.isProtected !== b.isProtected) {
      return a.isProtected ? 1 : -1;
    }
    return a.mtimeMs - b.mtimeMs;
  });
  let removedCount = 0;
  let remainingFiles = files.length;

  for (const file of files) {
    if (remainingFiles <= safeMaxFiles && totalBytes <= safeMaxBytes) {
      break;
    }
    try {
      fs.unlinkSync(file.fullPath);
      removedCount += 1;
      remainingFiles -= 1;
      totalBytes = Math.max(0, totalBytes - file.size);
    } catch {
      // Ignore deletion errors.
    }
  }

  return { removedCount, remainingBytes: totalBytes, remainingFiles };
}

/**
 * Persists a raw tool payload content-addressed by SHA-256 (automatic deduplication),
 * verifies payload budget + bounded per-project LRU eviction (default: 50 MB / 500 files),
 * AND verifies disk readback before reporting `persisted: true`.
 * Disk/budget failures are returned explicitly (`persisted: false`) instead of throwing so
 * callers never substitute canonical context with an unreadable artifact stub.
 */
export function persistContentAddressedArtifact(
  params: PersistArtifactParams
): PersistArtifactResult {
  const hash = createHash('sha256').update(params.content, 'utf8').digest('hex');
  const artifactId = hash.slice(0, 16);
  const artifactPath = path.join(params.artifactDir, `${artifactId}.txt`);
  const safeMaxBytes = Math.max(1_024, Math.floor(params.maxBytes ?? DEFAULT_ARTIFACT_MAX_BYTES));
  const safeMaxFiles = Math.max(1, Math.floor(params.maxFiles ?? DEFAULT_ARTIFACT_MAX_FILES));
  const payloadBytes = Buffer.byteLength(params.content, 'utf8');

  if (payloadBytes > safeMaxBytes) {
    return { artifactId, artifactPath, persisted: false, reason: `payload_exceeds_budget (${payloadBytes} bytes > ${safeMaxBytes} bytes)` };
  }

  try {
    const readLstat = (target: string): fs.Stats | undefined => {
      try { return fs.lstatSync(target); } catch { return undefined; }
    };
    if (readLstat(params.artifactDir)?.isSymbolicLink()) {
      return { artifactId, artifactPath, persisted: false, reason: 'symlink_artifact_dir_rejected' };
    }
    fs.mkdirSync(params.artifactDir, { recursive: true });
    const existingLstat = readLstat(artifactPath);
    if (existingLstat?.isSymbolicLink()) {
      return { artifactId, artifactPath, persisted: false, reason: 'symlink_artifact_rejected' };
    }
    let alreadyMatches = false;
    if (existingLstat?.isFile()) {
      try {
        if (fs.readFileSync(artifactPath, 'utf8') === params.content) {
          alreadyMatches = true;
          const now = new Date();
          try { fs.utimesSync(artifactPath, now, now); } catch { /* Ignore mtime refresh errors. */ }
        }
      } catch {
        alreadyMatches = false;
      }
    }

    if (!alreadyMatches) {
      const writeAtomicOnce = (): void => {
        const tmpPath = `${artifactPath}.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`;
        try {
          fs.writeFileSync(tmpPath, params.content, { encoding: 'utf8', flag: 'wx' });
          if (readLstat(artifactPath)?.isSymbolicLink()) {
            try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
            throw new Error('symlink_artifact_rejected');
          }
          fs.renameSync(tmpPath, artifactPath);
        } catch (err) {
          try { if (readLstat(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
          throw err;
        }
      };
      try {
        writeAtomicOnce();
      } catch (firstErr) {
        if (firstErr instanceof Error && firstErr.message === 'symlink_artifact_rejected') {
          return { artifactId, artifactPath, persisted: false, reason: 'symlink_artifact_rejected' };
        }
        const retryLstat = readLstat(artifactPath);
        if (retryLstat?.isSymbolicLink()) {
          return { artifactId, artifactPath, persisted: false, reason: 'symlink_artifact_rejected' };
        }
        if (!(retryLstat?.isFile() && fs.readFileSync(artifactPath, 'utf8') === params.content)) {
          writeAtomicOnce();
        }
      }
    }

    enforceArtifactDirBounds(params.artifactDir, safeMaxBytes, safeMaxFiles, artifactPath);

    // Mandatory readback verification: guarantee the persisted file still exists, is not a symlink, and matches verbatim.
    const postLstat = readLstat(artifactPath);
    if (!postLstat || postLstat.isSymbolicLink() || !postLstat.isFile()) {
      return {
        artifactId,
        artifactPath,
        persisted: false,
        reason: postLstat?.isSymbolicLink() ? 'symlink_artifact_rejected' : 'readback_missing_after_eviction'
      };
    }
    if (fs.readFileSync(artifactPath, 'utf8') !== params.content) {
      return { artifactId, artifactPath, persisted: false, reason: 'readback_content_mismatch' };
    }

    return { artifactId, artifactPath, persisted: true };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      artifactId,
      artifactPath,
      persisted: false,
      reason: `write_failed (${detail})`
    };
  }
}

/**
 * Formats a compact Structured Clue Stub for Tier-1 cold tool output archival:
 * `[Tool Clue | <toolName> | target=<shortTarget> | chars=<N> | artifact=<artifactId> | preview=<120c>]`
 *
 * Always checks write, budget, and readback verification; when `persisted === false`,
 * callers MUST NOT replace canonical tool output with the stub.
 */
export function buildStructuredToolClueStub(
  params: BuildToolClueStubParams
): BuildToolClueStubResult {
  const { block, artifactDir, toolArgs, maxBytes, maxFiles } = params;
  const persisted = persistContentAddressedArtifact({
    artifactDir,
    content: block.content,
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(maxFiles !== undefined ? { maxFiles } : {})
  });
  const target = extractToolTargetHint(block.toolName, toolArgs, block.content);
  const preview = sanitizeClueSegment(block.content.slice(0, 240), CLUE_PREVIEW_MAX_CHARS);
  const stub = `${TOOL_CLUE_STUB_PREFIX} ${block.toolName} | target=${target} | chars=${block.content.length} | artifact=${persisted.artifactId} | preview=${preview}]`;

  return {
    stub,
    artifactId: persisted.artifactId,
    artifactPath: persisted.artifactPath,
    persisted: persisted.persisted,
    ...(persisted.persisted
      ? {}
      : {
          warning: `Cold artifact archival skipped for tool "${block.toolName}" (${persisted.reason ?? 'unknown_error'}).`
        })
  };
}

export function buildInlineTruncatedToolFallback(
  block: ToolResultContentBlock,
  maxChars: number,
  warningReason: string
): string {
  const notice = `\n...[Inline truncated from ${block.content.length} chars; cold artifact archival unavailable: ${warningReason}]`;
  const safeBudget = Math.max(64, maxChars - notice.length);
  return block.content.length <= maxChars ? block.content : `${block.content.slice(0, safeBudget)}${notice}`;
}

const SAFE_ARTIFACT_ID_RE = /^[a-zA-Z0-9._-]+$/;

export function readArtifactById(
  artifactDirs: readonly string[],
  artifactId: string,
  maxChars = 12_000
): ReadArtifactResult | undefined {
  const cleanId = artifactId.trim();
  if (cleanId.length === 0 || cleanId.includes('..') || !SAFE_ARTIFACT_ID_RE.test(cleanId)) {
    return undefined;
  }
  const candidateNames = cleanId.includes('.') ? [cleanId] : [`${cleanId}.txt`, `${cleanId}.log`, cleanId];

  const visitedDirs = new Set<string>();
  const searchDirs: Array<{ dir: string; realDir: string }> = [];
  const isInsideRealDir = (realFile: string, realDir: string): boolean => {
    const rel = path.relative(realDir, realFile);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  for (const dir of artifactDirs) {
    const resolved = path.resolve(dir);
    if (visitedDirs.has(resolved)) continue;
    visitedDirs.add(resolved);
    try {
      if (fs.lstatSync(resolved).isSymbolicLink()) continue;
      const realRoot = fs.realpathSync(resolved);
      searchDirs.push({ dir: resolved, realDir: realRoot });
      for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const sub = path.join(resolved, entry.name);
        if (visitedDirs.has(sub)) continue;
        const realSub = fs.realpathSync(sub);
        if (!isInsideRealDir(realSub, realRoot)) continue;
        visitedDirs.add(sub);
        searchDirs.push({ dir: sub, realDir: realSub });
      }
    } catch { /* Directory may not exist yet. */ }
  }

  for (const { dir, realDir } of searchDirs) {
    for (const name of candidateNames) {
      const candidatePath = path.join(dir, name);
      try {
        const lstat = fs.lstatSync(candidatePath);
        if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
        const realCandidate = fs.realpathSync(candidatePath);
        if (!isInsideRealDir(realCandidate, realDir)) continue;
        const raw = fs.readFileSync(realCandidate, 'utf8');
        const unlimited = maxChars === Number.POSITIVE_INFINITY;
        const safeCap = unlimited ? raw.length : Math.max(256, Math.floor(maxChars));
        const truncated = !unlimited && raw.length > safeCap;
        const end = truncated && safeCap > 0 && raw.charCodeAt(safeCap - 1) >= 0xd800 && raw.charCodeAt(safeCap - 1) <= 0xdbff ? safeCap - 1 : safeCap;
        return { artifactPath: candidatePath, content: truncated ? raw.slice(0, end) : raw, truncated };
      } catch { /* Continue searching remaining candidates. */ }
    }
  }

  return undefined;
}
