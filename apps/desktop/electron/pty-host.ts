import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { BrowserWindow } from 'electron';
import { buildEnrichedUnixPath } from './paths';

const MAX_OUTPUT_RING_BYTES = 64 * 1024; // 64 KiB persistent ANSI scrollback buffer

interface NodePtyProcess {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (ev: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

interface NodePtyModule {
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

export interface ElectronPtySpawnParams {
  sessionId: string;
  cwd: string;
  cols?: number;
  rows?: number;
  /** When true, terminates any prior session for `sessionId` and spawns a fresh shell. */
  forceRestart?: boolean;
}

export interface ElectronPtyAttachResult {
  attached: boolean;
  bufferedOutput: string;
  exitedCode: number | null;
}

interface ManagedPtySession {
  alive: boolean;
  exitedCode: number | null;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  appendOutput(chunk: string): void;
  getBufferedOutput(): string;
}

function clampCols(cols?: number): number {
  if (typeof cols !== 'number' || !Number.isFinite(cols)) {
    return 80;
  }
  return Math.min(500, Math.max(20, Math.round(cols)));
}

function clampRows(rows?: number): number {
  if (typeof rows !== 'number' || !Number.isFinite(rows)) {
    return 24;
  }
  return Math.min(200, Math.max(5, Math.round(rows)));
}

function resolveWorkingDirectory(rawCwd: string): string {
  const trimmed = rawCwd.trim();
  if (trimmed) {
    try {
      if (existsSync(trimmed) && statSync(trimmed).isDirectory()) {
        return trimmed;
      }
    } catch {
      // Fall back to home directory.
    }
  }
  return homedir() || process.cwd();
}

function resolveDefaultShell(): { shell: string; args: string[] } {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec?.trim();
    return { shell: comspec || 'powershell.exe', args: [] };
  }

  const envShell = process.env.SHELL?.trim();
  if (envShell && existsSync(envShell)) {
    return { shell: envShell, args: ['-l'] };
  }
  for (const candidate of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (existsSync(candidate)) {
      return { shell: candidate, args: ['-l'] };
    }
  }
  return { shell: '/bin/sh', args: [] };
}

function buildSanitizedPtyEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('FUGUE_') || key.startsWith('ELECTRON_')) {
      continue;
    }
    env[key] = value;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'Fugue';
  if (process.platform !== 'win32') {
    env.PATH = buildEnrichedUnixPath();
  }
  return env;
}

function createOutputRingBuffer(): {
  append(chunk: string): void;
  snapshot(): string;
} {
  const chunks: string[] = [];
  let totalBytes = 0;

  return {
    append(chunk: string) {
      if (!chunk) {
        return;
      }
      const chunkBytes = Buffer.byteLength(chunk, 'utf8');
      if (chunkBytes >= MAX_OUTPUT_RING_BYTES) {
        chunks.length = 0;
        const tailBuf = Buffer.from(chunk, 'utf8').subarray(chunkBytes - MAX_OUTPUT_RING_BYTES);
        const tailStr = tailBuf.toString('utf8');
        chunks.push(tailStr);
        totalBytes = Buffer.byteLength(tailStr, 'utf8');
        return;
      }
      chunks.push(chunk);
      totalBytes += chunkBytes;
      while (totalBytes > MAX_OUTPUT_RING_BYTES && chunks.length > 1) {
        const dropped = chunks.shift();
        if (dropped) {
          totalBytes = Math.max(0, totalBytes - Buffer.byteLength(dropped, 'utf8'));
        }
      }
    },
    snapshot(): string {
      return chunks.join('');
    }
  };
}

