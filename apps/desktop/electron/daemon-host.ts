import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { app } from 'electron';
import type { AgentBrowserRpcRequest, AgentBrowserRpcResponse } from './browser-views';
import {
  attachDaemonBrowserRpcBridge,
  attachDaemonStderrRing,
  awaitDaemonHandshakeBeacon,
  buildAllowedOrigins,
  formatStderrSuffix,
  GRACEFUL_SHUTDOWN_TIMEOUT_MS,
  HANDSHAKE_TIMEOUT_MS,
  resolveDaemonScriptPath,
  terminateChildGracefully,
  type ElectronDaemonConnectionInfo,
  type RunningDaemon
} from './daemon-handshake';
import {
  resolveOrCreateVaultKeyWithNotice,
  type VaultRecoveryNotice
} from './keychain';
import { buildEnrichedHostPath, resolvePersistentDataDir } from './paths';

export type { ElectronDaemonConnectionInfo };

export interface ElectronDaemonHostDeps {
  spawnImpl?: typeof spawn;
  resolveScriptPath?: () => string;
  resolveDataDir?: () => string;
  resolveVaultKey?: typeof resolveOrCreateVaultKeyWithNotice;
  getAppVersion?: () => string;
  isPackaged?: () => boolean;
  handshakeTimeoutMs?: number;
}

/**
 * Manages the bundled local Fugue daemon sidecar using Electron's built-in Node 22 runtime
 * (`process.execPath` with `ELECTRON_RUN_AS_NODE=1` — zero external Node.js installation needed).
 */
export class ElectronDaemonHost {
  private readonly spawnImpl: typeof spawn;
  private readonly resolveScriptPath: () => string;
  private readonly resolveDataDir: () => string;
  private readonly resolveVaultKey: typeof resolveOrCreateVaultKeyWithNotice;
  private readonly getAppVersion: () => string;
  private readonly isPackaged: () => boolean;
  private readonly handshakeTimeoutMs: number;
  private running: RunningDaemon | null = null;
  private inflightStart: Promise<ElectronDaemonConnectionInfo> | null = null;
  private lastError: string | null = null;
  private lastVaultRecoveryNotice: VaultRecoveryNotice | null = null;
  private vaultRecoveryListener: ((notice: VaultRecoveryNotice) => void) | null = null;
  private exiting = false;
  private browserRpcHandler:
    | ((req: AgentBrowserRpcRequest) => Promise<AgentBrowserRpcResponse>)
    | null = null;

  constructor(deps?: ElectronDaemonHostDeps) {
    this.spawnImpl = deps?.spawnImpl ?? spawn;
    this.resolveScriptPath = deps?.resolveScriptPath ?? resolveDaemonScriptPath;
    this.resolveDataDir = deps?.resolveDataDir ?? resolvePersistentDataDir;
    this.resolveVaultKey = deps?.resolveVaultKey ?? resolveOrCreateVaultKeyWithNotice;
    this.getAppVersion = deps?.getAppVersion ?? (() => app.getVersion() || '0.10.0');
    this.isPackaged = deps?.isPackaged ?? (() => app.isPackaged);
    this.handshakeTimeoutMs = deps?.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
  }

  setBrowserRpcHandler(
    handler: ((req: AgentBrowserRpcRequest) => Promise<AgentBrowserRpcResponse>) | null
  ): void {
    this.browserRpcHandler = handler;
  }

  getVaultRecoveryNotice(): VaultRecoveryNotice | null {
    return this.lastVaultRecoveryNotice;
  }

  setVaultRecoveryNoticeListener(
    listener: ((notice: VaultRecoveryNotice) => void) | null
  ): void {
    this.vaultRecoveryListener = listener;
  }

  async ensureStarted(): Promise<ElectronDaemonConnectionInfo> {
    if (this.exiting) {
      throw new Error('Application is shutting down.');
    }
    const alive = this.checkAlive();
    if (alive) {
      return alive;
    }
    if (this.inflightStart) {
      return this.inflightStart;
    }
    return this.startInternal();
  }

  async getConnection(): Promise<ElectronDaemonConnectionInfo> {
    if (this.exiting) {
      throw new Error('Application is shutting down.');
    }
    const alive = this.checkAlive();
    if (alive) {
      return alive;
    }
    if (this.inflightStart) {
      return this.inflightStart;
    }
    if (this.lastError) {
      throw new Error(this.lastError);
    }
    return this.startInternal();
  }

  async restart(): Promise<ElectronDaemonConnectionInfo> {
    if (this.exiting) {
      throw new Error('Application is shutting down.');
    }
    if (this.inflightStart) {
      await this.inflightStart.catch(() => undefined);
    }
    await this.stopInternal();
    this.lastError = null;
    return this.startInternal();
  }

