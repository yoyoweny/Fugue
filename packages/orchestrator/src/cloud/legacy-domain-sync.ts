import {
  ALL_CLOUD_SYNC_DOMAINS,
  type CloudConnectionStatus,
  type CloudSyncDomain,
  type CloudSyncNowRpcResult,
  type CloudSyncPullResponse,
  type CloudSyncPushRequest,
  type CloudSyncPushResponse,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { DeltaOutboxBuffers } from './delta-local-diff.js';
import { decryptE2eeEnvelope, encryptE2eeEnvelope } from './e2ee-helpers.js';
import type { CloudHttpClient } from './http-client.js';
import {
  applyDomainSnapshot,
  captureDomainSnapshot,
  type LegacyDomainSnapshotContext
} from './legacy-domain-snapshot.js';
import type { CloudStateStore } from './state-store.js';
import { isRecord, type UnlockedE2eeState } from './types.js';

export interface LegacyDomainSyncContext {
  isClosed?: () => boolean;
  stateStore: CloudStateStore;
  httpClient: CloudHttpClient;
  snapshotCtx: LegacyDomainSnapshotContext;
  outbox: DeltaOutboxBuffers;
  getUnlockedE2ee: () => UnlockedE2eeState | undefined;
  setUnlockedE2ee: (state: UnlockedE2eeState) => void;
  setLastError: (err: string | undefined) => void;
  buildStatusSnapshot: () => Promise<CloudConnectionStatus>;
}

export async function runLegacyDomainSync(
  ctx: LegacyDomainSyncContext
): Promise<CloudSyncNowRpcResult> {
  const assertActive = (): UnlockedE2eeState => {
    if (ctx.isClosed?.()) {
      throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
    }
    const current = ctx.getUnlockedE2ee();
    if (!current) {
      throw new OrchestratorValidationError(
        'E2EE_LOCKED: Unlock E2EE sync with your passphrase first.'
      );
    }
    return current;
  };
  let unlocked = assertActive();

  const pullRes = await ctx.httpClient.requestJson<CloudSyncPullResponse>({
    path: '/v1/sync',
    method: 'GET',
    authenticated: true
  });
  assertActive();
  const remoteItems = isRecord(pullRes?.items) ? pullRes.items : {};

  const decryptedByDomain = new Map<
    CloudSyncDomain,
    { envelope: E2eeEncryptedEnvelope; payload: unknown }
  >();

  let decryptedAny = false;
  for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
    const remoteEnv = remoteItems[domain];
    if (!remoteEnv) {
      continue;
    }
    const decrypted: {
      payload: unknown;
      key: Buffer;
      kdfSaltBase64: string;
      keyFingerprint: string;
    } = await decryptE2eeEnvelope({
      envelope: remoteEnv,
      passphrase: unlocked.passphrase,
      cachedKey: {
        key: unlocked.key,
        kdfSaltBase64: unlocked.kdfSaltBase64
      }
    });
    assertActive();
    unlocked = {
      passphrase: unlocked.passphrase,
      key: decrypted.key,
      kdfSaltBase64: decrypted.kdfSaltBase64,
      keyFingerprint: decrypted.keyFingerprint
    };
    decryptedAny = true;
    decryptedByDomain.set(domain, {
      envelope: remoteEnv,
      payload: decrypted.payload
    });
  }
  if (decryptedAny) {
    assertActive();
    ctx.setUnlockedE2ee(unlocked);
  }

  const activeSnapshotCtx = { ...ctx.snapshotCtx, assertActive };
  const deviceId = ctx.stateStore.getDeviceId();
  const syncedDomains: CloudSyncDomain[] = [];
  const nextRevisions: Partial<Record<CloudSyncDomain, number>> = {
    ...ctx.stateStore.current.domainRevisions
  };

  for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
    assertActive();
    if (domain === 'providers_and_models') {
      const vaultState = ctx.snapshotCtx.providerVault.getVaultState();
      if (vaultState === 'locked' || vaultState === 'corrupt') {
        continue;
      }
    }
    const remoteEntry = decryptedByDomain.get(domain);
    const localRev = nextRevisions[domain] ?? 0;
    let baseRevision = localRev;

    if (remoteEntry) {
      if (remoteEntry.envelope.revision > localRev) {
        await applyDomainSnapshot(activeSnapshotCtx, domain, remoteEntry.payload);
        assertActive();
      }
      baseRevision = Math.max(localRev, remoteEntry.envelope.revision);
    }

    if (
      domain === 'providers_and_models' &&
      ctx.snapshotCtx.providerVault.getVaultState() !== 'ready'
    ) {
      if (remoteEntry) {
        nextRevisions[domain] = baseRevision;
        syncedDomains.push(domain);
      }
      continue;
    }

    const localPayload = await captureDomainSnapshot(activeSnapshotCtx, domain);
    assertActive();
    const nextRevision = baseRevision + 1;
    const outboundEnvelope = encryptE2eeEnvelope({
      payload: localPayload,
      key: unlocked.key,
      kdfSaltBase64: unlocked.kdfSaltBase64,
      keyFingerprint: unlocked.keyFingerprint,
      revision: nextRevision,
      deviceId,
      now: ctx.stateStore.calibratedNowMs()
    });

    const pushReq: CloudSyncPushRequest = {
      domain,
      ...(baseRevision > 0 ? { expectedRevision: baseRevision } : {}),
      envelope: outboundEnvelope
    };
    const pushRes = await ctx.httpClient.requestJson<CloudSyncPushResponse>({
      path: '/v1/sync',
      method: 'POST',
      body: pushReq,
      authenticated: true
    });
    assertActive();

    if (!pushRes.ok && pushRes.conflictEnvelope) {
      const conflictDecrypted: {
        payload: unknown;
        key: Buffer;
        kdfSaltBase64: string;
        keyFingerprint: string;
      } = await decryptE2eeEnvelope({
        envelope: pushRes.conflictEnvelope,
        passphrase: unlocked.passphrase,
        cachedKey: {
          key: unlocked.key,
          kdfSaltBase64: unlocked.kdfSaltBase64
        }
      });
      assertActive();
      unlocked = {
        passphrase: unlocked.passphrase,
        key: conflictDecrypted.key,
        kdfSaltBase64: conflictDecrypted.kdfSaltBase64,
        keyFingerprint: conflictDecrypted.keyFingerprint
      };
      ctx.setUnlockedE2ee(unlocked);
      await applyDomainSnapshot(activeSnapshotCtx, domain, conflictDecrypted.payload);
      assertActive();
      const mergedPayload = await captureDomainSnapshot(activeSnapshotCtx, domain);
      assertActive();
      const retryRev = pushRes.conflictEnvelope.revision + 1;
      const retryEnv = encryptE2eeEnvelope({
        payload: mergedPayload,
        key: conflictDecrypted.key,
        kdfSaltBase64: conflictDecrypted.kdfSaltBase64,
        keyFingerprint: conflictDecrypted.keyFingerprint,
        revision: retryRev,
        deviceId,
        now: ctx.stateStore.calibratedNowMs()
      });
      const retryRes = await ctx.httpClient.requestJson<CloudSyncPushResponse>({
        path: '/v1/sync',
        method: 'POST',
        body: {
          domain,
          expectedRevision: pushRes.conflictEnvelope.revision,
          envelope: retryEnv
        },
        authenticated: true
      });
      assertActive();
      if (retryRes.ok) {
        nextRevisions[domain] = retryRes.revision ?? retryRev;
        syncedDomains.push(domain);
      }
    } else if (pushRes.ok) {
      nextRevisions[domain] = pushRes.revision ?? nextRevision;
      syncedDomains.push(domain);
    }
  }

  const canPersist = (): boolean =>
    !ctx.isClosed?.() &&
    Boolean(ctx.getUnlockedE2ee()) &&
    (ctx.httpClient.safeGetCloudSession ? Boolean(ctx.httpClient.safeGetCloudSession()) : true);
  assertActive();
  ctx.outbox.pendingItemOutbox.clear();
  ctx.outbox.pendingEventOutbox.length = 0;
  ctx.outbox.pendingOutboxEventIds.clear();

  await ctx.stateStore.persistMetadata(
    (draft) => {
      if (!canPersist()) return;
      draft.kdfSaltBase64 = unlocked.kdfSaltBase64;
      draft.keyFingerprint = unlocked.keyFingerprint;
      draft.lastSyncedAt = ctx.stateStore.calibratedNowMs();
      draft.domainRevisions = { ...draft.domainRevisions, ...nextRevisions };
    },
    { shouldProceed: canPersist }
  );
  assertActive();
  ctx.setLastError(undefined);

  return {
    status: await ctx.buildStatusSnapshot(),
    syncedDomains
  };
}
