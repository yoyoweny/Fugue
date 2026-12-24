import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { app } from 'electron';
import type { AgentBrowserRpcRequest, AgentBrowserRpcResponse } from './browser-views';
import { FUGUE_APP_ORIGIN } from './paths';

export const HANDSHAKE_TIMEOUT_MS = 15_000;
export const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 3_000;
export const STDERR_RING_MAX_BYTES = 8 * 1024;

export interface ElectronDaemonConnectionInfo {
  port: number;
  daemonToken: string;
  baseUrl: string;
}

export interface HandshakeBeacon {
  port: number;
  status: string;
}

export interface RunningDaemon {
  child: ChildProcess;
  info: ElectronDaemonConnectionInfo;
  stderrLines: string[];
  stderrBytes: number;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  exited: boolean;
}

export function parseHandshakeBeacon(line: string): HandshakeBeacon | null {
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

export function formatStderrSuffix(running: Pick<RunningDaemon, 'stderrLines'>): string {
  const tail = running.stderrLines.join('').trim();
  return tail ? `\nDaemon stderr:\n${tail}` : '';
}

export function resolveDaemonScriptPath(): string {
  const envOverride = process.env.FUGUE_DAEMON_SCRIPT?.trim();
  if (envOverride && existsSync(envOverride)) {
    return path.resolve(envOverride);
  }

  const candidates: string[] = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'daemon.mjs'));
    candidates.push(path.join(process.resourcesPath, 'resources', 'daemon.mjs'));
  }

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

export function buildAllowedOrigins(isPackaged = app.isPackaged): string {
  if (isPackaged) {
    return FUGUE_APP_ORIGIN;
  }
  return `${FUGUE_APP_ORIGIN},http://127.0.0.1:1420,http://localhost:1420,http://127.0.0.1:4173,http://localhost:4173`;
}

export async function terminateChildGracefully(
  child: ChildProcess,
  timeoutMs: number
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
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

export function attachDaemonBrowserRpcBridge(
  child: ChildProcess,
  getHandler: () => ((req: AgentBrowserRpcRequest) => Promise<AgentBrowserRpcResponse>) | null
): void {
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
    const handler = getHandler();
    if (!handler) {
      reply({
        type: 'fugue:browser-rpc:response',
        requestId,
        ok: false,
        error: 'Browser bridge handler is not registered in the Electron host.'
      });
      return;
    }
    void handler(req)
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
}

export function attachDaemonStderrRing(child: ChildProcess, record: RunningDaemon): void {
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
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
  });
}

export async function awaitDaemonHandshakeBeacon(
  child: ChildProcess,
  record: RunningDaemon,
  timeoutMs = HANDSHAKE_TIMEOUT_MS
): Promise<HandshakeBeacon> {
  return new Promise<HandshakeBeacon>((resolve, reject) => {
    let settled = false;
    let rl: ReturnType<typeof createInterface> | undefined;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (rl) {
        try {
          rl.close();
        } catch {
          // Ignore close errors.
        }
        rl = undefined;
      }
      child.stdout?.resume();
      fn();
    };

    const timeout = setTimeout(() => {
      done(() => {
        reject(
          new Error(
            `Timed out waiting ${Math.round(timeoutMs / 1000)}s for daemon sidecar JSON readiness beacon.${formatStderrSuffix(record)}`
          )
        );
      });
    }, timeoutMs);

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

    rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (settled) return;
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
  });
}
