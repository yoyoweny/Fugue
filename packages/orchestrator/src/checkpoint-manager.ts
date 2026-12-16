import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { GENERAL_WORKSPACE_PROJECT_ID } from './orchestrator.js';
import { sanitizeChildProcessEnv } from './workspace-inspector.js';

export const MAX_CHECKPOINT_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_CHECKPOINT_FILES = 12_000;
const GIT_CHECKPOINT_TIMEOUT_MS = 20_000;

const EXCLUDED_DIR_NAMES = new Set<string>([
  '.git',
  'node_modules',
  'dist',
  'dist-electron',
  'target',
  'release',
  '.trace',
  '.fugue-worktrees',
  '.next',
  '.turbo',
  '.cache',
  'build',
  'out'
]);

const EXCLUDED_FILE_SUFFIXES = ['.sqlite', '.sqlite-wal', '.sqlite-shm', '.db', '.db-wal', '.db-shm'];

const SHADOW_INFO_EXCLUDE = [
  '.git',
  '.git/**',
  'node_modules',
  'node_modules/**',
  'dist',
  'dist/**',
  'dist-electron',
  'dist-electron/**',
  'target',
  'target/**',
  'release',
  'release/**',
  '.trace',
  '.trace/**',
  '.fugue-worktrees',
  '.fugue-worktrees/**',
  '*.sqlite',
  '*.sqlite-*',
  '*.db'
].join('\n');

export interface WorkspaceCheckpointManagerOptions {
  /** Base persistent data directory (checkpoints live under `<dataDir>/checkpoints/<projectId>/`). */
  dataDir: string;
  /** Per-file byte ceiling (default: 10 MiB). */
  maxFileBytes?: number;
  /** Maximum tracked files per snapshot (default: 12,000). */
  maxFiles?: number;
}

export interface CapturedWorkspaceCheckpoint {
  projectId: string;
  agentId: string;
  messageId: string;
  workspaceRoot: string;
  treeHash: string;
  fileCount: number;
  createdAt: number;
}

export interface RestoreWorkspaceCheckpointResult {
  restored: boolean;
  restoredFileCount: number;
  treeHash: string;
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 ? cleaned.slice(0, 96) : 'default';
}

function isExcludedFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return EXCLUDED_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

interface GitExecResult {
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
}

