import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ToolExecutionContext } from '@consumagent/protocol';
import { sanitizePathSegment } from './utils.js';

const inProcessFileLocks = new Map<string, Promise<void>>();
let snapshotSequence = 0;

/**
 * In-process per-path FIFO async mutex used when Layer 2 does not inject a
 * `FileLeaseCoordinator` via `ctx.fileLease`.
 */
export async function withInProcessFileLock<T>(
  canonicalPath: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = inProcessFileLocks.get(canonicalPath) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  inProcessFileLocks.set(canonicalPath, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (inProcessFileLocks.get(canonicalPath) === chained) {
      inProcessFileLocks.delete(canonicalPath);
    }
  }
}

/**
 * Serializes mutations targeting `canonicalPath`, delegating to `ctx.fileLease`
 * when injected by Layer 2 and falling back to the local in-process lock otherwise.
 */
export async function withMutationLock<T>(
  ctx: ToolExecutionContext,
  canonicalPath: string,
  fn: () => Promise<T>
): Promise<T> {
  if (ctx.fileLease !== undefined) {
    return ctx.fileLease.withLease(
      {
        projectId: ctx.projectId,
        agentId: ctx.agentId,
        canonicalPath,
        signal: ctx.signal
      },
      fn
    );
  }
  return withInProcessFileLock(canonicalPath, fn);
}

/**
 * Writes `data` to a same-directory temporary file and atomically replaces
 * `targetPath` via `fs.rename`, cleaning up the temp file on failure.
 */
export async function atomicWriteFile(
  targetPath: string,
  data: Buffer,
  mode?: number
): Promise<void> {
  const dir = path.dirname(targetPath);
  const tempPath = path.join(dir, `.consumagent-tmp-${process.pid}-${randomUUID()}`);
  try {
    if (mode !== undefined) {
      await fs.writeFile(tempPath, data, { mode });
    } else {
      await fs.writeFile(tempPath, data);
    }
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Writes a Copy-on-Write pre-mutation snapshot under `<snapshotDir>/<runId>/`
 * with a monotonically increasing sequence number shared across `edit_file` and `write_file`.
 */
export async function writePreEditSnapshot(
  snapshotDir: string,
  runId: string,
  canonicalPath: string,
  originalBuffer: Buffer,
  currentSha256: string
): Promise<string> {
  const runSnapshotDir = path.join(snapshotDir, sanitizePathSegment(runId));
  snapshotSequence += 1;
  const snapshotFileName = `${String(snapshotSequence).padStart(4, '0')}_${currentSha256.slice(0, 12)}_${sanitizePathSegment(path.basename(canonicalPath))}.snap`;
  const snapshotPath = path.join(runSnapshotDir, snapshotFileName);

  await fs.mkdir(runSnapshotDir, { recursive: true });
  await fs.writeFile(snapshotPath, originalBuffer);
  return snapshotPath;
}
