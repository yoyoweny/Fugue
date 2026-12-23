import { BUILTIN_DIRECT_MODELS } from '../core/direct';
import { POCKET_DIRECT_NODE_ID } from '../core/mobile-types';
import { cancelAllRemoteDeltas } from './remote-delta-batcher';
import { createInitialStandaloneSession } from './selectors';
import {
  LEGACY_STORAGE_AUTH_KEY,
  splitSensitivePersistenceData,
  STORAGE_AUTH_KEY,
  STORAGE_SECRETS_KEY,
  type PersistedMobileSecrets
} from './storage-secrets';
import type { MobileStoreInternals, MobileStoreSnapshot } from './types';

/** Clears all per-account in-memory maps/sets/queues and aborts in-flight Pocket Direct streams. */
export function wipeStoreAccountStateInMemory(
  store: MobileStoreInternals,
  options: { mode: 'logout' | 'account_switch' }
): Partial<MobileStoreSnapshot> {
  if (store.activeDirectAbortController) {
    store.activeDirectAbortController.abort();
    store.activeDirectAbortController = null;
  }
  store.authEpoch += 1;
  store.e2eePassphrase = undefined;
  store.derivedKeyCache.clear();
  store.cloudRelayDevices = [];
  store.outboxItems.clear();
  store.outboxEvents.length = 0;
  store.seenSyncEventIds.clear();
  store.syncedLocalMessageIds.clear();
  store.deletedConversationIds.clear();
  store.dirtyConversationIds.clear();

  const freshSession = {
    ...createInitialStandaloneSession(store.nowFn()),
    transcriptLoaded: true,
    messageCount: 0
  };
  store.dirtyConversationIds.add(freshSession.sessionId);

  const nextHosts = store.buildCombinedHostDevices([], store.snapshot.lanHosts);
  const nextSelected = store.isLanNode(store.snapshot.selectedNodeId)
    ? store.snapshot.selectedNodeId
    : POCKET_DIRECT_NODE_ID;

  return {
    standaloneSessions: [freshSession],
    activeStandaloneSessionId: freshSession.sessionId,
    activeDirectStreaming: false,
    hostWorkspaces: {},
    directCredentials: {},
    directModels: [...BUILTIN_DIRECT_MODELS],
    diagnosticLogs: [],
    syncInFlight: false,
    globalSkills: [],
    globalMemory: '',
    globalMemoryUpdatedAt: 0,
    draftsByTargetKey: {},
    queuedPromptsByTarget: {},
    unreadCountByTarget: {},
    remoteGeneratingBySessionId: {},
    domainRevisions: {},
    accountDevices: [],
    hostE2eeLockedByDeviceId: {},
    e2eeUnlocked: false,
    kdfSaltBase64: undefined,
    keyFingerprint: undefined,
    syncCursorSeq: 0,
    itemTimestamps: {},
    deletedConversationIds: [],
    pendingOutboxCount: 0,
    lastSyncedAt: undefined,
    shareCrossEngineMemory: true,
    allowPeerAgentCollaboration: true,
    syncedGeneralPreferences: {},
    hostDevices: nextHosts,
    selectedNodeId: nextSelected,
    ...(options.mode === 'logout'
      ? {
          authSession: null,
          relayState: 'disconnected' as const
        }
      : {})
  };
}

/**
 * Serializes disk cleanup onto `store.persistChain` so any pre-wipe in-flight writes settle
 * before clearing documents, removing v0.7/v0.8 auth keys, and zeroing secrets.
 */
export function enqueueAtomicAccountDiskWipe(
  store: MobileStoreInternals,
  options?: { preserveLastAccountUserId?: string }
): Promise<void> {
  const { lanHostTokens } = splitSensitivePersistenceData(store.snapshot.lanHosts, []);
  const cleanSecrets: PersistedMobileSecrets = {
    ...(Object.keys(lanHostTokens).length > 0 ? { lanHostTokens } : {}),
    ...(options?.preserveLastAccountUserId
      ? { lastAccountUserId: options.preserveLastAccountUserId }
      : {})
  };

  const run = async (): Promise<void> => {
    await store.documentStore.clearAll().catch(() => undefined);
    await Promise.allSettled([
      Promise.resolve(store.storage.removeItem(STORAGE_AUTH_KEY)),
      Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY)),
      Promise.resolve(store.storage.setItem(STORAGE_SECRETS_KEY, JSON.stringify(cleanSecrets)))
    ]);
  };

  const chained = store.persistChain.then(run, run);
  store.persistChain = chained;
  return chained;
}

export async function resetMobileLocalCache(store: MobileStoreInternals): Promise<void> {
  cancelAllRemoteDeltas(store);
  const now = store.nowFn();
  const freshSession = createInitialStandaloneSession(now);
  store.outboxItems.clear();
  store.outboxEvents.length = 0;
  store.seenSyncEventIds.clear();
  store.syncedLocalMessageIds.clear();
  // Preserve deletedConversationIds tombstones across cache reset so sequential delta re-pull never resurrects deleted chats.
  const preservedDeleted = Array.from(store.deletedConversationIds);
  store.dirtyConversationIds.clear();
  store.dirtyConversationIds.add(freshSession.sessionId);
  const runClear = async () => {
    await store.documentStore.clearAll().catch(() => undefined);
  };
  const chained = store.persistChain.then(runClear, runClear);
  store.persistChain = chained;
  await chained;
  store.updateSnapshot({
    hostWorkspaces: {},
    standaloneSessions: [{ ...freshSession, transcriptLoaded: true, messageCount: 0 }],
    activeStandaloneSessionId: freshSession.sessionId,
    deletedConversationIds: preservedDeleted,
    itemTimestamps: {},
    queuedPromptsByTarget: {},
    draftsByTargetKey: {},
    unreadCountByTarget: {},
    remoteGeneratingBySessionId: {},
    diagnosticLogs: [],
    syncCursorSeq: 0,
    pendingOutboxCount: 0,
    lastUiError: undefined,
    lastBannerError: undefined
  });
}
