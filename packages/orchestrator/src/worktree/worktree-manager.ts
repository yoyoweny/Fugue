import { mkdir, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import {
  assertSafeGitRef,
  buildWorktreeBranchName,
  parseLegacyMergeTreeOutput,
  parseModernMergeTreeOutput,
  parsePorcelainWorktreeList,
  resolveCanonicalMaybeMissing,
  resolveVerifiedRepoRoot,
  runGit,
  sanitizeAliasSlug,
  sanitizeProjectSlug
} from './git-helpers.js';
import { inspectWorktreeSafetyImpl } from './safety-check.js';
import {
  WorktreeGitError,
  WorktreeScopeError,
  type CreateWorktreeParams,
  type GitWorktreeEntry,
  type GitWorktreeManagerOptions,
  type InspectWorktreeSafetyParams,
  type MergeConflictPreview,
  type MergePreviewParams,
  type RemoveWorktreeParams,
  type WorktreeInfo,
  type WorktreeSafetyCheck
} from './types.js';

/**
 * Layer 2 Git Worktree concurrency isolation coordinator.
 *
 * Wraps native git worktree creation (`ca/<projShort>/<alias>`), pure in-memory
 * `git merge-tree` conflict preflighting, and strictly project-scoped worktree
 * teardown using `node:child_process.execFile`.
 */
export class GitWorktreeManager {
  private readonly defaultWorktreeBaseDir: string;

  constructor(options: GitWorktreeManagerOptions = {}) {
    this.defaultWorktreeBaseDir =
      options.worktreeBaseDir ?? join(tmpdir(), 'fugue-worktrees');
  }

  async listWorktrees(workspaceRoot: string): Promise<GitWorktreeEntry[]> {
    const repoRoot = await resolveVerifiedRepoRoot(workspaceRoot);
    const res = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
    if (res.exitCode !== 0) {
      throw new WorktreeGitError(
        `Failed to list git worktrees: ${res.stderr.trim()}`,
        res.exitCode,
        res.stdout,
        res.stderr
      );
    }
    return parsePorcelainWorktreeList(res.stdout);
  }

  /**
   * Resolves the exact `HEAD` commit SHA of a managed Git worktree so `agent.fork` (`P1-08`)
   * can branch a fresh sibling worktree directly from the source worktree's committed state.
   */
  async resolveWorktreeHeadCommit(worktreePath: string): Promise<string> {
    const canonicalWorktree = await realpath(worktreePath);
    const info = await stat(canonicalWorktree);
    if (!info.isDirectory()) {
      throw new WorktreeScopeError(`Worktree path is not a directory: ${canonicalWorktree}`);
    }
    const headRes = await runGit(canonicalWorktree, ['rev-parse', '--verify', 'HEAD']);
    const sha = headRes.stdout.trim();
    if (headRes.exitCode !== 0 || !/^[0-9a-f]{40,64}$/i.test(sha)) {
      throw new WorktreeGitError(
        `Failed to resolve HEAD commit in worktree "${canonicalWorktree}": ${headRes.stderr.trim()}`,
        headRes.exitCode,
        headRes.stdout,
        headRes.stderr
      );
    }
    return sha;
  }

  async createWorktree(params: CreateWorktreeParams): Promise<WorktreeInfo> {
    const repoRoot = await resolveVerifiedRepoRoot(params.workspaceRoot);
    const branchName = buildWorktreeBranchName(params.projectId, params.alias);
    const projShort = sanitizeProjectSlug(params.projectId);
    const aliasSlug = sanitizeAliasSlug(params.alias);
    const baseRef = assertSafeGitRef(params.baseRef ?? 'HEAD', 'baseRef');

    const rawBaseDir = params.worktreeBaseDir ?? this.defaultWorktreeBaseDir;
    await mkdir(rawBaseDir, { recursive: true });
    const canonicalBaseDir = await realpath(rawBaseDir);

    const targetWorktreePath = join(canonicalBaseDir, projShort, aliasSlug);
    const relCheck = relative(canonicalBaseDir, targetWorktreePath);
    if (relCheck === '..' || relCheck.startsWith(`..${sep}`) || isAbsolute(relCheck)) {
      throw new WorktreeScopeError(
        `Resolved worktree path escapes worktreeBaseDir: ${targetWorktreePath}`
      );
    }

    await mkdir(dirname(targetWorktreePath), { recursive: true });

    const addRes = await runGit(repoRoot, [
      'worktree',
      'add',
      '-b',
      branchName,
      targetWorktreePath,
      baseRef
    ]);
    if (addRes.exitCode !== 0) {
      throw new WorktreeGitError(
        `git worktree add failed for branch "${branchName}": ${addRes.stderr.trim()}`,
        addRes.exitCode,
        addRes.stdout,
        addRes.stderr
      );
    }

    const realWorktreePath = await realpath(targetWorktreePath);
    return {
      projectId: params.projectId,
      repoRoot,
      worktreePath: realWorktreePath,
      branchName,
      baseRef
    };
  }

  /**
   * Performs a pure in-memory 3-way merge conflict preflight using `git merge-tree`
   * without touching the working directory or Git index.
   */
  async previewMergeConflicts(params: MergePreviewParams): Promise<MergeConflictPreview> {
    const repoRoot = await resolveVerifiedRepoRoot(params.workspaceRoot);
    const targetRef = assertSafeGitRef(params.targetRef, 'targetRef');
    const sourceRef = assertSafeGitRef(params.sourceRef, 'sourceRef');

    // Primary path: Git >= 2.38 `git merge-tree --write-tree <target> <source>`
    const modernRes = await runGit(repoRoot, [
      'merge-tree',
      '--write-tree',
      targetRef,
      sourceRef
    ]);

    if (modernRes.exitCode === 0) {
      const parsed = parseModernMergeTreeOutput(modernRes.stdout);
      return {
        hasConflicts: false,
        conflictingFiles: [],
        ...(parsed.mergedTreeOid !== undefined ? { mergedTreeOid: parsed.mergedTreeOid } : {}),
        rawOutput: modernRes.stdout
      };
    }

    const combinedErr = `${modernRes.stdout}\n${modernRes.stderr}`;
    const unsupportedWriteTree =
      /unknown option|usage:\s*git merge-tree/i.test(modernRes.stderr) ||
      /unrecognized option/i.test(modernRes.stderr);

    if (!unsupportedWriteTree) {
      const parsed = parseModernMergeTreeOutput(modernRes.stdout);
      if (
        modernRes.exitCode === 1 &&
        (parsed.mergedTreeOid || parsed.conflictingFiles.length > 0 || /CONFLICT/.test(modernRes.stdout))
      ) {
        return {
          hasConflicts: true,
          conflictingFiles: parsed.conflictingFiles,
          ...(parsed.mergedTreeOid !== undefined ? { mergedTreeOid: parsed.mergedTreeOid } : {}),
          rawOutput: modernRes.stdout
        };
      }
      throw new WorktreeGitError(
        `git merge-tree failed: ${combinedErr.trim()}`,
        modernRes.exitCode,
        modernRes.stdout,
        modernRes.stderr
      );
    }

    // Legacy fallback: Git < 2.38 3-argument `git merge-tree <base> <target> <source>`
    const baseRes = await runGit(repoRoot, ['merge-base', targetRef, sourceRef]);
    if (baseRes.exitCode !== 0) {
      throw new WorktreeGitError(
        `git merge-base failed between "${targetRef}" and "${sourceRef}": ${baseRes.stderr.trim()}`,
        baseRes.exitCode,
        baseRes.stdout,
        baseRes.stderr
      );
    }

    const mergeBase = baseRes.stdout.trim();
    const legacyRes = await runGit(repoRoot, ['merge-tree', mergeBase, targetRef, sourceRef]);
    if (legacyRes.exitCode !== 0) {
      throw new WorktreeGitError(
        `Legacy git merge-tree failed: ${legacyRes.stderr.trim()}`,
        legacyRes.exitCode,
        legacyRes.stdout,
        legacyRes.stderr
      );
    }

    const legacyParsed = parseLegacyMergeTreeOutput(legacyRes.stdout);
    return {
      hasConflicts: legacyParsed.hasConflicts,
      conflictingFiles: legacyParsed.conflictingFiles,
      rawOutput: legacyRes.stdout
    };
  }

  async inspectWorktreeSafety(params: InspectWorktreeSafetyParams): Promise<WorktreeSafetyCheck> {
    return inspectWorktreeSafetyImpl(params, (root) => this.listWorktrees(root));
  }

  async removeWorktree(params: RemoveWorktreeParams): Promise<void> {
    const repoRoot = await resolveVerifiedRepoRoot(params.workspaceRoot);
    const canonicalTarget = await resolveCanonicalMaybeMissing(params.worktreePath);

    if (canonicalTarget === repoRoot) {
      throw new WorktreeScopeError(
        `Refusing to remove the primary project repository worktree: ${repoRoot}`
      );
    }

    // Enforce project scope: the worktree MUST belong to this repository's worktree registry.
    const registered = await this.listWorktrees(repoRoot);
    let matchedEntry: GitWorktreeEntry | undefined;
    for (const entry of registered) {
      const entryCanonical = await resolveCanonicalMaybeMissing(entry.worktreePath);
      if (entryCanonical === canonicalTarget) {
        matchedEntry = entry;
        break;
      }
    }

    if (!matchedEntry) {
      throw new WorktreeScopeError(
        `Scope violation: worktree "${canonicalTarget}" is not registered under project repo "${repoRoot}".`
      );
    }

    const removeArgs = ['worktree', 'remove'];
    if (params.force) {
      removeArgs.push('--force');
    }
    removeArgs.push(canonicalTarget);

    const removeRes = await runGit(repoRoot, removeArgs);
    if (removeRes.exitCode !== 0) {
      throw new WorktreeGitError(
        `git worktree remove failed for "${canonicalTarget}": ${removeRes.stderr.trim()}`,
        removeRes.exitCode,
        removeRes.stdout,
        removeRes.stderr
      );
    }

    const branchToDelete = params.branchName ?? matchedEntry.branch;
    if (params.deleteBranch && branchToDelete) {
      if (!branchToDelete.startsWith('ca/')) {
        throw new WorktreeScopeError(
          `Refusing to delete non-Fugue branch "${branchToDelete}". Only ca/* branches may be auto-deleted.`
        );
      }
      const deleteFlag = params.force ? '-D' : '-d';
      const delRes = await runGit(repoRoot, ['branch', deleteFlag, branchToDelete]);
      if (delRes.exitCode !== 0) {
        throw new WorktreeGitError(
          `Failed to delete worktree branch "${branchToDelete}": ${delRes.stderr.trim()}`,
          delRes.exitCode,
          delRes.stdout,
          delRes.stderr
        );
      }
    }
  }
}
