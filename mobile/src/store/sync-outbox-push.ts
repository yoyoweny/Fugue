import { encryptE2eeEnvelope, type DerivedE2eeKeyMaterial } from '@fugue/client-core';
import type {
  CloudDeltaPushRequest,
  CloudSyncEventPushInput,
  CloudSyncItemPushInput
} from '@fugue/protocol';
import { runWithFreshCloudToken } from './auth-slice';
import { createSyncSessionGuard, pruneDeletedOutboxEntries } from './sync-outbox-helpers';
import type {
  MobileStoreInternals,
  PendingOutboxEventIntent,
  PendingOutboxItemIntent,
  UnlockCredentialOverride
} from './types';

export const MAX_OUTBOX_BATCH_COUNT = 50;
export const MAX_OUTBOX_BATCH_BYTES = 512 * 1024;

type PullForConflictFn = (
  store: MobileStoreInternals,
  options?: {
    fromCursorSeq?: number;
    shouldForceOverwriteKey?: (compositeKey: string) => boolean;
    unlockOverride?: UnlockCredentialOverride;
  }
) => Promise<unknown>;

type EncryptedOutboxEntry =
  | {
      kind: 'item';
      compositeKey: string;
      intent: PendingOutboxItemIntent;
      encrypted: CloudSyncItemPushInput;
    }
  | {
      kind: 'event';
      event: PendingOutboxEventIntent;
      encrypted: CloudSyncEventPushInput;
    };

export function isPayloadTooLargeError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && (err as { status?: unknown }).status === 413) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /failed\s*\(\s*413\b|\b413\s+payload\s+too\s+large|payload\s*too\s*large|entity\s*too\s*large/i.test(
    msg
  );
}

function measureUtf8Bytes(raw: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(raw).length;
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.byteLength(raw, 'utf8');
  }
  return raw.length * 3;
}

function buildPushRequestPayload(
  store: MobileStoreInternals,
  chunk: readonly EncryptedOutboxEntry[]
): CloudDeltaPushRequest {
  const items: CloudSyncItemPushInput[] = [];
  const events: CloudSyncEventPushInput[] = [];
  for (const entry of chunk) {
    if (entry.kind === 'item') items.push(entry.encrypted);
    else events.push(entry.encrypted);
  }
  return {
    deviceId: store.snapshot.deviceId,
    clientSentAtMs: store.calibratedNowMs(),
    ...(items.length > 0 ? { items } : {}),
    ...(events.length > 0 ? { events } : {})
  };
}

function describeEntry(entry: EncryptedOutboxEntry): string {
  return entry.kind === 'item'
    ? `${entry.intent.itemKind}:${entry.intent.itemKey}`
    : `event:${entry.event.conversationId}:${entry.event.eventId}`;
}

function removeSingleEntryFromOutbox(
  store: MobileStoreInternals,
  entry: EncryptedOutboxEntry
): void {
  if (entry.kind === 'item') {
    if (store.outboxItems.get(entry.compositeKey) === entry.intent) {
      store.outboxItems.delete(entry.compositeKey);
    }
    return;
  }
  const idx = store.outboxEvents.indexOf(entry.event);
  if (idx >= 0) {
    store.outboxEvents.splice(idx, 1);
  }
}

function quarantineOversizedEntry(
  store: MobileStoreInternals,
  entry: EncryptedOutboxEntry,
  reason: string,
  quarantinedLabels: string[]
): void {
  const label = describeEntry(entry);
  removeSingleEntryFromOutbox(store, entry);
  quarantinedLabels.push(`${label} (${reason})`);
  store.recordLog('sync', 'error', `Quarantined oversized delta outbox entry ${label}`, reason);
  store.updateSnapshot({ pendingOutboxCount: store.computeOutboxCount() }, false);
}

