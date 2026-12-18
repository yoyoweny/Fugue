import { deriveE2eeKeyMaterial, type DerivedE2eeKeyMaterial } from '@fugue/client-core';
import type {
  CloudSyncConversationEventType,
  CloudSyncItemKind,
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
    modelId: session.modelId,
    reasoningEffort: session.reasoningEffort,
    createdAtMs: session.createdAt,
    updatedAtMs,
    ...(session.archivedAt !== undefined ? { archived: true } : {})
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

export function enqueuePreLoginStateIntoOutbox(store: MobileStoreInternals): void {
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

  for (const session of store.snapshot.standaloneSessions) {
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
    for (const msg of session.messages) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      if (msg.streaming || store.syncedLocalMessageIds.has(msg.id)) continue;
      store.syncedLocalMessageIds.add(msg.id);
      const msgTs = msg.calibratedTsMs ?? msg.createdAt;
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
          calibratedTsMs: msgTs,
          sourceDeviceId: msg.sourceDeviceId ?? store.snapshot.deviceId
        } satisfies SyncedConversationMessagePayload
      });
    }
  }
}
