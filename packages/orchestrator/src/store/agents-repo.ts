import {
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  resolveEnginePeerCollabCapability,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AgentUpdateConfigRpcParams,
  type ExecutionPermissionMode,
  type ReasoningEffortLevel,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import { asNumber, type DbConnection } from './db-connection.js';
import { toAgentInstanceSummary } from './row-mappers.js';
import type { InterruptedAgentClaim, SqlRow } from './types.js';

export class AgentsRepo {
  constructor(private readonly conn: DbConnection) {}

  insertAgent(agent: AgentInstanceSummary): AgentInstanceSummary {
    this.conn
      .prepare(
        `INSERT INTO agents (
          agent_id, project_id, display_name, engine_type, model_id, provider_id,
          isolation_mode, base_branch, worktree_path, worktree_branch, reasoning_effort, permission_mode, archived_at, lifecycle_state, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        agent.agentId,
        agent.projectId,
        agent.displayName,
        agent.engineType,
        agent.modelId,
        agent.providerId ?? null,
        agent.isolationMode,
        agent.baseBranch ?? null,
        agent.worktreePath ?? null,
        agent.worktreeBranch ?? null,
        agent.reasoningEffort ?? null,
        agent.permissionMode ?? null,
        agent.archivedAt ?? null,
        agent.lifecycleState,
        agent.createdAt
      );
    return {
      ...agent,
      peerCollabCapability:
        agent.peerCollabCapability ?? resolveEnginePeerCollabCapability(agent.engineType)
    };
  }

  getAgent(agentId: string): AgentInstanceSummary | undefined {
    const row = this.conn
      .prepare(
        `SELECT agent_id, project_id, display_name, engine_type, model_id, provider_id,
                isolation_mode, base_branch, worktree_path, worktree_branch, reasoning_effort, permission_mode, archived_at, lifecycle_state, created_at
           FROM agents
          WHERE agent_id = ?`
      )
      .get(agentId) as SqlRow | undefined;
    return row ? toAgentInstanceSummary(row) : undefined;
  }

  listProjectAgents(projectId: string): AgentInstanceSummary[] {
    const rows = this.conn
      .prepare(
        `SELECT agent_id, project_id, display_name, engine_type, model_id, provider_id,
                isolation_mode, base_branch, worktree_path, worktree_branch, reasoning_effort, permission_mode, archived_at, lifecycle_state, created_at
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
    const res = this.conn
      .prepare(
        `UPDATE agents
            SET lifecycle_state = 'WAITING'
          WHERE lifecycle_state IN ('WORKING', 'AWAITING_APPROVAL')`
      )
      .run();
    return Number(res.changes);
  }

  /**
   * Atomically claims all agents left in `WORKING` or `AWAITING_APPROVAL` before an app update
   * or daemon restart, transitions them to `WAITING` in SQLite, and returns their prior state
   * and latest persisted activity timestamp so `AgentSessionHost` can seamlessly auto-resume
   * eligible recent runs.
   */
  claimInterruptedAgents(): InterruptedAgentClaim[] {
    return this.conn.withTransaction(() => {
      const rows = this.conn
        .prepare(
          `SELECT a.*,
                  (SELECT MAX(sm.created_at) FROM session_messages sm WHERE sm.agent_id = a.agent_id) AS latest_msg_at,
                  (SELECT MAX(el.created_at) FROM event_log el WHERE el.project_id = a.project_id AND el.agent_id = a.agent_id) AS latest_event_at
             FROM agents a
            WHERE a.lifecycle_state IN ('WORKING', 'AWAITING_APPROVAL')
            ORDER BY a.created_at ASC, a.agent_id ASC`
        )
        .all() as SqlRow[];

      if (rows.length === 0) {
        return [];
      }

      this.conn
        .prepare(
          `UPDATE agents
              SET lifecycle_state = 'WAITING'
            WHERE lifecycle_state IN ('WORKING', 'AWAITING_APPROVAL')`
        )
        .run();

      return rows.map((row) => {
        const previous = toAgentInstanceSummary(row);
        const previousLifecycleState =
          previous.lifecycleState === 'AWAITING_APPROVAL' ? 'AWAITING_APPROVAL' : 'WORKING';
        const latestMsgAt =
          row.latest_msg_at !== null && row.latest_msg_at !== undefined
            ? asNumber(row.latest_msg_at, 'latest_msg_at')
            : undefined;
        const latestEventAt =
          row.latest_event_at !== null && row.latest_event_at !== undefined
            ? asNumber(row.latest_event_at, 'latest_event_at')
            : undefined;
        const latestMessageCreatedAt =
          latestMsgAt !== undefined && latestEventAt !== undefined
            ? Math.max(latestMsgAt, latestEventAt)
            : (latestMsgAt ?? latestEventAt);
        return {
          agent: {
            ...previous,
            lifecycleState: 'WAITING'
          },
          previousLifecycleState,
          ...(latestMessageCreatedAt !== undefined ? { latestMessageCreatedAt } : {})
        };
      });
    });
  }

  updateAgentLifecycleState(
    agentId: string,
    lifecycleState: AgentLifecycleState
  ): AgentInstanceSummary | undefined {
    this.conn
      .prepare('UPDATE agents SET lifecycle_state = ? WHERE agent_id = ?')
      .run(lifecycleState, agentId);
    return this.getAgent(agentId);
  }

  private resolveEffectiveWorkspaceCwd(
    projectId: string,
    isolationMode: WorkspaceIsolationMode,
    worktreePath: string | null | undefined
  ): string | null {
    if (isolationMode === 'git_worktree' && worktreePath) {
      return worktreePath;
    }
    const projRow = this.conn
      .prepare('SELECT workspace_root FROM projects WHERE project_id = ?')
      .get(projectId) as SqlRow | undefined;
    return projRow && typeof projRow.workspace_root === 'string' ? projRow.workspace_root : null;
  }

  private invalidateEngineHandlesForWorkspaceChange(
    agentId: string,
    effectiveCwd: string | null,
    now: number
  ): void {
    // Atomically invalidate stale ACP session handles & sync cwd to the new effective workspace root.
    this.conn
      .prepare(
        `UPDATE session_engine_handles
            SET acp_session_id = NULL,
                last_synced_turn = 0,
                cwd = COALESCE(?, cwd),
                updated_at = ?
          WHERE agent_id = ?`
      )
      .run(effectiveCwd, now, agentId);
  }

  updateAgentWorktree(
    agentId: string,
    params: {
      isolationMode: WorkspaceIsolationMode;
      worktreePath?: string | null;
      worktreeBranch?: string | null;
    }
  ): AgentInstanceSummary | undefined {
    return this.conn.withTransaction(() => {
      const existing = this.getAgent(agentId);
      if (!existing) {
        return undefined;
      }
      this.conn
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

      const effectiveCwd = this.resolveEffectiveWorkspaceCwd(
        existing.projectId,
        params.isolationMode,
        params.worktreePath
      );
      this.invalidateEngineHandlesForWorkspaceChange(agentId, effectiveCwd, Date.now());

      return this.getAgent(agentId);
    });
  }

  updateAgentConfig(
    params: AgentUpdateConfigRpcParams,
    now = Date.now()
  ): AgentInstanceSummary | undefined {
    return this.conn.withTransaction(() => {
      const existing = this.getAgent(params.agentId);
      if (!existing) {
        return undefined;
      }

      const nextDisplayName = params.displayName ?? existing.displayName;
      const nextEngineType = params.engineType ?? existing.engineType;
      const nextModelId = params.modelId ?? existing.modelId;
      const nextProviderId: string | undefined =
        nextEngineType !== 'native'
          ? undefined
          : params.providerId !== undefined
            ? params.providerId.trim().toLowerCase() || undefined
            : params.modelId !== undefined && params.modelId !== existing.modelId
              ? undefined
              : existing.providerId;
      const nextIsolationMode = params.isolationMode ?? existing.isolationMode;
      const nextReasoningEffort: ReasoningEffortLevel | undefined =
        params.reasoningEffort !== undefined
          ? normalizeReasoningEffort(params.reasoningEffort)
          : existing.reasoningEffort;
      const nextPermissionMode: ExecutionPermissionMode | undefined =
        params.permissionMode !== undefined
          ? normalizeExecutionPermissionMode(params.permissionMode)
          : existing.permissionMode;
      const nextArchivedAt: number | null =
        params.archived === true
          ? (existing.archivedAt ?? now)
          : params.archived === false
            ? null
            : (existing.archivedAt ?? null);

      this.conn
        .prepare(
          `UPDATE agents
              SET display_name = ?,
                  engine_type = ?,
                  model_id = ?,
                  provider_id = ?,
                  isolation_mode = ?,
                  reasoning_effort = ?,
                  permission_mode = ?,
                  archived_at = ?
            WHERE agent_id = ?`
        )
        .run(
          nextDisplayName,
          nextEngineType,
          nextModelId,
          nextProviderId ?? null,
          nextIsolationMode,
          nextReasoningEffort ?? null,
          nextPermissionMode ?? null,
          nextArchivedAt,
          params.agentId
        );

      if (nextIsolationMode !== existing.isolationMode) {
        const effectiveCwd = this.resolveEffectiveWorkspaceCwd(
          existing.projectId,
          nextIsolationMode,
          existing.worktreePath
        );
        this.invalidateEngineHandlesForWorkspaceChange(params.agentId, effectiveCwd, now);
      }

      return this.getAgent(params.agentId);
    });
  }

  deleteAgent(agentId: string): boolean {
    return this.conn.withTransaction(() => {
      if (!this.getAgent(agentId)) {
        return false;
      }
      // Explicitly null/clean all referencing tables and purge agent event/message history.
      this.conn
        .prepare('UPDATE collab_groups SET lead_agent_id = NULL WHERE lead_agent_id = ?')
        .run(agentId);
      this.conn
        .prepare('UPDATE blackboard_tasks SET assignee_agent_id = NULL WHERE assignee_agent_id = ?')
        .run(agentId);
      this.conn
        .prepare('UPDATE board_messages SET author_agent_id = NULL WHERE author_agent_id = ?')
        .run(agentId);
      this.conn.prepare('DELETE FROM agent_board_cursors WHERE agent_id = ?').run(agentId);
      this.conn.prepare('DELETE FROM collab_group_members WHERE agent_id = ?').run(agentId);
      this.conn.prepare('DELETE FROM swarm_sessions WHERE coordinator_agent_id = ?').run(agentId);
      this.conn.prepare('DELETE FROM session_engine_handles WHERE agent_id = ?').run(agentId);
      this.conn.prepare('DELETE FROM session_messages WHERE agent_id = ?').run(agentId);
      this.conn.prepare('DELETE FROM event_log WHERE agent_id = ?').run(agentId);
      const res = this.conn.prepare('DELETE FROM agents WHERE agent_id = ?').run(agentId);
      return Number(res.changes) > 0;
    });
  }
}
