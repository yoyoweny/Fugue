import { E2eeCryptoError, encryptE2eeEnvelope } from '@fugue/client-core';
import type {
  CloudRelayFrame,
  CloudSyncDomain,
  CloudSyncEventPushInput,
  CloudSyncItemPushInput
} from '@fugue/protocol';
import { trackSyncUnlocked } from '../core/mobile-diagnostics';
import { MOBILE_CLOUD_SYNC_DOMAINS, POCKET_DIRECT_NODE_ID } from '../core/mobile-types';
import { runWithFreshCloudToken } from './auth-slice';
import {
  applyDecryptedConversationEventToStore,
  applyDecryptedLwwItemToStore
} from './sync-apply';
import {
  buildStoreConversationMetaPayload,
  calibrateStoreClockWithServer,
  createSyncSessionGuard,
  decryptAndHydrateDeltaBatch,
  enqueuePreLoginStateIntoOutbox,
  enqueueStoreConversationEvent,
  getOrDeriveStoreKeyMaterial,
  isDeltaEndpointUnsupportedError,
  pruneDeletedOutboxEntries,
  recordStoreLocalLwwAndEnqueue
} from './sync-outbox-helpers';
import type { MobileStoreInternals } from './types';

export {
  buildStoreConversationMetaPayload,
  calibrateStoreClockWithServer,
  enqueueStoreConversationEvent,
  getOrDeriveStoreKeyMaterial,
  recordStoreLocalLwwAndEnqueue
};

export async function pushStoreOutboxDeltas(store: MobileStoreInternals): Promise<void> {
  if (store.deltaPushInFlight) return store.deltaPushInFlight;
  const auth = store.snapshot.authSession;
  const passphrase = store.e2eePassphrase;
  if (!auth || !passphrase) return;
  if (store.outboxItems.size === 0 && store.outboxEvents.length === 0) return;
  const isSyncActive = createSyncSessionGuard(store);

  store.deltaPushInFlight = (async () => {
    try {
      while (store.outboxItems.size > 0 || store.outboxEvents.length > 0) {
        if (!isSyncActive()) return;
        const currentAuth = store.snapshot.authSession;
        const currentPass = store.e2eePassphrase;
        if (!currentAuth || !currentPass) break;
        const keyMaterial = await getOrDeriveStoreKeyMaterial(
          store,
          currentPass,
          store.snapshot.kdfSaltBase64
        );
        if (!isSyncActive()) return;
        const { batchItems, batchEvents } = pruneDeletedOutboxEntries(store);
        if (batchItems.length === 0 && batchEvents.length === 0) {
          store.updateSnapshot({ pendingOutboxCount: store.computeOutboxCount() }, false);
          break;
        }

        const encryptedItems: CloudSyncItemPushInput[] = [];
        for (const [, intent] of batchItems) {
          const envelope = await encryptE2eeEnvelope(intent.payload, {
            passphrase: currentPass,
            deviceId: intent.deviceId,
            kdfSaltBase64: keyMaterial.kdfSaltBase64,
            cachedKey: keyMaterial,
            revision: 1,
            now: intent.calibratedTsMs
          });
          if (!isSyncActive()) return;
          encryptedItems.push({
            itemKind: intent.itemKind,
            itemKey: intent.itemKey,
            calibratedTsMs: intent.calibratedTsMs,
            deviceId: intent.deviceId,
            ...(intent.deleted ? { deleted: true } : {}),
            envelope
          });
        }

        const encryptedEvents: CloudSyncEventPushInput[] = [];
        for (const ev of batchEvents) {
          const envelope = await encryptE2eeEnvelope(ev.payload, {
            passphrase: currentPass,
            deviceId: ev.deviceId,
            kdfSaltBase64: keyMaterial.kdfSaltBase64,
            cachedKey: keyMaterial,
            revision: 1,
            now: ev.calibratedTsMs
          });
          if (!isSyncActive()) return;
          encryptedEvents.push({
            eventId: ev.eventId,
            conversationId: ev.conversationId,
            eventType: ev.eventType,
            calibratedTsMs: ev.calibratedTsMs,
            deviceId: ev.deviceId,
            envelope
          });
        }

        const res = await runWithFreshCloudToken(store, (accessToken) =>
          store.cloudApi.pushDelta(accessToken, {
            deviceId: store.snapshot.deviceId,
            clientSentAtMs: store.calibratedNowMs(),
            ...(encryptedItems.length > 0 ? { items: encryptedItems } : {}),
            ...(encryptedEvents.length > 0 ? { events: encryptedEvents } : {})
          })
        );
        if (!isSyncActive()) return;

        store.applyServerTimeSample(res.serverTimeMs);

        for (const [compositeKey, pushedIntent] of batchItems) {
          if (store.outboxItems.get(compositeKey) === pushedIntent) {
            store.outboxItems.delete(compositeKey);
          }
        }
        const pushedEventIds = new Set(batchEvents.map((e) => e.eventId));
        for (let i = store.outboxEvents.length - 1; i >= 0; i -= 1) {
          const ev = store.outboxEvents[i];
          if (ev && pushedEventIds.has(ev.eventId)) store.outboxEvents.splice(i, 1);
        }

        store.updateSnapshot({
          kdfSaltBase64: keyMaterial.kdfSaltBase64,
          keyFingerprint: keyMaterial.keyFingerprint,
          pendingOutboxCount: store.computeOutboxCount(),
          lastSyncedAt: store.calibratedNowMs()
        });
      }
    } finally {
      store.deltaPushInFlight = null;
    }
  })();

  return store.deltaPushInFlight;
}

