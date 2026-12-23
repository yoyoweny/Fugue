import type {
  PersistedChatItem,
  PersistedInspectorTurn,
  PersistedPendingApproval
} from '@fugue/protocol';
import type {
  ChatTurnMessage,
  InspectorTurnTelemetry,
  MultiAgentDiffCard,
  PendingToolApproval
} from '../workbench-types';
import {
  buildInteractionScopedKey,
  classifyRunError,
  cloneAttachments
} from './interaction-and-utils';

export function isAssistantChatBubble(msg: ChatTurnMessage | undefined): msg is ChatTurnMessage {
  return Boolean(
    msg &&
      msg.role === 'assistant' &&
      (!msg.kind || msg.kind === 'chat') &&
      !msg.fallbackNotice
  );
}

/**
 * Merges canonical persisted history (`hydratedMessages`, already in SQLite `seq_order`)
 * with live in-flight messages for a busy/streaming agent WITHOUT duplicating persisted
 * turns (`stream-*` vs `run-*_msg_assistant_*`) and WITHOUT re-sorting `hydratedMessages`
 * by `createdAt` (which would misplace stale streaming bubbles into earlier turns).
 */
export function mergeHydratedWithLiveMessages(
  hydratedMessages: readonly ChatTurnMessage[],
  existingForAgent: readonly ChatTurnMessage[]
): ChatTurnMessage[] {
  if (existingForAgent.length === 0) {
    return [...hydratedMessages];
  }

  const hydratedIds = new Set<string>();
  const maxHydratedTurnByRun = new Map<string, number>();
  const hydratedToolCallIds = new Set<string>();
  const hydratedUserFingerprints = new Set<string>();
  const hydratedSystemFingerprints = new Set<string>();

  for (const msg of hydratedMessages) {
    hydratedIds.add(msg.id);
    if (msg.lastMessageId) {
      hydratedIds.add(msg.lastMessageId);
    }
    if (msg.role === 'assistant' && msg.runId) {
      const prevMax = maxHydratedTurnByRun.get(msg.runId) ?? -1;
      if (msg.turn > prevMax) {
        maxHydratedTurnByRun.set(msg.runId, msg.turn);
      }
    }
    if (msg.toolSteps) {
      for (const step of msg.toolSteps) {
        hydratedToolCallIds.add(step.callId);
      }
    }
    if (msg.role === 'user') {
      const peerFp = (msg.referencedPeers ?? []).map((p) => p.agentId).join(',');
      hydratedUserFingerprints.add(`${msg.runId ?? ''}:${msg.text}:${peerFp}`);
      if (msg.text.length > 0) {
        hydratedUserFingerprints.add(`${msg.runId ?? ''}:${msg.text}`);
      }
    } else if (msg.kind && msg.kind !== 'chat') {
      hydratedSystemFingerprints.add(`${msg.runId ?? ''}:${msg.kind}:${msg.text}`);
    }
  }

  const unpersistedTail: ChatTurnMessage[] = [];
  for (const item of existingForAgent) {
    if (hydratedIds.has(item.id) || (item.lastMessageId && hydratedIds.has(item.lastMessageId))) {
      continue;
    }

    if (item.role === 'user') {
      const peerFp = (item.referencedPeers ?? []).map((p) => p.agentId).join(',');
      if (
        hydratedUserFingerprints.has(`${item.runId ?? ''}:${item.text}:${peerFp}`) ||
        (item.text.length > 0 && hydratedUserFingerprints.has(`${item.runId ?? ''}:${item.text}`))
      ) {
        continue;
      }
      unpersistedTail.push(item);
      continue;
    }

    if (item.role === 'assistant' && item.id.startsWith('stream-')) {
      const maxHydratedTurn = item.runId ? (maxHydratedTurnByRun.get(item.runId) ?? -1) : -1;
      const unpersistedRunningSteps = (item.toolSteps ?? []).filter(
        (step) => step.status === 'running' && !hydratedToolCallIds.has(step.callId)
      );
      if (maxHydratedTurn >= 0 && item.turn <= maxHydratedTurn) {
        if (unpersistedRunningSteps.length > 0) {
          unpersistedTail.push({
            ...item,
            thinking: undefined,
            text: '',
            toolSteps: unpersistedRunningSteps,
            streaming: true
          });
        }
        continue;
      }
      unpersistedTail.push(item);
      continue;
    }

    if (item.kind && item.kind !== 'chat') {
      if (hydratedSystemFingerprints.has(`${item.runId ?? ''}:${item.kind}:${item.text}`)) {
        continue;
      }
    }

    if (item.streaming) {
      unpersistedTail.push(item);
    }
  }

  return unpersistedTail.length > 0
    ? [...hydratedMessages, ...unpersistedTail]
    : [...hydratedMessages];
}

