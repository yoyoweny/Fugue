import * as fsSync from 'node:fs';
import { rm } from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import type {
  AcpAgentInstallProgress,
  AcpRemoteManifestEntry
} from '@fugue/protocol';
import {
  getManagedAgentDir,
  getManagedAgentsRootDir,
  invalidateManagedDirSizeCache,
  MANAGED_RECEIPT_FILENAME
} from './managed-detection.js';
import {
  computePathSizeBytesAsync,
  removeSafeOfficialConfigPathsAsync
} from './path-safety.js';

export interface UninstallManagedAgentParams {
  id: string;
  dataDir: string;
  manifestEntry?: AcpRemoteManifestEntry;
  /** Defaults to `true` per Founder decision: purge allowlisted official config/auth dirs. */
  purgeOfficialConfig?: boolean;
  beforeDelete: () => Promise<void>;
  clearFugueState: () => Promise<void>;
  onProgress: (progress: AcpAgentInstallProgress) => void;
  signal?: AbortSignal;
  homeDir?: string;
  platform?: NodeJS.Platform;
  now?: () => number;
}

export interface UninstallManagedAgentOutcome {
  ok: boolean;
  removedPaths: string[];
  freedBytes: number;
}

function isStrictManagedAgentDir(dataDir: string, agentId: string, candidateDir: string): boolean {
  const managedRoot = path.resolve(getManagedAgentsRootDir(dataDir));
  const resolvedCandidate = path.resolve(candidateDir);
  if (resolvedCandidate !== path.resolve(getManagedAgentDir(dataDir, agentId))) {
    return false;
  }
  const rel = path.relative(managedRoot, resolvedCandidate);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }
  try {
    const st = fsSync.lstatSync(resolvedCandidate);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  } catch {
    return false;
  }
  return fsSync.existsSync(path.join(resolvedCandidate, MANAGED_RECEIPT_FILENAME));
}

/**
 * Cleanly uninstalls a Fugue-managed ACP agent:
 * 1. Stops & evicts running ACP processes and unregisters the bridge.
 * 2. Deletes ONLY `<dataDir>/managed-agents/<id>` (NEVER touches external system binaries).
 * 3. Resets Fugue stored config (`enabled: false`, wipes probe/model cache) & SQLite handles.
 * 4. By default (`purgeOfficialConfig !== false`), removes symlink-verified allowlisted official
 *    config/auth directories under `$HOME` so uninstall leaves zero residue.
 */
export async function runManagedAgentUninstall(
  params: UninstallManagedAgentParams
): Promise<UninstallManagedAgentOutcome> {
  const nowFn = params.now ?? Date.now;
  const homeDir = params.homeDir ?? os.homedir();
  const platform = params.platform ?? process.platform;
  const removedPaths: string[] = [];
  let freedBytes = 0;

  const emit = (
    phase: AcpAgentInstallProgress['phase'],
    percent: number,
    message: string,
    error?: string
  ): void => {
    params.onProgress({
      agentId: params.id,
      operation: 'uninstall',
      phase,
      percent,
      message,
      ...(error !== undefined ? { error } : {}),
      updatedAt: nowFn()
    });
  };

  const throwIfAborted = (): void => {
    if (params.signal?.aborted) {
      throw new Error('Operation cancelled by user.');
    }
  };

  try {
    throwIfAborted();
    const managedDir = getManagedAgentDir(params.dataDir, params.id);
    const hasManagedDir = isStrictManagedAgentDir(params.dataDir, params.id, managedDir);
    const dirSize = hasManagedDir ? await computePathSizeBytesAsync(managedDir) : 0;
    throwIfAborted();

    emit('stopping', 15, `Stopping ${params.manifestEntry?.displayName ?? params.id}...`);
    await params.beforeDelete();
    throwIfAborted();

    emit('cleaning', 45, `Removing Fugue-managed files for ${params.id}...`);
    if (hasManagedDir) {
      await rm(managedDir, { recursive: true, force: true });
      invalidateManagedDirSizeCache(managedDir);
      removedPaths.push(managedDir);
      freedBytes += dirSize;
    }

    emit('cleaning', 70, 'Clearing Fugue configuration and session handles...');
    await params.clearFugueState();

    if (params.purgeOfficialConfig !== false && params.manifestEntry?.officialConfigRelPaths) {
      emit('cleaning', 85, 'Removing official local configuration and auth caches...');
      const purged = await removeSafeOfficialConfigPathsAsync({
        presetId: params.id,
        relPaths: params.manifestEntry.officialConfigRelPaths,
        homeDir,
        platform
      });
      removedPaths.push(...purged.removedPaths);
      freedBytes += purged.freedBytes;
    }

    emit('done', 100, `Uninstalled ${params.manifestEntry?.displayName ?? params.id}.`);
    return {
      ok: true,
      removedPaths,
      freedBytes
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (params.signal?.aborted) {
      emit('cancelled', 0, 'Cancelled by user.');
    } else {
      emit('failed', 0, errMsg, errMsg);
    }
    throw err;
  }
}
