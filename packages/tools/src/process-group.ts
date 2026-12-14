import { spawn, type ChildProcess } from 'node:child_process';

export const NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  CI: 'true',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  FORCE_COLOR: '0'
};

export function createNonInteractiveEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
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

  return spawn(shellExecutable, shellArgs, {
    cwd,
    env,
    detached: !isWindows,
    windowsHide: isWindows,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}
