import type { AgentPlanSnapshot, AgentPlanStep } from '@fugue/protocol';
import { asNumber, asOptionalString, asString, type DbConnection } from './db-connection.js';
import type { SqlRow, StoredMessageCheckpoint } from './types.js';

export class CheckpointsRepo {
  constructor(private readonly conn: DbConnection) {}

  upsertMessageCheckpoint(cp: StoredMessageCheckpoint): void {
    this.conn
      .prepare(
        `INSERT INTO message_checkpoints (
           agent_id, message_id, project_id, workspace_root, tree_hash, file_count, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(agent_id, message_id) DO UPDATE SET
           workspace_root = excluded.workspace_root,
           tree_hash = excluded.tree_hash,
           file_count = excluded.file_count,
           created_at = excluded.created_at`
      )
      .run(
        cp.agentId,
        cp.messageId,
        cp.projectId,
        cp.workspaceRoot,
        cp.treeHash,
        cp.fileCount,
        cp.createdAt
      );
  }

  getMessageCheckpoint(agentId: string, messageId: string): StoredMessageCheckpoint | undefined {
    const row = this.conn
      .prepare(
        `SELECT agent_id, message_id, project_id, workspace_root, tree_hash, file_count, created_at
           FROM message_checkpoints
          WHERE agent_id = ? AND message_id = ?`
      )
      .get(agentId, messageId) as SqlRow | undefined;
    if (!row) {
      return undefined;
    }
    return {
      agentId: asString(row.agent_id, 'agent_id'),
      messageId: asString(row.message_id, 'message_id'),
      projectId: asString(row.project_id, 'project_id'),
      workspaceRoot: asString(row.workspace_root, 'workspace_root'),
      treeHash: asString(row.tree_hash, 'tree_hash'),
      fileCount: asNumber(row.file_count, 'file_count'),
      createdAt: asNumber(row.created_at, 'created_at')
    };
  }

  listAgentCheckpointMessageIds(agentId: string): Set<string> {
    const rows = this.conn
      .prepare('SELECT message_id FROM message_checkpoints WHERE agent_id = ?')
      .all(agentId) as SqlRow[];
    const ids = new Set<string>();
    for (const r of rows) {
      ids.add(asString(r.message_id, 'message_id'));
    }
    return ids;
  }

  deleteAgentCheckpointsForMessages(agentId: string, messageIds: readonly string[]): void {
    if (messageIds.length === 0) {
      return;
    }
    this.conn.withTransaction(() => {
      const del = this.conn.prepare(
        'DELETE FROM message_checkpoints WHERE agent_id = ? AND message_id = ?'
      );
      for (const msgId of messageIds) {
        del.run(agentId, msgId);
      }
    });
  }

  upsertAgentPlan(projectId: string, plan: AgentPlanSnapshot): void {
    this.conn
      .prepare(
        `INSERT INTO agent_plans (
           agent_id, project_id, title, steps_json, awaiting_approval, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET
           project_id = excluded.project_id,
           title = excluded.title,
           steps_json = excluded.steps_json,
           awaiting_approval = excluded.awaiting_approval,
           updated_at = excluded.updated_at`
      )
      .run(
        plan.agentId,
        projectId,
        plan.title ?? null,
        JSON.stringify(plan.steps),
        plan.awaitingApproval ? 1 : 0,
        plan.updatedAt
      );
  }

  getAgentPlan(agentId: string): AgentPlanSnapshot | undefined {
    const row = this.conn
      .prepare(
        `SELECT agent_id, title, steps_json, awaiting_approval, updated_at
           FROM agent_plans
          WHERE agent_id = ?`
      )
      .get(agentId) as SqlRow | undefined;
    if (!row) {
      return undefined;
    }
    let steps: AgentPlanStep[] = [];
    try {
      const parsed = JSON.parse(asString(row.steps_json, 'steps_json')) as unknown;
      if (Array.isArray(parsed)) {
        steps = parsed as AgentPlanStep[];
      }
    } catch {
      steps = [];
    }
    const title = asOptionalString(row.title);
    const awaitingApproval = asNumber(row.awaiting_approval, 'awaiting_approval') === 1;
    return {
      agentId: asString(row.agent_id, 'agent_id'),
      ...(title !== undefined ? { title } : {}),
      steps,
      ...(awaitingApproval ? { awaitingApproval: true } : {}),
      updatedAt: asNumber(row.updated_at, 'updated_at')
    };
  }

  clearAgentPlan(agentId: string): void {
    this.conn.prepare('DELETE FROM agent_plans WHERE agent_id = ?').run(agentId);
  }
}
