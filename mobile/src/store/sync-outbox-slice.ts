import { E2eeCryptoError, type DerivedE2eeKeyMaterial } from '@fugue/client-core';
import type { CloudRelayFrame, CloudSyncDomain } from '@fugue/protocol';
import { trackSyncUnlocked } from '../core/mobile-diagnostics';
import { MOBILE_CLOUD_SYNC_DOMAINS, POCKET_DIRECT_NODE_ID } from '../core/mobile-types';
import { runWithFreshCloudToken } from './auth-slice';
import { applyDecryptedConversationEventToStore, applyDecryptedLwwItemToStore } from './sync-apply';
import {
  buildStoreConversationMetaPayload, calibrateStoreClockWithServer, createSyncSessionGuard,
  decryptAndHydrateDeltaBatch, enqueuePreLoginStateIntoOutbox, enqueueStoreConversationEvent,
  getOrDeriveStoreKeyMaterial, isDeltaEndpointUnsupportedError, recordStoreLocalLwwAndEnqueue,
  verifyZeroDeltaUnlockPassphrase
} from './sync-outbox-helpers';
import { runBatchedOutboxPush } from './sync-outbox-push';
import type { MobileStoreInternals, UnlockCredentialOverride } from './types';

export { buildStoreConversationMetaPayload, calibrateStoreClockWithServer, enqueueStoreConversationEvent, getOrDeriveStoreKeyMaterial, recordStoreLocalLwwAndEnqueue };

export function pushStoreOutboxDeltas(store: MobileStoreInternals, unlockOverride?: UnlockCredentialOverride): Promise<void> {
  return runBatchedOutboxPush(store, getOrDeriveStoreKeyMaterial, pullStoreRemoteDeltas, unlockOverride);
}

