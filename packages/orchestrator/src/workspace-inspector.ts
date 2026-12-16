import { spawn } from 'node:child_process';
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitFileChange,
  WorkspaceGitFileStatus,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceListTreeRpcResult,
  WorkspaceReadFileRpcResult,
  WorkspaceRunCommandRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import { assertPathInSandbox, DEFAULT_IGNORED_DIRECTORY_NAMES } from '@fugue/tools';

export interface ListWorkspaceTreeOptions {
  subPath?: string;
  depth?: number;
  maxEntries?: number;
}

export interface ReadWorkspaceFileOptions {
  maxBytes?: number;
}

export interface RunWorkspaceTerminalCommandOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

const DEFAULT_TREE_DEPTH = 3;
const MAX_TREE_DEPTH = 6;
const DEFAULT_MAX_TREE_ENTRIES = 500;
const MAX_TREE_ENTRIES = 2_000;

const DEFAULT_READ_MAX_BYTES = 256 * 1024;
const MIN_READ_MAX_BYTES = 1_024;
const MAX_READ_MAX_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8_192;

const MAX_GIT_DIFF_FILES = 120;
const MAX_GIT_DIFF_BYTES_PER_FILE = 64 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 32 * 1024;
const GIT_COMMAND_TIMEOUT_MS = 15_000;

const DEFAULT_TERMINAL_TIMEOUT_MS = 60_000;
const MIN_TERMINAL_TIMEOUT_MS = 1_000;
const MAX_TERMINAL_TIMEOUT_MS = 300_000;
const DEFAULT_TERMINAL_MAX_OUTPUT_BYTES = 64 * 1024;

const NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  CI: 'true',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  FORCE_COLOR: '0'
};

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

function createNonInteractiveEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  return {
    ...sanitizeChildProcessEnv(baseEnv),
    ...NON_INTERACTIVE_ENV
  };
}