function loadNodePty(): NodePtyModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@lydell/node-pty') as NodePtyModule;
    if (mod && typeof mod.spawn === 'function') {
      return mod;
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[fugue-pty] @lydell/node-pty unavailable (${detail}); falling back to /usr/bin/script.\n`
    );
  }
  return null;
}

/**
 * Interactive persistent multi-tab PTY terminal host backed by `@lydell/node-pty` (prebuilt N-API),
 * retaining a 64 KiB ANSI ring buffer per session so drawer collapses, chat switches, and locale
 * updates reattach seamlessly without killing running dev servers or shell tasks.
 */
export class ElectronPtyHost {
  private readonly sessions = new Map<string, ManagedPtySession>();
  private mainWindow: BrowserWindow | null = null;
  private cachedNodePty: NodePtyModule | null | undefined = undefined;

  attachWindow(win: BrowserWindow | null): void {
    this.mainWindow = win;
  }

  private emitToRenderer(channel: string, payload: unknown): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      return;
    }
    win.webContents.send(channel, payload);
  }

  private getNodePty(): NodePtyModule | null {
    if (this.cachedNodePty === undefined) {
      this.cachedNodePty = loadNodePty();
    }
    return this.cachedNodePty;
  }

  /**
   * Idempotently attaches to an existing PTY session (replaying its 64 KiB ANSI ring buffer)
   * or spawns a new PTY when no session exists (or when `forceRestart` is explicitly true).
   */
  spawnSession(params: ElectronPtySpawnParams): ElectronPtyAttachResult {
    const sessionId = params.sessionId.trim();
    if (!sessionId) {
      throw new Error('PTY sessionId must not be empty.');
    }

    const existing = this.sessions.get(sessionId);
    if (existing && !params.forceRestart) {
      if (existing.alive && params.cols !== undefined && params.rows !== undefined) {
        existing.resize(clampCols(params.cols), clampRows(params.rows));
      }
      return {
        attached: true,
        bufferedOutput: existing.getBufferedOutput(),
        exitedCode: existing.alive ? null : existing.exitedCode
      };
    }

    if (existing) {
      this.killSession(sessionId);
    }

    const cwd = resolveWorkingDirectory(params.cwd);
    const cols = clampCols(params.cols);
    const rows = clampRows(params.rows);
    const { shell, args } = resolveDefaultShell();
    const env = buildSanitizedPtyEnv();
    const ring = createOutputRingBuffer();

    const nodePty = this.getNodePty();
    if (nodePty) {
      try {
        const proc = nodePty.spawn(shell, args, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd,
          env
        });

        const managed: ManagedPtySession = {
          alive: true,
          exitedCode: null,
          appendOutput: (chunk) => ring.append(chunk),
          getBufferedOutput: () => ring.snapshot(),
          write: (data) => {
            if (!managed.alive) {
              return;
            }
            try {
              proc.write(data);
            } catch {
              // Ignore write after exit.
            }
          },
          resize: (nextCols, nextRows) => {
            if (!managed.alive) {
              return;
            }
            try {
              proc.resize(clampCols(nextCols), clampRows(nextRows));
            } catch {
              // Ignore resize after exit.
            }
          },
          kill: () => {
            managed.alive = false;
            dataSub.dispose();
            exitSub.dispose();
            try {
              proc.kill();
            } catch {
              // Ignore already-dead process.
            }
          }
        };

        const dataSub = proc.onData((data) => {
          managed.appendOutput(data);
          this.emitToRenderer('pty:output', { sessionId, data });
        });
        const exitSub = proc.onExit(({ exitCode }) => {
          dataSub.dispose();
          exitSub.dispose();
          managed.alive = false;
          managed.exitedCode = typeof exitCode === 'number' ? exitCode : null;
          this.emitToRenderer('pty:exit', {
            sessionId,
            code: managed.exitedCode
          });
        });

        this.sessions.set(sessionId, managed);
        return { attached: false, bufferedOutput: '', exitedCode: null };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        process.stderr.write(
          `[fugue-pty] @lydell/node-pty spawn failed (${detail}); trying fallback shell.\n`
        );
      }
    }

    // Graceful Unix `/usr/bin/script` PTY fallback (or direct piped shell on Windows)
    let child: ChildProcess;
    if (process.platform === 'darwin' && existsSync('/usr/bin/script')) {
      child = spawn('/usr/bin/script', ['-q', '/dev/null', shell, ...args], {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } else if (process.platform === 'linux' && existsSync('/usr/bin/script')) {
      const cmdStr = [shell, ...args].join(' ');
      child = spawn('/usr/bin/script', ['-qfc', cmdStr, '/dev/null'], {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } else {
      child = spawn(shell, args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
    }

    const managed: ManagedPtySession = {
      alive: true,
      exitedCode: null,
      appendOutput: (chunk) => ring.append(chunk),
      getBufferedOutput: () => ring.snapshot(),
      write: (data) => {
        if (!managed.alive) {
          return;
        }
        try {
          child.stdin?.write(data);
        } catch {
          // Ignore write to closed stdin.
        }
      },
      resize: () => {
        // Fallback piped shell does not support TIOCSWINSZ.
      },
      kill: () => {
        managed.alive = false;
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore already-dead child.
        }
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (data: string) => {
      managed.appendOutput(data);
      this.emitToRenderer('pty:output', { sessionId, data });
    });
    child.stderr?.on('data', (data: string) => {
      managed.appendOutput(data);
      this.emitToRenderer('pty:output', { sessionId, data });
    });

    child.once('exit', (code) => {
      managed.alive = false;
      managed.exitedCode = typeof code === 'number' ? code : null;
      this.emitToRenderer('pty:exit', {
        sessionId,
        code: managed.exitedCode
      });
    });

    this.sessions.set(sessionId, managed);
    return { attached: false, bufferedOutput: '', exitedCode: null };
  }

  write(sessionId: string, data: string): void {
    this.sessions.get(sessionId.trim())?.write(data);
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.sessions.get(sessionId.trim())?.resize(cols, rows);
  }

  killSession(sessionId: string): void {
    const cleanId = sessionId.trim();
    const existing = this.sessions.get(cleanId);
    if (!existing) {
      return;
    }
    this.sessions.delete(cleanId);
    existing.kill();
  }

  killSessions(sessionIds: readonly string[]): void {
    for (const id of sessionIds) {
      if (typeof id === 'string' && id.trim()) {
        this.killSession(id);
      }
    }
  }

  killByPrefix(prefix: string): void {
    const cleanPrefix = prefix.trim();
    if (!cleanPrefix) {
      return;
    }
    for (const sessionId of Array.from(this.sessions.keys())) {
      if (sessionId.startsWith(cleanPrefix)) {
        this.killSession(sessionId);
      }
    }
  }

  killAll(): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.killSession(sessionId);
    }
  }
}
