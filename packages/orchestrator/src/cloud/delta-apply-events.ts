import {
  isValidAgentEngineType,
  type AgentInstanceSummary,
  type CanonicalMessage,
  type CloudSyncEventRecord,
  type MessageOriginEngineType,
  type ReasoningEffortLevel,
  type SyncedConversationMessagePayload,
  type SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { CloudStateStore } from './state-store.js';
import { isRecord, REMOTE_SYNC_EVENT_RUN_PREFIX } from './types.js';

export interface DeltaApplyEventsContext {
  orchestrator: LocalWorkspaceOrchestrator;
  stateStore: CloudStateStore;
  onStandaloneSessionSynced?: (agentId: string, messages: CanonicalMessage[]) => void;
}

export function captureConversationMetaPayload(
  orchestrator: LocalWorkspaceOrchestrator,
  agentOrId: AgentInstanceSummary | string
): SyncedConversationMetaPayload | undefined {
  const agent =
    typeof agentOrId === 'string'
      ? orchestrator.store.getAgent(agentOrId)
      : agentOrId;
  if (!agent || agent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
    return undefined;
  }
  return {
    conversationId: agent.agentId,
    title: agent.displayName,
    modelId: agent.modelId,
    ...(agent.reasoningEffort !== undefined ? { reasoningEffort: agent.reasoningEffort } : {}),
    createdAtMs: agent.createdAt,
    updatedAtMs: agent.archivedAt ?? agent.createdAt,
    archived: agent.archivedAt !== undefined
  };
}

export async function applyRemoteConversationMetaItem(
  ctx: Pick<DeltaApplyEventsContext, 'orchestrator' | 'stateStore'>,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)) {
    return;
  }
  const conversationId =
    isRecord(payload) && typeof payload.conversationId === 'string'
      ? payload.conversationId.trim()
      : itemKey.trim();
  if (!conversationId) {
    return;
  }

  const stateMeta = ctx.stateStore.current;
  if (deleted) {
    const existing = ctx.orchestrator.store.getAgent(conversationId);
    if (existing && existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      ctx.orchestrator.store.deleteAgent(conversationId);
    }
    stateMeta.syncedConversationIds = stateMeta.syncedConversationIds.filter(
      (id) => id !== conversationId
    );
    return;
  }

  if (!isRecord(payload)) {
    return;
  }
  const convMeta = payload as unknown as SyncedConversationMetaPayload;
  const title =
    typeof convMeta.title === 'string' && convMeta.title.trim().length > 0
      ? convMeta.title.trim()
      : 'Synced Chat';
  const modelId =
    typeof convMeta.modelId === 'string' && convMeta.modelId.trim().length > 0
      ? convMeta.modelId.trim()
      : 'gpt-4.1';

  const existing = ctx.orchestrator.store.getAgent(conversationId);
  if (!existing) {
    await ctx.orchestrator
      .createAgent({
        agentId: conversationId,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: title,
        engineType: 'native',
        modelId,
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        ...(typeof convMeta.reasoningEffort === 'string'
          ? { reasoningEffort: convMeta.reasoningEffort as ReasoningEffortLevel }
          : {})
      })
      .catch(() => undefined);
    if (convMeta.archived === true) {
      ctx.orchestrator.store.updateAgentConfig(
        { agentId: conversationId, archived: true },
        typeof convMeta.updatedAtMs === 'number'
          ? convMeta.updatedAtMs
          : ctx.stateStore.calibratedNowMs()
      );
    }
  } else if (existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
    ctx.orchestrator.store.updateAgentConfig(
      {
        agentId: conversationId,
        displayName: title,
        modelId,
        ...(typeof convMeta.archived === 'boolean' ? { archived: convMeta.archived } : {})
      },
      typeof convMeta.updatedAtMs === 'number'
        ? convMeta.updatedAtMs
        : ctx.stateStore.calibratedNowMs()
    );
  }

  if (!stateMeta.syncedConversationIds.includes(conversationId)) {
    stateMeta.syncedConversationIds.push(conversationId);
  }
}

