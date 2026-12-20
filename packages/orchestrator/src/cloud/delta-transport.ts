import type {
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudSyncEventPushInput,
  CloudSyncEventRecord,
  CloudSyncItemPushInput,
  CloudSyncItemRecord
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  applyIncomingConversationEvent,
  type DeltaApplyEventsContext
} from './delta-apply-events.js';
import { applyIncomingLwwItem, type DeltaApplyItemsContext } from './delta-apply-items.js';
import type { DeltaOutboxBuffers } from './delta-local-diff.js';
import {
  compareLwwTimestamps,
  decryptE2eeEnvelope,
  encryptE2eeEnvelope
} from './e2ee-helpers.js';
import type { CloudHttpClient } from './http-client.js';
import type { CloudStateStore } from './state-store.js';
import { itemCompositeKey, type UnlockedE2eeState } from './types.js';

export interface DeltaBatchContext {
  isClosed?: () => boolean;
  getUnlockedE2ee: () => UnlockedE2eeState | undefined;
  setUnlockedE2ee: (state: UnlockedE2eeState) => void;
  applyItemsCtx: DeltaApplyItemsContext;
  applyEventsCtx: DeltaApplyEventsContext;
}

export async function decryptAndApplyDeltaBatch(
  ctx: DeltaBatchContext,
  items: readonly CloudSyncItemRecord[],
  events: readonly CloudSyncEventRecord[]
): Promise<{ hasRetryableFailure: boolean }> {
  const hasWork = items.length > 0 || events.length > 0;
  if (ctx.isClosed?.()) {
    throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
  }
  let unlocked = ctx.getUnlockedE2ee();
  if (!unlocked) {
    if (hasWork) {
      throw new OrchestratorValidationError('E2EE_LOCKED: Cloud sync locked during delta apply.');
    }
    return { hasRetryableFailure: false };
  }
  if (!hasWork) {
    return { hasRetryableFailure: false };
  }

  const assertActive = (): void => {
    if (ctx.isClosed?.()) {
      throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
    }
    if (!ctx.getUnlockedE2ee()) {
      throw new OrchestratorValidationError('E2EE_LOCKED: Cloud sync locked during delta apply.');
    }
  };

  // Pass 1: Decrypt & authenticate every envelope BEFORE mutating local state so an
  // incorrect passphrase throws `E2EE_PASSPHRASE_MISMATCH` atomically without partial writes.
  const decryptedItems: Array<{ record: CloudSyncItemRecord; payload: unknown }> = [];
  for (const record of items) {
    assertActive();
    const dec: {
      payload: unknown;
      key: Buffer;
      kdfSaltBase64: string;
      keyFingerprint: string;
    } = await decryptE2eeEnvelope({
      envelope: record.envelope,
      passphrase: unlocked.passphrase,
      cachedKey: {
        key: unlocked.key,
        kdfSaltBase64: unlocked.kdfSaltBase64
      }
    });
    assertActive();
    unlocked = {
      passphrase: unlocked.passphrase,
      key: dec.key,
      kdfSaltBase64: dec.kdfSaltBase64,
      keyFingerprint: dec.keyFingerprint
    };
    ctx.setUnlockedE2ee(unlocked);
    decryptedItems.push({ record, payload: dec.payload });
  }

  const decryptedEvents: Array<{ record: CloudSyncEventRecord; payload: unknown }> = [];
  for (const record of events) {
    assertActive();
    const dec: {
      payload: unknown;
      key: Buffer;
      kdfSaltBase64: string;
      keyFingerprint: string;
    } = await decryptE2eeEnvelope({
      envelope: record.envelope,
      passphrase: unlocked.passphrase,
      cachedKey: {
        key: unlocked.key,
        kdfSaltBase64: unlocked.kdfSaltBase64
      }
    });
    assertActive();
    unlocked = {
      passphrase: unlocked.passphrase,
      key: dec.key,
      kdfSaltBase64: dec.kdfSaltBase64,
      keyFingerprint: dec.keyFingerprint
    };
    ctx.setUnlockedE2ee(unlocked);
    decryptedEvents.push({ record, payload: dec.payload });
  }

  assertActive();

  // Pass 2: Apply non-conversation & `conversation_meta` items first so standalone threads exist
  // before events, `conversation_state`, and `conversation_plan` arrive in out-of-order batches.
  const preEventItems = decryptedItems.filter(
    ({ record }) =>
      record.itemKind !== 'conversation_state' && record.itemKind !== 'conversation_plan'
  );
  const postEventStateItems = decryptedItems.filter(
    ({ record }) => record.itemKind === 'conversation_state'
  );
  const postEventPlanItems = decryptedItems.filter(
    ({ record }) => record.itemKind === 'conversation_plan'
  );

  let hasRetryableFailure = false;
  const trackedItemsCtx: DeltaApplyItemsContext = {
    ...ctx.applyItemsCtx,
    assertActive,
    onRetryableFailure: (itemKind, itemKey) => {
      hasRetryableFailure = true;
      ctx.applyItemsCtx.onRetryableFailure?.(itemKind, itemKey);
    }
  };
  const trackedEventsCtx: DeltaApplyEventsContext = {
    ...ctx.applyEventsCtx,
    assertActive
  };

  for (const { record, payload } of preEventItems) {
    assertActive();
    await applyIncomingLwwItem(trackedItemsCtx, record, payload);
    assertActive();
  }

  // Pass 3: Sort conversation events by locale-independent `(calibratedTsMs, deviceId, seq)` and apply idempotently.
  const orderedEvents = [...decryptedEvents].sort((a, b) => {
    const lwwCmp = compareLwwTimestamps(a.record, b.record);
    if (lwwCmp !== 0) {
      return lwwCmp;
    }
    return a.record.seq - b.record.seq;
  });
  for (const { record, payload } of orderedEvents) {
    assertActive();
    await applyIncomingConversationEvent(trackedEventsCtx, record, payload);
    assertActive();
  }

  // Pass 4: Apply `conversation_state` and `conversation_plan` after `conversation_meta` & events.
  for (const { record, payload } of postEventStateItems) {
    assertActive();
    await applyIncomingLwwItem(trackedItemsCtx, record, payload);
    assertActive();
  }
  for (const { record, payload } of postEventPlanItems) {
    assertActive();
    await applyIncomingLwwItem(trackedItemsCtx, record, payload);
    assertActive();
  }
  return { hasRetryableFailure };
}