/**
 * Coalesces per-file diff cards for an agent (`(projectId, agentId, filePath)`) so repeated
 * edits to the same file update one entry instead of stacking duplicate cards.
 */
export function coalesceAgentDiffCards(
  existing: readonly MultiAgentDiffCard[],
  incoming: MultiAgentDiffCard
): MultiAgentDiffCard[] {
  const normPath = incoming.filePath.trim();
  const filtered = existing.filter(
    (d) =>
      d.id !== incoming.id &&
      !(
        d.projectId === incoming.projectId &&
        d.agentId === incoming.agentId &&
        d.filePath.trim() === normPath
      )
  );
  return [...filtered, incoming];
}

export function persistedItemsToChatMessages(items: readonly PersistedChatItem[]): ChatTurnMessage[] {
  const result: ChatTurnMessage[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) {
      continue;
    }
    const base: ChatTurnMessage = {
      id: item.id,
      projectId: item.projectId,
      agentId: item.agentId,
      runId: item.runId,
      ...(item.modelId !== undefined ? { modelId: item.modelId } : {}),
      ...(item.originEngineType !== undefined ? { originEngineType: item.originEngineType } : {}),
      ...(item.handoffSummary !== undefined ? { handoffSummary: item.handoffSummary } : {}),
      ...(item.peerHandoff !== undefined ? { peerHandoff: item.peerHandoff } : {}),
      ...(item.peerOrigin !== undefined ? { peerOrigin: item.peerOrigin } : {}),
      ...(item.referencedPeers && item.referencedPeers.length > 0
        ? { referencedPeers: item.referencedPeers.map((peer) => ({ ...peer })) }
        : {}),
      role: item.role,
      ...(item.kind !== undefined ? { kind: item.kind } : {}),
      turn: item.turn,
      ...(item.thinking !== undefined ? { thinking: item.thinking } : {}),
      text: item.text,
      ...(item.attachments && item.attachments.length > 0
        ? { attachments: cloneAttachments(item.attachments) }
        : {}),
      ...(item.fileAttachments && item.fileAttachments.length > 0
        ? {
            fileAttachments: item.fileAttachments.map((att) => ({ ...att }))
          }
        : {}),
      ...(item.hasCheckpoint ? { hasCheckpoint: true } : {}),
      ...(item.toolSteps && item.toolSteps.length > 0
        ? {
            toolSteps: item.toolSteps.map((step) => ({
              ...step,
              args: { ...step.args }
            }))
          }
        : {}),
      streaming: false,
      ...(item.fallbackNotice !== undefined ? { fallbackNotice: item.fallbackNotice } : {}),
      ...(item.errorDetail !== undefined ? { errorDetail: item.errorDetail } : {}),
      createdAt: item.createdAt
    };

    if (item.kind === 'error') {
      const detail =
        (item.errorDetail ?? item.text).replace(/^\[BRIDGE_FALLBACK:[^\]]+\]\s*/i, '').trim() ||
        'Model request failed with an unknown error.';
      base.text = detail;
      base.errorDetail = detail;
      const classified = classifyRunError(detail);
      let failedPrompt: string | undefined;
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = items[j];
        if (!prev) {
          continue;
        }
        if (prev.role === 'user' && (prev.runId === item.runId || failedPrompt === undefined)) {
          failedPrompt = prev.text;
          if (prev.runId === item.runId) {
            break;
          }
        }
      }
      base.isCredentialError = classified.isCredentialError;
      base.errorCode = classified.errorCode;
      if (failedPrompt !== undefined) {
        base.failedPrompt = failedPrompt;
      }
    }

    // Merge consecutive zero-text assistant turns within the same run into one bubble,
    // recording `lastMessageId` so forking from the merged bubble preserves the final answer.
    const prevBubble = result[result.length - 1];
    if (
      prevBubble &&
      base.role === 'assistant' &&
      (!base.kind || base.kind === 'chat') &&
      !base.fallbackNotice &&
      prevBubble.role === 'assistant' &&
      (!prevBubble.kind || prevBubble.kind === 'chat') &&
      !prevBubble.fallbackNotice &&
      prevBubble.runId !== undefined &&
      prevBubble.runId === base.runId &&
      prevBubble.text.trim().length === 0
    ) {
      const mergedThinking =
        prevBubble.thinking && base.thinking
          ? `${prevBubble.thinking}\n\n${base.thinking}`
          : (base.thinking ?? prevBubble.thinking);
      const mergedSteps =
        prevBubble.toolSteps || base.toolSteps
          ? [...(prevBubble.toolSteps ?? []), ...(base.toolSteps ?? [])]
          : undefined;
      result[result.length - 1] = {
        ...prevBubble,
        lastMessageId: base.id,
        turn: Math.max(prevBubble.turn, base.turn),
        ...(base.modelId ? { modelId: base.modelId } : {}),
        ...(base.originEngineType ?? prevBubble.originEngineType
          ? { originEngineType: base.originEngineType ?? prevBubble.originEngineType }
          : {}),
        ...(prevBubble.handoffSummary ?? base.handoffSummary
          ? { handoffSummary: prevBubble.handoffSummary ?? base.handoffSummary }
          : {}),
        ...(base.peerHandoff ?? prevBubble.peerHandoff
          ? { peerHandoff: base.peerHandoff ?? prevBubble.peerHandoff }
          : {}),
        ...(mergedThinking !== undefined ? { thinking: mergedThinking } : {}),
        text: base.text,
        ...(mergedSteps && mergedSteps.length > 0 ? { toolSteps: mergedSteps } : {})
      };
      continue;
    }

    result.push(base);
  }
  return result;
}

