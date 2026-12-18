import type {
  ReasoningEffortLevel,
  SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  POCKET_DIRECT_NODE_ID,
  type QueuedMobilePrompt,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { createInitialStandaloneSession, generateShortId } from './selectors';
import { sendStorePocketDirectPrompt } from './sessions-direct';
import {
  respondStoreToToolApproval,
  respondStoreToUserChoice,
  sendStoreHostRelayPrompt,
  stopStoreActiveRun
} from './sessions-host-ops';
import type { MobileStoreInternals, SendPromptOptions, SendPromptResult } from './types';

export {
  respondStoreToToolApproval,
  respondStoreToUserChoice,
  stopStoreActiveRun
};

export function createStoreStandaloneSession(
  store: MobileStoreInternals,
  options?: { title?: string; modelId?: string; reasoningEffort?: ReasoningEffortLevel }
): StandaloneMobileSession {
  const now = store.calibratedNowMs();
  const currentSession = store.getActiveStandaloneSession();
  const fallbackModel =
    options?.modelId ??
    currentSession?.modelId ??
    store.snapshot.directModels.find((m) => m.enabled)?.modelId ??
    store.snapshot.directModels[0]?.modelId ??
    'deepseek-reasoner';
  const session: StandaloneMobileSession = {
    sessionId: generateShortId('pocket'),
    title: options?.title?.trim() || 'New Conversation',
    modelId: fallbackModel,
    reasoningEffort: options?.reasoningEffort ?? currentSession?.reasoningEffort ?? 'medium',
    messages: [],
    artifacts: [],
    createdAt: now,
    updatedAt: now
  };
  store.updateSnapshot({
    selectedNodeId: POCKET_DIRECT_NODE_ID,
    standaloneSessions: [session, ...store.snapshot.standaloneSessions],
    activeStandaloneSessionId: session.sessionId
  });
  return session;
}

export function renameStoreStandaloneSession(
  store: MobileStoreInternals,
  sessionId: string,
  rawTitle: string
): void {
  const title = rawTitle.trim();
  if (!title) return;
  const target = store.snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
  if (!target) return;
  const ts = store.calibratedNowMs();
  const updated: StandaloneMobileSession = { ...target, title, updatedAt: ts };
  store.recordLocalLwwAndEnqueue({
    itemKind: 'conversation_meta',
    itemKey: sessionId,
    payload: store.buildConversationMetaPayload(updated, ts),
    calibratedTsMs: ts
  });
  store.updateStandaloneSession(sessionId, () => updated);
}

export function selectStoreStandaloneSession(
  store: MobileStoreInternals,
  sessionId: string
): void {
  if (!store.snapshot.standaloneSessions.some((s) => s.sessionId === sessionId)) return;
  const targetKey = `${POCKET_DIRECT_NODE_ID}:${sessionId}`;
  store.updateSnapshot({
    selectedNodeId: POCKET_DIRECT_NODE_ID,
    activeStandaloneSessionId: sessionId,
    unreadCountByTarget: store.clearUnreadForTargetKey(targetKey)
  });
}

export function deleteStoreStandaloneSession(
  store: MobileStoreInternals,
  sessionId: string
): void {
  const ts = store.calibratedNowMs();
  const existing = store.snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
  if (existing && existing.messages.length > 0) {
    store.recordLocalLwwAndEnqueue({
      itemKind: 'conversation_meta',
      itemKey: sessionId,
      deleted: true,
      payload: {
        conversationId: sessionId,
        title: existing.title,
        modelId: existing.modelId,
        createdAtMs: existing.createdAt,
        updatedAtMs: ts,
        archived: true
      } satisfies SyncedConversationMetaPayload,
      calibratedTsMs: ts
    });
    store.enqueueConversationEvent({
      eventId: generateShortId('evdel'),
      conversationId: sessionId,
      eventType: 'conversation.deleted',
      payload: {
        conversationId: sessionId,
        calibratedTsMs: ts,
        sourceDeviceId: store.snapshot.deviceId
      },
      calibratedTsMs: ts
    });
  }

  const nextRemoteGen = { ...store.snapshot.remoteGeneratingBySessionId };
  delete nextRemoteGen[sessionId];

  const remaining = store.snapshot.standaloneSessions.filter((s) => s.sessionId !== sessionId);
  if (remaining.length === 0) {
    const fresh = createInitialStandaloneSession(store.nowFn());
    store.updateSnapshot({
      standaloneSessions: [fresh],
      activeStandaloneSessionId: fresh.sessionId,
      remoteGeneratingBySessionId: nextRemoteGen
    });
    return;
  }
  const nextActive =
    store.snapshot.activeStandaloneSessionId === sessionId
      ? remaining[0]!.sessionId
      : store.snapshot.activeStandaloneSessionId;
  store.updateSnapshot({
    standaloneSessions: remaining,
    activeStandaloneSessionId: nextActive,
    remoteGeneratingBySessionId: nextRemoteGen
  });
}

export function setStoreActiveDirectModel(store: MobileStoreInternals, modelId: string): void {
  const active = store.getActiveStandaloneSession();
  if (!active) return;
  const ts = store.calibratedNowMs();
  const updated: StandaloneMobileSession = { ...active, modelId, updatedAt: ts };
  if (updated.messages.length > 0) {
    store.recordLocalLwwAndEnqueue({
      itemKind: 'conversation_meta',
      itemKey: updated.sessionId,
      payload: store.buildConversationMetaPayload(updated, ts),
      calibratedTsMs: ts
    });
  }
  store.updateStandaloneSession(active.sessionId, () => updated);
}

export function setStoreActiveReasoningEffort(
  store: MobileStoreInternals,
  effort: ReasoningEffortLevel
): void {
  if (store.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) {
    const active = store.getActiveStandaloneSession();
    if (!active) return;
    store.updateStandaloneSession(active.sessionId, (s) => ({ ...s, reasoningEffort: effort }));
    return;
  }
  const cache = store.snapshot.hostWorkspaces[store.snapshot.selectedNodeId];
  if (!cache?.selectedProjectId || !cache.selectedAgentId) return;
  const list = cache.agentsByProject[cache.selectedProjectId] ?? [];
  const updatedList = list.map((a) =>
    a.agentId === cache.selectedAgentId ? { ...a, reasoningEffort: effort } : a
  );
  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [store.snapshot.selectedNodeId]: {
        ...cache,
        agentsByProject: { ...cache.agentsByProject, [cache.selectedProjectId]: updatedList }
      }
    }
  });
}

