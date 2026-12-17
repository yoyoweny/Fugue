import { realpath, stat } from 'node:fs/promises';
import {
  assertSafeGitRef,
  resolveCanonicalMaybeMissing,
  resolveVerifiedRepoRoot,
  runGit
} from './git-helpers.js';
import type {
  GitRepositoryInspection,
  GitWorktreeEntry,
  InspectWorktreeSafetyParams,
  WorktreeSafetyCheck
} from './types.js';

/**
 * Inspects a managed Git worktree before removal or switching back to `shared_tree`
 * to detect uncommitted tracked changes, untracked files (`-uall`), unmerged commits
 * ahead of the base ref, and uninspectable/missing-git directories (treated as dirty).
 */
export async function inspectWorktreeSafetyImpl(
  params: InspectWorktreeSafetyParams,
  listWorktrees: (workspaceRoot: string) => Promise<GitWorktreeEntry[]>
): Promise<WorktreeSafetyCheck> {
  const dirtyFiles: string[] = [];
  const trackedDirtyFiles: string[] = [];
  const untrackedFiles: string[] = [];
  let uninspectable = false;
  let canonicalWorktree: string | undefined;

  try {
    const info = await stat(params.worktreePath);
    if (info.isDirectory()) {
      canonicalWorktree = await realpath(params.worktreePath);
    } else {
      uninspectable = true;
    }
  } catch {
    canonicalWorktree = undefined;
    uninspectable = true;
  }

  if (canonicalWorktree) {
    const insideRes = await runGit(canonicalWorktree, ['rev-parse', '--is-inside-work-tree']);
    if (insideRes.exitCode !== 0 || insideRes.stdout.trim() !== 'true') {
      uninspectable = true;
    } else {
      const statusRes = await runGit(canonicalWorktree, [
        '-c',
        'core.quotepath=false',
        'status',
        '--porcelain=v1',
        '-uall'
      ]);
      if (statusRes.exitCode !== 0) {
        uninspectable = true;
      } else {
        for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
          if (rawLine.trim().length === 0) {
            continue;
          }
          const statusPrefix = rawLine.slice(0, 2);
          if (statusPrefix === '!!') {
            continue;
          }
          const rawEntry = rawLine.length > 3 ? rawLine.slice(3).trim() : rawLine.trim();
          const renameIdx = rawEntry.indexOf(' -> ');
          const fileEntry = renameIdx >= 0 ? rawEntry.slice(renameIdx + 4).trim() : rawEntry;
          if (fileEntry.length === 0) {
            continue;
          }
          dirtyFiles.push(fileEntry);
          if (statusPrefix === '??') {
            untrackedFiles.push(fileEntry);
          } else {
            trackedDirtyFiles.push(fileEntry);
          }
        }
      }
    }
  }

  let unmergedCommitCount = 0;
  let baseRefUsed: string | undefined;

  let repoRoot: string | undefined;
  try {
    repoRoot = await resolveVerifiedRepoRoot(params.workspaceRoot);
  } catch {
    repoRoot = undefined;
    uninspectable = true;
  }

  if (repoRoot) {
    let branchRef = params.branchName?.trim();
    if (!branchRef && canonicalWorktree) {
      try {
        const registered = await listWorktrees(repoRoot);
        for (const entry of registered) {
          const entryCanonical = await resolveCanonicalMaybeMissing(entry.worktreePath);
          if (entryCanonical === canonicalWorktree && entry.branch) {
            branchRef = entry.branch;
            break;
          }
        }
      } catch {
        uninspectable = true;
      }
    }

    if (branchRef) {
      try {
        const safeBranch = assertSafeGitRef(branchRef, 'branchName');
        const candidateBases: string[] = [];
        if (params.baseRef && params.baseRef.trim().length > 0) {
          candidateBases.push(assertSafeGitRef(params.baseRef, 'baseRef'));
        }
        if (!candidateBases.includes('HEAD')) {
          candidateBases.push('HEAD');
        }

        let resolvedAnyBase = false;
        for (const candidateBase of candidateBases) {
          const countRes = await runGit(repoRoot, [
            'rev-list',
            '--count',
            `${candidateBase}..${safeBranch}`
          ]);
          if (countRes.exitCode === 0) {
            const parsed = Number.parseInt(countRes.stdout.trim(), 10);
            if (Number.isFinite(parsed) && parsed >= 0) {
              unmergedCommitCount = parsed;
              baseRefUsed = candidateBase;
              resolvedAnyBase = true;
              break;
            }
          }
        }
        if (!resolvedAnyBase) {
          uninspectable = true;
        }
      } catch {
        uninspectable = true;
      }
    }
  }

  return {
    hasUncommittedChanges: dirtyFiles.length > 0 || uninspectable,
    dirtyFiles,
    trackedDirtyFiles,
    untrackedFiles,
    unmergedCommitCount,
    ...(uninspectable ? { uninspectable: true } : {}),
    ...(baseRefUsed !== undefined ? { baseRefUsed } : {})
  };
}