export async function pullStoreRemoteDeltas(store: MobileStoreInternals): Promise<{
  latestSeq: number;
  appliedItems: number;
  appliedEvents: number;
  canonicalSaltBase64?: string;
  canonicalFingerprint?: string;
}> {
  const auth = store.snapshot.authSession;
  const passphrase = store.e2eePassphrase;
  if (!auth || !passphrase) {
    throw new Error('Cloud session and unlocked E2EE passphrase are required to pull deltas.');
  }

  let cursor = store.snapshot.syncCursorSeq;
  let totalItems = 0;
  let totalEvents = 0;
  let canonicalSaltBase64 = store.snapshot.kdfSaltBase64;
  let canonicalFingerprint = store.snapshot.keyFingerprint;
  const isSyncActive = createSyncSessionGuard(store);
  const result = () => ({ latestSeq: cursor, appliedItems: totalItems, appliedEvents: totalEvents, canonicalSaltBase64, canonicalFingerprint });

  while (true) {
    const page = await runWithFreshCloudToken(store, (accessToken) =>
      store.cloudApi.pullDelta(accessToken, cursor, 200)
    );
    if (!isSyncActive()) return result();
    store.applyServerTimeSample(page.serverTimeMs);

    const pageItems = page.items ?? [];
    const pageEvents = page.events ?? [];
    const batch = await decryptAndHydrateDeltaBatch(
      store,
      passphrase,
      pageItems,
      pageEvents,
      isSyncActive
    );
    if (!batch) return result();
    if (!canonicalSaltBase64 && batch.canonicalSaltBase64) {
      canonicalSaltBase64 = batch.canonicalSaltBase64;
      canonicalFingerprint = batch.canonicalFingerprint;
    }

    for (const entry of batch.decryptedItems) {
      applyDecryptedLwwItemToStore(store, entry.record, entry.payload);
      totalItems += 1;
    }
    for (const entry of batch.decryptedEvents) {
      applyDecryptedConversationEventToStore(store, entry.record, entry.payload);
      totalEvents += 1;
    }

    cursor = Math.max(cursor, page.latestSeq);
    store.updateSnapshot({ syncCursorSeq: cursor }, false);

    if (!page.hasMore || (pageItems.length === 0 && pageEvents.length === 0)) break;
  }

  store.updateSnapshot({
    syncCursorSeq: cursor,
    ...(canonicalSaltBase64 ? { kdfSaltBase64: canonicalSaltBase64 } : {}),
    ...(canonicalFingerprint ? { keyFingerprint: canonicalFingerprint } : {}),
    lastSyncedAt: store.calibratedNowMs()
  });

  return result();
}

export async function ingestStoreSyncDeltaFrame(
  store: MobileStoreInternals,
  frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>
): Promise<void> {
  store.applyServerTimeSample(frame.serverTimeMs);
  const passphrase = store.e2eePassphrase;
  if (!passphrase) return;
  const isSyncActive = createSyncSessionGuard(store);

  const batch = await decryptAndHydrateDeltaBatch(
    store,
    passphrase,
    frame.items ?? [],
    frame.events ?? [],
    isSyncActive
  );
  if (!batch) return;

  for (const entry of batch.decryptedItems) {
    applyDecryptedLwwItemToStore(store, entry.record, entry.payload);
  }
  for (const entry of batch.decryptedEvents) {
    applyDecryptedConversationEventToStore(store, entry.record, entry.payload);
  }

  store.updateSnapshot({
    syncCursorSeq: Math.max(store.snapshot.syncCursorSeq, frame.latestSeq),
    lastSyncedAt: store.calibratedNowMs()
  });
}

export async function flushAndPullStoreDeltasBestEffort(store: MobileStoreInternals): Promise<void> {
  if (!store.snapshot.authSession || !store.e2eePassphrase) return;
  try {
    await pullStoreRemoteDeltas(store);
    await pushStoreOutboxDeltas(store);
  } catch (err) {
    if (isDeltaEndpointUnsupportedError(err)) {
      await store.syncAllDomains().catch(() => undefined);
    }
  }
}