export function enqueueStorePrompt(
  store: MobileStoreInternals,
  rawPrompt: string,
  options?: SendPromptOptions,
  targetKey?: string
): QueuedMobilePrompt {
  const key = targetKey ?? store.getActiveTargetKey();
  const item: QueuedMobilePrompt = {
    id: generateShortId('qmsg'),
    targetKey: key,
    prompt: rawPrompt.trim(),
    ...(options?.attachments && options.attachments.length > 0
      ? { attachments: [...options.attachments] }
      : {}),
    ...(options?.fileAttachments && options.fileAttachments.length > 0
      ? { fileAttachments: [...options.fileAttachments] }
      : {}),
    ...(options?.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options?.swarmMode ? { swarmMode: options.swarmMode } : {}),
    createdAt: store.nowFn()
  };

  const existing = store.snapshot.queuedPromptsByTarget[key] ?? [];
  store.updateSnapshot({
    queuedPromptsByTarget: { ...store.snapshot.queuedPromptsByTarget, [key]: [...existing, item] }
  });
  return item;
}

function removeQueuedPromptById(
  store: MobileStoreInternals,
  queueId: string
): QueuedMobilePrompt | null {
  for (const [targetKey, list] of Object.entries(store.snapshot.queuedPromptsByTarget)) {
    const found = list.find((q) => q.id === queueId);
    if (found) {
      const remaining = list.filter((q) => q.id !== queueId);
      const nextMap = { ...store.snapshot.queuedPromptsByTarget };
      if (remaining.length > 0) nextMap[targetKey] = remaining;
      else delete nextMap[targetKey];
      store.updateSnapshot({ queuedPromptsByTarget: nextMap });
      return found;
    }
  }
  return null;
}

export function retractStoreQueuedPrompt(
  store: MobileStoreInternals,
  queueId: string
): QueuedMobilePrompt | null {
  const removed = removeQueuedPromptById(store, queueId);
  if (!removed) return null;
  const existingDraft = store.snapshot.draftsByTargetKey[removed.targetKey] ?? '';
  const mergedDraft = existingDraft ? `${removed.prompt}\n${existingDraft}` : removed.prompt;
  store.restoreDraft(removed.targetKey, mergedDraft);
  return removed;
}

