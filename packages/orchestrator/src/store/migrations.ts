import type { SwarmWorkerStatus } from '@fugue/protocol';
import { asString, type DbConnection } from './db-connection.js';
import { SCHEMA_SQL } from './schema.js';
import type { SqlRow } from './types.js';

/**
 * Backfills normalized `swarm_workers` rows for legacy `swarm_sessions` entries
 * that only stored workers inside `workers_json`.
 */
export function backfillSwarmWorkersFromLegacyJson(conn: DbConnection): void {
  const rows = conn
    .prepareDynamic(
      `SELECT s.swarm_id, s.workers_json
         FROM swarm_sessions s
        WHERE s.workers_json != '[]'
          AND NOT EXISTS (SELECT 1 FROM swarm_workers sw WHERE sw.swarm_id = s.swarm_id)`
    )
    .all() as SqlRow[];
  if (rows.length === 0) {
    return;
  }
  conn.withTransaction(() => {
    const ins = conn.prepareDynamic(
      `INSERT OR REPLACE INTO swarm_workers (
         swarm_id, worker_name, agent_id, role_directive, model_id,
         state, workspace_mode, tokens_used, turns_completed, last_board_seq, sort_order
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of rows) {
      const swarmId = asString(row.swarm_id, 'swarm_id');
      let parsed: unknown;
      try {
        parsed = JSON.parse(asString(row.workers_json, 'workers_json'));
      } catch {
        continue;
      }
      if (!Array.isArray(parsed)) {
        continue;
      }
      parsed.forEach((rawWorker, idx) => {
        const w = rawWorker as Partial<SwarmWorkerStatus>;
        if (!w || typeof w.name !== 'string' || typeof w.agentId !== 'string') {
          return;
        }
        ins.run(
          swarmId,
          w.name,
          w.agentId,
          w.roleDirective ?? '',
          w.modelId ?? 'gpt-4.1',
          w.state ?? 'stopped',
          w.workspaceMode ?? 'inherit',
          typeof w.tokensUsed === 'number' ? w.tokensUsed : 0,
          typeof w.turnsCompleted === 'number' ? w.turnsCompleted : 0,
          typeof w.lastBoardSeq === 'number' ? w.lastBoardSeq : null,
          idx
        );
      });
    }
  });
}

export const LATEST_SQLITE_SCHEMA_VERSION = 1;

export function getSqliteSchemaVersion(conn: DbConnection): number {
  const row = conn.prepareDynamic('PRAGMA user_version;').get() as SqlRow | undefined;
  const raw = row?.user_version;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  if (typeof raw === 'bigint') return Number(raw);
  return 0;
}

/**
 * Applies the base DDL plus all idempotent additive column/index migrations inside a
 * single transactional `PRAGMA user_version` gate, and establishes the startup
 * `projects.last_event_seq` monotonic invariant.
 */
export function applySchemaAndMigrations(conn: DbConnection): void {
  conn.withTransaction(() => {
    const currentVersion = getSqliteSchemaVersion(conn);
    conn.exec(SCHEMA_SQL);

    // Idempotent additive migrations for databases created prior to v0.10.1 (`user_version < 1`)
    if (currentVersion < LATEST_SQLITE_SCHEMA_VERSION) {
      const projectColumns = conn.prepareDynamic('PRAGMA table_info(projects)').all() as SqlRow[];
      if (!projectColumns.some((col) => col.name === 'last_event_seq')) {
        conn.exec('ALTER TABLE projects ADD COLUMN last_event_seq INTEGER NOT NULL DEFAULT 0;');
        conn.exec(
          'UPDATE projects SET last_event_seq = COALESCE((SELECT MAX(seq) FROM event_log WHERE event_log.project_id = projects.project_id), 0);'
        );
      }

      const agentColumns = conn.prepareDynamic('PRAGMA table_info(agents)').all() as SqlRow[];
      if (!agentColumns.some((col) => col.name === 'base_branch')) {
        conn.exec('ALTER TABLE agents ADD COLUMN base_branch TEXT;');
      }
      if (!agentColumns.some((col) => col.name === 'reasoning_effort')) {
        conn.exec('ALTER TABLE agents ADD COLUMN reasoning_effort TEXT;');
      }
      if (!agentColumns.some((col) => col.name === 'permission_mode')) {
        conn.exec('ALTER TABLE agents ADD COLUMN permission_mode TEXT;');
      }
      if (!agentColumns.some((col) => col.name === 'archived_at')) {
        conn.exec('ALTER TABLE agents ADD COLUMN archived_at INTEGER;');
      }
      if (!agentColumns.some((col) => col.name === 'session_allow_rules_json')) {
        conn.exec("ALTER TABLE agents ADD COLUMN session_allow_rules_json TEXT NOT NULL DEFAULT '[]';");
      }
      if (!agentColumns.some((col) => col.name === 'provider_id')) {
        conn.exec('ALTER TABLE agents ADD COLUMN provider_id TEXT;');
      }

      backfillSwarmWorkersFromLegacyJson(conn);

      const sessionMsgColumns = conn
        .prepareDynamic('PRAGMA table_info(session_messages);')
        .all() as Array<{ name?: string }>;
      if (!sessionMsgColumns.some((col) => col.name === 'origin_provider')) {
        conn.exec('ALTER TABLE session_messages ADD COLUMN origin_provider TEXT;');
      }
      if (!sessionMsgColumns.some((col) => col.name === 'origin_engine_type')) {
        conn.exec('ALTER TABLE session_messages ADD COLUMN origin_engine_type TEXT;');
      }
      if (!sessionMsgColumns.some((col) => col.name === 'handoff_summary_json')) {
        conn.exec('ALTER TABLE session_messages ADD COLUMN handoff_summary_json TEXT;');
      }
      if (!sessionMsgColumns.some((col) => col.name === 'peer_origin_json')) {
        conn.exec('ALTER TABLE session_messages ADD COLUMN peer_origin_json TEXT;');
      }
      if (!sessionMsgColumns.some((col) => col.name === 'referenced_peers_json')) {
        conn.exec('ALTER TABLE session_messages ADD COLUMN referenced_peers_json TEXT;');
      }
      conn.exec(
        'CREATE INDEX IF NOT EXISTS idx_session_messages_agent_turn ON session_messages(agent_id, turn_index, seq_order);'
      );
      conn.exec(
        'CREATE INDEX IF NOT EXISTS idx_session_engine_handles_agent ON session_engine_handles(agent_id, updated_at DESC);'
      );
      conn.exec(`PRAGMA user_version = ${LATEST_SQLITE_SCHEMA_VERSION};`);
    }

    // One-time startup invariant: ensure projects.last_event_seq >= MAX(event_log.seq) so
    // appendEvent and getLatestEventSeq can read projects.last_event_seq directly without scanning event_log.
    conn.exec(
      `UPDATE projects
          SET last_event_seq = MAX(
            last_event_seq,
            COALESCE((SELECT MAX(seq) FROM event_log WHERE event_log.project_id = projects.project_id), 0)
          );`
    );
  });
}
