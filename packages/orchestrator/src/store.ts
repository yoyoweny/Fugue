import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createEventEnvelope,
  type AgentEngineType,
  type AgentEventPayload,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AgentUpdateConfigRpcParams,
  type BlackboardTask,
  type BoardMessage,
  type CollabGroup,
  type CollabGroupMember,
  type EventEnvelope,
  type ProjectWorkspace,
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

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  project_id          TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  workspace_root      TEXT NOT NULL UNIQUE,
  created_at          INTEGER NOT NULL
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

CREATE INDEX IF NOT EXISTS idx_agents_project ON agents(project_id);
CREATE INDEX IF NOT EXISTS idx_collab_groups_project_status ON collab_groups(project_id, status);
CREATE INDEX IF NOT EXISTS idx_collab_members_agent ON collab_group_members(agent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_group_status ON blackboard_tasks(group_id, status);
CREATE INDEX IF NOT EXISTS idx_board_messages_group_seq ON board_messages(group_id, msg_seq);
CREATE INDEX IF NOT EXISTS idx_event_log_project_seq ON event_log(project_id, seq);
`;

/**
 * Embedded SQLite WAL persistence layer for Layer 2 multi-project isolation,
 * intent-driven collaboration groups, blackboard task DAGs, directed board
 * messaging with per-agent read cursors, and ordered project event logs.
 */
export class OrchestratorStore {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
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
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA_SQL);
    // Idempotent additive migration for databases created prior to v0.2.2
    const agentColumns = this.db.prepare('PRAGMA table_info(agents)').all() as SqlRow[];
    if (!agentColumns.some((col) => col.name === 'base_branch')) {
      this.db.exec('ALTER TABLE agents ADD COLUMN base_branch TEXT;');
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
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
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
    const res = this.db.prepare('DELETE FROM projects WHERE project_id = ?').run(projectId);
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
          isolation_mode, base_branch, worktree_path, worktree_branch, lifecycle_state, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        agent.lifecycleState,
        agent.createdAt
      );
    return { ...agent };
  }

  getAgent(agentId: string): AgentInstanceSummary | undefined {
    const row = this.db
      .prepare(
        `SELECT agent_id, project_id, display_name, engine_type, model_id,
                isolation_mode, base_branch, worktree_path, worktree_branch, lifecycle_state, created_at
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
                isolation_mode, base_branch, worktree_path, worktree_branch, lifecycle_state, created_at
           FROM agents
          WHERE project_id = ?
          ORDER BY created_at ASC, agent_id ASC`
      )
      .all(projectId) as SqlRow[];
    return rows.map(toAgentInstanceSummary);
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

    this.db
      .prepare(
        `UPDATE agents
            SET display_name = ?,
                engine_type = ?,
                model_id = ?,
                isolation_mode = ?
          WHERE agent_id = ?`
      )
      .run(nextDisplayName, nextEngineType, nextModelId, nextIsolationMode, params.agentId);

    return this.getAgent(params.agentId);
  }

  deleteAgent(agentId: string): boolean {
    return this.withTransaction(() => {
      if (!this.getAgent(agentId)) {
        return false;
      }
      // Explicitly null/clean all referencing tables so deletion never trips FK constraints.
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
      const res = this.db.prepare('DELETE FROM agents WHERE agent_id = ?').run(agentId);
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
      const row = this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM event_log WHERE project_id = ?')
        .get(params.projectId) as SqlRow | undefined;
      const nextSeq = (row ? asNumber(row.max_seq, 'max_seq') : 0) + 1;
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

  listEventsSince(projectId: string, lastSeenSeq: number, limit?: number): EventEnvelope[] {
    const safeLastSeen = Number.isFinite(lastSeenSeq) && lastSeenSeq > 0 ? Math.floor(lastSeenSeq) : 0;
    const baseSql = `SELECT project_id, seq, agent_id, group_id, run_id, event_type, payload_json, created_at
                       FROM event_log
                      WHERE project_id = ? AND seq > ?
                      ORDER BY seq ASC`;
    const rows = (
      limit !== undefined && limit > 0
        ? this.db.prepare(`${baseSql} LIMIT ?`).all(projectId, safeLastSeen, Math.floor(limit))
        : this.db.prepare(baseSql).all(projectId, safeLastSeen)
    ) as SqlRow[];
    return rows.map(toEventEnvelope);
  }

  getLatestEventSeq(projectId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM event_log WHERE project_id = ?')
      .get(projectId) as SqlRow | undefined;
    return row ? asNumber(row.max_seq, 'max_seq') : 0;
  }
}
