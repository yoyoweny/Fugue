import type { EventEnvelope } from '@fugue/protocol';
import { formatEngineLabel } from '../../i18n';
import {
  buildInteractionScopedKey,
  resolveChoiceLabels,
  resolveInteractionScopedKey
} from '../helpers/interaction-and-utils';
import { omitRecordKey, ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type {
  ChatTurnMessage,
  InspectorCompactionRecord,
  PendingUserChoice,
  ResolvedUserChoice,
  RightPanelTabId
} from '../workbench-types';
import { applyAcpLifecycleProgressEvent } from './acp-lifecycle-ops';
import type { WorkbenchStoreContext } from './context';

export function handleInteractionAndAuxEnvelope(
  ctx: WorkbenchStoreContext,
  envelope: EventEnvelope,
  prevLastSeenSeq: number
): boolean {
  const { payload } = envelope;

  switch (payload.type) {
    case 'context.compacted': {
      const record: InspectorCompactionRecord = {
        id: `cmp-${envelope.runId}-${envelope.seq}`,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        beforeTokens: payload.beforeTokens,
        afterTokens: payload.afterTokens,
        previousStateCard: payload.previousStateCard,
        stateCard: payload.stateCard,
        timestamp: envelope.timestamp
      };
      ctx.setState((prev) => ({
        ...prev,
        compactions: [record, ...prev.compactions.filter((c) => c.id !== record.id)]
      }));
      return true;
    }
    case 'bridge.fallback': {
      ctx.batcher.flushNow();
      const agentMessages = ctx
        .getState()
        .messages.filter(
          (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
        );
      const currentTurn = agentMessages[agentMessages.length - 1]?.turn ?? 1;
      const fromLabel = formatEngineLabel(payload.fromEngine, 'en');
      const noticeMsg: ChatTurnMessage = {
        id: `fallback-${envelope.runId}-${envelope.seq}`,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId,
        role: 'system',
        kind: 'bridge_fallback',
        turn: currentTurn,
        text: `Switched from ${fromLabel} to ${payload.toModelId}: ${payload.detail}`,
        fallbackNotice: {
          fromEngine: payload.fromEngine,
          toModelId: payload.toModelId,
          reason: payload.reason,
          detail: payload.detail
        },
        createdAt: envelope.timestamp
      };

      ctx.setState((prev) => ({
        ...prev,
        messages: prev.messages.some((m) => m.id === noticeMsg.id)
          ? prev.messages
          : [...prev.messages, noticeMsg],
        bridgeStatuses: prev.bridgeStatuses.map((b) =>
          b.engineType === payload.fromEngine
            ? {
                ...b,
                quotaExhausted: payload.reason === 'quota_exhausted' ? true : b.quotaExhausted,
                detail: payload.detail
              }
            : b
        ),
        acpAgents: prev.acpAgents.map((a) =>
          a.engineType === payload.fromEngine
            ? {
                ...a,
                quotaExhausted: payload.reason === 'quota_exhausted' ? true : a.quotaExhausted,
                detail: payload.detail
              }
            : a
        ),
        statusBanner: `Switched from ${fromLabel} to ${payload.toModelId}: ${payload.detail}`
      }));
      return true;
    }
    case 'interaction.choice_requested': {
      ctx.batcher.flushNow();
      const scopedKey = buildInteractionScopedKey(
        envelope.projectId,
        envelope.agentId,
        envelope.runId,
        payload.callId
      );
      const choice: PendingUserChoice = {
        callId: payload.callId,
        scopedKey,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId,
        question: payload.question,
        options: payload.options.map((opt) => ({ ...opt })),
        allowMultiple: payload.allowMultiple === true,
        allowCustomInput: payload.allowCustomInput !== false,
        requestedAt: envelope.timestamp
      };
      const isStaleHistoricalChoice = ctx.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
      ctx.setState((prev) => {
        if (ownRecordGet(prev.resolvedChoicesByCallId, scopedKey)) {
          return prev;
        }
        const existing = ownRecordGet(prev.pendingChoicesByAgent, envelope.agentId) ?? [];
        const nextList = [
          ...existing.filter((item) => resolveInteractionScopedKey(item) !== scopedKey),
          choice
        ];
        const isUnfocused =
          prev.activeAgentId !== envelope.agentId ||
          prev.newChatDraft !== null ||
          prev.activeMainView !== 'chat';
        return {
          ...prev,
          unreadAgentIds:
            !isStaleHistoricalChoice &&
            isUnfocused &&
            !prev.unreadAgentIds.includes(envelope.agentId)
              ? [...prev.unreadAgentIds, envelope.agentId]
              : prev.unreadAgentIds,
          pendingChoicesByAgent: withOwnRecordValue(prev.pendingChoicesByAgent, envelope.agentId, nextList)
        };
      });
      if (!isStaleHistoricalChoice) {
        const agent = ctx.getState().agents.find((a) => a.agentId === envelope.agentId);
        ctx.notifyInBackground(
          `${agent?.displayName ?? 'Fugue'} · Question`,
          payload.question.slice(0, 140)
        );
      }
      return true;
    }
    case 'interaction.choice_resolved': {
      const scopedKey = buildInteractionScopedKey(
        envelope.projectId,
        envelope.agentId,
        envelope.runId,
        payload.callId
      );
      ctx.setState((prev) => {
        const existingList = ownRecordGet(prev.pendingChoicesByAgent, envelope.agentId) ?? [];
        const pending = existingList.find(
          (item) => resolveInteractionScopedKey(item) === scopedKey
        );
        const remaining = existingList.filter(
          (item) => resolveInteractionScopedKey(item) !== scopedKey
        );
        const priorResolved = ownRecordGet(prev.resolvedChoicesByCallId, scopedKey);
        const options = pending?.options ?? priorResolved?.options ?? [];
        const question = pending?.question ?? priorResolved?.question ?? '';
        const customText =
          typeof payload.customText === 'string' && payload.customText.trim().length > 0
            ? payload.customText.trim()
            : undefined;
        const resolved: ResolvedUserChoice = {
          callId: payload.callId,
          scopedKey,
          runId: envelope.runId,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          question,
          options,
          selectedOptionIds: [...payload.selectedOptionIds],
          selectedLabels: resolveChoiceLabels(options, payload.selectedOptionIds),
          ...(customText !== undefined ? { customText } : {}),
          ...(payload.cancelled ? { cancelled: true } : {}),
          resolvedAt: envelope.timestamp
        };
        return {
          ...prev,
          pendingChoicesByAgent:
            remaining.length > 0
              ? withOwnRecordValue(prev.pendingChoicesByAgent, envelope.agentId, remaining)
              : omitRecordKey(prev.pendingChoicesByAgent, envelope.agentId),
          resolvedChoicesByCallId: withOwnRecordValue(prev.resolvedChoicesByCallId, scopedKey, resolved)
        };
      });
      return true;
    }
    case 'ui.open_url': {
      const eventKey =
        envelope.seq > 0
          ? `${envelope.projectId}:${envelope.seq}`
          : `${envelope.projectId}:${envelope.agentId}:${envelope.runId}:${envelope.timestamp}:${payload.target}:${payload.url}`;
      const isHistoricalReplay = ctx.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
      if (ctx.seenUiActionKeys.has(eventKey) || isHistoricalReplay) {
        return true;
      }
      ctx.seenUiActionKeys.add(eventKey);

      if (payload.target === 'external_browser') {
        void ctx.openExternalUrlImpl(payload.url).catch((err) => {
          if (ctx.isDisposed()) return;
          const detail = err instanceof Error ? err.message : String(err);
          ctx.setState((prev) => ({
            ...prev,
            statusBanner: `Failed to open external URL: ${detail}`
          }));
        });
      } else if (payload.target === 'preview_panel') {
        ctx.openWorkbenchTab(envelope.agentId, {
          kind: 'browser',
          url: payload.url,
          ...(payload.title ? { title: payload.title } : {}),
          reuseSingleton: false
        });
        ctx.setState((prev) => ({
          ...prev,
          previewUrlByAgent: withOwnRecordValue(prev.previewUrlByAgent, envelope.agentId, payload.url),
          ...(prev.activeAgentId === envelope.agentId
            ? {
                inspectorOpen: true,
                rightPanelTab: 'preview' as RightPanelTabId
              }
            : {})
        }));
      }
      return true;
    }
    case 'swarm.updated': {
      const incomingSwarm = payload.swarm;
      const coordinatorId = incomingSwarm.coordinatorAgentId || envelope.agentId;
      const state = ctx.getState();
      const prevStatus = ownRecordGet(state.swarmSessionsByAgent, coordinatorId)?.status;
      const shouldAutoExposeSwarmTab =
        incomingSwarm.status === 'active' &&
        prevStatus !== 'active' &&
        state.activeAgentId === coordinatorId;
      ctx.setState((prev) => ({
        ...prev,
        swarmSessionsByAgent: withOwnRecordValue(prev.swarmSessionsByAgent, coordinatorId, incomingSwarm)
      }));
      if (shouldAutoExposeSwarmTab) {
        ctx.openWorkbenchTab(coordinatorId, {
          kind: 'swarm',
          reuseSingleton: true
        });
      }
      return true;
    }
    case 'session.rewound': {
      ctx.batcher.flushNow();
      const state = ctx.getState();
      const existingAgentMsgs =
        ownRecordGet(state.messagesByAgent, envelope.agentId) ??
        state.messages.filter((m) => m.agentId === envelope.agentId);
      const targetIdx = existingAgentMsgs.findIndex((m) => m.id === payload.targetMessageId);
      if (targetIdx !== -1) {
        const kept = existingAgentMsgs.slice(0, targetIdx);
        ctx.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WAITING' } : a
          ),
          messages: [
            ...prev.messages.filter((m) => m.agentId !== envelope.agentId),
            ...kept
          ],
          agentActivityById: omitRecordKey(prev.agentActivityById, envelope.agentId),
          pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, envelope.agentId)
        }));
      } else if (
        state.connectionMode === 'live' &&
        ctx.getClient() &&
        existingAgentMsgs.length !== payload.remainingCount
      ) {
        void ctx.hydrateAgentHistory(envelope.projectId, envelope.agentId).catch(() => undefined);
      }
      return true;
    }
    case 'plan.updated': {
      ctx.setState((prev) => ({
        ...prev,
        activePlanByAgent: withOwnRecordValue(prev.activePlanByAgent, envelope.agentId, payload.plan)
      }));
      return true;
    }
    case 'acp.lifecycle.progress': {
      applyAcpLifecycleProgressEvent(ctx, payload.progress);
      return true;
    }
    default:
      return false;
  }
}
