import {
  decryptE2eeEnvelope,
  deriveE2eeKeyMaterial,
  type DerivedE2eeKeyMaterial
} from '@fugue/client-core';
import type {
  CloudSyncConversationEventType,
  CloudSyncEventRecord,
  CloudSyncItemKind,
  CloudSyncItemRecord,
  SyncedConversationMessagePayload,
  SyncedConversationMetaPayload
} from '@fugue/protocol';
import type { StandaloneMobileSession, SyncedMemoryItemPayload } from '../core/mobile-types';
import type { LwwItemTimestampEntry, MobileStoreInternals } from './types';

export async function calibrateStoreClockWithServer(
  store: MobileStoreInternals
): Promise<{ serverTimeMs: number; clockOffsetMs: number; rttMs: number }> {
  const sample = await store.cloudApi.getServerTime(store.nowFn);
  const clockOffsetMs = Math.round(sample.serverTimeMs - sample.midpointLocalMs);
  store.updateSnapshot({ clockOffsetMs });
  store.recordLog(
    'sync',
    'info',
    `Calibrated server clock offset (${clockOffsetMs}ms, RTT ${sample.rttMs}ms)`
  );
  return { serverTimeMs: sample.serverTimeMs, clockOffsetMs, rttMs: sample.rttMs };
}

export function resolveLwwConversationId(
  itemKind: CloudSyncItemKind,
  itemKey: string
): string | null {
  if (itemKind === 'conversation_meta') return itemKey.trim() || null;
  if (itemKind === 'conversation_state' && itemKey.startsWith('card:')) {
    return itemKey.slice('card:'.length).trim() || null;
  }
  if (itemKind === 'conversation_plan' && itemKey.startsWith('plan:')) {
    return itemKey.slice('plan:'.length).trim() || null;
  }
  return null;
}

export function isDeltaEndpointUnsupportedError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && [404, 405, 501].includes((err as { status?: number }).status ?? 0)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /failed\s*\(\s*(404|405|501)\b/i.test(msg);
}

export function collectReferencedConvIds(
  items: readonly { itemKind: CloudSyncItemKind; itemKey: string }[],
  events: readonly { eventType: string; conversationId: string }[],
  deletedIds: ReadonlySet<string>
): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    const convId = resolveLwwConversationId(item.itemKind, item.itemKey);
    if (convId && !deletedIds.has(convId)) ids.add(convId);
  }
  for (const ev of events) {
    if (ev.eventType !== 'conversation.deleted' && !deletedIds.has(ev.conversationId)) {
      ids.add(ev.conversationId);
    }
  }
  return Array.from(ids);
}

export function pruneDeletedOutboxEntries(store: MobileStoreInternals): {
  batchItems: Array<[string, import('./types').PendingOutboxItemIntent]>;
  batchEvents: import('./types').PendingOutboxEventIntent[];
} {
  const batchItems: Array<[string, import('./types').PendingOutboxItemIntent]> = [];
  for (const [k, intent] of store.outboxItems.entries()) {
    const cid = resolveLwwConversationId(intent.itemKind, intent.itemKey);
    if (!intent.deleted && cid && store.deletedConversationIds.has(cid)) {
      store.outboxItems.delete(k);
    } else {
      batchItems.push([k, intent]);
    }
  }
  for (let i = store.outboxEvents.length - 1; i >= 0; i -= 1) {
    const ev = store.outboxEvents[i]!;
    if (ev.eventType !== 'conversation.deleted' && store.deletedConversationIds.has(ev.conversationId)) {
      store.outboxEvents.splice(i, 1);
    }
  }
  return { batchItems, batchEvents: [...store.outboxEvents] };
}

