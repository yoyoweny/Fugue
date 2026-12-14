import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  rollbackSnapshot,
  type RollbackSnapshotOptions,
  type RollbackSnapshotResult
} from './edit-file.js';
import { assertPathInSandbox } from './sandbox.js';
import { sanitizePathSegment } from './utils.js';

export interface SnapshotManagerOptions {
  snapshotDir: string;
  workspaceRoot?: string;
  fileHashTracker?: Map<string, string>;
}

export interface SnapshotRecord {
  runId: string;
  snapshotPath: string;
  fileName: string;
  sequence: number;
  sha256Prefix?: string;
  originalBaseName?: string;
  sizeBytes: number;
  createdAtMs: number;
}

export type SnapshotTargetMapping =
  | ReadonlyMap<string, string>
  | Readonly<Record<string, string>>
  | ((snapshot: SnapshotRecord) => string | undefined);

export interface RollbackRunEntry {
  snapshotPath: string;
  restoredPath: string;
  fileSha256: string;
}

export interface RollbackRunResult {
  runId: string;
  rolledBack: RollbackRunEntry[];
  skippedSnapshots: string[];
}

const SNAPSHOT_NAME_PATTERN = /^(\d+)_([a-f0-9]+)_(.+)\.snap$/i;
const LEADING_SEQ_PATTERN = /^(\d+)_/;