export interface DeltaOutboxFlushContext {
  isClosed?: () => boolean;
  stateStore: CloudStateStore;
  httpClient: CloudHttpClient;
  outbox: DeltaOutboxBuffers;
  getUnlockedE2ee: () => UnlockedE2eeState | undefined;
  markDeltaSupported: () => void;
}

export async function flushDeltaOutboxBatch(
  ctx: DeltaOutboxFlushContext
): Promise<{ sawLwwRejection: boolean }> {
  if (ctx.isClosed?.()) {
    throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
  }
  const activeE2ee = ctx.getUnlockedE2ee();
  if (!activeE2ee || !ctx.httpClient.safeGetCloudSession()) {
    return { sawLwwRejection: false };
  }
  const { pendingItemOutbox, pendingEventOutbox, pendingOutboxEventIds } = ctx.outbox;
  if (pendingItemOutbox.size === 0 && pendingEventOutbox.length === 0) {
    return { sawLwwRejection: false };
  }

  const deviceId = ctx.stateStore.getDeviceId();
  const itemEntries = Array.from(pendingItemOutbox.entries());
  const eventEntries = [...pendingEventOutbox];

  const itemsPayload: CloudSyncItemPushInput[] = itemEntries.map(([, entry]) => ({
    itemKind: entry.itemKind,
    itemKey: entry.itemKey,
    calibratedTsMs: entry.calibratedTsMs,
    deviceId: entry.deviceId,
    ...(entry.deleted ? { deleted: true } : {}),
    envelope: encryptE2eeEnvelope({
      payload: entry.payload,
      key: activeE2ee.key,
      kdfSaltBase64: activeE2ee.kdfSaltBase64,
      keyFingerprint: activeE2ee.keyFingerprint,
      revision: 1,
      deviceId,
      now: entry.calibratedTsMs
    })
  }));

  const eventsPayload: CloudSyncEventPushInput[] = eventEntries.map((entry) => ({
    eventId: entry.eventId,
    conversationId: entry.conversationId,
    eventType: entry.eventType,
    calibratedTsMs: entry.calibratedTsMs,
    deviceId: entry.deviceId,
    envelope: encryptE2eeEnvelope({
      payload: entry.payload,
      key: activeE2ee.key,
      kdfSaltBase64: activeE2ee.kdfSaltBase64,
      keyFingerprint: activeE2ee.keyFingerprint,
      revision: 1,
      deviceId,
      now: entry.calibratedTsMs
    })
  }));

  const reqBody: CloudDeltaPushRequest = {
    deviceId,
    clientSentAtMs: ctx.stateStore.calibratedNowMs(),
    ...(itemsPayload.length > 0 ? { items: itemsPayload } : {}),
    ...(eventsPayload.length > 0 ? { events: eventsPayload } : {})
  };

  const res = await ctx.httpClient.requestJson<CloudDeltaPushResponse>({
    path: '/v1/delta/push',
    method: 'POST',
    body: reqBody,
    authenticated: true
  });
  if (ctx.isClosed?.()) {
    throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
  }
  if (!ctx.getUnlockedE2ee()) {
    throw new OrchestratorValidationError('E2EE_LOCKED: Cloud sync locked during delta push.');
  }
  ctx.markDeltaSupported();

  const liveMeta = ctx.stateStore.current;
  const ackedItemKeys = new Set<string>();
  let sawLwwRejection = false;
  for (const ack of res.itemAcks ?? []) {
    const composite = itemCompositeKey(ack.itemKind, ack.itemKey);
    ackedItemKeys.add(composite);
    if (ack.applied) {
      liveMeta.itemVersions[composite] = {
        calibratedTsMs: ack.winnerTsMs,
        deviceId: ack.winnerDeviceId
      };
    } else {
      sawLwwRejection = true;
    }
  }
  for (const [composite, pushed] of itemEntries) {
    if (ackedItemKeys.size === 0 || ackedItemKeys.has(composite)) {
      const current = pendingItemOutbox.get(composite);
      if (current === pushed) {
        pendingItemOutbox.delete(composite);
      }
    }
  }

  const ackedEventIds = new Set<string>((res.eventAcks ?? []).map((a) => a.eventId));
  for (const pushedEvent of eventEntries) {
    if (ackedEventIds.size === 0 || ackedEventIds.has(pushedEvent.eventId)) {
      ctx.stateStore.markEventAppliedInMemory(pushedEvent.eventId);
      pendingOutboxEventIds.delete(pushedEvent.eventId);
      const idx = pendingEventOutbox.indexOf(pushedEvent);
      if (idx >= 0) {
        pendingEventOutbox.splice(idx, 1);
      }
    }
  }

  return { sawLwwRejection };
}
