import { readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  SystemClearCachesRpcResult,
  SystemStorageStatsRpcResult
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { RpcMethodHandler } from './types.js';

export const DEFAULT_CACHE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

export interface StorageCacheRpcContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator?: LocalWorkspaceOrchestrator;
  dataDir?: string;
}

interface ProtectedCacheScope {
  readonly protectedArtifactNames: ReadonlySet<string>;
  readonly runningWorkspaceRoots: ReadonlySet<string>;
}

const ARTIFACT_REF_RE = /\bartifact=([a-zA-Z0-9._-]+)/g;
const ARTIFACT_PATH_RE = /(?:^|[/\\])artifacts[/\\]([a-zA-Z0-9._-]+)/g;

function recordArtifactRefsFromText(text: string, target: Set<string>): void {
  ARTIFACT_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ARTIFACT_REF_RE.exec(text)) !== null) {
    const ref = match[1];
    if (ref) {
      target.add(ref);
      target.add(ref.replace(/\.(txt|log)$/i, ''));
    }
  }
  ARTIFACT_PATH_RE.lastIndex = 0;
  while ((match = ARTIFACT_PATH_RE.exec(text)) !== null) {
    const ref = match[1];
    if (ref) {
      target.add(ref);
      target.add(ref.replace(/\.(txt|log)$/i, ''));
    }
  }
}

function collectProtectedCacheScope(
  orchestrator?: LocalWorkspaceOrchestrator
): ProtectedCacheScope {
  const protectedArtifactNames = new Set<string>();
  const runningWorkspaceRoots = new Set<string>();
  if (!orchestrator) {
    return { protectedArtifactNames, runningWorkspaceRoots };
  }
  for (const project of orchestrator.store.listProjects()) {
    const agents = orchestrator.store.listProjectAgents(project.projectId);
    for (const agent of agents) {
      if (agent.archivedAt !== undefined) continue;
      if (agent.lifecycleState === 'WORKING' || agent.lifecycleState === 'AWAITING_APPROVAL') {
        if (project.workspaceRoot) runningWorkspaceRoots.add(path.resolve(project.workspaceRoot));
        if (agent.worktreePath) runningWorkspaceRoots.add(path.resolve(agent.worktreePath));
      }
      const messages = orchestrator.store.listAgentMessages(agent.agentId);
      for (const msg of messages) {
        for (const block of msg.blocks) {
          if (block.type === 'tool_result') {
            if (block.archivedArtifactPath) {
              const base = path.basename(block.archivedArtifactPath);
              protectedArtifactNames.add(base);
              protectedArtifactNames.add(base.replace(/\.(txt|log)$/i, ''));
            }
            recordArtifactRefsFromText(block.content, protectedArtifactNames);
          } else if (block.type === 'text' && block.text.length > 0) {
            recordArtifactRefsFromText(block.text, protectedArtifactNames);
          }
        }
      }
    }
  }
  return { protectedArtifactNames, runningWorkspaceRoots };
}

function isProtectedArtifactFile(filePath: string, fileName: string, scope: ProtectedCacheScope): boolean {
  const stem = fileName.replace(/\.(txt|log)$/i, '');
  if (scope.protectedArtifactNames.has(fileName) || scope.protectedArtifactNames.has(stem)) {
    return true;
  }
  const resolved = path.resolve(filePath);
  for (const runningRoot of scope.runningWorkspaceRoots) {
    if (resolved.startsWith(`${runningRoot}${path.sep}`)) {
      return true;
    }
  }
  return false;
}

function isFileExpired(mtimeMs: number, nowMs: number, retentionMs: number): boolean {
  if (retentionMs <= 0) return true;
  return nowMs - mtimeMs >= retentionMs;
}

function measureDirectoryBytes(
  dirPath: string,
  options?: {
    filterFn?: (filePath: string, fileName: string, mtimeMs: number) => boolean;
  }
): { totalBytes: number; reclaimableBytes: number } {
  let totalBytes = 0;
  let reclaimableBytes = 0;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = measureDirectoryBytes(fullPath, options);
        totalBytes += sub.totalBytes;
        reclaimableBytes += sub.reclaimableBytes;
      } else if (entry.isFile()) {
        try {
          const st = statSync(fullPath);
          totalBytes += st.size;
          if (!options?.filterFn || options.filterFn(fullPath, entry.name, st.mtimeMs)) {
            reclaimableBytes += st.size;
          }
        } catch {
          // Ignore concurrently deleted file
        }
      }
    }
  } catch {
    // Missing or unreadable directory
  }
  return { totalBytes, reclaimableBytes };
}