export async function applyIncomingConversationEvent(
  ctx: DeltaApplyEventsContext,
  record: CloudSyncEventRecord,
  rawPayload: unknown
): Promise<void> {
  if (!ctx.stateStore.markEventAppliedInMemory(record.eventId)) {
    return;
  }
  const meta = ctx.stateStore.current;
  if (record.deviceId === meta.deviceId) {
    return;
  }
  const generalProject = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProject) {
    return;
  }

  const conversationId = record.conversationId.trim();
  if (!conversationId) {
    return;
  }

  if (record.eventType === 'conversation.deleted') {
    const existing = ctx.orchestrator.store.getAgent(conversationId);
    if (existing && existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      ctx.orchestrator.store.deleteAgent(conversationId);
    }
    meta.syncedConversationIds = meta.syncedConversationIds.filter(
      (id) => id !== conversationId
    );
    return;
  }

  if (!isRecord(rawPayload)) {
    return;
  }
  const msgPayload = rawPayload as unknown as SyncedConversationMessagePayload;
  const messageId =
    typeof msgPayload.messageId === 'string' && msgPayload.messageId.trim()
      ? msgPayload.messageId.trim()
      : record.eventId;
  const role: 'user' | 'assistant' =
    record.eventType === 'message.user' || msgPayload.role === 'user' ? 'user' : 'assistant';
  const text = typeof msgPayload.text === 'string' ? msgPayload.text : '';
  const tsMs =
    typeof msgPayload.calibratedTsMs === 'number' && Number.isFinite(msgPayload.calibratedTsMs)
      ? msgPayload.calibratedTsMs
      : record.calibratedTsMs;
  const modelId =
    typeof msgPayload.modelId === 'string' && msgPayload.modelId.trim()
      ? msgPayload.modelId.trim()
      : 'gpt-4.1';

  let agent = ctx.orchestrator.store.getAgent(conversationId);
  if (!agent) {
    const fallbackTitle = text.trim().slice(0, 36) || 'Synced Chat';
    agent = await ctx.orchestrator
      .createAgent({
        agentId: conversationId,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: fallbackTitle,
        engineType: 'native',
        modelId,
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING'
      })
      .catch(() => undefined);
  }
  if (!agent || agent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
    return;
  }
  if (!meta.syncedConversationIds.includes(conversationId)) {
    meta.syncedConversationIds.push(conversationId);
  }

  const currentMessages = ctx.orchestrator.store.listAgentMessages(conversationId);
  if (currentMessages.some((m) => m.id === messageId)) {
    return;
  }

  const rawOriginEngine =
    typeof msgPayload.originEngineType === 'string' ? msgPayload.originEngineType.trim() : undefined;
  const originEngineType: MessageOriginEngineType | undefined =
    rawOriginEngine === 'direct' ||
    (rawOriginEngine !== undefined && isValidAgentEngineType(rawOriginEngine))
      ? (rawOriginEngine as MessageOriginEngineType)
      : undefined;
  const originModelId =
    typeof msgPayload.originModelId === 'string' && msgPayload.originModelId.trim().length > 0
      ? msgPayload.originModelId.trim()
      : role === 'assistant'
        ? modelId
        : undefined;

  const newCanonical: CanonicalMessage = {
    id: messageId,
    role,
    turnIndex: currentMessages.length + 1,
    blocks: [{ type: 'text', text }],
    createdAt: tsMs,
    ...(originEngineType !== undefined ? { originEngineType } : {}),
    ...(originModelId !== undefined ? { originModelId } : {})
  };

  let turnCursor = 0;
  const merged = [...currentMessages, newCanonical]
    .sort((a, b) => {
      if (a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
      }
      if (a.role !== b.role) {
        return a.role === 'user' ? -1 : 1;
      }
      if (a.id === b.id) {
        return 0;
      }
      return a.id > b.id ? 1 : -1;
    })
    .map((msg) => {
      if (msg.role === 'user') {
        turnCursor += 1;
      } else if (turnCursor === 0) {
        turnCursor = 1;
      }
      return {
        ...msg,
        turnIndex: turnCursor
      };
    });

  ctx.orchestrator.store.replaceAgentMessages({
    projectId: GENERAL_WORKSPACE_PROJECT_ID,
    agentId: conversationId,
    messages: merged,
    modelId: agent.modelId
  });
  ctx.onStandaloneSessionSynced?.(conversationId, merged);

  const remoteRunId = `${REMOTE_SYNC_EVENT_RUN_PREFIX}${record.eventId}`;
  const turnNumber = merged.length;
  if (role === 'user') {
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: conversationId,
      runId: remoteRunId,
      timestamp: tsMs,
      payload: {
        type: 'message.user',
        turn: turnNumber,
        messageId,
        text,
        source: 'user'
      }
    });
  } else {
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: conversationId,
      runId: remoteRunId,
      timestamp: tsMs,
      payload: {
        type: 'run.started',
        modelId: msgPayload.modelId ?? agent.modelId,
        workspaceRoot: generalProject.workspaceRoot
      }
    });
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: conversationId,
      runId: remoteRunId,
      timestamp: tsMs,
      payload: {
        type: 'message.delta',
        turn: turnNumber,
        channel: 'text',
        delta: text
      }
    });
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: conversationId,
      runId: remoteRunId,
      timestamp: tsMs,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: {
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0
        }
      }
    });
  }
}
