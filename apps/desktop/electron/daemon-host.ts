import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { app } from 'electron';
import type { AgentBrowserRpcRequest, AgentBrowserRpcResponse } from './browser-views';
import { resolveOrCreateVaultKey } from './keychain';
import {
  buildEnrichedUnixPath,
  FUGUE_APP_ORIGIN,
  resolvePersistentDataDir
} from './paths';

const HANDSHAKE_TIMEOUT_MS = 15_000;
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 3_000;
const STDERR_RING_MAX_BYTES = 8 * 1024;

export interface ElectronDaemonConnectionInfo {
  port: number;
  daemonToken: string;
  baseUrl: string;
}

interface HandshakeBeacon {
  port: number;
  status: string;
}

interface RunningDaemon {
  child: ChildProcess;
  info: ElectronDaemonConnectionInfo;
  stderrLines: string[];
  stderrBytes: number;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  exited: boolean;
}

function parseHandshakeBeacon(line: string): HandshakeBeacon | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as Partial<HandshakeBeacon>;
    if (
      parsed &&
      parsed.status === 'ready' &&
      typeof parsed.port === 'number' &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0 &&
      parsed.port <= 65535
    ) {
      return { port: parsed.port, status: 'ready' };
    }
  } catch {
    // Ignore non-JSON stdout lines prior to handshake beacon.
  }
  return null;
}

function formatStderrSuffix(running: Pick<RunningDaemon, 'stderrLines'>): string {
  const tail = running.stderrLines.join('').trim();
  return tail ? `\nDaemon stderr:\n${tail}` : '';
}

function resolveDaemonScriptPath(): string {
  const envOverride = process.env.FUGUE_DAEMON_SCRIPT?.trim();
  if (envOverride && existsSync(envOverride)) {
    return path.resolve(envOverride);
  }

  const candidates: string[] = [];

  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'daemon.mjs'));
    candidates.push(path.join(process.resourcesPath, 'resources', 'daemon.mjs'));
  }

  // Dev / unpackaged fallbacks relative to dist-electron/main.cjs
  candidates.push(path.resolve(__dirname, '../resources/daemon.mjs'));
  candidates.push(path.resolve(__dirname, '../../../packages/orchestrator/dist/daemon-main.js'));
  candidates.push(path.resolve(process.cwd(), 'resources/daemon.mjs'));
  candidates.push(path.resolve(process.cwd(), 'apps/desktop/resources/daemon.mjs'));

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    'Fugue daemon bundle (daemon.mjs) not found. Run `pnpm --filter @fugue/desktop bundle:daemon` first.'
  );
}

function buildAllowedOrigins(): string {
  if (app.isPackaged) {
    return FUGUE_APP_ORIGIN;
  }
  return `${FUGUE_APP_ORIGIN},http://127.0.0.1:1420,http://localhost:1420,http://127.0.0.1:4173,http://localhost:4173`;
}

async function terminateChildGracefully(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      child.off('exit', finish);
      child.off('close', finish);
      resolve();
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already-exited child.
      }
      finish();
    }, timeoutMs);

    child.once('exit', finish);
    child.once('close', finish);

    try {
      child.kill('SIGTERM');
    } catch {
      finish();
    }
  });
}

/**
 * Manages the bundled local Fugue daemon sidecar using Electron's built-in Node 22 runtime
 * (`process.execPath` with `ELECTRON_RUN_AS_NODE=1` — zero external Node.js installation needed).
 */
export class ElectronDaemonHost {
  private running: RunningDaemon | null = null;
  private inflightStart: Promise<ElectronDaemonConnectionInfo> | null = null;
  private lastError: string | null = null;
  private exiting = false;
  private browserRpcHandler:
    | ((req: AgentBrowserRpcRequest) => Promise<AgentBrowserRpcResponse>)
    | null = null;

  setBrowserRpcHandler(
    handler: ((req: AgentBrowserRpcRequest) => Promise<AgentBrowserRpcResponse>) | null
  ): void {
    this.browserRpcHandler = handler;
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
    const scriptPath = resolveDaemonScriptPath();
    const dataDir = resolvePersistentDataDir();
    const daemonToken = randomBytes(32).toString('hex');
    const vaultKey = resolveOrCreateVaultKey(dataDir);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      FUGUE_DAEMON_TOKEN: daemonToken,
      FUGUE_DAEMON_PORT: '0',
      FUGUE_DATA_DIR: dataDir,
      FUGUE_ALLOWED_ORIGINS: buildAllowedOrigins(),
      FUGUE_APP_VERSION: app.getVersion() || '0.6.3'
    };

