import type { ReasoningEffortLevel } from './models.js';
import type { ExecutionPermissionMode } from './tools.js';

export type AgentEngineType = 'native' | 'bridge:opencode' | 'bridge:codex';

export type WorkspaceIsolationMode = 'shared_tree' | 'git_worktree';

export type AgentLifecycleState = 'WAITING' | 'WORKING' | 'AWAITING_APPROVAL' | 'PAUSED';

export interface ProjectWorkspace {
  projectId: string;
  name: string;
  workspaceRoot: string;
  /** Optional latest persisted event sequence number for SSE cursor seeding on cold start. */
  lastEventSeq?: number;
  createdAt: number;
}

export interface AgentInstanceSummary {
  agentId: string;
  projectId: string;
  displayName: string;
  engineType: AgentEngineType;
  modelId: string;
  isolationMode: WorkspaceIsolationMode;
  /** Base Git branch associated with this agent when created inside a Git project. */
  baseBranch?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  /** Optional persisted per-agent reasoning effort preference. */
  reasoningEffort?: ReasoningEffortLevel;
  /** Optional persisted per-agent execution permission mode override. */
  permissionMode?: ExecutionPermissionMode;
  /** Optional epoch ms timestamp when the agent conversation was archived (undefined when active). */
  archivedAt?: number;
  lifecycleState: AgentLifecycleState;
  createdAt: number;
}

export interface CollabGroup {
  groupId: string;
  projectId: string;
  name: string;
  sharedGoal: string;
  leadAgentId?: string;
  status: 'active' | 'archived';
  createdAt: number;
}

/**
 * Intent-driven group membership with free-form natural-language role directives
 * (preserving full model adaptability without rigid role enums).
 */
export interface CollabGroupMember {
  groupId: string;
  agentId: string;
  memberAlias: string;
  roleDirective: string;
  focusScope?: string;
  joinedAt: number;
}

export type TaskStatus = 'pending' | 'ready' | 'in_progress' | 'completed' | 'blocked';

export interface BlackboardTask {
  taskId: string;
  groupId: string;
  title: string;
  briefContext: string;
  contractRefs: string[];
  acceptanceCriteria: string;
  status: TaskStatus;
  assigneeAgentId?: string;
  dependsOn: string[];
  deliverableSummary?: string;
  updatedAt: number;
}

export interface BoardMessage {
  msgSeq: number;
  groupId: string;
  authorAgentId?: string;
  mentions: string[];
  relatedTaskId?: string;
  content: string;
  createdAt: number;
}