function clearDirectoryFiles(
  dirPath: string,
  filterFn: (filePath: string, fileName: string, mtimeMs: number) => boolean
): { removedCount: number; freedBytes: number } {
  let removedCount = 0;
  let freedBytes = 0;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = clearDirectoryFiles(fullPath, filterFn);
        removedCount += sub.removedCount;
        freedBytes += sub.freedBytes;
      } else if (entry.isFile()) {
        try {
          const st = statSync(fullPath);
          if (!filterFn(fullPath, entry.name, st.mtimeMs)) continue;
          rmSync(fullPath, { force: true });
          removedCount += 1;
          freedBytes += st.size;
        } catch {
          // Ignore locked/concurrently deleted cache file
        }
      }
    }
  } catch {
    // Missing directory
  }
  return { removedCount, freedBytes };
}

function resolveCacheDirectories(
  orchestrator?: LocalWorkspaceOrchestrator,
  explicitDataDir?: string
): {
  dataDir?: string;
  artifactDirs: string[];
  logDirs: string[];
} {
  const dbPath = orchestrator?.store.path;
  const inferredDataDir =
    explicitDataDir?.trim() ||
    (dbPath && dbPath !== ':memory:' && !dbPath.startsWith('file:') ? path.dirname(dbPath) : undefined);

  const artifactDirs = new Set<string>();
  const logDirs = new Set<string>();
  if (inferredDataDir) {
    artifactDirs.add(path.join(inferredDataDir, 'artifacts'));
    artifactDirs.add(path.join(inferredDataDir, '.trace', 'artifacts'));
    logDirs.add(path.join(inferredDataDir, 'logs'));
    logDirs.add(path.join(inferredDataDir, '.trace'));
  }
  if (orchestrator) {
    for (const project of orchestrator.store.listProjects()) {
      if (project.workspaceRoot) {
        artifactDirs.add(path.join(project.workspaceRoot, '.trace', 'artifacts'));
      }
    }
  }
  return {
    ...(inferredDataDir !== undefined ? { dataDir: inferredDataDir } : {}),
    artifactDirs: [...artifactDirs],
    logDirs: [...logDirs]
  };
}

function isSafePrunableLogFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return lower.endsWith('.log') || lower.endsWith('.jsonl') || lower.endsWith('.tmp');
}

export function computeSystemStorageStats(
  orchestrator?: LocalWorkspaceOrchestrator,
  explicitDataDir?: string,
  options?: { retentionMs?: number; nowMs?: number }
): SystemStorageStatsRpcResult {
  const nowMs = options?.nowMs ?? Date.now();
  const retentionMs = Math.max(0, options?.retentionMs ?? DEFAULT_CACHE_RETENTION_MS);
  const protectedScope = collectProtectedCacheScope(orchestrator);
  const dbStats = orchestrator?.store.getDatabaseStorageStats() ?? {
    dbBytes: 0,
    walBytes: 0,
    freelistBytes: 0,
    autoVacuumMode: 'NONE' as const
  };
  const { dataDir, artifactDirs, logDirs } = resolveCacheDirectories(orchestrator, explicitDataDir);
  let totalArtifactsDiskBytes = 0;
  let artifactsBytes = 0;
  for (const dir of artifactDirs) {
    const measured = measureDirectoryBytes(dir, {
      filterFn: (fp, name, mtimeMs) =>
        isFileExpired(mtimeMs, nowMs, retentionMs) &&
        !isProtectedArtifactFile(fp, name, protectedScope)
    });
    totalArtifactsDiskBytes += measured.totalBytes;
    artifactsBytes += measured.reclaimableBytes;
  }
  let totalLogsDiskBytes = 0;
  let logsBytes = 0;
  for (const dir of logDirs) {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && isSafePrunableLogFile(entry.name)) {
          try {
            const st = statSync(path.join(dir, entry.name));
            totalLogsDiskBytes += st.size;
            if (isFileExpired(st.mtimeMs, nowMs, retentionMs)) {
              logsBytes += st.size;
            }
          } catch {
            // Ignore transient file
          }
        }
      }
    } catch {
      // Missing dir
    }
  }
  const totalReclaimableBytes = artifactsBytes + logsBytes + dbStats.freelistBytes;
  const totalBytes = dbStats.dbBytes + dbStats.walBytes + totalArtifactsDiskBytes + totalLogsDiskBytes;
  return {
    dbBytes: dbStats.dbBytes,
    walBytes: dbStats.walBytes,
    freelistBytes: dbStats.freelistBytes,
    artifactsBytes,
    logsBytes,
    totalReclaimableBytes,
    totalBytes,
    autoVacuumMode: dbStats.autoVacuumMode,
    ...(dataDir !== undefined ? { dataDirPath: dataDir } : {})
  };
}