async function encryptOutboxBatch(
  store: MobileStoreInternals,
  passphrase: string,
  keyMaterial: DerivedE2eeKeyMaterial,
  items: readonly [string, PendingOutboxItemIntent][],
  events: readonly PendingOutboxEventIntent[],
  isSyncActive: () => boolean
): Promise<EncryptedOutboxEntry[] | null> {
  const out: EncryptedOutboxEntry[] = [];
  for (const [compositeKey, intent] of items) {
    const envelope = await encryptE2eeEnvelope(intent.payload, {
      passphrase,
      deviceId: intent.deviceId,
      kdfSaltBase64: keyMaterial.kdfSaltBase64,
      cachedKey: keyMaterial,
      revision: 1,
      now: intent.calibratedTsMs
    });
    if (!isSyncActive()) return null;
    out.push({
      kind: 'item',
      compositeKey,
      intent,
      encrypted: {
        itemKind: intent.itemKind,
        itemKey: intent.itemKey,
        calibratedTsMs: intent.calibratedTsMs,
        deviceId: intent.deviceId,
        ...(intent.deleted ? { deleted: true } : {}),
        envelope
      }
    });
  }
  for (const ev of events) {
    const envelope = await encryptE2eeEnvelope(ev.payload, {
      passphrase,
      deviceId: ev.deviceId,
      kdfSaltBase64: keyMaterial.kdfSaltBase64,
      cachedKey: keyMaterial,
      revision: 1,
      now: ev.calibratedTsMs
    });
    if (!isSyncActive()) return null;
    out.push({
      kind: 'event',
      event: ev,
      encrypted: {
        eventId: ev.eventId,
        conversationId: ev.conversationId,
        eventType: ev.eventType,
        calibratedTsMs: ev.calibratedTsMs,
        deviceId: ev.deviceId,
        envelope
      }
    });
  }
  return out;
}

