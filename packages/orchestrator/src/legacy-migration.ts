import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentEventPayload,
  CanonicalMessage,
  ContentBlock,
  EventEnvelope,
  PersistedChatItem,
  PersistedToolStep
} from '@fugue/protocol';

type SqlRow = Record<string, unknown>;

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

export function extractTextFromRequestMessageContent(content: unknown): string {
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

export function extractLastUserPromptFromRequestSnapshot(
  snapshot: { body?: Record<string, unknown> } | undefined
): string | undefined {
  const body = snapshot?.body;
  if (!body || typeof body !== 'object') {
    return undefined;
  }
  const rawMessages = body['messages'];
  if (Array.isArray(rawMessages)) {
    for (let i = rawMessages.length - 1; i >= 0; i -= 1) {
      const entry = rawMessages[i];
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as { role?: unknown }).role === 'user'
      ) {
        const text = extractTextFromRequestMessageContent(
          (entry as { content?: unknown }).content
        ).trim();
        if (text.length > 0) {
          return text;
        }
      }
    }
  }
  const rawContents = body['contents'];
  if (Array.isArray(rawContents)) {
    for (let i = rawContents.length - 1; i >= 0; i -= 1) {
      const entry = rawContents[i];
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as { role?: unknown }).role === 'user'
      ) {
        const parts = (entry as { parts?: unknown }).parts;
        if (Array.isArray(parts)) {
          const texts = parts
            .map((p) =>
              typeof p === 'object' &&
              p !== null &&
              typeof (p as { text?: unknown }).text === 'string'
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

interface LegacyRunBucket {
  runId: string;
  modelId?: string;
  userMessage?: { id: string; text: string; createdAt: number };
  assistantTurns: Map<number, { thinking: string; text: string; createdAt: number }>;
  assistantTurnOrder: number[];
  fallbackEvents: EventEnvelope[];
  finishEvent?: EventEnvelope;
}

function groupLegacyRunsFromEvents(agentEvents: readonly EventEnvelope[]): {
  runOrder: string[];
  runsById: Map<string, LegacyRunBucket>;
} {
  const runOrder: string[] = [];
  const runsById = new Map<string, LegacyRunBucket>();

  const getBucket = (runId: string): LegacyRunBucket => {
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

  return { runOrder, runsById };
}

/**
 * Reconstructs legacy pre-v0.2.7 `PersistedChatItem[]` directly from `event_log` envelopes
 * when `session_messages` is empty and no rewind occurred.
 */
export function reconstructLegacyChatItemsFromEvents(params: {
  projectId: string;
  agentId: string;
  agentEvents: readonly EventEnvelope[];
  toolStepsByRunId: ReadonlyMap<string, PersistedToolStep[]>;
}): PersistedChatItem[] {
  const { projectId, agentId, agentEvents, toolStepsByRunId } = params;
  const chatItems: PersistedChatItem[] = [];
  const { runOrder, runsById } = groupLegacyRunsFromEvents(agentEvents);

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
          bucket.finishEvent.payload.error?.trim() ||
          'Model request failed with an unknown error.';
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

  return chatItems;
}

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