export async function pullStoreRemoteDeltas(
  store: MobileStoreInternals,
  options?: {
    fromCursorSeq?: number;
    shouldForceOverwriteKey?: (compositeKey: string) => boolean;
    unlockOverride?: UnlockCredentialOverride;
  }
): Promise<{
  latestSeq: number;
  appliedItems: number;
  appliedEvents: number;
  canonicalSaltBase64?: string;
  canonicalFingerprint?: string;
}> {
  const auth = store.snapshot.authSession;
  const unlockOverride = options?.unlockOverride;
  const passphrase = unlockOverride
    ? unlockOverride.passphrase
    : store.snapshot.e2eeUnlocked
      ? store.e2eePassphrase
      : undefined;
  if (!auth || !passphrase) {
    throw new Error('Cloud session and unlocked E2EE passphrase are required to pull deltas.');
  }

  let cursor =
    options?.fromCursorSeq !== undefined
      ? Math.max(0, options.fromCursorSeq)
      : store.snapshot.syncCursorSeq;
  let totalItems = 0;
  let totalEvents = 0;
  let canonicalSaltBase64 = unlockOverride?.kdfSaltBase64 ?? store.snapshot.kdfSaltBase64;
  let canonicalFingerprint = unlockOverride?.keyFingerprint ?? store.snapshot.keyFingerprint;
  const clearedOverwriteKeys = new Set<string>();
  const startEpoch = store.authEpoch;
  const startUserId = auth.user.userId;
  const isSyncActive = unlockOverride
    ? () =>
        store.authEpoch === startEpoch &&
        store.snapshot.authSession?.user?.userId === startUserId &&
        (unlockOverride.isUnlockActive?.() ?? true)
    : createSyncSessionGuard(store);
  const result = () => ({
    latestSeq: Math.max(store.snapshot.syncCursorSeq, cursor),
    appliedItems: totalItems,
    appliedEvents: totalEvents,
    canonicalSaltBase64,
    canonicalFingerprint
  });

  const MAX_DELTA_PULL_PAGES = 10_000;
  let pagesPulled = 0;

  while (true) {
    if (pagesPulled >= MAX_DELTA_PULL_PAGES) {
      throw new Error(
        `CLOUD_SYNC_PULL_LIMIT_EXCEEDED: Exceeded ${MAX_DELTA_PULL_PAGES} delta pull pages without completion.`
      );
    }
    pagesPulled += 1;
    const iterCursorBefore = cursor;
    const page = await runWithFreshCloudToken(store, (accessToken) =>
      store.cloudApi.pullDelta(accessToken, cursor, 200)
    );
    if (!isSyncActive()) return result();
    store.applyServerTimeSample(page.serverTimeMs);

    const pageItems = page.items ?? [];
    const pageEvents = page.events ?? [];
    const batch = await decryptAndHydrateDeltaBatch(
      store, passphrase, pageItems, pageEvents, isSyncActive, unlockOverride?.allowCache, unlockOverride?.tempCache
    );
    if (!batch) return result();
    if (!canonicalSaltBase64 && batch.canonicalSaltBase64) {
      canonicalSaltBase64 = batch.canonicalSaltBase64;
      canonicalFingerprint = batch.canonicalFingerprint;
    }

    for (const entry of batch.decryptedItems) {
      const compositeKey = `${entry.record.itemKind}:${entry.record.itemKey}`;
      if (
        !clearedOverwriteKeys.has(compositeKey) &&
        options?.shouldForceOverwriteKey?.(compositeKey) &&
        store.snapshot.itemTimestamps[compositeKey]
      ) {
        clearedOverwriteKeys.add(compositeKey);
        const nextTs = { ...store.snapshot.itemTimestamps };
        delete nextTs[compositeKey];
        store.updateSnapshot({ itemTimestamps: nextTs }, false);
      }
      applyDecryptedLwwItemToStore(store, entry.record, entry.payload);
      totalItems += 1;
    }
    for (const entry of batch.decryptedEvents) {
      applyDecryptedConversationEventToStore(store, entry.record, entry.payload);
      totalEvents += 1;
    }

    let maxRecordSeq = cursor;
    for (const r of [...pageItems, ...pageEvents]) {
      if (typeof r.seq === 'number' && Number.isSafeInteger(r.seq) && r.seq > maxRecordSeq) maxRecordSeq = r.seq;
    }
    if (typeof page.latestSeq === 'number' && Number.isSafeInteger(page.latestSeq) && page.latestSeq > maxRecordSeq) {
      maxRecordSeq = page.latestSeq;
    }
    cursor = maxRecordSeq;
    const nextCursor = Math.max(store.snapshot.syncCursorSeq, cursor);
    const batchDecrypted = batch.decryptedItems.length + batch.decryptedEvents.length > 0;
    store.updateSnapshot({
      syncCursorSeq: nextCursor,
      ...(batchDecrypted && canonicalSaltBase64 ? { kdfSaltBase64: canonicalSaltBase64 } : {}),
      ...(batchDecrypted && canonicalFingerprint ? { keyFingerprint: canonicalFingerprint } : {})
    }, false);

    if (!page.hasMore || (pageItems.length === 0 && pageEvents.length === 0)) break;
    if (cursor <= iterCursorBefore) {
      throw new Error(
        `CLOUD_SYNC_CURSOR_STALLED: Delta pull reported hasMore=true without advancing cursor (seq=${iterCursorBefore}).`
      );
    }
  }

  const hasDecrypted = totalItems + totalEvents > 0;
  const canSaveMeta = !unlockOverride || hasDecrypted;
  store.updateSnapshot(
    {
      syncCursorSeq: Math.max(store.snapshot.syncCursorSeq, cursor),
      ...(canSaveMeta && canonicalSaltBase64 ? { kdfSaltBase64: canonicalSaltBase64 } : {}),
      ...(canSaveMeta && canonicalFingerprint ? { keyFingerprint: canonicalFingerprint } : {}),
      lastSyncedAt: store.calibratedNowMs()
    },
    canSaveMeta
  );

  return result();
}

const deltaIngestQueueByStore = new WeakMap<MobileStoreInternals, Promise<void>>();

