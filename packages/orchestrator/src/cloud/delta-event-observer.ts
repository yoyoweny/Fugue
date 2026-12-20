import { randomUUID } from 'node:crypto';
import type { EventEnvelope, SyncedConversationMessagePayload } from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import { isInternalSystemUserPromptText } from '../store.js';
import { captureConversationMetaPayload } from './delta-apply-events.js';
import {
  auditConversationForCloudSync,
  sanitizePlanForCloudWithAudit,
  sanitizeStandaloneUserTextForCloud,
  sanitizeStateCardForCloudWithAudit
} from './delta-clearance.js';
import {
  stageConversationEvent,
  stageItemIfChanged,
  type DeltaOutboxBuffers
} from './delta-local-diff.js';
import { loadCloudClearanceMaps } from './delta-state-plan.js';
import { stripCanonicalMessagesForSync } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import {
  itemCompositeKey,
  REMOTE_SYNC_EVENT_RUN_PREFIX,
  type CloudKnowledgeClearanceReader,
  type CloudStateCardAnchorAccess
} from './types.js';

export interface DeltaEventObserverContext {
  isClosed: () => boolean;
  orchestrator: LocalWorkspaceOrchestrator;
  anchors?: CloudStateCardAnchorAccess;
  knowledge?: CloudKnowledgeClearanceReader;
  stateStore: CloudStateStore;
  outbox: DeltaOutboxBuffers;
  activeStandaloneRunText: Map<string, { agentId: string; text: string }>;
  flushRealtimeOutboxIfUnlocked: () => void;
}

