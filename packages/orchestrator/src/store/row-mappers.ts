import {
  createEventEnvelope,
  isValidAgentEngineType,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  resolveEnginePeerCollabCapability,
  type AgentEngineType,
  type AgentEventPayload,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type BlackboardTask,
  type BoardMessage,
  type CollabGroup,
  type CollabGroupMember,
  type ContentBlock,
  type EventEnvelope,
  type MessageOriginEngineType,
  type MessageRole,
  type PeerOriginMetadata,
  type PersistedHandoffSummary,
  type ProjectWorkspace,
  type ProviderFamily,
  type ReferencedPeerSnapshot,
  type SwarmBoardEntry,
  type SwarmSessionSnapshot,
  type SwarmWorkerStatus,
  type TaskStatus,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import { asNumber, asOptionalString, asString, parseStringArray } from './db-connection.js';
import type { SqlRow, StoredSessionMessage } from './types.js';

const VALID_ISOLATION_MODES = new Set<WorkspaceIsolationMode>(['shared_tree', 'git_worktree']);
const VALID_LIFECYCLE_STATES = new Set<AgentLifecycleState>([
  'WAITING',
  'WORKING',
  'AWAITING_APPROVAL',
  'PAUSED'
]);
const VALID_GROUP_STATUSES = new Set<'active' | 'archived'>(['active', 'archived']);
const VALID_TASK_STATUSES = new Set<TaskStatus>([
  'pending',
  'ready',
  'in_progress',
  'completed',
  'blocked'
]);
const VALID_MESSAGE_ROLES = new Set<MessageRole>(['system', 'user', 'assistant', 'tool']);
export const VALID_PROVIDER_FAMILIES = new Set<ProviderFamily>([
  'openai-compat',
  'anthropic',
  'gemini'
]);
const VALID_SWARM_STATUSES = new Set<SwarmSessionSnapshot['status']>([
  'active',
  'completed',
  'stopped'
]);

export function inferRunIdFromMessageId(messageId: string): string | undefined {
  const match = /^(.+?)_msg_(?:user|assistant|tool)_/.exec(messageId);
  return match?.[1];
}

export function toProjectWorkspace(row: SqlRow): ProjectWorkspace {
  const lastEventSeq =
    row.last_event_seq !== undefined && row.last_event_seq !== null
      ? asNumber(row.last_event_seq, 'last_event_seq')
      : 0;
  return {
    projectId: asString(row.project_id, 'project_id'),
    name: asString(row.name, 'name'),
    workspaceRoot: asString(row.workspace_root, 'workspace_root'),
    lastEventSeq,
    createdAt: asNumber(row.created_at, 'created_at')
  };
}

export function toAgentInstanceSummary(row: SqlRow): AgentInstanceSummary {
  const rawEngineType = asString(row.engine_type, 'engine_type');
  const rawIsolationMode = asString(row.isolation_mode, 'isolation_mode') as WorkspaceIsolationMode;
  const rawLifecycleState = asString(row.lifecycle_state, 'lifecycle_state') as AgentLifecycleState;

  // Gracefully degrade unknown future enum values (forward/downgrade compatibility).
  const engineType: AgentEngineType = isValidAgentEngineType(rawEngineType)
    ? (rawEngineType as AgentEngineType)
    : 'native';
  const isolationMode: WorkspaceIsolationMode = VALID_ISOLATION_MODES.has(rawIsolationMode)
    ? rawIsolationMode
    : 'shared_tree';
  const lifecycleState: AgentLifecycleState = VALID_LIFECYCLE_STATES.has(rawLifecycleState)
    ? rawLifecycleState
    : 'WAITING';

  const providerId = asOptionalString(row.provider_id);
  const baseBranch = asOptionalString(row.base_branch);
  const worktreePath = asOptionalString(row.worktree_path);
  const worktreeBranch = asOptionalString(row.worktree_branch);
  const reasoningEffort = normalizeReasoningEffort(asOptionalString(row.reasoning_effort));
  const permissionMode = normalizeExecutionPermissionMode(asOptionalString(row.permission_mode));
  const archivedAt =
    row.archived_at !== null && row.archived_at !== undefined
      ? asNumber(row.archived_at, 'archived_at')
      : undefined;

  const summary: AgentInstanceSummary = {
    agentId: asString(row.agent_id, 'agent_id'),
    projectId: asString(row.project_id, 'project_id'),
    displayName: asString(row.display_name, 'display_name'),
    engineType,
    peerCollabCapability: resolveEnginePeerCollabCapability(engineType),
    modelId: asString(row.model_id, 'model_id'),
    isolationMode,
    lifecycleState,
    createdAt: asNumber(row.created_at, 'created_at')
  };
  if (providerId !== undefined) summary.providerId = providerId;
  if (baseBranch !== undefined) summary.baseBranch = baseBranch;
  if (worktreePath !== undefined) summary.worktreePath = worktreePath;
  if (worktreeBranch !== undefined) summary.worktreeBranch = worktreeBranch;
  if (reasoningEffort !== undefined) summary.reasoningEffort = reasoningEffort;
  if (permissionMode !== undefined) summary.permissionMode = permissionMode;
  if (archivedAt !== undefined) summary.archivedAt = archivedAt;
  return summary;
}

export function toCollabGroup(row: SqlRow): CollabGroup {
  const rawStatus = asString(row.status, 'status') as 'active' | 'archived';
  const status: 'active' | 'archived' = VALID_GROUP_STATUSES.has(rawStatus) ? rawStatus : 'active';
  const leadAgentId = asOptionalString(row.lead_agent_id);
  const group: CollabGroup = {
    groupId: asString(row.group_id, 'group_id'),
    projectId: asString(row.project_id, 'project_id'),
    name: asString(row.name, 'name'),
    sharedGoal: asString(row.shared_goal, 'shared_goal'),
    status,
    createdAt: asNumber(row.created_at, 'created_at')
  };
  if (leadAgentId !== undefined) group.leadAgentId = leadAgentId;
  return group;
}

export function toCollabGroupMember(row: SqlRow): CollabGroupMember {
  const focusScope = asOptionalString(row.focus_scope);
  const member: CollabGroupMember = {
    groupId: asString(row.group_id, 'group_id'),
    agentId: asString(row.agent_id, 'agent_id'),
    memberAlias: asString(row.member_alias, 'member_alias'),
    roleDirective: asString(row.role_directive, 'role_directive'),
    joinedAt: asNumber(row.joined_at, 'joined_at')
  };
  if (focusScope !== undefined) member.focusScope = focusScope;
  return member;
}

export function toBlackboardTask(row: SqlRow): BlackboardTask {
  const rawStatus = asString(row.status, 'status') as TaskStatus;
  const status: TaskStatus = VALID_TASK_STATUSES.has(rawStatus) ? rawStatus : 'pending';
  const assigneeAgentId = asOptionalString(row.assignee_agent_id);
  const deliverableSummary = asOptionalString(row.deliverable_summary);

  const task: BlackboardTask = {
    taskId: asString(row.task_id, 'task_id'),
    groupId: asString(row.group_id, 'group_id'),
    title: asString(row.title, 'title'),
    briefContext: asString(row.brief_context, 'brief_context'),
    contractRefs: parseStringArray(row.contract_refs_json, 'contract_refs_json'),
    acceptanceCriteria: asString(row.acceptance_criteria, 'acceptance_criteria'),
    status,
    dependsOn: parseStringArray(row.depends_on_json, 'depends_on_json'),
    updatedAt: asNumber(row.updated_at, 'updated_at')
  };
  if (assigneeAgentId !== undefined) task.assigneeAgentId = assigneeAgentId;
  if (deliverableSummary !== undefined) task.deliverableSummary = deliverableSummary;
  return task;
}

export function toBoardMessage(row: SqlRow): BoardMessage {
  const authorAgentId = asOptionalString(row.author_agent_id);
  const relatedTaskId = asOptionalString(row.related_task_id);
  const message: BoardMessage = {
    msgSeq: asNumber(row.msg_seq, 'msg_seq'),
    groupId: asString(row.group_id, 'group_id'),
    mentions: parseStringArray(row.mentions_json, 'mentions_json'),
    content: asString(row.content, 'content'),
    createdAt: asNumber(row.created_at, 'created_at')
  };
  if (authorAgentId !== undefined) message.authorAgentId = authorAgentId;
  if (relatedTaskId !== undefined) message.relatedTaskId = relatedTaskId;
  return message;
}

export function toEventEnvelope(row: SqlRow): EventEnvelope {
  const payload = JSON.parse(asString(row.payload_json, 'payload_json')) as AgentEventPayload;
  const groupId = asOptionalString(row.group_id);
  return createEventEnvelope({
    projectId: asString(row.project_id, 'project_id'),
    agentId: asString(row.agent_id, 'agent_id'),
    groupId,
    runId: asString(row.run_id, 'run_id'),
    seq: asNumber(row.seq, 'seq'),
    timestamp: asNumber(row.created_at, 'created_at'),
    payload
  });
}

export function normalizeStoredOriginEngineType(
  raw: string | undefined
): MessageOriginEngineType | undefined {
  if (!raw) {
    return undefined;
  }
  if (raw === 'direct' || isValidAgentEngineType(raw)) {
    return raw;
  }
  return undefined;
}

export function toStoredSessionMessage(row: SqlRow): StoredSessionMessage {
  const rawRole = asString(row.role, 'role') as MessageRole;
  const role: MessageRole = VALID_MESSAGE_ROLES.has(rawRole) ? rawRole : 'assistant';
  const blocks = JSON.parse(asString(row.blocks_json, 'blocks_json')) as ContentBlock[];
  const runId = asOptionalString(row.run_id);
  const modelId = asOptionalString(row.model_id);
  const rawOriginProvider = asOptionalString(row.origin_provider);
  const originProvider =
    rawOriginProvider !== undefined &&
    VALID_PROVIDER_FAMILIES.has(rawOriginProvider as ProviderFamily)
      ? (rawOriginProvider as ProviderFamily)
      : undefined;
  const originEngineType = normalizeStoredOriginEngineType(asOptionalString(row.origin_engine_type));
  let handoffSummary: PersistedHandoffSummary | undefined;
  const rawHandoff = asOptionalString(row.handoff_summary_json);
  if (rawHandoff) {
    try {
      const parsed = JSON.parse(rawHandoff) as Partial<PersistedHandoffSummary>;
      if (parsed && typeof parsed.syncedTurnCount === 'number' && Number.isFinite(parsed.syncedTurnCount)) {
        handoffSummary = parsed as PersistedHandoffSummary;
      }
    } catch {
      // Ignore malformed legacy metadata
    }
  }
  let peerOrigin: PeerOriginMetadata | undefined;
  const rawPeerOrigin = asOptionalString(row.peer_origin_json);
  if (rawPeerOrigin) {
    try {
      const parsed = JSON.parse(rawPeerOrigin) as Partial<PeerOriginMetadata>;
      if (
        parsed &&
        typeof parsed.senderAgentId === 'string' &&
        typeof parsed.senderDisplayName === 'string' &&
        typeof parsed.senderEngineType === 'string' &&
        isValidAgentEngineType(parsed.senderEngineType)
      ) {
        peerOrigin = {
          senderAgentId: parsed.senderAgentId,
          senderDisplayName: parsed.senderDisplayName,
          senderEngineType: parsed.senderEngineType,
          ...(typeof parsed.senderProjectId === 'string'
            ? { senderProjectId: parsed.senderProjectId }
            : {})
        };
      }
    } catch {
      // Ignore malformed legacy metadata
    }
  }
  let referencedPeers: ReferencedPeerSnapshot[] | undefined;
  const rawReferencedPeers = asOptionalString(row.referenced_peers_json);
  if (rawReferencedPeers) {
    try {
      const parsed = JSON.parse(rawReferencedPeers) as unknown;
      if (Array.isArray(parsed)) {
        const clean = parsed
          .filter(
            (item): item is ReferencedPeerSnapshot =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as Partial<ReferencedPeerSnapshot>).agentId === 'string' &&
              typeof (item as Partial<ReferencedPeerSnapshot>).displayName === 'string' &&
              typeof (item as Partial<ReferencedPeerSnapshot>).engineType === 'string' &&
              isValidAgentEngineType((item as Partial<ReferencedPeerSnapshot>).engineType!)
          )
          .map((item) => ({
            agentId: item.agentId,
            displayName: item.displayName,
            engineType: item.engineType,
            ...(typeof item.projectId === 'string' ? { projectId: item.projectId } : {}),
            ...(typeof item.projectName === 'string' ? { projectName: item.projectName } : {})
          }));
        if (clean.length > 0) {
          referencedPeers = clean;
        }
      }
    } catch {
      // Ignore malformed legacy metadata
    }
  }
  return {
    projectId: asString(row.project_id, 'project_id'),
    agentId: asString(row.agent_id, 'agent_id'),
    ...(runId !== undefined ? { runId } : {}),
    ...(modelId !== undefined ? { modelId } : {}),
    ...(originEngineType !== undefined ? { originEngineType } : {}),
    message: {
      id: asString(row.message_id, 'message_id'),
      role,
      turnIndex: asNumber(row.turn_index, 'turn_index'),
      blocks: Array.isArray(blocks) ? blocks : [],
      createdAt: asNumber(row.created_at, 'created_at'),
      ...(originProvider !== undefined ? { originProvider } : {}),
      ...(role === 'assistant' && modelId !== undefined ? { originModelId: modelId } : {}),
      ...(originEngineType !== undefined ? { originEngineType } : {}),
      ...(handoffSummary !== undefined ? { handoffSummary } : {}),
      ...(peerOrigin !== undefined ? { peerOrigin } : {}),
      ...(referencedPeers !== undefined ? { referencedPeers } : {})
    }
  };
}

