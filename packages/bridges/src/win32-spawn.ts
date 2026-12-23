import type { ChildProcess, SpawnOptions } from 'node:child_process';
import * as fsSync from 'node:fs';
import path from 'node:path';
import type { SpawnLike } from './codex/types.js';

const WINDOWS_BATCH_EXT_RE = /\.(?:cmd|bat)$/i;
const FORBIDDEN_CMD_CONTROL_RE = /[\0\r\n]/;
const MAX_SHIM_INSPECT_BYTES = 4_096;

/**
 * Matches standard npm / pnpm / yarn / corepack `.cmd` shims invoking Node with a JS/MJS/CJS entry:
 * - `"%_prog%"  "%dp0%\node_modules\...\cli.js" %*`
 * - `"%~dp0\node.exe"  "%~dp0\...\bin.mjs" %*`
 * - `node --no-warnings "%~dp0\...\cli.cjs" %*`
 */
const NODE_SHIM_EXEC_RE =
  /(?:"%_prog%"|"%~dp0\\node\.exe"|"%dp0%\\node\.exe"|\bnode(?:\.exe)?)\s+((?:--[a-zA-Z0-9._=-]+\s+)*)"(%~?dp0%?\\?[^"\r\n]+\.(?:c?m?js))"\s+%\*/i;

/**
 * Matches Node's built-in `npx.cmd` / `npm.cmd` variable-based shims:
 * - `SET "NPX_CLI_JS=%~dp0\node_modules\npm\bin\npx-cli.js"`
 * - `"%NODE_EXE%" "%NPX_CLI_JS%" %*`
 */
const NPM_VAR_ASSIGN_RE =
  /SET\s+"?([A-Z0-9_]+_CLI_JS)=(%~?dp0%?\\?[^"\r\n]+\.(?:c?m?js))"?/gi;

export interface WindowsShimFsHooks {
  statSync?: (filePath: string) => { size: number; isFile(): boolean };
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
  existsSync?: (filePath: string) => boolean;
  execPath?: string;
  isElectron?: boolean;
}

export interface ResolvedWindowsNodeShim {
  nodeExecutable: string;
  nodeArgs: string[];
  scriptPath: string;
  useElectronRunAsNode: boolean;
}

export interface PreparedSpawnInvocation {
  command: string;
  args: string[];
  options: SpawnOptions;
  wrappedWithCmd: boolean;
  resolvedNodeShim?: boolean;
}

/**
 * Returns true when `command` targets a Windows `.cmd` or `.bat` batch shim,
 * which Node.js 22+ / Electron rejects with `EINVAL` (CVE-2024-27980) if spawned
 * directly without a wrapper on `win32`.
 */
export function isWindowsBatchCommand(command: string): boolean {
  return WINDOWS_BATCH_EXT_RE.test(command.trim());
}

function assertNoBatchControlChars(value: string, label: string): void {
  if (FORBIDDEN_CMD_CONTROL_RE.test(value)) {
    throw new Error(
      `Refusing to spawn Windows batch command: ${label} contains forbidden newline or NUL byte.`
    );
  }
}

/**
 * Escapes an executable path for `cmd.exe /d /s /c` with `windowsVerbatimArguments: true`.
 * Rejects control characters and double quotes (illegal in Windows filenames) and wraps the
 * path in quotes while neutralizing `%` and `!` variable expansions.
 */
