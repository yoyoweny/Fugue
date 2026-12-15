import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { BrowserWindow } from 'electron';
import { buildEnrichedUnixPath } from './paths';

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
}

interface ManagedPtySession {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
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
 * Interactive multi-tab PTY terminal host backed by `@lydell/node-pty` (prebuilt N-API),
 * with a clean `/usr/bin/script` fallback on Unix if the native module cannot load.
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

  spawnSession(params: ElectronPtySpawnParams): void {
    const sessionId = params.sessionId.trim();
    if (!sessionId) {
      throw new Error('PTY sessionId must not be empty.');
    }

    // Replace any existing session cleanly
    this.killSession(sessionId);

    const cwd = resolveWorkingDirectory(params.cwd);
    const cols = clampCols(params.cols);
    const rows = clampRows(params.rows);
    const { shell, args } = resolveDefaultShell();

    const env: Record<string, string | undefined> = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'Fugue'
    };
    delete env.ELECTRON_RUN_AS_NODE;
    if (process.platform !== 'win32') {
      env.PATH = buildEnrichedUnixPath();
    }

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

        const dataSub = proc.onData((data) => {
          this.emitToRenderer('pty:output', { sessionId, data });
        });
        const exitSub = proc.onExit(({ exitCode }) => {
          dataSub.dispose();
          exitSub.dispose();
          if (this.sessions.get(sessionId) === managed) {
            this.sessions.delete(sessionId);
          }
          this.emitToRenderer('pty:exit', {
            sessionId,
            code: typeof exitCode === 'number' ? exitCode : null
          });
        });

        const managed: ManagedPtySession = {
          write: (data) => {
            try {
              proc.write(data);
            } catch {
              // Ignore write after exit.
            }
          },
          resize: (nextCols, nextRows) => {
            try {
              proc.resize(clampCols(nextCols), clampRows(nextRows));
            } catch {
              // Ignore resize after exit.
            }
          },
          kill: () => {
            dataSub.dispose();
            exitSub.dispose();
            try {
              proc.kill();
            } catch {
              // Ignore already-dead process.
            }
          }
        };

        this.sessions.set(sessionId, managed);
        return;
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

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (data: string) => {
      this.emitToRenderer('pty:output', { sessionId, data });
    });
    child.stderr?.on('data', (data: string) => {
      this.emitToRenderer('pty:output', { sessionId, data });
    });

    const managed: ManagedPtySession = {
      write: (data) => {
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
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore already-dead child.
        }
      }
    };

    child.once('exit', (code) => {
      if (this.sessions.get(sessionId) === managed) {
        this.sessions.delete(sessionId);
      }
      this.emitToRenderer('pty:exit', {
        sessionId,
        code: typeof code === 'number' ? code : null
      });
    });

    this.sessions.set(sessionId, managed);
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

  killAll(): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.killSession(sessionId);
    }
  }
}
