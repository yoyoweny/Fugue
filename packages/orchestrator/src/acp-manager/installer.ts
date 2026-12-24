import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import {
  killBridgeProcessGroup,
  sanitizeBridgeChildEnv,
  spawnBridgeProcess,
  type ProcessGroupKiller,
  type SpawnLike
} from '@fugue/bridges';
import type {
  AcpAgentInstallProgress,
  AcpAgentLifecyclePhase,
  AcpRegistryMirrorId,
  AcpRemoteManifestEntry
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  assertNotPostinstallStubFile,
  sanitizeInstallLogLine,
  swapDirectoryAtomic,
  sweepOrphanManagedStagingDirs,
  verifyRealManagedBinaryNotStub
} from './installer-helpers.js';
import {
  getManagedAgentDir,
  getManagedAgentsRootDir,
  invalidateManagedDirSizeCache,
  MANAGED_RECEIPT_FILENAME,
  readInstalledNpmPackageMeta,
  readManagedAgentReceipt,
  resolveManagedBinPath,
  resolveManagedJsEntrypoint,
  type ManagedAgentReceipt
} from './managed-detection.js';
import { resolveRegistryMirrorUrl } from './registry-manifest.js';
import { ensureNpmRuntime, type EnsureNpmRuntimeOptions } from './runtime-bootstrap.js';

export {
  DEFAULT_ORPHAN_SWEEP_MIN_AGE_MS,
  sanitizeInstallLogLine,
  sweepOrphanManagedStagingDirs,
  verifyRealManagedBinaryNotStub
} from './installer-helpers.js';

const MAX_LOG_TAIL_LINES = 40;
export const DEFAULT_NPM_INSTALL_STALL_TIMEOUT_MS = 120_000;
export const DEFAULT_NPM_INSTALL_TOTAL_TIMEOUT_MS = 14 * 60 * 1_000;
const CANCEL_EXIT_WAIT_CAP_MS = 3_000;

export interface InstallManagedAgentParams {
  id: string;
  operation: 'install' | 'update';
  mirror: AcpRegistryMirrorId;
  dataDir: string;
  manifestEntry: AcpRemoteManifestEntry;
  beforeSwap?: () => Promise<void>;
  onProgress: (progress: AcpAgentInstallProgress) => void;
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
  execPath?: string;
  fetchImpl?: typeof fetch;
  resolveRegistryUrl?: (mirror: AcpRegistryMirrorId) => string;
  forceManagedRuntime?: boolean;
  spawnImpl?: SpawnLike;
  killProcessGroupImpl?: ProcessGroupKiller;
  stallTimeoutMs?: number;
  totalTimeoutMs?: number;
  cancelExitWaitCapMs?: number;
  now?: () => number;
}

export interface InstallManagedAgentOutcome {
  version: string;
  previousVersion?: string;
  managedDir: string;
  resolvedBinaryPath: string;
  receipt: ManagedAgentReceipt;
}

