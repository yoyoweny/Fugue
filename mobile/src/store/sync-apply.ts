import type {
  CloudSyncConversationEventType,
  CloudSyncItemKind,
  ReasoningEffortLevel,
  SyncedConversationMessagePayload,
  SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type ExtendedSyncedConversationMessagePayload,
  type MobileChatMessage,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { createInitialStandaloneSession, rebuildSessionArtifacts, sortMessagesDeterministically } from './selectors';
import { extractRichSyncFields } from './sync-message-mapper';
import { applyProviderModelSkillMemoryPrefLwwItem } from './sync-apply-settings';
import {
  isSafeSyncSegment,
  markConversationDeletedPermanently,
  parsePlanItemKey,
  parseWholeCardItemKey,
  validateRemotePlanPayload,
  validateRemoteStateCardPayload
} from './sync-state-plan';
import type { LwwItemTimestampEntry, MobileStoreInternals } from './types';

function shouldAcceptIncomingLww(
  store: MobileStoreInternals,
  record: { itemKind: CloudSyncItemKind; itemKey: string; calibratedTsMs: number; deviceId: string }
): boolean {
  const local = store.snapshot.itemTimestamps[`${record.itemKind}:${record.itemKey}`];
  if (!local) return true;
  return (
    record.calibratedTsMs > local.ts ||
    (record.calibratedTsMs === local.ts && record.deviceId >= local.deviceId)
  );
}

function mirrorUpdatedSessionToBoundHost(store: MobileStoreInternals, session: StandaloneMobileSession): void {
  const hostId = session.boundHostId;
  const agentId = session.boundAgentId ?? session.sessionId;
  if (!hostId) return;
  const cache = store.snapshot.hostWorkspaces[hostId];
  if (!cache) return;
  store.updateSnapshot(
    {
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [hostId]: {
          ...cache,
          messagesByAgent: { ...cache.messagesByAgent, [agentId]: [...session.messages] },
          activePlanByAgent: { ...cache.activePlanByAgent, [agentId]: session.activePlan },
          artifactsByAgent: { ...cache.artifactsByAgent, [agentId]: [...session.artifacts] }
        }
      }
    },
    false
  );
}

