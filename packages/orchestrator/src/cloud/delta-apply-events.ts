import {
  isValidAgentEngineType,
  normalizeReasoningEffort,
  type AgentInstanceSummary,
  type CanonicalMessage,
  type CloudSyncEventRecord,
  type MessageOriginEngineType,
  type PeerOriginMetadata,
  type ReferencedPeerSnapshot,
  type SyncedConversationMessagePayload,
  type SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import {
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments
} from '../store.js';
import { sanitizeRemoteHandoffSummary } from './delta-clearance.js';
import { isSafeCloudPathSegment } from './delta-state-plan-validation.js';
import type { CloudStateStore } from './state-store.js';
import {
  isRecord,
  REMOTE_SYNC_EVENT_RUN_PREFIX,
  type CloudStateCardAnchorAccess,
  type StandaloneAgentConfigSyncEvent
} from './types.js';

const MESSAGE_ROLE_SORT_RANK: Record<CanonicalMessage['role'], number> = {
  system: 0,
  user: 1,
  assistant: 2,
  tool: 3
};

function isToolResultOnlyMessage(msg: CanonicalMessage): boolean {
  return msg.role === 'tool' || (msg.role === 'user' && msg.blocks.length > 0 && msg.blocks.every((b) => b.type === 'tool_result'));
}

function hasToolCallBlock(msg: CanonicalMessage): boolean {
  return msg.role === 'assistant' && msg.blocks.some((block) => block.type === 'tool_call');
}

export function isTurnAdvancingUserMessage(msg: CanonicalMessage): boolean {
  if (msg.role !== 'user' || isToolResultOnlyMessage(msg)) {
    return false;
  }
  const { userText } = splitUserBlocksAndFileAttachments(msg.blocks);
  return !isInternalSystemUserPromptText(userText);
}

function mergeConversationMessageSorted(
  currentMessages: readonly CanonicalMessage[],
  incoming: CanonicalMessage
): CanonicalMessage[] {
  // Preserve indivisible causal groups for local tool-call exchanges (`assistant(tool_call)` ->
  // `tool(tool_result)` regardless of timestamp delta, plus same-ms trailing `assistant` answers),
  // then apply a strict total-order lexicographic sort `(createdAt, roleRank, id)` across groups.
  const groups: CanonicalMessage[][] = [];
  for (const msg of currentMessages) {
    const prevGroup = groups[groups.length - 1];
    const prevMsg = prevGroup?.[prevGroup.length - 1];
    const attachToolResult =
      prevMsg !== undefined &&
      isToolResultOnlyMessage(msg) &&
      (hasToolCallBlock(prevMsg) || isToolResultOnlyMessage(prevMsg));
    const attachSameMsFollowup =
      prevMsg !== undefined &&
      prevMsg.createdAt === msg.createdAt &&
      msg.role === 'assistant' &&
      isToolResultOnlyMessage(prevMsg);
    if ((attachToolResult || attachSameMsFollowup) && prevGroup) {
      prevGroup.push(msg);
    } else {
      groups.push([msg]);
    }
  }
  groups.push([incoming]);

  const safeCreatedAt = (ts: number): number => (Number.isFinite(ts) ? ts : 0);
  groups.sort((groupA, groupB) => {
    const a = groupA[0]!;
    const b = groupB[0]!;
    const tsA = safeCreatedAt(a.createdAt);
    const tsB = safeCreatedAt(b.createdAt);
    if (tsA !== tsB) {
      return tsA - tsB;
    }
    const rankDiff = MESSAGE_ROLE_SORT_RANK[a.role] - MESSAGE_ROLE_SORT_RANK[b.role];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    if (a.id === b.id) {
      return 0;
    }
    return a.id > b.id ? 1 : -1;
  });

  let turnCursor = 0;
  return groups.flat().map((msg) => {
    if (isTurnAdvancingUserMessage(msg)) {
      turnCursor += 1;
    } else if (turnCursor === 0) {
      turnCursor = 1;
    }
    return {
      ...msg,
      turnIndex: turnCursor
    };
  });
}

export interface DeltaApplyEventsContext {
  orchestrator: LocalWorkspaceOrchestrator;
  anchors?: CloudStateCardAnchorAccess;
  stateStore: CloudStateStore;
  assertActive?: () => void;
  onStandaloneSessionSynced?: (agentId: string, messages: CanonicalMessage[]) => void;
  onStandaloneAgentDeleted?: (agentId: string) => Promise<void> | void;
  onStandaloneAgentConfigSynced?: (event: StandaloneAgentConfigSyncEvent) => Promise<void> | void;
}

async function deleteSyncedStandaloneAgent(
  ctx: Pick<DeltaApplyEventsContext, 'orchestrator' | 'anchors' | 'stateStore' | 'assertActive' | 'onStandaloneAgentDeleted'>,
  conversationId: string
): Promise<void> {
  ctx.assertActive?.();
  const existing = ctx.orchestrator.store.getAgent(conversationId);
  if (existing && existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
    await Promise.resolve(ctx.onStandaloneAgentDeleted?.(conversationId)).catch(() => undefined);
    ctx.assertActive?.();
    ctx.orchestrator.deleteAgent(conversationId);
  }
  if (ctx.anchors?.deleteStateCard) {
    await withStateCardLock(GENERAL_WORKSPACE_PROJECT_ID, conversationId, () =>
      ctx.anchors!.deleteStateCard!(GENERAL_WORKSPACE_PROJECT_ID, conversationId)
    ).catch(() => undefined);
    ctx.assertActive?.();
  }
  ctx.stateStore.markConversationDeletedInMemory(conversationId);
  ctx.stateStore.current.syncedConversationIds =
    ctx.stateStore.current.syncedConversationIds.filter((id) => id !== conversationId);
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
    engineType: agent.engineType,
    modelId: agent.modelId,
    ...(agent.reasoningEffort !== undefined ? { reasoningEffort: agent.reasoningEffort } : {}),
    createdAtMs: agent.createdAt,
    updatedAtMs: agent.archivedAt ?? agent.createdAt,
    archived: agent.archivedAt !== undefined
  };
}