async function processSingleSyncDeltaFrame(
  store: MobileStoreInternals,
  frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>,
  isEnqueuedActive: () => boolean
): Promise<void> {
  if (!isEnqueuedActive()) return;
  store.applyServerTimeSample(frame.serverTimeMs);
  const passphrase = store.snapshot.e2eeUnlocked ? store.e2eePassphrase : undefined;
  if (!passphrase) return;
  const isSyncActive = isEnqueuedActive;

  const allSeqs = [
    ...(frame.items ?? []).map((i) => i.seq),
    ...(frame.events ?? []).map((e) => e.seq)
  ].filter((s): s is number => typeof s === 'number' && Number.isSafeInteger(s) && s > 0);
  const uniqueSeqs = [...new Set(allSeqs)].sort((a, b) => a - b);
  const minSeq = uniqueSeqs[0];
  const maxSeq = uniqueSeqs[uniqueSeqs.length - 1];
  const cursorBefore = store.snapshot.syncCursorSeq;
  const hasValidLatestSeq =
    typeof frame.latestSeq === 'number' && Number.isSafeInteger(frame.latestSeq) && frame.latestSeq >= 0;
  const hasLeadingGap = minSeq !== undefined && minSeq > cursorBefore + 1;
  const hasInternalGap = uniqueSeqs.some((seq, i) => i > 0 && seq > uniqueSeqs[i - 1]! + 1);
  const isEmptyHigherSeq =
    uniqueSeqs.length === 0 && hasValidLatestSeq && frame.latestSeq > cursorBefore;
  const hasTrailingGap =
    maxSeq !== undefined && hasValidLatestSeq && maxSeq < frame.latestSeq;
  const hasGap = hasLeadingGap || hasInternalGap || isEmptyHigherSeq || hasTrailingGap;

  let pullSucceeded = false;
  if (hasGap && store.snapshot.authSession && isSyncActive()) {
    try {
      await pullStoreRemoteDeltas(store);
      pullSucceeded = true;
    } catch {
      pullSucceeded = false;
    }
    if (!isSyncActive()) return;
  }

  const batch = await decryptAndHydrateDeltaBatch(
    store,
    passphrase,
    frame.items ?? [],
    frame.events ?? [],
    isSyncActive
  );
  if (!batch || !isSyncActive()) return;

  for (const entry of batch.decryptedItems) {
    applyDecryptedLwwItemToStore(store, entry.record, entry.payload);
  }
  for (const entry of batch.decryptedEvents) {
    applyDecryptedConversationEventToStore(store, entry.record, entry.payload);
  }

  const gapResolved =
    !hasGap || (pullSucceeded && (!hasValidLatestSeq || store.snapshot.syncCursorSeq >= frame.latestSeq));
  store.updateSnapshot({
    ...(gapResolved && hasValidLatestSeq
      ? { syncCursorSeq: Math.max(store.snapshot.syncCursorSeq, frame.latestSeq) }
      : {}),
    lastSyncedAt: store.calibratedNowMs()
  });
}

export function ingestStoreSyncDeltaFrame(
  store: MobileStoreInternals,
  frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>
): Promise<void> {
  const isEnqueuedActive = createSyncSessionGuard(store);
  const prev = deltaIngestQueueByStore.get(store) ?? Promise.resolve();
  const next = prev.then(
    () => processSingleSyncDeltaFrame(store, frame, isEnqueuedActive),
    () => processSingleSyncDeltaFrame(store, frame, isEnqueuedActive)
  );
  const tail = next.then(() => undefined, () => undefined);
  deltaIngestQueueByStore.set(store, tail);
  return next;
}

