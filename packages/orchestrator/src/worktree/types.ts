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

export interface GitCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface GitRepositoryInspection {
  isGitRepo: boolean;
  /** True iff `workspaceRoot` equals the Git repository top-level directory (`--show-toplevel`). */
  worktreeSupported?: boolean;
  currentBranch?: string;
  branches: string[];
  hasChanges?: boolean;
}
