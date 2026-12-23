import type { CloudAuthSession } from '@fugue/protocol';
import { syncMobileDiagnosticsEnabled } from '../core/mobile-diagnostics';
import {
  DEFAULT_CLOUD_SERVER_URL,
  PLACEHOLDER_CLOUD_SERVER_URL,
  POCKET_DIRECT_NODE_ID,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { normalizeCloudServerUrl } from '../core/relay';
import { connectStoreRelayWithFreshToken } from './auth-slice';
import { evictStaleConversationDocs } from './document-lru';
import {
  createInitialStandaloneSession,
  rebuildSessionArtifacts,
  sortMessagesDeterministically
} from './selectors';
import {
  buildMetaDocFromSnapshot, buildSeededHostWorkspaceForSession,
  DOC_INDEX_CONVERSATIONS_PATH, DOC_INDEX_DELETED_PATH, DOC_INDEX_META_PATH,
  LEGACY_STORAGE_AUTH_KEY, LEGACY_STORAGE_STATE_KEY, MAX_PERSISTED_SYNC_IDS,
  migrateLegacyStateBlob, readConversationDocBundle, STORAGE_AUTH_KEY,
  STORAGE_SECRETS_KEY, STORAGE_STATE_KEY, toConversationIndexEntry, writeConversationArtifactsToDocs,
  type PersistedConversationsIndexDoc, type PersistedDeletedConversationsDoc, type PersistedSyncMetaDoc
} from './storage-migration';
import { mergeMigratedSecrets, splitSensitivePersistenceData, type PersistedMobileSecrets } from './storage-secrets';
import type { MobileStoreInternals, MobileStoreSnapshot } from './types';

export { STORAGE_AUTH_KEY, LEGACY_STORAGE_AUTH_KEY, STORAGE_SECRETS_KEY, STORAGE_STATE_KEY, LEGACY_STORAGE_STATE_KEY };
export { resetMobileLocalCache } from './account-cleanup';

export function resolveHydratedCloudServerUrl(
  persistedUrl: string | undefined,
  defaultUrl: string = DEFAULT_CLOUD_SERVER_URL
): string {
  const normalizedDefault = normalizeCloudServerUrl(defaultUrl);
  if (!persistedUrl || !persistedUrl.trim()) return normalizedDefault;
  const normalizedPersisted = normalizeCloudServerUrl(persistedUrl);
  if (normalizedPersisted === PLACEHOLDER_CLOUD_SERVER_URL && normalizedDefault !== PLACEHOLDER_CLOUD_SERVER_URL) {
    return normalizedDefault;
  }
  return normalizedPersisted;
}

function applyMetaAndSecretsToPatch(
  store: MobileStoreInternals,
  meta: PersistedSyncMetaDoc | null,
  secrets: PersistedMobileSecrets | null,
  patch: Partial<MobileStoreSnapshot>
): void {
  if (meta) {
    if (typeof meta.onboardingDismissed === 'boolean') patch.onboardingDismissed = meta.onboardingDismissed;
    if (meta.themePreference) patch.themePreference = meta.themePreference;
    if (meta.themeTint) patch.themeTint = meta.themeTint;
    if (meta.fontScalePreset) patch.fontScalePreset = meta.fontScalePreset;
    if (typeof meta.compactMode === 'boolean') patch.compactMode = meta.compactMode;
    if (meta.localePreference) patch.localePreference = meta.localePreference;
    if (typeof meta.hapticsEnabled === 'boolean') patch.hapticsEnabled = meta.hapticsEnabled;
    if (meta.hapticsIntensity) {
      patch.hapticsIntensity = meta.hapticsIntensity;
      patch.hapticsEnabled = meta.hapticsIntensity !== 'off';
    } else if (typeof meta.hapticsEnabled === 'boolean') {
      patch.hapticsIntensity = meta.hapticsEnabled ? 'medium' : 'off';
    }
    if (meta.voiceEngine) patch.voiceEngine = meta.voiceEngine;
    if (meta.voiceLanguage) patch.voiceLanguage = meta.voiceLanguage;
    if (meta.voiceTriggerMode) patch.voiceTriggerMode = meta.voiceTriggerMode;
    if (meta.pushNotifications) patch.pushNotifications = meta.pushNotifications;
    if (typeof meta.anonymousDiagnosticsEnabled === 'boolean') patch.anonymousDiagnosticsEnabled = meta.anonymousDiagnosticsEnabled;
    if (typeof meta.shareCrossEngineMemory === 'boolean') patch.shareCrossEngineMemory = meta.shareCrossEngineMemory;
    if (typeof meta.allowPeerAgentCollaboration === 'boolean') {
      patch.allowPeerAgentCollaboration = meta.allowPeerAgentCollaboration;
    }
    if (meta.syncedGeneralPreferences && typeof meta.syncedGeneralPreferences === 'object') {
      patch.syncedGeneralPreferences = meta.syncedGeneralPreferences;
      if (typeof meta.syncedGeneralPreferences.shareCrossEngineMemory === 'boolean') {
        patch.shareCrossEngineMemory = meta.syncedGeneralPreferences.shareCrossEngineMemory;
      }
      if (typeof meta.syncedGeneralPreferences.allowPeerAgentCollaboration === 'boolean') {
        patch.allowPeerAgentCollaboration = meta.syncedGeneralPreferences.allowPeerAgentCollaboration;
      }
    }
    if (meta.serverUrl) {
      patch.serverUrl = resolveHydratedCloudServerUrl(meta.serverUrl, store.defaultServerUrl);
      store.cloudApi.setServerUrl(patch.serverUrl);
    }
    if (Array.isArray(meta.directModels) && meta.directModels.length > 0) patch.directModels = meta.directModels;
    if (Array.isArray(meta.lanHosts)) {
      patch.lanHosts = meta.lanHosts.map((host) => ({ ...host, token: secrets?.lanHostTokens?.[host.deviceId] ?? host.token ?? '' }));
    }
    if (Array.isArray(meta.globalSkills)) patch.globalSkills = meta.globalSkills;
    if (typeof meta.globalMemory === 'string') patch.globalMemory = meta.globalMemory;
    if (typeof meta.globalMemoryUpdatedAt === 'number') patch.globalMemoryUpdatedAt = meta.globalMemoryUpdatedAt;
    if (meta.draftsByTargetKey) patch.draftsByTargetKey = meta.draftsByTargetKey;
    if (meta.domainRevisions) patch.domainRevisions = meta.domainRevisions;
    if (typeof meta.clockOffsetMs === 'number' && Number.isFinite(meta.clockOffsetMs)) patch.clockOffsetMs = meta.clockOffsetMs;
    if (typeof meta.syncCursorSeq === 'number' && Number.isFinite(meta.syncCursorSeq)) patch.syncCursorSeq = meta.syncCursorSeq;
    if (meta.itemTimestamps && typeof meta.itemTimestamps === 'object') patch.itemTimestamps = meta.itemTimestamps;
    if (meta.lastSyncedAt) patch.lastSyncedAt = meta.lastSyncedAt;

    for (const item of meta.outboxItems ?? []) {
      if (item?.itemKind && item.itemKind !== 'provider' && item?.itemKey) store.outboxItems.set(`${item.itemKind}:${item.itemKey}`, item);
    }
    for (const ev of meta.outboxEvents ?? []) {
      if (ev?.eventId && ev?.conversationId) store.outboxEvents.push(ev);
    }
    for (const id of meta.seenSyncEventIds ?? []) { if (typeof id === 'string' && id) store.seenSyncEventIds.add(id); }
    for (const id of meta.syncedLocalMessageIds ?? []) { if (typeof id === 'string' && id) store.syncedLocalMessageIds.add(id); }
  }

  if (secrets) {
    if (secrets.directCredentials) patch.directCredentials = secrets.directCredentials;
    for (const item of secrets.pendingProviderOutboxItems ?? []) {
      if (item?.itemKind === 'provider' && item?.itemKey) store.outboxItems.set(`${item.itemKind}:${item.itemKey}`, item);
    }
    if (typeof secrets.lastAccountUserId === 'string' && secrets.lastAccountUserId) store.lastAccountUserId = secrets.lastAccountUserId;
    if (secrets.kdfSaltBase64) patch.kdfSaltBase64 = secrets.kdfSaltBase64;
    if (secrets.keyFingerprint) patch.keyFingerprint = secrets.keyFingerprint;
    if (typeof secrets.e2eePassphrase === 'string' && secrets.e2eePassphrase.length > 0) store.e2eePassphrase = secrets.e2eePassphrase;
  }
}

export async function ensureStoreConversationLoaded(
  store: MobileStoreInternals,
  conversationId: string
): Promise<void> {
  if (!conversationId || store.deletedConversationIds.has(conversationId)) return;
  const existing = store.snapshot.standaloneSessions.find((s) => s.sessionId === conversationId);
  if (!existing || existing.transcriptLoaded !== false) return;

  const startEpoch = store.authEpoch;
  const bundle = await readConversationDocBundle(store.documentStore, conversationId);
  if (store.authEpoch !== startEpoch || store.deletedConversationIds.has(conversationId)) return;
  const current = store.snapshot.standaloneSessions.find((s) => s.sessionId === conversationId);
  if (!current || current.transcriptLoaded !== false) return;

  const diskMsgs = bundle.messagesDoc?.messages ?? [];
  const msgMap = new Map<string, typeof diskMsgs[number]>();
  for (const m of diskMsgs) msgMap.set(m.id, m);
  for (const m of current.messages) msgMap.set(m.id, m);
  const mergedMessages = sortMessagesDeterministically(Array.from(msgMap.values()));

  const diskArtifacts = bundle.messagesDoc?.artifacts ?? [];
  const rebuiltArtifacts = mergedMessages.length > 0 ? rebuildSessionArtifacts(mergedMessages) : [];
  const mergedArtifacts = rebuiltArtifacts.length > 0 ? rebuiltArtifacts : diskArtifacts;

  const mergedSession: StandaloneMobileSession = {
    ...current,
    messages: mergedMessages,
    artifacts: mergedArtifacts,
    ...(bundle.messagesDoc?.diffs && !current.diffs ? { diffs: bundle.messagesDoc.diffs } : {}),
    ...(bundle.stateCard && !current.stateCard ? { stateCard: bundle.stateCard } : {}),
    ...(bundle.activePlan && !current.activePlan ? { activePlan: bundle.activePlan } : {}),
    transcriptLoaded: true,
    messageCount: mergedMessages.length
  };

  store.updateSnapshot(
    {
      standaloneSessions: store.snapshot.standaloneSessions.map((s) =>
        s.sessionId === conversationId ? mergedSession : s
      )
    },
    false
  );
}

export async function hydrateMobileStoreFromStorage(store: MobileStoreInternals): Promise<void> {
  try {
    const [v8Auth, rawSecrets, metaFromDoc, convsFromDoc, deletedFromDoc] = await Promise.all([
      Promise.resolve(store.storage.getItem(STORAGE_AUTH_KEY)),
      Promise.resolve(store.storage.getItem(STORAGE_SECRETS_KEY)),
      store.documentStore.readJson<PersistedSyncMetaDoc>(DOC_INDEX_META_PATH),
      store.documentStore.readJson<PersistedConversationsIndexDoc>(DOC_INDEX_CONVERSATIONS_PATH),
      store.documentStore.readJson<PersistedDeletedConversationsDoc>(DOC_INDEX_DELETED_PATH)
    ]);
    const legacyAuth =
      v8Auth === null ? await Promise.resolve(store.storage.getItem(LEGACY_STORAGE_AUTH_KEY)) : null;
    const rawAuth = v8Auth ?? legacyAuth;

    let meta = metaFromDoc;
    let conversationsDoc = convsFromDoc;
    let deletedDoc = deletedFromDoc;
    let secrets: PersistedMobileSecrets | null = rawSecrets
      ? (JSON.parse(rawSecrets) as PersistedMobileSecrets)
      : null;

    if (!meta) {
      const rawLegacy =
        (await store.storage.getItem(STORAGE_STATE_KEY)) ??
        (await store.storage.getItem(LEGACY_STORAGE_STATE_KEY));
      if (rawLegacy) {
        const migrated = await migrateLegacyStateBlob(store.documentStore, rawLegacy);
        meta = migrated.meta;
        conversationsDoc = migrated.conversationsDoc;
        deletedDoc = { deletedConversationIds: migrated.deletedIds };
        secrets = mergeMigratedSecrets(migrated.secrets, secrets);
        await store.storage.setItem(STORAGE_SECRETS_KEY, JSON.stringify(secrets));
        await store.storage.removeItem(STORAGE_STATE_KEY);
        await store.storage.removeItem(LEGACY_STORAGE_STATE_KEY);
      }
    }

    const patch: Partial<MobileStoreSnapshot> = {};
    applyMetaAndSecretsToPatch(store, meta, secrets, patch);

    store.deletedConversationIds.clear();
    const deletedList = deletedDoc?.deletedConversationIds ?? [];
    for (const id of deletedList) {
      if (typeof id === 'string' && id) store.deletedConversationIds.add(id);
    }
    patch.deletedConversationIds = Array.from(store.deletedConversationIds);

    if (conversationsDoc && Array.isArray(conversationsDoc.conversations) && conversationsDoc.conversations.length > 0) {
      const visibleEntries = conversationsDoc.conversations.filter(
        (c) => c?.sessionId && !store.deletedConversationIds.has(c.sessionId)
      );
      if (visibleEntries.length > 0) {
        const targetActiveId =
          conversationsDoc.activeStandaloneSessionId &&
          visibleEntries.some((c) => c.sessionId === conversationsDoc.activeStandaloneSessionId)
            ? conversationsDoc.activeStandaloneSessionId
            : visibleEntries[0]!.sessionId;

        const activeBundle = await readConversationDocBundle(store.documentStore, targetActiveId);
        const restoredSessions: StandaloneMobileSession[] = visibleEntries.map((entry) => {
          const isActive = entry.sessionId === targetActiveId;
          if (!isActive) {
            return {
              ...entry,
              messages: [],
              artifacts: [],
              transcriptLoaded: false
            };
          }
          const messages = activeBundle.messagesDoc?.messages ?? [];
          const artifacts = activeBundle.messagesDoc?.artifacts ?? rebuildSessionArtifacts(messages);
          return {
            ...entry,
            messages,
            artifacts,
            ...(activeBundle.messagesDoc?.diffs ? { diffs: activeBundle.messagesDoc.diffs } : {}),
            ...(activeBundle.stateCard ? { stateCard: activeBundle.stateCard } : {}),
            ...(activeBundle.activePlan ? { activePlan: activeBundle.activePlan } : {}),
            transcriptLoaded: true,
            messageCount: messages.length
          };
        });
        patch.standaloneSessions = restoredSessions;
        patch.activeStandaloneSessionId = targetActiveId;
        const activeRestored = restoredSessions.find((s) => s.sessionId === targetActiveId);
        if (
          activeRestored &&
          conversationsDoc.selectedNodeId &&
          conversationsDoc.selectedNodeId !== POCKET_DIRECT_NODE_ID &&
          activeRestored.boundHostId === conversationsDoc.selectedNodeId
        ) {
          patch.selectedNodeId = conversationsDoc.selectedNodeId;
          patch.hostWorkspaces = {
            [conversationsDoc.selectedNodeId]: buildSeededHostWorkspaceForSession(
              conversationsDoc.selectedNodeId,
              activeRestored
            )
          };
        }
      }
    }

    if (rawAuth) {
      const session = JSON.parse(rawAuth) as CloudAuthSession;
      if (session?.accessToken && session?.user?.userId) {
        const upgradedServerUrl = resolveHydratedCloudServerUrl(
          session.serverUrl || patch.serverUrl || store.snapshot.serverUrl,
          store.defaultServerUrl
        );
        patch.authSession = { ...session, serverUrl: upgradedServerUrl };
        patch.serverUrl = upgradedServerUrl;
        store.lastAccountUserId = session.user.userId;
        store.cloudApi.setServerUrl(upgradedServerUrl);
        if (legacyAuth) {
          await Promise.resolve(store.storage.setItem(STORAGE_AUTH_KEY, JSON.stringify(patch.authSession)));
          await Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY));
        }
        if (store.e2eePassphrase) {
          patch.e2eeUnlocked = true;
          patch.hostE2eeLockedByDeviceId = {};
        }
      }
    }

    if (patch.lanHosts) {
      patch.hostDevices = store.buildCombinedHostDevices(store.cloudRelayDevices, patch.lanHosts);
    }

    if (Object.keys(patch).length > 0) {
      store.updateSnapshot(patch, false);
    }

    if (store.snapshot.authSession) {
      void connectStoreRelayWithFreshToken(store);
      if (store.e2eePassphrase) {
        void store.flushAndPullDeltasBestEffort();
      }
    }
  } catch {
    // Keep clean default state if persisted documents are unreadable.
  } finally {
    syncMobileDiagnosticsEnabled(store.snapshot.anonymousDiagnosticsEnabled);
  }
}

