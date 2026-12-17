import type {
  SwarmSessionSnapshot,
  SwarmWorkerState,
  SwarmWorkerStatus,
  SwarmWorkspaceMode
} from '@fugue/protocol';
import { asNumber, asString, type DbConnection } from './db-connection.js';
import { toSwarmSessionSnapshot } from './row-mappers.js';
import type { SqlRow } from './types.js';

export class SwarmRepo {
  constructor(private readonly conn: DbConnection) {}

  upsertSwarmSession(snapshot: SwarmSessionSnapshot): void {
    this.conn.withTransaction(() => {
      this.conn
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

      const upsertWorker = this.conn.prepare(
        `INSERT INTO swarm_workers (
           swarm_id, worker_name, agent_id, role_directive, model_id,
           state, workspace_mode, tokens_used, turns_completed, last_board_seq, sort_order
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(swarm_id, worker_name) DO UPDATE SET
           agent_id = excluded.agent_id,
           role_directive = excluded.role_directive,
           model_id = excluded.model_id,
           state = excluded.state,
           workspace_mode = excluded.workspace_mode,
           tokens_used = excluded.tokens_used,
           turns_completed = excluded.turns_completed,
           last_board_seq = excluded.last_board_seq,
           sort_order = excluded.sort_order`
      );

      const nextNames = new Set<string>();
      snapshot.workers.forEach((w, idx) => {
        nextNames.add(w.name);
        upsertWorker.run(
          snapshot.swarmId,
          w.name,
          w.agentId,
          w.roleDirective,
          w.modelId,
          w.state,
          w.workspaceMode,
          w.tokensUsed,
          w.turnsCompleted,
          w.lastBoardSeq ?? null,
          idx
        );
      });

      if (nextNames.size === 0) {
        this.conn.prepare('DELETE FROM swarm_workers WHERE swarm_id = ?').run(snapshot.swarmId);
      } else {
        const existingRows = this.conn
          .prepare('SELECT worker_name FROM swarm_workers WHERE swarm_id = ?')
          .all(snapshot.swarmId) as SqlRow[];
        const delWorker = this.conn.prepare(
          'DELETE FROM swarm_workers WHERE swarm_id = ? AND worker_name = ?'
        );
        for (const r of existingRows) {
          const workerName = asString(r.worker_name, 'worker_name');
          if (!nextNames.has(workerName)) {
            delWorker.run(snapshot.swarmId, workerName);
          }
        }
      }
    });
  }

  listSwarmWorkers(swarmId: string): SwarmWorkerStatus[] {
    const rows = this.conn
      .prepare(
        `SELECT worker_name, agent_id, role_directive, model_id, state,
                workspace_mode, tokens_used, turns_completed, last_board_seq
           FROM swarm_workers
          WHERE swarm_id = ?
          ORDER BY sort_order ASC, worker_name ASC`
      )
      .all(swarmId) as SqlRow[];
    return rows.map((r) => {
      const lastBoardSeq =
        r.last_board_seq !== null && r.last_board_seq !== undefined
          ? asNumber(r.last_board_seq, 'last_board_seq')
          : undefined;
      return {
        agentId: asString(r.agent_id, 'agent_id'),
        name: asString(r.worker_name, 'worker_name'),
        roleDirective: asString(r.role_directive, 'role_directive'),
        modelId: asString(r.model_id, 'model_id'),
        state: asString(r.state, 'state') as SwarmWorkerState,
        workspaceMode: asString(r.workspace_mode, 'workspace_mode') as SwarmWorkspaceMode,
        tokensUsed: asNumber(r.tokens_used, 'tokens_used'),
        turnsCompleted: asNumber(r.turns_completed, 'turns_completed'),
        ...(lastBoardSeq !== undefined ? { lastBoardSeq } : {})
      };
    });
  }

  private hydrateSnapshot(row: SqlRow): SwarmSessionSnapshot {
    const snap = toSwarmSessionSnapshot(row);
    const tableWorkers = this.listSwarmWorkers(snap.swarmId);
    if (tableWorkers.length > 0) {
      snap.workers = tableWorkers;
    }
    return snap;
  }

  getSwarmSession(swarmId: string): SwarmSessionSnapshot | undefined {
    const row = this.conn
      .prepare(
        `SELECT swarm_id, group_id, project_id, coordinator_agent_id, title, goal,
                status, max_workers, workers_json, board_messages_json, created_at, updated_at
           FROM swarm_sessions
          WHERE swarm_id = ?`
      )
      .get(swarmId) as SqlRow | undefined;
    return row ? this.hydrateSnapshot(row) : undefined;
  }

  listSwarmSessions(): SwarmSessionSnapshot[] {
    const rows = this.conn
      .prepare(
        `SELECT swarm_id, group_id, project_id, coordinator_agent_id, title, goal,
                status, max_workers, workers_json, board_messages_json, created_at, updated_at
           FROM swarm_sessions
          ORDER BY created_at ASC, updated_at ASC`
      )
      .all() as SqlRow[];
    return rows.map((row) => this.hydrateSnapshot(row));
  }

  listProjectSwarmSessions(projectId: string): SwarmSessionSnapshot[] {
    const rows = this.conn
      .prepare(
        `SELECT swarm_id, group_id, project_id, coordinator_agent_id, title, goal,
                status, max_workers, workers_json, board_messages_json, created_at, updated_at
           FROM swarm_sessions
          WHERE project_id = ?
          ORDER BY created_at ASC, updated_at ASC`
      )
      .all(projectId) as SqlRow[];
    return rows.map((row) => this.hydrateSnapshot(row));
  }

  findSwarmSessionByAgentId(agentId: string): SwarmSessionSnapshot | undefined {
    const row = this.conn
      .prepare(
        `SELECT s.swarm_id, s.group_id, s.project_id, s.coordinator_agent_id, s.title, s.goal,
                s.status, s.max_workers, s.workers_json, s.board_messages_json, s.created_at, s.updated_at
           FROM swarm_sessions s
          WHERE s.coordinator_agent_id = ?
             OR EXISTS (
                  SELECT 1 FROM swarm_workers sw
                   WHERE sw.swarm_id = s.swarm_id AND sw.agent_id = ?
                )
          ORDER BY CASE WHEN s.status = 'active' THEN 0 ELSE 1 END ASC, s.updated_at DESC
          LIMIT 1`
      )
      .get(agentId, agentId) as SqlRow | undefined;
    return row ? this.hydrateSnapshot(row) : undefined;
  }

  deleteSwarmSession(swarmId: string): boolean {
    const res = this.conn.prepare('DELETE FROM swarm_sessions WHERE swarm_id = ?').run(swarmId);
    return Number(res.changes) > 0;
  }
}
