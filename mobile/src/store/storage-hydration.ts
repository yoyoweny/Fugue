import type { CloudAuthSession } from '@fugue/protocol';
import { syncMobileDiagnosticsEnabled } from '../core/mobile-diagnostics';
import { POCKET_DIRECT_NODE_ID, type StandaloneMobileSession } from '../core/mobile-types';
import { connectStoreRelayWithFreshToken } from './auth-slice';
import { evictStaleConversationDocs } from './document-lru';
import { createInitialStandaloneSession, rebuildSessionArtifacts, sortMessagesDeterministically } from './selectors';
import {
  applyMetaAndSecretsToPatch,
  resolveHydratedCloudServerUrl,
  safeParseStoredJson
} from './storage-hydration-patch';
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
export { resolveHydratedCloudServerUrl, safeParseStoredJson };

export async function ensureStoreConversationLoaded(
  store: MobileStoreInternals,
  conversationId: string
): Promise<void> {
  if (!conversationId || store.deletedConversationIds.has(conversationId)) return;
  const existing = store.snapshot.standaloneSessions.find((s) => s.sessionId === conversationId);
  if (!existing || existing.transcriptLoaded !== false) return;

  const startEpoch = store.authEpoch;
  await store.persistChain.catch(() => undefined);
  if (store.authEpoch !== startEpoch || store.deletedConversationIds.has(conversationId)) return;
  const stillLazy = store.snapshot.standaloneSessions.find((s) => s.sessionId === conversationId);
  if (!stillLazy || stillLazy.transcriptLoaded !== false) return;

  const bundle = await readConversationDocBundle(store.documentStore, conversationId);
  if (store.authEpoch !== startEpoch || store.deletedConversationIds.has(conversationId)) return;
  const current = store.snapshot.standaloneSessions.find((s) => s.sessionId === conversationId);
  if (!current || current.transcriptLoaded !== false) return;

  const diskMsgs = Array.isArray(bundle.messagesDoc?.messages) ? bundle.messagesDoc.messages : [];
  const msgMap = new Map<string, typeof diskMsgs[number]>();
  for (const m of diskMsgs) msgMap.set(m.id, m);
  for (const m of current.messages) msgMap.set(m.id, m);
  const mergedMessages = sortMessagesDeterministically(Array.from(msgMap.values()));

  const diskArtifacts = Array.isArray(bundle.messagesDoc?.artifacts) ? bundle.messagesDoc.artifacts : [];
  const rebuiltArtifacts = mergedMessages.length > 0 ? rebuildSessionArtifacts(mergedMessages) : [];
  const mergedArtifacts = rebuiltArtifacts.length > 0 ? rebuiltArtifacts : diskArtifacts;

  const mergedSession: StandaloneMobileSession = {
    ...current,
    messages: mergedMessages,
    artifacts: mergedArtifacts,
    ...(bundle.messagesDoc?.diffs && (!current.diffs || current.diffs.length === 0)
      ? { diffs: bundle.messagesDoc.diffs }
      : {}),
    ...(bundle.stateCard && !current.stateCard ? { stateCard: bundle.stateCard } : {}),
    ...(bundle.activePlan && !current.activePlan ? { activePlan: bundle.activePlan } : {}),
    transcriptLoaded: true,
    messageCount: mergedMessages.length
  };

  const hostId = current.boundHostId;
  const agId = current.boundAgentId ?? current.sessionId;
  const hostCache = hostId ? store.snapshot.hostWorkspaces[hostId] : undefined;
  const cachedHostMsgs = hostCache?.messagesByAgent?.[agId];
  const shouldBackfillHostMsgs = Boolean(
    hostId && hostCache && Array.isArray(cachedHostMsgs) && cachedHostMsgs.length === 0 && mergedMessages.length > 0
  );

  store.updateSnapshot(
    {
      standaloneSessions: store.snapshot.standaloneSessions.map((s) =>
        s.sessionId === conversationId ? mergedSession : s
      ),
      ...(shouldBackfillHostMsgs && hostId && hostCache
        ? {
            hostWorkspaces: {
              ...store.snapshot.hostWorkspaces,
              [hostId]: {
                ...hostCache,
                messagesByAgent: { ...hostCache.messagesByAgent, [agId]: [...mergedMessages] }
              }
            }
          }
        : {})
    },
    false
  );
}

