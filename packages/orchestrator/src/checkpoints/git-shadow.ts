import { spawn } from 'node:child_process';
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { sanitizeChildProcessEnv } from '../workspace-inspector.js';
import {
  EXCLUDED_DIR_NAMES,
  EXCLUDED_FILE_SUFFIXES,
  GIT_CHECKPOINT_TIMEOUT_MS,
  type GitExecResult
} from './types.js';

export function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned.slice(0, 96) : 'default';
}

export function isExcludedFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return EXCLUDED_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export function buildShadowGitEnv(
  shadowRepoDir: string,
  canonicalWorkspaceRoot: string,
  tempIndexFile: string
): NodeJS.ProcessEnv {
  return {
    ...sanitizeChildProcessEnv(process.env),
    CI: 'true',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_DIR: shadowRepoDir,
    GIT_WORK_TREE: canonicalWorkspaceRoot,
    GIT_INDEX_FILE: tempIndexFile
  };
}

export async function runShadowGit(params: {
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin?: Buffer;
  timeoutMs?: number;
}): Promise<GitExecResult> {
  const timeoutMs = params.timeoutMs ?? GIT_CHECKPOINT_TIMEOUT_MS;
  const isWindows = process.platform === 'win32';
  const child = spawn('git', [...params.args], {
    cwd: params.cwd,
    env: params.env,
    windowsHide: isWindows,
    stdio: [params.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe']
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutChunks.push(chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk);
  });

  if (params.stdin && child.stdin) {
    child.stdin.on('error', () => {
      // Ignore broken pipe if git exits early.
    });
    child.stdin.end(params.stdin);
  }

  return new Promise<GitExecResult>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already-exited child.
      }
    }, timeoutMs);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString('utf8')
      });
    });
  });
}

export async function collectEligibleWorkspaceFiles(
  canonicalRoot: string,
  maxFileBytes: number,
  maxFiles: number
): Promise<string[]> {
  const results: string[] = [];

  const walk = async (currentDir: string, relPrefix: string): Promise<void> => {
    if (results.length >= maxFiles) {
      return;
    }
    let entries: Dirent[];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= maxFiles) {
        return;
      }
      const name = entry.name;
      if (entry.isSymbolicLink()) {
        // Never follow symlinks when snapshotting/restoring to guarantee sandbox containment.
        continue;
      }
      const relPosix = relPrefix.length > 0 ? `${relPrefix}/${name}` : name;
      const fullPath = path.join(currentDir, name);

      if (entry.isDirectory()) {
        if (EXCLUDED_DIR_NAMES.has(name)) {
          continue;
        }
        await walk(fullPath, relPosix);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }
      if (isExcludedFileName(name)) {
        continue;
      }

      try {
        const st = await fs.stat(fullPath);
        if (!st.isFile() || st.size > maxFileBytes) {
          continue;
        }
        results.push(relPosix);
      } catch {
        // Ignore transient files deleted mid-scan.
      }
    }
  };

  await walk(canonicalRoot, '');
  return results;
}

export async function pruneEmptyParentDirs(filePath: string, stopAtRoot: string): Promise<void> {
  let current = path.dirname(filePath);
  const resolvedStop = path.resolve(stopAtRoot);
  while (current.startsWith(resolvedStop) && current !== resolvedStop) {
    try {
      const remaining = await fs.readdir(current);
      if (remaining.length > 0) {
        break;
      }
      await fs.rmdir(current);
      current = path.dirname(current);
    } catch {
      break;
    }
  }
}
