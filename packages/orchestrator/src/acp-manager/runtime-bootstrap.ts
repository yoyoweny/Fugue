import * as fsSync from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { discoverAcpBinary } from '@fugue/bridges';
import type { AcpRegistryMirrorId } from '@fugue/protocol';
import { resolveRegistryMirrorUrl } from './registry-manifest.js';
import {
  acquireDirectoryLock,
  fetchAndReadWithTimeout,
  readResponseBufferWithLimit
} from './runtime-fetch.js';
import {
  extractTarGzSafe,
  extractTarGzSafeAsync,
  verifyTarballIntegrity
} from './tar-extract.js';

export { extractTarGzSafe, extractTarGzSafeAsync, verifyTarballIntegrity };

export const MANAGED_RUNTIME_DIR_NAME = 'managed-runtime';
const NPM_METADATA_TIMEOUT_MS = 20_000;
const NPM_TARBALL_TIMEOUT_MS = 120_000;
const MAX_NPM_TARBALL_BYTES = 128 * 1024 * 1024;

interface InFlightBootstrapEntry {
  promise: Promise<void>;
  controller: AbortController;
  waiters: number;
  logSubscribers: Set<(line: string) => void>;
}

const inFlightRuntimeBootstraps = new Map<string, InFlightBootstrapEntry>();

export interface ResolvedNpmRuntime {
  kind: 'system' | 'managed';
  command: string;
  prefixArgs: string[];
  env: NodeJS.ProcessEnv;
  runtimeBinDir?: string;
}

export interface EnsureNpmRuntimeOptions {
  dataDir: string;
  mirror: AcpRegistryMirrorId;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  execPath?: string;
  isElectron?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  resolveRegistryUrl?: (mirror: AcpRegistryMirrorId) => string;
  forceManagedRuntime?: boolean;
  onLog?: (line: string) => void;
}

export function prependPathEnv(
  env: NodeJS.ProcessEnv,
  dir: string,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const sep = platform === 'win32' ? ';' : ':';
  const existingKey =
    Object.keys(next).find((k) => k.toLowerCase() === 'path') ?? (platform === 'win32' ? 'Path' : 'PATH');
  const existingVal = next[existingKey] ?? '';
  const parts = existingVal.split(sep).filter((p) => p.length > 0);
  if (!parts.includes(dir)) {
    next[existingKey] = existingVal ? `${dir}${sep}${existingVal}` : dir;
  }
  return next;
}

