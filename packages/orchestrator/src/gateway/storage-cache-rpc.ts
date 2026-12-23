import { readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  SystemClearCachesRpcResult,
  SystemStorageStatsRpcResult
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { RpcMethodHandler } from './types.js';

export interface StorageCacheRpcContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator?: LocalWorkspaceOrchestrator;
  dataDir?: string;
}

function measureDirectoryBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += measureDirectoryBytes(fullPath);
      } else if (entry.isFile()) {
        try {
          total += statSync(fullPath).size;
        } catch {
          // Ignore concurrently deleted file
        }
      }
    }
  } catch {
    // Missing or unreadable directory
  }
  return total;
}

function clearDirectoryFiles(dirPath: string, filterFn?: (fileName: string) => boolean): {
  removedCount: number;
  freedBytes: number;
} {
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
      } else if (entry.isFile() && (!filterFn || filterFn(entry.name))) {
        try {
          const size = statSync(fullPath).size;
          rmSync(fullPath, { force: true });
          removedCount += 1;
          freedBytes += size;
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
  explicitDataDir?: string
): SystemStorageStatsRpcResult {
  const dbStats = orchestrator?.store.getDatabaseStorageStats() ?? {
    dbBytes: 0,
    walBytes: 0,
    freelistBytes: 0,
    autoVacuumMode: 'NONE' as const
  };
  const { dataDir, artifactDirs, logDirs } = resolveCacheDirectories(orchestrator, explicitDataDir);
  let artifactsBytes = 0;
  for (const dir of artifactDirs) {
    artifactsBytes += measureDirectoryBytes(dir);
  }
  let logsBytes = 0;
  for (const dir of logDirs) {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && isSafePrunableLogFile(entry.name)) {
          try {
            logsBytes += statSync(path.join(dir, entry.name)).size;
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
  const totalBytes = dbStats.dbBytes + dbStats.walBytes + artifactsBytes + logsBytes;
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
 * Strictly preserves all user conversations, StateCards, MEMORY.md, skills, and vault credentials.
 */
export function registerStorageCacheRpcMethods(ctx: StorageCacheRpcContext): void {
  ctx.registerMethod('system.storageStats', (): SystemStorageStatsRpcResult =>
    computeSystemStorageStats(ctx.orchestrator, ctx.dataDir)
  );

  ctx.registerMethod('system.clearCaches', (): SystemClearCachesRpcResult => {
    const before = computeSystemStorageStats(ctx.orchestrator, ctx.dataDir);
    const { artifactDirs, logDirs } = resolveCacheDirectories(ctx.orchestrator, ctx.dataDir);

    let reclaimedArtifactsCount = 0;
    let freedArtifactBytes = 0;
    for (const dir of artifactDirs) {
      const res = clearDirectoryFiles(dir);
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
              const size = statSync(fullPath).size;
              rmSync(fullPath, { force: true });
              reclaimedLogFilesCount += 1;
              freedLogBytes += size;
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

    const after = computeSystemStorageStats(ctx.orchestrator, ctx.dataDir);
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