async function flushStorePersistence(store: MobileStoreInternals): Promise<void> {
  const dirtyIds = Array.from(store.dirtyConversationIds);
  store.dirtyConversationIds.clear();
  const s = store.snapshot;

  const metaDoc = buildMetaDocFromSnapshot(s, {
    outboxItems: Array.from(store.outboxItems.values()),
    outboxEvents: store.outboxEvents,
    seenSyncEventIds: Array.from(store.seenSyncEventIds).slice(-MAX_PERSISTED_SYNC_IDS),
    syncedLocalMessageIds: Array.from(store.syncedLocalMessageIds).slice(-MAX_PERSISTED_SYNC_IDS)
  });

  const conversationsDoc: PersistedConversationsIndexDoc = {
    activeStandaloneSessionId: s.activeStandaloneSessionId,
    selectedNodeId: s.selectedNodeId,
    conversations: s.standaloneSessions.map(toConversationIndexEntry)
  };

  const deletedDoc: PersistedDeletedConversationsDoc = {
    deletedConversationIds: Array.from(store.deletedConversationIds)
  };

  const { lanHostTokens, pendingProviderOutboxItems } = splitSensitivePersistenceData(
    s.lanHosts,
    Array.from(store.outboxItems.values())
  );
  const secrets: PersistedMobileSecrets = {
    directCredentials: s.directCredentials,
    ...(Object.keys(lanHostTokens).length > 0 ? { lanHostTokens } : {}),
    ...(pendingProviderOutboxItems.length > 0 ? { pendingProviderOutboxItems } : {}),
    ...(store.lastAccountUserId ? { lastAccountUserId: store.lastAccountUserId } : {}),
    ...(s.kdfSaltBase64 ? { kdfSaltBase64: s.kdfSaltBase64 } : {}),
    ...(s.keyFingerprint ? { keyFingerprint: s.keyFingerprint } : {}),
    ...(store.e2eePassphrase ? { e2eePassphrase: store.e2eePassphrase } : {})
  };

  const writes: Promise<void>[] = [
    store.documentStore.writeJson(DOC_INDEX_META_PATH, metaDoc),
    store.documentStore.writeJson(DOC_INDEX_CONVERSATIONS_PATH, conversationsDoc),
    store.documentStore.writeJson(DOC_INDEX_DELETED_PATH, deletedDoc),
    Promise.resolve(store.storage.setItem(STORAGE_SECRETS_KEY, JSON.stringify(secrets))),
    s.authSession
      ? Promise.resolve(store.storage.setItem(STORAGE_AUTH_KEY, JSON.stringify(s.authSession)))
      : Promise.all([
          Promise.resolve(store.storage.removeItem(STORAGE_AUTH_KEY)),
          Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY))
        ]).then(() => undefined)
  ];

  for (const convId of dirtyIds) {
    if (store.deletedConversationIds.has(convId)) continue;
    const session = s.standaloneSessions.find((item) => item.sessionId === convId);
    if (!session || session.transcriptLoaded === false) continue;
    writes.push(writeConversationArtifactsToDocs(store.documentStore, session));
  }

  await Promise.all(writes);
  await evictStaleConversationDocs(store).catch(() => undefined);
}

export function persistMobileStoreToStorage(store: MobileStoreInternals): Promise<void> {
  const next = store.persistChain.then(() => flushStorePersistence(store));
  store.persistChain = next.catch(() => undefined);
  return next.catch(() => undefined);
}