export function applyDecryptedLwwItemToStore(
  store: MobileStoreInternals,
  record: { itemKind: CloudSyncItemKind; itemKey: string; calibratedTsMs: number; deviceId: string; deleted?: boolean },
  rawPayload: unknown
): void {
  let resolvedConvId: string | null = null;
  if (record.itemKind === 'conversation_meta') {
    resolvedConvId = isSafeSyncSegment(record.itemKey) ? record.itemKey.trim() : null;
  } else if (record.itemKind === 'conversation_state') {
    resolvedConvId = parseWholeCardItemKey(record.itemKey);
  } else if (record.itemKind === 'conversation_plan') {
    resolvedConvId = parsePlanItemKey(record.itemKey);
  }

  if (
    (record.itemKind === 'conversation_meta' ||
      record.itemKind === 'conversation_state' ||
      record.itemKind === 'conversation_plan') &&
    (!resolvedConvId || store.deletedConversationIds.has(resolvedConvId))
  ) {
    store.recordLog('sync', 'info', `Skipped ${record.itemKind}:${record.itemKey} (non-canonical or deleted)`);
    return;
  }

  if (!shouldAcceptIncomingLww(store, record)) {
    store.recordLog('sync', 'info', `Ignored stale LWW packet ${record.itemKind}:${record.itemKey} (ts=${record.calibratedTsMs})`);
    return;
  }

  const nextTimestamps: Record<string, LwwItemTimestampEntry> = {
    ...store.snapshot.itemTimestamps,
    [`${record.itemKind}:${record.itemKey}`]: { ts: record.calibratedTsMs, deviceId: record.deviceId }
  };

  if (
    record.itemKind === 'provider' ||
    record.itemKind === 'model' ||
    record.itemKind === 'skill' ||
    record.itemKind === 'memory' ||
    record.itemKind === 'preference'
  ) {
    applyProviderModelSkillMemoryPrefLwwItem(
      store,
      { ...record, itemKind: record.itemKind },
      rawPayload,
      nextTimestamps
    );
    return;
  }

  if (record.itemKind === 'conversation_state' && resolvedConvId) {
    const validated = validateRemoteStateCardPayload(resolvedConvId, rawPayload, Boolean(record.deleted));
    if (!validated) return;
    const existingIdx = store.snapshot.standaloneSessions.findIndex((s) => s.sessionId === resolvedConvId);
    const nextSessions = [...store.snapshot.standaloneSessions];
    if (existingIdx >= 0) {
      const prev = nextSessions[existingIdx]!;
      nextSessions[existingIdx] = validated.deleted
        ? { ...prev, stateCard: undefined }
        : { ...prev, stateCard: validated.card };
    } else if (!validated.deleted) {
      nextSessions.push({
        sessionId: resolvedConvId,
        title: validated.card.topicCue || 'Synced Conversation',
        modelId: 'deepseek-reasoner',
        reasoningEffort: 'medium',
        messages: [],
        artifacts: [],
        stateCard: validated.card,
        transcriptLoaded: true,
        messageCount: 0,
        createdAt: record.calibratedTsMs,
        updatedAt: record.calibratedTsMs
      });
    }
    store.markConversationDirty(resolvedConvId);
    store.updateSnapshot({ itemTimestamps: nextTimestamps, standaloneSessions: nextSessions }, false);
    return;
  }

  if (record.itemKind === 'conversation_plan' && resolvedConvId) {
    const validated = validateRemotePlanPayload(resolvedConvId, rawPayload, Boolean(record.deleted));
    if (!validated) return;
    const existingIdx = store.snapshot.standaloneSessions.findIndex((s) => s.sessionId === resolvedConvId);
    const nextSessions = [...store.snapshot.standaloneSessions];
    let updatedSession: StandaloneMobileSession | undefined;
    if (existingIdx >= 0) {
      const prev = nextSessions[existingIdx]!;
      updatedSession = validated.deleted ? { ...prev, activePlan: undefined } : { ...prev, activePlan: validated.plan };
      nextSessions[existingIdx] = updatedSession;
    } else if (!validated.deleted) {
      updatedSession = {
        sessionId: resolvedConvId,
        title: validated.plan.title || 'Synced Conversation',
        modelId: 'deepseek-reasoner',
        reasoningEffort: 'medium',
        messages: [],
        artifacts: [],
        activePlan: validated.plan,
        transcriptLoaded: true,
        messageCount: 0,
        createdAt: record.calibratedTsMs,
        updatedAt: record.calibratedTsMs
      };
      nextSessions.push(updatedSession);
    }
    store.markConversationDirty(resolvedConvId);
    store.updateSnapshot({ itemTimestamps: nextTimestamps, standaloneSessions: nextSessions }, false);
    if (updatedSession) mirrorUpdatedSessionToBoundHost(store, updatedSession);
    return;
  }

  if (record.itemKind === 'conversation_meta' && resolvedConvId) {
    const meta = rawPayload as Partial<SyncedConversationMetaPayload> | undefined;
    const convId = meta?.conversationId?.trim() || resolvedConvId;
    if (store.deletedConversationIds.has(convId)) {
      store.recordLog('sync', 'info', `Skipped conversation_meta:${convId} (deleted in payload id)`);
      return;
    }
    const nextRemoteGen = { ...store.snapshot.remoteGeneratingBySessionId };

    if (record.deleted || meta?.archived) {
      delete nextRemoteGen[convId];
      const nextDeleted = markConversationDeletedPermanently(store, convId);
      const remaining = store.snapshot.standaloneSessions.filter((s) => s.sessionId !== convId);
      const sessions = remaining.length > 0 ? remaining : [{ ...createInitialStandaloneSession(store.nowFn()), transcriptLoaded: true, messageCount: 0 }];
      const nextActive = sessions.some((s) => s.sessionId === store.snapshot.activeStandaloneSessionId)
        ? store.snapshot.activeStandaloneSessionId
        : sessions[0]!.sessionId;
      store.updateSnapshot(
        { itemTimestamps: nextTimestamps, deletedConversationIds: nextDeleted, standaloneSessions: sessions, activeStandaloneSessionId: nextActive, remoteGeneratingBySessionId: nextRemoteGen },
        false
      );
      return;
    }

    const existingIdx = store.snapshot.standaloneSessions.findIndex((s) => s.sessionId === convId);
    const nextSessions = [...store.snapshot.standaloneSessions];
    if (existingIdx >= 0) {
      const prev = nextSessions[existingIdx]!;
      nextSessions[existingIdx] = {
        ...prev,
        title: meta?.title || prev.title,
        ...(meta?.engineType ? { engineType: meta.engineType } : {}),
        modelId: meta?.modelId || prev.modelId,
        reasoningEffort: (meta?.reasoningEffort as ReasoningEffortLevel | undefined) ?? prev.reasoningEffort,
        ...(meta?.boundHostId ? { boundHostId: meta.boundHostId } : {}),
        ...(meta?.boundProjectId ? { boundProjectId: meta.boundProjectId } : {}),
        ...(meta?.boundAgentId ? { boundAgentId: meta.boundAgentId } : {}),
        updatedAt: Math.max(prev.updatedAt, meta?.updatedAtMs ?? record.calibratedTsMs)
      };
    } else {
      nextSessions.push({
        sessionId: convId,
        title: meta?.title || 'Synced Conversation',
        ...(meta?.engineType ? { engineType: meta.engineType } : {}),
        modelId: meta?.modelId || 'deepseek-reasoner',
        reasoningEffort: (meta?.reasoningEffort as ReasoningEffortLevel | undefined) ?? 'medium',
        ...(meta?.boundHostId ? { boundHostId: meta.boundHostId } : {}),
        ...(meta?.boundProjectId ? { boundProjectId: meta.boundProjectId } : {}),
        ...(meta?.boundAgentId ? { boundAgentId: meta.boundAgentId } : {}),
        messages: [],
        artifacts: [],
        transcriptLoaded: true,
        messageCount: 0,
        createdAt: meta?.createdAtMs ?? record.calibratedTsMs,
        updatedAt: meta?.updatedAtMs ?? record.calibratedTsMs
      });
    }
    nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
    store.markConversationDirty(convId);
    store.updateSnapshot({ itemTimestamps: nextTimestamps, standaloneSessions: nextSessions }, false);
  }
}

