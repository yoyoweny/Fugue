export {
  assertWithinWorkspaceSandbox,
  buildWorktreeBranchName
} from './git-helpers.js';
export { inspectGitRepository } from './safety-check.js';
export {
  WorktreeGitError,
  WorktreeScopeError,
  type CreateWorktreeParams,
  type GitRepositoryInspection,
  type GitWorktreeEntry,
  type GitWorktreeManagerOptions,
  type InspectWorktreeSafetyParams,
  type MergeConflictPreview,
  type MergePreviewParams,
  type RemoveWorktreeParams,
  type WorktreeInfo,
  type WorktreeSafetyCheck
} from './types.js';
export { GitWorktreeManager } from './worktree-manager.js';
