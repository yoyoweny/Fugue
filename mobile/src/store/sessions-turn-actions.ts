import type { AgentEngineType } from '@fugue/protocol';
import { BUILTIN_DIRECT_MODELS } from '../core/direct';
import {
  POCKET_DIRECT_NODE_ID,
  type MobileChatMessage,
  type MobileMessageResponseVersion,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { generateShortId, rebuildSessionArtifacts } from './selectors';
import { serializeMobileMessageForSync } from './sync-message-mapper';
import { buildDeterministicMobileStateCard } from './sync-state-plan';
import type { MobileStoreInternals } from './types';

export {
  retryStoreAssistantTurnWithEngine,
  type RetryAssistantEngineParams
} from './sessions-retry-actions';

export function findPrecedingUserIndex(
  messages: readonly MobileChatMessage[],
  assistantIndex: number
): number {
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (
      candidate?.role === 'user' &&
      (candidate.text.trim() ||
        candidate.attachments?.length ||
        candidate.fileAttachments?.length ||
        candidate.referencedPeers?.length)
    ) {
      return i;
    }
  }
  return -1;
}

export function buildVersionFromMessage(
  msg: MobileChatMessage,
  fallbackLabel?: string
): MobileMessageResponseVersion {
  return {
    id: generateShortId('ver'),
    text: msg.text,
    ...(msg.thinking ? { thinking: msg.thinking } : {}),
    ...(msg.originEngineType ? { originEngineType: msg.originEngineType } : {}),
    ...(msg.originModelId ? { originModelId: msg.originModelId } : {}),
    ...(msg.modelId ? { modelId: msg.modelId } : {}),
    ...(fallbackLabel ? { engineLabel: fallbackLabel } : {}),
    createdAt: msg.completedAt ?? msg.createdAt,
    ...(msg.durationMs !== undefined ? { durationMs: msg.durationMs } : {}),
    ...(msg.thinkingDurationMs !== undefined ? { thinkingDurationMs: msg.thinkingDurationMs } : {}),
    ...(msg.usage ? { usage: msg.usage } : {})
  };
}

export function ensureInitialVersions(
  msg: MobileChatMessage,
  fallbackLabel?: string
): MobileMessageResponseVersion[] {
  if (msg.responseVersions && msg.responseVersions.length > 0) {
    return [...msg.responseVersions];
  }
  return [buildVersionFromMessage(msg, fallbackLabel)];
}

/**
 * Non-destructively clones turns `1..k` up to `messageId` into a sibling conversation (`§3`).
 */