/**
 * Inspects a registered local project workspace directory on demand to determine
 * whether it is inside a Git repository, its active branch, local branches list,
 * and whether uncommitted changes exist. Never called unsolicited on cold start.
 */
export async function inspectGitRepository(
  workspaceRoot: string
): Promise<GitRepositoryInspection> {
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(workspaceRoot);
    const info = await stat(canonicalRoot);
    if (!info.isDirectory()) {
      return { isGitRepo: false, worktreeSupported: false, branches: [] };
    }
  } catch {
    return { isGitRepo: false, worktreeSupported: false, branches: [] };
  }

  const check = await runGit(canonicalRoot, ['rev-parse', '--is-inside-work-tree']);
  if (check.exitCode !== 0 || check.stdout.trim() !== 'true') {
    return { isGitRepo: false, worktreeSupported: false, branches: [] };
  }

  let worktreeSupported = false;
  const topLevelRes = await runGit(canonicalRoot, ['rev-parse', '--show-toplevel']);
  if (topLevelRes.exitCode === 0 && topLevelRes.stdout.trim().length > 0) {
    try {
      const gitTopLevel = await realpath(topLevelRes.stdout.trim());
      worktreeSupported = gitTopLevel === canonicalRoot;
    } catch {
      worktreeSupported = false;
    }
  }

  let currentBranch: string | undefined;
  const symRef = await runGit(canonicalRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (symRef.exitCode === 0 && symRef.stdout.trim().length > 0) {
    currentBranch = symRef.stdout.trim();
  } else {
    const revHead = await runGit(canonicalRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (revHead.exitCode === 0 && revHead.stdout.trim().length > 0 && revHead.stdout.trim() !== 'HEAD') {
      currentBranch = revHead.stdout.trim();
    } else {
      const shortSha = await runGit(canonicalRoot, ['rev-parse', '--short', 'HEAD']);
      if (shortSha.exitCode === 0 && shortSha.stdout.trim().length > 0) {
        currentBranch = shortSha.stdout.trim();
      }
    }
  }

  const refsRes = await runGit(canonicalRoot, [
    'for-each-ref',
    '--format=%(refname:short)',
    '--sort=-committerdate',
    'refs/heads/'
  ]);
  const rawBranches =
    refsRes.exitCode === 0
      ? refsRes.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
      : [];

  const branches: string[] = [];
  if (currentBranch) {
    branches.push(currentBranch);
  }
  for (const branch of rawBranches) {
    if (!branches.includes(branch)) {
      branches.push(branch);
    }
  }

  const statusRes = await runGit(canonicalRoot, ['status', '--porcelain']);
  const hasChanges = statusRes.exitCode === 0 && statusRes.stdout.trim().length > 0;

  return {
    isGitRepo: true,
    worktreeSupported,
    ...(currentBranch !== undefined ? { currentBranch } : {}),
    branches,
    hasChanges
  };
}
