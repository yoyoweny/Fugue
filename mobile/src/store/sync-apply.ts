import type {
  CloudSyncConversationEventType,
  CloudSyncItemKind,
  ReasoningEffortLevel,
  SyncedConversationMessagePayload,
  SyncedConversationMetaPayload
} from '@fugue/protocol';
import { DEFAULT_VENDOR_BASE_URLS } from '../core/direct';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type DirectVendorSlotId,
  type MobileChatMessage,
  type MobileDirectModelSpec,
  type SyncedMemoryItemPayload,
  type SyncedPreferenceItemPayload,
  type SyncedProviderItemPayload,
  type SyncedSkillEntry
} from '../core/mobile-types';
import {
  createInitialStandaloneSession,
  rebuildSessionArtifacts,
  sortMessagesDeterministically
} from './selectors';
import type {
  LwwItemTimestampEntry,
  MobileNotificationPreferences,
  MobileStoreInternals,
  MobileStoreSnapshot
} from './types';

function shouldAcceptIncomingLww(
  store: MobileStoreInternals,
  record: { itemKind: CloudSyncItemKind; itemKey: string; calibratedTsMs: number; deviceId: string }
): boolean {
  const compositeKey = `${record.itemKind}:${record.itemKey}`;
  const local = store.snapshot.itemTimestamps[compositeKey];
  if (!local) return true;
  return (
    record.calibratedTsMs > local.ts ||
    (record.calibratedTsMs === local.ts && record.deviceId >= local.deviceId)
  );
}

