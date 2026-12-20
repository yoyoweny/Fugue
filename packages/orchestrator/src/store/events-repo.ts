import {
  createEventEnvelope,
  type AgentEventPayload,
  type EventEnvelope,
  type PersistedPendingApproval,
  type UserChoiceRequest
} from '@fugue/protocol';
import { asNumber, type DbConnection } from './db-connection.js';
import { toEventEnvelope } from './row-mappers.js';
import type { SqlRow } from './types.js';

const MAX_EPHEMERAL_DELTAS_PER_PROJECT = 512;

export class EventsRepo {
  private readonly liveSeqByProject = new Map<string, number>();
  private readonly ephemeralDeltasByProject = new Map<string, EventEnvelope[]>();

  constructor(private readonly conn: DbConnection) {
    this.conn.onRollback(() => {
      this.liveSeqByProject.clear();
    });
  }

  getLiveSeq(projectId: string): number {
    return this.liveSeqByProject.get(projectId) ?? 0;
  }

  clearProjectCache(projectId: string): void {
    this.liveSeqByProject.delete(projectId);
    this.ephemeralDeltasByProject.delete(projectId);
  }

  /**
   * Appends a durable event using the monotonic in-memory `liveSeqByProject` counter
   * seeded lazily from `projects.last_event_seq` (never scanning `event_log` with `MAX(seq)`),
   * and advances `projects.last_event_seq` atomically in the same transaction.
   */
  appendEvent<T extends AgentEventPayload>(params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }): EventEnvelope<T> {
    return this.conn.withTransaction(() => {
      let currentSeq = this.liveSeqByProject.get(params.projectId);
      if (currentSeq === undefined) {
        const projRow = this.conn
          .prepare('SELECT COALESCE(last_event_seq, 0) AS last_seq FROM projects WHERE project_id = ?')
          .get(params.projectId) as SqlRow | undefined;
        currentSeq = projRow ? asNumber(projRow.last_seq, 'last_seq') : 0;
      }
      const nextSeq = currentSeq + 1;
      const createdAt = params.timestamp ?? Date.now();

      this.conn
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

      this.conn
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
    const safeLastSeen =
      Number.isFinite(lastSeenSeq) && lastSeenSeq > 0 ? Math.floor(lastSeenSeq) : 0;
    const baseSql = `SELECT project_id, seq, agent_id, group_id, run_id, event_type, payload_json, created_at
                       FROM event_log
                      WHERE project_id = ? AND seq > ?
                      ORDER BY seq ASC`;
    const safeLimit = limit !== undefined && limit > 0 ? Math.floor(limit) : undefined;
    const rows = (
      safeLimit !== undefined
        ? this.conn.prepare(`${baseSql} LIMIT ?`).all(projectId, safeLastSeen, safeLimit)
        : this.conn.prepare(baseSql).all(projectId, safeLastSeen)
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
        ? this.conn
            .prepare(`${baseSql} LIMIT ?`)
            .all(projectId, agentId, safeAfter, Math.floor(options.limit))
        : this.conn.prepare(baseSql).all(projectId, agentId, safeAfter)
    ) as SqlRow[];
    return rows.map(toEventEnvelope);
  }

  getLatestEventSeq(projectId: string): number {
    const liveSeq = this.liveSeqByProject.get(projectId);
    if (liveSeq !== undefined) {
      return liveSeq;
    }
    const projRow = this.conn
      .prepare('SELECT COALESCE(last_event_seq, 0) AS last_seq FROM projects WHERE project_id = ?')
      .get(projectId) as SqlRow | undefined;
    const projectLastSeq = projRow ? asNumber(projRow.last_seq, 'last_seq') : 0;
    if (projRow) {
      this.liveSeqByProject.set(projectId, projectLastSeq);
    }
    return projectLastSeq;
  }

  getLatestAgentEventSeqByRunPrefix(
    projectId: string,
    agentId: string,
    runIdPrefix: string
  ): number {
    const escaped = runIdPrefix.replace(/[\\%_]/g, '\\$&');
    const row = this.conn
      .prepare(
        `SELECT COALESCE(MAX(seq), 0) AS max_seq
           FROM event_log
          WHERE project_id = ?
            AND agent_id = ?
            AND run_id LIKE ? ESCAPE '\\'`
      )
      .get(projectId, agentId, `${escaped}%`) as SqlRow | undefined;
    return row ? asNumber(row.max_seq, 'max_seq') : 0;
  }

  getProjectLastEventSeq(projectId: string): number {
    return this.getLatestEventSeq(projectId);
  }

  pruneOldDeltaEvents(projectId: string, maxEventRows = 25_000): number {
    const safeMax = Math.max(2_000, Math.floor(maxEventRows));
    const countRow = this.conn
      .prepare('SELECT COUNT(*) AS total FROM event_log WHERE project_id = ?')
      .get(projectId) as SqlRow | undefined;
    const total = countRow ? asNumber(countRow.total, 'total') : 0;
    if (total <= safeMax) {
      return 0;
    }

    const retainTail = Math.floor(safeMax * 0.7);
    const cutoffRow = this.conn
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
    const res = this.conn
      .prepare(
        `DELETE FROM event_log
          WHERE project_id = ?
            AND seq < ?
            AND event_type = 'message.delta'`
      )
      .run(projectId, cutoffSeq);
    return Number(res.changes ?? 0);
  }

  listUnresolvedApprovalEvents(
    projectId: string,
    agentId: string
  ): Array<PersistedPendingApproval & { groupId?: string }> {
    const events = this.listAgentEvents(projectId, agentId, { excludeDeltas: true });
    let lastRewindSeq = 0;
    for (const ev of events) {
      if (ev.payload.type === 'session.rewound' && ev.seq > lastRewindSeq) {
        lastRewindSeq = ev.seq;
      }
    }
    const pending = new Map<string, PersistedPendingApproval & { groupId?: string }>();
    for (const ev of events) {
      if (ev.seq <= lastRewindSeq) continue;
      const p = ev.payload;
      if (p.type === 'tool.approval_required') {
        pending.set(p.callId, {
          callId: p.callId,
          projectId: ev.projectId,
          agentId: ev.agentId,
          runId: ev.runId,
          toolName: p.toolName,
          args: { ...p.args },
          requestedAt: ev.timestamp,
          ...(ev.groupId !== undefined ? { groupId: ev.groupId } : {})
        });
      } else if (
        p.type === 'tool.approval_resolved' ||
        p.type === 'tool.started' ||
        p.type === 'tool.finished'
      ) {
        pending.delete(p.callId);
      } else if (p.type === 'run.finished') {
        for (const [cid, item] of pending.entries()) {
          if (item.runId === ev.runId) {
            pending.delete(cid);
          }
        }
      }
    }
    return [...pending.values()];
  }

  findUnresolvedApprovalEvent(
    projectId: string,
    agentId: string,
    callId: string,
    runId?: string
  ): (PersistedPendingApproval & { groupId?: string }) | undefined {
    const found = this.listUnresolvedApprovalEvents(projectId, agentId).find(
      (item) => item.callId === callId
    );
    if (!found) {
      return undefined;
    }
    if (runId && found.runId !== runId) {
      return undefined;
    }
    return found;
  }

  listUnresolvedChoiceEvents(
    projectId: string,
    agentId: string
  ): Array<UserChoiceRequest & { groupId?: string }> {
    const events = this.listAgentEvents(projectId, agentId, { excludeDeltas: true });
    let lastRewindSeq = 0;
    for (const ev of events) {
      if (ev.payload.type === 'session.rewound' && ev.seq > lastRewindSeq) {
        lastRewindSeq = ev.seq;
      }
    }
    const pending = new Map<string, UserChoiceRequest & { groupId?: string }>();
    for (const ev of events) {
      if (ev.seq <= lastRewindSeq) continue;
      const p = ev.payload;
      if (p.type === 'interaction.choice_requested') {
        pending.set(p.callId, {
          projectId: ev.projectId,
          agentId: ev.agentId,
          runId: ev.runId,
          callId: p.callId,
          question: p.question,
          options: p.options.map((o) => ({ ...o })),
          ...(p.allowMultiple !== undefined ? { allowMultiple: p.allowMultiple } : {}),
          ...(p.allowCustomInput !== undefined ? { allowCustomInput: p.allowCustomInput } : {}),
          ...(ev.groupId !== undefined ? { groupId: ev.groupId } : {})
        });
      } else if (p.type === 'interaction.choice_resolved') {
        pending.delete(p.callId);
      } else if (p.type === 'run.finished') {
        for (const [cid, item] of pending.entries()) {
          if (item.runId === ev.runId) {
            pending.delete(cid);
          }
        }
      }
    }
    return [...pending.values()];
  }

  findUnresolvedChoiceEvent(
    projectId: string,
    agentId: string,
    callId: string,
    runId?: string
  ): (UserChoiceRequest & { groupId?: string }) | undefined {
    const found = this.listUnresolvedChoiceEvents(projectId, agentId).find(
      (item) => item.callId === callId
    );
    if (!found) {
      return undefined;
    }
    if (runId && found.runId !== runId) {
      return undefined;
    }
    return found;
  }
}