export async function runManagedNpmInstall(
  params: InstallManagedAgentParams
): Promise<InstallManagedAgentOutcome> {
  if (params.manifestEntry.installSource.kind !== 'npm') {
    throw new OrchestratorValidationError(
      `ACP agent "${params.id}" does not support managed installation.`
    );
  }

  const source = params.manifestEntry.installSource;
  const platform = params.platform ?? process.platform;
  const homeDir = params.homeDir ?? os.homedir();
  const nowFn = params.now ?? Date.now;
  const existingReceipt = readManagedAgentReceipt(params.dataDir, params.id);
  const previousVersion = existingReceipt?.version;
  const logTail: string[] = [];

  const emit = (
    phase: AcpAgentLifecyclePhase,
    percent: number,
    message: string,
    error?: string
  ): void => {
    params.onProgress({
      agentId: params.id,
      operation: params.operation,
      phase,
      percent,
      message,
      logTail: [...logTail],
      ...(error !== undefined ? { error } : {}),
      updatedAt: nowFn()
    });
  };

  const pushLog = (raw: string): void => {
    for (const part of raw.split(/\r?\n/)) {
      const clean = sanitizeInstallLogLine(part, homeDir);
      if (!clean) continue;
      logTail.push(clean);
      if (logTail.length > MAX_LOG_TAIL_LINES) {
        logTail.splice(0, logTail.length - MAX_LOG_TAIL_LINES);
      }
    }
  };

  const throwIfAborted = (): void => {
    if (params.signal.aborted) {
      throw new Error('Operation cancelled by user.');
    }
  };

  const rootDir = getManagedAgentsRootDir(params.dataDir);
  const targetDir = getManagedAgentDir(params.dataDir, params.id);
  const stagingDir = path.join(
    rootDir,
    `.staging-${params.id}-${nowFn()}-${Math.random().toString(36).slice(2, 8)}`
  );

  try {
    throwIfAborted();
    emit('bootstrapping_runtime', 10, 'Preparing runtime environment...');

    const runtimeOpts: EnsureNpmRuntimeOptions = {
      dataDir: params.dataDir,
      mirror: params.mirror,
      platform,
      signal: params.signal,
      ...(params.env !== undefined ? { env: params.env } : {}),
      ...(params.execPath !== undefined ? { execPath: params.execPath } : {}),
      ...(params.fetchImpl !== undefined ? { fetchImpl: params.fetchImpl } : {}),
      ...(params.resolveRegistryUrl !== undefined ? { resolveRegistryUrl: params.resolveRegistryUrl } : {}),
      ...(params.forceManagedRuntime !== undefined ? { forceManagedRuntime: params.forceManagedRuntime } : {}),
      onLog: (line) => { if (params.signal.aborted) return; pushLog(line); emit('bootstrapping_runtime', 18, line); }
    };
    const runtime = await ensureNpmRuntime(runtimeOpts);
    throwIfAborted();

    await mkdir(stagingDir, { recursive: true });
    // Permit postinstall ONLY for our curated preset packages on npm 12+ (silently ignored by npm 9/10/11).
    const allowScripts = Object.fromEntries(source.packages.map((pkg) => [pkg, true]));
    await writeFile(
      path.join(stagingDir, 'package.json'),
      JSON.stringify(
        { name: `fugue-managed-${params.id}`, private: true, version: '0.0.0', allowScripts },
        null,
        2
      ),
      'utf8'
    );

    const registryUrl = (params.resolveRegistryUrl ?? resolveRegistryMirrorUrl)(params.mirror).replace(
      /\/+$/,
      ''
    );
    const npmCacheDir = path.join(path.resolve(params.dataDir), 'managed-runtime', 'npm-cache');
    await mkdir(npmCacheDir, { recursive: true });
    throwIfAborted();

    const installArgs = [
      ...runtime.prefixArgs,
      'install', '--prefix', stagingDir, '--cache', npmCacheDir,
      '--no-audit', '--no-fund', '--omit=dev', '--loglevel=http',
      '--registry', registryUrl,
      ...source.packages
    ];

    pushLog(`Installing ${source.packages.join(', ')} from ${registryUrl}`);
    emit('downloading', 30, `Downloading ${params.manifestEntry.displayName}...`);

    const spawnImpl: SpawnLike =
      params.spawnImpl ?? ((cmd, args, opts) => spawn(cmd, args, opts));
    const killGroup: ProcessGroupKiller = params.killProcessGroupImpl ?? killBridgeProcessGroup;
    const childEnv: NodeJS.ProcessEnv = {
      ...sanitizeBridgeChildEnv(runtime.env, {
        preserveElectronRunAsNode: runtime.kind === 'managed'
      }),
      ...(runtime.env.ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE: runtime.env.ELECTRON_RUN_AS_NODE } : {}),
      npm_config_ignore_scripts: 'false',
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
      NO_COLOR: '1'
    };

    const stallTimeoutMs = params.stallTimeoutMs ?? DEFAULT_NPM_INSTALL_STALL_TIMEOUT_MS;
    const totalTimeoutMs = params.totalTimeoutMs ?? DEFAULT_NPM_INSTALL_TOTAL_TIMEOUT_MS;
    const cancelWaitCapMs = params.cancelExitWaitCapMs ?? CANCEL_EXIT_WAIT_CAP_MS;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let progressPct = 35;
      let terminationReason: Error | undefined;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let totalTimer: ReturnType<typeof setTimeout> | undefined;
      let cancelWaitTimer: ReturnType<typeof setTimeout> | undefined;
      const isWin = platform === 'win32';
      const child = spawnBridgeProcess(
        spawnImpl,
        runtime.command,
        installArgs,
        {
          cwd: stagingDir,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: !isWin,
          windowsHide: true
        },
        platform
      );

      const cleanup = (): void => {
        params.signal.removeEventListener('abort', onAbort);
        if (stallTimer !== undefined) { clearTimeout(stallTimer); stallTimer = undefined; }
        if (totalTimer !== undefined) { clearTimeout(totalTimer); totalTimer = undefined; }
        if (cancelWaitTimer !== undefined) { clearTimeout(cancelWaitTimer); cancelWaitTimer = undefined; }
      };

      const finish = (err?: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        err ? reject(err) : resolve();
      };

      const terminateAndAwaitClose = (reason: Error): void => {
        if (settled || terminationReason) return;
        terminationReason = reason;
        if (stallTimer !== undefined) { clearTimeout(stallTimer); stallTimer = undefined; }
        if (totalTimer !== undefined) { clearTimeout(totalTimer); totalTimer = undefined; }
        killGroup(child.pid);
        if (child.exitCode !== null || child.signalCode !== null) {
          finish(reason);
          return;
        }
        cancelWaitTimer = setTimeout(() => {
          killGroup(child.pid);
          finish(reason);
        }, cancelWaitCapMs);
        cancelWaitTimer.unref?.();
      };

      const resetStallTimer = (): void => {
        if (stallTimeoutMs <= 0 || settled || terminationReason) return;
        if (stallTimer !== undefined) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          terminateAndAwaitClose(
            new Error(`Package installation stalled with no output for ${Math.round(stallTimeoutMs / 1000)}s.`)
          );
        }, stallTimeoutMs);
        stallTimer.unref?.();
      };

      const onAbort = (): void => {
        terminateAndAwaitClose(new Error('Operation cancelled by user.'));
      };

      if (totalTimeoutMs > 0) {
        totalTimer = setTimeout(() => {
          terminateAndAwaitClose(
            new Error(`Package installation timed out after ${Math.round(totalTimeoutMs / 1000)}s.`)
          );
        }, totalTimeoutMs);
        totalTimer.unref?.();
      }
      resetStallTimer();

      const onChunk = (chunk: Buffer | string): void => {
        if (settled || terminationReason) return;
        resetStallTimer();
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        pushLog(text);
        const phase: AcpAgentLifecyclePhase = progressPct < 55 ? 'downloading' : 'installing';
        progressPct = Math.min(78, progressPct + 4);
        emit(
          phase,
          progressPct,
          phase === 'downloading'
            ? `Downloading ${params.manifestEntry.displayName}...`
            : `Installing ${params.manifestEntry.displayName}...`
        );
      };

      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
      child.once('error', (err) => {
        finish(terminationReason ?? err);
      });
      child.once('close', (code) => {
        if (terminationReason) {
          finish(terminationReason);
          return;
        }
        if (params.signal.aborted) {
          finish(new Error('Operation cancelled by user.'));
          return;
        }
        if (code !== 0) {
          const tailMsg = logTail[logTail.length - 1] ?? `exit code ${code}`;
          finish(new Error(`Package installation failed (code ${code}): ${tailMsg}`));
          return;
        }
        finish();
      });

      if (params.signal.aborted) {
        onAbort();
        return;
      }
      params.signal.addEventListener('abort', onAbort, { once: true });
    });

    throwIfAborted();
    emit('verifying', 85, `Verifying ${params.manifestEntry.displayName}...`);

    const stagedBin = resolveManagedBinPath(stagingDir, source.binName, platform);
    const stagedJs = resolveManagedJsEntrypoint(stagingDir, source.primaryPackage, source.binName);
    if (!stagedBin && !stagedJs) {
      throw new Error(
        `Installed package "${source.primaryPackage}" did not provide executable "${source.binName}".`
      );
    }
    assertNotPostinstallStubFile(stagedBin, source.primaryPackage);
    assertNotPostinstallStubFile(stagedJs, source.primaryPackage);
    if (!params.spawnImpl) {
      await verifyRealManagedBinaryNotStub({
        ...(stagedBin ? { stagedBin } : {}),
        ...(stagedJs ? { stagedJs } : {}),
        pkgName: source.primaryPackage,
        execPath: params.execPath ?? process.execPath,
        env: childEnv,
        platform,
        killGroup,
        signal: params.signal
      });
    }
    const installedMeta = readInstalledNpmPackageMeta(stagingDir, source.primaryPackage);
    const installedVersion = installedMeta.version ?? '0.0.0';
    const ts = nowFn();
    const receipt: ManagedAgentReceipt = {
      schemaVersion: 1,
      id: params.id,
      primaryPackage: source.primaryPackage,
      packages: [...source.packages],
      version: installedVersion,
      binName: source.binName,
      ...(source.acpPackage ? { acpPackage: source.acpPackage } : {}),
      ...(source.acpBinName ? { acpBinName: source.acpBinName } : {}),
      installedAt: existingReceipt?.installedAt ?? ts,
      updatedAt: ts,
      registryMirror: params.mirror
    };
    await writeFile(
      path.join(stagingDir, MANAGED_RECEIPT_FILENAME),
      `${JSON.stringify(receipt, null, 2)}\n`,
      'utf8'
    );

    if (params.beforeSwap) {
      await params.beforeSwap();
    }
    throwIfAborted();
    await swapDirectoryAtomic(stagingDir, targetDir);
    invalidateManagedDirSizeCache(targetDir);

    const finalBin =
      resolveManagedBinPath(targetDir, source.binName, platform) ??
      resolveManagedJsEntrypoint(targetDir, source.primaryPackage, source.binName) ??
      path.join(targetDir, 'node_modules', '.bin', source.binName);

    pushLog(`Ready: ${params.manifestEntry.displayName} v${installedVersion}`);
    emit('done', 100, `${params.manifestEntry.displayName} v${installedVersion} installed.`);

    return {
      version: installedVersion,
      ...(previousVersion !== undefined ? { previousVersion } : {}),
      managedDir: targetDir,
      resolvedBinaryPath: finalBin,
      receipt
    };
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    const errMsg = err instanceof Error ? err.message : String(err);
    if (params.signal.aborted) {
      pushLog('Cancelled by user.');
      emit('cancelled', 0, 'Cancelled by user.');
    } else {
      pushLog(`Error: ${errMsg}`);
      emit('failed', 0, errMsg, errMsg);
    }
    throw err;
  }
}
