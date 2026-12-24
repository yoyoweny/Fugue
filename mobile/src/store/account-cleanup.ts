import { BUILTIN_DIRECT_MODELS } from '../core/direct';
import { POCKET_DIRECT_NODE_ID } from '../core/mobile-types';
import { resetInFlightRefreshesForDisconnect } from './host-refresh-guard';
import { clearAllHostRetryBindings } from './host-retry-registry';
import { clearAllRetractedQueueAssets } from './prompt-queue';
import { cancelAllRemoteDeltas } from './remote-delta-batcher';
import { createInitialStandaloneSession } from './selectors';
import {
  LEGACY_STORAGE_AUTH_KEY,
  LEGACY_STORAGE_STATE_KEY,
  splitSensitivePersistenceData,
  STORAGE_AUTH_KEY,
  STORAGE_SECRETS_KEY,
  STORAGE_STATE_KEY,
  type PersistedMobileSecrets
} from './storage-secrets';
import type { MobileStoreInternals, MobileStoreSnapshot } from './types';

/** Clears all per-account in-memory maps/sets/queues and aborts in-flight Pocket Direct streams. */
export function wipeStoreAccountStateInMemory(
  store: MobileStoreInternals,
  options: { mode: 'logout' | 'account_switch' }
): Partial<MobileStoreSnapshot> {
  cancelAllRemoteDeltas(store);
  resetInFlightRefreshesForDisconnect(store);
  clearAllHostRetryBindings(store);
  clearAllRetractedQueueAssets(store);
  if (store.activeDirectAbortController) {
    store.activeDirectAbortController.abort();
    store.activeDirectAbortController = null;
  }
  store.authEpoch += 1;
  store.e2eePassphrase = undefined;
  store.deltaPushInFlight = null;
  store.derivedKeyCache.clear();
  store.cloudRelayDevices = [];
  store.outboxItems.clear();
  store.outboxEvents.length = 0;
  store.seenSyncEventIds.clear();
  store.syncedLocalMessageIds.clear();
  store.deletedConversationIds.clear();
  store.dirtyConversationIds.clear();
  store.conversationVersions.clear();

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
    lastUiError: undefined,
    lastBannerError: undefined,
    relayError: undefined,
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
    if (store.hydrationInFlight) {
      await store.hydrationInFlight.catch(() => undefined);
    }
    await store.documentStore.clearAll().catch(() => undefined);
    await Promise.allSettled([
      Promise.resolve(store.storage.removeItem(STORAGE_AUTH_KEY)),
      Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY)),
      Promise.resolve(store.storage.removeItem(STORAGE_STATE_KEY)),
      Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_STATE_KEY)),
      Promise.resolve(store.storage.setItem(STORAGE_SECRETS_KEY, JSON.stringify(cleanSecrets)))
    ]);
  };

  const chained = store.persistChain.then(run, run);
  store.persistChain = chained;
  return chained;
}

function readUserIdFromRawJson(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as { lastAccountUserId?: unknown; user?: { userId?: unknown } };
    if (typeof parsed.lastAccountUserId === 'string' && parsed.lastAccountUserId) return parsed.lastAccountUserId;
    if (typeof parsed.user?.userId === 'string' && parsed.user.userId) return parsed.user.userId;
  } catch {
    // Ignore malformed legacy storage JSON.
  }
  return undefined;
}

/**
 * Queued before persisting a newly signed-in session when RAM had no prior userId:
 * awaits any in-flight hydration and wipes disk/legacy keys if an older account owned storage.
 */
export function enqueuePreSessionDiskOwnershipGuard(
  store: MobileStoreInternals,
  newUserId: string
): Promise<void> {
  const { lanHostTokens } = splitSensitivePersistenceData(store.snapshot.lanHosts, []);
  const run = async (): Promise<void> => {
    if (store.hydrationInFlight) {
      await store.hydrationInFlight.catch(() => undefined);
    }
    if (store.snapshot.authSession?.user?.userId !== newUserId) return;
    const readSafe = (key: string): Promise<string | null> =>
      Promise.resolve(store.storage.getItem(key)).catch(() => null);
    const [rawSecrets, rawAuth, rawLegacyAuth] = await Promise.all([
      readSafe(STORAGE_SECRETS_KEY),
      readSafe(STORAGE_AUTH_KEY),
      readSafe(LEGACY_STORAGE_AUTH_KEY)
    ]);
    if (store.snapshot.authSession?.user?.userId !== newUserId) return;
    const diskOwner =
      readUserIdFromRawJson(rawSecrets) ??
      readUserIdFromRawJson(rawAuth) ??
      readUserIdFromRawJson(rawLegacyAuth);
    if (!diskOwner || diskOwner === newUserId) return;

    const cleanSecrets: PersistedMobileSecrets = {
      ...(Object.keys(lanHostTokens).length > 0 ? { lanHostTokens } : {}),
      lastAccountUserId: newUserId
    };
    await store.documentStore.clearAll().catch(() => undefined);
    await Promise.allSettled([
      Promise.resolve(store.storage.removeItem(STORAGE_AUTH_KEY)),
      Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_AUTH_KEY)),
      Promise.resolve(store.storage.removeItem(STORAGE_STATE_KEY)),
      Promise.resolve(store.storage.removeItem(LEGACY_STORAGE_STATE_KEY)),
      Promise.resolve(store.storage.setItem(STORAGE_SECRETS_KEY, JSON.stringify(cleanSecrets)))
    ]);
  };
  const chained = store.persistChain.then(run, run);
  store.persistChain = chained;
  return chained;
}

export async function resetMobileLocalCache(store: MobileStoreInternals): Promise<void> {
  const startEpoch = store.authEpoch;
  cancelAllRemoteDeltas(store);
  clearAllHostRetryBindings(store);
  clearAllRetractedQueueAssets(store);
  const now = store.nowFn();
  const freshSession = createInitialStandaloneSession(now);
  store.outboxItems.clear();
  store.outboxEvents.length = 0;
  store.seenSyncEventIds.clear();
  store.syncedLocalMessageIds.clear();
  // Preserve deletedConversationIds tombstones across cache reset so sequential delta re-pull never resurrects deleted chats.
  const preservedDeleted = Array.from(store.deletedConversationIds);
  store.dirtyConversationIds.clear();
  store.conversationVersions.clear();
  store.dirtyConversationIds.add(freshSession.sessionId);
  const runClear = async () => {
    await store.documentStore.clearAll().catch(() => undefined);
  };
  const chained = store.persistChain.then(runClear, runClear);
  store.persistChain = chained;
  await chained;
  if (store.authEpoch !== startEpoch) return;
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