export async function flushAndPullStoreDeltasBestEffort(store: MobileStoreInternals): Promise<void> {
  if (!store.snapshot.authSession || !store.snapshot.e2eeUnlocked || !store.e2eePassphrase) return;
  const isSyncActive = createSyncSessionGuard(store);
  try {
    await pullStoreRemoteDeltas(store);
    if (!isSyncActive()) return;
    await pushStoreOutboxDeltas(store);
  } catch (err) {
    if (!isSyncActive()) return;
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

const unlockAttemptByStore = new WeakMap<MobileStoreInternals, number>();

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
  const attemptId = (unlockAttemptByStore.get(store) ?? 0) + 1;
  unlockAttemptByStore.set(store, attemptId);
  const isCurrentAttempt = (): boolean =>
    unlockAttemptByStore.get(store) === attemptId &&
    store.authEpoch === unlockEpoch &&
    store.snapshot.authSession?.user?.userId === unlockUserId;

  if (store.snapshot.e2eeUnlocked) {
    store.updateSnapshot({ e2eeUnlocked: false }, false);
  }
  const attemptCache = new Map<string, DerivedE2eeKeyMaterial>();
  const unlockStartedAt = store.nowFn();
  const commitVerifiedUnlock = (
    mode: 'delta' | 'legacy',
    mat: DerivedE2eeKeyMaterial,
    kdfSaltBase64: string,
    keyFingerprint: string,
    lastSyncedAt?: number
  ): void => {
    store.e2eePassphrase = passphrase;
    store.derivedKeyCache.clear();
    for (const [k, v] of attemptCache.entries()) store.derivedKeyCache.set(k, v);
    store.derivedKeyCache.set(`${passphrase}\0${mat.kdfSaltBase64}`, mat);
    store.updateSnapshot({
      e2eeUnlocked: true,
      hostE2eeLockedByDeviceId: {},
      kdfSaltBase64,
      keyFingerprint,
      ...(lastSyncedAt !== undefined ? { lastSyncedAt } : {}),
      syncInFlight: false,
      lastUiError: undefined,
      lastBannerError: undefined
    });
    store.relayClient.sendHelloIfConnected();
    triggerPostUnlockRefreshAndFlush(store);
    trackSyncUnlocked(mode, store.nowFn() - unlockStartedAt);
  };

  try {
    if (!passphrase || passphrase.length === 0) {
      throw new E2eeCryptoError('EMPTY_PASSPHRASE', 'Sync master passphrase cannot be empty');
    }
    const unlockOverride: UnlockCredentialOverride = {
      passphrase,
      allowCache: () => false,
      tempCache: attemptCache,
      isUnlockActive: isCurrentAttempt
    };

    await calibrateStoreClockWithServer(store).catch(() => undefined);
    if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };

    let usedDeltaPipeline = false;
    try {
      store.updateSnapshot({ syncInFlight: true }, false);
      const pulled = await pullStoreRemoteDeltas(store, { unlockOverride });
      if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };
      usedDeltaPipeline = true;

      let activeSalt = pulled.canonicalSaltBase64 ?? store.snapshot.kdfSaltBase64;
      const expectedFp = pulled.canonicalFingerprint ?? store.snapshot.keyFingerprint;
      if (pulled.appliedItems + pulled.appliedEvents === 0 && store.snapshot.syncCursorSeq > 0) {
        const verified = await verifyZeroDeltaUnlockPassphrase(
          store,
          passphrase,
          activeSalt,
          expectedFp,
          isCurrentAttempt,
          attemptCache,
          () => runWithFreshCloudToken(store, (tok) => store.cloudApi.pullDelta(tok, 0, 1))
        );
        if (!verified || !isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };
        activeSalt = verified.salt;
      }

      const activeKeyMat = await getOrDeriveStoreKeyMaterial(store, passphrase, activeSalt, () => false, attemptCache);
      if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };

      await enqueuePreLoginStateIntoOutbox(store, isCurrentAttempt);
      if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };
      await pushStoreOutboxDeltas(store, {
        ...unlockOverride,
        kdfSaltBase64: activeKeyMat.kdfSaltBase64,
        keyFingerprint: activeKeyMat.keyFingerprint
      });
      if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };

      store.recordLog('sync', 'info', `Unlocked E2EE v0.8 delta sync (seq=${store.snapshot.syncCursorSeq})`);
      commitVerifiedUnlock(
        'delta',
        activeKeyMat,
        activeKeyMat.kdfSaltBase64,
        activeKeyMat.keyFingerprint,
        store.calibratedNowMs()
      );

      return { keyFingerprint: activeKeyMat.keyFingerprint, syncedDomains: [...MOBILE_CLOUD_SYNC_DOMAINS] };
    } catch (deltaErr) {
      if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };
      if (deltaErr instanceof E2eeCryptoError || usedDeltaPipeline || !isDeltaEndpointUnsupportedError(deltaErr)) {
        throw deltaErr;
      }
      const fallbackMat = await getOrDeriveStoreKeyMaterial(
        store,
        passphrase,
        store.snapshot.kdfSaltBase64,
        () => false,
        attemptCache
      );
      if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };
      const syncedDomains = await store.syncAllDomains(
        fallbackMat.kdfSaltBase64,
        fallbackMat.keyFingerprint,
        { ...unlockOverride, kdfSaltBase64: fallbackMat.kdfSaltBase64, keyFingerprint: fallbackMat.keyFingerprint }
      );
      if (!isCurrentAttempt()) return { keyFingerprint: '', syncedDomains: [] };
      store.outboxItems.clear();
      store.outboxEvents.length = 0;
      const finalSalt = store.snapshot.kdfSaltBase64 ?? fallbackMat.kdfSaltBase64;
      const finalFingerprint = store.snapshot.keyFingerprint ?? fallbackMat.keyFingerprint;
      commitVerifiedUnlock('legacy', fallbackMat, finalSalt, finalFingerprint);
      return {
        keyFingerprint: finalFingerprint,
        syncedDomains
      };
    }
  } catch (err) {
    if (!isCurrentAttempt()) {
      return { keyFingerprint: '', syncedDomains: [] };
    }
    store.e2eePassphrase = undefined;
    store.derivedKeyCache.clear();
    const code = store.classifyErrorCode(err, 'ERR_E2EE_PASSPHRASE');
    store.updateSnapshot({ e2eeUnlocked: false, syncInFlight: false }, false);
    store.raiseUiError(code);
    throw err;
  }
}
