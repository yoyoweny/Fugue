import type { EventEnvelope } from '@fugue/protocol';
import { trackFirstTokenIfPending } from '../../services/desktop-diagnostics';
import {
  resolveInteractionScopedKey,
  sortInspectorTurnsDesc,
  userChoiceRequestToPending
} from '../helpers/interaction-and-utils';
import {
  isAssistantChatBubble,
  mergeHydratedWithLiveMessages,
  persistedApprovalToPending,
  persistedItemsToChatMessages,
  persistedTurnToTelemetry
} from '../helpers/message-hydration';
import {
  omitRecordKey,
  ownRecordGet,
  setOwnRecordValue,
  withOwnRecordValue
} from '../helpers/preferences-storage';
import type { StreamDeltaBatchFlush } from '../stream-buffer';
import type {
  ChatTurnMessage,
  InspectorTurnTelemetry,
  PendingToolApproval
} from '../workbench-types';
import {
  getAgentConfigMutationEpoch,
  hasInFlightAgentConfigMutation
} from './acp-scan-ops';
import type { WorkbenchStoreContext } from './context';
import { HISTORY_PAGE_SIZE } from './quiet-power-ops';
import { handleInteractionAndAuxEnvelope } from './stream-interaction-handlers';
import { handleRunAndTurnEnvelope } from './stream-run-handlers';
import { handleToolAndCollabEnvelope } from './stream-tool-handlers';