export function escapeWindowsCmdExecutable(command: string): string {
  const trimmed = command.trim();
  assertNoBatchControlChars(trimmed, 'executable path');
  if (trimmed.includes('"')) {
    throw new Error(
      'Refusing to spawn Windows batch command: executable path contains a double quote.'
    );
  }
  const normalized = trimmed.replace(/\//g, '\\').replace(/%/g, '"^%"').replace(/!/g, '"^!"');
  return `"${normalized}"`;
}

/**
 * Hardened fallback escaping for genuine non-Node `.cmd`/`.bat` files executed via
 * `cmd.exe /d /s /c` with `windowsVerbatimArguments: true`:
 * 1. Strictly rejects `\r`, `\n`, and `\0` (never lets newlines split batch commands).
 * 2. Doubles internal `"` (`""`) instead of emitting `\"`, preserving odd quote parity
 *    across the entire token so payloads like `hello " & calc.exe & "` can never close
 *    the batch quote and execute injected commands.
 * 3. Breaks `%VAR%` and `!VAR!` expansions via `"^%"` / `"^!"`.
 */
export function escapeWindowsCmdArg(arg: string): string {
  assertNoBatchControlChars(arg, 'argument');
  const escaped = arg
    .replace(/"/g, '""')
    .replace(/%/g, '"^%"')
    .replace(/!/g, '"^!"');
  return `"${escaped}"`;
}

function readEnvInsensitive(env: NodeJS.ProcessEnv | undefined, keyLower: string): string | undefined {
  if (!env) return undefined;
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === keyLower && typeof v === 'string' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

function resolveWindowsComSpec(env?: NodeJS.ProcessEnv): string {
  const fromEnv = readEnvInsensitive(env, 'comspec');
  const fallback = fromEnv || process.env.ComSpec?.trim() || process.env.COMSPEC?.trim();
  const clean = (fallback || 'cmd.exe').replace(/["\0\r\n]/g, '').trim();
  return clean.length > 0 ? clean : 'cmd.exe';
}

function resolveNodeExecutableForShim(
  shimDir: string,
  pathMod: typeof path.win32 | typeof path.posix,
  env: NodeJS.ProcessEnv | undefined,
  existsSync: (filePath: string) => boolean,
  fsHooks?: WindowsShimFsHooks
): { nodeExecutable: string; useElectronRunAsNode: boolean } {
  const siblingNode = pathMod.join(shimDir, 'node.exe');
  if (existsSync(siblingNode)) {
    return { nodeExecutable: siblingNode, useElectronRunAsNode: false };
  }

  const pathEnv = readEnvInsensitive(env, 'path') ?? readEnvInsensitive(process.env, 'path') ?? '';
  if (pathEnv.length > 0) {
    for (const dir of pathEnv.split(';')) {
      const cleanDir = dir.trim();
      if (!cleanDir) continue;
      const candidate = pathMod.join(cleanDir, 'node.exe');
      if (existsSync(candidate)) {
        return { nodeExecutable: candidate, useElectronRunAsNode: false };
      }
    }
  }

  const programFilesNode = 'C:\\Program Files\\nodejs\\node.exe';
  if (pathMod === path.win32 && existsSync(programFilesNode)) {
    return { nodeExecutable: programFilesNode, useElectronRunAsNode: false };
  }

  const isElectron = fsHooks?.isElectron ?? Boolean(process.versions?.electron);
  const execPath = fsHooks?.execPath ?? process.execPath;
  return {
    nodeExecutable: execPath,
    useElectronRunAsNode: isElectron
  };
}

/**
 * Inspects a tiny Windows npm/pnpm/yarn/npx `.cmd` shim (<= 4 KiB) to extract its underlying
 * JavaScript entrypoint so it can be spawned directly with `node` (`shell: false`), completely
 * bypassing `cmd.exe` and preserving arbitrary quotes, newlines, and metacharacters.
 */
export function resolveWindowsNodeShim(
  cmdPath: string,
  env?: NodeJS.ProcessEnv,
  fsHooks?: WindowsShimFsHooks
): ResolvedWindowsNodeShim | undefined {
  const trimmed = cmdPath.trim();
  if (!WINDOWS_BATCH_EXT_RE.test(trimmed)) {
    return undefined;
  }
  const statSync = fsHooks?.statSync ?? ((p: string) => fsSync.statSync(p));
  const readFileSync = fsHooks?.readFileSync ?? ((p: string, enc: BufferEncoding) => fsSync.readFileSync(p, enc));
  const existsSync = fsHooks?.existsSync ?? ((p: string) => fsSync.existsSync(p));

  let content: string;
  try {
    const st = statSync(trimmed);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_SHIM_INSPECT_BYTES) {
      return undefined;
    }
    content = readFileSync(trimmed, 'utf8');
  } catch {
    return undefined;
  }

  const usesPosixPath = trimmed.includes('/') && !trimmed.includes('\\');
  const pathMod = usesPosixPath ? path.posix : path.win32;
  const shimDir = pathMod.dirname(trimmed);

  const resolveRelScript = (rawRef: string): string | undefined => {
    const stripped = rawRef.replace(/^%~?dp0%?[\\/]?/i, '').trim();
    if (!stripped || stripped.includes('%')) {
      return undefined;
    }
    const normalizedRel = usesPosixPath ? stripped.replace(/\\/g, '/') : stripped.replace(/\//g, '\\');
    const resolved = pathMod.normalize(pathMod.join(shimDir, normalizedRel));
    return existsSync(resolved) ? resolved : undefined;
  };

  let scriptPath: string | undefined;
  let nodeFlags: string[] = [];

  const directMatch = NODE_SHIM_EXEC_RE.exec(content);
  if (directMatch) {
    const rawFlags = (directMatch[1] ?? '').trim();
    const rawScriptRef = directMatch[2] ?? '';
    scriptPath = resolveRelScript(rawScriptRef);
    if (rawFlags.length > 0) {
      nodeFlags = rawFlags.split(/\s+/).filter((flag) => flag.startsWith('--'));
    }
  }

  if (!scriptPath) {
    NPM_VAR_ASSIGN_RE.lastIndex = 0;
    let varMatch: RegExpExecArray | null;
    while ((varMatch = NPM_VAR_ASSIGN_RE.exec(content)) !== null) {
      const varName = varMatch[1];
      const rawScriptRef = varMatch[2];
      if (!varName || !rawScriptRef) continue;
      if (new RegExp(`"%${varName}%"\\s+%\\*`, 'i').test(content)) {
        const candidate = resolveRelScript(rawScriptRef);
        if (candidate) {
          scriptPath = candidate;
          break;
        }
      }
    }
  }

  if (!scriptPath) {
    return undefined;
  }

  const { nodeExecutable, useElectronRunAsNode } = resolveNodeExecutableForShim(
    shimDir,
    pathMod,
    env,
    existsSync,
    fsHooks
  );

  return {
    nodeExecutable,
    nodeArgs: [...nodeFlags, scriptPath],
    scriptPath,
    useElectronRunAsNode
  };
}

/**
 * Normalizes a child process spawn invocation for Windows `.cmd`/`.bat` shims:
 * 1. For npm/pnpm/yarn/npx `.cmd` shims, resolves the underlying JS entrypoint and spawns
 *    `node` directly with `shell: false` (zero `cmd.exe`, 100% lossless argument passing).
 * 2. For genuine non-Node `.cmd`/`.bat` files, wraps with `cmd.exe /d /s /c` using
 *    strict control-char rejection and parity-preserving quote/env escaping.
 */
export function prepareBridgeSpawnInvocation(
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
  platform: NodeJS.Platform = process.platform,
  fsHooks?: WindowsShimFsHooks
): PreparedSpawnInvocation {
  if (platform !== 'win32' || !isWindowsBatchCommand(command)) {
    return {
      command,
      args: [...args],
      options,
      wrappedWithCmd: false
    };
  }

  const resolvedShim = resolveWindowsNodeShim(command, options.env, fsHooks);
  if (resolvedShim) {
    const nextEnv = resolvedShim.useElectronRunAsNode
      ? { ...(options.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' }
      : options.env;
    return {
      command: resolvedShim.nodeExecutable,
      args: [...resolvedShim.nodeArgs, ...args],
      options: {
        ...options,
        shell: false,
        windowsHide: options.windowsHide ?? true,
        ...(nextEnv !== undefined ? { env: nextEnv } : {})
      },
      wrappedWithCmd: false,
      resolvedNodeShim: true
    };
  }

  const comSpec = resolveWindowsComSpec(options.env);
  const cmdParts = [escapeWindowsCmdExecutable(command), ...args.map(escapeWindowsCmdArg)];
  const commandLine = `"${cmdParts.join(' ')}"`;

  return {
    command: comSpec,
    args: ['/d', '/s', '/c', commandLine],
    options: {
      ...options,
      shell: false,
      detached: false,
      windowsHide: options.windowsHide ?? true,
      windowsVerbatimArguments: true
    },
    wrappedWithCmd: true,
    resolvedNodeShim: false
  };
}

export function spawnBridgeProcess(
  spawnImpl: SpawnLike,
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
  platform: NodeJS.Platform = process.platform,
  fsHooks?: WindowsShimFsHooks
): ChildProcess {
  const prepared = prepareBridgeSpawnInvocation(command, args, options, platform, fsHooks);
  return spawnImpl(prepared.command, prepared.args, prepared.options);
}
