import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export interface SpawnIsolatedProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdio?: ['pipe' | 'ignore', 'pipe', 'pipe'];
  spawnImpl?: SpawnFn;
}

export const NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  CI: 'true',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  FORCE_COLOR: '0'
};

const SENSITIVE_CHILD_ENV_PREFIX_RE = /^(?:FUGUE_|ELECTRON_)/i;

/**
 * Strips Fugue-internal and Electron runtime environment variables (`FUGUE_*`, `ELECTRON_*`,
 * including `FUGUE_VAULT_KEY`, `FUGUE_DAEMON_TOKEN`, and `ELECTRON_RUN_AS_NODE`) before
 * spawning external shells, MCP servers, or agent bridges (`SEC-01`), while preserving
 * normal developer environment variables (`PATH`, `HOME`, `GITHUB_TOKEN`, etc.).
 */
export function sanitizeChildProcessEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue;
    }
    if (SENSITIVE_CHILD_ENV_PREFIX_RE.test(key)) {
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

/**
 * Terminates a child process together with its entire process group (children and
 * grandchildren) to prevent orphaned background processes after timeout or abort.
 */
export function killProcessGroup(pid: number | undefined): void {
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
      // Ignore cleanup failures if process already exited.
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
        // Ignore cleanup failures if process already exited.
      }
    }
  }
}

export function spawnIsolatedProcess(
  command: string,
  args: readonly string[],
  options?: SpawnIsolatedProcessOptions
): ChildProcess {
  const isWindows = process.platform === 'win32';
  const spawnFn: SpawnFn =
    options?.spawnImpl ?? ((cmd, spawnArgs, opts) => spawn(cmd, spawnArgs, opts));

  return spawnFn(command, [...args], {
    cwd: options?.cwd,
    env: options?.env ?? createNonInteractiveEnv(),
    detached: !isWindows,
    windowsHide: isWindows,
    stdio: options?.stdio ?? ['pipe', 'pipe', 'pipe']
  });
}

export function spawnIsolatedShellCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv = createNonInteractiveEnv()
): ChildProcess {
  const isWindows = process.platform === 'win32';
  const shellExecutable = isWindows
    ? (process.env['COMSPEC'] ?? 'cmd.exe')
    : '/bin/sh';
  const shellArgs = isWindows ? ['/d', '/s', '/c', command] : ['-c', command];

  return spawnIsolatedProcess(shellExecutable, shellArgs, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}