function triggerPostUnlockRefreshAndFlush(store: MobileStoreInternals): void {
  const nodeId = store.snapshot.selectedNodeId;
  if (nodeId !== POCKET_DIRECT_NODE_ID && store.isHostReachable(nodeId)) {
    void store.refreshHostWorkspace(nodeId, { silent: true }).catch(() => undefined);
  }
  void store.flushAndPullDeltasBestEffort().catch(() => undefined);
}

export async function unlockStoreE2eeAndSync(
  store: MobileStoreInternals,
  passphrase: string
): Promise<{ keyFingerprint: string; syncedDomains: CloudSyncDomain[] }> {
  if (!store.snapshot.authSession) {
    store.raiseUiError('ERR_AUTH_FAILED');
    throw new Error('Sign in to your Fugue account before unlocking E2EE sync.');
  }

  const unlockEpoch = store.authEpoch;
  const unlockUserId = store.snapshot.authSession.user.userId;
  store.derivedKeyCache.clear();
  const unlockStartedAt = store.nowFn();

  try {
    if (!passphrase || passphrase.length === 0) {
      throw new E2eeCryptoError('EMPTY_PASSPHRASE', 'Sync master passphrase cannot be empty');
    }
    store.e2eePassphrase = passphrase;
    const isUnlockActive = createSyncSessionGuard(store);

    await calibrateStoreClockWithServer(store).catch(() => undefined);
    if (!isUnlockActive()) return { keyFingerprint: '', syncedDomains: [] };

    let usedDeltaPipeline = false;
    try {
      store.updateSnapshot({ syncInFlight: true }, false);
      const pulled = await pullStoreRemoteDeltas(store);
      if (!isUnlockActive()) return { keyFingerprint: '', syncedDomains: [] };
      usedDeltaPipeline = true;

      const activeSalt = pulled.canonicalSaltBase64 ?? store.snapshot.kdfSaltBase64;
      const activeKeyMat = await getOrDeriveStoreKeyMaterial(store, passphrase, activeSalt);
      if (!isUnlockActive()) return { keyFingerprint: '', syncedDomains: [] };
      store.updateSnapshot(
        { kdfSaltBase64: activeKeyMat.kdfSaltBase64, keyFingerprint: activeKeyMat.keyFingerprint },
        false
      );

      await enqueuePreLoginStateIntoOutbox(store);
      await pushStoreOutboxDeltas(store);
      if (!isUnlockActive()) return { keyFingerprint: '', syncedDomains: [] };

      store.recordLog('sync', 'info', `Unlocked E2EE v0.8 delta sync (seq=${store.snapshot.syncCursorSeq})`);
      store.updateSnapshot({
        e2eeUnlocked: true,
        hostE2eeLockedByDeviceId: {},
        kdfSaltBase64: activeKeyMat.kdfSaltBase64,
        keyFingerprint: activeKeyMat.keyFingerprint,
        lastSyncedAt: store.calibratedNowMs(),
        syncInFlight: false,
        lastUiError: undefined,
        lastBannerError: undefined
      });
      store.relayClient.sendHelloIfConnected();
      triggerPostUnlockRefreshAndFlush(store);
      trackSyncUnlocked('delta', store.nowFn() - unlockStartedAt);

      return { keyFingerprint: activeKeyMat.keyFingerprint, syncedDomains: [...MOBILE_CLOUD_SYNC_DOMAINS] };
    } catch (deltaErr) {
      if (!isUnlockActive()) return { keyFingerprint: '', syncedDomains: [] };
      if (deltaErr instanceof E2eeCryptoError || usedDeltaPipeline || !isDeltaEndpointUnsupportedError(deltaErr)) {
        throw deltaErr;
      }
      store.outboxItems.clear();
      store.outboxEvents.length = 0;
      const fallbackMat = await getOrDeriveStoreKeyMaterial(store, passphrase, store.snapshot.kdfSaltBase64);
      const syncedDomains = await store.syncAllDomains(
        fallbackMat.kdfSaltBase64,
        fallbackMat.keyFingerprint
      );
      if (!isUnlockActive()) return { keyFingerprint: '', syncedDomains: [] };
      store.updateSnapshot({ hostE2eeLockedByDeviceId: {} });
      store.relayClient.sendHelloIfConnected();
      triggerPostUnlockRefreshAndFlush(store);
      trackSyncUnlocked('legacy', store.nowFn() - unlockStartedAt);
      return {
        keyFingerprint: store.snapshot.keyFingerprint ?? fallbackMat.keyFingerprint,
        syncedDomains
      };
    }
  } catch (err) {
    if (store.authEpoch !== unlockEpoch || store.snapshot.authSession?.user?.userId !== unlockUserId) {
      return { keyFingerprint: '', syncedDomains: [] };
    }
    store.e2eePassphrase = undefined;
    store.derivedKeyCache.clear();
    const code = store.classifyErrorCode(err, 'ERR_E2EE_PASSPHRASE');
    store.updateSnapshot({ e2eeUnlocked: false, syncInFlight: false });
    store.raiseUiError(code);
    throw err;
  }
}