export function observeLocalStandaloneConversationEvent(
  ctx: DeltaEventObserverContext,
  envelope: EventEnvelope
): void {
  if (
    ctx.isClosed() ||
    envelope.projectId !== GENERAL_WORKSPACE_PROJECT_ID ||
    envelope.runId.startsWith(REMOTE_SYNC_EVENT_RUN_PREFIX)
  ) {
    return;
  }

  const meta = ctx.stateStore.current;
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

  if (payload.type === 'message.user') {
    if (payload.source === 'wakeup' || isInternalSystemUserPromptText(payload.text)) {
      return;
    }
    const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
    if (!agent) {
      return;
    }
    const ts = ctx.stateStore.nextCalibratedTimestampMs();
    const attachmentsMeta: NonNullable<SyncedConversationMessagePayload['attachmentsMeta']> = [];
    for (const img of payload.attachments ?? []) {
      attachmentsMeta.push({
        id: img.id ?? randomUUID(),
        ...(img.fileName ? { fileName: img.fileName } : {}),
        mimeType: img.mimeType
      });
    }
    for (const file of payload.fileAttachments ?? []) {
      attachmentsMeta.push({
        id: file.id ?? randomUUID(),
        fileName: file.fileName,
        ...(file.mimeType ? { mimeType: file.mimeType } : {})
      });
    }

    // P0-1: Always audit real-time user prompts against public-only Cloud clearance & prior turn taint
    // BEFORE staging into outbox or marking synced.
    void loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID)
      .then((clearance) => {
        if (ctx.isClosed()) return;
        const freshAgent = ctx.orchestrator.store.getAgent(envelope.agentId);
        if (!freshAgent || freshAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
        const priorMessages = ctx.orchestrator.store
          .listAgentMessages(freshAgent.agentId)
          .filter((msg) => msg.id !== payload.messageId && msg.turnIndex < payload.turn);
        const safeText = sanitizeStandaloneUserTextForCloud(payload.text, priorMessages, clearance);
        const metaPayload = captureConversationMetaPayload(ctx.orchestrator, freshAgent);
        if (metaPayload) {
          stageItemIfChanged(
            ctx.stateStore,
            ctx.outbox,
            'conversation_meta',
            freshAgent.agentId,
            { ...metaPayload, updatedAtMs: ts },
            { explicitTsMs: ts }
          );
        }
        if (!meta.syncedConversationIds.includes(freshAgent.agentId)) {
          meta.syncedConversationIds.push(freshAgent.agentId);
        }
        const userSyncPayload: SyncedConversationMessagePayload = {
          messageId: payload.messageId,
          conversationId: freshAgent.agentId,
          role: 'user',
          text: safeText,
          modelId: freshAgent.modelId,
          calibratedTsMs: ts,
          sourceDeviceId: meta.deviceId,
          ...(attachmentsMeta.length > 0 ? { attachmentsMeta } : {})
        };
        stageConversationEvent(ctx.stateStore, ctx.outbox, {
          eventId: payload.messageId,
          conversationId: freshAgent.agentId,
          eventType: 'message.user',
          calibratedTsMs: ts,
          deviceId: meta.deviceId,
          payload: userSyncPayload
        });
        ctx.flushRealtimeOutboxIfUnlocked();
      })
      .catch(() => undefined);
    return;
  }

  if (payload.type === 'message.delta') {
    if (payload.channel === 'text' && payload.delta.length > 0) {
      const current = ctx.activeStandaloneRunText.get(envelope.runId);
      if (current) {
        current.text += payload.delta;
      } else {
        ctx.activeStandaloneRunText.set(envelope.runId, {
          agentId: envelope.agentId,
          text: payload.delta
        });
      }
    }
    return;
  }

  if (payload.type === 'plan.updated') {
    const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
    if (!agent || agent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
      return;
    }
    // P0-2: Defer mid-run `plan.updated` pushes until `run.finished` (when all tool_results &
    // StateCard are persisted) so parallel/in-flight `kb_read` + `update_plan` calls cannot leak.
    const hasActiveRun = [...ctx.activeStandaloneRunText.values()].some(
      (entry) => entry.agentId === agent.agentId
    );
    if (hasActiveRun || agent.lifecycleState === 'WORKING') {
      return;
    }
    const workspaceRoot = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)?.workspaceRoot;
    const planItemKey = `plan:${agent.agentId}`;
    const planComposite = itemCompositeKey('conversation_plan', planItemKey);
    void loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID)
      .then((clearance) => {
        if (ctx.isClosed()) return;
        if (payload.plan.steps.length > 0) {
          const allMsgs = ctx.orchestrator.store.listAgentMessages(agent.agentId);
          const audit = auditConversationForCloudSync(allMsgs, clearance);
          const sanitizedPlan = sanitizePlanForCloudWithAudit(payload.plan, audit, workspaceRoot, clearance);
          stageItemIfChanged(ctx.stateStore, ctx.outbox, 'conversation_plan', planItemKey, {
            conversationId: agent.agentId,
            plan: sanitizedPlan
          });
        } else if (ctx.stateStore.current.itemDigests[planComposite] !== undefined) {
          stageItemIfChanged(
            ctx.stateStore,
            ctx.outbox,
            'conversation_plan',
            planItemKey,
            { conversationId: agent.agentId, deleted: true },
            { deleted: true }
          );
        }
        ctx.flushRealtimeOutboxIfUnlocked();
      })
      .catch(() => undefined);
    return;
  }

  if (payload.type === 'run.finished') {
    const tracked = ctx.activeStandaloneRunText.get(envelope.runId);
    ctx.activeStandaloneRunText.delete(envelope.runId);
    if (payload.status !== 'completed') {
      return;
    }

    queueMicrotask(() => {
      if (ctx.isClosed()) {
        return;
      }
      try {
        const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
      if (!agent) {
        return;
      }
      const workspaceRoot = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)?.workspaceRoot;
      void (async () => {
        const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
        if (ctx.isClosed()) return;
        const allWithMeta = ctx.orchestrator.store.listAgentMessagesWithMeta(agent.agentId);
        const audit = auditConversationForCloudSync(
          allWithMeta.map((entry) => entry.message),
          clearance
        );
        const runSanitizedMessages = allWithMeta
          .map((entry, idx) => ({ entry, sanitized: audit.sanitizedMessages[idx]! }))
          .filter(
            ({ entry }) =>
              entry.runId === envelope.runId ||
              entry.message.id.startsWith(`${envelope.runId}_msg_`)
          )
          .map(({ sanitized }) => sanitized);
        const strippedRunAssistants = stripCanonicalMessagesForSync(runSanitizedMessages).filter(
          (m) => m.role === 'assistant'
        );

        const toStage =
          strippedRunAssistants.length > 0
            ? strippedRunAssistants.map((m) => ({
                messageId: m.messageId,
                text: m.text,
                originEngineType: m.originEngineType ?? agent.engineType,
                originModelId: m.originModelId ?? agent.modelId,
                ...(m.handoffSummary !== undefined ? { handoffSummary: m.handoffSummary } : {})
              }))
            : tracked?.text.trim()
              ? [
                  {
                    messageId: `${envelope.runId}_assistant_result`,
                    text:
                      audit.highestTaintedTier !== undefined
                        ? `[REDACTED: requires "${audit.highestTaintedTier}" clearance]`
                        : sanitizeStandaloneUserTextForCloud(tracked.text.trim(), [], clearance),
                    originEngineType: agent.engineType,
                    originModelId: agent.modelId
                  }
                ]
              : [];

        if (toStage.length > 0) {
          const ts = ctx.stateStore.nextCalibratedTimestampMs();
          const metaPayload = captureConversationMetaPayload(ctx.orchestrator, agent);
          if (metaPayload) {
            stageItemIfChanged(
              ctx.stateStore, ctx.outbox, 'conversation_meta', agent.agentId,
              { ...metaPayload, updatedAtMs: ts }, { explicitTsMs: ts }
            );
          }
          for (const item of toStage) {
            const eventTs = ctx.stateStore.nextCalibratedTimestampMs();
            const assistantSyncPayload: SyncedConversationMessagePayload = {
              messageId: item.messageId, conversationId: agent.agentId, role: 'assistant',
              text: item.text, modelId: item.originModelId,
              originEngineType: item.originEngineType, originModelId: item.originModelId,
              ...('handoffSummary' in item && item.handoffSummary !== undefined
                ? { handoffSummary: item.handoffSummary }
                : {}),
              calibratedTsMs: eventTs, sourceDeviceId: meta.deviceId
            };
            stageConversationEvent(ctx.stateStore, ctx.outbox, {
              eventId: item.messageId, conversationId: agent.agentId,
              eventType: 'message.assistant_result', calibratedTsMs: eventTs,
              deviceId: meta.deviceId, payload: assistantSyncPayload
            });
          }
        }

        if (ctx.anchors?.loadStateCard) {
          const rawCard = await withStateCardLock(
            GENERAL_WORKSPACE_PROJECT_ID,
            agent.agentId,
            () => ctx.anchors!.loadStateCard!(GENERAL_WORKSPACE_PROJECT_ID, agent.agentId)
          ).catch(() => undefined);
          if (rawCard) {
            const sanitizedCard = sanitizeStateCardForCloudWithAudit(rawCard, audit, workspaceRoot, clearance);
            stageItemIfChanged(
              ctx.stateStore, ctx.outbox, 'conversation_state', `card:${agent.agentId}`,
              { conversationId: agent.agentId, card: sanitizedCard }
            );
          }
        }
        const rawPlan = ctx.orchestrator.store.getAgentPlan(agent.agentId);
        const planItemKey = `plan:${agent.agentId}`;
        const planComposite = itemCompositeKey('conversation_plan', planItemKey);
        if (rawPlan && rawPlan.steps.length > 0) {
          const sanitizedPlan = sanitizePlanForCloudWithAudit(rawPlan, audit, workspaceRoot, clearance);
          stageItemIfChanged(ctx.stateStore, ctx.outbox, 'conversation_plan', planItemKey, {
            conversationId: agent.agentId, plan: sanitizedPlan
          });
        } else if (ctx.stateStore.current.itemDigests[planComposite] !== undefined) {
          stageItemIfChanged(
            ctx.stateStore, ctx.outbox, 'conversation_plan', planItemKey,
            { conversationId: agent.agentId, deleted: true }, { deleted: true }
          );
        }
        ctx.flushRealtimeOutboxIfUnlocked();
      })().catch(() => {
        ctx.flushRealtimeOutboxIfUnlocked();
      });
      } catch {
        // Ignore teardown race if orchestrator store closes before microtask executes.
      }
    });
  }
}
