import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { atomicWriteFile } from '../file-mutation.js';
import { assertPathInSandbox } from '../sandbox.js';
import { computeSha256 } from '../utils.js';
import type { RollbackSnapshotOptions, RollbackSnapshotResult } from './types.js';

/**
 * Atomically restores a file from a previously created Copy-on-Write snapshot.
 */
export async function rollbackSnapshot(
  snapshotPath: string,
  targetPath: string,
  options?: RollbackSnapshotOptions
): Promise<RollbackSnapshotResult> {
  const resolvedTarget =
    options?.workspaceRoot !== undefined
      ? await assertPathInSandbox(options.workspaceRoot, targetPath, 'write')
      : path.resolve(targetPath);

  const snapshotBytes = await fs.readFile(snapshotPath);
  const existingStat = await fs.stat(resolvedTarget).catch(() => undefined);
  await fs.mkdir(path.dirname(resolvedTarget), { recursive: true });
  await atomicWriteFile(
    resolvedTarget,
    snapshotBytes,
    existingStat !== undefined ? existingStat.mode & 0o777 : undefined
  );

  const fileSha256 = computeSha256(snapshotBytes);
  options?.fileHashTracker?.set(resolvedTarget, fileSha256);

  return {
    restoredPath: resolvedTarget,
    fileSha256
  };
}
