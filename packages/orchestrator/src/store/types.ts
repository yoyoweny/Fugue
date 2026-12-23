import type {
  AcpAgentCapabilities,
  AcpSessionConfigOption,
  AgentEngineType,
  AgentInstanceSummary,
  CanonicalMessage,
  CollabGroup,
  CollabGroupMember,
  EngineHandleTransportKind,
  MessageOriginEngineType,
  MessageRole,
  ProviderFamily,
  TaskStatus
} from '@fugue/protocol';

export type SqlRow = Record<string, unknown>;

export const DIRECTORY_SCOPE_RULE_PREFIX = 'dir_scope:';

export interface OrchestratorStoreOptions {
  /** SQLite database file path or ':memory:' for in-memory storage. */
  dbPath: string;
}

export interface AgentActiveGroupMembership {
  group: CollabGroup;
  member: CollabGroupMember;
}

export interface TaskUpdatePatch {
  title?: string;
  briefContext?: string;
  contractRefs?: string[];
  acceptanceCriteria?: string;
  status?: TaskStatus;
  assigneeAgentId?: string | null;
  dependsOn?: string[];
  deliverableSummary?: string;
  updatedAt: number;
}

export interface StoredSessionMessage {
  projectId: string;
  agentId: string;
  runId?: string;
  modelId?: string;
  originEngineType?: MessageOriginEngineType;
  message: CanonicalMessage;
}

export interface InterruptedAgentClaim {
  agent: AgentInstanceSummary;
  previousLifecycleState: 'WORKING' | 'AWAITING_APPROVAL';
  latestMessageCreatedAt?: number;
}

export interface InterruptedHistoryHealSummary {
  healedAgents: number;
  repairedToolCalls: number;
}

export interface StoredMessageCheckpoint {
  projectId: string;
  agentId: string;
  messageId: string;
  workspaceRoot: string;
  treeHash: string;
  fileCount: number;
  createdAt: number;
}

export interface CachedSessionMessageRow {
  messageId: string;
  runId: string | null;
  modelId: string | null;
  originProvider: ProviderFamily | null;
  originEngineType: MessageOriginEngineType | null;
  handoffSummaryJson: string | null;
  peerOriginJson: string | null;
  referencedPeersJson: string | null;
  role: MessageRole;
  turnIndex: number;
  blocksJson: string;
  createdAt: number;
  msgRef?: CanonicalMessage;
}

export interface AgentSessionMessageCache {
  bySeq: Map<number, CachedSessionMessageRow>;
  byId: Map<string, CachedSessionMessageRow>;
}

export interface StoredSessionEngineHandle {
  agentId: string;
  engineType: AgentEngineType;
  transportKind: EngineHandleTransportKind;
  acpSessionId?: string;
  cwd: string;
  lastSyncedTurn: number;
  lastInjectedCloudSeq: number;
  currentModelId?: string;
  currentModeId?: string;
  configOptions?: AcpSessionConfigOption[];
  capabilities?: AcpAgentCapabilities;
  updatedAt: number;
}

export interface UpsertSessionEngineHandleInput {
  agentId: string;
  engineType: AgentEngineType;
  transportKind?: EngineHandleTransportKind;
  acpSessionId?: string | null;
  cwd: string;
  lastSyncedTurn?: number;
  lastInjectedCloudSeq?: number;
  currentModelId?: string | null;
  currentModeId?: string | null;
  configOptions?: AcpSessionConfigOption[] | null;
  capabilities?: AcpAgentCapabilities | null;
  updatedAt?: number;
}