export function recordStoreLocalLwwAndEnqueue(
  store: MobileStoreInternals,
  params: {
    itemKind: CloudSyncItemKind;
    itemKey: string;
    payload: unknown;
    deleted?: boolean;
    calibratedTsMs?: number;
  }
): LwwItemTimestampEntry {
  const ts = params.calibratedTsMs ?? store.calibratedNowMs();
  const deviceId = store.snapshot.deviceId;
  const compositeKey = `${params.itemKind}:${params.itemKey}`;
  const convId = resolveLwwConversationId(params.itemKind, params.itemKey);
  if (!params.deleted && convId && store.deletedConversationIds.has(convId)) {
    return store.snapshot.itemTimestamps[compositeKey] ?? { ts, deviceId };
  }
  const entry: LwwItemTimestampEntry = { ts, deviceId };

  store.outboxItems.set(compositeKey, {
    itemKind: params.itemKind,
    itemKey: params.itemKey,
    calibratedTsMs: ts,
    deviceId,
    ...(params.deleted ? { deleted: true } : {}),
    payload: params.payload
  });

  store.snapshot = {
    ...store.snapshot,
    itemTimestamps: { ...store.snapshot.itemTimestamps, [compositeKey]: entry },
    pendingOutboxCount: store.computeOutboxCount()
  };

  if (store.snapshot.authSession && store.e2eePassphrase) {
    void store.pushOutboxDeltas().catch(() => undefined);
  }
  return entry;
}

export function enqueueStoreConversationEvent(
  store: MobileStoreInternals,
  params: {
    eventId: string;
    conversationId: string;
    eventType: CloudSyncConversationEventType;
    payload: unknown;
    calibratedTsMs?: number;
  }
): void {
  if (params.eventType !== 'conversation.deleted' && store.deletedConversationIds.has(params.conversationId)) {
    return;
  }
  if (store.seenSyncEventIds.has(params.eventId)) return;
  store.seenSyncEventIds.add(params.eventId);
  const ts = params.calibratedTsMs ?? store.calibratedNowMs();
  store.outboxEvents.push({
    eventId: params.eventId,
    conversationId: params.conversationId,
    eventType: params.eventType,
    calibratedTsMs: ts,
    deviceId: store.snapshot.deviceId,
    payload: params.payload
  });
  store.snapshot = {
    ...store.snapshot,
    pendingOutboxCount: store.computeOutboxCount()
  };

  if (store.snapshot.authSession && store.e2eePassphrase) {
    void store.pushOutboxDeltas().catch(() => undefined);
  }
}

export function buildStoreConversationMetaPayload(
  store: MobileStoreInternals,
  session: StandaloneMobileSession,
  updatedAtMs: number
): SyncedConversationMetaPayload {
  const modelSpec = store.snapshot.directModels.find((m) => m.modelId === session.modelId);
  return {
    conversationId: session.sessionId,
    title: session.title,
    ...(modelSpec ? { providerId: modelSpec.slotId } : {}),
    ...(session.engineType ? { engineType: session.engineType } : {}),
    modelId: session.modelId,
    reasoningEffort: session.reasoningEffort,
    createdAtMs: session.createdAt,
    updatedAtMs,
    ...(session.archivedAt !== undefined ? { archived: true } : {}),
    ...(session.boundHostId ? { boundHostId: session.boundHostId } : {}),
    ...(session.boundProjectId ? { boundProjectId: session.boundProjectId } : {}),
    ...(session.boundAgentId ? { boundAgentId: session.boundAgentId } : {})
  };
}

const inFlightKeyMaterialByStore = new WeakMap<MobileStoreInternals, Map<string, Promise<DerivedE2eeKeyMaterial>>>();

