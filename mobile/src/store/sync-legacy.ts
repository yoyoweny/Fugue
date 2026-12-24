import { decryptE2eeEnvelope, encryptE2eeEnvelope } from '@fugue/client-core';
import type { CloudSyncDomain, E2eeEncryptedEnvelope } from '@fugue/protocol';
import { MOBILE_CLOUD_SYNC_DOMAINS } from '../core/mobile-types';
import { runWithFreshCloudToken } from './auth-slice';
import { buildOutboundDomainPayload, mergeIncomingDomainPayload } from './sync-legacy-payloads';
import { createSyncSessionGuard, getOrDeriveStoreKeyMaterial } from './sync-outbox-helpers';
import type { MobileStoreInternals, UnlockCredentialOverride } from './types';

export async function syncStoreAllDomains(
  store: MobileStoreInternals,
  initialSaltBase64?: string,
  initialFingerprint?: string,
  unlockOverride?: UnlockCredentialOverride
): Promise<CloudSyncDomain[]> {
  const auth = store.snapshot.authSession;
  const passphrase = unlockOverride
    ? unlockOverride.passphrase
    : store.snapshot.e2eeUnlocked
      ? store.e2eePassphrase
      : undefined;
  if (!auth || !passphrase) {
    throw new Error('Cloud session and unlocked E2EE passphrase are required to sync.');
  }
  const startEpoch = store.authEpoch;
  const startUserId = auth.user.userId;
  const isSyncActive = unlockOverride
    ? () =>
        store.authEpoch === startEpoch &&
        store.snapshot.authSession?.user?.userId === startUserId &&
        (unlockOverride.isUnlockActive?.() ?? true)
    : createSyncSessionGuard(store);

  store.updateSnapshot({ syncInFlight: true }, false);

  try {
    const pulled = await runWithFreshCloudToken(store, (accessToken) =>
      store.cloudApi.pullSyncEnvelopes(accessToken)
    );
    if (!isSyncActive()) return [];
    const remoteItems = pulled?.items ?? {};

    let activeSaltBase64 = initialSaltBase64 ?? store.snapshot.kdfSaltBase64;
    let activeFingerprint = initialFingerprint ?? store.snapshot.keyFingerprint;

    const decryptedRemote = new Map<
      CloudSyncDomain,
      { envelope: E2eeEncryptedEnvelope; payload: unknown }
    >();

    for (const domain of MOBILE_CLOUD_SYNC_DOMAINS) {
      const env = remoteItems[domain];
      if (!env) continue;
      const keyMat = await getOrDeriveStoreKeyMaterial(
        store,
        passphrase,
        env.kdfSaltBase64,
        unlockOverride?.allowCache,
        unlockOverride?.tempCache
      );
      const payload = await decryptE2eeEnvelope<unknown>(env, passphrase, { cachedKey: keyMat });
      if (!isSyncActive()) return [];
      activeSaltBase64 = env.kdfSaltBase64;
      activeFingerprint = env.keyFingerprint;
      decryptedRemote.set(domain, { envelope: env, payload });
    }

    const activeKeyMat = await getOrDeriveStoreKeyMaterial(
      store,
      passphrase,
      activeSaltBase64,
      unlockOverride?.allowCache,
      unlockOverride?.tempCache
    );
    if (!isSyncActive()) return [];
    activeSaltBase64 = activeKeyMat.kdfSaltBase64;
    activeFingerprint = activeKeyMat.keyFingerprint;

    for (const [domain, entry] of decryptedRemote.entries()) {
      mergeIncomingDomainPayload(store, domain, entry.payload);
    }

    const nextRevisions: Partial<Record<CloudSyncDomain, number>> = {
      ...store.snapshot.domainRevisions
    };
    const syncedDomains: CloudSyncDomain[] = [];

    for (const domain of MOBILE_CLOUD_SYNC_DOMAINS) {
      const remoteRev = decryptedRemote.get(domain)?.envelope.revision ?? 0;
      const localRev = nextRevisions[domain] ?? 0;
      const baseRevision = Math.max(remoteRev, localRev);
      const outboundPayload = buildOutboundDomainPayload(store, domain);

      const envelope = await encryptE2eeEnvelope(outboundPayload, {
        passphrase,
        deviceId: store.snapshot.deviceId,
        kdfSaltBase64: activeSaltBase64,
        cachedKey: activeKeyMat,
        revision: baseRevision + 1,
        now: store.calibratedNowMs()
      });
      if (!isSyncActive()) return [];

      const pushRes = await runWithFreshCloudToken(store, (accessToken) =>
        store.cloudApi.pushSyncEnvelope(accessToken, {
          domain,
          ...(baseRevision > 0 ? { expectedRevision: baseRevision } : {}),
          envelope
        })
      );
      if (!isSyncActive()) return [];

      if (!pushRes.ok && pushRes.conflictEnvelope) {
        const conflict = pushRes.conflictEnvelope;
        const conflictKeyMat = await getOrDeriveStoreKeyMaterial(
          store,
          passphrase,
          conflict.kdfSaltBase64,
          unlockOverride?.allowCache,
          unlockOverride?.tempCache
        );
        const conflictPayload = await decryptE2eeEnvelope<unknown>(
          conflict,
          passphrase,
          { cachedKey: conflictKeyMat }
        );
        if (!isSyncActive()) return [];
        mergeIncomingDomainPayload(store, domain, conflictPayload);
        const mergedRetryPayload = buildOutboundDomainPayload(store, domain);
        const retryRev = conflict.revision + 1;
        const retryEnv = await encryptE2eeEnvelope(mergedRetryPayload, {
          passphrase,
          deviceId: store.snapshot.deviceId,
          kdfSaltBase64: conflict.kdfSaltBase64,
          cachedKey: conflictKeyMat,
          revision: retryRev,
          now: store.calibratedNowMs()
        });
        if (!isSyncActive()) return [];
        const retryRes = await runWithFreshCloudToken(store, (accessToken) =>
          store.cloudApi.pushSyncEnvelope(accessToken, {
            domain,
            expectedRevision: conflict.revision,
            envelope: retryEnv
          })
        );
        if (!isSyncActive()) return [];
        nextRevisions[domain] = retryRes.revision ?? retryRev;
      } else {
        nextRevisions[domain] = pushRes.revision ?? baseRevision + 1;
      }

      syncedDomains.push(domain);
    }
    if (!isSyncActive()) return [];

    if (!unlockOverride) {
      store.updateSnapshot({
        e2eeUnlocked: true,
        kdfSaltBase64: activeSaltBase64,
        keyFingerprint: activeFingerprint,
        domainRevisions: nextRevisions,
        lastSyncedAt: store.calibratedNowMs(),
        syncInFlight: false,
        lastUiError: undefined,
        lastBannerError: undefined
      });
    } else {
      store.updateSnapshot(
        {
          kdfSaltBase64: activeSaltBase64,
          keyFingerprint: activeFingerprint,
          domainRevisions: nextRevisions,
          lastSyncedAt: store.calibratedNowMs()
        },
        false
      );
    }

    return syncedDomains;
  } catch (err) {
    if (!isSyncActive()) return [];
    if (!unlockOverride) {
      const code = store.classifyErrorCode(err, 'ERR_E2EE_PASSPHRASE');
      store.updateSnapshot({ syncInFlight: false }, false);
      store.raiseUiError(code);
    }
    throw err;
  }
}