function writeShimFileAtomic(targetPath: string, script: string, executable: boolean): void {
  try {
    if (fsSync.existsSync(targetPath) && fsSync.readFileSync(targetPath, 'utf8') === script) {
      if (executable) fsSync.chmodSync(targetPath, 0o755);
      return;
    }
  } catch {
    /* fall through to atomic rewrite */
  }
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    fsSync.writeFileSync(tmpPath, script, executable ? { encoding: 'utf8', mode: 0o755 } : 'utf8');
    if (executable) fsSync.chmodSync(tmpPath, 0o755);
    fsSync.renameSync(tmpPath, targetPath);
  } catch (err) {
    try { fsSync.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Ensures a portable `node` shim exists under `<dataDir>/managed-runtime/bin/` invoking the
 * bundled Electron / Node executable with `ELECTRON_RUN_AS_NODE=1`, enabling npm & JS-based ACP
 * agents to run on PCs with zero system Node.js installed.
 */
export function ensurePortableNodeShimDir(
  dataDir: string,
  options: { execPath?: string; platform?: NodeJS.Platform } = {}
): string {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const binDir = path.join(path.resolve(dataDir), MANAGED_RUNTIME_DIR_NAME, 'bin');
  fsSync.mkdirSync(binDir, { recursive: true });

  if (platform === 'win32') {
    const escapedExec = execPath.replace(/"/g, '');
    const cmdPath = path.join(binDir, 'node.cmd');
    const script = `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${escapedExec}" %*\r\n`;
    writeShimFileAtomic(cmdPath, script, false);
  } else {
    const escapedExec = execPath.replace(/'/g, `'\\''`);
    const shimPath = path.join(binDir, 'node');
    const script = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${escapedExec}' "$@"\n`;
    writeShimFileAtomic(shimPath, script, true);
  }
  return binDir;
}

/**
 * Ensures a portable `npm` shim exists under `<dataDir>/managed-runtime/bin/` invoking the
 * bundled Electron / Node executable with `ELECTRON_RUN_AS_NODE=1` and `npm-cli.js`, so package
 * `postinstall` hooks calling `spawnSync('npm', ...)` succeed on zero-npm machines too.
 */
export function ensurePortableNpmShim(
  dataDir: string,
  npmCliJs: string,
  options: { execPath?: string; platform?: NodeJS.Platform } = {}
): string {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const binDir = path.join(path.resolve(dataDir), MANAGED_RUNTIME_DIR_NAME, 'bin');
  fsSync.mkdirSync(binDir, { recursive: true });

  if (platform === 'win32') {
    const escapedExec = execPath.replace(/"/g, '');
    const escapedCli = npmCliJs.replace(/"/g, '');
    const cmdPath = path.join(binDir, 'npm.cmd');
    const script = `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${escapedExec}" "${escapedCli}" %*\r\n`;
    writeShimFileAtomic(cmdPath, script, false);
  } else {
    const escapedExec = execPath.replace(/'/g, `'\\''`);
    const escapedCli = npmCliJs.replace(/'/g, `'\\''`);
    const shimPath = path.join(binDir, 'npm');
    const script = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${escapedExec}' '${escapedCli}' "$@"\n`;
    writeShimFileAtomic(shimPath, script, true);
  }
  return binDir;
}

async function bootstrapManagedNpmOnce(params: {
  runtimeRoot: string;
  managedNpmDir: string;
  npmCliJs: string;
  options: EnsureNpmRuntimeOptions;
  signal: AbortSignal;
}): Promise<void> {
  const { runtimeRoot, managedNpmDir, npmCliJs, options, signal } = params;
  await mkdir(runtimeRoot, { recursive: true });
  const lockDir = path.join(runtimeRoot, '.bootstrap.lock');
  const acquired = await acquireDirectoryLock(lockDir, npmCliJs, signal);
  if (!acquired) return;
  try {
    if (fsSync.existsSync(npmCliJs)) return;
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('Global fetch is unavailable; cannot bootstrap portable npm runtime.');
    }
    const registryUrl = (options.resolveRegistryUrl ?? resolveRegistryMirrorUrl)(options.mirror).replace(
      /\/+$/,
      ''
    );
    options.onLog?.(`Bootstrapping portable package manager from ${registryUrl}...`);
    const meta = await fetchAndReadWithTimeout(
      fetchFn,
      `${registryUrl}/npm/latest`,
      NPM_METADATA_TIMEOUT_MS,
      async (metaRes) => {
        if (!metaRes.ok) {
          void metaRes.body?.cancel?.().catch(() => undefined);
          throw new Error(`Failed to fetch npm runtime metadata (HTTP ${metaRes.status}).`);
        }
        return (await metaRes.json()) as {
          version?: string;
          dist?: { tarball?: string; integrity?: string; shasum?: string };
        };
      },
      signal
    );
    const tarballUrl = meta.dist?.tarball?.trim();
    if (!tarballUrl || !/^https?:\/\//i.test(tarballUrl)) {
      throw new Error('Registry response missing valid npm tarball URL.');
    }

    const tgzBuf = await fetchAndReadWithTimeout(
      fetchFn,
      tarballUrl,
      NPM_TARBALL_TIMEOUT_MS,
      async (tgzRes, fetchSignal) => {
        if (!tgzRes.ok) {
          void tgzRes.body?.cancel?.().catch(() => undefined);
          throw new Error(`Failed to download portable npm tarball (HTTP ${tgzRes.status}).`);
        }
        return readResponseBufferWithLimit(tgzRes, MAX_NPM_TARBALL_BYTES, fetchSignal);
      },
      signal
    );
    if (signal.aborted) throw new Error('Operation cancelled by user.');
    verifyTarballIntegrity(tgzBuf, {
      ...(meta.dist?.integrity ? { integrity: meta.dist.integrity } : {}),
      ...(meta.dist?.shasum ? { shasum: meta.dist.shasum } : {})
    });

    const stagingDir = path.join(
      runtimeRoot,
      `.npm-staging-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    );
    try {
      await extractTarGzSafeAsync(tgzBuf, stagingDir);
      if (signal.aborted) throw new Error('Operation cancelled by user.');
      const stagedCli = path.join(stagingDir, 'package', 'bin', 'npm-cli.js');
      if (!fsSync.existsSync(stagedCli)) {
        throw new Error('Extracted portable npm archive is missing bin/npm-cli.js.');
      }
      await writeFile(
        path.join(stagingDir, '.fugue-runtime.json'),
        JSON.stringify({ schemaVersion: 1, version: meta.version ?? 'unknown', installedAt: Date.now() }),
        'utf8'
      );
      if (signal.aborted) throw new Error('Operation cancelled by user.');
      if (fsSync.existsSync(npmCliJs)) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        return;
      }
      let backupDir: string | undefined;
      if (fsSync.existsSync(managedNpmDir)) {
        backupDir = path.join(
          runtimeRoot,
          `.npm-backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        );
        await rename(managedNpmDir, backupDir);
      }
      try {
        await rename(stagingDir, managedNpmDir);
      } catch (renameErr) {
        if (fsSync.existsSync(npmCliJs)) {
          await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        } else {
          if (backupDir && fsSync.existsSync(backupDir) && !fsSync.existsSync(managedNpmDir)) {
            await rename(backupDir, managedNpmDir).catch(() => undefined);
          }
          throw renameErr;
        }
      }
      if (backupDir) {
        await rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
      }
      options.onLog?.(`Portable package manager ready (npm ${meta.version ?? 'latest'}).`);
    } catch (err) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  } finally {
    await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function awaitSingleFlightBootstrap(params: {
  runtimeKey: string;
  runtimeRoot: string;
  managedNpmDir: string;
  npmCliJs: string;
  options: EnsureNpmRuntimeOptions;
}): Promise<void> {
  const { runtimeKey, runtimeRoot, managedNpmDir, npmCliJs, options } = params;
  if (options.signal?.aborted) throw new Error('Operation cancelled by user.');
  let entry = inFlightRuntimeBootstraps.get(runtimeKey);
  if (entry && entry.controller.signal.aborted) {
    inFlightRuntimeBootstraps.delete(runtimeKey);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const logSubscribers = new Set<(line: string) => void>();
    const emitLog = (line: string): void => {
      for (const fn of logSubscribers) {
        try {
          fn(line);
        } catch {
          /* ignore subscriber callback error */
        }
      }
    };
    const promise = bootstrapManagedNpmOnce({
      runtimeRoot,
      managedNpmDir,
      npmCliJs,
      options: { ...options, onLog: emitLog },
      signal: controller.signal
    }).finally(() => {
      if (inFlightRuntimeBootstraps.get(runtimeKey) === entry) {
        inFlightRuntimeBootstraps.delete(runtimeKey);
      }
    });
    entry = { promise, controller, waiters: 0, logSubscribers };
    inFlightRuntimeBootstraps.set(runtimeKey, entry);
  }

  entry.waiters += 1;
  const waiterLog = options.onLog;
  if (waiterLog) entry.logSubscribers.add(waiterLog);
  let released = false;
  const releaseWaiter = (abortIfEmpty: boolean): void => {
    if (released) return;
    released = true;
    if (waiterLog) entry!.logSubscribers.delete(waiterLog);
    entry!.waiters = Math.max(0, entry!.waiters - 1);
    if (abortIfEmpty && entry!.waiters === 0) {
      if (inFlightRuntimeBootstraps.get(runtimeKey) === entry) {
        inFlightRuntimeBootstraps.delete(runtimeKey);
      }
      entry!.controller.abort();
    }
  };

  if (!options.signal) {
    try {
      await entry.promise;
    } finally {
      releaseWaiter(false);
    }
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      releaseWaiter(true);
      reject(new Error('Operation cancelled by user.'));
    };
    if (options.signal!.aborted) {
      onAbort();
      return;
    }
    options.signal!.addEventListener('abort', onAbort, { once: true });
    entry!.promise.then(
      () => {
        options.signal!.removeEventListener('abort', onAbort);
        releaseWaiter(false);
        resolve();
      },
      (err) => {
        options.signal!.removeEventListener('abort', onAbort);
        releaseWaiter(false);
        reject(err);
      }
    );
  });
}

export async function ensureNpmRuntime(
  options: EnsureNpmRuntimeOptions
): Promise<ResolvedNpmRuntime> {
  if (options.signal?.aborted) throw new Error('Operation cancelled by user.');
  const platform = options.platform ?? process.platform;
  const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  const execPath = options.execPath ?? process.execPath;

  const systemNode = options.forceManagedRuntime
    ? undefined
    : discoverAcpBinary('node', { env: baseEnv, platform });
  const systemNpm = options.forceManagedRuntime
    ? undefined
    : discoverAcpBinary('npm', { env: baseEnv, platform });

  if (systemNode && systemNpm) {
    return {
      kind: 'system',
      command: systemNpm,
      prefixArgs: [],
      env: baseEnv
    };
  }

  let runtimeBinDir: string | undefined;
  let childEnv = baseEnv;
  if (!systemNode) {
    runtimeBinDir = ensurePortableNodeShimDir(options.dataDir, { execPath, platform });
    childEnv = prependPathEnv(childEnv, runtimeBinDir, platform);
    options.onLog?.('Using Fugue built-in runtime shim (no system Node.js required).');
  }

  const runtimeKey = path.resolve(options.dataDir);
  const runtimeRoot = path.join(runtimeKey, MANAGED_RUNTIME_DIR_NAME);
  const managedNpmDir = path.join(runtimeRoot, 'npm');
  const npmCliJs = path.join(managedNpmDir, 'package', 'bin', 'npm-cli.js');

  if (!fsSync.existsSync(npmCliJs)) {
    await awaitSingleFlightBootstrap({
      runtimeKey,
      runtimeRoot,
      managedNpmDir,
      npmCliJs,
      options
    });
  }

  const npmShimDir = ensurePortableNpmShim(options.dataDir, npmCliJs, { execPath, platform });
  runtimeBinDir = runtimeBinDir ?? npmShimDir;
  childEnv = prependPathEnv(childEnv, npmShimDir, platform);

  return {
    kind: 'managed',
    command: execPath,
    prefixArgs: [npmCliJs],
    env: {
      ...childEnv,
      ELECTRON_RUN_AS_NODE: '1'
    },
    ...(runtimeBinDir ? { runtimeBinDir } : {})
  };
}