async function runShadowGit(params: {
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

async function collectEligibleWorkspaceFiles(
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

async function pruneEmptyParentDirs(filePath: string, stopAtRoot: string): Promise<void> {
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

/**
 * Shadow-Git workspace checkpoint engine (`v0.6.0`).
 *
 * Maintains an isolated bare Git object store per project under `<dataDir>/checkpoints/<projectId>/repo.git`
 * using `GIT_DIR`, `GIT_WORK_TREE`, and a disposable `GIT_INDEX_FILE` so the user's real `.git` repository
 * (or non-Git folder) is NEVER modified or polluted.
 */
export class WorkspaceCheckpointManager {
  private readonly checkpointsRootDir: string;
  private readonly maxFileBytes: number;
  private readonly maxFiles: number;
  private readonly initializedProjects = new Set<string>();
  private readonly projectLocks = new Map<string, Promise<unknown>>();

  constructor(options: WorkspaceCheckpointManagerOptions) {
    this.checkpointsRootDir = path.join(path.resolve(options.dataDir), 'checkpoints');
    this.maxFileBytes = Math.max(1024, options.maxFileBytes ?? MAX_CHECKPOINT_FILE_BYTES);
    this.maxFiles = Math.max(10, options.maxFiles ?? MAX_CHECKPOINT_FILES);
  }

  private getProjectDir(projectId: string): string {
    return path.join(this.checkpointsRootDir, sanitizeSegment(projectId));
  }

  private getShadowRepoDir(projectId: string): string {
    return path.join(this.getProjectDir(projectId), 'repo.git');
  }

  private withProjectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.projectLocks.get(projectId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tracked = next.finally(() => {
      if (this.projectLocks.get(projectId) === tracked) {
        this.projectLocks.delete(projectId);
      }
    });
    this.projectLocks.set(projectId, tracked);
    return next;
  }

  private buildShadowGitEnv(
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

  private async ensureShadowRepo(projectId: string, canonicalWorkspaceRoot: string): Promise<string> {
    const projectDir = this.getProjectDir(projectId);
    const shadowRepoDir = this.getShadowRepoDir(projectId);
    if (this.initializedProjects.has(projectId)) {
      try {
        await fs.access(path.join(shadowRepoDir, 'HEAD'));
        return shadowRepoDir;
      } catch {
        this.initializedProjects.delete(projectId);
      }
    }

    await fs.mkdir(projectDir, { recursive: true });
    let hasHead = false;
    try {
      await fs.access(path.join(shadowRepoDir, 'HEAD'));
      hasHead = true;
    } catch {
      hasHead = false;
    }

    const baseEnv: NodeJS.ProcessEnv = {
      ...sanitizeChildProcessEnv(process.env),
      CI: 'true',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C'
    };

    if (!hasHead) {
      await fs.mkdir(shadowRepoDir, { recursive: true });
      const initRes = await runShadowGit({
        args: ['init', '--bare', shadowRepoDir],
        cwd: canonicalWorkspaceRoot,
        env: baseEnv
      });
      if (initRes.exitCode !== 0) {
        throw new Error(`Failed to initialize shadow checkpoint repo: ${initRes.stderr.trim()}`);
      }
    }

    const infoDir = path.join(shadowRepoDir, 'info');
    await fs.mkdir(infoDir, { recursive: true });
    await fs.writeFile(path.join(infoDir, 'exclude'), `${SHADOW_INFO_EXCLUDE}\n`, 'utf8');

    const configEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      GIT_DIR: shadowRepoDir
    };
    await runShadowGit({
      args: ['config', 'core.autocrlf', 'false'],
      cwd: canonicalWorkspaceRoot,
      env: configEnv
    });
    await runShadowGit({
      args: ['config', 'core.quotepath', 'false'],
      cwd: canonicalWorkspaceRoot,
      env: configEnv
    });
    await runShadowGit({
      args: ['config', 'gc.auto', '0'],
      cwd: canonicalWorkspaceRoot,
      env: configEnv
    });

    this.initializedProjects.add(projectId);
    return shadowRepoDir;
  }

  /**
   * Captures a pre-turn workspace file tree snapshot in the project's shadow Git store without
   * touching `<workspaceRoot>/.git`. Returns `null` for `__general__` or missing directories.
   */
  async captureCheckpoint(params: {
    projectId: string;
    agentId: string;
    messageId: string;
    workspaceRoot: string;
    now?: number;
  }): Promise<CapturedWorkspaceCheckpoint | null> {
    if (params.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      return null;
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = await fs.realpath(path.resolve(params.workspaceRoot));
      const st = await fs.stat(canonicalRoot);
      if (!st.isDirectory()) {
        return null;
      }
    } catch {
      return null;
    }

    return this.withProjectLock(params.projectId, async () => {
      const shadowRepoDir = await this.ensureShadowRepo(params.projectId, canonicalRoot);
      const tempIndexFile = path.join(
        this.getProjectDir(params.projectId),
        `tmp-index-${randomUUID()}`
      );
      const gitEnv = this.buildShadowGitEnv(shadowRepoDir, canonicalRoot, tempIndexFile);

      try {
        const eligibleFiles = await collectEligibleWorkspaceFiles(
          canonicalRoot,
          this.maxFileBytes,
          this.maxFiles
        );

        if (eligibleFiles.length > 0) {
          const nulPayload = Buffer.from(`${eligibleFiles.join('\0')}\0`, 'utf8');
          const addRes = await runShadowGit({
            args: ['update-index', '--add', '-z', '--stdin'],
            cwd: canonicalRoot,
            env: gitEnv,
            stdin: nulPayload
          });
          if (addRes.exitCode !== 0) {
            throw new Error(`Shadow git update-index failed: ${addRes.stderr.trim()}`);
          }
        }

        const writeRes = await runShadowGit({
          args: ['write-tree'],
          cwd: canonicalRoot,
          env: gitEnv
        });
        if (writeRes.exitCode !== 0) {
          throw new Error(`Shadow git write-tree failed: ${writeRes.stderr.trim()}`);
        }

        const treeHash = writeRes.stdout.toString('utf8').trim();
        if (!/^[0-9a-f]{40,64}$/i.test(treeHash)) {
          throw new Error(`Invalid tree hash from git write-tree: "${treeHash}"`);
        }

        // Pin tree under refs/checkpoints/<agentId>/<messageId> so objects stay reachable.
        const refName = `refs/checkpoints/${sanitizeSegment(params.agentId)}/${sanitizeSegment(params.messageId)}`;
        await runShadowGit({
          args: ['update-ref', refName, treeHash],
          cwd: canonicalRoot,
          env: gitEnv
        }).catch(() => undefined);

        return {
          projectId: params.projectId,
          agentId: params.agentId,
          messageId: params.messageId,
          workspaceRoot: canonicalRoot,
          treeHash,
          fileCount: eligibleFiles.length,
          createdAt: params.now ?? Date.now()
        };
      } finally {
        await fs.rm(tempIndexFile, { force: true }).catch(() => undefined);
      }
    });
  }

  /**
   * Restores `workspaceRoot` files back to the exact `treeHash` captured prior to a user turn,
   * removing newly created non-excluded files and checking out modified/deleted files from the
   * shadow Git object database without touching `<workspaceRoot>/.git`.
   */
  async restoreCheckpoint(params: {
    projectId: string;
    workspaceRoot: string;
    treeHash: string;
  }): Promise<RestoreWorkspaceCheckpointResult> {
    const treeHash = params.treeHash.trim();
    if (!/^[0-9a-f]{40,64}$/i.test(treeHash)) {
      throw new Error(`Invalid checkpoint treeHash "${params.treeHash}".`);
    }

    const canonicalRoot = await fs.realpath(path.resolve(params.workspaceRoot));

    return this.withProjectLock(params.projectId, async () => {
      const shadowRepoDir = this.getShadowRepoDir(params.projectId);
      const tempIndexFile = path.join(
        this.getProjectDir(params.projectId),
        `tmp-restore-index-${randomUUID()}`
      );
      const gitEnv = this.buildShadowGitEnv(shadowRepoDir, canonicalRoot, tempIndexFile);

      try {
        const typeRes = await runShadowGit({
          args: ['cat-file', '-t', treeHash],
          cwd: canonicalRoot,
          env: gitEnv
        });
        if (typeRes.exitCode !== 0 || typeRes.stdout.toString('utf8').trim() !== 'tree') {
          throw new Error(`Checkpoint tree "${treeHash}" not found in shadow repository.`);
        }

        const lsRes = await runShadowGit({
          args: ['ls-tree', '-r', '-z', '--name-only', treeHash],
          cwd: canonicalRoot,
          env: gitEnv
        });
        if (lsRes.exitCode !== 0) {
          throw new Error(`Shadow git ls-tree failed: ${lsRes.stderr.trim()}`);
        }

        const treeFiles = lsRes.stdout
          .toString('utf8')
          .split('\0')
          .filter((entry) => entry.length > 0);
        const treeFileSet = new Set<string>(treeFiles);

        // 1. Remove newly created eligible files that did not exist at checkpoint time.
        const currentFiles = await collectEligibleWorkspaceFiles(
          canonicalRoot,
          this.maxFileBytes,
          this.maxFiles
        );
        let removedNewCount = 0;
        for (const relPosix of currentFiles) {
          if (treeFileSet.has(relPosix)) {
            continue;
          }
          const fullPath = path.resolve(canonicalRoot, ...relPosix.split('/'));
          if (!fullPath.startsWith(`${canonicalRoot}${path.sep}`)) {
            continue;
          }
          await fs.rm(fullPath, { force: true });
          await pruneEmptyParentDirs(fullPath, canonicalRoot);
          removedNewCount += 1;
        }

        // 2. Populate temp index from treeHash, detect modified/missing files, and checkout-index!
        let restoredTrackedCount = 0;
        if (treeFiles.length > 0) {
          const readTreeRes = await runShadowGit({
            args: ['read-tree', treeHash],
            cwd: canonicalRoot,
            env: gitEnv
          });
          if (readTreeRes.exitCode !== 0) {
            throw new Error(`Shadow git read-tree failed: ${readTreeRes.stderr.trim()}`);
          }

          await runShadowGit({
            args: ['update-index', '--refresh', '-q'],
            cwd: canonicalRoot,
            env: gitEnv
          }).catch(() => undefined);

          const diffFilesRes = await runShadowGit({
            args: ['diff-files', '--name-only', '-z'],
            cwd: canonicalRoot,
            env: gitEnv
          });
          const changedTracked =
            diffFilesRes.exitCode === 0
              ? diffFilesRes.stdout
                  .toString('utf8')
                  .split('\0')
                  .filter((entry) => entry.length > 0)
              : treeFiles;
          restoredTrackedCount = changedTracked.length;

          const checkoutRes = await runShadowGit({
            args: ['checkout-index', '-a', '-f'],
            cwd: canonicalRoot,
            env: gitEnv
          });
          if (checkoutRes.exitCode !== 0) {
            throw new Error(`Shadow git checkout-index failed: ${checkoutRes.stderr.trim()}`);
          }
        }

        return {
          restored: true,
          restoredFileCount: removedNewCount + restoredTrackedCount,
          treeHash
        };
      } finally {
        await fs.rm(tempIndexFile, { force: true }).catch(() => undefined);
      }
    });
  }

  async deleteProjectCheckpoints(projectId: string): Promise<void> {
    if (projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      return;
    }
    this.initializedProjects.delete(projectId);
    await fs.rm(this.getProjectDir(projectId), { recursive: true, force: true }).catch(() => undefined);
  }
}
