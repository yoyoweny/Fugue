import { spawn } from 'node:child_process';
import * as fsSync from 'node:fs';
import { readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  spawnBridgeProcess,
  type ProcessGroupKiller,
  type SpawnLike
} from '@fugue/bridges';
import { getManagedAgentsRootDir } from './managed-detection.js';
import { MANAGED_RUNTIME_DIR_NAME } from './runtime-bootstrap.js';

const MAX_LINE_CHARS = 240;
const MAX_STUB_INSPECT_BYTES = 8_192;
const POSTINSTALL_STUB_RE = /postinstall\s+script\s+was\s+not\s+run/i;
const ORPHAN_STAGING_RE = /^\.(?:staging|backup|npm-staging|npm-backup)-/;
export const DEFAULT_ORPHAN_SWEEP_MIN_AGE_MS = 10_000;

export function assertNotPostinstallStubFile(filePath: string | undefined, pkgName: string): void {
  if (!filePath) return;
  let text: string;
  try {
    const real = fsSync.realpathSync(filePath);
    const st = fsSync.statSync(real);
    if (!st.isFile() || st.size === 0 || st.size > MAX_STUB_INSPECT_BYTES) return;
    text = fsSync.readFileSync(real, 'utf8');
  } catch {
    return;
  }
  if (POSTINSTALL_STUB_RE.test(text)) {
    throw new Error(`Installed package "${pkgName}" postinstall script did not run (broken placeholder stub detected).`);
  }
}

export async function verifyRealManagedBinaryNotStub(params: {
  stagedBin?: string;
  stagedJs?: string;
  pkgName: string;
  execPath: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  killGroup: ProcessGroupKiller;
  signal?: AbortSignal;
  spawnImpl?: SpawnLike;
}): Promise<void> {
  const { stagedBin, stagedJs, pkgName, execPath, env, platform, killGroup, signal } = params;
  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }
  const cmd = stagedBin ?? execPath;
  const args = stagedBin ? ['--version'] : [stagedJs!, '--version'];
  const spawnFn: SpawnLike = params.spawnImpl ?? ((c, a, o) => spawn(c, a, o));
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    if (signal?.aborted) {
      reject(new Error('Operation cancelled by user.'));
      return;
    }
    let output = '';
    const child = spawnBridgeProcess(
      spawnFn,
      cmd,
      args,
      { env, stdio: ['ignore', 'pipe', 'pipe'], detached: platform !== 'win32', windowsHide: true },
      platform
    );
    const onAbort = () => {
      killGroup(child.pid);
      finish(new Error('Operation cancelled by user.'));
    };
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      err ? reject(err) : resolve();
    };
    const timer = setTimeout(() => {
      killGroup(child.pid);
      finish(new Error(`Verification of "${pkgName}" (--version) timed out.`));
    }, 12_000);
    timer.unref?.();
    const onData = (chunk: Buffer | string) => {
      if (output.length < 4_096) output += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('error', (err) => {
      finish(new Error(`Installed package "${pkgName}" failed to launch during verification: ${err.message}`));
    });
    child.once('close', (code) => {
      if (signal?.aborted) {
        finish(new Error('Operation cancelled by user.'));
        return;
      }
      if (POSTINSTALL_STUB_RE.test(output)) {
        finish(new Error(`Installed package "${pkgName}" postinstall script did not run (broken placeholder stub detected).`));
        return;
      }
      if (code !== 0) {
        const preview = output.trim().slice(0, 240);
        finish(
          new Error(
            `Installed package "${pkgName}" failed binary verification (exit code ${String(code)})${preview ? `: ${preview}` : '.'}`
          )
        );
        return;
      }
      finish();
    });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function sanitizeInstallLogLine(line: string, homeDir: string): string {
  let clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/[\r\0]/g, '').trim();
  if (!clean) return '';
  if (homeDir && homeDir.length > 2) {
    const normalizedHome = homeDir.replace(/\\/g, '/');
    clean = clean.split(homeDir).join('~').split(normalizedHome).join('~');
  }
  clean = clean.replace(/(?:Bearer|token|password|secret|apikey|api_key)[=:\s]+\S+/gi, '[REDACTED]');
  return clean.length > MAX_LINE_CHARS ? `${clean.slice(0, MAX_LINE_CHARS - 1)}…` : clean;
}

export async function swapDirectoryAtomic(stagingDir: string, targetDir: string): Promise<void> {
  const backupDir = `${targetDir}.backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const hadExisting = fsSync.existsSync(targetDir);
  if (hadExisting) {
    await rename(targetDir, backupDir);
  }
  try {
    await rename(stagingDir, targetDir);
  } catch (err) {
    if (hadExisting && fsSync.existsSync(backupDir) && !fsSync.existsSync(targetDir)) {
      await rename(backupDir, targetDir).catch(() => undefined);
    }
    throw err;
  }
  if (hadExisting) {
    await rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Asynchronously sweeps orphan `.staging-*`, `.backup-*`, `.npm-staging-*`, and `.npm-backup-*`
 * directories left behind by abrupt daemon crashes or hard kills.
 * Applies an `mtime` grace window (`minAgeMs`, default 10s) so concurrently created live staging
 * directories are never mistakenly deleted.
 */
export async function sweepOrphanManagedStagingDirs(
  dataDir: string,
  options?: { minAgeMs?: number; nowMs?: number }
): Promise<number> {
  const minAgeMs = options?.minAgeMs ?? DEFAULT_ORPHAN_SWEEP_MIN_AGE_MS;
  const sweepStartedAt = options?.nowMs ?? Date.now();
  const cutoffMs = sweepStartedAt - Math.max(0, minAgeMs);
  const roots = [
    getManagedAgentsRootDir(dataDir),
    path.join(path.resolve(dataDir), MANAGED_RUNTIME_DIR_NAME)
  ];
  let removed = 0;
  for (const root of roots) {
    let entries: fsSync.Dirent[];
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (
        ORPHAN_STAGING_RE.test(entry.name) ||
        /\.backup-\d+-[a-z0-9]+$/i.test(entry.name)
      ) {
        const target = path.join(root, entry.name);
        try {
          if (minAgeMs > 0) {
            const info = await stat(target);
            if (info.mtimeMs > cutoffMs) {
              continue;
            }
          }
          await rm(target, { recursive: true, force: true });
          removed += 1;
        } catch {
          // Best-effort sweep
        }
      }
    }
  }
  return removed;
}