export function toSwarmSessionSnapshot(row: SqlRow): SwarmSessionSnapshot {
  const rawStatus = asString(row.status, 'status') as SwarmSessionSnapshot['status'];
  const status: SwarmSessionSnapshot['status'] = VALID_SWARM_STATUSES.has(rawStatus)
    ? rawStatus
    : 'stopped';
  const rawWorkers = JSON.parse(asString(row.workers_json, 'workers_json')) as unknown;
  const rawBoard = JSON.parse(asString(row.board_messages_json, 'board_messages_json')) as unknown;
  const workers: SwarmWorkerStatus[] = Array.isArray(rawWorkers)
    ? (rawWorkers as SwarmWorkerStatus[])
    : [];
  const boardMessages: SwarmBoardEntry[] = Array.isArray(rawBoard)
    ? (rawBoard as SwarmBoardEntry[])
    : [];
  return {
    swarmId: asString(row.swarm_id, 'swarm_id'),
    groupId: asString(row.group_id, 'group_id'),
    projectId: asString(row.project_id, 'project_id'),
    coordinatorAgentId: asString(row.coordinator_agent_id, 'coordinator_agent_id'),
    title: asString(row.title, 'title'),
    goal: asString(row.goal, 'goal'),
    status,
    maxWorkers: asNumber(row.max_workers, 'max_workers'),
    workers,
    boardMessages,
    createdAt: asNumber(row.created_at, 'created_at'),
    updatedAt: asNumber(row.updated_at, 'updated_at')
  };
}