export async function getOrDeriveStoreKeyMaterial(
  store: MobileStoreInternals,
  passphrase: string,
  kdfSaltBase64?: string
): Promise<DerivedE2eeKeyMaterial> {
  if (kdfSaltBase64) {
    const cached = store.derivedKeyCache.get(kdfSaltBase64);
    if (cached) return cached;
    let map = inFlightKeyMaterialByStore.get(store);
    if (!map) {
      map = new Map<string, Promise<DerivedE2eeKeyMaterial>>();
      inFlightKeyMaterialByStore.set(store, map);
    }
    const flightKey = `${passphrase}\0${kdfSaltBase64}`;
    const existing = map.get(flightKey);
    if (existing) return existing;
    const promise = deriveE2eeKeyMaterial(passphrase, kdfSaltBase64)
      .then((derived) => {
        store.derivedKeyCache.set(derived.kdfSaltBase64, derived);
        return derived;
      })
      .finally(() => {
        if (map?.get(flightKey) === promise) map.delete(flightKey);
      });
    map.set(flightKey, promise);
    return promise;
  }
  const derived = await deriveE2eeKeyMaterial(passphrase, kdfSaltBase64);
  store.derivedKeyCache.set(derived.kdfSaltBase64, derived);
  return derived;
}

export async function enqueuePreLoginStateIntoOutbox(store: MobileStoreInternals): Promise<void> {
  const ts = store.calibratedNowMs();

  for (const [slotId, cred] of Object.entries(store.snapshot.directCredentials)) {
    if (!cred?.apiKey) continue;
    const key = `provider:${slotId}`;
    if (!store.snapshot.itemTimestamps[key] && !store.outboxItems.has(key)) {
      recordStoreLocalLwwAndEnqueue(store, {
        itemKind: 'provider',
        itemKey: slotId,
        payload: cred,
        calibratedTsMs: cred.updatedAt || ts
      });
    }
  }

  for (const sk of store.snapshot.globalSkills) {
    const key = `skill:${sk.slug}`;
    if (!store.snapshot.itemTimestamps[key] && !store.outboxItems.has(key)) {
      recordStoreLocalLwwAndEnqueue(store, {
        itemKind: 'skill',
        itemKey: sk.slug,
        payload: sk,
        calibratedTsMs: sk.updatedAt || ts
      });
    }
  }

  if (
    store.snapshot.globalMemory.trim() &&
    !store.snapshot.itemTimestamps['memory:global'] &&
    !store.outboxItems.has('memory:global')
  ) {
    recordStoreLocalLwwAndEnqueue(store, {
      itemKind: 'memory',
      itemKey: 'global',
      payload: {
        content: store.snapshot.globalMemory,
        updatedAt: store.snapshot.globalMemoryUpdatedAt || ts
      } satisfies SyncedMemoryItemPayload,
      calibratedTsMs: store.snapshot.globalMemoryUpdatedAt || ts
    });
  }

  for (const sessMeta of store.snapshot.standaloneSessions) {
    if (store.deletedConversationIds.has(sessMeta.sessionId)) continue;
    if (sessMeta.transcriptLoaded === false && (sessMeta.messageCount ?? 0) > 0) {
      await store.ensureConversationLoaded(sessMeta.sessionId);
    }
  }

  for (const session of store.snapshot.standaloneSessions) {
    if (store.deletedConversationIds.has(session.sessionId)) continue;
    if (session.messages.length === 0) continue;
    const metaKey = `conversation_meta:${session.sessionId}`;
    if (!store.snapshot.itemTimestamps[metaKey] && !store.outboxItems.has(metaKey)) {
      recordStoreLocalLwwAndEnqueue(store, {
        itemKind: 'conversation_meta',
        itemKey: session.sessionId,
        payload: buildStoreConversationMetaPayload(store, session, session.updatedAt || ts),
        calibratedTsMs: session.updatedAt || ts
      });
    }
    if (session.stateCard) {
      const cardItemKey = `card:${session.sessionId}`;
      const cardComposite = `conversation_state:${cardItemKey}`;
      if (!store.snapshot.itemTimestamps[cardComposite] && !store.outboxItems.has(cardComposite)) {
        recordStoreLocalLwwAndEnqueue(store, {
          itemKind: 'conversation_state',
          itemKey: cardItemKey,
          payload: { conversationId: session.sessionId, card: session.stateCard },
          calibratedTsMs: session.updatedAt || ts
        });
      }
    }
    for (const msg of session.messages) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      if (msg.streaming || store.syncedLocalMessageIds.has(msg.id)) continue;
      store.syncedLocalMessageIds.add(msg.id);
      const msgTs = msg.calibratedTsMs ?? msg.createdAt;
      const originEngineType = msg.originEngineType ?? (session.engineType ? undefined : 'direct');
      const originModelId = msg.originModelId ?? msg.modelId;
      enqueueStoreConversationEvent(store, {
        eventId: msg.id,
        conversationId: session.sessionId,
        eventType: msg.role === 'user' ? 'message.user' : 'message.assistant_result',
        calibratedTsMs: msgTs,
        payload: {
          messageId: msg.id,
          conversationId: session.sessionId,
          role: msg.role,
          text: msg.text,
          ...(msg.modelId ? { modelId: msg.modelId } : {}),
          ...(originEngineType ? { originEngineType } : {}),
          ...(originModelId ? { originModelId } : {}),
          ...(msg.handoffSummary ? { handoffSummary: msg.handoffSummary } : {}),
          calibratedTsMs: msgTs,
          sourceDeviceId: msg.sourceDeviceId ?? store.snapshot.deviceId
        } satisfies SyncedConversationMessagePayload
      });
    }
  }
}

