import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createEventEnvelope,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentEngineType,
  type AgentEventPayload,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AgentUpdateConfigRpcParams,
  type BlackboardTask,
  type BoardMessage,
  type CanonicalMessage,
  type CollabGroup,
  type CollabGroupMember,
  type ContentBlock,
  type EventEnvelope,
  type ExecutionPermissionMode,
  type MessageRole,
  type PersistedChatItem,
  type PersistedInspectorTurn,
  type PersistedPendingApproval,
  type PersistedToolStep,
  type ProjectWorkspace,
  type ProviderFamily,
  type ReasoningEffortLevel,
  type SessionGetHistoryRpcResult,
  type SwarmBoardEntry,
  type SwarmSessionSnapshot,
  type SwarmWorkerStatus,
  type TaskStatus,
  type WorkspaceIsolationMode
} from '@fugue/protocol';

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
  message: CanonicalMessage;
}

type SqlRow = Record<string, unknown>;

const VALID_ENGINE_TYPES = new Set<AgentEngineType>(['native', 'bridge:opencode', 'bridge:codex']);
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

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string for column "${field}", received ${typeof value}`);
  }
  return value;
}

function asOptionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return String(value);
}

function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new Error(`Expected number for column "${field}", received ${typeof value}`);
}

function parseStringArray(value: unknown, field: string): string[] {
  const raw = asString(value, field);
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string')) {
    throw new Error(`Expected JSON string[] for column "${field}"`);
  }
  return parsed;
}

function toProjectWorkspace(row: SqlRow): ProjectWorkspace {
  return {
    projectId: asString(row.project_id, 'project_id'),
    name: asString(row.name, 'name'),
    workspaceRoot: asString(row.workspace_root, 'workspace_root'),
    createdAt: asNumber(row.created_at, 'created_at')
  };
}

function toAgentInstanceSummary(row: SqlRow): AgentInstanceSummary {
  const engineType = asString(row.engine_type, 'engine_type') as AgentEngineType;
  const isolationMode = asString(row.isolation_mode, 'isolation_mode') as WorkspaceIsolationMode;
  const lifecycleState = asString(row.lifecycle_state, 'lifecycle_state') as AgentLifecycleState;

  if (!VALID_ENGINE_TYPES.has(engineType)) {
    throw new Error(`Invalid engine_type in agents table: ${engineType}`);
  }
  if (!VALID_ISOLATION_MODES.has(isolationMode)) {
    throw new Error(`Invalid isolation_mode in agents table: ${isolationMode}`);
  }
  if (!VALID_LIFECYCLE_STATES.has(lifecycleState)) {
    throw new Error(`Invalid lifecycle_state in agents table: ${lifecycleState}`);
  }

  const baseBranch = asOptionalString(row.base_branch);
  const worktreePath = asOptionalString(row.worktree_path);
  const worktreeBranch = asOptionalString(row.worktree_branch);
  const reasoningEffort = normalizeReasoningEffort(asOptionalString(row.reasoning_effort));
  const permissionMode = normalizeExecutionPermissionMode(asOptionalString(row.permission_mode));

  const summary: AgentInstanceSummary = {
    agentId: asString(row.agent_id, 'agent_id'),
    projectId: asString(row.project_id, 'project_id'),
    displayName: asString(row.display_name, 'display_name'),
    engineType,
    modelId: asString(row.model_id, 'model_id'),
    isolationMode,
    lifecycleState,
    createdAt: asNumber(row.created_at, 'created_at')
  };
  if (baseBranch !== undefined) {
    summary.baseBranch = baseBranch;
  }
  if (worktreePath !== undefined) {
    summary.worktreePath = worktreePath;
  }
  if (worktreeBranch !== undefined) {
    summary.worktreeBranch = worktreeBranch;
  }
  if (reasoningEffort !== undefined) {
    summary.reasoningEffort = reasoningEffort;
  }
  if (permissionMode !== undefined) {
    summary.permissionMode = permissionMode;
  }
  return summary;
}

function toCollabGroup(row: SqlRow): CollabGroup {
  const status = asString(row.status, 'status') as 'active' | 'archived';
  if (!VALID_GROUP_STATUSES.has(status)) {
    throw new Error(`Invalid status in collab_groups table: ${status}`);
  }
  const leadAgentId = asOptionalString(row.lead_agent_id);
  const group: CollabGroup = {
    groupId: asString(row.group_id, 'group_id'),
    projectId: asString(row.project_id, 'project_id'),
    name: asString(row.name, 'name'),
    sharedGoal: asString(row.shared_goal, 'shared_goal'),
    status,
    createdAt: asNumber(row.created_at, 'created_at')
  };
  if (leadAgentId !== undefined) {
    group.leadAgentId = leadAgentId;
  }
  return group;
}

function toCollabGroupMember(row: SqlRow): CollabGroupMember {
  const focusScope = asOptionalString(row.focus_scope);
  const member: CollabGroupMember = {
    groupId: asString(row.group_id, 'group_id'),
    agentId: asString(row.agent_id, 'agent_id'),
    memberAlias: asString(row.member_alias, 'member_alias'),
    roleDirective: asString(row.role_directive, 'role_directive'),
    joinedAt: asNumber(row.joined_at, 'joined_at')
  };
  if (focusScope !== undefined) {
    member.focusScope = focusScope;
  }
  return member;
}

function toBlackboardTask(row: SqlRow): BlackboardTask {
  const status = asString(row.status, 'status') as TaskStatus;
  if (!VALID_TASK_STATUSES.has(status)) {
    throw new Error(`Invalid status in blackboard_tasks table: ${status}`);
  }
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
  if (assigneeAgentId !== undefined) {
    task.assigneeAgentId = assigneeAgentId;
  }
  if (deliverableSummary !== undefined) {
    task.deliverableSummary = deliverableSummary;
  }
  return task;
}

function toBoardMessage(row: SqlRow): BoardMessage {
  const authorAgentId = asOptionalString(row.author_agent_id);
  const relatedTaskId = asOptionalString(row.related_task_id);
  const message: BoardMessage = {
    msgSeq: asNumber(row.msg_seq, 'msg_seq'),
    groupId: asString(row.group_id, 'group_id'),
    mentions: parseStringArray(row.mentions_json, 'mentions_json'),
    content: asString(row.content, 'content'),
    createdAt: asNumber(row.created_at, 'created_at')
  };
  if (authorAgentId !== undefined) {
    message.authorAgentId = authorAgentId;
  }
  if (relatedTaskId !== undefined) {
    message.relatedTaskId = relatedTaskId;
  }
  return message;
}

function toEventEnvelope(row: SqlRow): EventEnvelope {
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

const VALID_MESSAGE_ROLES = new Set<MessageRole>(['system', 'user', 'assistant', 'tool']);
const VALID_PROVIDER_FAMILIES = new Set<ProviderFamily>([
  'openai-compat',
  'anthropic',
  'gemini'
]);

function toStoredSessionMessage(row: SqlRow): StoredSessionMessage {
  const role = asString(row.role, 'role') as MessageRole;
  if (!VALID_MESSAGE_ROLES.has(role)) {
    throw new Error(`Invalid role in session_messages table: ${role}`);
  }
  const blocks = JSON.parse(asString(row.blocks_json, 'blocks_json')) as ContentBlock[];
  const runId = asOptionalString(row.run_id);
  const modelId = asOptionalString(row.model_id);
  const rawOriginProvider = asOptionalString(row.origin_provider);
  const originProvider =
    rawOriginProvider !== undefined &&
    VALID_PROVIDER_FAMILIES.has(rawOriginProvider as ProviderFamily)
      ? (rawOriginProvider as ProviderFamily)
      : undefined;
  return {
    projectId: asString(row.project_id, 'project_id'),
    agentId: asString(row.agent_id, 'agent_id'),
    ...(runId !== undefined ? { runId } : {}),
    ...(modelId !== undefined ? { modelId } : {}),
    message: {
      id: asString(row.message_id, 'message_id'),
      role,
      turnIndex: asNumber(row.turn_index, 'turn_index'),
      blocks: Array.isArray(blocks) ? blocks : [],
      createdAt: asNumber(row.created_at, 'created_at'),
      ...(originProvider !== undefined ? { originProvider } : {}),
      ...(role === 'assistant' && modelId !== undefined ? { originModelId: modelId } : {})
    }
  };
}

function inferRunIdFromMessageId(messageId: string): string | undefined {
  const match = /^(.+?)_msg_(?:user|assistant|tool)_/.exec(messageId);
  return match?.[1];
}

function extractTextFromRequestMessageContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (
        typeof part === 'object' &&
        part !== null &&
        'type' in part &&
        (part as { type?: unknown }).type === 'text' &&
        'text' in part &&
        typeof (part as { text?: unknown }).text === 'string'
      ) {
        parts.push((part as { text: string }).text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

function extractLastUserPromptFromRequestSnapshot(
  snapshot: { body?: Record<string, unknown> } | undefined
): string | undefined {
  const body = snapshot?.body;
  if (!body || typeof body !== 'object') {
    return undefined;
  }
  // OpenAI-compat / Anthropic shape: body.messages[]
  const rawMessages = body['messages'];
  if (Array.isArray(rawMessages)) {
    for (let i = rawMessages.length - 1; i >= 0; i -= 1) {
      const entry = rawMessages[i];
      if (typeof entry === 'object' && entry !== null && (entry as { role?: unknown }).role === 'user') {
        const text = extractTextFromRequestMessageContent((entry as { content?: unknown }).content).trim();
        if (text.length > 0) {
          return text;
        }
      }
    }
  }
  // Gemini shape: body.contents[]
  const rawContents = body['contents'];
  if (Array.isArray(rawContents)) {
    for (let i = rawContents.length - 1; i >= 0; i -= 1) {
      const entry = rawContents[i];
      if (typeof entry === 'object' && entry !== null && (entry as { role?: unknown }).role === 'user') {
        const parts = (entry as { parts?: unknown }).parts;
        if (Array.isArray(parts)) {
          const texts = parts
            .map((p) =>
              typeof p === 'object' && p !== null && typeof (p as { text?: unknown }).text === 'string'
                ? (p as { text: string }).text
                : ''
            )
            .filter((t) => t.length > 0);
          if (texts.length > 0) {
            return texts.join('\n').trim();
          }
        }
      }
    }
  }
  return undefined;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  project_id          TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  workspace_root      TEXT NOT NULL UNIQUE,
  created_at          INTEGER NOT NULL,
  last_event_seq      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agents (
  agent_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  display_name        TEXT NOT NULL,
  engine_type         TEXT NOT NULL,
  model_id            TEXT NOT NULL,
  isolation_mode      TEXT NOT NULL DEFAULT 'shared_tree',
  base_branch         TEXT,
  worktree_path       TEXT,
  worktree_branch     TEXT,
  reasoning_effort    TEXT,
  permission_mode     TEXT,
  lifecycle_state     TEXT NOT NULL,
  created_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collab_groups (
  group_id            TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  shared_goal         TEXT NOT NULL,
  lead_agent_id       TEXT REFERENCES agents(agent_id) ON DELETE SET NULL,
  status              TEXT NOT NULL DEFAULT 'active',
  created_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collab_group_members (
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  member_alias        TEXT NOT NULL,
  role_directive      TEXT NOT NULL,
  focus_scope         TEXT,
  joined_at           INTEGER NOT NULL,
  PRIMARY KEY (group_id, agent_id),
  UNIQUE (group_id, member_alias)
);

CREATE TABLE IF NOT EXISTS blackboard_tasks (
  task_id             TEXT PRIMARY KEY,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  brief_context       TEXT NOT NULL,
  contract_refs_json  TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria TEXT NOT NULL,
  status              TEXT NOT NULL,
  assignee_agent_id   TEXT REFERENCES agents(agent_id) ON DELETE SET NULL,
  depends_on_json     TEXT NOT NULL DEFAULT '[]',
  deliverable_summary TEXT,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS board_messages (
  msg_seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  author_agent_id     TEXT REFERENCES agents(agent_id) ON DELETE SET NULL,
  mentions_json       TEXT NOT NULL DEFAULT '[]',
  related_task_id     TEXT REFERENCES blackboard_tasks(task_id) ON DELETE SET NULL,
  content             TEXT NOT NULL,
  created_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_board_cursors (
  group_id            TEXT NOT NULL REFERENCES collab_groups(group_id) ON DELETE CASCADE,
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  last_read_msg_seq   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, agent_id)
);

CREATE TABLE IF NOT EXISTS event_log (
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  seq                 INTEGER NOT NULL,
  agent_id            TEXT NOT NULL,
  group_id            TEXT,
  run_id              TEXT NOT NULL,
  event_type          TEXT NOT NULL,
  payload_json        TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (project_id, seq)
);

CREATE TABLE IF NOT EXISTS session_messages (
  agent_id            TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  project_id          TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  seq_order           INTEGER NOT NULL,
  message_id          TEXT NOT NULL,
  run_id              TEXT,
  model_id            TEXT,
  origin_provider     TEXT,
  role                TEXT NOT NULL,
  turn_index          INTEGER NOT NULL,
  blocks_json         TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (agent_id, seq_order)
);

CREATE TABLE IF NOT EXISTS swarm_sessions (
  swarm_id             TEXT PRIMARY KEY,
  group_id             TEXT NOT NULL,
  project_id           TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  coordinator_agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
  title                TEXT NOT NULL,
  goal                 TEXT NOT NULL,
  status               TEXT NOT NULL,
  max_workers          INTEGER NOT NULL DEFAULT 5,
  workers_json         TEXT NOT NULL DEFAULT '[]',
  board_messages_json  TEXT NOT NULL DEFAULT '[]',
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agents_project ON agents(project_id);
CREATE INDEX IF NOT EXISTS idx_collab_groups_project_status ON collab_groups(project_id, status);
CREATE INDEX IF NOT EXISTS idx_collab_members_agent ON collab_group_members(agent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_group_status ON blackboard_tasks(group_id, status);
CREATE INDEX IF NOT EXISTS idx_board_messages_group_seq ON board_messages(group_id, msg_seq);
CREATE INDEX IF NOT EXISTS idx_event_log_project_seq ON event_log(project_id, seq);
CREATE INDEX IF NOT EXISTS idx_event_log_project_agent_seq ON event_log(project_id, agent_id, seq);
CREATE INDEX IF NOT EXISTS idx_session_messages_project_agent ON session_messages(project_id, agent_id, seq_order);
CREATE INDEX IF NOT EXISTS idx_session_messages_agent_turn ON session_messages(agent_id, turn_index, seq_order);
CREATE INDEX IF NOT EXISTS idx_swarm_sessions_project ON swarm_sessions(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_swarm_sessions_coordinator ON swarm_sessions(coordinator_agent_id, updated_at DESC);
`;