export async function hydrateAgentHistory(
  ctx: WorkbenchStoreContext,
  projectId: string,
  agentId: string
): Promise<void> {
  const client = ctx.getClient();
  if (!client || ctx.getState().connectionMode !== 'live' || !agentId) {
    return;
  }

  const startConfigEpoch = getAgentConfigMutationEpoch(agentId);
  const startedDuringConfigMutation = hasInFlightAgentConfigMutation(agentId);
  try {
    const history = await client.getSessionHistory({
      projectId,
      agentId,
      limit: HISTORY_PAGE_SIZE
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    const hydratedMessages = persistedItemsToChatMessages(history.messages);
    const hydratedTurns = history.inspectorTurns.map(persistedTurnToTelemetry);
    const hydratedApprovals = history.pendingApprovals.map(persistedApprovalToPending);
    const hydratedChoices = (history.pendingChoices ?? []).map((req) =>
      userChoiceRequestToPending(req)
    );

    ctx.setState((prev) => {
      const isAgentBusyOrStreaming =
        prev.messages.some((m) => m.agentId === agentId && m.streaming) ||
        Boolean(ownRecordGet(prev.agentActivityById, agentId)) ||
        prev.agents.some((a) => a.agentId === agentId && a.lifecycleState === 'WORKING');
      let mergedMessages: ChatTurnMessage[];
      if (isAgentBusyOrStreaming) {
        const existingForAgent = prev.messages.filter((m) => m.agentId === agentId);
        mergedMessages = [
          ...prev.messages.filter((m) => m.agentId !== agentId),
          ...mergeHydratedWithLiveMessages(hydratedMessages, existingForAgent)
        ];
      } else {
        mergedMessages = [
          ...prev.messages.filter((m) => m.agentId !== agentId),
          ...hydratedMessages
        ];
      }

      const otherTurns = prev.inspectorTurns.filter((t) => t.agentId !== agentId);
      const turnById = new Map<string, InspectorTurnTelemetry>();
      for (const t of hydratedTurns) {
        turnById.set(t.id, t);
      }
      if (isAgentBusyOrStreaming) {
        for (const t of prev.inspectorTurns.filter((item) => item.agentId === agentId)) {
          turnById.set(t.id, t);
        }
      }
      const mergedAgentTurns = Array.from(turnById.values());
      const mergedTurns = [...otherTurns, ...mergedAgentTurns];

      const otherApprovals = prev.approvals.filter((a) => a.agentId !== agentId);
      const approvalByKey = new Map<string, PendingToolApproval>();
      for (const a of hydratedApprovals) {
        approvalByKey.set(resolveInteractionScopedKey(a), a);
      }
      const mergedApprovals = [...otherApprovals, ...Array.from(approvalByKey.values())];

      const filteredChoices = hydratedChoices.filter((choice) => {
        const scoped = resolveInteractionScopedKey(choice);
        return (
          !ownRecordGet(prev.resolvedChoicesByCallId, scoped) &&
          !ownRecordGet(prev.resolvedChoicesByCallId, choice.callId)
        );
      });
      const nextPendingChoicesByAgent =
        filteredChoices.length > 0
          ? {
              ...prev.pendingChoicesByAgent,
              [agentId]: filteredChoices
            }
          : omitRecordKey(prev.pendingChoicesByAgent, agentId);

      const latestTurn = sortInspectorTurnsDesc(mergedAgentTurns)[0];
      const nextSelectedTurnId =
        prev.activeAgentId === agentId
          ? mergedAgentTurns.some((t) => t.id === prev.selectedInspectorTurnId)
            ? prev.selectedInspectorTurnId
            : latestTurn?.id
          : prev.selectedInspectorTurnId;

      const canSyncHandleState =
        !startedDuringConfigMutation &&
        !hasInFlightAgentConfigMutation(agentId) &&
        getAgentConfigMutationEpoch(agentId) === startConfigEpoch;
      const matchedAgent = prev.agents.find((a) => a.agentId === agentId);
      const nextAcpHandleStateByAgent = !canSyncHandleState
        ? prev.acpHandleStateByAgent
        : history.acpHandleState
          ? !matchedAgent || matchedAgent.engineType === history.acpHandleState.engineType
            ? { ...prev.acpHandleStateByAgent, [agentId]: history.acpHandleState }
            : prev.acpHandleStateByAgent
          : omitRecordKey(prev.acpHandleStateByAgent, agentId);

      return {
        ...prev,
        lastSeenSeqByProject: {
          ...prev.lastSeenSeqByProject,
          [projectId]: Math.max(ownRecordGet(prev.lastSeenSeqByProject, projectId) ?? 0, history.latestSeq)
        },
        messages: mergedMessages,
        inspectorTurns: mergedTurns,
        approvals: mergedApprovals,
        pendingChoicesByAgent: nextPendingChoicesByAgent,
        ...(history.activePlan
          ? {
              activePlanByAgent: {
                ...prev.activePlanByAgent,
                [agentId]: history.activePlan
              }
            }
          : {}),
        acpHandleStateByAgent: nextAcpHandleStateByAgent,
        selectedInspectorTurnId: nextSelectedTurnId,
        historyPaginationByAgent: withOwnRecordValue(prev.historyPaginationByAgent, agentId, {
          hasMore: Boolean(history.hasMore),
          loadingMore: false,
          ...(history.totalMessageCount !== undefined
            ? { totalMessageCount: history.totalMessageCount }
            : {}),
          ...(history.oldestMessageId ?? hydratedMessages[0]?.id
            ? { oldestMessageId: history.oldestMessageId ?? hydratedMessages[0]?.id }
            : {})
        })
      };
    });
    ctx.hydratedAgents.add(agentId);
    const activeHistoryAlert = ctx.getState().systemAlerts.find((a) => a.id === 'history-error');
    if (activeHistoryAlert?.kind === 'history-error' && activeHistoryAlert.agentId === agentId) {
      ctx.dismissSystemAlert('history-error');
    }
  } catch (err) {
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    const detail = err instanceof Error ? err.message : String(err);
    ctx.setState((prev) => ({
      ...prev,
      statusBanner: ctx.preferChineseLocale()
        ? `加载会话历史失败：${detail}`
        : `Failed to load conversation history: ${detail}`
    }));
    ctx.upsertSystemAlert?.({
      id: 'history-error',
      kind: 'history-error',
      projectId,
      agentId,
      detail,
      createdAt: Date.now()
    });
  }
}

export function ingestEnvelope(ctx: WorkbenchStoreContext, envelope: EventEnvelope): void {
  const prevLastSeenSeq = Math.max(
    ownRecordGet(ctx.getState().lastSeenSeqByProject, envelope.projectId) ?? 0,
    ctx.latestSeqByProject.get(envelope.projectId) ?? 0
  );
  const nextProjectSeq = Math.max(prevLastSeenSeq, envelope.seq);
  ctx.latestSeqByProject.set(envelope.projectId, nextProjectSeq);

  // Anti-lag high-concurrency streaming: buffer `message.delta` tokens without firing a
  // synchronous per-token React state notification; `applyStreamBatches` commits both deltas
  // and `lastSeenSeqByProject` atomically on the coalesced flush window.
  if (ctx.batcher.pushEnvelope(envelope)) {
    return;
  }

  ctx.setState((prev) => {
    const currentSeq = ownRecordGet(prev.lastSeenSeqByProject, envelope.projectId) ?? 0;
    if (currentSeq >= nextProjectSeq) {
      return prev;
    }
    return {
      ...prev,
      lastSeenSeqByProject: {
        ...prev.lastSeenSeqByProject,
        [envelope.projectId]: nextProjectSeq
      }
    };
  });

  if (handleRunAndTurnEnvelope(ctx, envelope, prevLastSeenSeq)) {
    return;
  }
  if (handleToolAndCollabEnvelope(ctx, envelope, prevLastSeenSeq)) {
    return;
  }
  handleInteractionAndAuxEnvelope(ctx, envelope, prevLastSeenSeq);
}

export function applyStreamBatches(
  ctx: WorkbenchStoreContext,
  batches: StreamDeltaBatchFlush[]
): void {
  if (batches.length === 0) {
    return;
  }

  ctx.setState((prev) => {
    const nextMessages = [...prev.messages];
    const nextMessagesByAgent: Record<string, ChatTurnMessage[]> = { ...prev.messagesByAgent };
    const clonedAgentBuckets = new Set<string>();
    const ensureAgentBucket = (agentId: string): ChatTurnMessage[] => {
      if (!clonedAgentBuckets.has(agentId)) {
        setOwnRecordValue(nextMessagesByAgent, agentId, [...(ownRecordGet(prev.messagesByAgent, agentId) ?? [])]);
        clonedAgentBuckets.add(agentId);
      }
      return ownRecordGet(nextMessagesByAgent, agentId)!;
    };
    const nextActivity = { ...prev.agentActivityById };
    let nextSeqMap: Record<string, number> | undefined;

    for (const batch of batches) {
      if (batch.lastSeq !== undefined) {
        const currentSeq = ownRecordGet(nextSeqMap ?? prev.lastSeenSeqByProject, batch.projectId) ?? 0;
        if (batch.lastSeq > currentSeq) {
          if (!nextSeqMap) {
            nextSeqMap = { ...prev.lastSeenSeqByProject };
          }
          setOwnRecordValue(nextSeqMap, batch.projectId, batch.lastSeq);
        }
      }
      const batchTs = batch.timestamp ?? Date.now();
      const matchedAgent = prev.agents.find((a) => a.agentId === batch.agentId);
      trackFirstTokenIfPending(batch.agentId, matchedAgent?.engineType);
      setOwnRecordValue(nextActivity, batch.agentId, {
        phase: batch.channel === 'thinking' ? 'thinking' : 'responding',
        startedAt: ownRecordGet(nextActivity, batch.agentId)?.startedAt ?? batchTs
      });

      let lastAgentMsgIdx = -1;
      for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
        const candidate = nextMessages[i];
        if (
          candidate &&
          candidate.projectId === batch.projectId &&
          candidate.agentId === batch.agentId
        ) {
          lastAgentMsgIdx = i;
          break;
        }
      }

      const tail = lastAgentMsgIdx !== -1 ? nextMessages[lastAgentMsgIdx] : undefined;
      const tailRunMatches =
        tail !== undefined &&
        (batch.runId === undefined ? tail.runId === undefined : tail.runId === batch.runId);
      const canMergeIntoTail = Boolean(
        tail &&
          isAssistantChatBubble(tail) &&
          tailRunMatches &&
          (tail.turn === batch.turn || (tail.streaming && tail.text.trim().length === 0))
      );
      const idx = canMergeIntoTail ? lastAgentMsgIdx : -1;

      if (idx === -1) {
        if (tail && tail.role === 'assistant' && tail.streaming) {
          const finalizedTail: ChatTurnMessage = { ...tail, streaming: false };
          nextMessages[lastAgentMsgIdx] = finalizedTail;
          const bucket = ensureAgentBucket(batch.agentId);
          const bucketIdx = bucket.lastIndexOf(tail);
          if (bucketIdx !== -1) {
            bucket[bucketIdx] = finalizedTail;
          }
        }
        const activeAgent = prev.agents.find((a) => a.agentId === batch.agentId);
        const baseStreamId = batch.runId
          ? `stream-${batch.agentId}-${batch.runId}-${batch.turn}`
          : `stream-${batch.agentId}-${batch.turn}`;
        const createdId = nextMessages.some((m) => m.id === baseStreamId)
          ? `${baseStreamId}-${nextMessages.length}`
          : baseStreamId;
        const createdMsg: ChatTurnMessage = {
          id: createdId,
          projectId: batch.projectId,
          agentId: batch.agentId,
          ...(batch.runId !== undefined ? { runId: batch.runId } : {}),
          ...(activeAgent?.modelId ? { modelId: activeAgent.modelId } : {}),
          ...(activeAgent?.engineType ? { originEngineType: activeAgent.engineType } : {}),
          role: 'assistant',
          kind: 'chat',
          turn: batch.turn,
          thinking: batch.channel === 'thinking' ? batch.delta : undefined,
          text: batch.channel === 'text' ? batch.delta : '',
          streaming: true,
          createdAt: batchTs
        };
        nextMessages.push(createdMsg);
        ensureAgentBucket(batch.agentId).push(createdMsg);
      } else {
        const current = nextMessages[idx];
        if (!current) {
          continue;
        }
        const isTurnTransition = current.turn !== batch.turn;
        const incomingTurnStreamId = batch.runId
          ? `stream-${batch.agentId}-${batch.runId}-${batch.turn}`
          : `stream-${batch.agentId}-${batch.turn}`;
        const shouldRecordLastMessageId =
          isTurnTransition || current.id !== incomingTurnStreamId;
        const nextThinking =
          batch.channel === 'thinking'
            ? current.thinking && current.thinking.length > 0 && isTurnTransition
              ? `${current.thinking}\n\n${batch.delta}`
              : `${current.thinking ?? ''}${batch.delta}`
            : current.thinking;
        const nextText =
          batch.channel === 'text'
            ? isTurnTransition && current.text.trim().length === 0
              ? batch.delta
              : `${current.text}${batch.delta}`
            : current.text;
        const activeAgent =
          current.originEngineType === undefined
            ? prev.agents.find((a) => a.agentId === batch.agentId)
            : undefined;
        const updatedMsg: ChatTurnMessage = {
          ...current,
          ...(activeAgent?.engineType ? { originEngineType: activeAgent.engineType } : {}),
          ...(shouldRecordLastMessageId ? { lastMessageId: incomingTurnStreamId } : {}),
          turn: batch.turn,
          thinking: nextThinking,
          text: nextText,
          streaming: true
        };
        nextMessages[idx] = updatedMsg;
        const bucket = ensureAgentBucket(batch.agentId);
        let bucketIdx = bucket.lastIndexOf(current);
        if (bucketIdx === -1) {
          bucketIdx = bucket.findIndex((m) => m.id === current.id);
        }
        if (bucketIdx !== -1) {
          bucket[bucketIdx] = updatedMsg;
        } else {
          bucket.push(updatedMsg);
        }
      }
    }

    return {
      ...prev,
      ...(nextSeqMap ? { lastSeenSeqByProject: nextSeqMap } : {}),
      messages: nextMessages,
      messagesByAgent: nextMessagesByAgent,
      messagesByAgentId: nextMessagesByAgent,
      agentActivityById: nextActivity
    };
  });
}