export function canApplyConversationMetaRecord(
  orchestrator: LocalWorkspaceOrchestrator,
  itemKey: string,
  payload: unknown,
  deleted = false
): boolean {
  if (!orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)) return false;
  const cleanKey = itemKey.trim();
  if (!isSafeCloudPathSegment(cleanKey) || (!deleted && !isRecord(payload))) return false;
  const existing = orchestrator.store.getAgent(cleanKey);
  if (existing && existing.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return false;
  if (isRecord(payload) && 'conversationId' in payload && payload.conversationId !== undefined) {
    if (typeof payload.conversationId !== 'string' || payload.conversationId.trim() !== cleanKey) return false;
  }
  return true;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (
    err.message.includes('CLOUD_CLOSED') ||
    err.message.includes('E2EE_LOCKED') ||
    err.message.includes('CLOUD_AUTH_ABORTED')
  );
}

export async function applyRemoteConversationMetaItem(
  ctx: Pick<
    DeltaApplyEventsContext,
    'orchestrator' | 'anchors' | 'stateStore' | 'assertActive' | 'onStandaloneAgentDeleted' | 'onStandaloneAgentConfigSynced'
  >,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<{ applied: boolean; retryable?: boolean }> {
  ctx.assertActive?.();
  if (!canApplyConversationMetaRecord(ctx.orchestrator, itemKey, payload, deleted)) return { applied: false };
  const conversationId = itemKey.trim();
  if (ctx.stateStore.hasDeletedConversationId(conversationId)) return { applied: false };
  try {
    if (deleted) {
      await deleteSyncedStandaloneAgent(ctx, conversationId);
      ctx.assertActive?.();
      return { applied: true };
    }
    if (!isRecord(payload)) return { applied: false };
    const convMeta = payload as unknown as SyncedConversationMetaPayload;
    const title = typeof convMeta.title === 'string' && convMeta.title.trim().length > 0 ? convMeta.title.trim() : 'Synced Chat';
    const modelId = typeof convMeta.modelId === 'string' && convMeta.modelId.trim().length > 0 ? convMeta.modelId.trim() : 'gpt-4.1';
    const rawEngine = typeof convMeta.engineType === 'string' ? convMeta.engineType.trim() : '';
    const validIncomingEngine = rawEngine.length > 0 && isValidAgentEngineType(rawEngine) ? (rawEngine as AgentInstanceSummary['engineType']) : undefined;
    const normalizedEffort = typeof convMeta.reasoningEffort === 'string' ? normalizeReasoningEffort(convMeta.reasoningEffort) : undefined;

    const existing = ctx.orchestrator.store.getAgent(conversationId);
    if (!existing) {
      const created = await ctx.orchestrator.createAgent({
        agentId: conversationId, projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: title,
        engineType: validIncomingEngine ?? 'native', modelId, isolationMode: 'shared_tree', lifecycleState: 'WAITING',
        ...(normalizedEffort !== undefined ? { reasoningEffort: normalizedEffort } : {})
      });
      ctx.assertActive?.();
      if (!created) return { applied: false, retryable: true };
      if (convMeta.archived === true) {
        ctx.orchestrator.store.updateAgentConfig(
          { agentId: conversationId, archived: true },
          typeof convMeta.updatedAtMs === 'number' && Number.isFinite(convMeta.updatedAtMs) ? convMeta.updatedAtMs : ctx.stateStore.calibratedNowMs()
        );
      }
    } else if (existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      const prevModelId = existing.modelId;
      const alignedEngine = validIncomingEngine ?? (existing.engineType !== 'native' && modelId !== existing.modelId ? 'native' : existing.engineType);
      const effectiveEffort = normalizedEffort ?? 'default';
      ctx.orchestrator.store.updateAgentConfig(
        {
          agentId: conversationId, displayName: title, engineType: alignedEngine, modelId, reasoningEffort: effectiveEffort,
          ...(typeof convMeta.archived === 'boolean' ? { archived: convMeta.archived } : {})
        },
        typeof convMeta.updatedAtMs === 'number' && Number.isFinite(convMeta.updatedAtMs) ? convMeta.updatedAtMs : ctx.stateStore.calibratedNowMs()
      );
      const effortChanged = effectiveEffort !== (existing.reasoningEffort ?? 'default');
      if (prevModelId !== modelId || existing.engineType !== alignedEngine || effortChanged) {
        ctx.assertActive?.();
        await ctx.onStandaloneAgentConfigSynced?.({ agentId: conversationId, prevModelId, nextModelId: modelId, reasoningEffort: effectiveEffort });
        ctx.assertActive?.();
      }
    }

    const liveMeta = ctx.stateStore.current;
    if (!liveMeta.syncedConversationIds.includes(conversationId)) liveMeta.syncedConversationIds.push(conversationId);
    return { applied: true };
  } catch (err) {
    if (isAbortError(err)) throw err;
    return { applied: false, retryable: true };
  }
}

export async function applyIncomingConversationEvent(
  ctx: DeltaApplyEventsContext,
  record: CloudSyncEventRecord,
  rawPayload: unknown
): Promise<void> {
  ctx.assertActive?.();
  if (ctx.stateStore.hasAppliedEventId(record.eventId)) return;
  const generalProject = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProject) return;
  const conversationId = record.conversationId.trim();
  if (!isSafeCloudPathSegment(conversationId)) return;
  if (isRecord(rawPayload) && 'conversationId' in rawPayload && rawPayload.conversationId !== undefined) {
    if (typeof rawPayload.conversationId !== 'string' || rawPayload.conversationId.trim() !== conversationId) return;
  }
  if (record.eventType === 'conversation.deleted') {
    if (ctx.stateStore.hasDeletedConversationId(conversationId) && !ctx.orchestrator.store.getAgent(conversationId)) {
      ctx.stateStore.current.syncedConversationIds =
        ctx.stateStore.current.syncedConversationIds.filter((id) => id !== conversationId);
      ctx.stateStore.markEventAppliedInMemory(record.eventId);
      return;
    }
    await deleteSyncedStandaloneAgent(ctx, conversationId);
    ctx.assertActive?.();
    ctx.stateStore.markEventAppliedInMemory(record.eventId);
    return;
  }
  // S2: Deleted conversation UUIDs never resurrect on delayed `message.*` or `conversation.created` events.
  if (ctx.stateStore.hasDeletedConversationId(conversationId)) {
    return;
  }
  if ((record.eventType !== 'message.user' && record.eventType !== 'message.assistant_result') || !isRecord(rawPayload)) return;
  const msgPayload = rawPayload as unknown as SyncedConversationMessagePayload;
  const messageId = typeof msgPayload.messageId === 'string' && msgPayload.messageId.trim() ? msgPayload.messageId.trim() : record.eventId;
  const role: 'user' | 'assistant' = record.eventType === 'message.user' ? 'user' : 'assistant';
  const text = typeof msgPayload.text === 'string' ? msgPayload.text : '';
  const tsMs =
    typeof msgPayload.calibratedTsMs === 'number' && Number.isFinite(msgPayload.calibratedTsMs)
      ? msgPayload.calibratedTsMs
      : typeof record.calibratedTsMs === 'number' && Number.isFinite(record.calibratedTsMs)
        ? record.calibratedTsMs
        : ctx.stateStore.calibratedNowMs();
  const modelId = typeof msgPayload.modelId === 'string' && msgPayload.modelId.trim() ? msgPayload.modelId.trim() : 'gpt-4.1';

  let agent = ctx.orchestrator.store.getAgent(conversationId);
  if (!agent) {
    const fallbackTitle = text.trim().slice(0, 36) || 'Synced Chat';
    agent = await ctx.orchestrator.createAgent({
      agentId: conversationId, projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: fallbackTitle,
      engineType: 'native', modelId, isolationMode: 'shared_tree', lifecycleState: 'WAITING'
    });
    ctx.assertActive?.();
  }
  if (!agent || agent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return;
  if (ctx.stateStore.hasAppliedEventId(record.eventId)) return;

  const currentMessages = ctx.orchestrator.store.listAgentMessages(conversationId);
  if (currentMessages.some((m) => m.id === messageId)) {
    const liveMeta = ctx.stateStore.current;
    if (!liveMeta.syncedConversationIds.includes(conversationId)) liveMeta.syncedConversationIds.push(conversationId);
    ctx.stateStore.markEventAppliedInMemory(record.eventId);
    return;
  }

  const rawOriginEngine = typeof msgPayload.originEngineType === 'string' ? msgPayload.originEngineType.trim() : undefined;
  const originEngineType: MessageOriginEngineType | undefined =
    rawOriginEngine === 'direct' || (rawOriginEngine !== undefined && isValidAgentEngineType(rawOriginEngine))
      ? (rawOriginEngine as MessageOriginEngineType) : undefined;
  const originModelId =
    typeof msgPayload.originModelId === 'string' && msgPayload.originModelId.trim().length > 0
      ? msgPayload.originModelId.trim() : role === 'assistant' ? modelId : undefined;
  const handoffSummary = sanitizeRemoteHandoffSummary(msgPayload.handoffSummary);
  const rawOrigin = isRecord(msgPayload.peerOrigin) ? msgPayload.peerOrigin : undefined;
  const peerOrigin: PeerOriginMetadata | undefined =
    rawOrigin &&
    typeof rawOrigin['senderAgentId'] === 'string' &&
    typeof rawOrigin['senderDisplayName'] === 'string' &&
    typeof rawOrigin['senderEngineType'] === 'string' &&
    isValidAgentEngineType(rawOrigin['senderEngineType'])
      ? {
          senderAgentId: rawOrigin['senderAgentId'],
          senderDisplayName: rawOrigin['senderDisplayName'],
          senderEngineType: rawOrigin['senderEngineType'],
          ...(typeof rawOrigin['senderProjectId'] === 'string'
            ? { senderProjectId: rawOrigin['senderProjectId'] }
            : {})
        }
      : undefined;
  const referencedPeers: ReferencedPeerSnapshot[] | undefined = Array.isArray(
    msgPayload.referencedPeers
  )
    ? msgPayload.referencedPeers
        .filter(
          (item): item is ReferencedPeerSnapshot =>
            isRecord(item) &&
            typeof item['agentId'] === 'string' &&
            typeof item['displayName'] === 'string' &&
            typeof item['engineType'] === 'string' &&
            isValidAgentEngineType(item['engineType'])
        )
        .map((item) => ({
          agentId: item.agentId,
          displayName: item.displayName,
          engineType: item.engineType,
          ...(typeof item.projectId === 'string' ? { projectId: item.projectId } : {}),
          ...(typeof item.projectName === 'string' ? { projectName: item.projectName } : {})
        }))
    : undefined;
  const newCanonical: CanonicalMessage = {
    id: messageId, role, turnIndex: currentMessages.length + 1, blocks: [{ type: 'text', text }], createdAt: tsMs,
    ...(originEngineType !== undefined ? { originEngineType } : {}),
    ...(originModelId !== undefined ? { originModelId } : {}),
    ...(handoffSummary !== undefined ? { handoffSummary } : {}),
    ...(peerOrigin !== undefined ? { peerOrigin } : {}),
    ...(referencedPeers && referencedPeers.length > 0 ? { referencedPeers } : {})
  };
  const merged = mergeConversationMessageSorted(currentMessages, newCanonical);
  const insertedTurn = merged.find((m) => m.id === messageId)?.turnIndex ?? merged.length;
  const existingHandles = ctx.orchestrator.store.listAgentEngineHandles(conversationId);
  if (existingHandles.some((h) => h.lastSyncedTurn > 0 && insertedTurn <= h.lastSyncedTurn)) {
    ctx.orchestrator.store.invalidateEngineHandlesAfterTurn(conversationId, 0, ctx.stateStore.calibratedNowMs());
  }
  ctx.orchestrator.store.replaceAgentMessages({ projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: conversationId, messages: merged, modelId: agent.modelId });
  const liveMeta = ctx.stateStore.current;
  if (!liveMeta.syncedConversationIds.includes(conversationId)) liveMeta.syncedConversationIds.push(conversationId);
  if (!ctx.stateStore.markEventAppliedInMemory(record.eventId)) return;
  ctx.onStandaloneSessionSynced?.(conversationId, merged);

  const remoteRunId = `${REMOTE_SYNC_EVENT_RUN_PREFIX}${record.eventId}`;
  const turnNumber = merged.length;
  if (role === 'user') {
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: conversationId, runId: remoteRunId, timestamp: tsMs,
      payload: {
        type: 'message.user',
        turn: turnNumber,
        messageId,
        text,
        source: 'user',
        ...(peerOrigin !== undefined ? { peerOrigin } : {}),
        ...(referencedPeers && referencedPeers.length > 0 ? { referencedPeers } : {})
      }
    });
  } else {
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: conversationId, runId: remoteRunId, timestamp: tsMs,
      payload: { type: 'run.started', modelId: msgPayload.modelId ?? agent.modelId, workspaceRoot: generalProject.workspaceRoot }
    });
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: conversationId, runId: remoteRunId, timestamp: tsMs,
      payload: { type: 'message.delta', turn: turnNumber, channel: 'text', delta: text }
    });
    ctx.orchestrator.recordEvent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: conversationId, runId: remoteRunId, timestamp: tsMs,
      payload: {
        type: 'run.finished', status: 'completed',
        totalUsage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
      }
    });
  }
}
