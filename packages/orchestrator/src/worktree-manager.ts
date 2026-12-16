import { execFile } from 'node:child_process';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { sanitizeChildProcessEnv } from './workspace-inspector.js';

const execFileAsync = promisify(execFile);

export class WorktreeScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorktreeScopeError';
  }
}

export class WorktreeGitError extends Error {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;

  constructor(message: string, exitCode: number, stdout: string, stderr: string) {
    super(message);
    this.name = 'WorktreeGitError';
    this.exitCode = exitCode;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export interface GitWorktreeManagerOptions {
  /** Base directory under which managed agent worktrees are created. */
  worktreeBaseDir?: string;
}

export interface CreateWorktreeParams {
  projectId: string;
  workspaceRoot: string;
  alias: string;
  baseRef?: string;
  worktreeBaseDir?: string;
}

export interface WorktreeInfo {
  projectId: string;
  repoRoot: string;
  worktreePath: string;
  branchName: string;
  baseRef: string;
}

export interface GitWorktreeEntry {
  worktreePath: string;
  head?: string;
  branch?: string;
  detached: boolean;
  bare: boolean;
}

export interface MergePreviewParams {
  workspaceRoot: string;
  targetRef: string;
  sourceRef: string;
}

export interface MergeConflictPreview {
  hasConflicts: boolean;
  conflictingFiles: string[];
  mergedTreeOid?: string;
  rawOutput: string;
}

export interface RemoveWorktreeParams {
  workspaceRoot: string;
  worktreePath: string;
  branchName?: string;
  force?: boolean;
  deleteBranch?: boolean;
}

export interface InspectWorktreeSafetyParams {
  workspaceRoot: string;
  worktreePath: string;
  branchName?: string;
  baseRef?: string;
}

export interface WorktreeSafetyCheck {
  hasUncommittedChanges: boolean;
  /** Combined list of all modified/staged and untracked files in the worktree. */
  dirtyFiles: string[];
  /** Tracked modified/added/deleted/renamed files only. */
  trackedDirtyFiles: string[];
  /** Untracked files discovered via `git status --porcelain=v1 -uall`. */
  untrackedFiles: string[];
  unmergedCommitCount: number;
  /** True when the worktree or parent Git repository cannot be reliably inspected (treated as dirty/unsafe). */
  uninspectable?: boolean;
  baseRefUsed?: string;
}

interface GitCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const FORBIDDEN_GIT_PREFIXES = ['.git/hooks', '.git/config'];

function sanitizeProjectSlug(projectId: string): string {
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

function sanitizeAliasSlug(alias: string): string {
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

function assertSafeGitRef(ref: string, label: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith('-') || /[\s~^:?*[\]\\]/.test(trimmed) || trimmed.includes('..')) {
    throw new WorktreeScopeError(`Unsafe or invalid git ref for ${label}: "${ref}"`);
  }
  return trimmed;
}

async function resolveCanonicalMaybeMissing(targetPath: string): Promise<string> {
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

async function runGit(cwd: string, args: readonly string[]): Promise<GitCommandResult> {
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

function parsePorcelainWorktreeList(stdout: string): GitWorktreeEntry[] {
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

function parseModernMergeTreeOutput(stdout: string): {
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

function parseLegacyMergeTreeOutput(stdout: string): {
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

  private async resolveVerifiedRepoRoot(workspaceRoot: string): Promise<string> {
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

  async listWorktrees(workspaceRoot: string): Promise<GitWorktreeEntry[]> {
    const repoRoot = await this.resolveVerifiedRepoRoot(workspaceRoot);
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
    const repoRoot = await this.resolveVerifiedRepoRoot(params.workspaceRoot);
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
    const repoRoot = await this.resolveVerifiedRepoRoot(params.workspaceRoot);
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
      if (modernRes.exitCode === 1 && (parsed.mergedTreeOid || parsed.conflictingFiles.length > 0 || /CONFLICT/.test(modernRes.stdout))) {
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

  /**
   * Inspects a managed Git worktree before removal or switching back to `shared_tree`
   * to detect uncommitted tracked changes, untracked files (`-uall`), unmerged commits
   * ahead of the base ref, and uninspectable/missing-git directories (treated as dirty).
   */
  async inspectWorktreeSafety(params: InspectWorktreeSafetyParams): Promise<WorktreeSafetyCheck> {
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
      repoRoot = await this.resolveVerifiedRepoRoot(params.workspaceRoot);
    } catch {
      repoRoot = undefined;
      uninspectable = true;
    }

    if (repoRoot) {
      let branchRef = params.branchName?.trim();
      if (!branchRef && canonicalWorktree) {
        try {
          const registered = await this.listWorktrees(repoRoot);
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

  async removeWorktree(params: RemoveWorktreeParams): Promise<void> {
    const repoRoot = await this.resolveVerifiedRepoRoot(params.workspaceRoot);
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

export interface GitRepositoryInspection {
  isGitRepo: boolean;
  /** True iff `workspaceRoot` equals the Git repository top-level directory (`--show-toplevel`). */
  worktreeSupported?: boolean;
  currentBranch?: string;
  branches: string[];
  hasChanges?: boolean;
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
