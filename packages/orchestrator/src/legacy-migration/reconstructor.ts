import type {
  EventEnvelope,
  PersistedChatItem,
  PersistedToolStep
} from '@fugue/protocol';
import { groupLegacyRunsFromEvents } from './extractors.js';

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
    const hasToolSteps = (toolStepsByRunId.get(runId)?.length ?? 0) > 0;
    const isLastRun = i === runOrder.length - 1;

    if (!hasAssistant && !hasToolSteps && (lastSucceededRunIndex > i || !isLastRun)) {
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
        ...(bucket.userMessage.attachments && bucket.userMessage.attachments.length > 0
          ? { attachments: [...bucket.userMessage.attachments] }
          : {}),
        ...(bucket.userMessage.fileAttachments && bucket.userMessage.fileAttachments.length > 0
          ? { fileAttachments: [...bucket.userMessage.fileAttachments] }
          : {}),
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
          text: `Switched model from ${fb.payload.fromEngine} to ${fb.payload.toModelId} (${fb.payload.reason}): ${fb.payload.detail}`,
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
          bucket.finishEvent.payload.error?.replace(/^\[BRIDGE_FALLBACK:[^\]]+\]\s*/i, '').trim() ||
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
