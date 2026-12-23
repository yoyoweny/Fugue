import type { ChildProcess } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import {
  MACOS_CHATGPT_CODEX_BINARY_PATH,
  type ProcessGroupKiller,
  type SpawnLike
} from '../codex/index.js';
import { spawnBridgeProcess } from '../win32-spawn.js';

export interface DiscoverAcpBinaryOptions {
  env?: NodeJS.ProcessEnv;
  extraSearchDirs?: readonly string[];
  homeDir?: string;
  platform?: NodeJS.Platform;
  isExecutable?: (filePath: string) => boolean;
}

const DEFAULT_WINDOWS_PATHEXT = ['.EXE', '.CMD', '.BAT', '.COM'];

function readPathEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    for (const [key, value] of Object.entries(env)) {
      if (key.toLowerCase() === 'path' && typeof value === 'string') {
        return value;
      }
    }
    return '';
  }
  return env.PATH ?? '';
}

function getWindowsPathExts(env: NodeJS.ProcessEnv): readonly string[] {
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === 'pathext' && typeof value === 'string' && value.trim().length > 0) {
      const parsed = value
        .split(';')
        .map((ext) => ext.trim())
        .filter((ext) => ext.length > 0)
        .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`));
      if (parsed.length > 0) {
        return parsed;
      }
    }
  }
  return DEFAULT_WINDOWS_PATHEXT;
}

function createDefaultExecutableChecker(platform: NodeJS.Platform): (filePath: string) => boolean {
  return (filePath: string): boolean => {
    try {
      const stat = fsSync.statSync(filePath);
      if (!stat.isFile()) {
        return false;
      }
      if (platform !== 'win32') {
        fsSync.accessSync(filePath, fsSync.constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * Returns well-known cross-platform CLI install directories derived purely from `homeDir`,
 * `env`, and `platform` (never hardcoding any user-specific path).
 */
export function getWellKnownAcpSearchDirs(
  options: {
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    platform?: NodeJS.Platform;
  } = {}
): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const dirs: string[] = [];

  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || (home ? pathMod.join(home, 'AppData', 'Roaming') : '');
    const localAppData =
      env.LOCALAPPDATA?.trim() || (home ? pathMod.join(home, 'AppData', 'Local') : '');
    if (appData) {
      dirs.push(pathMod.join(appData, 'npm'));
    }
    if (localAppData) {
      dirs.push(pathMod.join(localAppData, 'Programs'));
    }
    if (home) {
      dirs.push(
        pathMod.join(home, 'nodejs'),
        pathMod.join(home, '.local', 'bin'),
        pathMod.join(home, '.volta', 'bin'),
        pathMod.join(home, '.bun', 'bin'),
        pathMod.join(home, '.cargo', 'bin'),
        pathMod.join(home, '.opencode', 'bin')
      );
    }
    dirs.push('C:\\Program Files\\nodejs');
    return dirs;
  }

  if (home) {
    dirs.push(
      pathMod.join(home, 'nodejs', 'bin'),
      pathMod.join(home, '.local', 'bin'),
      pathMod.join(home, '.npm-global', 'bin'),
      pathMod.join(home, '.volta', 'bin'),
      pathMod.join(home, '.bun', 'bin'),
      pathMod.join(home, '.cargo', 'bin'),
      pathMod.join(home, '.opencode', 'bin'),
      pathMod.join(home, '.asdf', 'shims'),
      pathMod.join(home, '.mise', 'shims')
    );
  }
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  return dirs;
}

function buildExecutableCandidates(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  if (platform !== 'win32') {
    return [command];
  }
  const exts = getWindowsPathExts(env);
  const lower = command.toLowerCase();
  const hasKnownExt = exts.some((ext) => lower.endsWith(ext.toLowerCase()));
  if (hasKnownExt) {
    return [command];
  }
  return [
    ...exts.map((ext) => `${command}${ext}`),
    ...exts.map((ext) => `${command}${ext.toLowerCase()}`),
    command
  ];
}

/**
 * Discovers an ACP CLI binary across explicit paths, `env.PATH`, `extraSearchDirs`, and
 * well-known cross-platform user/global CLI install directories without spawning subprocesses.
 */
export function discoverAcpBinary(
  command: string,
  options: DiscoverAcpBinaryOptions = {}
): string | undefined {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const checkExecutable = options.isExecutable ?? createDefaultExecutableChecker(platform);

  const isExplicitPath =
    pathMod.isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\');
  if (isExplicitPath) {
    for (const candidate of buildExecutableCandidates(trimmed, env, platform)) {
      if (checkExecutable(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const rawDirs: string[] = [];
  const pathValue = readPathEnv(env, platform);
  if (pathValue.length > 0) {
    for (const dir of pathValue.split(pathDelimiter)) {
      const clean = dir.trim();
      if (clean.length > 0) {
        rawDirs.push(clean);
      }
    }
  }
  if (options.extraSearchDirs) {
    for (const dir of options.extraSearchDirs) {
      const clean = dir.trim();
      if (clean.length > 0) {
        rawDirs.push(clean);
      }
    }
  }
  rawDirs.push(...getWellKnownAcpSearchDirs({ env, homeDir: options.homeDir, platform }));

  const seenDirs = new Set<string>();
  const candidateNames = buildExecutableCandidates(trimmed, env, platform);

  for (const dir of rawDirs) {
    const normalizedDir = pathMod.normalize(dir);
    const dedupeKey = platform === 'win32' ? normalizedDir.toLowerCase() : normalizedDir;
    if (seenDirs.has(dedupeKey)) {
      continue;
    }
    seenDirs.add(dedupeKey);

    for (const name of candidateNames) {
      const fullPath = pathMod.join(normalizedDir, name);
      if (checkExecutable(fullPath)) {
        return fullPath;
      }
    }
  }

  if (
    platform === 'darwin' &&
    trimmed === 'codex' &&
    checkExecutable(MACOS_CHATGPT_CODEX_BINARY_PATH)
  ) {
    return MACOS_CHATGPT_CODEX_BINARY_PATH;
  }

  return undefined;
}

export function probeAcpBinaryVersion(options: {
  command: string;
  commandPrefixArgs?: readonly string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  spawnImpl: SpawnLike;
  killProcessGroupImpl: ProcessGroupKiller;
  platform?: NodeJS.Platform;
}): Promise<boolean> {
  const { command, commandPrefixArgs, env, timeoutMs, spawnImpl, killProcessGroupImpl } = options;
  const platform = options.platform ?? process.platform;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    let child: ChildProcess;
    try {
      child = spawnBridgeProcess(
        spawnImpl,
        command,
        [...(commandPrefixArgs ?? []), '--version'],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          env,
          detached: platform !== 'win32',
          windowsHide: true
        },
        platform
      );
    } catch {
      resolve(false);
      return;
    }

    const timer = setTimeout(() => {
      killProcessGroupImpl(child.pid);
      finish(false);
    }, timeoutMs);

    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 0));
  });
}
