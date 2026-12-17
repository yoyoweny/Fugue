import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { GENERAL_WORKSPACE_PROJECT_ID } from '../orchestrator.js';
import { sanitizeChildProcessEnv } from '../workspace-inspector.js';
import {
  buildShadowGitEnv,
  collectEligibleWorkspaceFiles,
  pruneEmptyParentDirs,
  runShadowGit,
  sanitizeSegment
} from './git-shadow.js';
import {
  MAX_CHECKPOINT_FILES,
  MAX_CHECKPOINT_FILE_BYTES,
  SHADOW_INFO_EXCLUDE,
  type CapturedWorkspaceCheckpoint,
  type RestoreWorkspaceCheckpointResult,
  type WorkspaceCheckpointManagerOptions
} from './types.js';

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
      const gitEnv = buildShadowGitEnv(shadowRepoDir, canonicalRoot, tempIndexFile);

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
      const gitEnv = buildShadowGitEnv(shadowRepoDir, canonicalRoot, tempIndexFile);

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
