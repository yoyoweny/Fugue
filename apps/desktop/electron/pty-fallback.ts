import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { buildEnrichedHostPath } from './paths';

export const MAX_OUTPUT_RING_BYTES = 64 * 1024; // 64 KiB persistent ANSI scrollback buffer
export const FALLBACK_SIGKILL_ESCALATION_MS = 2_000;

export interface NodePtyProcess {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (ev: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface NodePtyModule {
  spawn(
    file: string,
    args: string[] | string,
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
    }
  ): NodePtyProcess;
}

export interface ManagedPtySession {
  alive: boolean;
  exitedCode: number | null;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  appendOutput(chunk: string): void;
  getBufferedOutput(): string;
  clearBuffer(): void;
}

export interface OutputRingBuffer {
  append(chunk: string): void;
  snapshot(): string;
  clear(): void;
}

export function truncateUtf8Tail(text: string, maxBytes: number): string {
  if (!text) return '';
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  return buf.subarray(buf.length - maxBytes).toString('utf8');
}

export function clampCols(cols?: number): number {
  if (typeof cols !== 'number' || !Number.isFinite(cols)) return 80;
  return Math.min(500, Math.max(20, Math.round(cols)));
}

export function clampRows(rows?: number): number {
  if (typeof rows !== 'number' || !Number.isFinite(rows)) return 24;
  return Math.min(200, Math.max(5, Math.round(rows)));
}

export function resolveWorkingDirectory(rawCwd: string): string {
  const trimmed = rawCwd.trim();
  if (trimmed) {
    try {
      if (existsSync(trimmed) && statSync(trimmed).isDirectory()) return trimmed;
    } catch {
      // Fall back to home directory.
    }
  }
  return homedir() || process.cwd();
}

export function resolveDefaultShell(): { shell: string; args: string[] } {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec?.trim();
    return { shell: comspec || 'powershell.exe', args: [] };
  }
  const envShell = process.env.SHELL?.trim();
  if (envShell && existsSync(envShell)) return { shell: envShell, args: ['-l'] };
  for (const candidate of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (existsSync(candidate)) return { shell: candidate, args: ['-l'] };
  }
  return { shell: '/bin/sh', args: [] };
}

export function buildSanitizedPtyEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('FUGUE_') || key.startsWith('ELECTRON_')) continue;
    env[key] = value;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'Fugue';
  env.PATH = buildEnrichedHostPath();
  return env;
}

export function createOutputRingBuffer(): OutputRingBuffer {
  const chunks: string[] = [];
  let totalBytes = 0;
  return {
    append(chunk: string) {
      if (!chunk) return;
      const chunkBytes = Buffer.byteLength(chunk, 'utf8');
      if (chunkBytes >= MAX_OUTPUT_RING_BYTES) {
        chunks.length = 0;
        const tailStr = Buffer.from(chunk, 'utf8')
          .subarray(chunkBytes - MAX_OUTPUT_RING_BYTES)
          .toString('utf8');
        chunks.push(tailStr);
        totalBytes = Buffer.byteLength(tailStr, 'utf8');
        return;
      }
      chunks.push(chunk);
      totalBytes += chunkBytes;
      while (totalBytes > MAX_OUTPUT_RING_BYTES && chunks.length > 1) {
        const dropped = chunks.shift();
        if (dropped) totalBytes = Math.max(0, totalBytes - Buffer.byteLength(dropped, 'utf8'));
      }
    },
    snapshot(): string {
      return chunks.join('');
    },
    clear(): void {
      chunks.length = 0;
      totalBytes = 0;
    }
  };
}

export function loadNodePty(): NodePtyModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@lydell/node-pty') as NodePtyModule;
    if (mod && typeof mod.spawn === 'function') return mod;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[fugue-pty] @lydell/node-pty unavailable (${detail}); falling back to /usr/bin/script.\n`
    );
  }
  return null;
}

export function spawnFallbackPtySession(params: {
  sessionId: string;
  shell: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  ring: OutputRingBuffer;
  emitOutput: (data: string) => void;
  emitExit: (code: number | null, managed: ManagedPtySession) => void;
  spawnImpl?: typeof spawn;
}): ManagedPtySession {
  const spawnFn = params.spawnImpl ?? spawn;
  const { shell, args, cwd, env, ring } = params;
  let child: ChildProcess;
  if (process.platform === 'darwin' && existsSync('/usr/bin/script')) {
    child = spawnFn('/usr/bin/script', ['-q', '/dev/null', shell, ...args], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } else if (process.platform === 'linux' && existsSync('/usr/bin/script')) {
    const cmdStr = [shell, ...args].map((arg) => `'${arg.replace(/'/g, `'\\''`)}'`).join(' ');
    child = spawnFn('/usr/bin/script', ['-qfc', cmdStr, '/dev/null'], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } else {
    child = spawnFn(shell, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
  }

  // Always attach stdin error handler so async EPIPE on abrupt child exit never crashes Electron main.
  child.stdin?.on('error', () => undefined);

  let sigkillTimer: ReturnType<typeof setTimeout> | undefined;
  const managed: ManagedPtySession = {
    alive: true,
    exitedCode: null,
    appendOutput: (chunk) => ring.append(chunk),
    getBufferedOutput: () => ring.snapshot(),
    clearBuffer: () => ring.clear(),
    write: (data) => {
      if (!managed.alive || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
        return;
      }
      try {
        child.stdin.write(data, () => undefined);
      } catch {
        // Ignore write to closed stdin.
      }
    },
    resize: () => {
      // Fallback piped shell does not support TIOCSWINSZ.
    },
    kill: () => {
      managed.alive = false;
      ring.clear();
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already-dead child.
      }
      if (child.exitCode === null && child.signalCode === null && sigkillTimer === undefined) {
        sigkillTimer = setTimeout(() => {
          sigkillTimer = undefined;
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill('SIGKILL');
            } catch {
              // Ignore already-dead child.
            }
          }
        }, FALLBACK_SIGKILL_ESCALATION_MS);
        sigkillTimer.unref?.();
      }
    }
  };

  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (data: string) => {
    managed.appendOutput(data);
    params.emitOutput(data);
  });
  child.stderr?.on('data', (data: string) => {
    managed.appendOutput(data);
    params.emitOutput(data);
  });

  let exited = false;
  const finalizeExit = (code: number | null, errorMessage?: string): void => {
    if (exited) return;
    exited = true;
    if (sigkillTimer !== undefined) {
      clearTimeout(sigkillTimer);
      sigkillTimer = undefined;
    }
    managed.alive = false;
    managed.exitedCode = code;
    if (errorMessage) {
      const line = `\r\n[fugue-pty] Failed to launch terminal process: ${errorMessage}\r\n`;
      managed.appendOutput(line);
      params.emitOutput(line);
    }
    params.emitExit(code, managed);
  };

  child.once('error', (err) => {
    finalizeExit(null, err instanceof Error ? err.message : String(err));
  });

  child.once('exit', (code) => {
    finalizeExit(typeof code === 'number' ? code : null);
  });

  return managed;
}
