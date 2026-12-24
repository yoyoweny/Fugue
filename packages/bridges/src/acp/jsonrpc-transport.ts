import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { AcpInitializeResult } from '@fugue/protocol';
import { formatErrorMessage, isRecord, truncatePreview } from '../bridge-utils.js';
import {
  killBridgeProcessGroup,
  type ProcessGroupKiller,
  type SpawnLike
} from '../codex/index.js';
import { spawnBridgeProcess } from '../win32-spawn.js';
import { ACP_PROTOCOL_VERSION, type AcpLauncherCommand } from './presets-registry.js';

export const DEFAULT_ACP_TIMEOUT_MS = 600_000;
export const DEFAULT_ACP_INITIALIZE_TIMEOUT_MS = 15_000;
export const DEFAULT_ACP_AVAILABILITY_TIMEOUT_MS = 5_000;
export const MAX_ACP_STDERR_CHARS = 4_096;
export const MAX_ACP_STDOUT_BUFFER_BYTES = 16 * 1024 * 1024;

interface PendingRpcCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface AcpRpcErrorObject {
  code?: number;
  message?: string;
  data?: unknown;
}

export interface AcpTransportSession {
  child: ChildProcess;
  readonly initializeResult: AcpInitializeResult;
  sendRequest: <T>(method: string, reqParams: unknown, timeoutMs?: number) => Promise<T>;
  sendNotification: (method: string, notifParams: unknown) => void;
  sendResponse: (id: string | number, result?: unknown, error?: AcpRpcErrorObject) => void;
  setIncomingHandler: (
    handler: ((msg: Record<string, unknown>) => void | Promise<void>) | undefined
  ) => void;
  getStderr: () => string;
  resetStderr: () => void;
  isExited: () => boolean;
  terminateGracefully: (immediate?: boolean) => void;
  waitExit: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>;
}

export type AcpSpawnInitResult =
  | { ok: true; session: AcpTransportSession }
  | { ok: false; error: string };

const UNSUPPORTED_ACP_FLAG_RE =
  /unknown\s+(?:option|flag|argument)|unrecognized\s+(?:option|flag|arguments?)|unexpected\s+argument.*--?(?:experimental-)?acp|invalid\s+option.*acp|no\s+such\s+command.*acp|flag\s+provided\s+but\s+not\s+defined.*acp/i;

export function isUnsupportedAcpLauncherError(message: string): boolean {
  return (
    /\b(?:ENOENT|EINVAL)\b|command\s+not\s+found/i.test(message) ||
    UNSUPPORTED_ACP_FLAG_RE.test(message)
  );
}

