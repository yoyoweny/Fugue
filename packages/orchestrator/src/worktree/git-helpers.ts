import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { sanitizeChildProcessEnv } from '../workspace-inspector/process-runner.js';
import {
  WorktreeScopeError,
  type GitCommandResult,
  type GitWorktreeEntry
} from './types.js';

const execFileAsync = promisify(execFile);

const FORBIDDEN_GIT_PREFIXES = ['.git/hooks', '.git/config'];

export function sanitizeProjectSlug(projectId: string): string {
  const withoutPrefix = projectId.trim().replace(/^proj[_-]/i, '');
  const slug = withoutPrefix
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 16);
  if (!slug) {
    throw new WorktreeScopeError(`Invalid projectId for worktree branch naming: "${projectId}"`);
  }
  return slug;
}

export function sanitizeAliasSlug(alias: string): string {
  const slug = alias
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/\.\.+/g, '-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/\.lock$/i, '')
    .slice(0, 48);
  if (!slug || !/^[a-z0-9][a-z0-9._-]*$/.test(slug)) {
    throw new WorktreeScopeError(`Invalid alias for worktree branch naming: "${alias}"`);
  }
  return slug;
}

export function buildWorktreeBranchName(projectId: string, alias: string): string {
  const projShort = sanitizeProjectSlug(projectId);
  const aliasSlug = sanitizeAliasSlug(alias);
  return `ca/${projShort}/${aliasSlug}`;
}

export function assertSafeGitRef(ref: string, label: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith('-') || /[\s~^:?*[\]\\]/.test(trimmed) || trimmed.includes('..')) {
    throw new WorktreeScopeError(`Unsafe or invalid git ref for ${label}: "${ref}"`);
  }
  return trimmed;
}

export async function resolveCanonicalMaybeMissing(targetPath: string): Promise<string> {
  const absTarget = resolve(targetPath);
  try {
    return await realpath(absTarget);
  } catch {
    // Walk upwards until an existing ancestor is found, then re-append tail segments.
    const pendingSegments: string[] = [];
    let cursor = absTarget;
    while (true) {
      const parent = dirname(cursor);
      if (parent === cursor) {
        return absTarget;
      }
      pendingSegments.unshift(cursor.slice(parent.length).replace(/^[/\\]+/, ''));
      cursor = parent;
      try {
        const realAncestor = await realpath(cursor);
        return join(realAncestor, ...pendingSegments);
      } catch {
        // Continue walking up.
      }
    }
  }
}

/**
 * Symlink-safe canonical sandbox check ensuring targetPath remains inside
 * workspaceRoot and never touches execution-escape paths such as .git/hooks
 * or .git/config.
 */
export async function assertWithinWorkspaceSandbox(
  workspaceRoot: string,
  targetPath: string
): Promise<string> {
  const realRoot = await realpath(workspaceRoot);
  const resolvedCandidate = resolve(realRoot, targetPath);
  const realTarget = await resolveCanonicalMaybeMissing(resolvedCandidate);

  const rel = relative(realRoot, realTarget);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new WorktreeScopeError(
      `Sandbox violation: path "${targetPath}" resolves outside workspace "${realRoot}".`
    );
  }

  const normalizedPosixRel = rel.split(sep).join('/');
  for (const forbidden of FORBIDDEN_GIT_PREFIXES) {
    if (normalizedPosixRel === forbidden || normalizedPosixRel.startsWith(`${forbidden}/`)) {
      throw new WorktreeScopeError(
        `Sandbox violation: access to protected git path "${normalizedPosixRel}" is forbidden.`
      );
    }
  }

  return realTarget;
}

export async function runGit(cwd: string, args: readonly string[]): Promise<GitCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...sanitizeChildProcessEnv(process.env),
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C'
      }
    });
    return { exitCode: 0, stdout, stderr };
  } catch (err: unknown) {
    const execErr = err as {
      code?: number | string;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    const exitCode = typeof execErr.code === 'number' ? execErr.code : 1;
    const stdout =
      typeof execErr.stdout === 'string'
        ? execErr.stdout
        : execErr.stdout
          ? execErr.stdout.toString('utf8')
          : '';
    const stderr =
      typeof execErr.stderr === 'string'
        ? execErr.stderr
        : execErr.stderr
          ? execErr.stderr.toString('utf8')
          : (execErr.message ?? 'git execution failed');
    return { exitCode, stdout, stderr };
  }
}

