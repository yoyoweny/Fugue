import type {
  ReasoningEffortLevel,
  SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  POCKET_DIRECT_NODE_ID,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { mirrorHostAgentToUnifiedThread } from './host-thread-bridge';
import { enqueueStorePrompt } from './prompt-queue';
import { createInitialStandaloneSession, generateShortId } from './selectors';
import { sendStorePocketDirectPrompt } from './sessions-direct';
import {
  respondStoreToToolApproval,
  respondStoreToUserChoice,
  sendStoreHostRelayPrompt,
  stopStoreActiveRun
} from './sessions-host-ops';
import { buildSeededHostWorkspaceForSession } from './storage-migration';
import { markConversationDeletedPermanently } from './sync-state-plan';
import type { MobileStoreInternals, SendPromptOptions, SendPromptResult } from './types';

export {
  consumeStoreRetractedQueueAssets,
  convertStoreQueuedToSteer,
  enqueueStorePrompt,
  retractStoreQueuedPrompt,
  sendStoreQueuedPromptNow,
  tryStoreAutoDequeueForTarget,
  type RetractedQueueAssets
} from './prompt-queue';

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
    executionMode: 'pocket-direct',
    transcriptLoaded: true,
    messageCount: 0,
    createdAt: now,
    updatedAt: now
  };
  store.markConversationDirty(session.sessionId);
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
  const matched = store.snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
  if (!matched) return;
  if (matched.boundHostId && store.isHostReachable(matched.boundHostId)) {
    void store.selectRemoteAgent(
      matched.boundHostId,
      matched.boundProjectId ?? GENERAL_WORKSPACE_PROJECT_ID,
      matched.boundAgentId ?? matched.sessionId
    );
    return;
  }
  if (matched.boundHostId) {
    const boundHostId = matched.boundHostId;
    const existingCache = store.snapshot.hostWorkspaces[boundHostId];
    const seeded = buildSeededHostWorkspaceForSession(boundHostId, matched);
    const nextCache = existingCache
      ? {
          ...existingCache,
          selectedProjectId: seeded.selectedProjectId,
          selectedAgentId: seeded.selectedAgentId,
          projects: existingCache.projects.length > 0 ? existingCache.projects : seeded.projects,
          agentsByProject: { ...seeded.agentsByProject, ...existingCache.agentsByProject },
          messagesByAgent: { ...seeded.messagesByAgent, ...existingCache.messagesByAgent }
        }
      : seeded;
    const hostKey = `host:${boundHostId}:${seeded.selectedProjectId}:${seeded.selectedAgentId}`;
    store.updateSnapshot({
      selectedNodeId: boundHostId,
      activeStandaloneSessionId: sessionId,
      hostWorkspaces: { ...store.snapshot.hostWorkspaces, [boundHostId]: nextCache },
      unreadCountByTarget: store.clearUnreadForTargetKey(hostKey)
    });
    if (matched.transcriptLoaded === false) {
      void store.ensureConversationLoaded(sessionId);
    }
    return;
  }
  const targetKey = `${POCKET_DIRECT_NODE_ID}:${sessionId}`;
  store.updateSnapshot({
    selectedNodeId: POCKET_DIRECT_NODE_ID,
    activeStandaloneSessionId: sessionId,
    unreadCountByTarget: store.clearUnreadForTargetKey(targetKey)
  });
  if (matched.transcriptLoaded === false) {
    void store.ensureConversationLoaded(sessionId);
  }
}

