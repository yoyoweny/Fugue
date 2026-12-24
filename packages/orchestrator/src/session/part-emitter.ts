import type { ApprovalDecision } from '@fugue/core';
import type {
  AgentLifecycleState,
  CanonicalMessage,
  EventEnvelope,
  ModelProfile
} from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { extractNativePeerHandoffFromEvent } from '../peer-tools/helpers.js';
import { prePersistPendingSteeredInbox } from './inbox-steerer.js';
import { cloneCanonicalBlock, cloneCanonicalMessages } from './message-helpers.js';
import { persistMessagesPreservingPendingRemoteSync } from './message-merge.js';
import { detectProviderAuthHttpStatus } from './model-helpers.js';
import type { ProviderAuthErrorContext, RunContext } from './types.js';

/**
 * Creates the `onMessagesUpdated` callback that performs O(1) incremental tail
 * persistence while preserving unredacted canonical history and safely handling
 * full prefix replacement during Tier-2 history compaction.
 */
export function createIncrementalMessageUpdater(params: {
  orchestrator: LocalWorkspaceOrchestrator; context: RunContext; model: ModelProfile;
  outboundPriorMessages: readonly CanonicalMessage[]; shareCrossEngineMemory?: boolean;
  isolatedForeignHistory?: boolean; compactionState?: { compacted: boolean; coveredThroughTurn?: number };
}): (updatedMessages: readonly CanonicalMessage[]) => void {
  const {
    orchestrator, context, model, outboundPriorMessages,
    shareCrossEngineMemory = true, isolatedForeignHistory = false, compactionState
  } = params;
  const { project, agent, session, runId, priorCanonicalMessages } = context;
  const priorLen = priorCanonicalMessages.length;
  const outboundBaseLen = outboundPriorMessages.length;

  let incrementalTailCursor = priorLen;
  let isolatedRunTailCursor = outboundBaseLen;
  let lastPersistedTotal = priorLen + (context.prePersistedUserMessageId ? 1 : 0);
  let prefixReplacedByCompaction = false;
  let attachedHandoffMsgId: string | undefined;
  let upgradedCompactedHandoff = false;

  const relevantPrior = shareCrossEngineMemory ? priorCanonicalMessages : outboundPriorMessages;
  const priorAssistant = [...relevantPrior]
    .reverse()
    .find((msg) => msg.role === 'assistant');
  const priorTurnCount = relevantPrior.reduce((max, msg) => Math.max(max, msg.turnIndex), 0);
  const priorEngine = priorAssistant?.originEngineType;
  const isCrossEngineSwitch = Boolean(
    shareCrossEngineMemory &&
      priorAssistant &&
      priorEngine &&
      priorEngine !== 'native' &&
      priorEngine !== 'direct'
  );
  const isSameEngineModelSwitch = Boolean(
    !isCrossEngineSwitch &&
      priorAssistant &&
      priorAssistant.originModelId &&
      priorAssistant.originModelId !== model.id
  );

  const buildHandoffSummary = (compacted: boolean) => {
    const didCompact = compacted || Boolean(compactionState?.compacted);
    const turns = Math.max(0, compactionState?.coveredThroughTurn ?? priorTurnCount, priorTurnCount);
    if (isCrossEngineSwitch) {
      return {
        syncedTurnCount: turns,
        fromEngineType: priorEngine,
        ...(priorAssistant?.originModelId ? { fromModelId: priorAssistant.originModelId } : {}),
        handoffMode: didCompact ? ('full_projection' as const) : ('delta_catchup' as const)
      };
    }
    if (isSameEngineModelSwitch) {
      return {
        syncedTurnCount: turns,
        fromEngineType: priorEngine ?? ('native' as const),
        fromModelId: priorAssistant!.originModelId,
        handoffMode: didCompact ? ('full_projection' as const) : ('reuse_warm' as const)
      };
    }
    return undefined;
  };

  const maybeUpgradeExistingHandoff = (): void => {
    if (!compactionState?.compacted || upgradedCompactedHandoff || !attachedHandoffMsgId) return;
    const idx = session.messages.findIndex((msg) => msg.id === attachedHandoffMsgId);
    if (idx < 0) return;
    const target = session.messages[idx];
    if (!target?.handoffSummary || target.handoffSummary.handoffMode === 'full_projection') {
      upgradedCompactedHandoff = true;
      return;
    }
    const upgraded: CanonicalMessage = {
      ...target,
      handoffSummary: {
        ...target.handoffSummary,
        syncedTurnCount: Math.max(target.handoffSummary.syncedTurnCount, compactionState.coveredThroughTurn ?? 0),
        handoffMode: 'full_projection'
      }
    };
    session.messages[idx] = upgraded;
    upgradedCompactedHandoff = true;
    try {
      if (!persistMessagesPreservingPendingRemoteSync({ orchestrator, projectId: project.projectId, agentId: agent.agentId, session, runId, modelId: model.id })) {
        orchestrator.store.appendOrUpdateAgentMessages({ projectId: project.projectId, agentId: agent.agentId, startIndex: idx, messages: [upgraded], runId, modelId: model.id });
      }
    } catch { /* best-effort */ }
  };

  const annotateMessage = (m: CanonicalMessage, compacted: boolean): CanonicalMessage => {
    const summary = buildHandoffSummary(compacted);
    const isTrackedHandoff = attachedHandoffMsgId === m.id;
    const attachHandoff =
      m.role === 'assistant' &&
      (!attachedHandoffMsgId || isTrackedHandoff) &&
      m.handoffSummary === undefined &&
      summary !== undefined;
    if (attachHandoff) {
      attachedHandoffMsgId = m.id;
      if (summary.handoffMode === 'full_projection') upgradedCompactedHandoff = true;
    }
    const priorTracked = isTrackedHandoff ? session.messages.find((msg) => msg.id === m.id) : undefined;
    const resolvedHandoff = attachHandoff ? summary : (m.handoffSummary ?? priorTracked?.handoffSummary);
    const isInitialUserTurn =
      m.role === 'user' &&
      (m.id === context.prePersistedUserMessageId || m.id === context.params.clientMessageId);
    const resolvedPeerOrigin = m.peerOrigin ?? (isInitialUserTurn ? context.peerOrigin : undefined);
    const resolvedReferencedPeers =
      m.referencedPeers ?? (isInitialUserTurn ? context.referencedPeers : undefined);
    return {
      ...m,
      ...(m.role === 'assistant' && m.originEngineType === undefined ? { originEngineType: 'native' as const } : {}),
      ...(m.role === 'assistant' && m.originModelId === undefined ? { originModelId: model.id } : {}),
      ...(resolvedHandoff !== undefined ? { handoffSummary: resolvedHandoff } : {}),
      ...(resolvedPeerOrigin !== undefined ? { peerOrigin: resolvedPeerOrigin } : {}),
      ...(resolvedReferencedPeers && resolvedReferencedPeers.length > 0
        ? { referencedPeers: resolvedReferencedPeers.map((p) => ({ ...p })) }
        : {}),
      blocks: m.blocks.map(cloneCanonicalBlock)
    };
  };

  return (updatedMessages) => {
    maybeUpgradeExistingHandoff();
    // Isolated cross-engine history (`shareCrossEngineMemory: false`): append ONLY the newly
    // produced Native run messages at `priorLen` and truncate cleanly on error/abort rollback.
    if (isolatedForeignHistory) {
      const runDelta = Math.max(0, updatedMessages.length - outboundBaseLen);
      const targetTotal = priorLen + runDelta;
      const startOffset = Math.min(isolatedRunTailCursor, outboundBaseLen + runDelta);
      const newFromRun = updatedMessages.slice(Math.max(outboundBaseLen, startOffset));
      const appendAt = priorLen + Math.max(0, startOffset - outboundBaseLen);
      if (session.messages.length > appendAt) session.messages.length = appendAt;
      const dirtyTail = newFromRun.map((m) => annotateMessage(m, false));
      if (dirtyTail.length > 0) session.messages.push(...dirtyTail);
      try {
        if (!persistMessagesPreservingPendingRemoteSync({ orchestrator, projectId: project.projectId, agentId: agent.agentId, session, runId, modelId: model.id })) {
          if (dirtyTail.length > 0) {
            orchestrator.store.appendOrUpdateAgentMessages({ projectId: project.projectId, agentId: agent.agentId, startIndex: appendAt, messages: dirtyTail, runId, modelId: model.id });
          }
          if (targetTotal < lastPersistedTotal) {
            orchestrator.store.truncateAgentMessagesAfter({ agentId: agent.agentId, keepCount: targetTotal });
          }
        }
      } catch { /* best-effort */ }
      isolatedRunTailCursor = Math.max(outboundBaseLen, updatedMessages.length - 1);
      lastPersistedTotal = targetTotal;
      return;
    }

    if (
      prefixReplacedByCompaction ||
      updatedMessages.length < priorLen ||
      (priorLen > 0 && updatedMessages[0]?.id !== outboundPriorMessages[0]?.id)
    ) {
      prefixReplacedByCompaction = true;
      const existingIds = new Set(priorCanonicalMessages.map((m) => m.id));
      const fullClone = updatedMessages.map((m) =>
        existingIds.has(m.id)
          ? { ...m, blocks: m.blocks.map(cloneCanonicalBlock) }
          : annotateMessage(m, true)
      );
      session.messages = fullClone;
      try {
        if (!persistMessagesPreservingPendingRemoteSync({ orchestrator, projectId: project.projectId, agentId: agent.agentId, session, runId, modelId: model.id })) {
          orchestrator.store.replaceAgentMessages({ projectId: project.projectId, agentId: agent.agentId, messages: fullClone, runId, modelId: model.id });
        }
      } catch { /* Best-effort persistence if agent/project was concurrently deleted. */ }
      incrementalTailCursor = Math.max(0, fullClone.length - 1);
      lastPersistedTotal = fullClone.length;
      return;
    }

    const startIdx = Math.max(priorLen, incrementalTailCursor);
    const dirtyTail: CanonicalMessage[] = [];
    for (let i = startIdx; i < updatedMessages.length; i += 1) {
      const m = updatedMessages[i];
      if (m) {
        dirtyTail.push(annotateMessage(m, false));
      }
    }

    if (session.messages.length > startIdx) {
      session.messages.length = startIdx;
    } else if (session.messages.length < priorLen) {
      session.messages = cloneCanonicalMessages(priorCanonicalMessages);
    }
    for (const clonedTailMsg of dirtyTail) {
      session.messages.push(clonedTailMsg);
    }

    try {
      if (!persistMessagesPreservingPendingRemoteSync({ orchestrator, projectId: project.projectId, agentId: agent.agentId, session, runId, modelId: model.id })) {
        if (dirtyTail.length > 0) {
          orchestrator.store.appendOrUpdateAgentMessages({ projectId: project.projectId, agentId: agent.agentId, startIndex: startIdx, messages: dirtyTail, runId, modelId: model.id });
        }
        if (updatedMessages.length < lastPersistedTotal) {
          orchestrator.store.truncateAgentMessagesAfter({ agentId: agent.agentId, keepCount: updatedMessages.length });
        }
      }
    } catch { /* Best-effort persistence if agent/project was concurrently deleted. */ }

    incrementalTailCursor = Math.max(priorLen, updatedMessages.length - 1);
    lastPersistedTotal = updatedMessages.length;
  };
}