export async function resolveVerifiedRepoRoot(workspaceRoot: string): Promise<string> {
  if (!workspaceRoot.trim()) {
    throw new WorktreeScopeError('workspaceRoot must be non-empty.');
  }

  const canonicalWorkspace = await realpath(workspaceRoot);
  const info = await stat(canonicalWorkspace);
  if (!info.isDirectory()) {
    throw new WorktreeScopeError(`workspaceRoot is not a directory: ${canonicalWorkspace}`);
  }

  const revParse = await runGit(canonicalWorkspace, ['rev-parse', '--show-toplevel']);
  if (revParse.exitCode !== 0) {
    throw new WorktreeScopeError(
      `workspaceRoot is not a Git repository: ${canonicalWorkspace} (${revParse.stderr.trim()})`
    );
  }

  const gitTopLevel = await realpath(revParse.stdout.trim());
  if (gitTopLevel !== canonicalWorkspace) {
    throw new WorktreeScopeError(
      `Project scope mismatch: workspaceRoot "${canonicalWorkspace}" does not match git repository root "${gitTopLevel}".`
    );
  }

  return canonicalWorkspace;
}

export function parsePorcelainWorktreeList(stdout: string): GitWorktreeEntry[] {
  const entries: GitWorktreeEntry[] = [];
  let current: GitWorktreeEntry | undefined;

  const flush = (): void => {
    if (current) {
      entries.push(current);
      current = undefined;
    }
  };

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      current = {
        worktreePath: line.slice('worktree '.length).trim(),
        detached: false,
        bare: false
      };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim();
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
    } else if (current && line === 'detached') {
      current.detached = true;
    } else if (current && line === 'bare') {
      current.bare = true;
    }
  }
  flush();
  return entries;
}

export function parseModernMergeTreeOutput(stdout: string): {
  mergedTreeOid?: string;
  conflictingFiles: string[];
} {
  const lines = stdout.split(/\r?\n/);
  const firstLine = lines[0]?.trim() ?? '';
  const mergedTreeOid = /^[0-9a-f]{40,64}$/.test(firstLine) ? firstLine : undefined;

  const files = new Set<string>();
  const stageEntryRegex = /^[0-7]{6}\s+[0-9a-f]{40,64}\s+[123]\t(.+)$/;
  const conflictNoticeRegex = /^CONFLICT \([^)]+\):.*\bin (.+)$/;

  for (const line of lines) {
    const stageMatch = stageEntryRegex.exec(line);
    if (stageMatch && stageMatch[1]) {
      files.add(stageMatch[1].trim());
      continue;
    }
    const noticeMatch = conflictNoticeRegex.exec(line);
    if (noticeMatch && noticeMatch[1]) {
      files.add(noticeMatch[1].trim());
    }
  }

  return {
    ...(mergedTreeOid !== undefined ? { mergedTreeOid } : {}),
    conflictingFiles: [...files].sort()
  };
}

export function parseLegacyMergeTreeOutput(stdout: string): {
  hasConflicts: boolean;
  conflictingFiles: string[];
} {
  const files = new Set<string>();
  const lines = stdout.split(/\r?\n/);
  let currentCandidateFile: string | undefined;
  let inBothBlock = false;
  let sawConflictMarker = false;

  for (const line of lines) {
    if (line === 'changed in both' || line === 'added in both') {
      inBothBlock = true;
      currentCandidateFile = undefined;
      continue;
    }

    if (/^[ +]?<{7}(?:\s|$)/.test(line)) {
      sawConflictMarker = true;
      if (currentCandidateFile) {
        files.add(currentCandidateFile);
      }
      continue;
    }

    if (inBothBlock) {
      const fileMatch = /^\s+(?:base|our|their|result)\s+[0-7]{6}\s+[0-9a-f]{40,64}\s+(.+)$/.exec(
        line
      );
      if (fileMatch && fileMatch[1]) {
        currentCandidateFile = fileMatch[1].trim();
        continue;
      }
      if (
        line.length > 0 &&
        !line.startsWith(' ') &&
        !line.startsWith('@') &&
        !line.startsWith('+') &&
        !line.startsWith('-')
      ) {
        inBothBlock = false;
        currentCandidateFile = undefined;
      }
    }
  }

  return {
    hasConflicts: sawConflictMarker || files.size > 0,
    conflictingFiles: [...files].sort()
  };
}