/**
 * Embedded SQLite WAL persistence layer for Layer 2 multi-project isolation,
 * intent-driven collaboration groups, blackboard task DAGs, directed board
 * messaging with per-agent read cursors, and ordered project event logs.
 */
const MAX_EPHEMERAL_DELTAS_PER_PROJECT = 512;

interface CachedSessionMessageRow {
  messageId: string;
  runId: string | null;
  modelId: string | null;
  originProvider: ProviderFamily | null;
  role: MessageRole;
  turnIndex: number;
  blocksJson: string;
  createdAt: number;
}

const VALID_SWARM_STATUSES = new Set<SwarmSessionSnapshot['status']>([
  'active',
  'completed',
  'stopped'
]);

function toSwarmSessionSnapshot(row: SqlRow): SwarmSessionSnapshot {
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

export class OrchestratorStore {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly liveSeqByProject = new Map<string, number>();
  private readonly ephemeralDeltasByProject = new Map<string, EventEnvelope[]>();
  private readonly persistedMessagesByAgent = new Map<string, Map<number, CachedSessionMessageRow>>();
  private lastSessionWriteCount = 0;
  private txDepth = 0;
  private closed = false;

  constructor(dbPathOrOptions: string | OrchestratorStoreOptions = ':memory:') {
    const dbPath = typeof dbPathOrOptions === 'string' ? dbPathOrOptions : dbPathOrOptions.dbPath;
    this.dbPath = dbPath;

    if (dbPath !== ':memory:' && !dbPath.startsWith('file:')) {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA wal_autocheckpoint = 200;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA_SQL);
    // Idempotent additive migrations for databases created prior to v0.2.7
    const projectColumns = this.db.prepare('PRAGMA table_info(projects)').all() as SqlRow[];
    if (!projectColumns.some((col) => col.name === 'last_event_seq')) {
      this.db.exec('ALTER TABLE projects ADD COLUMN last_event_seq INTEGER NOT NULL DEFAULT 0;');
      this.db.exec(
        'UPDATE projects SET last_event_seq = COALESCE((SELECT MAX(seq) FROM event_log WHERE event_log.project_id = projects.project_id), 0);'
      );
    }
    const agentColumns = this.db.prepare('PRAGMA table_info(agents)').all() as SqlRow[];
    if (!agentColumns.some((col) => col.name === 'base_branch')) {
      this.db.exec('ALTER TABLE agents ADD COLUMN base_branch TEXT;');
    }
    if (!agentColumns.some((col) => col.name === 'reasoning_effort')) {
      this.db.exec('ALTER TABLE agents ADD COLUMN reasoning_effort TEXT;');
    }
    if (!agentColumns.some((col) => col.name === 'permission_mode')) {
      this.db.exec('ALTER TABLE agents ADD COLUMN permission_mode TEXT;');
    }

    const sessionMsgColumns = this.db.prepare('PRAGMA table_info(session_messages);').all() as Array<{
      name?: string;
    }>;
    if (!sessionMsgColumns.some((col) => col.name === 'origin_provider')) {
      this.db.exec('ALTER TABLE session_messages ADD COLUMN origin_provider TEXT;');
    }
    this.db.exec(
      'CREATE INDEX IF NOT EXISTS idx_session_messages_agent_turn ON session_messages(agent_id, turn_index, seq_order);'
    );

    // One-time startup invariant: ensure projects.last_event_seq >= MAX(event_log.seq) so
    // appendEvent and getLatestEventSeq can read projects.last_event_seq directly without scanning event_log.
    this.db.exec(
      `UPDATE projects
          SET last_event_seq = MAX(
            last_event_seq,
            COALESCE((SELECT MAX(seq) FROM event_log WHERE event_log.project_id = projects.project_id), 0)
          );`
    );

    // v0.3.2 storage hygiene: reclaim legacy pre-v0.3.2 per-token message.delta bloat on startup
    // while keeping monotonic projects.last_event_seq and all durable audit/session records intact.
    const legacyDeltaRow = this.db
      .prepare("SELECT COUNT(*) AS total FROM event_log WHERE event_type = 'message.delta'")
      .get() as SqlRow | undefined;
    const legacyDeltaCount = legacyDeltaRow ? asNumber(legacyDeltaRow.total, 'total') : 0;
    if (legacyDeltaCount > 1_000) {
      this.withTransaction(() => {
        this.db.prepare("DELETE FROM event_log WHERE event_type = 'message.delta'").run();
      });
      this.checkpointWal();
    }
  }

  get path(): string {
    return this.dbPath;
  }

  getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get() as SqlRow | undefined;
    return row ? asString(row.journal_mode, 'journal_mode') : '';
  }

  listTableNames(): string[] {
    const rows = this.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
      )
      .all() as SqlRow[];
    return rows.map((row) => asString(row.name, 'name'));
  }

  /**
   * Executes a synchronous unit of work inside an IMMEDIATE SQLite transaction,
   * supporting nested invocations transparently via SQLite SAVEPOINTs.
   */
  withTransaction<T>(fn: () => T): T {
    const depth = this.txDepth;
    const savepoint = `sp_orch_${depth}`;

    if (depth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
    } else {
      this.db.exec(`SAVEPOINT ${savepoint}`);
    }

    this.txDepth += 1;
    try {
      const result = fn();
      if (depth === 0) {
        this.db.exec('COMMIT');
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }
      return result;
    } catch (err) {
      try {
        if (depth === 0) {
          this.db.exec('ROLLBACK');
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
      } catch {
        // Best-effort rollback if SQLite already aborted the transaction.
      }
      this.liveSeqByProject.clear();
      this.persistedMessagesByAgent.clear();
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  checkpointWal(): void {
    if (this.closed || this.dbPath === ':memory:') {
      return;
    }
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Best-effort WAL truncation on shutdown.
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.checkpointWal();
    this.closed = true;
    this.db.close();
  }

  // ---------------------------------------------------------------------------
  // 1. Projects
  // ---------------------------------------------------------------------------

  insertProject(project: ProjectWorkspace): ProjectWorkspace {
    this.db
      .prepare(
        'INSERT INTO projects (project_id, name, workspace_root, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(project.projectId, project.name, project.workspaceRoot, project.createdAt);
    return { ...project };
  }

  updateProjectName(projectId: string, name: string): ProjectWorkspace | undefined {
    this.db.prepare('UPDATE projects SET name = ? WHERE project_id = ?').run(name, projectId);
    return this.getProject(projectId);
  }

  getProject(projectId: string): ProjectWorkspace | undefined {
    const row = this.db
      .prepare(
        'SELECT project_id, name, workspace_root, created_at FROM projects WHERE project_id = ?'
      )
      .get(projectId) as SqlRow | undefined;
    return row ? toProjectWorkspace(row) : undefined;
  }

  getProjectByWorkspaceRoot(workspaceRoot: string): ProjectWorkspace | undefined {
    const row = this.db
      .prepare(
        'SELECT project_id, name, workspace_root, created_at FROM projects WHERE workspace_root = ?'
      )
      .get(workspaceRoot) as SqlRow | undefined;
    return row ? toProjectWorkspace(row) : undefined;
  }

  listProjects(): ProjectWorkspace[] {
    const rows = this.db
      .prepare(
        'SELECT project_id, name, workspace_root, created_at FROM projects ORDER BY created_at ASC, project_id ASC'
      )
      .all() as SqlRow[];
    return rows.map(toProjectWorkspace);
  }

  deleteProject(projectId: string): boolean {
    const projectAgents = this.listProjectAgents(projectId);
    const res = this.db.prepare('DELETE FROM projects WHERE project_id = ?').run(projectId);
    this.liveSeqByProject.delete(projectId);
    this.ephemeralDeltasByProject.delete(projectId);
    for (const agent of projectAgents) {
      this.persistedMessagesByAgent.delete(agent.agentId);
    }
    return Number(res.changes) > 0;
  }

  // ---------------------------------------------------------------------------
  // 2. Agents (default independent individuals, no rigid role enums)
  // ---------------------------------------------------------------------------

  insertAgent(agent: AgentInstanceSummary): AgentInstanceSummary {
    this.db
      .prepare(
        `INSERT INTO agents (
          agent_id, project_id, display_name, engine_type, model_id,
          isolation_mode, base_branch, worktree_path, worktree_branch, reasoning_effort, permission_mode, lifecycle_state, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        agent.agentId,
        agent.projectId,
        agent.displayName,
        agent.engineType,
        agent.modelId,
        agent.isolationMode,
        agent.baseBranch ?? null,
        agent.worktreePath ?? null,
        agent.worktreeBranch ?? null,
        agent.reasoningEffort ?? null,
        agent.permissionMode ?? null,
        agent.lifecycleState,
        agent.createdAt
      );
    return { ...agent };
  }

  getAgent(agentId: string): AgentInstanceSummary | undefined {
    const row = this.db
      .prepare(
        `SELECT agent_id, project_id, display_name, engine_type, model_id,
                isolation_mode, base_branch, worktree_path, worktree_branch, reasoning_effort, permission_mode, lifecycle_state, created_at
           FROM agents
          WHERE agent_id = ?`
      )
      .get(agentId) as SqlRow | undefined;
    return row ? toAgentInstanceSummary(row) : undefined;
  }

  listProjectAgents(projectId: string): AgentInstanceSummary[] {
    const rows = this.db
      .prepare(
        `SELECT agent_id, project_id, display_name, engine_type, model_id,
                isolation_mode, base_branch, worktree_path, worktree_branch, reasoning_effort, permission_mode, lifecycle_state, created_at
           FROM agents
          WHERE project_id = ?
          ORDER BY created_at DESC, agent_id DESC`
      )
      .all(projectId) as SqlRow[];
    return rows.map(toAgentInstanceSummary);
  }

  /**
   * Resets any stale `WORKING` or `AWAITING_APPROVAL` rows left behind by an unclean
   * daemon shutdown back to `WAITING` on startup.
   */
  resetStaleAgentStates(): number {
    const res = this.db
      .prepare(
        `UPDATE agents
            SET lifecycle_state = 'WAITING'
          WHERE lifecycle_state IN ('WORKING', 'AWAITING_APPROVAL')`
      )
      .run();
    return Number(res.changes);
  }

  updateAgentLifecycleState(
    agentId: string,
    lifecycleState: AgentLifecycleState
  ): AgentInstanceSummary | undefined {
    this.db
      .prepare('UPDATE agents SET lifecycle_state = ? WHERE agent_id = ?')
      .run(lifecycleState, agentId);
    return this.getAgent(agentId);
  }

  updateAgentWorktree(
    agentId: string,
    params: {
      isolationMode: WorkspaceIsolationMode;
      worktreePath?: string | null;
      worktreeBranch?: string | null;
    }
  ): AgentInstanceSummary | undefined {
    this.db
      .prepare(
        `UPDATE agents
            SET isolation_mode = ?,
                worktree_path = ?,
                worktree_branch = ?
          WHERE agent_id = ?`
      )
      .run(
        params.isolationMode,
        params.worktreePath ?? null,
        params.worktreeBranch ?? null,
        agentId
      );
    return this.getAgent(agentId);
  }

  updateAgentConfig(params: AgentUpdateConfigRpcParams): AgentInstanceSummary | undefined {
    const existing = this.getAgent(params.agentId);
    if (!existing) {
      return undefined;
    }

    const nextDisplayName = params.displayName ?? existing.displayName;
    const nextEngineType = params.engineType ?? existing.engineType;
    const nextModelId = params.modelId ?? existing.modelId;
    const nextIsolationMode = params.isolationMode ?? existing.isolationMode;
    const nextReasoningEffort: ReasoningEffortLevel | undefined =
      params.reasoningEffort !== undefined
        ? normalizeReasoningEffort(params.reasoningEffort)
        : existing.reasoningEffort;
    const nextPermissionMode: ExecutionPermissionMode | undefined =
      params.permissionMode !== undefined
        ? normalizeExecutionPermissionMode(params.permissionMode)
        : existing.permissionMode;

    this.db
      .prepare(
        `UPDATE agents
            SET display_name = ?,
                engine_type = ?,
                model_id = ?,
                isolation_mode = ?,
                reasoning_effort = ?,
                permission_mode = ?
          WHERE agent_id = ?`
      )
      .run(
        nextDisplayName,
        nextEngineType,
        nextModelId,
        nextIsolationMode,
        nextReasoningEffort ?? null,
        nextPermissionMode ?? null,
        params.agentId
      );

    return this.getAgent(params.agentId);
  }

  deleteAgent(agentId: string): boolean {
    return this.withTransaction(() => {
      if (!this.getAgent(agentId)) {
        return false;
      }
      // Explicitly null/clean all referencing tables and purge agent event/message history.
      this.db
        .prepare('UPDATE collab_groups SET lead_agent_id = NULL WHERE lead_agent_id = ?')
        .run(agentId);
      this.db
        .prepare('UPDATE blackboard_tasks SET assignee_agent_id = NULL WHERE assignee_agent_id = ?')
        .run(agentId);
      this.db
        .prepare('UPDATE board_messages SET author_agent_id = NULL WHERE author_agent_id = ?')
        .run(agentId);
      this.db.prepare('DELETE FROM agent_board_cursors WHERE agent_id = ?').run(agentId);
      this.db.prepare('DELETE FROM collab_group_members WHERE agent_id = ?').run(agentId);
      this.db.prepare('DELETE FROM swarm_sessions WHERE coordinator_agent_id = ?').run(agentId);
      this.db.prepare('DELETE FROM session_messages WHERE agent_id = ?').run(agentId);
      this.db.prepare('DELETE FROM event_log WHERE agent_id = ?').run(agentId);
      const res = this.db.prepare('DELETE FROM agents WHERE agent_id = ?').run(agentId);
      this.persistedMessagesByAgent.delete(agentId);
      return Number(res.changes) > 0;
    });
  }

  // ---------------------------------------------------------------------------
  // 3. CollabGroups & 4. CollabGroupMembers
  // ---------------------------------------------------------------------------

  insertCollabGroup(group: CollabGroup): CollabGroup {
    this.db
      .prepare(
        `INSERT INTO collab_groups (
          group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        group.groupId,
        group.projectId,
        group.name,
        group.sharedGoal,
        group.leadAgentId ?? null,
        group.status,
        group.createdAt
      );
    return { ...group };
  }

  updateCollabGroup(params: {
    groupId: string;
    name: string;
    sharedGoal: string;
    leadAgentId?: string | null;
    status: 'active' | 'archived';
  }): CollabGroup | undefined {
    this.db
      .prepare(
        `UPDATE collab_groups
            SET name = ?,
                shared_goal = ?,
                lead_agent_id = ?,
                status = ?
          WHERE group_id = ?`
      )
      .run(
        params.name,
        params.sharedGoal,
        params.leadAgentId ?? null,
        params.status,
        params.groupId
      );
    return this.getCollabGroup(params.groupId);
  }

  getCollabGroup(groupId: string): CollabGroup | undefined {
    const row = this.db
      .prepare(
        `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
           FROM collab_groups
          WHERE group_id = ?`
      )
      .get(groupId) as SqlRow | undefined;
    return row ? toCollabGroup(row) : undefined;
  }

  getCollabGroupByName(projectId: string, name: string): CollabGroup | undefined {
    const row = this.db
      .prepare(
        `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
           FROM collab_groups
          WHERE project_id = ? AND name = ?`
      )
      .get(projectId, name) as SqlRow | undefined;
    return row ? toCollabGroup(row) : undefined;
  }

  listProjectCollabGroups(projectId: string, status?: 'active' | 'archived'): CollabGroup[] {
    const rows = (
      status
        ? this.db
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE project_id = ? AND status = ?
                ORDER BY created_at ASC, group_id ASC`
            )
            .all(projectId, status)
        : this.db
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE project_id = ?
                ORDER BY created_at ASC, group_id ASC`
            )
            .all(projectId)
    ) as SqlRow[];
    return rows.map(toCollabGroup);
  }

  listActiveCollabGroups(projectId?: string): CollabGroup[] {
    const rows = (
      projectId !== undefined
        ? this.db
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE project_id = ? AND status = 'active'
                ORDER BY created_at ASC, group_id ASC`
            )
            .all(projectId)
        : this.db
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE status = 'active'
                ORDER BY created_at ASC, group_id ASC`
            )
            .all()
    ) as SqlRow[];
    return rows.map(toCollabGroup);
  }

  replaceCollabGroupMembers(groupId: string, members: CollabGroupMember[]): CollabGroupMember[] {
    return this.withTransaction(() => {
      const existingRows = this.db
        .prepare('SELECT agent_id, joined_at FROM collab_group_members WHERE group_id = ?')
        .all(groupId) as SqlRow[];
      const existingJoinedAt = new Map<string, number>();
      for (const row of existingRows) {
        existingJoinedAt.set(asString(row.agent_id, 'agent_id'), asNumber(row.joined_at, 'joined_at'));
      }

      const nextAgentIds = new Set(members.map((m) => m.agentId));
      for (const prevAgentId of existingJoinedAt.keys()) {
        if (!nextAgentIds.has(prevAgentId)) {
          this.db
            .prepare('DELETE FROM agent_board_cursors WHERE group_id = ? AND agent_id = ?')
            .run(groupId, prevAgentId);
        }
      }

      // Clear and re-insert members inside the transaction to allow alias swaps cleanly.
      this.db.prepare('DELETE FROM collab_group_members WHERE group_id = ?').run(groupId);

      const insertMemberStmt = this.db.prepare(
        `INSERT INTO collab_group_members (
          group_id, agent_id, member_alias, role_directive, focus_scope, joined_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      );
      const ensureCursorStmt = this.db.prepare(
        `INSERT OR IGNORE INTO agent_board_cursors (group_id, agent_id, last_read_msg_seq)
         VALUES (?, ?, 0)`
      );

      for (const member of members) {
        const joinedAt = existingJoinedAt.get(member.agentId) ?? member.joinedAt;
        insertMemberStmt.run(
          groupId,
          member.agentId,
          member.memberAlias,
          member.roleDirective,
          member.focusScope ?? null,
          joinedAt
        );
        ensureCursorStmt.run(groupId, member.agentId);
      }

      return this.listCollabGroupMembers(groupId);
    });
  }

  listCollabGroupMembers(groupId: string): CollabGroupMember[] {
    const rows = this.db
      .prepare(
        `SELECT group_id, agent_id, member_alias, role_directive, focus_scope, joined_at
           FROM collab_group_members
          WHERE group_id = ?
          ORDER BY joined_at ASC, member_alias ASC`
      )
      .all(groupId) as SqlRow[];
    return rows.map(toCollabGroupMember);
  }

  getCollabGroupMember(groupId: string, agentId: string): CollabGroupMember | undefined {
    const row = this.db
      .prepare(
        `SELECT group_id, agent_id, member_alias, role_directive, focus_scope, joined_at
           FROM collab_group_members
          WHERE group_id = ? AND agent_id = ?`
      )
      .get(groupId, agentId) as SqlRow | undefined;
    return row ? toCollabGroupMember(row) : undefined;
  }

  listActiveMembershipsForAgent(agentId: string): AgentActiveGroupMembership[] {
    const rows = this.db
      .prepare(
        `SELECT
            g.group_id        AS g_group_id,
            g.project_id      AS g_project_id,
            g.name            AS g_name,
            g.shared_goal     AS g_shared_goal,
            g.lead_agent_id   AS g_lead_agent_id,
            g.status          AS g_status,
            g.created_at      AS g_created_at,
            m.group_id        AS m_group_id,
            m.agent_id        AS m_agent_id,
            m.member_alias    AS m_member_alias,
            m.role_directive  AS m_role_directive,
            m.focus_scope     AS m_focus_scope,
            m.joined_at       AS m_joined_at
           FROM collab_group_members m
           JOIN collab_groups g ON g.group_id = m.group_id
          WHERE m.agent_id = ? AND g.status = 'active'
          ORDER BY g.created_at ASC, g.group_id ASC`
      )
      .all(agentId) as SqlRow[];

    return rows.map((row) => ({
      group: toCollabGroup({
        group_id: row.g_group_id,
        project_id: row.g_project_id,
        name: row.g_name,
        shared_goal: row.g_shared_goal,
        lead_agent_id: row.g_lead_agent_id,
        status: row.g_status,
        created_at: row.g_created_at
      }),
      member: toCollabGroupMember({
        group_id: row.m_group_id,
        agent_id: row.m_agent_id,
        member_alias: row.m_member_alias,
        role_directive: row.m_role_directive,
        focus_scope: row.m_focus_scope,
        joined_at: row.m_joined_at
      })
    }));
  }

  // ---------------------------------------------------------------------------
  // 5. Blackboard Tasks (Group-scoped DAG)
  // ---------------------------------------------------------------------------

  insertTask(task: BlackboardTask): BlackboardTask {
    this.db
      .prepare(
        `INSERT INTO blackboard_tasks (
          task_id, group_id, title, brief_context, contract_refs_json,
          acceptance_criteria, status, assignee_agent_id, depends_on_json,
          deliverable_summary, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.taskId,
        task.groupId,
        task.title,
        task.briefContext,
        JSON.stringify(task.contractRefs),
        task.acceptanceCriteria,
        task.status,
        task.assigneeAgentId ?? null,
        JSON.stringify(task.dependsOn),
        task.deliverableSummary ?? null,
        task.updatedAt
      );
    return { ...task, contractRefs: [...task.contractRefs], dependsOn: [...task.dependsOn] };
  }

  getTask(taskId: string): BlackboardTask | undefined {
    const row = this.db
      .prepare(
        `SELECT task_id, group_id, title, brief_context, contract_refs_json,
                acceptance_criteria, status, assignee_agent_id, depends_on_json,
                deliverable_summary, updated_at
           FROM blackboard_tasks
          WHERE task_id = ?`
      )
      .get(taskId) as SqlRow | undefined;
    return row ? toBlackboardTask(row) : undefined;
  }

  listGroupTasks(groupId: string): BlackboardTask[] {
    const rows = this.db
      .prepare(
        `SELECT task_id, group_id, title, brief_context, contract_refs_json,
                acceptance_criteria, status, assignee_agent_id, depends_on_json,
                deliverable_summary, updated_at
           FROM blackboard_tasks
          WHERE group_id = ?
          ORDER BY updated_at ASC, task_id ASC`
      )
      .all(groupId) as SqlRow[];
    return rows.map(toBlackboardTask);
  }

  updateTask(taskId: string, patch: TaskUpdatePatch): BlackboardTask | undefined {
    const existing = this.getTask(taskId);
    if (!existing) {
      return undefined;
    }

    const nextTitle = patch.title ?? existing.title;
    const nextBrief = patch.briefContext ?? existing.briefContext;
    const nextContractRefs = patch.contractRefs ?? existing.contractRefs;
    const nextAcceptance = patch.acceptanceCriteria ?? existing.acceptanceCriteria;
    const nextStatus = patch.status ?? existing.status;
    const nextAssignee: string | null =
      patch.assigneeAgentId === undefined
        ? (existing.assigneeAgentId ?? null)
        : patch.assigneeAgentId;
    const nextDependsOn = patch.dependsOn ?? existing.dependsOn;
    const nextDeliverable =
      patch.deliverableSummary !== undefined
        ? patch.deliverableSummary
        : (existing.deliverableSummary ?? null);

    this.db
      .prepare(
        `UPDATE blackboard_tasks
            SET title = ?,
                brief_context = ?,
                contract_refs_json = ?,
                acceptance_criteria = ?,
                status = ?,
                assignee_agent_id = ?,
                depends_on_json = ?,
                deliverable_summary = ?,
                updated_at = ?
          WHERE task_id = ?`
      )
      .run(
        nextTitle,
        nextBrief,
        JSON.stringify(nextContractRefs),
        nextAcceptance,
        nextStatus,
        nextAssignee,
        JSON.stringify(nextDependsOn),
        nextDeliverable,
        patch.updatedAt,
        taskId
      );

    return this.getTask(taskId);
  }

  // ---------------------------------------------------------------------------
  // 6. Board Messages & 7. Agent Board Cursors
  // ---------------------------------------------------------------------------

  insertBoardMessage(params: {
    groupId: string;
    authorAgentId?: string;
    mentions: string[];
    relatedTaskId?: string;
    content: string;
    createdAt: number;
  }): BoardMessage {
    const result = this.db
      .prepare(
        `INSERT INTO board_messages (
          group_id, author_agent_id, mentions_json, related_task_id, content, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.groupId,
        params.authorAgentId ?? null,
        JSON.stringify(params.mentions),
        params.relatedTaskId ?? null,
        params.content,
        params.createdAt
      );

    const msgSeq = Number(result.lastInsertRowid);
    const message: BoardMessage = {
      msgSeq,
      groupId: params.groupId,
      mentions: [...params.mentions],
      content: params.content,
      createdAt: params.createdAt
    };
    if (params.authorAgentId !== undefined) {
      message.authorAgentId = params.authorAgentId;
    }
    if (params.relatedTaskId !== undefined) {
      message.relatedTaskId = params.relatedTaskId;
    }
    return message;
  }

  listBoardMessages(
    groupId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): BoardMessage[] {
    const afterSeq = opts?.afterSeq ?? 0;
    const baseSql = `SELECT msg_seq, group_id, author_agent_id, mentions_json, related_task_id, content, created_at
                       FROM board_messages
                      WHERE group_id = ? AND msg_seq > ?
                      ORDER BY msg_seq ASC`;
    const rows = (
      opts?.limit !== undefined && opts.limit > 0
        ? this.db.prepare(`${baseSql} LIMIT ?`).all(groupId, afterSeq, Math.floor(opts.limit))
        : this.db.prepare(baseSql).all(groupId, afterSeq)
    ) as SqlRow[];
    return rows.map(toBoardMessage);
  }

  /**
   * Read-only group board history query (never mutates any agent's read cursor).
   */
  listGroupBoardMessages(
    groupId: string,
    options?: { afterSeq?: number; limit?: number }
  ): BoardMessage[] {
    return this.listBoardMessages(groupId, options);
  }

  getAgentBoardCursor(groupId: string, agentId: string): number {
    const row = this.db
      .prepare(
        'SELECT last_read_msg_seq FROM agent_board_cursors WHERE group_id = ? AND agent_id = ?'
      )
      .get(groupId, agentId) as SqlRow | undefined;
    return row ? asNumber(row.last_read_msg_seq, 'last_read_msg_seq') : 0;
  }

  setAgentBoardCursor(groupId: string, agentId: string, lastReadMsgSeq: number): void {
    this.db
      .prepare(
        `INSERT INTO agent_board_cursors (group_id, agent_id, last_read_msg_seq)
         VALUES (?, ?, ?)
         ON CONFLICT(group_id, agent_id) DO UPDATE SET last_read_msg_seq = excluded.last_read_msg_seq`
      )
      .run(groupId, agentId, lastReadMsgSeq);
  }

  readUnreadBoardMessages(
    groupId: string,
    agentId: string,
    advanceCursor = true
  ): BoardMessage[] {
    return this.withTransaction(() => {
      const currentCursor = this.getAgentBoardCursor(groupId, agentId);
      const unread = this.listBoardMessages(groupId, { afterSeq: currentCursor });
      if (advanceCursor && unread.length > 0) {
        const lastMessage = unread[unread.length - 1];
        if (lastMessage) {
          this.setAgentBoardCursor(groupId, agentId, lastMessage.msgSeq);
        }
      }
      return unread;
    });
  }

  // ---------------------------------------------------------------------------
  // 8. Ordered Project Event Log (per-project monotonic seq & reconnect replay)
  // ---------------------------------------------------------------------------

  appendEvent<T extends AgentEventPayload>(params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }): EventEnvelope<T> {
    return this.withTransaction(() => {
      let currentSeq = this.liveSeqByProject.get(params.projectId);
      if (currentSeq === undefined) {
        const projRow = this.db
          .prepare('SELECT COALESCE(last_event_seq, 0) AS last_seq FROM projects WHERE project_id = ?')
          .get(params.projectId) as SqlRow | undefined;
        currentSeq = projRow ? asNumber(projRow.last_seq, 'last_seq') : 0;
      }
      const nextSeq = currentSeq + 1;
      const createdAt = params.timestamp ?? Date.now();

      this.db
        .prepare(
          `INSERT INTO event_log (
            project_id, seq, agent_id, group_id, run_id, event_type, payload_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.projectId,
          nextSeq,
          params.agentId,
          params.groupId ?? null,
          params.runId,
          params.payload.type,
          JSON.stringify(params.payload),
          createdAt
        );

      this.db
        .prepare('UPDATE projects SET last_event_seq = ? WHERE project_id = ? AND last_event_seq < ?')
        .run(nextSeq, params.projectId, nextSeq);

      this.liveSeqByProject.set(params.projectId, nextSeq);

      return createEventEnvelope({
        projectId: params.projectId,
        agentId: params.agentId,
        groupId: params.groupId,
        runId: params.runId,
        seq: nextSeq,
        timestamp: createdAt,
        payload: params.payload
      });
    });
  }

  /**
   * Allocates a monotonic per-project `seq` in memory for ephemeral `message.delta` frames
   * without writing per-token rows to SQLite `event_log`, keeping a small bounded ring buffer
   * for short-window reconnect replay.
   */
  recordEphemeralDeltaEvent<T extends Extract<AgentEventPayload, { type: 'message.delta' }>>(params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }): EventEnvelope<T> {
    let currentSeq = this.liveSeqByProject.get(params.projectId);
    if (currentSeq === undefined) {
      currentSeq = this.getLatestEventSeq(params.projectId);
    }
    const nextSeq = currentSeq + 1;
    this.liveSeqByProject.set(params.projectId, nextSeq);

    const envelope = createEventEnvelope({
      projectId: params.projectId,
      agentId: params.agentId,
      groupId: params.groupId,
      runId: params.runId,
      seq: nextSeq,
      timestamp: params.timestamp ?? Date.now(),
      payload: params.payload
    });

    let ring = this.ephemeralDeltasByProject.get(params.projectId);
    if (!ring) {
      ring = [];
      this.ephemeralDeltasByProject.set(params.projectId, ring);
    }
    ring.push(envelope);
    if (ring.length > MAX_EPHEMERAL_DELTAS_PER_PROJECT) {
      ring.splice(0, ring.length - MAX_EPHEMERAL_DELTAS_PER_PROJECT);
    }
    return envelope;
  }

  listEventsSince(projectId: string, lastSeenSeq: number, limit?: number): EventEnvelope[] {
    const safeLastSeen = Number.isFinite(lastSeenSeq) && lastSeenSeq > 0 ? Math.floor(lastSeenSeq) : 0;
    const baseSql = `SELECT project_id, seq, agent_id, group_id, run_id, event_type, payload_json, created_at
                       FROM event_log
                      WHERE project_id = ? AND seq > ?
                      ORDER BY seq ASC`;
    const safeLimit = limit !== undefined && limit > 0 ? Math.floor(limit) : undefined;
    const rows = (
      safeLimit !== undefined
        ? this.db.prepare(`${baseSql} LIMIT ?`).all(projectId, safeLastSeen, safeLimit)
        : this.db.prepare(baseSql).all(projectId, safeLastSeen)
    ) as SqlRow[];
    const durable = rows.map(toEventEnvelope);

    const ring = this.ephemeralDeltasByProject.get(projectId);
    if (!ring || ring.length === 0) {
      return durable;
    }

    const recentDeltas = ring.filter((env) => env.seq > safeLastSeen);
    if (recentDeltas.length === 0) {
      return durable;
    }

    const bySeq = new Map<number, EventEnvelope>();
    for (const env of durable) {
      bySeq.set(env.seq, env);
    }
    for (const env of recentDeltas) {
      if (!bySeq.has(env.seq)) {
        bySeq.set(env.seq, env);
      }
    }
    const merged = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
    return safeLimit !== undefined && merged.length > safeLimit
      ? merged.slice(0, safeLimit)
      : merged;
  }

  listAgentEvents(
    projectId: string,
    agentId: string,
    options?: { afterSeq?: number; excludeDeltas?: boolean; limit?: number }
  ): EventEnvelope[] {
    const safeAfter =
      options?.afterSeq !== undefined && Number.isFinite(options.afterSeq) && options.afterSeq > 0
        ? Math.floor(options.afterSeq)
        : 0;
    const deltaClause = options?.excludeDeltas ? " AND event_type != 'message.delta'" : '';
    const baseSql = `SELECT project_id, seq, agent_id, group_id, run_id, event_type, payload_json, created_at
                       FROM event_log
                      WHERE project_id = ? AND agent_id = ? AND seq > ?${deltaClause}
                      ORDER BY seq ASC`;
    const rows = (
      options?.limit !== undefined && options.limit > 0
        ? this.db
            .prepare(`${baseSql} LIMIT ?`)
            .all(projectId, agentId, safeAfter, Math.floor(options.limit))
        : this.db.prepare(baseSql).all(projectId, agentId, safeAfter)
    ) as SqlRow[];
    return rows.map(toEventEnvelope);
  }

  getLatestEventSeq(projectId: string): number {
    const liveSeq = this.liveSeqByProject.get(projectId);
    if (liveSeq !== undefined) {
      return liveSeq;
    }
    const projRow = this.db
      .prepare('SELECT COALESCE(last_event_seq, 0) AS last_seq FROM projects WHERE project_id = ?')
      .get(projectId) as SqlRow | undefined;
    const projectLastSeq = projRow ? asNumber(projRow.last_seq, 'last_seq') : 0;
    if (projRow) {
      this.liveSeqByProject.set(projectId, projectLastSeq);
    }
    return projectLastSeq;
  }

  // ---------------------------------------------------------------------------
  // 8b. Persistent Swarm Sessions
  // ---------------------------------------------------------------------------

  upsertSwarmSession(snapshot: SwarmSessionSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO swarm_sessions (
          swarm_id, group_id, project_id, coordinator_agent_id, title, goal,
          status, max_workers, workers_json, board_messages_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(swarm_id) DO UPDATE SET
          group_id = excluded.group_id,
          title = excluded.title,
          goal = excluded.goal,
          status = excluded.status,
          max_workers = excluded.max_workers,
          workers_json = excluded.workers_json,
          board_messages_json = excluded.board_messages_json,
          updated_at = excluded.updated_at`
      )
      .run(
        snapshot.swarmId,
        snapshot.groupId,
        snapshot.projectId,
        snapshot.coordinatorAgentId,
        snapshot.title,
        snapshot.goal,
        snapshot.status,
        snapshot.maxWorkers,
        JSON.stringify(snapshot.workers),
        JSON.stringify(snapshot.boardMessages),
        snapshot.createdAt,
        snapshot.updatedAt
      );
  }

  listSwarmSessions(): SwarmSessionSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT swarm_id, group_id, project_id, coordinator_agent_id, title, goal,
                status, max_workers, workers_json, board_messages_json, created_at, updated_at
           FROM swarm_sessions
          ORDER BY created_at ASC, updated_at ASC`
      )
      .all() as SqlRow[];
    return rows.map(toSwarmSessionSnapshot);
  }

  deleteSwarmSession(swarmId: string): boolean {
    const res = this.db.prepare('DELETE FROM swarm_sessions WHERE swarm_id = ?').run(swarmId);
    return Number(res.changes) > 0;
  }

  // ---------------------------------------------------------------------------
  // 9. Persistent Session Messages & Clean UI History Hydration
  // ---------------------------------------------------------------------------

  getLastSessionWriteCount(): number {
    return this.lastSessionWriteCount;
  }

  private loadPersistedSessionRows(agentId: string): Map<number, CachedSessionMessageRow> {
    const existing = this.persistedMessagesByAgent.get(agentId);
    if (existing) {
      return existing;
    }
    const rows = this.db
      .prepare(
        `SELECT seq_order, message_id, run_id, model_id, origin_provider,
                role, turn_index, blocks_json, created_at
           FROM session_messages
          WHERE agent_id = ?
          ORDER BY seq_order ASC`
      )
      .all(agentId) as SqlRow[];
    const map = new Map<number, CachedSessionMessageRow>();
    for (const row of rows) {
      const seqOrder = asNumber(row.seq_order, 'seq_order');
      const rawOrigin = asOptionalString(row.origin_provider);
      const originProvider =
        rawOrigin !== undefined && VALID_PROVIDER_FAMILIES.has(rawOrigin as ProviderFamily)
          ? (rawOrigin as ProviderFamily)
          : null;
      map.set(seqOrder, {
        messageId: asString(row.message_id, 'message_id'),
        runId: asOptionalString(row.run_id) ?? null,
        modelId: asOptionalString(row.model_id) ?? null,
        originProvider,
        role: asString(row.role, 'role') as MessageRole,
        turnIndex: asNumber(row.turn_index, 'turn_index'),
        blocksJson: asString(row.blocks_json, 'blocks_json'),
        createdAt: asNumber(row.created_at, 'created_at')
      });
    }
    this.persistedMessagesByAgent.set(agentId, map);
    return map;
  }

  replaceAgentMessages(params: {
    projectId: string;
    agentId: string;
    messages: readonly CanonicalMessage[];
    runId?: string;
    modelId?: string;
  }): void {
    let writeCount = 0;
    this.withTransaction(() => {
      const cachedRows = this.loadPersistedSessionRows(params.agentId);
      const existingMetaById = new Map<
        string,
        { runId: string | null; modelId: string | null; originProvider: ProviderFamily | null }
      >();
      for (const row of cachedRows.values()) {
        existingMetaById.set(row.messageId, {
          runId: row.runId,
          modelId: row.modelId,
          originProvider: row.originProvider
        });
      }

      const upsertStmt = this.db.prepare(
        `INSERT INTO session_messages (
          agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
          role, turn_index, blocks_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id, seq_order) DO UPDATE SET
          project_id = excluded.project_id,
          message_id = excluded.message_id,
          run_id = excluded.run_id,
          model_id = excluded.model_id,
          origin_provider = excluded.origin_provider,
          role = excluded.role,
          turn_index = excluded.turn_index,
          blocks_json = excluded.blocks_json,
          created_at = excluded.created_at`
      );

      const nextCache = new Map<number, CachedSessionMessageRow>();
      for (let i = 0; i < params.messages.length; i += 1) {
        const msg = params.messages[i];
        if (!msg) {
          continue;
        }
        const prevMeta = existingMetaById.get(msg.id);
        const resolvedRunId = prevMeta?.runId ?? inferRunIdFromMessageId(msg.id) ?? params.runId ?? null;
        const resolvedModelId = msg.originModelId ?? prevMeta?.modelId ?? params.modelId ?? null;
        const resolvedOriginProvider = msg.originProvider ?? prevMeta?.originProvider ?? null;
        const blocksJson = JSON.stringify(msg.blocks);

        const nextRow: CachedSessionMessageRow = {
          messageId: msg.id,
          runId: resolvedRunId,
          modelId: resolvedModelId,
          originProvider: resolvedOriginProvider,
          role: msg.role,
          turnIndex: msg.turnIndex,
          blocksJson,
          createdAt: msg.createdAt
        };
        nextCache.set(i, nextRow);

        const prevAtSlot = cachedRows.get(i);
        if (
          prevAtSlot !== undefined &&
          prevAtSlot.messageId === nextRow.messageId &&
          prevAtSlot.runId === nextRow.runId &&
          prevAtSlot.modelId === nextRow.modelId &&
          prevAtSlot.originProvider === nextRow.originProvider &&
          prevAtSlot.role === nextRow.role &&
          prevAtSlot.turnIndex === nextRow.turnIndex &&
          prevAtSlot.blocksJson === nextRow.blocksJson &&
          prevAtSlot.createdAt === nextRow.createdAt
        ) {
          continue;
        }

        upsertStmt.run(
          params.agentId,
          params.projectId,
          i,
          nextRow.messageId,
          nextRow.runId,
          nextRow.modelId,
          nextRow.originProvider,
          nextRow.role,
          nextRow.turnIndex,
          nextRow.blocksJson,
          nextRow.createdAt
        );
        writeCount += 1;
      }

      if (cachedRows.size > params.messages.length) {
        const delRes = this.db
          .prepare('DELETE FROM session_messages WHERE agent_id = ? AND seq_order >= ?')
          .run(params.agentId, params.messages.length);
        writeCount += Number(delRes.changes ?? 0);
      }

      this.persistedMessagesByAgent.set(params.agentId, nextCache);
    });
    this.lastSessionWriteCount = writeCount;
  }

  listAgentMessagesWithMeta(agentId: string): StoredSessionMessage[] {
    const rows = this.db
      .prepare(
        `SELECT agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
                role, turn_index, blocks_json, created_at
           FROM session_messages
          WHERE agent_id = ?
          ORDER BY seq_order ASC`
      )
      .all(agentId) as SqlRow[];
    return rows.map(toStoredSessionMessage);
  }

  listAgentMessages(agentId: string): CanonicalMessage[] {
    return this.listAgentMessagesWithMeta(agentId).map((entry) => entry.message);
  }

  /**
   * Indexed bounded query over canonical `session_messages` supporting turn-range and
   * keyword recall without scanning unrelated sessions.
   */
  queryAgentMessages(
    agentId: string,
    options?: {
      startTurn?: number;
      endTurn?: number;
      query?: string;
      limit?: number;
    }
  ): CanonicalMessage[] {
    const clauses: string[] = ['agent_id = ?'];
    const args: Array<string | number> = [agentId];

    if (options?.startTurn !== undefined && Number.isFinite(options.startTurn)) {
      clauses.push('turn_index >= ?');
      args.push(Math.max(0, Math.floor(options.startTurn)));
    }
    if (options?.endTurn !== undefined && Number.isFinite(options.endTurn)) {
      clauses.push('turn_index <= ?');
      args.push(Math.max(0, Math.floor(options.endTurn)));
    }

    const safeLimit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 20)));
    const trimmedQuery = options?.query?.trim().toLowerCase() ?? '';

    const sql =
      trimmedQuery.length > 0
        ? `SELECT agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
                  role, turn_index, blocks_json, created_at
             FROM session_messages
            WHERE ${clauses.join(' AND ')}
            ORDER BY turn_index ASC, seq_order ASC`
        : `SELECT agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
                  role, turn_index, blocks_json, created_at
             FROM session_messages
            WHERE ${clauses.join(' AND ')}
            ORDER BY turn_index ASC, seq_order ASC
            LIMIT ?`;

    const rows = (
      trimmedQuery.length > 0
        ? this.db.prepare(sql).all(...args)
        : this.db.prepare(sql).all(...args, safeLimit)
    ) as SqlRow[];

    const messages = rows.map((row) => toStoredSessionMessage(row).message);
    if (trimmedQuery.length === 0) {
      return messages;
    }

    const keywords = trimmedQuery.split(/\s+/).filter((token) => token.length > 0);
    const matched: Array<{ msg: CanonicalMessage; score: number }> = [];
    for (const msg of messages) {
      const hay = msg.blocks
        .map((block) => {
          if (block.type === 'text') return block.text;
          if (block.type === 'thinking') return block.thinking;
          if (block.type === 'tool_result') return `${block.toolName} ${block.content}`;
          return `${block.toolName} ${JSON.stringify(block.args)}`;
        })
        .join('\n')
        .toLowerCase();

      let score = 0;
      if (hay.includes(trimmedQuery)) {
        score += 10;
      }
      for (const kw of keywords) {
        if (hay.includes(kw)) {
          score += 2;
        }
      }
      if (score > 0) {
        matched.push({ msg, score });
      }
    }

    matched.sort((a, b) => b.score - a.score || b.msg.turnIndex - a.msg.turnIndex);
    return matched.slice(0, safeLimit).map((item) => item.msg);
  }

  /**
   * Incremental storage hygiene: bounds raw streaming `message.delta` rows in `event_log`
   * for very long-lived projects while NEVER deleting canonical `session_messages` history
   * or structured `run.*` / `turn.*` / `tool.*` audit events.
   */
  pruneOldDeltaEvents(projectId: string, maxEventRows = 25_000): number {
    const safeMax = Math.max(2_000, Math.floor(maxEventRows));
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS total FROM event_log WHERE project_id = ?')
      .get(projectId) as SqlRow | undefined;
    const total = countRow ? asNumber(countRow.total, 'total') : 0;
    if (total <= safeMax) {
      return 0;
    }

    const retainTail = Math.floor(safeMax * 0.7);
    const cutoffRow = this.db
      .prepare(
        `SELECT seq FROM event_log
          WHERE project_id = ?
          ORDER BY seq DESC
          LIMIT 1 OFFSET ?`
      )
      .get(projectId, retainTail) as SqlRow | undefined;
    if (!cutoffRow) {
      return 0;
    }
    const cutoffSeq = asNumber(cutoffRow.seq, 'seq');
    const res = this.db
      .prepare(
        `DELETE FROM event_log
          WHERE project_id = ?
            AND seq < ?
            AND event_type = 'message.delta'`
      )
      .run(projectId, cutoffSeq);
    return Number(res.changes ?? 0);
  }

  /**
   * Builds a clean, chronologically ordered conversation transcript, inspector turn telemetry,
   * and live pending approvals for `session.getHistory` — hydrating from `session_messages`
   * when present and seamlessly recovering legacy pre-v0.2.7 `event_log` chats when absent.
   */
  getAgentHistory(
    projectId: string,
    agentId: string,
    options?: {
      limit?: number;
      livePendingApprovals?: readonly PersistedPendingApproval[];
    }
  ): SessionGetHistoryRpcResult {
    const latestSeq = this.getLatestEventSeq(projectId);
    const storedMessages = this.listAgentMessagesWithMeta(agentId);
    const agentEvents = this.listAgentEvents(projectId, agentId, {
      excludeDeltas: storedMessages.length > 0
    });

    // 1. Reconstruct Inspector turns keyed strictly by (runId, turn) without duplicates
    const inspectorById = new Map<string, PersistedInspectorTurn>();
    const inspectorOrder: string[] = [];
    const modelByRunId = new Map<string, string>();
    let lastRewindSeq = 0;

    for (const env of agentEvents) {
      const payload = env.payload;
      if (payload.type === 'session.rewound') {
        if (env.seq > lastRewindSeq) {
          lastRewindSeq = env.seq;
        }
        continue;
      }
      if (payload.type === 'run.started') {
        modelByRunId.set(env.runId, payload.modelId);
      } else if (payload.type === 'turn.llm_request') {
        const turnId = `${env.runId}-turn-${payload.turn}`;
        if (payload.modelId) {
          modelByRunId.set(env.runId, payload.modelId);
        }
        const existing = inspectorById.get(turnId);
        if (!existing) {
          inspectorOrder.push(turnId);
        }
        inspectorById.set(turnId, {
          id: turnId,
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          turn: payload.turn,
          modelId: payload.modelId ?? modelByRunId.get(env.runId) ?? 'unknown',
          estimatedInputTokens: payload.estimatedInputTokens,
          calibrationFactor: payload.calibrationFactor,
          effectiveContextLimit: payload.effectiveContextLimit ?? 180_000,
          triggerThreshold: payload.triggerThreshold ?? 163_616,
          cacheBreakpoints: [...payload.cacheBreakpoints],
          ...(payload.requestSnapshot !== undefined ? { requestSnapshot: payload.requestSnapshot } : {}),
          ...(payload.projection !== undefined ? { projection: payload.projection } : {}),
          ...(existing?.usage !== undefined ? { usage: existing.usage } : {}),
          ...(existing?.stopReason !== undefined ? { stopReason: existing.stopReason } : {}),
          ...(existing?.ttftMs !== undefined ? { ttftMs: existing.ttftMs } : {}),
          ...(existing?.totalLatencyMs !== undefined ? { totalLatencyMs: existing.totalLatencyMs } : {}),
          timestamp: env.timestamp
        });
      } else if (payload.type === 'turn.llm_response') {
        const turnId = `${env.runId}-turn-${payload.turn}`;
        const existing = inspectorById.get(turnId);
        if (existing) {
          inspectorById.set(turnId, {
            ...existing,
            usage: payload.usage,
            stopReason: payload.stopReason,
            ttftMs: payload.ttftMs,
            totalLatencyMs: payload.totalLatencyMs
          });
        }
      }
    }

    const inspectorTurns: PersistedInspectorTurn[] = [];
    for (const id of inspectorOrder) {
      const item = inspectorById.get(id);
      if (item) {
        inspectorTurns.push(item);
      }
    }

    // 2. Pending approvals (authoritative live list when available; otherwise exclude resolved/finished runs)
    let pendingApprovals: PersistedPendingApproval[];
    if (options?.livePendingApprovals !== undefined) {
      pendingApprovals = options.livePendingApprovals.map((a) => ({ ...a, args: { ...a.args } }));
    } else {
      const pendingByCallId = new Map<string, PersistedPendingApproval>();
      for (const env of agentEvents) {
        const payload = env.payload;
        if (payload.type === 'tool.approval_required') {
          pendingByCallId.set(payload.callId, {
            callId: payload.callId,
            projectId: env.projectId,
            agentId: env.agentId,
            runId: env.runId,
            toolName: payload.toolName,
            args: { ...payload.args },
            requestedAt: env.timestamp
          });
        } else if (
          payload.type === 'tool.approval_resolved' ||
          payload.type === 'tool.started' ||
          payload.type === 'tool.finished'
        ) {
          pendingByCallId.delete(payload.callId);
        } else if (payload.type === 'run.finished') {
          for (const [callId, entry] of pendingByCallId.entries()) {
            if (entry.runId === env.runId) {
              pendingByCallId.delete(callId);
            }
          }
        }
      }
      pendingApprovals = [...pendingByCallId.values()];
    }

    // 2.5. Reconstruct chronological tool execution steps from tool.started / tool.finished events
    const toolStepsByRunId = new Map<string, PersistedToolStep[]>();
    const toolStepByCallId = new Map<string, PersistedToolStep>();
    for (const env of agentEvents) {
      const payload = env.payload;
      if (payload.type === 'tool.started') {
        const step: PersistedToolStep = {
          callId: payload.callId,
          toolName: payload.toolName,
          args: { ...payload.args },
          status: 'running',
          startedAt: env.timestamp
        };
        let list = toolStepsByRunId.get(env.runId);
        if (!list) {
          list = [];
          toolStepsByRunId.set(env.runId, list);
        }
        list.push(step);
        toolStepByCallId.set(payload.callId, step);
      } else if (payload.type === 'tool.finished') {
        const existing = toolStepByCallId.get(payload.callId);
        if (existing) {
          existing.status = payload.ok ? 'completed' : 'failed';
          existing.ok = payload.ok;
          existing.outputPreview = payload.outputPreview;
          if (payload.diffPreview !== undefined) {
            existing.diffPreview = payload.diffPreview;
          }
          if (payload.filePath !== undefined) {
            existing.filePath = payload.filePath;
          }
          existing.durationMs = payload.durationMs;
          existing.finishedAt = env.timestamp;
        } else {
          const step: PersistedToolStep = {
            callId: payload.callId,
            toolName: payload.toolName,
            args: {},
            status: payload.ok ? 'completed' : 'failed',
            ok: payload.ok,
            outputPreview: payload.outputPreview,
            ...(payload.diffPreview !== undefined ? { diffPreview: payload.diffPreview } : {}),
            ...(payload.filePath !== undefined ? { filePath: payload.filePath } : {}),
            durationMs: payload.durationMs,
            startedAt: Math.max(0, env.timestamp - payload.durationMs),
            finishedAt: env.timestamp
          };
          let list = toolStepsByRunId.get(env.runId);
          if (!list) {
            list = [];
            toolStepsByRunId.set(env.runId, list);
          }
          list.push(step);
          toolStepByCallId.set(payload.callId, step);
        }
      } else if (payload.type === 'run.finished') {
        const steps = toolStepsByRunId.get(env.runId);
        if (steps) {
          for (const step of steps) {
            if (step.status === 'running') {
              step.status = 'failed';
              step.ok = false;
              step.finishedAt = env.timestamp;
            }
          }
        }
      }
    }

    // 3. Build chronological chat transcript
    const chatItems: PersistedChatItem[] = [];

    if (storedMessages.length > 0) {
      interface PendingAssistantCarry {
        steps: PersistedToolStep[];
        thinkingParts: string[];
        lastMessageId: string;
        lastTurn: number;
        modelId?: string;
        createdAt: number;
      }
      const pendingByRunId = new Map<string, PendingAssistantCarry>();
      const attachedCallIds = new Set<string>();

      const flushPendingAssistantForRun = (
        targetRunId: string,
        fallbackTurn: number,
        fallbackModelId: string | undefined,
        fallbackCreatedAt: number
      ): void => {
        const pending = pendingByRunId.get(targetRunId);
        if (!pending || (pending.steps.length === 0 && pending.thinkingParts.length === 0)) {
          return;
        }
        pendingByRunId.delete(targetRunId);
        const combinedThinking = pending.thinkingParts.join('\n\n');
        const resolvedModelId = pending.modelId ?? fallbackModelId;
        chatItems.push({
          id: pending.lastMessageId || `${targetRunId}_tools_${pending.lastTurn || fallbackTurn}`,
          projectId,
          agentId,
          runId: targetRunId,
          role: 'assistant',
          kind: 'chat',
          turn: pending.lastTurn || fallbackTurn,
          ...(combinedThinking.length > 0 ? { thinking: combinedThinking } : {}),
          text: '',
          ...(pending.steps.length > 0 ? { toolSteps: pending.steps } : {}),
          ...(resolvedModelId !== undefined ? { modelId: resolvedModelId } : {}),
          createdAt: pending.createdAt || pending.steps[0]?.startedAt || fallbackCreatedAt
        });
      };

      for (const entry of storedMessages) {
        const msg = entry.message;
        const runId = entry.runId ?? inferRunIdFromMessageId(msg.id) ?? 'persisted';
        const modelId = entry.modelId ?? modelByRunId.get(runId);

        if (msg.role === 'user') {
          // Flush any pending intermediate thinking/tool steps from a prior run before starting a new user turn.
          for (const prevRunId of Array.from(pendingByRunId.keys())) {
            if (prevRunId !== runId) {
              flushPendingAssistantForRun(
                prevRunId,
                Math.max(1, msg.turnIndex - 1),
                modelByRunId.get(prevRunId),
                msg.createdAt
              );
            }
          }

          const text = msg.blocks
            .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join('\n');
          if (text.trim().length > 0 && !text.startsWith('[Session compacted into Tier-2')) {
            chatItems.push({
              id: msg.id,
              projectId,
              agentId,
              runId,
              role: 'user',
              kind: 'chat',
              turn: msg.turnIndex,
              text,
              createdAt: msg.createdAt
            });
          }
        } else if (msg.role === 'assistant') {
          const thinkingParts: string[] = [];
          const textParts: string[] = [];
          const matchedSteps: PersistedToolStep[] = [];
          for (const block of msg.blocks) {
            if (block.type === 'thinking' && block.thinking.length > 0) {
              thinkingParts.push(block.thinking);
            } else if (block.type === 'text' && block.text.length > 0) {
              textParts.push(block.text);
            } else if (block.type === 'tool_call') {
              const step = toolStepByCallId.get(block.callId);
              if (step && !attachedCallIds.has(step.callId)) {
                attachedCallIds.add(step.callId);
                matchedSteps.push(step);
              }
            }
          }
          const thinking = thinkingParts.join('');
          const text = textParts.join('');
          const pending = pendingByRunId.get(runId);
          const carriedSteps = pending?.steps ?? [];
          const carriedThinking = pending?.thinkingParts ?? [];

          if (text.trim().length > 0) {
            pendingByRunId.delete(runId);
            const combinedThinkingParts =
              thinking.length > 0 ? [...carriedThinking, thinking] : carriedThinking;
            const combinedThinking = combinedThinkingParts.join('\n\n');
            const combinedSteps = [...carriedSteps, ...matchedSteps];
            chatItems.push({
              id: msg.id,
              projectId,
              agentId,
              runId,
              role: 'assistant',
              kind: 'chat',
              turn: msg.turnIndex,
              ...(combinedThinking.length > 0 ? { thinking: combinedThinking } : {}),
              text,
              ...(combinedSteps.length > 0 ? { toolSteps: combinedSteps } : {}),
              ...(modelId !== undefined ? { modelId } : {}),
              createdAt: pending?.createdAt ?? msg.createdAt
            });
          } else if (matchedSteps.length > 0 || thinking.length > 0) {
            pendingByRunId.set(runId, {
              steps: [...carriedSteps, ...matchedSteps],
              thinkingParts:
                thinking.length > 0 ? [...carriedThinking, thinking] : carriedThinking,
              lastMessageId: msg.id,
              lastTurn: msg.turnIndex,
              ...(modelId !== undefined
                ? { modelId }
                : pending?.modelId !== undefined
                  ? { modelId: pending.modelId }
                  : {}),
              createdAt: pending?.createdAt ?? msg.createdAt
            });
          }
        }
      }

      // Flush any intermediate thinking/tool steps for runs that ended without emitting visible text.
      for (const runId of Array.from(pendingByRunId.keys())) {
        const lastTurn = chatItems.reduce((m, item) => Math.max(m, item.turn), 0) || 1;
        flushPendingAssistantForRun(runId, lastTurn, modelByRunId.get(runId), Date.now());
      }
      const persistedRunIds = new Set<string>();
      for (const entry of storedMessages) {
        const rId = entry.runId ?? inferRunIdFromMessageId(entry.message.id);
        if (rId) {
          persistedRunIds.add(rId);
        }
      }
      for (const [runId, allRunSteps] of toolStepsByRunId.entries()) {
        if (lastRewindSeq > 0 && !persistedRunIds.has(runId)) {
          continue;
        }
        const unattached = allRunSteps.filter((step) => !attachedCallIds.has(step.callId));
        if (unattached.length === 0) {
          continue;
        }
        const existingAssistant = [...chatItems]
          .reverse()
          .find((item) => item.runId === runId && item.role === 'assistant');
        if (existingAssistant) {
          existingAssistant.toolSteps = [
            ...(existingAssistant.toolSteps ?? []),
            ...unattached
          ];
        } else {
          const lastTurn = chatItems.reduce((m, item) => Math.max(m, item.turn), 0) || 1;
          const runModelId = modelByRunId.get(runId);
          chatItems.push({
            id: `${runId}_tools_${lastTurn}`,
            projectId,
            agentId,
            runId,
            role: 'assistant',
            kind: 'chat',
            turn: lastTurn,
            text: '',
            toolSteps: unattached,
            ...(runModelId !== undefined ? { modelId: runModelId } : {}),
            createdAt: unattached[0]?.startedAt ?? Date.now()
          });
        }
      }

      // If the very latest run failed or aborted without producing assistant output,
      // append its user prompt (if rolled back from session_messages) and status card so Retry works.
      const lastEvent = agentEvents[agentEvents.length - 1];
      if (lastEvent) {
        const latestRunEvents = agentEvents.filter((ev) => ev.runId === lastEvent.runId);
        const latestFinish = [...latestRunEvents]
          .reverse()
          .find((ev) => ev.payload.type === 'run.finished');
        if (
          latestFinish &&
          latestFinish.payload.type === 'run.finished' &&
          (latestFinish.payload.status === 'failed' || latestFinish.payload.status === 'aborted')
        ) {
          const latestRunHasAssistant = chatItems.some(
            (item) => item.runId === lastEvent.runId && item.role === 'assistant'
          );
          const latestUserEv = latestRunEvents.find((ev) => ev.payload.type === 'message.user');
          const latestUserPayload =
            latestUserEv && latestUserEv.payload.type === 'message.user'
              ? latestUserEv.payload
              : undefined;
          if (
            latestUserEv &&
            latestUserPayload &&
            !chatItems.some((item) => item.id === latestUserPayload.messageId)
          ) {
            chatItems.push({
              id: latestUserPayload.messageId,
              projectId,
              agentId,
              runId: latestUserEv.runId,
              role: 'user',
              kind: 'chat',
              turn: latestUserPayload.turn,
              text: latestUserPayload.text,
              createdAt: latestUserEv.timestamp
            });
          }
          const maxTurn = chatItems.reduce((m, item) => Math.max(m, item.turn), 0) || 1;
          if (latestFinish.payload.status === 'failed') {
            const detail =
              latestFinish.payload.error?.trim() || 'Model request failed with an unknown error.';
            chatItems.push({
              id: `run-err-${latestFinish.runId}-${latestFinish.seq}`,
              projectId,
              agentId,
              runId: latestFinish.runId,
              role: 'system',
              kind: 'error',
              turn: maxTurn,
              text: detail,
              errorDetail: detail,
              createdAt: latestFinish.timestamp
            });
          } else if (!latestRunHasAssistant) {
            chatItems.push({
              id: `run-abort-${latestFinish.runId}-${latestFinish.seq}`,
              projectId,
              agentId,
              runId: latestFinish.runId,
              role: 'system',
              kind: 'aborted',
              turn: maxTurn,
              text: 'Generation stopped.',
              createdAt: latestFinish.timestamp
            });
          }
        }
      }
    } else if (agentEvents.length > 0 && lastRewindSeq === 0) {
      // Legacy pre-v0.2.7 fallback: reconstruct distinct runs from event_log without merging across runIds.
      interface RunBucket {
        runId: string;
        modelId?: string;
        userMessage?: { id: string; text: string; createdAt: number };
        assistantTurns: Map<number, { thinking: string; text: string; createdAt: number }>;
        assistantTurnOrder: number[];
        fallbackEvents: EventEnvelope[];
        finishEvent?: EventEnvelope;
      }

      const runOrder: string[] = [];
      const runsById = new Map<string, RunBucket>();

      const getBucket = (runId: string): RunBucket => {
        let bucket = runsById.get(runId);
        if (!bucket) {
          bucket = {
            runId,
            assistantTurns: new Map(),
            assistantTurnOrder: [],
            fallbackEvents: []
          };
          runsById.set(runId, bucket);
          runOrder.push(runId);
        }
        return bucket;
      };

      for (const env of agentEvents) {
        const bucket = getBucket(env.runId);
        const payload = env.payload;
        if (payload.type === 'run.started') {
          bucket.modelId = payload.modelId;
        } else if (payload.type === 'message.user') {
          bucket.userMessage = {
            id: payload.messageId,
            text: payload.text,
            createdAt: env.timestamp
          };
        } else if (payload.type === 'turn.llm_request') {
          if (payload.modelId) {
            bucket.modelId = payload.modelId;
          }
          if (!bucket.userMessage) {
            const recoveredPrompt = extractLastUserPromptFromRequestSnapshot(payload.requestSnapshot);
            if (recoveredPrompt) {
              bucket.userMessage = {
                id: `${env.runId}_recovered_user`,
                text: recoveredPrompt,
                createdAt: env.timestamp
              };
            }
          }
        } else if (payload.type === 'message.delta') {
          let turnAcc = bucket.assistantTurns.get(payload.turn);
          if (!turnAcc) {
            turnAcc = { thinking: '', text: '', createdAt: env.timestamp };
            bucket.assistantTurns.set(payload.turn, turnAcc);
            bucket.assistantTurnOrder.push(payload.turn);
          }
          if (payload.channel === 'thinking') {
            turnAcc.thinking += payload.delta;
          } else {
            turnAcc.text += payload.delta;
          }
        } else if (payload.type === 'bridge.fallback') {
          bucket.fallbackEvents.push(env);
        } else if (payload.type === 'run.finished') {
          bucket.finishEvent = env;
        }
      }

      // Skip historical superseded failure-only runs when later runs succeeded
      const lastSucceededRunIndex = runOrder.reduce((lastIdx, runId, idx) => {
        const b = runsById.get(runId);
        if (b && b.assistantTurnOrder.length > 0) {
          return idx;
        }
        return lastIdx;
      }, -1);

      let displayTurn = 0;
      for (let i = 0; i < runOrder.length; i += 1) {
        const runId = runOrder[i];
        if (!runId) continue;
        const bucket = runsById.get(runId);
        if (!bucket) continue;
        const hasAssistant = bucket.assistantTurnOrder.length > 0;
        const isLastRun = i === runOrder.length - 1;

        if (!hasAssistant && lastSucceededRunIndex > i) {
          // Hide old pre-fix failed runs once later turns succeeded
          continue;
        }

        displayTurn += 1;
        if (bucket.userMessage) {
          chatItems.push({
            id: bucket.userMessage.id,
            projectId,
            agentId,
            runId,
            role: 'user',
            kind: 'chat',
            turn: displayTurn,
            text: bucket.userMessage.text,
            createdAt: bucket.userMessage.createdAt
          });
        }

        for (const fb of bucket.fallbackEvents) {
          if (fb.payload.type === 'bridge.fallback') {
            chatItems.push({
              id: `fallback-${fb.runId}-${fb.seq}`,
              projectId,
              agentId,
              runId,
              role: 'system',
              kind: 'bridge_fallback',
              turn: displayTurn,
              text: `Automatic fallback from ${fb.payload.fromEngine} to native model ${fb.payload.toModelId} (${fb.payload.reason}): ${fb.payload.detail}`,
              fallbackNotice: {
                fromEngine: fb.payload.fromEngine,
                toModelId: fb.payload.toModelId,
                reason: fb.payload.reason,
                detail: fb.payload.detail
              },
              createdAt: fb.timestamp
            });
          }
        }

        const runSteps = toolStepsByRunId.get(runId);
        const carriedThinking: string[] = [];
        let carriedCreatedAt: number | undefined;
        let carriedRawTurn: number | undefined;
        let emittedTextCount = 0;
        let lastEmittedAssistantIdx = -1;

        for (let tIdx = 0; tIdx < bucket.assistantTurnOrder.length; tIdx += 1) {
          const rawTurn = bucket.assistantTurnOrder[tIdx];
          if (rawTurn === undefined) {
            continue;
          }
          const acc = bucket.assistantTurns.get(rawTurn);
          if (!acc || (acc.text.trim().length === 0 && acc.thinking.length === 0)) {
            continue;
          }
          if (acc.text.trim().length === 0) {
            if (acc.thinking.length > 0) {
              carriedThinking.push(acc.thinking);
              carriedCreatedAt ??= acc.createdAt;
              carriedRawTurn = rawTurn;
            }
            continue;
          }
          const combinedThinkingParts =
            acc.thinking.length > 0 ? [...carriedThinking, acc.thinking] : [...carriedThinking];
          const combinedThinking = combinedThinkingParts.join('\n\n');
          const createdAt = carriedCreatedAt ?? acc.createdAt;
          carriedThinking.length = 0;
          carriedCreatedAt = undefined;
          carriedRawTurn = undefined;
          emittedTextCount += 1;
          chatItems.push({
            id: `stream-${agentId}-${runId}-${rawTurn}`,
            projectId,
            agentId,
            runId,
            role: 'assistant',
            kind: 'chat',
            turn: displayTurn,
            ...(combinedThinking.length > 0 ? { thinking: combinedThinking } : {}),
            text: acc.text,
            ...(bucket.modelId !== undefined ? { modelId: bucket.modelId } : {}),
            createdAt
          });
          lastEmittedAssistantIdx = chatItems.length - 1;
        }

        if (carriedThinking.length > 0) {
          chatItems.push({
            id: `stream-${agentId}-${runId}-${carriedRawTurn ?? 'thinking'}`,
            projectId,
            agentId,
            runId,
            role: 'assistant',
            kind: 'chat',
            turn: displayTurn,
            thinking: carriedThinking.join('\n\n'),
            text: '',
            ...(runSteps && runSteps.length > 0 ? { toolSteps: runSteps } : {}),
            ...(bucket.modelId !== undefined ? { modelId: bucket.modelId } : {}),
            createdAt: carriedCreatedAt ?? runSteps?.[0]?.startedAt ?? Date.now()
          });
        } else if (runSteps && runSteps.length > 0) {
          if (emittedTextCount > 0 && lastEmittedAssistantIdx >= 0) {
            const target = chatItems[lastEmittedAssistantIdx];
            if (target) {
              target.toolSteps = runSteps;
            }
          } else {
            chatItems.push({
              id: `stream-${agentId}-${runId}-tools`,
              projectId,
              agentId,
              runId,
              role: 'assistant',
              kind: 'chat',
              turn: displayTurn,
              text: '',
              toolSteps: runSteps,
              ...(bucket.modelId !== undefined ? { modelId: bucket.modelId } : {}),
              createdAt: runSteps[0]?.startedAt ?? Date.now()
            });
          }
        }

        if (isLastRun && bucket.finishEvent && bucket.finishEvent.payload.type === 'run.finished') {
          if (bucket.finishEvent.payload.status === 'failed') {
            const detail =
              bucket.finishEvent.payload.error?.trim() || 'Model request failed with an unknown error.';
            chatItems.push({
              id: `run-err-${bucket.finishEvent.runId}-${bucket.finishEvent.seq}`,
              projectId,
              agentId,
              runId,
              role: 'system',
              kind: 'error',
              turn: displayTurn,
              text: detail,
              errorDetail: detail,
              createdAt: bucket.finishEvent.timestamp
            });
          } else if (bucket.finishEvent.payload.status === 'aborted' && !hasAssistant) {
            chatItems.push({
              id: `run-abort-${bucket.finishEvent.runId}-${bucket.finishEvent.seq}`,
              projectId,
              agentId,
              runId,
              role: 'system',
              kind: 'aborted',
              turn: displayTurn,
              text: 'Generation stopped.',
              createdAt: bucket.finishEvent.timestamp
            });
          }
        }
      }
    }

    const boundedMessages =
      options?.limit !== undefined && options.limit > 0 && chatItems.length > options.limit
        ? chatItems.slice(chatItems.length - Math.floor(options.limit))
        : chatItems;

    return {
      projectId,
      agentId,
      latestSeq,
      messages: boundedMessages,
      inspectorTurns,
      pendingApprovals
    };
  }
}
