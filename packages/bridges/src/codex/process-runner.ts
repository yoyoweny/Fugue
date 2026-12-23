import type { ChildProcess } from 'node:child_process';
import { formatErrorMessage } from '../bridge-utils.js';
import { spawnBridgeProcess } from '../win32-spawn.js';
import { AsyncLineChannel } from './process-utils.js';
import {
  MAX_CODEX_STDERR_CAPTURE_CHARS,
  type ProcessGroupKiller,
  type SpawnLike
} from './types.js';

export function probeCodexBinaryAvailability(options: {
  binaryPath: string;
  commandPrefixArgs?: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  spawnImpl: SpawnLike;
  killProcessGroupImpl: ProcessGroupKiller;
  platform?: NodeJS.Platform;
}): Promise<boolean> {
  const { binaryPath, commandPrefixArgs, env, timeoutMs, spawnImpl, killProcessGroupImpl } = options;
  const platform = options.platform ?? process.platform;
  const isWindows = platform === 'win32';
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let child: ChildProcess | undefined;

    const finish = (available: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      resolve(available);
    };

    const timer = setTimeout(() => {
      killProcessGroupImpl(child?.pid);
      finish(false);
    }, timeoutMs);

    try {
      child = spawnBridgeProcess(
        spawnImpl,
        binaryPath,
        [...(commandPrefixArgs ?? []), '--version'],
        {
          env,
          detached: !isWindows,
          windowsHide: isWindows,
          stdio: ['ignore', 'ignore', 'ignore']
        },
        platform
      );
    } catch {
      finish(false);
      return;
    }

    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 0));
  });
}

export interface CodexProcessStreamHandle {
  lineChannel: AsyncLineChannel;
  getStderr: () => string;
  getExitCode: () => number | null;
  getExitSignal: () => NodeJS.Signals | null;
  getSpawnError: () => string | undefined;
  isAborted: () => boolean;
  isTimedOut: () => boolean;
  cleanup: () => void;
}

export function attachCodexProcessStream(options: {
  child: ChildProcess;
  timeoutMs: number;
  signal?: AbortSignal;
  killProcessGroupImpl: ProcessGroupKiller;
}): CodexProcessStreamHandle {
  const { child, timeoutMs, signal, killProcessGroupImpl } = options;
  const lineChannel = new AsyncLineChannel();
  const decoder = new TextDecoder('utf-8');

  let stdoutBuffer = '';
  let stderrCapture = '';
  let childExited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let spawnError: string | undefined;
  let aborted = false;
  let timedOut = false;
  let killed = false;

  const terminateProcessTree = (): void => {
    if (killed || childExited) {
      return;
    }
    killed = true;
    killProcessGroupImpl(child.pid);
  };

  const flushStdoutLines = (isFinal: boolean): void => {
    if (isFinal) {
      stdoutBuffer += decoder.decode();
    }
    let newlineIdx = stdoutBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const rawLine = stdoutBuffer.slice(0, newlineIdx);
      stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line.trim().length > 0) {
        lineChannel.push(line);
      }
      newlineIdx = stdoutBuffer.indexOf('\n');
    }
    if (isFinal) {
      const trailing = stdoutBuffer.endsWith('\r') ? stdoutBuffer.slice(0, -1) : stdoutBuffer;
      stdoutBuffer = '';
      if (trailing.trim().length > 0) {
        lineChannel.push(trailing);
      }
    }
  };

  const onStdoutData = (chunk: Buffer | string): void => {
    stdoutBuffer +=
      typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    flushStdoutLines(false);
  };

  const onStderrData = (chunk: Buffer | string): void => {
    if (stderrCapture.length >= MAX_CODEX_STDERR_CAPTURE_CHARS) {
      return;
    }
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    stderrCapture = `${stderrCapture}${text}`.slice(0, MAX_CODEX_STDERR_CAPTURE_CHARS);
  };

  const onChildError = (err: Error): void => {
    childExited = true;
    spawnError = formatErrorMessage(err);
    flushStdoutLines(true);
    lineChannel.close();
  };

  const onChildClose = (code: number | null, closeSignal: NodeJS.Signals | null): void => {
    childExited = true;
    exitCode = code;
    exitSignal = closeSignal;
    flushStdoutLines(true);
    lineChannel.close();
  };

  const onUserAbort = (): void => {
    aborted = true;
    terminateProcessTree();
    lineChannel.close();
  };

  child.stdout?.on('data', onStdoutData);
  child.stderr?.on('data', onStderrData);
  child.once('error', onChildError);
  child.once('close', onChildClose);

  if (signal) {
    if (signal.aborted) {
      onUserAbort();
    } else {
      signal.addEventListener('abort', onUserAbort, { once: true });
    }
  }

  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs > 0 && !aborted) {
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree();
      lineChannel.close();
    }, timeoutMs);
  }

  const cleanup = (): void => {
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
      timeoutTimer = undefined;
    }
    if (signal) {
      signal.removeEventListener('abort', onUserAbort);
    }
    child.stdout?.removeListener('data', onStdoutData);
    child.stderr?.removeListener('data', onStderrData);
    child.removeListener('error', onChildError);
    child.removeListener('close', onChildClose);
    // Ensure no zombie process tree survives if caller exited the async generator early.
    terminateProcessTree();
  };

  return {
    lineChannel,
    getStderr: () => stderrCapture,
    getExitCode: () => exitCode,
    getExitSignal: () => exitSignal,
    getSpawnError: () => spawnError,
    isAborted: () => aborted,
    isTimedOut: () => timedOut,
    cleanup
  };
}