/** Captures current auth epoch, userId, and E2EE passphrase to abort stale in-flight syncs. */
export function createSyncSessionGuard(store: MobileStoreInternals): () => boolean {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const startPassphrase = store.e2eePassphrase;
  return () =>
    store.authEpoch === startEpoch &&
    store.snapshot.authSession?.user?.userId === startUserId &&
    store.e2eePassphrase === startPassphrase;
}

const DECRYPT_YIELD_BATCH_SIZE = 8;

export async function decryptAndHydrateDeltaBatch(
  store: MobileStoreInternals,
  passphrase: string,
  items: readonly CloudSyncItemRecord[],
  events: readonly CloudSyncEventRecord[],
  isSyncActive: () => boolean
): Promise<{
  decryptedItems: Array<{ record: CloudSyncItemRecord; payload: unknown }>;
  decryptedEvents: Array<{ record: CloudSyncEventRecord; payload: unknown }>;
  canonicalSaltBase64?: string;
  canonicalFingerprint?: string;
} | null> {
  let processed = 0;
  let canonicalSaltBase64: string | undefined;
  let canonicalFingerprint: string | undefined;

  const decryptRecord = async <T extends CloudSyncItemRecord | CloudSyncEventRecord>(record: T): Promise<unknown> => {
    const keyMat = await getOrDeriveStoreKeyMaterial(store, passphrase, record.envelope.kdfSaltBase64);
    const payload = await decryptE2eeEnvelope<unknown>(record.envelope, passphrase, { cachedKey: keyMat });
    if (!isSyncActive()) return undefined;
    canonicalSaltBase64 ??= record.envelope.kdfSaltBase64;
    canonicalFingerprint ??= record.envelope.keyFingerprint;
    if (++processed % DECRYPT_YIELD_BATCH_SIZE === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!isSyncActive()) return undefined;
    }
    return payload;
  };

  const decryptedItems: Array<{ record: CloudSyncItemRecord; payload: unknown }> = [];
  for (const item of items) {
    const payload = await decryptRecord(item);
    if (!isSyncActive()) return null;
    decryptedItems.push({ record: item, payload });
  }
  const decryptedEvents: Array<{ record: CloudSyncEventRecord; payload: unknown }> = [];
  for (const ev of events) {
    const payload = await decryptRecord(ev);
    if (!isSyncActive()) return null;
    decryptedEvents.push({ record: ev, payload });
  }
  for (const convId of collectReferencedConvIds(items, events, store.deletedConversationIds)) {
    await store.ensureConversationLoaded(convId);
    if (!isSyncActive()) return null;
  }
  return isSyncActive() ? { decryptedItems, decryptedEvents, canonicalSaltBase64, canonicalFingerprint } : null;
}
