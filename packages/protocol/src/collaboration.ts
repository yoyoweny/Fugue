import type { ReasoningEffortLevel } from './models.js';
import type { ExecutionPermissionMode } from './tools.js';

export type AcpPresetId = 'claude-code' | 'codex' | 'gemini' | 'dsh' | 'opencode';

export type AgentEngineType =
  | 'native'
  | 'bridge:opencode'
  | 'bridge:codex'
  | 'acp:claude-code'
  | 'acp:codex'
  | 'acp:gemini'
  | 'acp:dsh'
  | 'acp:opencode'
  | `acp:custom:${string}`;

const BUILTIN_ACP_ENGINE_TYPES: ReadonlySet<string> = new Set([
  'acp:claude-code',
  'acp:codex',
  'acp:gemini',
  'acp:dsh',
  'acp:opencode'
]);

const LEGACY_BRIDGE_ENGINE_TYPES: ReadonlySet<string> = new Set([
  'bridge:opencode',
  'bridge:codex'
]);

const CUSTOM_ACP_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function isAcpEngineType(engineType: string): boolean {
  if (BUILTIN_ACP_ENGINE_TYPES.has(engineType)) {
    return true;
  }
  if (!engineType.startsWith('acp:custom:')) {
    return false;
  }
  const suffix = engineType.slice('acp:custom:'.length);
  return suffix.length > 0 && !suffix.includes('..') && CUSTOM_ACP_ID_RE.test(suffix);
}

export function isExternalEngineType(
  engineType: string
): engineType is Exclude<AgentEngineType, 'native'> {
  return LEGACY_BRIDGE_ENGINE_TYPES.has(engineType) || isAcpEngineType(engineType);
}

export function isValidAgentEngineType(engineType: string): engineType is AgentEngineType {
  return engineType === 'native' || isExternalEngineType(engineType);
}

/**
 * Declares whether an engine can execute bidirectional peer-agent MCP tools
 * (`fugue_list_peer_agents`, `fugue_read_peer_context`, `fugue_send_peer_message`)
 * or operates in honest read-only context injection mode (`context_only`).
 */
export type PeerCollabCapability = 'bidirectional' | 'context_only';

export type PeerHandoffDirection = 'outgoing' | 'incoming';

export type PeerHandoffStatus = 'pending' | 'replied' | 'failed';

export interface PeerHandoffMetadata {
  direction: PeerHandoffDirection;
  peerAgentId: string;
  peerDisplayName: string;
  peerEngineType: AgentEngineType;
  status: PeerHandoffStatus;
  summary?: string;
  targetRunId?: string;
}

export interface PeerOriginMetadata {
  senderAgentId: string;
  senderDisplayName: string;
  senderEngineType: AgentEngineType;
  senderProjectId?: string;
}

export interface ReferencedPeerSnapshot {
  agentId: string;
  displayName: string;
  engineType: AgentEngineType;
  projectId?: string;
  /** Optional human-readable workspace/project name (e.g. `"Standalone Chats"` or project title). */
  projectName?: string;
}

export function resolveEnginePeerCollabCapability(
  engineType: AgentEngineType,
  options?: { mcpSupported?: boolean }
): PeerCollabCapability {
  if (engineType === 'native') {
    return 'bidirectional';
  }
  if (isAcpEngineType(engineType)) {
    return options?.mcpSupported === false ? 'context_only' : 'bidirectional';
  }
  return 'context_only';
}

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
  /** Optional collaboration capability for this engine (`bidirectional` vs read-only `context_only`). */
  peerCollabCapability?: PeerCollabCapability;
  modelId: string;
  /** Optional logical provider account ID disambiguating colliding Direct API model IDs. */
  providerId?: string;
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
