import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentEventPayload,
  CanonicalMessage,
  ContentBlock,
  EventEnvelope
} from '@fugue/protocol';
import {
  asNumber,
  asOptionalString,
  asString,
  groupLegacyRunsFromEvents,
  type SqlRow
} from './extractors.js';

export interface LegacyDeltaMigrationSummary {
  migratedAgents: number;
  migratedMessages: number;
  prunedDeltaRows: number;
}

/**
 * P0-05 safe startup migration & delta pruning:
 * 1. Discovers every registered agent that still has legacy `event_log` runs (`message.delta`)
 *    whose assistant reply is absent from `session_messages`.
 * 2. Transactionally reconstructs and persists the canonical `user` + `assistant` rows into
 *    `session_messages` BEFORE any `message.delta` pruning occurs.
 * 3. Verifies persisted row counts and assistant block presence inside the transaction; if any
 *    verification check fails, the transaction rolls back and zero `message.delta` rows are deleted.
 * 4. Prunes `> deltaPruneThreshold` (default 1,000) redundant `message.delta` rows only after
 *    every legacy run is verified durable in `session_messages`.
 */
export function migrateAndPruneLegacyEventDeltas(
  db: DatabaseSync,
  withTransaction: <T>(fn: () => T) => T,
  deltaPruneThreshold = 1_000
): LegacyDeltaMigrationSummary {
  const deltaCountRow = db
    .prepare("SELECT COUNT(*) AS total FROM event_log WHERE event_type = 'message.delta'")
    .get() as SqlRow | undefined;
  const totalDeltaRows = deltaCountRow ? asNumber(deltaCountRow.total, 'total') : 0;

  if (totalDeltaRows === 0) {
    return { migratedAgents: 0, migratedMessages: 0, prunedDeltaRows: 0 };
  }

  // Find all existing agents across all projects that have at least one message.delta row in event_log.
  const candidateAgents = db
    .prepare(
      `SELECT DISTINCT a.project_id, a.agent_id
         FROM agents a
         INNER JOIN event_log e
           ON e.project_id = a.project_id
          AND e.agent_id = a.agent_id
        WHERE e.event_type = 'message.delta'
        ORDER BY a.project_id ASC, a.agent_id ASC`
    )
    .all() as SqlRow[];

  if (candidateAgents.length === 0 && totalDeltaRows <= deltaPruneThreshold) {
    return { migratedAgents: 0, migratedMessages: 0, prunedDeltaRows: 0 };
  }

  return withTransaction(() => {
    let migratedAgents = 0;
    let migratedMessages = 0;

    const selectExistingMessagesStmt = db.prepare(
      `SELECT seq_order, message_id, run_id, role, turn_index
         FROM session_messages
        WHERE agent_id = ?
        ORDER BY seq_order ASC`
    );

    const selectAgentEventsStmt = db.prepare(
      `SELECT seq, run_id, event_type, payload_json, created_at
         FROM event_log
        WHERE project_id = ? AND agent_id = ?
        ORDER BY seq ASC`
    );

    const insertSessionMsgStmt = db.prepare(
      `INSERT INTO session_messages (
        agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
        role, turn_index, blocks_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
    );

    const verifyAssistantCountStmt = db.prepare(
      `SELECT COUNT(*) AS cnt
         FROM session_messages
        WHERE agent_id = ? AND run_id = ? AND role = 'assistant'`
    );

    for (const agentRow of candidateAgents) {
      const projectId = asString(agentRow.project_id, 'project_id');
      const agentId = asString(agentRow.agent_id, 'agent_id');

      const rawEvents = selectAgentEventsStmt.all(projectId, agentId) as SqlRow[];
      if (rawEvents.length === 0) {
        continue;
      }

      // Respect the most recent session.rewound boundary so rewound history is never resurrected.
      let lastRewindIdx = -1;
      for (let idx = 0; idx < rawEvents.length; idx += 1) {
        if (asOptionalString(rawEvents[idx]?.event_type) === 'session.rewound') {
          lastRewindIdx = idx;
        }
      }
      const postRewindRows = lastRewindIdx >= 0 ? rawEvents.slice(lastRewindIdx + 1) : rawEvents;

      const envelopes: EventEnvelope[] = [];
      for (const row of postRewindRows) {
        try {
          const payload = JSON.parse(asString(row.payload_json, 'payload_json')) as AgentEventPayload;
          envelopes.push({
            projectId,
            agentId,
            runId: asString(row.run_id, 'run_id'),
            seq: asNumber(row.seq, 'seq'),
            timestamp: asNumber(row.created_at, 'created_at'),
            payload
          });
        } catch {
          // Ignore malformed event rows without aborting valid run recovery.
        }
      }

      if (envelopes.length === 0) {
        continue;
      }

      const { runOrder, runsById } = groupLegacyRunsFromEvents(envelopes);
      const existingRows = selectExistingMessagesStmt.all(agentId) as SqlRow[];

      const existingMessageIds = new Set<string>();
      const runsWithAssistant = new Set<string>();
      const runsWithUser = new Set<string>();
      let nextSeqOrder = 0;
      let maxTurnIndex = 0;

      for (const ex of existingRows) {
        const seqOrder = asNumber(ex.seq_order, 'seq_order');
        const turnIdx = asNumber(ex.turn_index, 'turn_index');
        const msgId = asString(ex.message_id, 'message_id');
        const role = asString(ex.role, 'role');
        const runId = asOptionalString(ex.run_id);
        existingMessageIds.add(msgId);
        if (seqOrder >= nextSeqOrder) {
          nextSeqOrder = seqOrder + 1;
        }
        if (turnIdx > maxTurnIndex) {
          maxTurnIndex = turnIdx;
        }
        if (runId) {
          if (role === 'assistant') {
            runsWithAssistant.add(runId);
          } else if (role === 'user') {
            runsWithUser.add(runId);
          }
        }
      }

      let agentMigratedCount = 0;
      const expectedAssistantRuns: string[] = [];

      for (const runId of runOrder) {
        const bucket = runsById.get(runId);
        if (!bucket) continue;

        const nonEmptyAssistantTurns: Array<{
          rawTurn: number;
          thinking: string;
          text: string;
          createdAt: number;
        }> = [];

        for (const rawTurn of bucket.assistantTurnOrder) {
          const acc = bucket.assistantTurns.get(rawTurn);
          if (acc && (acc.text.trim().length > 0 || acc.thinking.length > 0)) {
            nonEmptyAssistantTurns.push({
              rawTurn,
              thinking: acc.thinking,
              text: acc.text,
              createdAt: acc.createdAt
            });
          }
        }

        if (nonEmptyAssistantTurns.length === 0) {
          continue;
        }

        expectedAssistantRuns.push(runId);
        if (runsWithAssistant.has(runId)) {
          continue;
        }

        maxTurnIndex += 1;
        const baseTurnIndex = maxTurnIndex;

        if (
          bucket.userMessage &&
          !runsWithUser.has(runId) &&
          !existingMessageIds.has(bucket.userMessage.id)
        ) {
          const userBlocks: ContentBlock[] = [{ type: 'text', text: bucket.userMessage.text }];
          const userCanonical: CanonicalMessage = {
            id: bucket.userMessage.id,
            role: 'user',
            turnIndex: baseTurnIndex,
            blocks: userBlocks,
            createdAt: bucket.userMessage.createdAt
          };
          insertSessionMsgStmt.run(
            agentId,
            projectId,
            nextSeqOrder,
            userCanonical.id,
            runId,
            bucket.modelId ?? null,
            userCanonical.role,
            userCanonical.turnIndex,
            JSON.stringify(userCanonical.blocks),
            userCanonical.createdAt
          );
          existingMessageIds.add(userCanonical.id);
          runsWithUser.add(runId);
          nextSeqOrder += 1;
          agentMigratedCount += 1;
        }

        for (let idx = 0; idx < nonEmptyAssistantTurns.length; idx += 1) {
          const item = nonEmptyAssistantTurns[idx]!;
          if (idx > 0) {
            maxTurnIndex += 1;
          }
          const blocks: ContentBlock[] = [];
          if (item.thinking.length > 0) {
            blocks.push({ type: 'thinking', thinking: item.thinking });
          }
          if (item.text.length > 0) {
            blocks.push({ type: 'text', text: item.text });
          }
          const candidateId = `stream-${agentId}-${runId}-${item.rawTurn}`;
          const messageId = existingMessageIds.has(candidateId)
            ? `${candidateId}-migrated-${nextSeqOrder}`
            : candidateId;

          insertSessionMsgStmt.run(
            agentId,
            projectId,
            nextSeqOrder,
            messageId,
            runId,
            bucket.modelId ?? null,
            'assistant',
            maxTurnIndex,
            JSON.stringify(blocks),
            item.createdAt
          );
          existingMessageIds.add(messageId);
          nextSeqOrder += 1;
          agentMigratedCount += 1;
        }
        runsWithAssistant.add(runId);
      }

      // Mandatory pre-prune verification: every run with non-empty deltas MUST now exist in session_messages
      for (const verifyRunId of expectedAssistantRuns) {
        const verified = verifyAssistantCountStmt.get(agentId, verifyRunId) as SqlRow | undefined;
        const count = verified ? asNumber(verified.cnt, 'cnt') : 0;
        if (count < 1) {
          throw new Error(
            `Legacy migration verification failed for project="${projectId}" agent="${agentId}" run="${verifyRunId}".`
          );
        }
      }

      if (agentMigratedCount > 0) {
        migratedAgents += 1;
        migratedMessages += agentMigratedCount;
      }
    }

    let prunedDeltaRows = 0;
    if (totalDeltaRows > deltaPruneThreshold) {
      const delRes = db
        .prepare("DELETE FROM event_log WHERE event_type = 'message.delta'")
        .run();
      prunedDeltaRows = Number(delRes.changes ?? 0);
    }

    return {
      migratedAgents,
      migratedMessages,
      prunedDeltaRows
    };
  });
}