function assertValidRunId(runId: string): string {
  const trimmed = runId.trim();
  if (
    trimmed.length === 0 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new Error(`Invalid runId for SnapshotManager: ${JSON.stringify(runId)}`);
  }
  return sanitizePathSegment(trimmed);
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

function parseSnapshotFileName(fileName: string): {
  sequence: number;
  sha256Prefix?: string;
  originalBaseName?: string;
} {
  const fullMatch = SNAPSHOT_NAME_PATTERN.exec(fileName);
  if (fullMatch !== null) {
    const seqStr = fullMatch[1];
    const hashStr = fullMatch[2];
    const baseStr = fullMatch[3];
    if (seqStr !== undefined && hashStr !== undefined && baseStr !== undefined) {
      return {
        sequence: Number.parseInt(seqStr, 10),
        sha256Prefix: hashStr,
        originalBaseName: baseStr
      };
    }
  }

  const seqMatch = LEADING_SEQ_PATTERN.exec(fileName);
  if (seqMatch !== null && seqMatch[1] !== undefined) {
    return {
      sequence: Number.parseInt(seqMatch[1], 10)
    };
  }

  return {
    sequence: Number.POSITIVE_INFINITY
  };
}

function isReadonlyMap(
  mapping: SnapshotTargetMapping
): mapping is ReadonlyMap<string, string> {
  return mapping instanceof Map;
}

function resolveTargetFromMapping(
  snapshot: SnapshotRecord,
  targetMapping: SnapshotTargetMapping
): string | undefined {
  if (typeof targetMapping === 'function') {
    return targetMapping(snapshot);
  }

  if (isReadonlyMap(targetMapping)) {
    const byFullPath = targetMapping.get(snapshot.snapshotPath);
    if (byFullPath !== undefined) {
      return byFullPath;
    }
    const byFileName = targetMapping.get(snapshot.fileName);
    if (byFileName !== undefined) {
      return byFileName;
    }
    if (snapshot.originalBaseName !== undefined) {
      return targetMapping.get(snapshot.originalBaseName);
    }
    return undefined;
  }

  const byFullPath = targetMapping[snapshot.snapshotPath];
  if (byFullPath !== undefined) {
    return byFullPath;
  }
  const byFileName = targetMapping[snapshot.fileName];
  if (byFileName !== undefined) {
    return byFileName;
  }
  if (snapshot.originalBaseName !== undefined) {
    return targetMapping[snapshot.originalBaseName];
  }
  return undefined;
}

/**
 * Manages Copy-on-Write pre-edit snapshots stored under `<snapshotDir>/<runId>/`,
 * supporting chronological listing, single-step rollback, and reverse-order
 * full-run atomic rollback.
 */
export class SnapshotManager {
  private readonly snapshotDir: string;
  private readonly defaultWorkspaceRoot: string | undefined;
  private readonly defaultFileHashTracker: Map<string, string> | undefined;

  constructor(snapshotDirOrOptions: string | SnapshotManagerOptions) {
    if (typeof snapshotDirOrOptions === 'string') {
      if (snapshotDirOrOptions.trim().length === 0) {
        throw new Error('SnapshotManager requires a non-empty snapshotDir.');
      }
      this.snapshotDir = path.resolve(snapshotDirOrOptions);
      this.defaultWorkspaceRoot = undefined;
      this.defaultFileHashTracker = undefined;
    } else {
      if (snapshotDirOrOptions.snapshotDir.trim().length === 0) {
        throw new Error('SnapshotManager requires a non-empty snapshotDir.');
      }
      this.snapshotDir = path.resolve(snapshotDirOrOptions.snapshotDir);
      this.defaultWorkspaceRoot = snapshotDirOrOptions.workspaceRoot;
      this.defaultFileHashTracker = snapshotDirOrOptions.fileHashTracker;
    }
  }

  getRunSnapshotDir(runId: string): string {
    const safeRunId = assertValidRunId(runId);
    return path.join(this.snapshotDir, safeRunId);
  }

  async listSnapshots(runId: string): Promise<SnapshotRecord[]> {
    const runDir = this.getRunSnapshotDir(runId);

    const entries = await fs
      .readdir(runDir, { withFileTypes: true })
      .catch((err: unknown) => {
        if (isEnoent(err)) {
          return undefined;
        }
        throw err;
      });
    if (entries === undefined) {
      return [];
    }

    const records: SnapshotRecord[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) {
        continue;
      }

      const fullPath = path.join(runDir, entry.name);
      let stat: Stats;
      try {
        stat = await fs.stat(fullPath);
      } catch (err) {
        if (isEnoent(err)) {
          continue;
        }
        throw err;
      }

      const parsed = parseSnapshotFileName(entry.name);
      records.push({
        runId,
        snapshotPath: fullPath,
        fileName: entry.name,
        sequence: parsed.sequence,
        sha256Prefix: parsed.sha256Prefix,
        originalBaseName: parsed.originalBaseName,
        sizeBytes: stat.size,
        createdAtMs: stat.mtimeMs
      });
    }

    records.sort((a, b) => {
      if (a.sequence !== b.sequence) {
        return a.sequence - b.sequence;
      }
      if (a.createdAtMs !== b.createdAtMs) {
        return a.createdAtMs - b.createdAtMs;
      }
      return a.fileName.localeCompare(b.fileName);
    });

    return records;
  }

  async rollbackSingle(
    snapshotPath: string,
    targetPath: string,
    options?: RollbackSnapshotOptions
  ): Promise<RollbackSnapshotResult> {
    const canonicalSnapshot = await assertPathInSandbox(
      this.snapshotDir,
      snapshotPath,
      'read'
    );

    return rollbackSnapshot(canonicalSnapshot, targetPath, {
      workspaceRoot: options?.workspaceRoot ?? this.defaultWorkspaceRoot,
      fileHashTracker: options?.fileHashTracker ?? this.defaultFileHashTracker
    });
  }

  /**
   * Atomically rolls back all snapshots belonging to `runId` in reverse
   * chronological/sequence order so multi-edit files return to their original
   * pre-run state.
   */
  async rollbackRun(
    runId: string,
    targetMapping: SnapshotTargetMapping,
    options?: RollbackSnapshotOptions
  ): Promise<RollbackRunResult> {
    const snapshots = await this.listSnapshots(runId);
    const rolledBack: RollbackRunEntry[] = [];
    const skippedSnapshots: string[] = [];

    for (let i = snapshots.length - 1; i >= 0; i--) {
      const snapshot = snapshots[i];
      if (snapshot === undefined) {
        continue;
      }
      const targetPath = resolveTargetFromMapping(snapshot, targetMapping);
      if (targetPath === undefined) {
        skippedSnapshots.push(snapshot.snapshotPath);
        continue;
      }

      const restored = await this.rollbackSingle(
        snapshot.snapshotPath,
        targetPath,
        options
      );
      rolledBack.push({
        snapshotPath: snapshot.snapshotPath,
        restoredPath: restored.restoredPath,
        fileSha256: restored.fileSha256
      });
    }

    return {
      runId,
      rolledBack,
      skippedSnapshots
    };
  }
}
