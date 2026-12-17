export const MAX_CHECKPOINT_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_CHECKPOINT_FILES = 12_000;
export const GIT_CHECKPOINT_TIMEOUT_MS = 20_000;

export const EXCLUDED_DIR_NAMES = new Set<string>([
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

export const EXCLUDED_FILE_SUFFIXES = [
  '.sqlite',
  '.sqlite-wal',
  '.sqlite-shm',
  '.db',
  '.db-wal',
  '.db-shm'
];

export const SHADOW_INFO_EXCLUDE = [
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

export interface GitExecResult {
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
}
