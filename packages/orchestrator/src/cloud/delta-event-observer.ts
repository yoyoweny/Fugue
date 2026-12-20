import { randomUUID } from 'node:crypto';
import type { EventEnvelope, SyncedConversationMessagePayload } from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { isInternalSystemUserPromptText } from '../store.js';
import { captureConversationMetaPayload } from './delta-apply-events.js';
import {
  stageConversationEvent,
  stageItemIfChanged,
  type DeltaOutboxBuffers
} from './delta-local-diff.js';
import { stripCanonicalMessagesForSync } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import { REMOTE_SYNC_EVENT_RUN_PREFIX } from './types.js';

export interface DeltaEventObserverContext {
  isClosed: () => boolean;
  orchestrator: LocalWorkspaceOrchestrator;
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

  if (payload.type === 'message.user') {
    if (payload.source === 'wakeup' || isInternalSystemUserPromptText(payload.text)) {
      return;
    }
    const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
    if (!agent) {
      return;
    }
    const ts = ctx.stateStore.nextCalibratedTimestampMs();
    const metaPayload = captureConversationMetaPayload(ctx.orchestrator, agent);
    if (metaPayload) {
      stageItemIfChanged(
        ctx.stateStore,
        ctx.outbox,
        'conversation_meta',
        agent.agentId,
        { ...metaPayload, updatedAtMs: ts },
        { explicitTsMs: ts }
      );
    }
    if (!meta.syncedConversationIds.includes(agent.agentId)) {
      meta.syncedConversationIds.push(agent.agentId);
    }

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

    const userSyncPayload: SyncedConversationMessagePayload = {
      messageId: payload.messageId,
      conversationId: agent.agentId,
      role: 'user',
      text: payload.text,
      modelId: agent.modelId,
      calibratedTsMs: ts,
      sourceDeviceId: meta.deviceId,
      ...(attachmentsMeta.length > 0 ? { attachmentsMeta } : {})
    };
    stageConversationEvent(ctx.stateStore, ctx.outbox, {
      eventId: payload.messageId,
      conversationId: agent.agentId,
      eventType: 'message.user',
      calibratedTsMs: ts,
      deviceId: meta.deviceId,
      payload: userSyncPayload
    });

    ctx.flushRealtimeOutboxIfUnlocked();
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
      const agent = ctx.orchestrator.store.getAgent(envelope.agentId);
      if (!agent) {
        return;
      }
      const stripped = stripCanonicalMessagesForSync(
        ctx.orchestrator.store.listAgentMessages(agent.agentId)
      );
      const lastAssistant = [...stripped].reverse().find((m) => m.role === 'assistant');
      const cleanText = lastAssistant?.text ?? tracked?.text.trim() ?? '';
      if (!cleanText) {
        return;
      }
      const messageId = lastAssistant?.messageId ?? `${envelope.runId}_assistant_result`;
      const ts = ctx.stateStore.nextCalibratedTimestampMs();

      const metaPayload = captureConversationMetaPayload(ctx.orchestrator, agent);
      if (metaPayload) {
        stageItemIfChanged(
          ctx.stateStore,
          ctx.outbox,
          'conversation_meta',
          agent.agentId,
          { ...metaPayload, updatedAtMs: ts },
          { explicitTsMs: ts }
        );
      }
      const originEngineType = lastAssistant?.originEngineType ?? agent.engineType;
      const originModelId = lastAssistant?.originModelId ?? agent.modelId;
      const assistantSyncPayload: SyncedConversationMessagePayload = {
        messageId,
        conversationId: agent.agentId,
        role: 'assistant',
        text: cleanText,
        modelId: originModelId,
        originEngineType,
        originModelId,
        calibratedTsMs: ts,
        sourceDeviceId: meta.deviceId
      };
      stageConversationEvent(ctx.stateStore, ctx.outbox, {
        eventId: messageId,
        conversationId: agent.agentId,
        eventType: 'message.assistant_result',
        calibratedTsMs: ts,
        deviceId: meta.deviceId,
        payload: assistantSyncPayload
      });

      ctx.flushRealtimeOutboxIfUnlocked();
    });
  }
}