function clampInteger(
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

function toPosixRelative(rootDir: string, fullPath: string): string {
  const rel = path.relative(rootDir, fullPath);
  if (!rel || rel === '.') {
    return '.';
  }
  return rel.split(path.sep).join('/');
}

function sortDirents(entries: readonly Dirent[]): Dirent[] {
  return [...entries].sort((a, b) => {
    const aDir = a.isDirectory() ? 0 : 1;
    const bDir = b.isDirectory() ? 0 : 1;
    if (aDir !== bDir) {
      return aDir - bDir;
    }
    const lowerCmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return lowerCmp !== 0 ? lowerCmp : a.name.localeCompare(b.name);
  });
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

interface BufferedCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

async function runProcessWithCaps(params: {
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

function unquoteGitPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function countDiffLines(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  if (diff.length === 0) {
    return { additions, deletions };
  }
  const lines = diff.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

function parsePorcelainStatus(
  indexCode: string,
  worktreeCode: string
): { status: WorkspaceGitFileStatus; staged: boolean } {
  if (indexCode === '?' && worktreeCode === '?') {
    return { status: 'untracked', staged: false };
  }
  const staged = indexCode !== ' ' && indexCode !== '?' && indexCode !== '!';
  if (indexCode === 'R' || worktreeCode === 'R') {
    return { status: 'renamed', staged };
  }
  if (indexCode === 'D' || worktreeCode === 'D') {
    return { status: 'deleted', staged };
  }
  if (indexCode === 'A' || worktreeCode === 'A') {
    return { status: 'added', staged };
  }
  return { status: 'modified', staged };
}

function hasBinaryNulByte(buf: Buffer): boolean {
  const limit = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Lists files and directories strictly within `workspaceRoot`.
 * Skips noisy build/VCS directories, sorts directories before files alphabetically,
 * and rejects path traversal or symlink escapes outside `workspaceRoot`.
 */
export async function listWorkspaceTree(
  workspaceRoot: string,
  options?: ListWorkspaceTreeOptions
): Promise<WorkspaceListTreeRpcResult> {
  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const rawSubPath = options?.subPath?.trim();
  const targetSubPath = rawSubPath && rawSubPath.length > 0 ? rawSubPath : '.';
  const targetDir = await assertPathInSandbox(canonicalRoot, targetSubPath, 'read');

  const targetStat = await fs.stat(targetDir);
  if (!targetStat.isDirectory()) {
    throw new Error(`Path "${targetSubPath}" is not a directory.`);
  }

  const maxDepth = clampInteger(options?.depth, DEFAULT_TREE_DEPTH, 1, MAX_TREE_DEPTH);
  const maxEntries = clampInteger(
    options?.maxEntries,
    DEFAULT_MAX_TREE_ENTRIES,
    1,
    MAX_TREE_ENTRIES
  );

  const counter = { count: 0 };
  const visitedDirs = new Set<string>([targetDir]);

  const walk = async (dirPath: string, currentDepth: number): Promise<WorkspaceTreeEntry[]> => {
    if (counter.count >= maxEntries) {
      return [];
    }

    let rawEntries: Dirent[];
    try {
      rawEntries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch {
      return [];
    }

    const sorted = sortDirents(rawEntries);
    const results: WorkspaceTreeEntry[] = [];

    for (const dirent of sorted) {
      if (counter.count >= maxEntries) {
        break;
      }

      const name = dirent.name;
      if (dirent.isDirectory() && DEFAULT_IGNORED_DIRECTORY_NAMES.has(name)) {
        continue;
      }

      const fullPath = path.join(dirPath, name);
      let isDirectory = dirent.isDirectory();
      let isFile = dirent.isFile();
      let canonicalEntry = fullPath;

      if (dirent.isSymbolicLink()) {
        try {
          canonicalEntry = await assertPathInSandbox(canonicalRoot, fullPath, 'read');
          const linkStat = await fs.stat(canonicalEntry);
          isDirectory = linkStat.isDirectory();
          isFile = linkStat.isFile();
          if (isDirectory && DEFAULT_IGNORED_DIRECTORY_NAMES.has(name)) {
            continue;
          }
        } catch {
          // Skip broken or out-of-sandbox symlinks cleanly.
          continue;
        }
      }

      if (!isDirectory && !isFile) {
        continue;
      }

      const relPath = toPosixRelative(canonicalRoot, fullPath);
      counter.count += 1;

      if (isDirectory) {
        const entry: WorkspaceTreeEntry = {
          name,
          path: relPath,
          type: 'directory'
        };

        if (currentDepth < maxDepth && !visitedDirs.has(canonicalEntry)) {
          visitedDirs.add(canonicalEntry);
          entry.children = await walk(canonicalEntry, currentDepth + 1);
        }

        results.push(entry);
      } else {
        let size: number | undefined;
        try {
          const stat = await fs.stat(canonicalEntry);
          size = stat.size;
        } catch {
          size = undefined;
        }
        results.push({
          name,
          path: relPath,
          type: 'file',
          ...(size !== undefined ? { size } : {})
        });
      }
    }

    return results;
  };

  const entries = await walk(targetDir, 1);
  return {
    rootPath: canonicalRoot,
    entries
  };
}

/**
 * Reads a file strictly contained inside `workspaceRoot`.
 * Rejects path traversal and symlink escapes, detects NUL binary files cleanly,
 * and caps reads at `maxBytes` (default 256 KiB).
 */
export async function readWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
  options?: ReadWorkspaceFileOptions
): Promise<WorkspaceReadFileRpcResult> {
  const trimmedPath = relPath.trim();
  if (trimmedPath.length === 0) {
    throw new Error('File path must not be empty.');
  }

  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const resolvedPath = await assertPathInSandbox(canonicalRoot, trimmedPath, 'read');
  const stat = await fs.stat(resolvedPath);
  if (stat.isDirectory()) {
    throw new Error(`Path "${trimmedPath}" is a directory, not a file.`);
  }

  const maxBytes = clampInteger(
    options?.maxBytes,
    DEFAULT_READ_MAX_BYTES,
    MIN_READ_MAX_BYTES,
    MAX_READ_MAX_BYTES
  );
  const posixPath = toPosixRelative(canonicalRoot, resolvedPath);

  const handle = await fs.open(resolvedPath, 'r');
  let buffer: Buffer;
  let bytesRead = 0;
  try {
    buffer = Buffer.alloc(Math.min(stat.size, maxBytes + 1));
    if (buffer.length > 0) {
      const readOutcome = await handle.read(buffer, 0, buffer.length, 0);
      bytesRead = readOutcome.bytesRead;
    }
  } finally {
    await handle.close();
  }

  const truncated = bytesRead > maxBytes || stat.size > maxBytes;
  const slice = buffer.subarray(0, Math.min(bytesRead, maxBytes));

  if (hasBinaryNulByte(slice)) {
    return {
      path: posixPath,
      content: '',
      lineCount: 0,
      truncated,
      binary: true
    };
  }

  const content = slice.toString('utf8');
  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;

  return {
    path: posixPath,
    content,
    lineCount,
    truncated,
    binary: false
  };
}

/**
 * Inspects working-tree and staged Git changes inside `workspaceRoot`.
 * Returns `{ isGitRepo: false, files: [] }` cleanly for non-Git directories.
 */
export async function inspectWorkspaceGitDiff(
  workspaceRoot: string
): Promise<WorkspaceGitDiffRpcResult> {
  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));

  let insideRes: BufferedCommandResult;
  try {
    insideRes = await runProcessWithCaps({
      executable: 'git',
      args: ['rev-parse', '--is-inside-work-tree'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4_096
    });
  } catch {
    return { isGitRepo: false, files: [] };
  }

  if (insideRes.exitCode !== 0 || insideRes.stdout.trim() !== 'true') {
    return { isGitRepo: false, files: [] };
  }

  const [topLevelRes, branchRes, headCheckRes, statusRes] = await Promise.all([
    runProcessWithCaps({
      executable: 'git',
      args: ['rev-parse', '--show-toplevel'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4_096
    }),
    runProcessWithCaps({
      executable: 'git',
      args: ['symbolic-ref', '--short', 'HEAD'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4_096
    }),
    runProcessWithCaps({
      executable: 'git',
      args: ['rev-parse', '--verify', 'HEAD'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4_096
    }),
    runProcessWithCaps({
      executable: 'git',
      args: ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall', '--', '.'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 512 * 1024
    })
  ]);

  let repoRoot = canonicalRoot;
  if (topLevelRes.exitCode === 0 && topLevelRes.stdout.trim().length > 0) {
    try {
      repoRoot = await fs.realpath(topLevelRes.stdout.trim());
    } catch {
      repoRoot = topLevelRes.stdout.trim();
    }
  }

  let branch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : '';
  if (branch.length === 0) {
    const detachedRes = await runProcessWithCaps({
      executable: 'git',
      args: ['rev-parse', '--short', 'HEAD'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4_096
    });
    if (detachedRes.exitCode === 0) {
      branch = detachedRes.stdout.trim();
    }
  }

  const hasHead = headCheckRes.exitCode === 0;
  const rawLines =
    statusRes.exitCode === 0
      ? statusRes.stdout.split(/\r?\n/).filter((line) => line.length >= 4)
      : [];

  const files: WorkspaceGitFileChange[] = [];
  const limit = Math.min(rawLines.length, MAX_GIT_DIFF_FILES);

  for (let i = 0; i < limit; i += 1) {
    const line = rawLines[i];
    if (!line) {
      continue;
    }
    const indexCode = line[0] ?? ' ';
    const worktreeCode = line[1] ?? ' ';
    if (indexCode === '!' && worktreeCode === '!') {
      continue;
    }

    const rawPathPart = line.slice(3);
    const renameIdx = rawPathPart.indexOf(' -> ');
    const repoRelPath = unquoteGitPath(
      renameIdx !== -1 ? rawPathPart.slice(renameIdx + 4) : rawPathPart
    );
    if (repoRelPath.length === 0) {
      continue;
    }

    const displayPath =
      repoRoot === canonicalRoot
        ? repoRelPath
        : toPosixRelative(canonicalRoot, path.resolve(repoRoot, repoRelPath));

    const { status, staged } = parsePorcelainStatus(indexCode, worktreeCode);

    if (status === 'untracked') {
      try {
        const preview = await readWorkspaceFile(repoRoot, repoRelPath, {
          maxBytes: MAX_UNTRACKED_PREVIEW_BYTES
        });
        if (preview.binary) {
          files.push({
            path: displayPath,
            status,
            staged,
            additions: 0,
            deletions: 0,
            diff: `Binary file (untracked): ${displayPath}`
          });
        } else {
          const lines =
            preview.content.length === 0 ? [] : preview.content.replace(/\r?\n$/, '').split(/\r?\n/);
          const body = lines.map((l) => `+${l}`).join('\n');
          const truncNote = preview.truncated ? '\n... [untracked preview truncated]' : '';
          const diff = [
            `diff --git a/${displayPath} b/${displayPath}`,
            'new file mode 100644',
            '--- /dev/null',
            `+++ b/${displayPath}`,
            `@@ -0,0 +1,${lines.length} @@`,
            body
          ]
            .filter((part) => part.length > 0)
            .join('\n') + truncNote;
          files.push({
            path: displayPath,
            status,
            staged,
            additions: lines.length,
            deletions: 0,
            diff
          });
        }
      } catch {
        files.push({
          path: displayPath,
          status,
          staged,
          additions: 0,
          deletions: 0,
          diff: ''
        });
      }
      continue;
    }

    const diffArgs = hasHead
      ? ['-c', 'core.quotepath=false', 'diff', 'HEAD', '--', repoRelPath]
      : ['-c', 'core.quotepath=false', 'diff', '--cached', '--', repoRelPath];

    const diffRes = await runProcessWithCaps({
      executable: 'git',
      args: diffArgs,
      cwd: repoRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: MAX_GIT_DIFF_BYTES_PER_FILE
    });

    const diff = diffRes.exitCode === 0 ? diffRes.stdout : '';
    const { additions, deletions } = countDiffLines(diff);
    files.push({
      path: displayPath,
      status,
      staged,
      additions,
      deletions,
      diff
    });
  }

  return {
    isGitRepo: true,
    ...(branch.length > 0 ? { branch } : {}),
    files
  };
}

/**
 * Runs a non-interactive shell command inside `workspaceRoot` with an isolated
 * process group, bounded timeout (default 60s), and 64 KB output cap.
 */
export async function runWorkspaceTerminalCommand(
  workspaceRoot: string,
  command: string,
  options?: RunWorkspaceTerminalCommandOptions
): Promise<WorkspaceRunCommandRpcResult> {
  const trimmedCommand = command.trim();
  if (trimmedCommand.length === 0) {
    throw new Error('Command must not be empty.');
  }

  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const stat = await fs.stat(canonicalRoot);
  if (!stat.isDirectory()) {
    throw new Error(`Workspace root "${workspaceRoot}" is not a directory.`);
  }

  const timeoutMs = clampInteger(
    options?.timeoutMs,
    DEFAULT_TERMINAL_TIMEOUT_MS,
    MIN_TERMINAL_TIMEOUT_MS,
    MAX_TERMINAL_TIMEOUT_MS
  );
  const maxOutputBytes = clampInteger(
    options?.maxOutputBytes,
    DEFAULT_TERMINAL_MAX_OUTPUT_BYTES,
    1_024,
    512 * 1024
  );

  const isWindows = process.platform === 'win32';
  const executable = isWindows ? (process.env['COMSPEC'] ?? 'cmd.exe') : '/bin/sh';
  const args = isWindows ? ['/d', '/s', '/c', trimmedCommand] : ['-c', trimmedCommand];

  const outcome = await runProcessWithCaps({
    executable,
    args,
    cwd: canonicalRoot,
    timeoutMs,
    maxOutputBytes,
    ...(options?.signal !== undefined ? { signal: options.signal } : {})
  });

  return {
    cwd: canonicalRoot,
    exitCode: outcome.exitCode,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    durationMs: outcome.durationMs,
    timedOut: outcome.timedOut
  };
}

/**
 * Discards unstaged, staged, and untracked Git modifications for specified relative paths
 * (or all dirty files within `workspaceRoot` when `targetPaths` is empty), strictly validating
 * every path inside the canonical workspace sandbox (`v0.6.0`).
 */
export async function discardWorkspaceGitChanges(
  workspaceRoot: string,
  targetPaths?: readonly string[]
): Promise<WorkspaceGitDiscardRpcResult> {
  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const checkRes = await runProcessWithCaps({
    executable: 'git',
    args: ['rev-parse', '--is-inside-work-tree'],
    cwd: canonicalRoot,
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    maxOutputBytes: 4_096
  });
  if (checkRes.exitCode !== 0 || checkRes.stdout.trim() !== 'true') {
    return {
      ok: false,
      discardedPaths: [],
      detail: 'Workspace is not inside a Git working tree.'
    };
  }

  const [topLevelRes, headCheckRes] = await Promise.all([
    runProcessWithCaps({
      executable: 'git',
      args: ['rev-parse', '--show-toplevel'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4_096
    }),
    runProcessWithCaps({
      executable: 'git',
      args: ['rev-parse', '--verify', 'HEAD'],
      cwd: canonicalRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 4_096
    })
  ]);

  let repoRoot = canonicalRoot;
  if (topLevelRes.exitCode === 0 && topLevelRes.stdout.trim().length > 0) {
    try {
      repoRoot = await fs.realpath(topLevelRes.stdout.trim());
    } catch {
      repoRoot = topLevelRes.stdout.trim();
    }
  }
  const hasHead = headCheckRes.exitCode === 0;

  let effectiveRelPaths: string[] = [];
  const requested = (targetPaths ?? []).map((p) => p.trim()).filter((p) => p.length > 0);
  if (requested.length > 0) {
    effectiveRelPaths = [...new Set(requested)];
  } else {
    const diff = await inspectWorkspaceGitDiff(canonicalRoot);
    effectiveRelPaths = diff.files.map((f) => f.path);
  }

  if (effectiveRelPaths.length === 0) {
    return {
      ok: true,
      discardedPaths: []
    };
  }

  const discardedPaths: string[] = [];
  for (const relPath of effectiveRelPaths) {
    // Enforce sandbox containment before running git or fs.rm
    const resolvedFullPath = await assertPathInSandbox(canonicalRoot, relPath, 'write');
    const repoRelPath = toPosixRelative(repoRoot, resolvedFullPath);

    let existsInHead = false;
    if (hasHead) {
      const catRes = await runProcessWithCaps({
        executable: 'git',
        args: ['cat-file', '-e', `HEAD:${repoRelPath}`],
        cwd: repoRoot,
        timeoutMs: GIT_COMMAND_TIMEOUT_MS,
        maxOutputBytes: 4_096
      });
      existsInHead = catRes.exitCode === 0;
    }

    if (existsInHead) {
      const restoreRes = await runProcessWithCaps({
        executable: 'git',
        args: ['checkout', 'HEAD', '--', repoRelPath],
        cwd: repoRoot,
        timeoutMs: GIT_COMMAND_TIMEOUT_MS,
        maxOutputBytes: 16_384
      });
      if (restoreRes.exitCode !== 0) {
        throw new Error(
          `Failed to discard changes for "${relPath}": ${restoreRes.stderr.trim() || restoreRes.stdout.trim()}`
        );
      }
    } else {
      await runProcessWithCaps({
        executable: 'git',
        args: ['rm', '-f', '--cached', '--ignore-unmatch', '--', repoRelPath],
        cwd: repoRoot,
        timeoutMs: GIT_COMMAND_TIMEOUT_MS,
        maxOutputBytes: 16_384
      });
      await fs.rm(resolvedFullPath, { recursive: true, force: true });
    }
    discardedPaths.push(relPath);
  }

  return {
    ok: true,
    discardedPaths
  };
}

/**
 * Stages specified relative paths (or all changes under `workspaceRoot`) and creates a Git commit
 * using a sanitized child environment (`v0.6.0`).
 */
export async function commitWorkspaceGitChanges(
  workspaceRoot: string,
  params: { message: string; paths?: readonly string[] }
): Promise<WorkspaceGitCommitRpcResult> {
  const commitMessage = params.message.trim();
  if (!commitMessage) {
    throw new Error('Commit message must not be empty.');
  }

  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const checkRes = await runProcessWithCaps({
    executable: 'git',
    args: ['rev-parse', '--is-inside-work-tree'],
    cwd: canonicalRoot,
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    maxOutputBytes: 4_096
  });
  if (checkRes.exitCode !== 0 || checkRes.stdout.trim() !== 'true') {
    return {
      ok: false,
      detail: 'Workspace is not inside a Git working tree.'
    };
  }

  const topLevelRes = await runProcessWithCaps({
    executable: 'git',
    args: ['rev-parse', '--show-toplevel'],
    cwd: canonicalRoot,
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    maxOutputBytes: 4_096
  });
  let repoRoot = canonicalRoot;
  if (topLevelRes.exitCode === 0 && topLevelRes.stdout.trim().length > 0) {
    try {
      repoRoot = await fs.realpath(topLevelRes.stdout.trim());
    } catch {
      repoRoot = topLevelRes.stdout.trim();
    }
  }

  const requestedPaths = (params.paths ?? []).map((p) => p.trim()).filter((p) => p.length > 0);
  const validatedRepoRelPaths: string[] = [];

  for (const relPath of requestedPaths) {
    const resolvedFullPath = await assertPathInSandbox(canonicalRoot, relPath, 'write');
    validatedRepoRelPaths.push(toPosixRelative(repoRoot, resolvedFullPath));
  }

  const addArgs =
    validatedRepoRelPaths.length > 0
      ? ['add', '-A', '--', ...validatedRepoRelPaths]
      : ['add', '-A', '--', canonicalRoot];
  const addRes = await runProcessWithCaps({
    executable: 'git',
    args: addArgs,
    cwd: repoRoot,
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    maxOutputBytes: 32_768
  });
  if (addRes.exitCode !== 0) {
    return {
      ok: false,
      detail: `git add failed: ${addRes.stderr.trim() || addRes.stdout.trim()}`
    };
  }

  const stagedCheckArgs =
    validatedRepoRelPaths.length > 0
      ? ['diff', '--cached', '--name-only', '--', ...validatedRepoRelPaths]
      : ['diff', '--cached', '--name-only'];
  const stagedCheck = await runProcessWithCaps({
    executable: 'git',
    args: stagedCheckArgs,
    cwd: repoRoot,
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    maxOutputBytes: 32_768
  });
  if (stagedCheck.exitCode === 0 && stagedCheck.stdout.trim().length === 0) {
    return {
      ok: false,
      detail: 'No modified or untracked files to commit.'
    };
  }

  // Fallback git author ONLY if user.name / user.email are unconfigured in repo & global gitconfig
  const [userNameRes, userEmailRes] = await Promise.all([
    runProcessWithCaps({
      executable: 'git',
      args: ['config', '--get', 'user.name'],
      cwd: repoRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 1_024
    }),
    runProcessWithCaps({
      executable: 'git',
      args: ['config', '--get', 'user.email'],
      cwd: repoRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 1_024
    })
  ]);
  const identityArgs: string[] = [];
  if (userNameRes.exitCode !== 0 || userNameRes.stdout.trim().length === 0) {
    identityArgs.push('-c', 'user.name=Fugue Developer');
  }
  if (userEmailRes.exitCode !== 0 || userEmailRes.stdout.trim().length === 0) {
    identityArgs.push('-c', 'user.email=developer@fugue.local');
  }

  const commitArgs =
    validatedRepoRelPaths.length > 0
      ? [...identityArgs, 'commit', '-m', commitMessage, '--', ...validatedRepoRelPaths]
      : [...identityArgs, 'commit', '-m', commitMessage];
  const commitRes = await runProcessWithCaps({
    executable: 'git',
    args: commitArgs,
    cwd: repoRoot,
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    maxOutputBytes: 32_768
  });
  if (commitRes.exitCode !== 0) {
    return {
      ok: false,
      detail: commitRes.stderr.trim() || commitRes.stdout.trim() || 'git commit failed.'
    };
  }

  const [hashRes, branchRes] = await Promise.all([
    runProcessWithCaps({
      executable: 'git',
      args: ['rev-parse', '--short', 'HEAD'],
      cwd: repoRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 1_024
    }),
    runProcessWithCaps({
      executable: 'git',
      args: ['symbolic-ref', '--short', '-q', 'HEAD'],
      cwd: repoRoot,
      timeoutMs: GIT_COMMAND_TIMEOUT_MS,
      maxOutputBytes: 1_024
    })
  ]);

  const commitHash = hashRes.exitCode === 0 ? hashRes.stdout.trim() : undefined;
  const branch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : undefined;

  return {
    ok: true,
    ...(commitHash ? { commitHash } : {}),
    ...(branch ? { branch } : {}),
    summary: commitRes.stdout.trim()
  };
}

export function buildHeuristicCommitMessage(files: readonly WorkspaceGitFileChange[]): string {
  if (files.length === 0) {
    return 'chore: update workspace files';
  }

  const paths = files.map((f) => f.path);
  let type = 'chore';
  if (paths.every((p) => /\.(?:md|mdx)$/i.test(p) || p.startsWith('docs/'))) {
    type = 'docs';
  } else if (paths.every((p) => /\.(?:test|spec)\.[jt]sx?$/i.test(p))) {
    type = 'test';
  } else if (files.some((f) => f.status === 'added' || f.status === 'untracked')) {
    type = 'feat';
  } else {
    type = 'update' === 'update' ? 'feat' : 'chore';
    const combinedDiff = files.map((f) => f.diff).join('\n');
    if (/\b(?:fix|bug|error|repair|heal|guard)\b/i.test(combinedDiff)) {
      type = 'fix';
    }
  }

  // Infer concise scope from top directory or package name
  const scopes = new Set<string>();
  for (const p of paths) {
    const parts = p.split('/');
    if ((parts[0] === 'packages' || parts[0] === 'apps') && parts[1]) {
      scopes.add(parts[1]);
    } else if (parts.length > 1 && parts[0] && !parts[0].startsWith('.')) {
      scopes.add(parts[0]);
    }
  }
  const scopeList = [...scopes];
  const scopePart =
    scopeList.length === 1 ? `(${scopeList[0]})` : scopeList.length === 2 ? `(${scopeList.join(',')})` : '';

  const baseNames = paths.map((p) => path.posix.basename(p));
  const uniqueNames = [...new Set(baseNames)];
  const summaryNames =
    uniqueNames.length <= 3
      ? uniqueNames.join(', ')
      : `${uniqueNames.slice(0, 2).join(', ')} and ${uniqueNames.length - 2} more files`;

  const actionVerb =
    files.every((f) => f.status === 'deleted')
      ? 'remove'
      : files.every((f) => f.status === 'added' || f.status === 'untracked')
        ? 'add'
        : 'update';

  return `${type}${scopePart}: ${actionVerb} ${summaryNames}`;
}

export async function generateWorkspaceGitCommitMessage(
  workspaceRoot: string,
  options?: {
    paths?: readonly string[];
    modelId?: string;
    llmGenerator?: (diffPrompt: string, modelId?: string) => Promise<{ message: string; modelId: string } | null>;
  }
): Promise<WorkspaceGitGenerateCommitMessageRpcResult> {
  const diffResult = await inspectWorkspaceGitDiff(workspaceRoot);
  const filterSet =
    options?.paths && options.paths.length > 0
      ? new Set(options.paths.map((p) => p.trim()).filter((p) => p.length > 0))
      : undefined;
  const targetFiles = filterSet
    ? diffResult.files.filter((f) => filterSet.has(f.path))
    : diffResult.files;

  const heuristic = buildHeuristicCommitMessage(targetFiles);
  if (targetFiles.length === 0 || !options?.llmGenerator) {
    return {
      message: heuristic,
      source: 'heuristic'
    };
  }

  const diffSnippets: string[] = [];
  let remainingChars = 10_000;
  for (const file of targetFiles.slice(0, 25)) {
    const header = `File: ${file.path} (${file.status}, +${file.additions}/-${file.deletions})`;
    const snippet =
      file.diff.length > 1_200 ? `${file.diff.slice(0, 1_200)}\n...[truncated]` : file.diff;
    const entry = `${header}\n${snippet}`;
    if (entry.length <= remainingChars) {
      diffSnippets.push(entry);
      remainingChars -= entry.length;
    } else {
      diffSnippets.push(header);
    }
  }

  const prompt = [
    'Generate a concise, single-line Conventional Commits message (e.g. "feat(scope): short imperative summary", max 72 chars, no surrounding quotes or markdown fences) for these Git changes:',
    '',
    diffSnippets.join('\n\n')
  ].join('\n');

  try {
    const llmRes = await options.llmGenerator(prompt, options.modelId);
    const cleaned = llmRes?.message
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/```$/i, '')
      .split(/\r?\n/)[0]
      ?.replace(/^['"`]+|['"`]+$/g, '')
      .trim();
    if (cleaned && cleaned.length >= 4 && llmRes) {
      return {
        message: cleaned.slice(0, 120),
        modelId: llmRes.modelId,
        source: 'llm'
      };
    }
  } catch {
    // Fall back deterministically to heuristic message when offline or unauthenticated.
  }

  return {
    message: heuristic,
    source: 'heuristic'
  };
}