  /**
   * Stops the daemon cleanly before `autoUpdater.quitAndInstall()` and sets `this.exiting = true`
   * so IPC probes cannot respawn the sidecar while the installer swaps binaries; aborted installer
   * launches revive cleanly via `resumeAfterAbortedShutdown()`.
   */
  async stopForUpdate(): Promise<void> {
    this.exiting = true;
    if (this.inflightStart) {
      await this.inflightStart.catch(() => undefined);
    }
    await this.stopInternal();
  }

  /**
   * Resets shutdown state after an aborted quit/update-install attempt and restarts the daemon.
   */
  async resumeAfterAbortedShutdown(): Promise<ElectronDaemonConnectionInfo> {
    this.exiting = false;
    this.lastError = null;
    return this.restart();
  }

  async terminate(): Promise<void> {
    this.exiting = true;
    if (this.inflightStart) {
      await this.inflightStart.catch(() => undefined);
    }
    await this.stopInternal();
  }

  private checkAlive(): ElectronDaemonConnectionInfo | null {
    const current = this.running;
    if (!current) {
      return null;
    }
    if (!current.exited && current.child.exitCode === null && current.child.signalCode === null) {
      return current.info;
    }

    const statusDesc =
      current.exitSignal !== null
        ? `signal ${current.exitSignal}`
        : `exit code ${current.exitCode ?? 'unknown'}`;
    const reason = `Fugue daemon sidecar exited unexpectedly (${statusDesc}).${formatStderrSuffix(current)}`;
    this.running = null;
    this.lastError = reason;
    throw new Error(reason);
  }

  private async stopInternal(): Promise<void> {
    const current = this.running;
    this.running = null;
    if (current) {
      await terminateChildGracefully(current.child, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
    }
  }

  private startInternal(): Promise<ElectronDaemonConnectionInfo> {
    const task = this.spawnAndHandshake()
      .then((info) => {
        this.lastError = null;
        return info;
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.lastError = message;
        throw err instanceof Error ? err : new Error(message);
      })
      .finally(() => {
        if (this.inflightStart === task) {
          this.inflightStart = null;
        }
      });
    this.inflightStart = task;
    return task;
  }

  private async spawnAndHandshake(): Promise<ElectronDaemonConnectionInfo> {
    const scriptPath = this.resolveScriptPath();
    const dataDir = this.resolveDataDir();
    const daemonToken = randomBytes(32).toString('hex');
    const { vaultKey, recoveryNotice } = this.resolveVaultKey(dataDir);
    // Unconditionally refresh notice state so a clean restart clears any stale prior notice.
    this.lastVaultRecoveryNotice = recoveryNotice;
    if (recoveryNotice) {
      this.vaultRecoveryListener?.(recoveryNotice);
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      FUGUE_DAEMON_TOKEN: daemonToken,
      FUGUE_DAEMON_PORT: '0',
      FUGUE_DATA_DIR: dataDir,
      FUGUE_ALLOWED_ORIGINS: buildAllowedOrigins(this.isPackaged()),
      FUGUE_APP_VERSION: this.getAppVersion()
    };
    if (vaultKey) {
      env.FUGUE_VAULT_KEY = vaultKey;
    }
    env.PATH = buildEnrichedHostPath();

    const child = this.spawnImpl(process.execPath, [scriptPath], {
      cwd: path.dirname(scriptPath),
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true
    });

    attachDaemonBrowserRpcBridge(child, () => this.browserRpcHandler);

    const record: RunningDaemon = {
      child,
      info: { port: 0, daemonToken, baseUrl: '' },
      stderrLines: [],
      stderrBytes: 0,
      exitCode: null,
      exitSignal: null,
      exited: false
    };
    attachDaemonStderrRing(child, record);

    const beacon = await awaitDaemonHandshakeBeacon(
      child,
      record,
      this.handshakeTimeoutMs
    ).catch(async (err) => {
      await terminateChildGracefully(child, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
      throw err;
    });

    if (this.exiting) {
      await terminateChildGracefully(child, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
      throw new Error('Application is shutting down.');
    }

    child.on('exit', (code, signal) => {
      record.exited = true;
      record.exitCode = code;
      record.exitSignal = signal;
    });

    record.info = {
      port: beacon.port,
      daemonToken,
      baseUrl: `http://127.0.0.1:${beacon.port}`
    };

    const previous = this.running;
    this.running = record;
    if (previous) {
      await terminateChildGracefully(previous.child, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
    }

    return record.info;
  }
}
