import type { AcpRegistryMirrorId } from '../acp-lifecycle.js';
import type { SwarmSessionSnapshot } from '../swarm.js';
import type {
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  WorkspaceWritePolicy
} from '../tools.js';
import type { PersistedChatItem } from './session.js';

export interface PermissionsGetPolicyRpcResult {
  policy: ExecutionPermissionPolicy;
}

export interface PermissionsUpdatePolicyRpcParams {
  mode?: ExecutionPermissionMode;
  workspaceWritePolicy?: WorkspaceWritePolicy;
  allowSafeReadOnlyShell?: boolean;
  allowedCommandPrefixes?: string[];
  deniedCommandPatterns?: string[];
}

export interface PermissionsUpdatePolicyRpcResult {
  policy: ExecutionPermissionPolicy;
}

export const MIN_SWARM_MAX_WORKERS = 3;
export const MAX_SWARM_MAX_WORKERS = 8;
export const DEFAULT_SWARM_MAX_WORKERS = 5;

export function clampSwarmMaxWorkers(
  value: unknown,
  fallback = DEFAULT_SWARM_MAX_WORKERS
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(MAX_SWARM_MAX_WORKERS, Math.max(MIN_SWARM_MAX_WORKERS, Math.round(value)));
}

export type UpdateChannel = 'stable' | 'beta';

export interface GeneralUserPreferences {
  customInstructions: string;
  defaultExpandThinking: boolean;
  desktopNotifications: boolean;
  /** Maximum concurrent Swarm workers (clamped 3..8, default 5; spawned strictly on demand). */
  swarmMaxWorkers?: number;
  /** Auto-update release channel (`'stable'` by default; `'beta'` opts into prerelease builds). */
  updateChannel?: UpdateChannel;
  /** Enables anonymous usage & redacted crash diagnostics when a build-time overlay is attached. */
  anonymousDiagnosticsEnabled?: boolean;
  /** When true (after explicit user consent), probes installed local ACP CLIs on boot (default: false). */
  autoProbeLocalAcpOnBoot?: boolean;
  /** When true, shares session state and recent history across engine switches (default: true). */
  shareCrossEngineMemory?: boolean;
  /** When true, allows peer agents (Native and MCP-capable ACP) to message each other (default: true). */
  allowPeerAgentCollaboration?: boolean;
  /** Preferred npm registry mirror for Fugue-managed ACP CLI installs & updates (`'official'` or `'npmmirror'`). */
  acpRegistryMirror?: AcpRegistryMirrorId;
}

export const DEFAULT_GENERAL_USER_PREFERENCES: Readonly<GeneralUserPreferences> = {
  customInstructions: '',
  defaultExpandThinking: false,
  desktopNotifications: true
};

export interface DiagnosticsExportBundleRpcParams {
  runtime?: 'desktop' | 'daemon' | 'mobile' | 'unknown';
  note?: string;
  clientEvents?: Array<{
    kind: 'event' | 'metric';
    name: string;
    ts: number;
    value?: number;
    props?: Record<string, string | number | boolean>;
  }>;
  clientErrors?: Array<{
    ts: number;
    name: string;
    code?: string;
    stage?: string;
    message: string;
    fingerprint: string;
    stackFrames?: string[];
    props?: Record<string, string | number | boolean>;
  }>;
}

export interface DiagnosticsExportBundleRpcResult {
  bundle: {
    schemaVersion: 1;
    generatedAt: string;
    appVersion: string;
    runtime: 'desktop' | 'daemon' | 'mobile' | 'unknown';
    platform: string;
    arch: string;
    activeProviderCategories: string[];
    activeAcpCategories: string[];
    featureFlags?: Record<string, string | number | boolean>;
    recentEvents: Array<{
      kind: 'event' | 'metric';
      name: string;
      ts: number;
      value?: number;
      props?: Record<string, string | number | boolean>;
    }>;
    recentErrors: Array<{
      ts: number;
      name: string;
      code?: string;
      stage?: string;
      message: string;
      fingerprint: string;
      stackFrames?: string[];
      props?: Record<string, string | number | boolean>;
    }>;
    note?: string;
  };
  json: string;
  summary: string;
  externalObserverAttached: boolean;
  anonymousDiagnosticsEnabled: boolean;
}

export interface PreferencesGetRpcResult {
  preferences: GeneralUserPreferences;
}

export type PreferencesUpdateRpcParams = Partial<GeneralUserPreferences>;

export interface PreferencesUpdateRpcResult {
  preferences: GeneralUserPreferences;
}

export type McpServerTransport = 'stdio' | 'http';

export interface McpServerConfigItem {
  id: string;
  name: string;
  transport: McpServerTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
}

export interface McpServerRuntimeStatus {
  id: string;
  connected: boolean;
  toolCount: number;
  toolNames: string[];
  lastError?: string;
}

export interface McpListServersRpcResult {
  servers: McpServerConfigItem[];
  statuses: McpServerRuntimeStatus[];
}

export interface McpUpsertServerRpcParams {
  id?: string;
  name: string;
  transport: McpServerTransport;
  enabled?: boolean;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
}