function partitionOutboxChunks(
  store: MobileStoreInternals,
  entries: readonly EncryptedOutboxEntry[]
): EncryptedOutboxEntry[][] {
  const baseOverhead =
    measureUtf8Bytes(
      JSON.stringify({ deviceId: store.snapshot.deviceId, clientSentAtMs: 0, items: [], events: [] })
    ) + 32;
  const chunks: EncryptedOutboxEntry[][] = [];
  let current: EncryptedOutboxEntry[] = [];
  let currentBytes = baseOverhead;

  for (const entry of entries) {
    const unitBytes = measureUtf8Bytes(JSON.stringify(entry.encrypted)) + 2;
    if (
      current.length > 0 &&
      (current.length >= MAX_OUTBOX_BATCH_COUNT || currentBytes + unitBytes > MAX_OUTBOX_BATCH_BYTES)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = baseOverhead;
    }
    current.push(entry);
    currentBytes += unitBytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

async function pushChunkWith413Split(
  store: MobileStoreInternals,
  chunk: readonly EncryptedOutboxEntry[],
  isSyncActive: () => boolean,
  pullForConflict: PullForConflictFn,
  quarantinedLabels: string[],
  unlockOverride?: UnlockCredentialOverride
): Promise<void> {
  if (chunk.length === 0 || !isSyncActive()) return;
  const payload = buildPushRequestPayload(store, chunk);

  try {
    const res = await runWithFreshCloudToken(store, (accessToken) =>
      store.cloudApi.pushDelta(accessToken, payload)
    );
    if (!isSyncActive()) return;
    store.applyServerTimeSample(res.serverTimeMs);

    const rejectedAcks = (res.itemAcks ?? []).filter((ack) => ack.applied === false);
    const rejectedKeys = new Set(rejectedAcks.map((a) => `${a.itemKind}:${a.itemKey}`));
    const rejectedIntentByKey = new Map<string, PendingOutboxItemIntent>();

    for (const entry of chunk) {
      if (entry.kind === 'item') {
        if (rejectedKeys.has(entry.compositeKey)) {
          rejectedIntentByKey.set(entry.compositeKey, entry.intent);
        } else {
          removeSingleEntryFromOutbox(store, entry);
        }
      } else {
        removeSingleEntryFromOutbox(store, entry);
      }
    }

    if (rejectedIntentByKey.size > 0) {
      const seqs = rejectedAcks.map((a) => a.seq).filter((s) => Number.isFinite(s) && s > 0);
      const minSeq = seqs.length > 0 ? Math.min(...seqs) : 0;
      const pullAfterSeq = Math.min(
        store.snapshot.syncCursorSeq,
        minSeq > 0 ? Math.max(0, minSeq - 1) : 0
      );
      await pullForConflict(store, {
        fromCursorSeq: pullAfterSeq,
        shouldForceOverwriteKey: (compositeKey) => {
          const sentIntent = rejectedIntentByKey.get(compositeKey);
          return Boolean(sentIntent && store.outboxItems.get(compositeKey) === sentIntent);
        },
        ...(unlockOverride ? { unlockOverride } : {})
      });
      if (!isSyncActive()) return;
      for (const [compositeKey, sentIntent] of rejectedIntentByKey.entries()) {
        if (store.outboxItems.get(compositeKey) === sentIntent) {
          store.outboxItems.delete(compositeKey);
        }
      }
    }
  } catch (err) {
    if (!isSyncActive()) return;
    if (isPayloadTooLargeError(err)) {
      if (chunk.length > 1) {
        const mid = Math.ceil(chunk.length / 2);
        await pushChunkWith413Split(store, chunk.slice(0, mid), isSyncActive, pullForConflict, quarantinedLabels, unlockOverride);
        await pushChunkWith413Split(store, chunk.slice(mid), isSyncActive, pullForConflict, quarantinedLabels, unlockOverride);
        return;
      }
      quarantineOversizedEntry(store, chunk[0]!, 'server returned HTTP 413 Payload Too Large', quarantinedLabels);
      return;
    }
    throw err;
  }
}

export async function runBatchedOutboxPush(
  store: MobileStoreInternals,
  getOrDeriveKey: (
    store: MobileStoreInternals,
    pass: string,
    salt?: string,
    allowCache?: () => boolean,
    tempCache?: Map<string, DerivedE2eeKeyMaterial>
  ) => Promise<DerivedE2eeKeyMaterial>,
  pullForConflict: PullForConflictFn,
  unlockOverride?: UnlockCredentialOverride
): Promise<void> {
  const initialAuth = store.snapshot.authSession;
  const initialPass = unlockOverride
    ? unlockOverride.passphrase
    : store.snapshot.e2eeUnlocked
      ? store.e2eePassphrase
      : undefined;
  if (!initialAuth || !initialPass) return;
  if (!unlockOverride && store.deltaPushInFlight) return store.deltaPushInFlight;
  if (store.outboxItems.size === 0 && store.outboxEvents.length === 0) return;

  const startEpoch = store.authEpoch;
  const startUserId = initialAuth.user.userId;
  const isSyncActive = unlockOverride
    ? () =>
        store.authEpoch === startEpoch &&
        store.snapshot.authSession?.user?.userId === startUserId &&
        (unlockOverride.isUnlockActive?.() ?? true)
    : createSyncSessionGuard(store);
  const quarantinedLabels: string[] = [];

  let flight: Promise<void> | null = null;
  flight = (async () => {
    try {
      while (store.outboxItems.size > 0 || store.outboxEvents.length > 0) {
        if (!isSyncActive()) return;
        const currentAuth = store.snapshot.authSession;
        const currentPass = unlockOverride
          ? unlockOverride.passphrase
          : store.snapshot.e2eeUnlocked
            ? store.e2eePassphrase
            : undefined;
        if (!currentAuth || !currentPass) break;

        const keyMaterial = await getOrDeriveKey(
          store,
          currentPass,
          unlockOverride?.kdfSaltBase64 ?? store.snapshot.kdfSaltBase64,
          unlockOverride?.allowCache,
          unlockOverride?.tempCache
        );
        if (!isSyncActive()) return;

        const { batchItems, batchEvents } = pruneDeletedOutboxEntries(store);
        if (batchItems.length === 0 && batchEvents.length === 0) {
          store.updateSnapshot({ pendingOutboxCount: store.computeOutboxCount() }, false);
          break;
        }

        const itemSlice = batchItems.slice(0, MAX_OUTBOX_BATCH_COUNT);
        const eventSlice = batchEvents.slice(0, Math.max(0, MAX_OUTBOX_BATCH_COUNT - itemSlice.length));
        const encrypted = await encryptOutboxBatch(
          store,
          currentPass,
          keyMaterial,
          itemSlice,
          eventSlice,
          isSyncActive
        );
        if (!encrypted) return;

        const chunks = partitionOutboxChunks(store, encrypted);
        for (const chunk of chunks) {
          if (!isSyncActive()) return;
          await pushChunkWith413Split(
            store,
            chunk,
            isSyncActive,
            pullForConflict,
            quarantinedLabels,
            unlockOverride
          );
        }

        if (!isSyncActive()) return;
        if (!unlockOverride) {
          store.updateSnapshot({
            kdfSaltBase64: keyMaterial.kdfSaltBase64,
            keyFingerprint: keyMaterial.keyFingerprint,
            pendingOutboxCount: store.computeOutboxCount(),
            lastSyncedAt: store.calibratedNowMs()
          });
        } else {
          store.updateSnapshot({ pendingOutboxCount: store.computeOutboxCount() }, false);
        }
      }

      if (isSyncActive() && quarantinedLabels.length > 0) {
        store.raiseUiError('ERR_NETWORK');
        throw new Error(
          `Isolated ${quarantinedLabels.length} oversized delta entry(s): ${quarantinedLabels[0]}`
        );
      }
    } finally {
      if (!unlockOverride && store.deltaPushInFlight === flight) {
        store.deltaPushInFlight = null;
      }
    }
  })();

  if (!unlockOverride) store.deltaPushInFlight = flight;
  return flight;
}