    if (vaultKey) {
      env.FUGUE_VAULT_KEY = vaultKey;
    }
    if (process.platform !== 'win32') {
      env.PATH = buildEnrichedUnixPath();
    }

    const child = spawn(process.execPath, [scriptPath], {
      cwd: path.dirname(scriptPath),
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true
    });

    child.on('message', (raw: unknown) => {
      if (
        !raw ||
        typeof raw !== 'object' ||
        (raw as { type?: unknown }).type !== 'fugue:browser-rpc:request'
      ) {
        return;
      }
      const req = raw as AgentBrowserRpcRequest;
      const requestId = typeof req.requestId === 'string' ? req.requestId : '';
      const reply = (res: AgentBrowserRpcResponse) => {
        if (child.connected && typeof child.send === 'function') {
          try {
            child.send(res);
          } catch {
            // Ignore closed IPC channel during shutdown.
          }
        }
      };
      if (!this.browserRpcHandler) {
        reply({
          type: 'fugue:browser-rpc:response',
          requestId,
          ok: false,
          error: 'Browser bridge handler is not registered in the Electron host.'
        });
        return;
      }
      void this.browserRpcHandler(req)
        .then((response) => reply(response))
        .catch((err) => {
          reply({
            type: 'fugue:browser-rpc:response',
            requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
        });
    });

    const record: RunningDaemon = {
      child,
      info: { port: 0, daemonToken, baseUrl: '' },
      stderrLines: [],
      stderrBytes: 0,
      exitCode: null,
      exitSignal: null,
      exited: false
    };

    const pushStderr = (chunk: string) => {
      process.stderr.write(`[fugue-daemon] ${chunk}`);
      const len = Buffer.byteLength(chunk, 'utf8');
      record.stderrLines.push(chunk);
      record.stderrBytes += len;
      while (record.stderrBytes > STDERR_RING_MAX_BYTES && record.stderrLines.length > 1) {
        const dropped = record.stderrLines.shift();
        if (dropped) {
          record.stderrBytes = Math.max(0, record.stderrBytes - Buffer.byteLength(dropped, 'utf8'));
        }
      }
    };

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      pushStderr(chunk);
    });

    const beacon = await new Promise<HandshakeBeacon>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        fn();
      };

      const timeout = setTimeout(() => {
        done(() => {
          reject(
            new Error(
              `Timed out waiting ${Math.round(HANDSHAKE_TIMEOUT_MS / 1000)}s for daemon sidecar JSON readiness beacon.${formatStderrSuffix(record)}`
            )
          );
        });
      }, HANDSHAKE_TIMEOUT_MS);

      child.once('error', (err) => {
        record.exited = true;
        done(() => {
          reject(
            new Error(
              `Failed to spawn Fugue daemon sidecar: ${err.message}${formatStderrSuffix(record)}`
            )
          );
        });
      });

      child.once('exit', (code, signal) => {
        record.exited = true;
        record.exitCode = code;
        record.exitSignal = signal;
        done(() => {
          const statusDesc = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
          reject(
            new Error(
              `Daemon sidecar exited before emitting readiness beacon (${statusDesc}).${formatStderrSuffix(record)}`
            )
          );
        });
      });

      if (!child.stdout) {
        done(() => reject(new Error('Daemon sidecar stdout pipe unavailable.')));
        return;
      }

      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (settled) {
          return;
        }
        const parsed = parseHandshakeBeacon(line);
        if (parsed) {
          done(() => resolve(parsed));
        }
      });
      rl.on('close', () => {
        done(() => {
          reject(
            new Error(
              `Daemon sidecar closed stdout before emitting readiness beacon.${formatStderrSuffix(record)}`
            )
          );
        });
      });
    }).catch(async (err) => {
      await terminateChildGracefully(child, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
      throw err;
    });

    if (this.exiting) {
      await terminateChildGracefully(child, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
      throw new Error('Application is shutting down.');
    }

    // Track unexpected mid-session exits after handshake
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