export async function hydrateMobileStoreFromStorage(store: MobileStoreInternals): Promise<void> {
  if (store.hydrationInFlight) {
    return store.hydrationInFlight;
  }

  const startEpoch = store.authEpoch;
  const isHydrationStale = (): boolean => store.authEpoch !== startEpoch;
  let shouldConnectRelay = false;
  let shouldSyncDeltas = false;
  let flight: Promise<void> | null = null;

  flight = (async () => {
    try {
      const readStorageSafe = async (key: string): Promise<string | null> => {
        try {
          return await Promise.resolve(store.storage.getItem(key));
        } catch {
          return null;
        }
      };

      const [v8Auth, rawSecrets, metaFromDoc, convsFromDoc, deletedFromDoc] = await Promise.all([
        readStorageSafe(STORAGE_AUTH_KEY),
        readStorageSafe(STORAGE_SECRETS_KEY),
        store.documentStore.readJson<PersistedSyncMetaDoc>(DOC_INDEX_META_PATH).catch(() => null),
        store.documentStore.readJson<PersistedConversationsIndexDoc>(DOC_INDEX_CONVERSATIONS_PATH).catch(() => null),
        store.documentStore.readJson<PersistedDeletedConversationsDoc>(DOC_INDEX_DELETED_PATH).catch(() => null)
      ]);
      if (isHydrationStale()) return;

      const legacyAuth = v8Auth === null ? await readStorageSafe(LEGACY_STORAGE_AUTH_KEY) : null;
      if (isHydrationStale()) return;
      const rawAuth = v8Auth ?? legacyAuth;
      const session = safeParseStoredJson<CloudAuthSession>(rawAuth, 'authSession', store);
      const validAuthSession = session?.accessToken && session?.user?.userId ? session : null;

      let meta = metaFromDoc;
      let conversationsDoc = convsFromDoc;
      let deletedDoc = deletedFromDoc;
      let secrets = safeParseStoredJson<PersistedMobileSecrets>(rawSecrets, 'secrets', store);

      if (!meta) {
        const rawLegacy =
          (await readStorageSafe(STORAGE_STATE_KEY)) ??
          (await readStorageSafe(LEGACY_STORAGE_STATE_KEY));
        if (isHydrationStale()) return;
        if (rawLegacy) {
          try {
            const migrated = await migrateLegacyStateBlob(store.documentStore, rawLegacy, isHydrationStale);
            if (isHydrationStale()) return;
            meta = migrated.meta;
            conversationsDoc = migrated.conversationsDoc;
            deletedDoc = { deletedConversationIds: migrated.deletedIds };
            secrets = mergeMigratedSecrets(migrated.secrets, secrets);
            if (!validAuthSession) {
              delete secrets.e2eePassphrase;
              delete secrets.kdfSaltBase64;
              delete secrets.keyFingerprint;
            }
            await Promise.resolve(store.storage.setItem(STORAGE_SECRETS_KEY, JSON.stringify(secrets))).catch(() => undefined);
            if (isHydrationStale()) return;
            await Promise.resolve(store.storage.removeItem(STORAGE_STATE_KEY)).catch(() => undefined);
            await Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_STATE_KEY)).catch(() => undefined);
            if (isHydrationStale()) return;
          } catch (err) {
            if (isHydrationStale()) return;
            store.recordLog(
              'sync',
              'warn',
              'Skipped corrupted legacy state during hydration',
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      }

      const deletedIdsSet = new Set<string>();
      const deletedList = Array.isArray(deletedDoc?.deletedConversationIds) ? deletedDoc.deletedConversationIds : [];
      for (const id of deletedList) {
        if (typeof id === 'string' && id) deletedIdsSet.add(id);
      }

      let targetActiveId: string | null = null;
      let visibleEntries: PersistedConversationsIndexDoc['conversations'] = [];
      let activeBundle: Awaited<ReturnType<typeof readConversationDocBundle>> | null = null;
      if (conversationsDoc && Array.isArray(conversationsDoc.conversations) && conversationsDoc.conversations.length > 0) {
        visibleEntries = conversationsDoc.conversations.filter(
          (c) => c?.sessionId && !deletedIdsSet.has(c.sessionId)
        );
        if (visibleEntries.length > 0) {
          targetActiveId =
            conversationsDoc.activeStandaloneSessionId &&
            visibleEntries.some((c) => c.sessionId === conversationsDoc.activeStandaloneSessionId)
              ? conversationsDoc.activeStandaloneSessionId
              : visibleEntries[0]!.sessionId;
          activeBundle = await readConversationDocBundle(store.documentStore, targetActiveId);
          if (isHydrationStale()) return;
        }
      }

      const prePatchedServerUrl =
        meta?.serverUrl ? resolveHydratedCloudServerUrl(meta.serverUrl, store.defaultServerUrl) : store.snapshot.serverUrl;
      const upgradedServerUrl = validAuthSession
        ? resolveHydratedCloudServerUrl(validAuthSession.serverUrl || prePatchedServerUrl, store.defaultServerUrl)
        : undefined;
      const normalizedHydratedAuth = validAuthSession && upgradedServerUrl
        ? { ...validAuthSession, serverUrl: upgradedServerUrl }
        : undefined;

      if (normalizedHydratedAuth && legacyAuth) {
        await Promise.resolve(store.storage.setItem(STORAGE_AUTH_KEY, JSON.stringify(normalizedHydratedAuth))).catch(() => undefined);
        if (isHydrationStale()) return;
        await Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY)).catch(() => undefined);
        if (isHydrationStale()) return;
      }

      const allowE2eeRestore = Boolean(normalizedHydratedAuth && upgradedServerUrl);
      if (isHydrationStale()) return;
      const patch: Partial<MobileStoreSnapshot> = {};
      applyMetaAndSecretsToPatch(store, meta, secrets, patch, { allowE2eeRestore });

      store.deletedConversationIds.clear();
      for (const id of deletedIdsSet) store.deletedConversationIds.add(id);
      patch.deletedConversationIds = Array.from(deletedIdsSet);

      if (visibleEntries.length > 0 && targetActiveId && activeBundle) {
        const restoredSessions: StandaloneMobileSession[] = visibleEntries.map((entry) => {
          const isActive = entry.sessionId === targetActiveId;
          if (!isActive) {
            return { ...entry, messages: [], artifacts: [], transcriptLoaded: false };
          }
          const messages = Array.isArray(activeBundle.messagesDoc?.messages) ? activeBundle.messagesDoc.messages : [];
          const artifacts = Array.isArray(activeBundle.messagesDoc?.artifacts)
            ? activeBundle.messagesDoc.artifacts
            : rebuildSessionArtifacts(messages);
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
          conversationsDoc?.selectedNodeId &&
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

      if (normalizedHydratedAuth && upgradedServerUrl) {
        patch.authSession = normalizedHydratedAuth;
        patch.serverUrl = upgradedServerUrl;
        store.lastAccountUserId = normalizedHydratedAuth.user.userId;
        store.cloudApi.setServerUrl(upgradedServerUrl);
        if (store.e2eePassphrase) {
          patch.e2eeUnlocked = true;
          patch.hostE2eeLockedByDeviceId = {};
        }
      } else {
        store.e2eePassphrase = undefined;
      }

      if (patch.lanHosts) {
        patch.hostDevices = store.buildCombinedHostDevices(store.cloudRelayDevices, patch.lanHosts);
      }

      if (Object.keys(patch).length > 0) {
        store.updateSnapshot(patch, false);
      }

      shouldConnectRelay = Boolean(store.snapshot.authSession);
      shouldSyncDeltas = Boolean(store.snapshot.authSession && store.e2eePassphrase);
    } catch {
      // Keep clean default state if storage adapter unexpectedly throws.
    } finally {
      if (flight && store.hydrationInFlight === flight) {
        store.hydrationInFlight = null;
      }
      syncMobileDiagnosticsEnabled(store.snapshot.anonymousDiagnosticsEnabled);
    }
  })();

  store.hydrationInFlight = flight;
  await flight;
  if (!isHydrationStale() && shouldConnectRelay) {
    void connectStoreRelayWithFreshToken(store);
    if (shouldSyncDeltas) {
      void store.flushAndPullDeltasBestEffort();
    }
  }
}

async function flushStorePersistence(store: MobileStoreInternals): Promise<void> {
  if (store.hydrationInFlight) {
    await store.hydrationInFlight.catch(() => undefined);
  }
  const startEpoch = store.authEpoch;
  const dirtyEntries = Array.from(store.dirtyConversationIds).map((convId) => ({
    convId,
    version: store.conversationVersions.get(convId) ?? 0
  }));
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
    ...(s.e2eeUnlocked && store.e2eePassphrase ? { e2eePassphrase: store.e2eePassphrase } : {})
  };

  const writes: Promise<void>[] = [
    store.documentStore.writeJson(DOC_INDEX_META_PATH, metaDoc),
    store.documentStore.writeJson(DOC_INDEX_CONVERSATIONS_PATH, conversationsDoc),
    store.documentStore.writeJson(DOC_INDEX_DELETED_PATH, deletedDoc),
    Promise.resolve(store.storage.setItem(STORAGE_SECRETS_KEY, JSON.stringify(secrets))),
    s.authSession
      ? Promise.all([
          Promise.resolve(store.storage.setItem(STORAGE_AUTH_KEY, JSON.stringify(s.authSession))),
          Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY)),
          Promise.resolve(store.storage.removeItem(STORAGE_STATE_KEY)),
          Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_STATE_KEY))
        ]).then(() => undefined)
      : Promise.all([
          Promise.resolve(store.storage.removeItem(STORAGE_AUTH_KEY)),
          Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY)),
          Promise.resolve(store.storage.removeItem(STORAGE_STATE_KEY)),
          Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_STATE_KEY))
        ]).then(() => undefined)
  ];

  const convWrites: Promise<void>[] = [];
  for (const { convId, version } of dirtyEntries) {
    if (store.deletedConversationIds.has(convId)) {
      store.dirtyConversationIds.delete(convId);
      continue;
    }
    const session = s.standaloneSessions.find((item) => item.sessionId === convId);
    if (!session || session.transcriptLoaded === false) continue;
    convWrites.push(
      writeConversationArtifactsToDocs(store.documentStore, session).then(() => {
        if (store.authEpoch === startEpoch && (store.conversationVersions.get(convId) ?? 0) === version) {
          store.dirtyConversationIds.delete(convId);
        }
      })
    );
  }

  await Promise.allSettled([...writes, ...convWrites]);
  if (store.authEpoch === startEpoch) {
    await evictStaleConversationDocs(store).catch(() => undefined);
  }
}

export function persistMobileStoreToStorage(store: MobileStoreInternals): Promise<void> {
  const next = store.persistChain.then(() => flushStorePersistence(store));
  store.persistChain = next.catch(() => undefined);
  return next.catch(() => undefined);
}
