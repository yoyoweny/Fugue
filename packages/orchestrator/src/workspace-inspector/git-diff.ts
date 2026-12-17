import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  WorkspaceGitDiffRpcResult,
  WorkspaceGitFileChange,
  WorkspaceGitFileStatus
} from '@fugue/protocol';
import { runProcessWithCaps, toPosixRelative } from './process-runner.js';
import { readWorkspaceFile } from './tree-reader.js';
import {
  GIT_COMMAND_TIMEOUT_MS,
  MAX_GIT_DIFF_BYTES_PER_FILE,
  MAX_GIT_DIFF_FILES,
  MAX_UNTRACKED_PREVIEW_BYTES,
  type BufferedCommandResult
} from './types.js';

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
          const diff =
            [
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
