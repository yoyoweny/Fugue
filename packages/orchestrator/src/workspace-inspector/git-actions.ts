import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiscardRpcResult
} from '@fugue/protocol';
import { assertPathInSandbox } from '@fugue/tools';
import { inspectWorkspaceGitDiff } from './git-diff.js';
import { runProcessWithCaps, toPosixRelative } from './process-runner.js';
import { GIT_COMMAND_TIMEOUT_MS } from './types.js';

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
