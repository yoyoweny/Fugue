import { randomUUID } from 'node:crypto';
import type {
  AgentPlanSnapshot, EventEnvelope, PeerHandoffMetadata, PeerOriginMetadata,
  ReferencedPeerSnapshot, SyncedConversationMessagePayload
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import { isInternalSystemUserPromptText } from '../store.js';
import { captureConversationMetaPayload } from './delta-apply-events.js';
import {
  auditConversationForCloudSync, sanitizePlanForCloudWithAudit, sanitizeStandaloneUserTextForCloud,
  sanitizeStateCardForCloudWithAudit, type CloudConversationClearanceAudit
} from './delta-clearance.js';
import { stageConversationEvent, stageItemIfChanged, type DeltaOutboxBuffers } from './delta-local-diff.js';
import { hasNewerStandaloneRun, resolveObserverRewindEpochs, scrubRewoundAgentEvents } from './delta-outbox-scrub.js';
import { loadCloudClearanceMaps, type CloudClearanceMaps } from './delta-state-plan.js';
import { stripCanonicalMessagesForSync } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import {
  itemCompositeKey, REMOTE_SYNC_EVENT_RUN_PREFIX,
  type CloudKnowledgeClearanceReader, type CloudStateCardAnchorAccess
} from './types.js';

export interface DeferredStandaloneUserMessage {
  messageId: string;
  text: string;
  attachmentsMeta?: NonNullable<SyncedConversationMessagePayload['attachmentsMeta']>;
  referencedPeers?: ReferencedPeerSnapshot[];
  peerOrigin?: PeerOriginMetadata;
}

export interface ActiveStandaloneRunEntry {
  agentId: string;
  text: string;
  deferredUsers?: DeferredStandaloneUserMessage[];
  lastPeerHandoff?: PeerHandoffMetadata;
}

export interface ObserverSyncScope {
  readonly authEpoch: number;
  readonly userId: string;
}

export interface DeltaEventObserverContext {
  isClosed: () => boolean;
  getSyncScope?: () => ObserverSyncScope | undefined;
  orchestrator: LocalWorkspaceOrchestrator;
  anchors?: CloudStateCardAnchorAccess;
  knowledge?: CloudKnowledgeClearanceReader;
  stateStore: CloudStateStore;
  outbox: DeltaOutboxBuffers;
  activeStandaloneRunText: Map<string, ActiveStandaloneRunEntry>;
  rewindEpochs?: Map<string, number>;
  isAgentRunActive?: (agentId: string) => boolean;
  flushRealtimeOutboxIfUnlocked: () => void;
}

function sameSyncScope(a: ObserverSyncScope | undefined, b: ObserverSyncScope | undefined): boolean {
  return a !== undefined && b !== undefined && a.authEpoch === b.authEpoch && a.userId === b.userId;
}

function stageObservedPlan(
  ctx: DeltaEventObserverContext, agentId: string, rawPlan: AgentPlanSnapshot | undefined,
  audit: CloudConversationClearanceAudit | undefined, workspaceRoot: string | undefined, clearance: CloudClearanceMaps
): void {
  const planItemKey = `plan:${agentId}`;
  const planComposite = itemCompositeKey('conversation_plan', planItemKey);
  if (rawPlan && rawPlan.steps.length > 0) {
    const effectiveAudit = audit ?? auditConversationForCloudSync(ctx.orchestrator.store.listAgentMessages(agentId), clearance);
    const sanitizedPlan = sanitizePlanForCloudWithAudit(rawPlan, effectiveAudit, workspaceRoot, clearance);
    stageItemIfChanged(ctx.stateStore, ctx.outbox, 'conversation_plan', planItemKey, { conversationId: agentId, plan: sanitizedPlan });
  } else if (
    ctx.stateStore.current.itemDigests[planComposite] !== undefined ||
    (ctx.outbox.pendingItemOutbox.get(planComposite) !== undefined && !ctx.outbox.pendingItemOutbox.get(planComposite)?.deleted)
  ) {
    stageItemIfChanged(ctx.stateStore, ctx.outbox, 'conversation_plan', planItemKey, { conversationId: agentId, deleted: true }, { deleted: true });
  }
}

export function observeLocalStandaloneConversationEvent(
  ctx: DeltaEventObserverContext,
  envelope: EventEnvelope
): void {
  if (
    ctx.isClosed() ||
    envelope.projectId !== GENERAL_WORKSPACE_PROJECT_ID ||
    envelope.runId.startsWith(REMOTE_SYNC_EVENT_RUN_PREFIX) ||
    ctx.stateStore.hasDeletedConversationId(envelope.agentId)
  ) {
    return;
  }
  const rewindEpochs = resolveObserverRewindEpochs(ctx.outbox, ctx.rewindEpochs);
  const getRewindEpoch = (agentId: string): number => rewindEpochs.get(agentId) ?? 0;
  const captureScope = (): ObserverSyncScope | null | undefined => (ctx.getSyncScope ? ctx.getSyncScope() : null);
  const isScopeValid = (captured: ObserverSyncScope | null, agentId?: string, expectedRewindEpoch?: number): boolean =>
    !ctx.isClosed() &&
    (captured === null || sameSyncScope(ctx.getSyncScope?.(), captured)) &&
    (agentId === undefined || expectedRewindEpoch === undefined || getRewindEpoch(agentId) === expectedRewindEpoch);

  const payload = envelope.payload;

  if (payload.type === 'run.started') {
    if (!ctx.activeStandaloneRunText.has(envelope.runId)) {
      ctx.activeStandaloneRunText.set(envelope.runId, { agentId: envelope.agentId, text: '' });
    }
    return;
  }

  if (payload.type === 'run.paused') {
    ctx.activeStandaloneRunText.delete(envelope.runId);
    return;
  }

  if (payload.type === 'session.rewound') {
    rewindEpochs.set(envelope.agentId, getRewindEpoch(envelope.agentId) + 1);
    for (const entry of ctx.activeStandaloneRunText.values()) {
      if (entry.agentId === envelope.agentId) delete entry.deferredUsers;
    }
    scrubRewoundAgentEvents(ctx.orchestrator, ctx.outbox, envelope.agentId);
    return;
  }

  if (payload.type === 'bridge.fallback') {
    const prev = ctx.activeStandaloneRunText.get(envelope.runId);
    ctx.activeStandaloneRunText.delete(envelope.runId);
    if (prev) {
      const fbKey = `${envelope.runId}_fallback`;
      const existingFb = ctx.activeStandaloneRunText.get(fbKey);
      const mergedDeferred = [
        ...(prev.deferredUsers ?? []),
        ...(existingFb?.deferredUsers ?? []).filter(
          (u) => !(prev.deferredUsers ?? []).some((p) => p.messageId === u.messageId)
        )
      ];
      ctx.activeStandaloneRunText.set(fbKey, {
        agentId: prev.agentId,
        text: existingFb?.text ?? '',
        ...(mergedDeferred.length > 0 ? { deferredUsers: mergedDeferred } : {})
      });
    }
    return;
  }

  if (payload.type === 'message.user') {
    if ((payload.source === 'wakeup' && !payload.peerOrigin) || payload.localFailedRollback === true || isInternalSystemUserPromptText(payload.text)) return;
    const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
    if (!agent) return;
    const attachmentsMeta: NonNullable<SyncedConversationMessagePayload['attachmentsMeta']> = [
      ...(payload.attachments ?? []).map((img) => ({ id: img.id ?? randomUUID(), ...(img.fileName ? { fileName: img.fileName } : {}), mimeType: img.mimeType })),
      ...(payload.fileAttachments ?? []).map((file) => ({ id: file.id ?? randomUUID(), fileName: file.fileName, ...(file.mimeType ? { mimeType: file.mimeType } : {}) }))
    ];
    const referencedPeers = payload.referencedPeers?.length ? payload.referencedPeers.map((p) => ({ ...p })) : undefined;
    const peerOrigin = payload.peerOrigin ? { ...payload.peerOrigin } : undefined;

    // P0-2: Defer mid-run `message.user` (initial active run prompt or ACP/Native `inbox-steerer`
    // interjection) until `run.finished` after all `tool_result`s persist, so incomplete DB state
    // never leaks confidential/internal KB follow-ups or aborted/failed prompts.
    const activeRunEntry =
      ctx.activeStandaloneRunText.get(envelope.runId) ??
      [...ctx.activeStandaloneRunText.values()].find((entry) => entry.agentId === agent.agentId);
    if (
      activeRunEntry ||
      agent.lifecycleState === 'WORKING' ||
      agent.lifecycleState === 'AWAITING_APPROVAL' ||
      ctx.isAgentRunActive?.(agent.agentId) === true
    ) {
      const targetEntry = activeRunEntry ?? { agentId: agent.agentId, text: '' };
      if (!activeRunEntry) {
        ctx.activeStandaloneRunText.set(envelope.runId, targetEntry);
      }
      targetEntry.deferredUsers = targetEntry.deferredUsers ?? [];
      if (!targetEntry.deferredUsers.some((u) => u.messageId === payload.messageId)) {
        targetEntry.deferredUsers.push({
          messageId: payload.messageId,
          text: payload.text,
          ...(attachmentsMeta.length > 0 ? { attachmentsMeta } : {}),
          ...(referencedPeers !== undefined ? { referencedPeers } : {}),
          ...(peerOrigin !== undefined ? { peerOrigin } : {})
        });
      }
      return;
    }
    const scope = captureScope();
    if (scope === undefined) return;
    const startRewindEpoch = getRewindEpoch(envelope.agentId);
    const ts = ctx.stateStore.nextCalibratedTimestampMs();

    // P0-1: Always audit real-time user prompts against public-only Cloud clearance & prior turn taint
    // BEFORE staging into outbox or marking synced.
    void loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID)
      .then((clearance) => {
        if (!isScopeValid(scope, envelope.agentId, startRewindEpoch)) return;
        const freshAgent = ctx.orchestrator.store.getAgent(envelope.agentId);
        if (!freshAgent || freshAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
        const priorMessages = ctx.orchestrator.store
          .listAgentMessages(freshAgent.agentId)
          .filter((msg) => msg.id !== payload.messageId && msg.turnIndex < payload.turn);
        const safeText = sanitizeStandaloneUserTextForCloud(payload.text, priorMessages, clearance);
        const metaPayload = captureConversationMetaPayload(ctx.orchestrator, freshAgent);
        if (metaPayload) {
          stageItemIfChanged(ctx.stateStore, ctx.outbox, 'conversation_meta', freshAgent.agentId, { ...metaPayload, updatedAtMs: ts }, { explicitTsMs: ts });
        }
        const deviceId = ctx.stateStore.getDeviceId();
        const userSyncPayload: SyncedConversationMessagePayload = {
          messageId: payload.messageId, conversationId: freshAgent.agentId, role: 'user',
          text: safeText, modelId: freshAgent.modelId, calibratedTsMs: ts, sourceDeviceId: deviceId,
          ...(attachmentsMeta.length > 0 ? { attachmentsMeta } : {}),
          ...(referencedPeers !== undefined ? { referencedPeers } : {}),
          ...(peerOrigin !== undefined ? { peerOrigin } : {})
        };
        stageConversationEvent(ctx.stateStore, ctx.outbox, {
          eventId: payload.messageId, conversationId: freshAgent.agentId,
          eventType: 'message.user', calibratedTsMs: ts, deviceId, payload: userSyncPayload
        });
        ctx.flushRealtimeOutboxIfUnlocked();
      })
      .catch(() => undefined);
    return;
  }

  if (payload.type === 'tool.finished' && payload.peerHandoff) {
    const current = ctx.activeStandaloneRunText.get(envelope.runId);
    if (current) current.lastPeerHandoff = { ...payload.peerHandoff };
    else ctx.activeStandaloneRunText.set(envelope.runId, { agentId: envelope.agentId, text: '', lastPeerHandoff: { ...payload.peerHandoff } });
    return;
  }

  if (payload.type === 'message.delta') {
    if (payload.channel === 'text' && payload.delta.length > 0) {
      const current = ctx.activeStandaloneRunText.get(envelope.runId);
      if (current) current.text += payload.delta;
      else ctx.activeStandaloneRunText.set(envelope.runId, { agentId: envelope.agentId, text: payload.delta });
    }
    return;
  }

  if (payload.type === 'plan.updated') {
    const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
    if (!agent || agent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
    // P0-2: Defer mid-run `plan.updated` pushes until `run.finished` (when all tool_results &
    // StateCard are persisted) so parallel/in-flight `kb_read` + `update_plan` calls cannot leak.
    const hasActiveRun =
      agent.lifecycleState === 'WORKING' || agent.lifecycleState === 'AWAITING_APPROVAL' ||
      ctx.isAgentRunActive?.(agent.agentId) === true ||
      [...ctx.activeStandaloneRunText.values()].some((entry) => entry.agentId === agent.agentId);
    if (hasActiveRun) return;
    const scope = captureScope();
    if (scope === undefined) return;
    const startRewindEpoch = getRewindEpoch(envelope.agentId);
    const workspaceRoot = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)?.workspaceRoot;
    void loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID)
      .then((clearance) => {
        if (!isScopeValid(scope, envelope.agentId, startRewindEpoch)) return;
        const freshAgent = ctx.orchestrator.store.getAgent(envelope.agentId);
        if (!freshAgent || freshAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
        stageObservedPlan(ctx, freshAgent.agentId, payload.plan, undefined, workspaceRoot, clearance);
        ctx.flushRealtimeOutboxIfUnlocked();
      })
      .catch(() => undefined);
    return;
  }

  if (payload.type === 'run.finished') {
    const tracked = ctx.activeStandaloneRunText.get(envelope.runId);
    ctx.activeStandaloneRunText.delete(envelope.runId);
    const companionRunId = envelope.runId.endsWith('_fallback')
      ? envelope.runId.slice(0, -'_fallback'.length)
      : `${envelope.runId}_fallback`;
    const companion = ctx.activeStandaloneRunText.get(companionRunId);
    if (companion?.agentId === envelope.agentId) ctx.activeStandaloneRunText.delete(companionRunId);
    const mergedTracked = tracked ?? (companion?.agentId === envelope.agentId ? companion : undefined);
    if (tracked && companion?.agentId === envelope.agentId && companion.deferredUsers?.length) {
      tracked.deferredUsers = [
        ...(tracked.deferredUsers ?? []),
        ...companion.deferredUsers.filter((u) => !(tracked.deferredUsers ?? []).some((t) => t.messageId === u.messageId))
      ];
    }
    const sweepStaleAgentRuns = () => {
      if (ctx.isAgentRunActive?.(envelope.agentId) === true) return;
      for (const [key, entry] of ctx.activeStandaloneRunText.entries()) {
        if (entry.agentId === envelope.agentId) ctx.activeStandaloneRunText.delete(key);
      }
    };
    sweepStaleAgentRuns();
    if (payload.status !== 'completed') {
      queueMicrotask(() => { if (!ctx.isClosed()) sweepStaleAgentRuns(); });
      return;
    }

    const scope = captureScope();
    if (scope === undefined) {
      queueMicrotask(() => { if (!ctx.isClosed()) sweepStaleAgentRuns(); });
      return;
    }
    const startRewindEpoch = getRewindEpoch(envelope.agentId);

    queueMicrotask(() => {
      if (!ctx.isClosed()) sweepStaleAgentRuns();
      if (!isScopeValid(scope, envelope.agentId, startRewindEpoch)) return;
      try {
        const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
        if (!agent) return;
        const workspaceRoot = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)?.workspaceRoot;
        void (async () => {
          const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
          if (!isScopeValid(scope, envelope.agentId, startRewindEpoch)) return;
          const freshAgent = ctx.orchestrator.store.getAgent(envelope.agentId);
          if (!freshAgent || freshAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
          const supersededByNewerRun = hasNewerStandaloneRun({
            agent: freshAgent, runId: envelope.runId, companionRunId,
            activeStandaloneRunText: ctx.activeStandaloneRunText, isAgentRunActive: ctx.isAgentRunActive
          });
          const allWithMeta = ctx.orchestrator.store.listAgentMessagesWithMeta(freshAgent.agentId);
          const audit = auditConversationForCloudSync(allWithMeta.map((entry) => entry.message), clearance);
          const deferredUsers = mergedTracked?.deferredUsers ?? [];
          const deferredById = new Map(deferredUsers.map((u) => [u.messageId, u]));
          const runSanitizedMessages = allWithMeta
            .map((entry, idx) => ({ entry, sanitized: audit.sanitizedMessages[idx]! }))
            .filter(({ entry }) => entry.runId === envelope.runId || entry.runId === companionRunId || entry.message.id.startsWith(`${envelope.runId}_msg_`) || deferredById.has(entry.message.id))
            .map(({ sanitized }) => sanitized);
          const strippedRunMessages = stripCanonicalMessagesForSync(runSanitizedMessages);
          const persistedMessageIds = new Set(strippedRunMessages.map((m) => m.messageId));
          const toStageUsers = strippedRunMessages
            .filter((m) => m.role === 'user' && !ctx.stateStore.hasAppliedEventId(m.messageId))
            .map((m) => {
              const def = deferredById.get(m.messageId);
              const refs = m.referencedPeers ?? def?.referencedPeers;
              const origin = m.peerOrigin ?? def?.peerOrigin;
              return {
                messageId: m.messageId, text: m.text,
                ...(def?.attachmentsMeta ? { attachmentsMeta: def.attachmentsMeta } : {}),
                ...(refs?.length ? { referencedPeers: refs } : {}),
                ...(origin !== undefined ? { peerOrigin: origin } : {})
              };
            });
          if (!supersededByNewerRun) {
            for (const deferred of deferredUsers) {
              if (!persistedMessageIds.has(deferred.messageId) && !ctx.stateStore.hasAppliedEventId(deferred.messageId)) {
                const safeText = sanitizeStandaloneUserTextForCloud(deferred.text, allWithMeta.map((e) => e.message), clearance);
                toStageUsers.push({
                  messageId: deferred.messageId, text: safeText,
                  ...(deferred.attachmentsMeta ? { attachmentsMeta: deferred.attachmentsMeta } : {}),
                  ...(deferred.referencedPeers ? { referencedPeers: deferred.referencedPeers } : {}),
                  ...(deferred.peerOrigin ? { peerOrigin: deferred.peerOrigin } : {})
                });
              }
            }
          }
          const runPeerHandoff = mergedTracked?.lastPeerHandoff;
          const strippedRunAssistants = strippedRunMessages.filter((m) => m.role === 'assistant');
          const toStageAssistants = strippedRunAssistants.length > 0
            ? strippedRunAssistants.map((m, idx) => ({
                messageId: m.messageId, text: m.text,
                originEngineType: m.originEngineType ?? freshAgent.engineType, originModelId: m.originModelId ?? freshAgent.modelId,
                ...(m.handoffSummary !== undefined ? { handoffSummary: m.handoffSummary } : {}),
                ...(idx === strippedRunAssistants.length - 1 && runPeerHandoff !== undefined
                  ? { peerHandoff: runPeerHandoff }
                  : {})
              }))
            : !supersededByNewerRun && mergedTracked?.text.trim()
              ? [{
                  messageId: `${envelope.runId}_assistant_result`,
                  text: audit.highestTaintedTier !== undefined
                    ? `[REDACTED: requires "${audit.highestTaintedTier}" clearance]`
                    : sanitizeStandaloneUserTextForCloud(mergedTracked.text.trim(), [], clearance),
                  originEngineType: freshAgent.engineType, originModelId: freshAgent.modelId,
                  ...(runPeerHandoff !== undefined ? { peerHandoff: runPeerHandoff } : {})
                }]
              : [];

          if (toStageUsers.length > 0 || toStageAssistants.length > 0) {
            const ts = ctx.stateStore.nextCalibratedTimestampMs();
            const metaPayload = captureConversationMetaPayload(ctx.orchestrator, freshAgent);
            if (metaPayload) {
              stageItemIfChanged(ctx.stateStore, ctx.outbox, 'conversation_meta', freshAgent.agentId, { ...metaPayload, updatedAtMs: ts }, { explicitTsMs: ts });
            }
            const deviceId = ctx.stateStore.getDeviceId();
            for (const item of toStageUsers) {
              const eventTs = ctx.stateStore.nextCalibratedTimestampMs();
              const userSyncPayload: SyncedConversationMessagePayload = {
                messageId: item.messageId, conversationId: freshAgent.agentId, role: 'user',
                text: item.text, modelId: freshAgent.modelId, calibratedTsMs: eventTs, sourceDeviceId: deviceId,
                ...(item.attachmentsMeta ? { attachmentsMeta: item.attachmentsMeta } : {}),
                ...(item.referencedPeers ? { referencedPeers: item.referencedPeers } : {}),
                ...(item.peerOrigin ? { peerOrigin: item.peerOrigin } : {})
              };
              stageConversationEvent(ctx.stateStore, ctx.outbox, {
                eventId: item.messageId, conversationId: freshAgent.agentId, eventType: 'message.user',
                calibratedTsMs: eventTs, deviceId, payload: userSyncPayload
              });
            }
            for (const item of toStageAssistants) {
              const eventTs = ctx.stateStore.nextCalibratedTimestampMs();
              const assistantSyncPayload: SyncedConversationMessagePayload = {
                messageId: item.messageId, conversationId: freshAgent.agentId, role: 'assistant',
                text: item.text, modelId: item.originModelId, originEngineType: item.originEngineType, originModelId: item.originModelId,
                ...('handoffSummary' in item && item.handoffSummary !== undefined ? { handoffSummary: item.handoffSummary } : {}),
                ...('peerHandoff' in item && item.peerHandoff !== undefined ? { peerHandoff: item.peerHandoff } : {}),
                calibratedTsMs: eventTs, sourceDeviceId: deviceId
              };
              stageConversationEvent(ctx.stateStore, ctx.outbox, {
                eventId: item.messageId, conversationId: freshAgent.agentId, eventType: 'message.assistant_result',
                calibratedTsMs: eventTs, deviceId, payload: assistantSyncPayload
              });
            }
          }

          if (ctx.anchors?.loadStateCard) {
            const rawCard = await withStateCardLock(GENERAL_WORKSPACE_PROJECT_ID, freshAgent.agentId, () => ctx.anchors!.loadStateCard!(GENERAL_WORKSPACE_PROJECT_ID, freshAgent.agentId)).catch(() => undefined);
            if (!isScopeValid(scope, envelope.agentId, startRewindEpoch)) return;
            const postCardAgent = ctx.orchestrator.store.getAgent(envelope.agentId);
            if (!postCardAgent || postCardAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
            if (rawCard) {
              const sanitizedCard = sanitizeStateCardForCloudWithAudit(rawCard, audit, workspaceRoot, clearance);
              stageItemIfChanged(ctx.stateStore, ctx.outbox, 'conversation_state', `card:${postCardAgent.agentId}`, { conversationId: postCardAgent.agentId, card: sanitizedCard });
            }
          }
          if (!isScopeValid(scope, envelope.agentId, startRewindEpoch)) return;
          const postPlanAgent = ctx.orchestrator.store.getAgent(envelope.agentId);
          if (!postPlanAgent || postPlanAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
          stageObservedPlan(ctx, postPlanAgent.agentId, ctx.orchestrator.store.getAgentPlan(postPlanAgent.agentId), audit, workspaceRoot, clearance);
          ctx.flushRealtimeOutboxIfUnlocked();
        })().catch(() => {
          if (isScopeValid(scope, envelope.agentId, startRewindEpoch)) ctx.flushRealtimeOutboxIfUnlocked();
        });
      } catch {
        // Ignore teardown race if orchestrator store closes before microtask executes.
      }
    });
  }
}