export function deleteStoreStandaloneSession(
  store: MobileStoreInternals,
  sessionId: string
): void {
  const abortingActiveDirect =
    store.snapshot.activeStandaloneSessionId === sessionId &&
    (Boolean(store.activeDirectAbortController) || store.snapshot.activeDirectStreaming);
  if (abortingActiveDirect) {
    store.activeDirectAbortController?.abort();
    store.activeDirectAbortController = null;
  }
  const ts = store.calibratedNowMs();
  const existing = store.snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
  const hasRemoteOrHistory = Boolean(
    existing &&
      (existing.messages.length > 0 ||
        (existing.messageCount ?? 0) > 0 ||
        store.snapshot.itemTimestamps[`conversation_meta:${sessionId}`])
  );
  if (hasRemoteOrHistory && existing) {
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
  }
  const nextDeleted = markConversationDeletedPermanently(store, sessionId, {
    keepDeleteEvent: hasRemoteOrHistory
  });

  const nextRemoteGen = { ...store.snapshot.remoteGeneratingBySessionId };
  delete nextRemoteGen[sessionId];

  const remaining = store.snapshot.standaloneSessions.filter((s) => s.sessionId !== sessionId);
  if (remaining.length === 0) {
    const fresh = { ...createInitialStandaloneSession(store.nowFn()), transcriptLoaded: true, messageCount: 0 };
    store.markConversationDirty(fresh.sessionId);
    store.updateSnapshot({
      deletedConversationIds: nextDeleted,
      standaloneSessions: [fresh],
      activeStandaloneSessionId: fresh.sessionId,
      remoteGeneratingBySessionId: nextRemoteGen,
      ...(abortingActiveDirect ? { activeDirectStreaming: false } : {})
    });
    return;
  }
  const nextActive =
    store.snapshot.activeStandaloneSessionId === sessionId
      ? remaining[0]!.sessionId
      : store.snapshot.activeStandaloneSessionId;
  store.updateSnapshot({
    deletedConversationIds: nextDeleted,
    standaloneSessions: remaining,
    activeStandaloneSessionId: nextActive,
    remoteGeneratingBySessionId: nextRemoteGen,
    ...(abortingActiveDirect ? { activeDirectStreaming: false } : {})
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

  const selectedNodeId = store.snapshot.selectedNodeId;
  const hostSelectedOffline =
    selectedNodeId !== POCKET_DIRECT_NODE_ID && !store.isHostReachable(selectedNodeId);

  let fallbackSessionId: string | undefined;
  if (hostSelectedOffline) {
    const cache = store.snapshot.hostWorkspaces[selectedNodeId];
    const projId = cache?.selectedProjectId;
    const agId = cache?.selectedAgentId;
    const fallbackModelSpec =
      store.snapshot.directModels.find(
        (m) => m.enabled && Boolean(store.snapshot.directCredentials[m.slotId]?.apiKey?.trim())
      ) ??
      store.snapshot.directModels.find((m) =>
        Boolean(store.snapshot.directCredentials[m.slotId]?.apiKey?.trim())
      );
    if (projId && agId && fallbackModelSpec) {
      const hostAgent = (cache?.agentsByProject[projId] ?? []).find((a) => a.agentId === agId);
      if (hostAgent) {
        const startEpoch = store.authEpoch;
        const startUserId = store.snapshot.authSession?.user?.userId;
        await store.ensureConversationLoaded(agId);
        if (
          store.authEpoch !== startEpoch ||
          (Boolean(startUserId) && store.snapshot.authSession?.user?.userId !== startUserId) ||
          store.deletedConversationIds.has(agId)
        ) {
          return { mode: 'pocket-direct' };
        }
        const existingMirror = store.snapshot.standaloneSessions.find((s) => s.sessionId === agId);
        const usableModel =
          existingMirror &&
          store.snapshot.directModels.some(
            (m) => m.modelId === existingMirror.modelId && Boolean(store.snapshot.directCredentials[m.slotId]?.apiKey?.trim())
          )
            ? existingMirror.modelId
            : fallbackModelSpec.modelId;
        mirrorHostAgentToUnifiedThread(store, {
          deviceId: selectedNodeId,
          projectId: projId,
          agent: { ...hostAgent, modelId: usableModel },
          messages: cache?.messagesByAgent[agId] ?? [],
          artifacts: cache?.artifactsByAgent[agId] ?? [],
          diffs: cache?.diffsByAgent[agId] ?? [],
          activePlan: cache?.activePlanByAgent[agId],
          selectAsActive: true
        });
        store.updateStandaloneSession(agId, (s) => ({ ...s, modelId: usableModel }));
        fallbackSessionId = agId;
      }
    }
  }

  const mode: 'host-relay' | 'pocket-direct' =
    selectedNodeId === POCKET_DIRECT_NODE_ID || Boolean(fallbackSessionId)
      ? 'pocket-direct'
      : 'host-relay';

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
    await sendStorePocketDirectPrompt(store, prompt, options, savedTargetKey, fallbackSessionId);
    return { mode: 'pocket-direct' };
  }

  const res = await sendStoreHostRelayPrompt(
    store,
    selectedNodeId,
    prompt,
    options,
    savedTargetKey
  );
  return { mode: 'host-relay', queued: res.queued };
}
