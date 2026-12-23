import { computeTriggerThreshold, type EventEnvelope } from '@fugue/protocol';
import { trackTurnCompleted } from '../../services/desktop-diagnostics';
import {
  classifyRunError,
  cloneAttachments,
  cloneFileAttachments,
  resolveInteractionScopedKey
} from '../helpers/interaction-and-utils';
import {
  omitRecordKey,
  ownRecordGet,
  setOwnRecordValue,
  withOwnRecordValue,
  writeStoredTurnVersions
} from '../helpers/preferences-storage';
import type {
  ChatTurnMessage,
  InspectorTurnTelemetry,
  TurnVersionGroup
} from '../workbench-types';
import { deriveAcpHealthMap } from './acp-slice';
import type { WorkbenchStoreContext } from './context';
import {
  consumeActiveRetryAttempt,
  drainNextQueuedFollowup,
  resolveRetryRunFinishOutcome
} from './quiet-power-ops';
import { GENERAL_PROJECT_ID, LONG_RUN_NOTIFICATION_THRESHOLD_MS } from './types';

export function handleRunAndTurnEnvelope(
  ctx: WorkbenchStoreContext,
  envelope: EventEnvelope,
  prevLastSeenSeq: number
): boolean {
  const { payload } = envelope;

  switch (payload.type) {
    case 'run.started': {
      ctx.runStartedAtByRunId.set(envelope.runId, envelope.timestamp);
      ctx.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WORKING' } : a
        ),
        agentActivityById: withOwnRecordValue(
          prev.agentActivityById,
          envelope.agentId,
          ownRecordGet(prev.agentActivityById, envelope.agentId) ?? {
            phase: 'connecting',
            startedAt: envelope.timestamp
          }
        )
      }));
      return true;
    }
    case 'message.user': {
      ctx.promptByRunId.set(envelope.runId, payload.text);
      const incomingAttachments = cloneAttachments(payload.attachments);
      const incomingFileAttachments = cloneFileAttachments(payload.fileAttachments);
      const incomingReferencedPeers =
        payload.referencedPeers && payload.referencedPeers.length > 0
          ? payload.referencedPeers.map((peer) => ({ ...peer }))
          : undefined;
      ctx.setState((prev) => {
        const byIdIdx = prev.messages.findIndex((m) => m.id === payload.messageId);
        if (byIdIdx !== -1) {
          const existing = prev.messages[byIdIdx];
          if (!existing) {
            return prev;
          }
          const nextMessages = [...prev.messages];
          nextMessages[byIdIdx] = {
            ...existing,
            runId: envelope.runId,
            turn: payload.turn,
            ...(incomingAttachments ? { attachments: incomingAttachments } : {}),
            ...(incomingFileAttachments ? { fileAttachments: incomingFileAttachments } : {}),
            ...(payload.peerOrigin ? { peerOrigin: payload.peerOrigin } : {}),
            ...(incomingReferencedPeers ? { referencedPeers: incomingReferencedPeers } : {})
          };
          return { ...prev, messages: nextMessages };
        }

        const sameRunIdx = prev.messages.findIndex(
          (m) =>
            m.role === 'user' &&
            m.agentId === envelope.agentId &&
            m.runId === envelope.runId &&
            m.text === payload.text
        );
        if (sameRunIdx !== -1) {
          const existing = prev.messages[sameRunIdx];
          if (!existing) {
            return prev;
          }
          const nextMessages = [...prev.messages];
          nextMessages[sameRunIdx] = {
            ...existing,
            id: payload.messageId,
            turn: payload.turn,
            ...(incomingAttachments ? { attachments: incomingAttachments } : {}),
            ...(incomingFileAttachments ? { fileAttachments: incomingFileAttachments } : {}),
            ...(payload.peerOrigin ? { peerOrigin: payload.peerOrigin } : {}),
            ...(incomingReferencedPeers ? { referencedPeers: incomingReferencedPeers } : {})
          };
          return { ...prev, messages: nextMessages };
        }

        const userMsg: ChatTurnMessage = {
          id: payload.messageId,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          runId: envelope.runId,
          role: 'user',
          kind: 'chat',
          turn: payload.turn,
          text: payload.text,
          ...(incomingAttachments ? { attachments: incomingAttachments } : {}),
          ...(incomingFileAttachments ? { fileAttachments: incomingFileAttachments } : {}),
          ...(payload.peerOrigin ? { peerOrigin: payload.peerOrigin } : {}),
          ...(incomingReferencedPeers ? { referencedPeers: incomingReferencedPeers } : {}),
          createdAt: envelope.timestamp
        };
        return {
          ...prev,
          messages: [...prev.messages, userMsg]
        };
      });
      return true;
    }
    case 'run.paused': {
      ctx.batcher.flushNow();
      ctx.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === envelope.agentId
            ? {
                ...a,
                lifecycleState:
                  payload.reason === 'approval_pending' ? 'AWAITING_APPROVAL' : 'PAUSED'
              }
            : a
        ),
        agentActivityById: omitRecordKey(prev.agentActivityById, envelope.agentId)
      }));
      return true;
    }
    case 'run.finished': {
      ctx.batcher.flushNow();
      const agentForTelemetry = ctx
        .getState()
        .agents.find((a) => a.agentId === envelope.agentId);
      trackTurnCompleted(envelope.agentId, payload.status, agentForTelemetry?.engineType);
      const trackedPrompt = ctx.promptByRunId.get(envelope.runId);
      ctx.promptByRunId.delete(envelope.runId);
      const runStartedAt = ctx.runStartedAtByRunId.get(envelope.runId);
      ctx.runStartedAtByRunId.delete(envelope.runId);
      const runDurationMs =
        runStartedAt !== undefined ? Math.max(0, envelope.timestamp - runStartedAt) : 0;

      const hasPendingSteer = payload.status === 'completed' && payload.hasPendingSteer === true;
      let shouldRefreshAuth = false;
      const activeRetry = consumeActiveRetryAttempt(ctx, envelope.agentId);
      let updatedTurnVersionsForStorage: Record<string, TurnVersionGroup> | undefined;
      ctx.setState((prev) => {
        const updatedMessages = prev.messages.map((m) =>
          m.agentId === envelope.agentId &&
          (m.streaming ||
            (m.runId === envelope.runId && m.toolSteps?.some((s) => s.status === 'running')))
            ? {
                ...m,
                streaming: false,
                ...(m.toolSteps
                  ? {
                      toolSteps: m.toolSteps.map((step) =>
                        step.status === 'running'
                          ? {
                              ...step,
                              status: 'failed' as const,
                              ok: false,
                              finishedAt: envelope.timestamp
                            }
                          : step
                      )
                    }
                  : {})
              }
            : m
        );
        const agentMsgs = updatedMessages.filter(
          (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
        );
        const lastMsg = agentMsgs[agentMsgs.length - 1];
        const currentTurn = lastMsg?.turn ?? 1;

        let nextMessages = updatedMessages;
        let nextBanner = prev.statusBanner;
        let nextTurnVersions = prev.turnVersionsByKey;

        const runAssistantMsg = [...agentMsgs]
          .reverse()
          .find((m) => m.role === 'assistant' && m.runId === envelope.runId);
        const hasAssistantOutput = Boolean(
          runAssistantMsg &&
            (runAssistantMsg.text.trim().length > 0 ||
              Boolean(runAssistantMsg.thinking?.trim()) ||
              Boolean(runAssistantMsg.toolSteps && runAssistantMsg.toolSteps.length > 0))
        );

        if (payload.status === 'failed' || payload.status === 'aborted') {
          let detail: string | undefined;
          let classified: ReturnType<typeof classifyRunError> | undefined;
          let failedPrompt: string | undefined;
          if (payload.status === 'failed') {
            const rawErr = payload.error?.replace(/^\[BRIDGE_FALLBACK:[^\]]+\]\s*/i, '').trim();
            detail = rawErr || 'Model request failed with an unknown error.';
            classified = classifyRunError(detail);
            if (classified.errorCode === 'auth_rejected') shouldRefreshAuth = true;
            failedPrompt =
              trackedPrompt ??
              [...agentMsgs]
                .reverse()
                .find((m) => m.role === 'user' && m.runId === envelope.runId)?.text ??
              [...agentMsgs].reverse().find((m) => m.role === 'user')?.text;
            nextBanner = detail;
          }
          const outcome = resolveRetryRunFinishOutcome({
            status: payload.status,
            activeRetry,
            hasAssistantOutput,
            turnVersionsByKey: prev.turnVersionsByKey,
            projectId: envelope.projectId,
            agentId: envelope.agentId,
            runId: envelope.runId,
            seq: envelope.seq,
            currentTurn,
            timestamp: envelope.timestamp,
            ...(detail !== undefined ? { errorDetail: detail } : {}),
            ...(classified !== undefined
              ? { isCredentialError: classified.isCredentialError, errorCode: classified.errorCode }
              : {}),
            ...(failedPrompt !== undefined ? { failedPrompt } : {})
          });
          if (outcome.nextTurnVersions) {
            nextTurnVersions = outcome.nextTurnVersions;
            updatedTurnVersionsForStorage = nextTurnVersions;
          }
          if (outcome.appendMessage && !updatedMessages.some((m) => m.id === outcome.appendMessage!.id)) {
            nextMessages = [...updatedMessages, outcome.appendMessage];
          }
        }

        if (
          payload.status === 'aborted' &&
          (ownRecordGet(prev.queuedFollowupsByAgent, envelope.agentId)?.length ?? 0) > 0
        ) {
          nextBanner = ctx.preferChineseLocale()
            ? '运行已停止，排队中的消息已暂停，可在下方点击发送或编辑。'
            : 'Run stopped. Queued follow-ups are paused — click Send now or Edit below.';
        }

        const pendingForAgent = ownRecordGet(prev.pendingChoicesByAgent, envelope.agentId) ?? [];
        const remainingChoices = pendingForAgent.filter((c) => c.runId !== envelope.runId);
        const nextResolvedChoices = { ...prev.resolvedChoicesByCallId };
        for (const dangling of pendingForAgent) {
          const scopedKey = resolveInteractionScopedKey(dangling);
          if (dangling.runId === envelope.runId && !ownRecordGet(nextResolvedChoices, scopedKey)) {
            setOwnRecordValue(nextResolvedChoices, scopedKey, {
              callId: dangling.callId,
              scopedKey,
              runId: dangling.runId,
              projectId: dangling.projectId,
              agentId: dangling.agentId,
              question: dangling.question,
              options: dangling.options,
              selectedOptionIds: [],
              selectedLabels: [],
              cancelled: true,
              resolvedAt: envelope.timestamp
            });
          }
        }
        const nextPendingChoicesByAgent =
          remainingChoices.length > 0
            ? withOwnRecordValue(prev.pendingChoicesByAgent, envelope.agentId, remainingChoices)
            : omitRecordKey(prev.pendingChoicesByAgent, envelope.agentId);

        const isStaleHistorical = ctx.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
        const isUnfocusedAgent =
          prev.activeAgentId !== envelope.agentId ||
          prev.newChatDraft !== null ||
          prev.activeMainView !== 'chat';
        const nextUnreadAgentIds =
          !isStaleHistorical &&
          isUnfocusedAgent &&
          (payload.status === 'completed' || payload.status === 'failed') &&
          !prev.unreadAgentIds.includes(envelope.agentId)
            ? [...prev.unreadAgentIds, envelope.agentId]
            : prev.unreadAgentIds;

        return {
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId
              ? { ...a, lifecycleState: hasPendingSteer ? 'WORKING' : 'WAITING' }
              : a
          ),
          unreadAgentIds: nextUnreadAgentIds,
          approvals: prev.approvals.map((a) =>
            a.agentId === envelope.agentId && a.runId === envelope.runId && a.status === 'pending'
              ? { ...a, status: 'rejected', feedback: 'Run ended.' }
              : a
          ),
          pendingChoicesByAgent: nextPendingChoicesByAgent,
          resolvedChoicesByCallId: nextResolvedChoices,
          agentActivityById: hasPendingSteer
            ? prev.agentActivityById
            : omitRecordKey(prev.agentActivityById, envelope.agentId),
          messages: nextMessages,
          turnVersionsByKey: nextTurnVersions,
          statusBanner: nextBanner
        };
      });
      if (updatedTurnVersionsForStorage) {
        writeStoredTurnVersions(updatedTurnVersionsForStorage);
      }

      if (shouldRefreshAuth) {
        void ctx.refreshRuntimeSettings();
      }
      if (
        payload.status === 'completed' &&
        !hasPendingSteer &&
        !ctx.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq)
      ) {
        // Hydrate persisted originEngineType / handoffSummary & live ACP handleState (models/configOptions)
        void ctx.hydrateAgentHistory(envelope.projectId, envelope.agentId).catch(() => undefined);
        void drainNextQueuedFollowup(ctx, envelope.agentId).catch(() => undefined);
        if (agentForTelemetry && agentForTelemetry.engineType !== 'native') {
          const liveClient = ctx.getClient();
          if (liveClient && ctx.getState().connectionMode === 'live') {
            const startAcpEpoch = ctx.getAcpMutationEpoch();
            void liveClient.listAcpAgents({ probeNow: false }).then((res) => {
              if (ctx.isDisposed() || ctx.getClient() !== liveClient || ctx.getAcpMutationEpoch() !== startAcpEpoch || !Array.isArray(res?.agents) || res.agents.length === 0) return;
              ctx.setState((prev) => ({ ...prev, acpAgents: res.agents, acpHealthById: deriveAcpHealthMap(res.agents) }));
            }).catch(() => undefined);
          }
        }
      }
      if (envelope.projectId !== GENERAL_PROJECT_ID) {
        void ctx.refreshWorkspaceDiff(envelope.agentId);
      }
      if (
        !ctx.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq) &&
        runDurationMs > LONG_RUN_NOTIFICATION_THRESHOLD_MS &&
        (payload.status === 'completed' || payload.status === 'failed')
      ) {
        const agent = ctx.getState().agents.find((a) => a.agentId === envelope.agentId);
        const agentName = agent?.displayName ?? 'Fugue';
        ctx.notifyInBackground(
          payload.status === 'failed'
            ? `${agentName} · Run failed`
            : `${agentName} · Response ready`,
          payload.status === 'failed'
            ? payload.error?.replace(/^\[BRIDGE_FALLBACK:[^\]]+\]\s*/i, '').trim().slice(0, 140) || 'Model request failed.'
            : 'Your task finished running in the background.'
        );
      }
      return true;
    }
    case 'turn.llm_request': {
      const state = ctx.getState();
      const agent = state.agents.find((a) => a.agentId === envelope.agentId);
      const model = state.models.find((m) => m.id === (payload.modelId ?? agent?.modelId));
      const effectiveContextLimit =
        payload.effectiveContextLimit ?? model?.effectiveContextLimit ?? 180_000;
      const triggerThreshold =
        payload.triggerThreshold ??
        (model ? computeTriggerThreshold(model) : Math.max(1, effectiveContextLimit - 16_384));

      const telemetry: InspectorTurnTelemetry = {
        id: `${envelope.runId}-turn-${payload.turn}`,
        projectId: envelope.projectId,
        agentId: envelope.agentId,
        runId: envelope.runId,
        turn: payload.turn,
        modelId: payload.modelId ?? agent?.modelId ?? 'unknown',
        estimatedInputTokens: payload.estimatedInputTokens,
        calibrationFactor: payload.calibrationFactor,
        effectiveContextLimit,
        triggerThreshold,
        cacheBreakpoints: payload.cacheBreakpoints,
        requestSnapshot: payload.requestSnapshot,
        ...(payload.projection !== undefined ? { projection: payload.projection } : {}),
        timestamp: envelope.timestamp
      };

      ctx.setState((prev) => ({
        ...prev,
        inspectorTurns: [
          ...prev.inspectorTurns.filter((t) => t.id !== telemetry.id),
          telemetry
        ],
        selectedInspectorTurnId:
          prev.activeAgentId === envelope.agentId ? telemetry.id : prev.selectedInspectorTurnId
      }));
      return true;
    }
    case 'turn.llm_response': {
      ctx.setState((prev) => {
        const turns = [...prev.inspectorTurns];
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          const candidate = turns[i];
          if (
            candidate &&
            candidate.projectId === envelope.projectId &&
            candidate.agentId === envelope.agentId &&
            candidate.turn === payload.turn &&
            (candidate.runId === undefined || candidate.runId === envelope.runId)
          ) {
            turns[i] = {
              ...candidate,
              usage: payload.usage,
              stopReason: payload.stopReason,
              ttftMs: payload.ttftMs,
              totalLatencyMs: payload.totalLatencyMs
            };
            break;
          }
        }
        return { ...prev, inspectorTurns: turns };
      });
      return true;
    }
    default:
      return false;
  }
}