export async function sendStoreQueuedPromptNow(
  store: MobileStoreInternals,
  queueId: string
): Promise<SendPromptResult | null> {
  const removed = removeQueuedPromptById(store, queueId);
  if (!removed) return null;
  store.stopActiveRun();
  return dispatchPromptToTargetKey(store, removed.targetKey, removed.prompt, {
    attachments: removed.attachments,
    fileAttachments: removed.fileAttachments,
    reasoningEffort: removed.reasoningEffort,
    swarmMode: removed.swarmMode,
    forceImmediate: true
  });
}

export async function convertStoreQueuedToSteer(
  store: MobileStoreInternals,
  queueId: string
): Promise<SendPromptResult | null> {
  const removed = removeQueuedPromptById(store, queueId);
  if (!removed) return null;
  return dispatchPromptToTargetKey(store, removed.targetKey, removed.prompt, {
    attachments: removed.attachments,
    fileAttachments: removed.fileAttachments,
    reasoningEffort: removed.reasoningEffort,
    swarmMode: removed.swarmMode,
    steerLive: true
  });
}

export function tryStoreAutoDequeueForTarget(
  store: MobileStoreInternals,
  targetKey: string
): void {
  const oldest = store.snapshot.queuedPromptsByTarget[targetKey]?.[0];
  if (!oldest) return;
  const popped = removeQueuedPromptById(store, oldest.id);
  if (!popped) return;
  void dispatchPromptToTargetKey(store, popped.targetKey, popped.prompt, {
    attachments: popped.attachments,
    fileAttachments: popped.fileAttachments,
    reasoningEffort: popped.reasoningEffort,
    swarmMode: popped.swarmMode,
    forceImmediate: true
  }).catch(() => undefined);
}

async function dispatchPromptToTargetKey(
  store: MobileStoreInternals,
  targetKey: string,
  prompt: string,
  options: SendPromptOptions
): Promise<SendPromptResult> {
  if (targetKey.startsWith(`${POCKET_DIRECT_NODE_ID}:`)) {
    const sessionId = targetKey.slice(`${POCKET_DIRECT_NODE_ID}:`.length);
    if (store.snapshot.activeStandaloneSessionId !== sessionId) {
      store.selectStandaloneSession(sessionId);
    }
    await sendStorePocketDirectPrompt(store, prompt, options, targetKey);
    return { mode: 'pocket-direct' };
  }
  if (targetKey.startsWith('host:')) {
    const parts = targetKey.split(':');
    const deviceId = parts[1] ?? store.snapshot.selectedNodeId;
    const res = await sendStoreHostRelayPrompt(store, deviceId, prompt, options, targetKey);
    return { mode: 'host-relay', queued: res.queued };
  }
  return store.sendPrompt(prompt, options);
}

export async function sendStorePrompt(
  store: MobileStoreInternals,
  rawPrompt: string,
  options?: SendPromptOptions
): Promise<SendPromptResult> {
  const prompt = rawPrompt.trim();
  const hasAttachments =
    (options?.attachments?.length ?? 0) > 0 || (options?.fileAttachments?.length ?? 0) > 0;
  if (!prompt && !hasAttachments) {
    throw new Error('Prompt cannot be empty');
  }

  const savedTargetKey = store.getActiveTargetKey();
  store.setDraftForActiveTarget('');
  store.clearUiError();

  const mode: 'host-relay' | 'pocket-direct' =
    store.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID ? 'pocket-direct' : 'host-relay';

  if (
    !options?.forceImmediate &&
    !options?.steerLive &&
    !prompt.startsWith('/compact') &&
    store.isTargetRunning(savedTargetKey)
  ) {
    const queued = enqueueStorePrompt(store, prompt, options, savedTargetKey);
    return { mode, enqueued: true, queueId: queued.id };
  }

  if (mode === 'pocket-direct') {
    await sendStorePocketDirectPrompt(store, prompt, options, savedTargetKey);
    return { mode: 'pocket-direct' };
  }

  const res = await sendStoreHostRelayPrompt(
    store,
    store.snapshot.selectedNodeId,
    prompt,
    options,
    savedTargetKey
  );
  return { mode: 'host-relay', queued: res.queued };
}