export interface NativeEventConsumptionResult {
  recordedEvents: EventEnvelope[];
  emittedApprovalResolutions: Set<string>;
  emittedChoiceResolutions: Set<string>;
  finalState: AgentLifecycleState;
  endedPaused: boolean;
  runFinalStatus: 'completed' | 'aborted' | 'failed';
  runTokensDelta: number;
  runTurnsDelta: number;
}

/**
 * Streams events from a native `AgentRuntime`, pre-registers pending approvals/choices
 * before SSE broadcast to prevent RPC races, updates agent lifecycle state, persists
 * provider auth errors, and records every event onto the orchestrator event log.
 */
export async function consumeNativeRuntimeEvents(params: {
  orchestrator: LocalWorkspaceOrchestrator; interactions: InteractionRegistry;
  preRegisteredApprovals?: Map<string, Promise<ApprovalDecision>>; context: RunContext;
  model: ModelProfile; stream: AsyncIterable<EventEnvelope>;
  onProviderAuthError?: (context: ProviderAuthErrorContext) => void | Promise<void>;
  beforeRecordRunFinished?: (status: 'completed' | 'aborted' | 'failed') => Promise<void>;
}): Promise<NativeEventConsumptionResult> {
  const {
    orchestrator, interactions, preRegisteredApprovals, context,
    model, stream, onProviderAuthError, beforeRecordRunFinished
  } = params;
  const { project, agent, runId, controller, groupId } = context;

  const recordedEvents: EventEnvelope[] = [];
  const emittedApprovalResolutions = new Set<string>();
  const emittedChoiceResolutions = new Set<string>();
  let finalState: AgentLifecycleState = 'WAITING';
  let endedPaused = false;
  let runFinalStatus: 'completed' | 'aborted' | 'failed' = 'completed';
  let runTokensDelta = 0;
  let runTurnsDelta = 0;

  try {
  for await (const env of stream) {
    if (env.payload.type === 'message.user') {
      context.userMessageRecorded = true;
      if (context.suppressUserMessageEvent) {
        continue;
      }
    } else if (env.payload.type === 'tool.approval_required') {
      const entry = interactions.ensurePendingApprovalEntry(
        {
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          callId: env.payload.callId,
          toolName: env.payload.toolName,
          args: env.payload.args
        },
        controller.signal
      );
      preRegisteredApprovals?.set(entry.key, entry.promise);
      await orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
    } else if (env.payload.type === 'tool.approval_resolved') {
      emittedApprovalResolutions.add(env.payload.callId);
      await orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
    } else if (env.payload.type === 'interaction.choice_requested') {
      interactions.ensurePendingChoiceEntry(
        {
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          callId: env.payload.callId,
          question: env.payload.question,
          options: env.payload.options,
          ...(env.payload.allowMultiple !== undefined
            ? { allowMultiple: env.payload.allowMultiple }
            : {}),
          ...(env.payload.allowCustomInput !== undefined
            ? { allowCustomInput: env.payload.allowCustomInput }
            : {})
        },
        controller.signal
      );
      await orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
    } else if (env.payload.type === 'interaction.choice_resolved') {
      emittedChoiceResolutions.add(env.payload.callId);
      await orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
    } else if (
      env.payload.type === 'tool.started' ||
      env.payload.type === 'turn.llm_request'
    ) {
      await orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
    } else if (env.payload.type === 'turn.llm_response') {
      runTurnsDelta += 1;
    } else if (env.payload.type === 'run.paused') {
      endedPaused = true;
      finalState = 'PAUSED';
      await orchestrator.updateAgentLifecycleState(agent.agentId, 'PAUSED');
    } else if (env.payload.type === 'run.finished') {
      runFinalStatus = env.payload.status;
      runTokensDelta =
        env.payload.totalUsage.inputTokens +
        env.payload.totalUsage.cacheReadTokens +
        env.payload.totalUsage.cacheWriteTokens +
        env.payload.totalUsage.outputTokens;
      await beforeRecordRunFinished?.(env.payload.status).catch(() => {});
    }

    if (
      env.payload.type === 'run.finished' &&
      env.payload.status === 'failed' &&
      env.payload.error
    ) {
      const authStatus = detectProviderAuthHttpStatus(env.payload.error);
      if (authStatus !== undefined && onProviderAuthError) {
        await Promise.resolve(
          onProviderAuthError({
            projectId: project.projectId,
            agentId: agent.agentId,
            runId,
            model,
            status: authStatus,
            errorMessage: env.payload.error
          })
        ).catch(() => {});
      }
    }

    let enrichedPayload = env.payload;
    if (env.payload.type === 'message.user') {
      const addPeerOrigin = context.peerOrigin && !env.payload.peerOrigin;
      const addReferencedPeers =
        context.referencedPeers &&
        context.referencedPeers.length > 0 &&
        !env.payload.referencedPeers?.length;
      if (addPeerOrigin || addReferencedPeers) {
        enrichedPayload = {
          ...env.payload,
          ...(addPeerOrigin ? { peerOrigin: context.peerOrigin } : {}),
          ...(addReferencedPeers
            ? { referencedPeers: context.referencedPeers!.map((p) => ({ ...p })) }
            : {})
        };
      }
    } else if (env.payload.type === 'run.finished' && env.payload.status === 'completed') {
      const hasPendingSteer = prePersistPendingSteeredInbox({
        orchestrator,
        projectId: project.projectId,
        agentId: agent.agentId,
        runId,
        modelId: model.id,
        session: context.session
      });
      if (hasPendingSteer) enrichedPayload = { ...env.payload, hasPendingSteer: true };
    } else if (
      (env.payload.type === 'tool.started' || env.payload.type === 'tool.finished') &&
      !env.payload.peerHandoff
    ) {
      const handoff = extractNativePeerHandoffFromEvent(env.payload, (id) =>
        orchestrator.store.getAgent(id)
      );
      if (handoff) enrichedPayload = { ...env.payload, peerHandoff: handoff };
    }

    const recorded = orchestrator.recordEvent({
      projectId: env.projectId,
      agentId: env.agentId,
      runId: env.runId,
      payload: enrichedPayload,
      timestamp: env.timestamp,
      ...(env.groupId !== undefined
        ? { groupId: env.groupId }
        : groupId !== undefined
          ? { groupId }
          : {})
    });
    recordedEvents.push(recorded);
  }
  } finally {
    if (preRegisteredApprovals) {
      const prefix = `${project.projectId}\0${agent.agentId}\0${runId}\0`;
      for (const key of preRegisteredApprovals.keys()) {
        if (key.startsWith(prefix)) {
          preRegisteredApprovals.delete(key);
        }
      }
    }
  }

  return {
    recordedEvents,
    emittedApprovalResolutions,
    emittedChoiceResolutions,
    finalState,
    endedPaused,
    runFinalStatus,
    runTokensDelta,
    runTurnsDelta
  };
}
