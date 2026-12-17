import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { NON_INTERACTIVE_ENV, type BufferedCommandResult } from './types.js';

/**
 * Strips internal daemon/Electron secret and runtime variables (`FUGUE_*`, `ELECTRON_*`)
 * from child git/shell environments while preserving standard developer host variables
 * (`GITHUB_TOKEN`, `PATH`, `SSH_AUTH_SOCK`, etc.).
 */
export function sanitizeChildProcessEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue;
    }
    const upper = key.toUpperCase();
    if (upper.startsWith('FUGUE_') || upper.startsWith('ELECTRON_')) {
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export function createNonInteractiveEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  return {
    ...sanitizeChildProcessEnv(baseEnv),
    ...NON_INTERACTIVE_ENV
  };
}

export function clampInteger(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

export function toPosixRelative(rootDir: string, fullPath: string): string {
  const rel = path.relative(rootDir, fullPath);
  if (!rel || rel === '.') {
    return '.';
  }
  return rel.split(path.sep).join('/');
}

function killProcessGroup(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true
      });
    } catch {
      // Ignore cleanup errors if process already exited.
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH') {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore cleanup errors if process already exited.
      }
    }
  }
}

export async function runProcessWithCaps(params: {
  executable: string;
  args: readonly string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
}): Promise<BufferedCommandResult> {
  const startedAt = Date.now();
  const isWindows = process.platform === 'win32';
  const child = spawn(params.executable, [...params.args], {
    cwd: params.cwd,
    env: createNonInteractiveEnv(),
    detached: !isWindows,
    windowsHide: isWindows,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let totalBytes = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let timedOut = false;

  const appendChunk = (target: Buffer[], chunk: Buffer, isStderr: boolean): void => {
    const remaining = params.maxOutputBytes - totalBytes;
    if (remaining <= 0) {
      if (isStderr) {
        stderrTruncated = true;
      } else {
        stdoutTruncated = true;
      }
      return;
    }
    if (chunk.length <= remaining) {
      target.push(chunk);
      totalBytes += chunk.length;
    } else {
      target.push(chunk.subarray(0, remaining));
      totalBytes += remaining;
      if (isStderr) {
        stderrTruncated = true;
      } else {
        stdoutTruncated = true;
      }
    }
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    appendChunk(stdoutChunks, chunk, false);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    appendChunk(stderrChunks, chunk, true);
  });

  return new Promise<BufferedCommandResult>((resolve, reject) => {
    let settled = false;

    const onAbort = (): void => {
      killProcessGroup(child.pid);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child.pid);
    }, params.timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timer);
      if (params.signal) {
        params.signal.removeEventListener('abort', onAbort);
      }
    };

    const finish = (exitCode: number | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const capKb = Math.max(1, Math.round(params.maxOutputBytes / 1024));
      let stdout = Buffer.concat(stdoutChunks).toString('utf8');
      let stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (stdoutTruncated) {
        stdout += `\n... [output truncated at ${capKb} KB]`;
      }
      if (stderrTruncated) {
        stderr += `\n... [output truncated at ${capKb} KB]`;
      }
      resolve({
        exitCode,
        stdout,
        stderr,
        durationMs: Math.max(0, Date.now() - startedAt),
        timedOut
      });
    };

    if (params.signal) {
      if (params.signal.aborted) {
        killProcessGroup(child.pid);
      } else {
        params.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.on('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      finish(code);
    });
  });
}