export interface McpUpsertServerRpcResult {
  server: McpServerConfigItem;
  status?: McpServerRuntimeStatus;
}

export interface McpRemoveServerRpcParams {
  id: string;
}

export interface McpRemoveServerRpcResult {
  ok: boolean;
  id: string;
}

export interface McpTestServerRpcParams {
  id?: string;
  server?: McpUpsertServerRpcParams;
}

export interface McpTestServerRpcResult {
  ok: boolean;
  status: McpServerRuntimeStatus;
}

export interface WorkspaceTreeEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  children?: WorkspaceTreeEntry[];
}

export interface WorkspaceListTreeRpcParams {
  projectId: string;
  agentId?: string;
  subPath?: string;
  depth?: number;
}

export interface WorkspaceListTreeRpcResult {
  rootPath: string;
  entries: WorkspaceTreeEntry[];
}

export interface WorkspaceReadFileRpcParams {
  projectId: string;
  agentId?: string;
  path: string;
  maxBytes?: number;
}

export interface WorkspaceReadFileRpcResult {
  path: string;
  content: string;
  lineCount: number;
  truncated: boolean;
  binary: boolean;
}

export type WorkspaceGitFileStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked';

export interface WorkspaceGitFileChange {
  path: string;
  status: WorkspaceGitFileStatus;
  staged: boolean;
  additions: number;
  deletions: number;
  diff: string;
}

export interface WorkspaceGitDiffRpcParams {
  projectId: string;
  agentId?: string;
}

export interface WorkspaceGitDiffRpcResult {
  isGitRepo: boolean;
  branch?: string;
  files: WorkspaceGitFileChange[];
}

export interface WorkspaceGitDiscardRpcParams {
  projectId: string;
  agentId?: string;
  /** Relative file paths within the workspace/worktree to discard. */
  paths?: string[];
  /** Optional single relative path shorthand for discarding one changed/untracked file. */
  filePath?: string;
}

export interface WorkspaceGitDiscardRpcResult {
  ok: boolean;
  discardedPaths: string[];
  detail?: string;
}

export interface WorkspaceRevertDiffHunkInput {
  header?: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
}

export interface WorkspaceRevertDiffHunkRpcParams {
  projectId: string;
  agentId?: string;
  /** Relative file path within the workspace/worktree sandbox. */
  filePath: string;
  /** Single unified-diff hunk to deterministically revert (new -> old). */
  hunk?: WorkspaceRevertDiffHunkInput;
  /** Optional short-lived undo token returned by a prior revert to restore the snapshot. */
  undoToken?: string;
  /** Optional explicit pre-revert snapshot text for stateless undo restoration. */
  restoreText?: string;
}

export interface WorkspaceRevertDiffHunkRpcResult {
  ok: boolean;
  filePath: string;
  undoToken?: string;
  undoText?: string;
  appliedStartLine?: number;
  error?: string;
}

export interface WorkspaceGitCommitRpcParams {
  projectId: string;
  agentId?: string;
  message: string;
  /** Optional subset of relative paths to stage & commit; commits all current changes when omitted/empty. */
  paths?: string[];
}

export interface WorkspaceGitCommitRpcResult {
  ok: boolean;
  commitHash?: string;
  branch?: string;
  summary?: string;
  detail?: string;
}

export interface WorkspaceGitGenerateCommitMessageRpcParams {
  projectId: string;
  agentId?: string;
  /** Optional subset of relative paths to summarize; defaults to all current diff hunks. */
  paths?: string[];
  /** Optional model ID override for AI commit message generation. */
  modelId?: string;
}

export interface WorkspaceGitGenerateCommitMessageRpcResult {
  message: string;
  modelId?: string;
  source: 'llm' | 'heuristic';
}

export interface WorkspaceRunCommandRpcParams {
  projectId: string;
  agentId?: string;
  command: string;
  timeoutMs?: number;
}

export interface WorkspaceRunCommandRpcResult {
  cwd: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface SwarmGetSessionRpcParams {
  projectId: string;
  agentId: string;
}

export interface SwarmGetSessionRpcResult {
  swarm: SwarmSessionSnapshot | null;
}

export interface SwarmStopAllRpcParams {
  projectId: string;
  coordinatorAgentId: string;
}

export interface SwarmStopAllRpcResult {
  ok: boolean;
  swarm: SwarmSessionSnapshot | null;
}

export interface SwarmGetWorkerMessagesRpcParams {
  projectId: string;
  workerAgentId: string;
  limit?: number;
}

export interface SwarmGetWorkerMessagesRpcResult {
  workerAgentId: string;
  messages: PersistedChatItem[];
}

export interface SystemStorageStatsRpcResult {
  dbBytes: number;
  walBytes: number;
  freelistBytes: number;
  artifactsBytes: number;
  logsBytes: number;
  totalReclaimableBytes: number;
  totalBytes: number;
  autoVacuumMode: 'NONE' | 'FULL' | 'INCREMENTAL';
  dataDirPath?: string;
}

export interface SystemClearCachesRpcResult {
  ok: boolean;
  freedBytes: number;
  reclaimedArtifactsCount: number;
  reclaimedLogFilesCount: number;
  stats: SystemStorageStatsRpcResult;
}