export function forkStoreSessionFromMessage(
  store: MobileStoreInternals,
  messageId: string
): StandaloneMobileSession | null {
  const s = store.snapshot;
  const now = store.calibratedNowMs();
  const isPocket = s.selectedNodeId === POCKET_DIRECT_NODE_ID;

  let sourceMessages: MobileChatMessage[] = [];
  let sourceTitle = 'New Conversation';
  let sourceModelId = s.directModels.find((m) => m.enabled)?.modelId ?? BUILTIN_DIRECT_MODELS[0]!.modelId;
  let sourceEngineType: AgentEngineType | undefined;
  let sourceReasoning = s.standaloneSessions[0]?.reasoningEffort ?? 'medium';
  let boundHostId: string | undefined;
  let boundProjectId: string | undefined;

  if (isPocket) {
    const activeSess = store.getActiveStandaloneSession();
    if (!activeSess) return null;
    sourceMessages = activeSess.messages;
    sourceTitle = activeSess.title;
    sourceModelId = activeSess.modelId;
    sourceEngineType = activeSess.engineType;
    sourceReasoning = activeSess.reasoningEffort;
    boundHostId = activeSess.boundHostId;
    boundProjectId = activeSess.boundProjectId;
  } else {
    const cache = s.hostWorkspaces[s.selectedNodeId];
    const agId = cache?.selectedAgentId;
    const projId = cache?.selectedProjectId;
    if (!cache || !agId || !projId) return null;
    sourceMessages = cache.messagesByAgent[agId] ?? [];
    const agent = (cache.agentsByProject[projId] ?? []).find((a) => a.agentId === agId);
    sourceTitle = agent?.displayName ?? 'Fork';
    sourceEngineType = agent?.engineType;
    if (agent?.modelId) sourceModelId = agent.modelId;
    if (agent?.reasoningEffort) sourceReasoning = agent.reasoningEffort;
    boundHostId = s.selectedNodeId;
    boundProjectId = projId;
  }

  const targetIdx = sourceMessages.findIndex((m) => m.id === messageId);
  if (targetIdx < 0) return null;

  const newSessionId = generateShortId('conv');
  const forkedMessages: MobileChatMessage[] = sourceMessages.slice(0, targetIdx + 1).map((m) => ({
    ...m,
    id: generateShortId('msg'),
    agentId: newSessionId,
    streaming: false
  }));

  const forkTitle = sourceTitle.endsWith(' · Fork') ? sourceTitle : `${sourceTitle} · Fork`;
  const artifacts = rebuildSessionArtifacts(forkedMessages);
  const draftSession: StandaloneMobileSession = {
    sessionId: newSessionId,
    title: forkTitle,
    ...(sourceEngineType ? { engineType: sourceEngineType } : {}),
    modelId: sourceModelId,
    reasoningEffort: sourceReasoning,
    messages: forkedMessages,
    artifacts,
    diffs: [],
    ...(boundHostId ? { boundHostId } : {}),
    ...(boundProjectId ? { boundProjectId } : {}),
    executionMode: 'pocket-direct',
    transcriptLoaded: true,
    messageCount: forkedMessages.length,
    createdAt: now,
    updatedAt: now
  };
  const stateCard = buildDeterministicMobileStateCard(draftSession, now);
  const forkedSession: StandaloneMobileSession = { ...draftSession, stateCard };

  store.markConversationDirty(newSessionId);
  store.updateSnapshot({
    selectedNodeId: POCKET_DIRECT_NODE_ID,
    standaloneSessions: [forkedSession, ...s.standaloneSessions],
    activeStandaloneSessionId: newSessionId
  });
  store.recordLocalLwwAndEnqueue({
    itemKind: 'conversation_meta',
    itemKey: newSessionId,
    payload: store.buildConversationMetaPayload(forkedSession, now),
    calibratedTsMs: now
  });
  store.recordLocalLwwAndEnqueue({
    itemKind: 'conversation_state',
    itemKey: `card:${newSessionId}`,
    payload: { conversationId: newSessionId, card: stateCard },
    calibratedTsMs: now
  });
  for (const msg of forkedMessages) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    store.syncedLocalMessageIds.add(msg.id);
    store.enqueueConversationEvent({
      eventId: msg.id,
      conversationId: newSessionId,
      eventType: msg.role === 'user' ? 'message.user' : 'message.assistant_result',
      calibratedTsMs: msg.calibratedTsMs ?? msg.createdAt,
      payload: serializeMobileMessageForSync({
        msg,
        conversationId: newSessionId,
        deviceId: store.snapshot.deviceId,
        originEngineTypeFallback: sourceEngineType ?? 'direct'
      })
    });
  }
  return forkedSession;
}

/**
 * Switches between stored response versions (`‹ 1/2 ›` ↔ `‹ 2/2 ›`) on an assistant turn (`§4`).
 */
export function selectStoreAssistantMessageVersion(
  store: MobileStoreInternals,
  messageId: string,
  versionIndex: number
): void {
  const s = store.snapshot;
  const applyToMsg = (m: MobileChatMessage): MobileChatMessage => {
    if (m.id !== messageId || !m.responseVersions || m.responseVersions.length === 0) return m;
    const bounded = Math.max(0, Math.min(m.responseVersions.length - 1, versionIndex));
    const chosen = m.responseVersions[bounded];
    if (!chosen) return m;
    return {
      ...m,
      text: chosen.text,
      thinking: chosen.thinking,
      originEngineType: chosen.originEngineType,
      originModelId: chosen.originModelId,
      modelId: chosen.modelId,
      durationMs: chosen.durationMs,
      thinkingDurationMs: chosen.thinkingDurationMs,
      usage: chosen.usage,
      kind: chosen.failedDetail ? ('error' as const) : undefined,
      errorDetail: chosen.failedDetail,
      retryStatusNotice: undefined,
      activeVersionIndex: bounded
    };
  };

  if (s.selectedNodeId === POCKET_DIRECT_NODE_ID) {
    store.updateStandaloneSession(s.activeStandaloneSessionId, (sess) => ({
      ...sess,
      messages: sess.messages.map(applyToMsg),
      updatedAt: store.calibratedNowMs()
    }));
    return;
  }

  const cache = s.hostWorkspaces[s.selectedNodeId];
  const agId = cache?.selectedAgentId;
  if (!cache || !agId) return;
  const nextMsgs = (cache.messagesByAgent[agId] ?? []).map(applyToMsg);
  store.updateSnapshot({
    hostWorkspaces: {
      ...s.hostWorkspaces,
      [s.selectedNodeId]: {
        ...cache,
        messagesByAgent: { ...cache.messagesByAgent, [agId]: nextMsgs }
      }
    }
  });
}