export function persistedTurnToTelemetry(turn: PersistedInspectorTurn): InspectorTurnTelemetry {
  return {
    id: turn.id,
    projectId: turn.projectId,
    agentId: turn.agentId,
    runId: turn.runId,
    turn: turn.turn,
    modelId: turn.modelId,
    estimatedInputTokens: turn.estimatedInputTokens,
    calibrationFactor: turn.calibrationFactor,
    effectiveContextLimit: turn.effectiveContextLimit,
    triggerThreshold: turn.triggerThreshold,
    cacheBreakpoints: [...turn.cacheBreakpoints],
    ...(turn.requestSnapshot !== undefined ? { requestSnapshot: turn.requestSnapshot } : {}),
    ...(turn.projection !== undefined ? { projection: turn.projection } : {}),
    ...(turn.usage !== undefined ? { usage: turn.usage } : {}),
    ...(turn.stopReason !== undefined ? { stopReason: turn.stopReason } : {}),
    ...(turn.ttftMs !== undefined ? { ttftMs: turn.ttftMs } : {}),
    ...(turn.totalLatencyMs !== undefined ? { totalLatencyMs: turn.totalLatencyMs } : {}),
    timestamp: turn.timestamp
  };
}

export function persistedApprovalToPending(
  approval: PersistedPendingApproval
): PendingToolApproval {
  return {
    callId: approval.callId,
    scopedKey: buildInteractionScopedKey(
      approval.projectId,
      approval.agentId,
      approval.runId,
      approval.callId
    ),
    projectId: approval.projectId,
    agentId: approval.agentId,
    runId: approval.runId,
    toolName: approval.toolName,
    args: { ...approval.args },
    requestedAt: approval.requestedAt,
    status: 'pending'
  };
}

export function groupMessagesByAgent(
  messages: readonly ChatTurnMessage[]
): Record<string, ChatTurnMessage[]> {
  const grouped: Record<string, ChatTurnMessage[]> = {};
  for (const msg of messages) {
    const bucket = Object.hasOwn(grouped, msg.agentId) ? grouped[msg.agentId] : undefined;
    if (bucket) {
      bucket.push(msg);
    } else if (msg.agentId === '__proto__') {
      Object.defineProperty(grouped, msg.agentId, {
        value: [msg],
        enumerable: true,
        writable: true,
        configurable: true
      });
    } else {
      grouped[msg.agentId] = [msg];
    }
  }
  return grouped;
}

export function sameMessageArray(
  prev: readonly ChatTurnMessage[] | undefined,
  next: readonly ChatTurnMessage[]
): boolean {
  if (!prev || prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) {
      return false;
    }
  }
  return true;
}

export function reconcileMessagesByAgent(
  prevMap: Record<string, ChatTurnMessage[]>,
  nextMessages: readonly ChatTurnMessage[]
): Record<string, ChatTurnMessage[]> {
  const grouped = groupMessagesByAgent(nextMessages);
  const nextMap: Record<string, ChatTurnMessage[]> = {};
  const nextKeys = Object.keys(grouped);
  const prevKeys = Object.keys(prevMap);
  let changed = nextKeys.length !== prevKeys.length;

  for (const agentId of nextKeys) {
    const candidate = grouped[agentId]!;
    const existing = Object.hasOwn(prevMap, agentId) ? prevMap[agentId] : undefined;
    const resolved = sameMessageArray(existing, candidate) ? existing! : ((changed = true), candidate);
    if (agentId === '__proto__') {
      Object.defineProperty(nextMap, agentId, {
        value: resolved,
        enumerable: true,
        writable: true,
        configurable: true
      });
    } else {
      nextMap[agentId] = resolved;
    }
  }

  return changed ? nextMap : prevMap;
}