export async function spawnAndInitializeAcpTransport(options: {
  launcher: AcpLauncherCommand;
  workspaceRoot: string;
  env: NodeJS.ProcessEnv;
  initializeTimeoutMs: number;
  spawnImpl: SpawnLike;
  killProcessGroupImpl: ProcessGroupKiller;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
}): Promise<AcpSpawnInitResult> {
  const {
    launcher,
    workspaceRoot,
    env,
    initializeTimeoutMs,
    spawnImpl,
    killProcessGroupImpl,
    signal
  } = options;
  const platform = options.platform ?? process.platform;

  let child: ChildProcess;
  try {
    const effectiveEnv = launcher.preserveElectronRunAsNode
      ? { ...env, ELECTRON_RUN_AS_NODE: '1' }
      : env;
    child = spawnBridgeProcess(
      spawnImpl,
      launcher.command,
      [...(launcher.commandPrefixArgs ?? []), ...launcher.args],
      {
        cwd: workspaceRoot,
        env: effectiveEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: platform !== 'win32',
        windowsHide: true
      },
      platform
    );
  } catch (err) {
    return {
      ok: false,
      error: `Failed to spawn ACP command "${launcher.command}": ${formatErrorMessage(err)}`
    };
  }

  let nextRpcId = 1;
  const pending = new Map<string | number, PendingRpcCall>();
  const stdoutDecoder = new StringDecoder('utf8');
  const stderrDecoder = new StringDecoder('utf8');
  let stdoutBuffer = '';
  let stderrCapture = '';
  let exited = false;
  let killEscalationTimer: ReturnType<typeof setTimeout> | undefined;
  let incomingHandler: ((msg: Record<string, unknown>) => void | Promise<void>) | undefined;

  const terminateGracefully = (immediate = false): void => {
    if (exited) return;
    if (killEscalationTimer !== undefined) {
      clearTimeout(killEscalationTimer);
      killEscalationTimer = undefined;
    }
    try {
      if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end();
      }
    } catch {
      // Ignore stdin close error.
    }
    if (immediate) {
      killProcessGroupImpl(child.pid);
      return;
    }
    // Send SIGTERM first, then escalate to process-group SIGKILL if still alive.
    if (killProcessGroupImpl !== killBridgeProcessGroup) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore mock child kill errors.
      }
      killProcessGroupImpl(child.pid);
      return;
    }
    try {
      if (process.platform !== 'win32' && child.pid !== undefined && child.pid > 0) {
        process.kill(-child.pid, 'SIGTERM');
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      killProcessGroupImpl(child.pid);
      return;
    }
    killEscalationTimer = setTimeout(() => {
      if (!exited) {
        killProcessGroupImpl(child.pid);
      }
    }, 500);
    killEscalationTimer.unref?.();
  };

  const rejectAllPending = (reason: string): void => {
    for (const [id, entry] of pending.entries()) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  };

  const handleStdinError = (err: unknown): void => {
    const detail = `ACP stdin write error ("${launcher.command}"): ${formatErrorMessage(err)}`;
    rejectAllPending(detail);
    terminateGracefully(true);
  };
  child.stdin?.on('error', handleStdinError);

  const writeFrame = (frame: Record<string, unknown>): void => {
    if (exited || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new Error('ACP child stdin is closed.');
    }
    child.stdin.write(`${JSON.stringify(frame)}\n`, (err) => {
      if (err) {
        handleStdinError(err);
      }
    });
  };

  const sendRequest = <T>(
    method: string,
    reqParams: unknown,
    timeoutMs = initializeTimeoutMs
  ): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      const id = nextRpcId;
      nextRpcId += 1;
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              pending.delete(id);
              reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms.`));
            }, timeoutMs)
          : undefined;
      pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        ...(timer !== undefined ? { timer } : {})
      });
      try {
        writeFrame({
          jsonrpc: '2.0',
          id,
          method,
          params: reqParams
        });
      } catch (err) {
        if (timer !== undefined) clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const sendNotification = (method: string, notifParams: unknown): void => {
    writeFrame({
      jsonrpc: '2.0',
      method,
      params: notifParams
    });
  };

  const sendResponse = (
    id: string | number,
    result?: unknown,
    error?: AcpRpcErrorObject
  ): void => {
    try {
      if (error !== undefined) {
        writeFrame({ jsonrpc: '2.0', id, error });
      } else {
        writeFrame({ jsonrpc: '2.0', id, result: result ?? null });
      }
    } catch {
      // Ignore response write errors if child exited.
    }
  };

  const handleLine = (line: string): void => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // Ignore non-JSON startup banner lines printed to stdout.
      return;
    }
    if (!isRecord(parsed)) return;

    const hasId = typeof parsed['id'] === 'string' || typeof parsed['id'] === 'number';
    const hasMethod = typeof parsed['method'] === 'string';

    // JSON-RPC Response to one of our outgoing requests
    if (hasId && !hasMethod && ('result' in parsed || 'error' in parsed)) {
      const id = parsed['id'] as string | number;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      if (isRecord(parsed['error'])) {
        const errMsg =
          typeof parsed['error']['message'] === 'string'
            ? parsed['error']['message']
            : JSON.stringify(parsed['error']);
        entry.reject(new Error(errMsg));
      } else {
        entry.resolve(parsed['result']);
      }
      return;
    }

    // Incoming server notification or request
    if (hasMethod && incomingHandler !== undefined) {
      void Promise.resolve(incomingHandler(parsed)).catch(() => undefined);
    }
  };

  const onStdoutData = (chunk: Buffer | string): void => {
    stdoutBuffer += typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
    if (stdoutBuffer.length > MAX_ACP_STDOUT_BUFFER_BYTES) {
      stdoutBuffer = '';
      rejectAllPending(
        `ACP stdout frame exceeded ${MAX_ACP_STDOUT_BUFFER_BYTES} byte safety limit.`
      );
      terminateGracefully(true);
      return;
    }
    let nlIdx = stdoutBuffer.indexOf('\n');
    while (nlIdx !== -1) {
      const line = stdoutBuffer.slice(0, nlIdx);
      stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
      handleLine(line);
      nlIdx = stdoutBuffer.indexOf('\n');
    }
  };

  const onStderrData = (chunk: Buffer | string): void => {
    const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
    if (stderrCapture.length < MAX_ACP_STDERR_CHARS) {
      stderrCapture += text.slice(0, MAX_ACP_STDERR_CHARS - stderrCapture.length);
    }
  };

  child.stdout?.on('data', onStdoutData);
  child.stderr?.on('data', onStderrData);

  const waitExit = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    error?: string;
  }>((resolve) => {
    let resolved = false;
    const done = (res: {
      code: number | null;
      signal: NodeJS.Signals | null;
      error?: string;
    }): void => {
      if (resolved) return;
      resolved = true;
      exited = true;
      if (killEscalationTimer !== undefined) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = undefined;
      }
      const trailingStdout = stdoutDecoder.end();
      if (trailingStdout.length > 0) stdoutBuffer += trailingStdout;
      const trailingStderr = stderrDecoder.end();
      if (trailingStderr.length > 0 && stderrCapture.length < MAX_ACP_STDERR_CHARS) {
        stderrCapture += trailingStderr.slice(0, MAX_ACP_STDERR_CHARS - stderrCapture.length);
      }
      let nlIdx = stdoutBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = stdoutBuffer.slice(0, nlIdx);
        stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
        handleLine(line);
        nlIdx = stdoutBuffer.indexOf('\n');
      }
      if (stdoutBuffer.trim().length > 0) {
        handleLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      const stderrNote = stderrCapture.trim();
      const detail =
        res.error ??
        (stderrNote.length > 0
          ? `ACP process "${launcher.command}" exited (code=${res.code}): ${truncatePreview(stderrNote, 300)}`
          : `ACP process "${launcher.command}" exited unexpectedly (code=${res.code}).`);
      rejectAllPending(detail);
      resolve(res);
    };

    child.once('error', (err) => {
      done({ code: null, signal: null, error: `${launcher.command}: ${formatErrorMessage(err)}` });
    });
    child.once('close', (code, sig) => {
      done({ code, signal: sig });
    });
  });

  const onAbortDuringInit = (): void => {
    terminateGracefully(true);
  };
  if (signal) {
    if (signal.aborted) {
      terminateGracefully(true);
      return { ok: false, error: 'Aborted before ACP initialize.' };
    }
    signal.addEventListener('abort', onAbortDuringInit, { once: true });
  }

  try {
    const rawInit = await sendRequest<AcpInitializeResult>(
      'initialize',
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientInfo: { name: 'fugue', version: '0.10.0' },
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: false
        }
      },
      initializeTimeoutMs
    );
    const initializeResult: AcpInitializeResult =
      rawInit && isRecord(rawInit)
        ? rawInit
        : { protocolVersion: ACP_PROTOCOL_VERSION };
    return {
      ok: true,
      session: {
        child,
        initializeResult,
        sendRequest,
        sendNotification,
        sendResponse,
        setIncomingHandler: (handler) => {
          incomingHandler = handler;
        },
        getStderr: () => stderrCapture,
        resetStderr: () => {
          stderrCapture = '';
        },
        isExited: () => exited,
        terminateGracefully,
        waitExit
      }
    };
  } catch (err) {
    terminateGracefully(true);
    await waitExit.catch(() => undefined);
    const stderrNote = stderrCapture.trim();
    const baseErr = formatErrorMessage(err);
    const combinedErr =
      stderrNote.length > 0 && !baseErr.includes(stderrNote.slice(0, 40))
        ? `${baseErr}: ${truncatePreview(stderrNote, 300)}`
        : baseErr;
    return { ok: false, error: combinedErr };
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbortDuringInit);
    }
  }
}
