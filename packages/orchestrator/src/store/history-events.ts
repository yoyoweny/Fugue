import type {
  EventEnvelope,
  PersistedChatItem,
  PersistedInspectorTurn,
  PersistedPendingApproval,
  UserChoiceRequest
} from '@fugue/protocol';
import { isInternalSystemUserPromptText } from './message-helpers.js';

export function reconstructInspectorTurns(agentEvents: readonly EventEnvelope[]): {
  inspectorTurns: PersistedInspectorTurn[];
  modelByRunId: Map<string, string>;
  lastRewindSeq: number;
} {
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

  return { inspectorTurns, modelByRunId, lastRewindSeq };
}

export function resolvePendingApprovalsFromEvents(
  agentEvents: readonly EventEnvelope[],
  lastRewindSeq: number,
  livePendingApprovals?: readonly PersistedPendingApproval[]
): PersistedPendingApproval[] {
  if (livePendingApprovals !== undefined) {
    return livePendingApprovals.map((a) => ({ ...a, args: { ...a.args } }));
  }
  const pendingByCallId = new Map<string, PersistedPendingApproval>();
  for (const env of agentEvents) {
    if (env.seq <= lastRewindSeq) {
      continue;
    }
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
  return [...pendingByCallId.values()];
}

export function resolvePendingChoicesFromEvents(
  agentEvents: readonly EventEnvelope[],
  lastRewindSeq: number,
  livePendingChoices?: readonly UserChoiceRequest[]
): UserChoiceRequest[] {
  if (livePendingChoices !== undefined) {
    return livePendingChoices.map((c) => ({
      ...c,
      options: c.options.map((o) => ({ ...o }))
    }));
  }
  const choicesByCallId = new Map<string, UserChoiceRequest>();
  for (const env of agentEvents) {
    if (env.seq <= lastRewindSeq) {
      continue;
    }
    const payload = env.payload;
    if (payload.type === 'interaction.choice_requested') {
      choicesByCallId.set(payload.callId, {
        projectId: env.projectId,
        agentId: env.agentId,
        runId: env.runId,
        callId: payload.callId,
        question: payload.question,
        options: payload.options.map((o) => ({ ...o })),
        ...(payload.allowMultiple !== undefined ? { allowMultiple: payload.allowMultiple } : {}),
        ...(payload.allowCustomInput !== undefined
          ? { allowCustomInput: payload.allowCustomInput }
          : {})
      });
    } else if (payload.type === 'interaction.choice_resolved') {
      choicesByCallId.delete(payload.callId);
    } else if (payload.type === 'run.finished') {
      for (const [callId, entry] of choicesByCallId.entries()) {
        if (entry.runId === env.runId) {
          choicesByCallId.delete(callId);
        }
      }
    }
  }
  return [...choicesByCallId.values()];
}

/**
 * Surfaces trailing failed/aborted run user prompts and status cards when the latest run
 * failed or aborted without producing assistant output so Retry works across reload.
 */
export function appendTrailingFailedOrAbortedRun(
  projectId: string,
  agentId: string,
  scopedEvents: readonly EventEnvelope[],
  chatItems: PersistedChatItem[],
  includeAbortedCard: boolean
): void {
  const lastEvent = scopedEvents[scopedEvents.length - 1];
  if (!lastEvent) {
    return;
  }
  const latestRunEvents = scopedEvents.filter((ev) => ev.runId === lastEvent.runId);
  const latestFinish = [...latestRunEvents]
    .reverse()
    .find((ev) => ev.payload.type === 'run.finished');
  if (
    !latestFinish ||
    latestFinish.payload.type !== 'run.finished' ||
    (latestFinish.payload.status !== 'failed' && latestFinish.payload.status !== 'aborted')
  ) {
    return;
  }

  const latestRunHasAssistant = chatItems.some(
    (item) => item.runId === lastEvent.runId && item.role === 'assistant'
  );
  const latestUserEv = latestRunEvents.find((ev) => ev.payload.type === 'message.user');
  const latestUserPayload =
    latestUserEv && latestUserEv.payload.type === 'message.user' ? latestUserEv.payload : undefined;
  if (
    latestUserEv &&
    latestUserPayload &&
    (!includeAbortedCard ||
      (!isInternalSystemUserPromptText(latestUserPayload.text) &&
        !chatItems.some((item) => item.id === latestUserPayload.messageId)))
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
      ...(latestUserPayload.attachments && latestUserPayload.attachments.length > 0
        ? { attachments: [...latestUserPayload.attachments] }
        : {}),
      ...(latestUserPayload.fileAttachments && latestUserPayload.fileAttachments.length > 0
        ? { fileAttachments: latestUserPayload.fileAttachments.map((f) => ({ ...f })) }
        : {}),
      ...(latestUserPayload.referencedPeers && latestUserPayload.referencedPeers.length > 0
        ? { referencedPeers: latestUserPayload.referencedPeers.map((p) => ({ ...p })) }
        : {}),
      ...(latestUserPayload.peerOrigin !== undefined
        ? {
            peerOrigin: { ...latestUserPayload.peerOrigin },
            peerHandoff: {
              direction: 'incoming' as const,
              peerAgentId: latestUserPayload.peerOrigin.senderAgentId,
              peerDisplayName: latestUserPayload.peerOrigin.senderDisplayName,
              peerEngineType: latestUserPayload.peerOrigin.senderEngineType,
              status: 'replied' as const
            }
          }
        : {}),
      createdAt: latestUserEv.timestamp
    });
  }

  const maxTurn = includeAbortedCard
    ? chatItems.reduce((m, item) => Math.max(m, item.turn), 0) || 1
    : 1;
  if (latestFinish.payload.status === 'failed') {
    const detail =
      latestFinish.payload.error?.replace(/^\[BRIDGE_FALLBACK:[^\]]+\]\s*/i, '').trim() ||
      'Model request failed with an unknown error.';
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
  } else if (includeAbortedCard && !latestRunHasAssistant) {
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

export function slicePaginatedChatItems(
  chatItems: readonly PersistedChatItem[],
  limit?: number,
  beforeMessageId?: string
): {
  messages: PersistedChatItem[];
  hasMore: boolean;
  totalMessageCount: number;
  oldestMessageId?: string;
} {
  const totalMessageCount = chatItems.length;
  let endIndex = totalMessageCount;
  const cursor = beforeMessageId?.trim();
  if (cursor) {
    const cursorIdx = chatItems.findIndex((item) => item.id === cursor);
    endIndex = cursorIdx >= 0 ? cursorIdx : 0;
  }
  const safeLimit =
    limit !== undefined && Number.isFinite(limit) && limit > 0
      ? Math.floor(limit)
      : undefined;
  const startIndex = safeLimit !== undefined ? Math.max(0, endIndex - safeLimit) : 0;
  const messages = chatItems.slice(startIndex, endIndex);
  const oldestMessageId = messages[0]?.id;
  return {
    messages,
    hasMore: startIndex > 0,
    totalMessageCount,
    ...(oldestMessageId !== undefined ? { oldestMessageId } : {})
  };
}
