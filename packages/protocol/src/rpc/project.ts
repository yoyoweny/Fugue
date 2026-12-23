import type { AgentEngineType, WorkspaceIsolationMode } from '../collaboration.js';
import type { ReasoningEffortLevel } from '../models.js';
import type { ExecutionPermissionMode } from '../tools.js';

export interface ProjectInspectGitRpcParams {
  projectId: string;
}

export interface ProjectInspectGitRpcResult {
  projectId: string;
  isGitRepo: boolean;
  /** True iff `workspaceRoot` is the repository top-level root where managed Git worktrees are supported. */
  worktreeSupported?: boolean;
  currentBranch?: string;
  branches: string[];
  hasChanges?: boolean;
}

export type WorktreeDeleteAction = 'prompt' | 'keep' | 'discard';

export interface ProjectDeleteRpcParams {
  projectId: string;
  /** How to handle dirty or unmerged managed Git worktrees belonging to agents in this project. */
  worktreeAction?: WorktreeDeleteAction;
}

export interface ProjectDeleteRpcResult {
  ok: boolean;
  projectId: string;
}

export interface AgentInspectDeleteSafetyRpcParams {
  agentId: string;
  projectId?: string;
}

export interface AgentInspectDeleteSafetyRpcResult {
  agentId: string;
  hasWorktree: boolean;
  safeToDelete: boolean;
  dirtyFiles: string[];
  untrackedFiles: string[];
  unmergedCommitCount: number;
  uninspectable?: boolean;
  worktreePath?: string;
  branchName?: string;
}

export interface ProjectInspectDeleteSafetyRpcParams {
  projectId: string;
}

export interface ProjectInspectDeleteSafetyRpcResult {
  projectId: string;
  safeToDelete: boolean;
  unsafeAgents: AgentInspectDeleteSafetyRpcResult[];
}

export interface ProjectRenameRpcParams {
  projectId: string;
  name: string;
}

export interface ProjectRenameRpcResult {
  projectId: string;
  name: string;
  workspaceRoot: string;
  createdAt: number;
}

export interface AgentCreateRpcParams {
  projectId: string;
  displayName: string;
  engineType: AgentEngineType;
  modelId: string;
  providerId?: string;
  isolationMode: WorkspaceIsolationMode;
  baseBranch?: string;
  worktreeBranch?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface AgentUpdateConfigRpcParams {
  agentId: string;
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  providerId?: string;
  isolationMode?: WorkspaceIsolationMode;
  /** When true, allows removing a git_worktree with uncommitted changes or unmerged commits when switching back to shared_tree. */
  forceWorktreeRemoval?: boolean;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  /** Optional persisted ACP session config option overrides (`configId -> value`). */
  acpConfigOptions?: Record<string, string>;
  /** Archive (`true`) or unarchive (`false`) the conversation. */
  archived?: boolean;
}

export interface AgentDeleteRpcParams {
  agentId: string;
  /** How to handle dirty or unmerged managed Git worktrees (`'prompt'` blocks and reports unsafe status by default). */
  worktreeAction?: WorktreeDeleteAction;
}

export interface AgentDeleteRpcResult {
  ok: boolean;
  agentId: string;
}

export interface AgentForkRpcParams {
  agentId: string;
  /** Optional message ID (canonical `session_messages.message_id` or live `stream-<agentId>-<runId>-<turn>`) to clone up to and including; clones full history when omitted. */
  upToMessageId?: string;
  /** Optional last canonical message ID for merged multi-turn assistant bubbles (takes precedence when `upToMessageId` targets an earlier chunk). */
  lastMessageId?: string;
  /** Optional run ID boundary to resolve merged assistant turn groups deterministically. */
  runId?: string;
  /** Optional workspace isolation override for the forked agent. */
  isolationMode?: WorkspaceIsolationMode;
  displayName?: string;
}

export interface CollabListBoardMessagesRpcParams {
  groupId: string;
  afterSeq?: number;
  limit?: number;
}