export function applyDecryptedLwwItemToStore(
  store: MobileStoreInternals,
  record: {
    itemKind: CloudSyncItemKind;
    itemKey: string;
    calibratedTsMs: number;
    deviceId: string;
    deleted?: boolean;
  },
  rawPayload: unknown
): void {
  if (!shouldAcceptIncomingLww(store, record)) {
    store.recordLog(
      'sync',
      'info',
      `Ignored stale LWW packet ${record.itemKind}:${record.itemKey} (ts=${record.calibratedTsMs})`
    );
    return;
  }

  const compositeKey = `${record.itemKind}:${record.itemKey}`;
  const nextTimestamps: Record<string, LwwItemTimestampEntry> = {
    ...store.snapshot.itemTimestamps,
    [compositeKey]: { ts: record.calibratedTsMs, deviceId: record.deviceId }
  };

  if (record.itemKind === 'provider') {
    const nextCreds = { ...store.snapshot.directCredentials };
    const slotId = record.itemKey as DirectVendorSlotId;
    const payload = rawPayload as Partial<SyncedProviderItemPayload> | undefined;
    if (record.deleted || payload?.deleted || !payload?.apiKey) {
      delete nextCreds[slotId];
    } else {
      nextCreds[slotId] = {
        slotId,
        provider: payload.provider ?? 'openai-compat',
        dialect: payload.dialect ?? 'openai-standard',
        apiKey: payload.apiKey,
        baseUrl: payload.baseUrl || DEFAULT_VENDOR_BASE_URLS[slotId],
        updatedAt: record.calibratedTsMs
      };
    }
    store.updateSnapshot(
      {
        onboardingDismissed:
          store.snapshot.onboardingDismissed || Object.keys(nextCreds).length > 0,
        itemTimestamps: nextTimestamps,
        directCredentials: nextCreds
      },
      false
    );
    return;
  }

  if (record.itemKind === 'model') {
    const payload = rawPayload as MobileDirectModelSpec | undefined;
    let nextModels = [...store.snapshot.directModels];
    if (record.deleted) {
      nextModels = nextModels.filter((m) => m.modelId !== record.itemKey);
    } else if (payload?.modelId) {
      const idx = nextModels.findIndex((m) => m.modelId === payload.modelId);
      if (idx >= 0) nextModels[idx] = payload;
      else nextModels.unshift(payload);
    }
    store.updateSnapshot({ itemTimestamps: nextTimestamps, directModels: nextModels }, false);
    return;
  }

  if (record.itemKind === 'skill') {
    const payload = rawPayload as SyncedSkillEntry | undefined;
    let nextSkills = [...store.snapshot.globalSkills];
    if (record.deleted) {
      nextSkills = nextSkills.filter(
        (sk) => sk.slug !== record.itemKey && sk.id !== record.itemKey
      );
    } else if (payload?.name && typeof payload.content === 'string') {
      const slug = payload.slug || record.itemKey;
      const entry: SyncedSkillEntry = {
        id: payload.id ?? `global:${slug}`,
        slug,
        name: payload.name,
        description: payload.description ?? '',
        enabled: payload.enabled ?? true,
        content: payload.content,
        updatedAt: record.calibratedTsMs
      };
      const idx = nextSkills.findIndex((sk) => sk.slug === slug || sk.id === entry.id);
      if (idx >= 0) nextSkills[idx] = entry;
      else nextSkills.unshift(entry);
    }
    store.updateSnapshot({ itemTimestamps: nextTimestamps, globalSkills: nextSkills }, false);
    return;
  }

  if (record.itemKind === 'memory') {
    const payload = rawPayload as Partial<SyncedMemoryItemPayload> | undefined;
    const content = record.deleted ? '' : (payload?.content ?? '');
    store.updateSnapshot(
      {
        itemTimestamps: nextTimestamps,
        globalMemory: content,
        globalMemoryUpdatedAt: record.calibratedTsMs
      },
      false
    );
    return;
  }

  if (record.itemKind === 'preference') {
    const payload = rawPayload as Partial<SyncedPreferenceItemPayload> | undefined;
    const key = payload?.key ?? record.itemKey;
    const val = payload?.value;
    const prefPatch: Partial<MobileStoreSnapshot> = { itemTimestamps: nextTimestamps };
    if (
      (key === 'themePreference' || key === 'theme') &&
      (val === 'system' || val === 'dark' || val === 'light')
    ) {
      prefPatch.themePreference = val;
    } else if (
      key === 'themeTint' &&
      (val === 'graphite' || val === 'mist' || val === 'paper' || val === 'oled')
    ) {
      prefPatch.themeTint = val;
    } else if (key === 'fontScalePreset' && (val === 'normal' || val === 'large')) {
      prefPatch.fontScalePreset = val;
    } else if (key === 'compactMode' && typeof val === 'boolean') {
      prefPatch.compactMode = val;
    } else if (
      (key === 'localePreference' || key === 'locale') &&
      (val === 'system' || val === 'zh-CN' || val === 'en')
    ) {
      prefPatch.localePreference = val;
    } else if (key === 'hapticsEnabled' && typeof val === 'boolean') {
      prefPatch.hapticsEnabled = val;
      if (!val) prefPatch.hapticsIntensity = 'off';
      else if (store.snapshot.hapticsIntensity === 'off') prefPatch.hapticsIntensity = 'medium';
    } else if (
      key === 'hapticsIntensity' &&
      (val === 'off' || val === 'light' || val === 'medium' || val === 'strong')
    ) {
      prefPatch.hapticsIntensity = val;
      prefPatch.hapticsEnabled = val !== 'off';
    } else if (key === 'voiceEngine' && (val === 'auto' || val === 'system' || val === 'cloud')) {
      prefPatch.voiceEngine = val;
    } else if (
      key === 'voiceLanguage' &&
      (val === 'system' || val === 'zh-CN' || val === 'en' || val === 'auto')
    ) {
      prefPatch.voiceLanguage = val;
    } else if (key === 'voiceTriggerMode' && (val === 'hold' || val === 'tap')) {
      prefPatch.voiceTriggerMode = val;
    } else if (key === 'pushNotifications' && val && typeof val === 'object') {
      prefPatch.pushNotifications = {
        ...store.snapshot.pushNotifications,
        ...(val as Partial<MobileNotificationPreferences>)
      };
    }
    store.updateSnapshot(prefPatch, false);
    return;
  }

  if (record.itemKind === 'conversation_meta') {
    const meta = rawPayload as Partial<SyncedConversationMetaPayload> | undefined;
    const convId = meta?.conversationId ?? record.itemKey;
    const nextRemoteGen = { ...store.snapshot.remoteGeneratingBySessionId };

    if (record.deleted || meta?.archived) {
      delete nextRemoteGen[convId];
      const remaining = store.snapshot.standaloneSessions.filter((s) => s.sessionId !== convId);
      const sessions =
        remaining.length > 0 ? remaining : [createInitialStandaloneSession(store.nowFn())];
      const nextActive = sessions.some(
        (s) => s.sessionId === store.snapshot.activeStandaloneSessionId
      )
        ? store.snapshot.activeStandaloneSessionId
        : sessions[0]!.sessionId;
      store.updateSnapshot(
        {
          itemTimestamps: nextTimestamps,
          standaloneSessions: sessions,
          activeStandaloneSessionId: nextActive,
          remoteGeneratingBySessionId: nextRemoteGen
        },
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
        modelId: meta?.modelId || prev.modelId,
        reasoningEffort:
          (meta?.reasoningEffort as ReasoningEffortLevel | undefined) ?? prev.reasoningEffort,
        updatedAt: Math.max(prev.updatedAt, meta?.updatedAtMs ?? record.calibratedTsMs)
      };
    } else {
      nextSessions.push({
        sessionId: convId,
        title: meta?.title || 'Synced Conversation',
        modelId: meta?.modelId || 'deepseek-reasoner',
        reasoningEffort: (meta?.reasoningEffort as ReasoningEffortLevel | undefined) ?? 'medium',
        messages: [],
        artifacts: [],
        createdAt: meta?.createdAtMs ?? record.calibratedTsMs,
        updatedAt: meta?.updatedAtMs ?? record.calibratedTsMs
      });
    }
    nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
    store.updateSnapshot(
      { itemTimestamps: nextTimestamps, standaloneSessions: nextSessions },
      false
    );
  }
}