export function applyDecryptedConversationEventToStore(
  store: MobileStoreInternals,
  record: { eventId: string; conversationId: string; eventType: CloudSyncConversationEventType; calibratedTsMs: number; deviceId: string },
  rawPayload: unknown
): void {
  if (store.seenSyncEventIds.has(record.eventId)) return;
  store.seenSyncEventIds.add(record.eventId);

  const convId = record.conversationId;
  const nextRemoteGen = { ...store.snapshot.remoteGeneratingBySessionId };

  if (record.eventType === 'conversation.deleted') {
    delete nextRemoteGen[convId];
    const nextDeleted = markConversationDeletedPermanently(store, convId);
    const remaining = store.snapshot.standaloneSessions.filter((s) => s.sessionId !== convId);
    const sessions = remaining.length > 0 ? remaining : [{ ...createInitialStandaloneSession(store.nowFn()), transcriptLoaded: true, messageCount: 0 }];
    const nextActive = sessions.some((s) => s.sessionId === store.snapshot.activeStandaloneSessionId)
      ? store.snapshot.activeStandaloneSessionId
      : sessions[0]!.sessionId;
    store.updateSnapshot(
      { deletedConversationIds: nextDeleted, standaloneSessions: sessions, activeStandaloneSessionId: nextActive, remoteGeneratingBySessionId: nextRemoteGen },
      false
    );
    return;
  }

  if (store.deletedConversationIds.has(convId)) return;

  const payload = rawPayload as Partial<ExtendedSyncedConversationMessagePayload> | undefined;
  if (!payload || typeof payload.text !== 'string') return;

  const msgId = payload.messageId || record.eventId;
  const ts = payload.calibratedTsMs ?? record.calibratedTsMs;
  const srcDevice = payload.sourceDeviceId || record.deviceId;
  const role: 'user' | 'assistant' = record.eventType === 'message.user' ? 'user' : 'assistant';

  if (role === 'user' && srcDevice !== store.snapshot.deviceId) {
    nextRemoteGen[convId] = { deviceId: srcDevice, sinceMs: ts };
  } else if (role === 'assistant') {
    delete nextRemoteGen[convId];
  }

  const nextSessions = [...store.snapshot.standaloneSessions];
  let sessionIdx = nextSessions.findIndex((s) => s.sessionId === convId);
  if (sessionIdx < 0) {
    const autoTitle = role === 'user' && payload.text.trim() ? payload.text.trim().slice(0, 40) : 'Synced Conversation';
    nextSessions.push({
      sessionId: convId,
      title: autoTitle,
      ...(payload.originEngineType && payload.originEngineType !== 'direct' ? { engineType: payload.originEngineType } : {}),
      modelId: payload.originModelId || payload.modelId || 'deepseek-reasoner',
      reasoningEffort: 'medium',
      messages: [],
      artifacts: [],
      transcriptLoaded: true,
      messageCount: 0,
      createdAt: ts,
      updatedAt: ts
    });
    sessionIdx = nextSessions.length - 1;
  }

  const targetSession = nextSessions[sessionIdx]!;
  const existingMsgIdx = targetSession.messages.findIndex((m) => m.id === msgId);
  const richFields = extractRichSyncFields(payload);

  if (existingMsgIdx < 0) {
    const syncedMsg: MobileChatMessage = {
      id: msgId,
      projectId: targetSession.boundProjectId ?? GENERAL_WORKSPACE_PROJECT_ID,
      agentId: convId,
      runId: `sync_${record.eventId}`,
      role,
      turn: targetSession.messages.length + 1,
      text: payload.text,
      ...(payload.modelId || payload.originModelId ? { modelId: payload.originModelId || payload.modelId } : {}),
      ...(payload.originEngineType ? { originEngineType: payload.originEngineType } : {}),
      ...(payload.originModelId ? { originModelId: payload.originModelId } : {}),
      ...(payload.handoffSummary ? { handoffSummary: payload.handoffSummary } : {}),
      ...richFields,
      createdAt: ts,
      calibratedTsMs: ts,
      sourceDeviceId: srcDevice
    };
    const sortedMessages = sortMessagesDeterministically([...targetSession.messages, syncedMsg]);
    const nextTitle =
      (targetSession.title === 'New Conversation' || targetSession.title === 'Synced Conversation') &&
      role === 'user' &&
      payload.text.trim()
        ? payload.text.trim().slice(0, 40)
        : targetSession.title;

    const updatedSession: StandaloneMobileSession = {
      ...targetSession,
      title: nextTitle,
      messages: sortedMessages,
      artifacts: rebuildSessionArtifacts(sortedMessages),
      transcriptLoaded: true,
      messageCount: sortedMessages.length,
      updatedAt: Math.max(targetSession.updatedAt, ts)
    };
    nextSessions[sessionIdx] = updatedSession;
    nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
    store.markConversationDirty(convId);
    store.updateSnapshot({ onboardingDismissed: true, standaloneSessions: nextSessions, remoteGeneratingBySessionId: nextRemoteGen }, false);
    mirrorUpdatedSessionToBoundHost(store, updatedSession);
    return;
  }

  if (richFields.responseVersions && richFields.responseVersions.length > 0) {
    const prevMsg = targetSession.messages[existingMsgIdx]!;
    if (richFields.responseVersions.length >= (prevMsg.responseVersions?.length ?? 0)) {
      const mergedMessages = targetSession.messages.map((m, idx) =>
        idx === existingMsgIdx
          ? {
              ...m,
              text: payload.text || m.text,
              ...(payload.modelId || payload.originModelId
                ? { modelId: payload.originModelId || payload.modelId }
                : {}),
              ...(payload.originEngineType ? { originEngineType: payload.originEngineType } : {}),
              ...(payload.originModelId ? { originModelId: payload.originModelId } : {}),
              ...(payload.handoffSummary ? { handoffSummary: payload.handoffSummary } : {}),
              ...richFields
            }
          : m
      );
      const updatedSession: StandaloneMobileSession = {
        ...targetSession,
        messages: mergedMessages,
        artifacts: rebuildSessionArtifacts(mergedMessages),
        updatedAt: Math.max(targetSession.updatedAt, ts)
      };
      nextSessions[sessionIdx] = updatedSession;
      store.markConversationDirty(convId);
      store.updateSnapshot({ onboardingDismissed: true, standaloneSessions: nextSessions, remoteGeneratingBySessionId: nextRemoteGen }, false);
      return;
    }
  }

  nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
  store.updateSnapshot({ onboardingDismissed: true, standaloneSessions: nextSessions, remoteGeneratingBySessionId: nextRemoteGen }, false);
}