export async function syncStoreSingleDomain(
  store: MobileStoreInternals,
  domain: CloudSyncDomain,
  unlockOverride?: UnlockCredentialOverride
): Promise<void> {
  const auth = store.snapshot.authSession;
  const passphrase = unlockOverride
    ? unlockOverride.passphrase
    : store.snapshot.e2eeUnlocked
      ? store.e2eePassphrase
      : undefined;
  if (!auth || !passphrase) return;
  const startEpoch = store.authEpoch;
  const startUserId = auth.user.userId;
  const isSyncActive = unlockOverride
    ? () =>
        store.authEpoch === startEpoch &&
        store.snapshot.authSession?.user?.userId === startUserId &&
        (unlockOverride.isUnlockActive?.() ?? true)
    : createSyncSessionGuard(store);
  const baseRevision = store.snapshot.domainRevisions[domain] ?? 0;
  const keyMat = await getOrDeriveStoreKeyMaterial(
    store,
    passphrase,
    unlockOverride?.kdfSaltBase64 ?? store.snapshot.kdfSaltBase64,
    unlockOverride?.allowCache,
    unlockOverride?.tempCache
  );
  if (!isSyncActive()) return;
  const payload = buildOutboundDomainPayload(store, domain);
  const envelope = await encryptE2eeEnvelope(payload, {
    passphrase,
    deviceId: store.snapshot.deviceId,
    kdfSaltBase64: keyMat.kdfSaltBase64,
    cachedKey: keyMat,
    revision: baseRevision + 1,
    now: store.calibratedNowMs()
  });
  if (!isSyncActive()) return;
  const res = await runWithFreshCloudToken(store, (accessToken) =>
    store.cloudApi.pushSyncEnvelope(accessToken, {
      domain,
      ...(baseRevision > 0 ? { expectedRevision: baseRevision } : {}),
      envelope
    })
  );
  if (!isSyncActive()) return;
  store.updateSnapshot({
    domainRevisions: {
      ...store.snapshot.domainRevisions,
      [domain]: res.revision ?? baseRevision + 1
    },
    lastSyncedAt: store.calibratedNowMs()
  });
}