export function applyDecryptedConversationEventToStore(
  store: MobileStoreInternals,
  record: {
    eventId: string;
    conversationId: string;
    eventType: CloudSyncConversationEventType;
    calibratedTsMs: number;
    deviceId: string;
  },
  rawPayload: unknown
): void {
  if (store.seenSyncEventIds.has(record.eventId)) return;
  store.seenSyncEventIds.add(record.eventId);

  const convId = record.conversationId;
  const nextRemoteGen = { ...store.snapshot.remoteGeneratingBySessionId };

  if (record.eventType === 'conversation.deleted') {
    delete nextRemoteGen[convId];
    const remaining = store.snapshot.standaloneSessions.filter((s) => s.sessionId !== convId);
    const sessions =
      remaining.length > 0 ? remaining : [createInitialStandaloneSession(store.nowFn())];
    const nextActive = sessions.some(
      (s) => s.sessionId === store.snapshot.activeStandaloneSessionId
    )
      ? store.snapshot.activeStandaloneSessionId
      : sessions[0]!.sessionId;
    store.updateSnapshot(
      {
        standaloneSessions: sessions,
        activeStandaloneSessionId: nextActive,
        remoteGeneratingBySessionId: nextRemoteGen
      },
      false
    );
    return;
  }

  const payload = rawPayload as Partial<SyncedConversationMessagePayload> | undefined;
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
    const autoTitle =
      role === 'user' && payload.text.trim()
        ? payload.text.trim().slice(0, 40)
        : 'Synced Conversation';
    nextSessions.push({
      sessionId: convId,
      title: autoTitle,
      modelId: payload.modelId || 'deepseek-reasoner',
      reasoningEffort: 'medium',
      messages: [],
      artifacts: [],
      createdAt: ts,
      updatedAt: ts
    });
    sessionIdx = nextSessions.length - 1;
  }

  const targetSession = nextSessions[sessionIdx]!;
  if (!targetSession.messages.some((m) => m.id === msgId)) {
    const syncedMsg: MobileChatMessage = {
      id: msgId,
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: convId,
      runId: `sync_${record.eventId}`,
      role,
      turn: targetSession.messages.length + 1,
      text: payload.text,
      ...(payload.modelId ? { modelId: payload.modelId } : {}),
      createdAt: ts,
      calibratedTsMs: ts,
      sourceDeviceId: srcDevice
    };
    const sortedMessages = sortMessagesDeterministically([...targetSession.messages, syncedMsg]);
    const nextTitle =
      (targetSession.title === 'New Conversation' ||
        targetSession.title === 'Synced Conversation') &&
      role === 'user' &&
      payload.text.trim()
        ? payload.text.trim().slice(0, 40)
        : targetSession.title;

    nextSessions[sessionIdx] = {
      ...targetSession,
      title: nextTitle,
      messages: sortedMessages,
      artifacts: rebuildSessionArtifacts(sortedMessages),
      updatedAt: Math.max(targetSession.updatedAt, ts)
    };
  }

  nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
  store.updateSnapshot(
    {
      onboardingDismissed: true,
      standaloneSessions: nextSessions,
      remoteGeneratingBySessionId: nextRemoteGen
    },
    false
  );
}