/**
 * Registers `system.storageStats` and `system.clearCaches` RPCs.
 * Enforces a 7-day retention window and strictly preserves active-agent referenced
 * artifacts, user conversations, StateCards, MEMORY.md, skills, and vault credentials.
 */
export function registerStorageCacheRpcMethods(ctx: StorageCacheRpcContext): void {
  ctx.registerMethod('system.storageStats', (): SystemStorageStatsRpcResult =>
    computeSystemStorageStats(ctx.orchestrator, ctx.dataDir)
  );

  ctx.registerMethod('system.clearCaches', (rawParams): SystemClearCachesRpcResult => {
    const rawRetention =
      rawParams && typeof rawParams === 'object' && 'retentionMs' in rawParams
        ? (rawParams as { retentionMs?: unknown }).retentionMs
        : undefined;
    const retentionMs =
      typeof rawRetention === 'number' && Number.isFinite(rawRetention) && rawRetention >= 0
        ? rawRetention
        : DEFAULT_CACHE_RETENTION_MS;
    const nowMs = Date.now();
    const before = computeSystemStorageStats(ctx.orchestrator, ctx.dataDir, { retentionMs, nowMs });
    const protectedScope = collectProtectedCacheScope(ctx.orchestrator);
    const { artifactDirs, logDirs } = resolveCacheDirectories(ctx.orchestrator, ctx.dataDir);

    let reclaimedArtifactsCount = 0;
    let freedArtifactBytes = 0;
    for (const dir of artifactDirs) {
      const res = clearDirectoryFiles(
        dir,
        (fp, name, mtimeMs) =>
          isFileExpired(mtimeMs, nowMs, retentionMs) &&
          !isProtectedArtifactFile(fp, name, protectedScope)
      );
      reclaimedArtifactsCount += res.removedCount;
      freedArtifactBytes += res.freedBytes;
    }

    let reclaimedLogFilesCount = 0;
    let freedLogBytes = 0;
    for (const dir of logDirs) {
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && isSafePrunableLogFile(entry.name)) {
            const fullPath = path.join(dir, entry.name);
            try {
              const st = statSync(fullPath);
              if (!isFileExpired(st.mtimeMs, nowMs, retentionMs)) continue;
              rmSync(fullPath, { force: true });
              reclaimedLogFilesCount += 1;
              freedLogBytes += st.size;
            } catch {
              // Ignore locked log
            }
          }
        }
      } catch {
        // Missing dir
      }
    }

    if (ctx.orchestrator) {
      for (const project of ctx.orchestrator.store.listProjects()) {
        try {
          ctx.orchestrator.store.pruneOldDeltaEvents(project.projectId, 2_000);
        } catch {
          // Best-effort old delta pruning
        }
      }
      ctx.orchestrator.store.runIncrementalVacuum(1_000);
      ctx.orchestrator.store.checkpointWal();
    }

    const after = computeSystemStorageStats(ctx.orchestrator, ctx.dataDir, { retentionMs, nowMs });
    const dbDelta = Math.max(0, before.dbBytes + before.walBytes - (after.dbBytes + after.walBytes));
    const freedBytes = Math.max(
      freedArtifactBytes + freedLogBytes + dbDelta,
      Math.max(0, before.totalBytes - after.totalBytes)
    );

    return {
      ok: true,
      freedBytes,
      reclaimedArtifactsCount,
      reclaimedLogFilesCount,
      stats: after
    };
  });
}
