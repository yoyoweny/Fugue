import type {
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudRelayFrame,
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
import { extractConversationIdFromItemKey } from './delta-state-plan-validation.js';
import {
  compareLwwTimestamps,
  decryptE2eeEnvelope,
  encryptE2eeEnvelope
} from './e2ee-helpers.js';
import type { CloudHttpClient } from './http-client.js';
import type { CloudStateStore } from './state-store.js';
import { itemCompositeKey, type LwwVersionStamp, type UnlockedE2eeState } from './types.js';

export function analyzeIncomingSyncDeltaFrame(
  frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>,
  startCursor: number
): {
  items: CloudSyncItemRecord[];
  events: CloudSyncEventRecord[];
  maxSeq: number | undefined;
  needsFullPull: boolean;
} {
  const items = Array.isArray(frame.items) ? frame.items : [];
  const events = Array.isArray(frame.events) ? frame.events : [];
  const allSeqs = [...items.map((i) => i.seq), ...events.map((e) => e.seq)].filter(
    (s): s is number => typeof s === 'number' && Number.isSafeInteger(s)
  );
  const uniqueSeqs = [...new Set(allSeqs)].sort((a, b) => a - b);
  const minSeq = uniqueSeqs[0];
  const maxSeq = uniqueSeqs[uniqueSeqs.length - 1];
  const hasInternalGap = uniqueSeqs.some((seq, i) => i > 0 && seq > uniqueSeqs[i - 1]! + 1);
  const hasLeadingOrInternalGap = (minSeq !== undefined && minSeq > startCursor + 1) || hasInternalGap;
  const isEmptyHigherSeq = uniqueSeqs.length === 0 && typeof frame.latestSeq === 'number' && frame.latestSeq > startCursor;
  return { items, events, maxSeq, needsFullPull: hasLeadingOrInternalGap || isEmptyHigherSeq };
}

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
): Promise<{ hasRetryableFailure: boolean; hasRetryableProviderFailure: boolean }> {
  const hasWork = items.length > 0 || events.length > 0;
  if (ctx.isClosed?.()) {
    throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
  }
  let unlocked = ctx.getUnlockedE2ee();
  if (!unlocked) {
    if (hasWork) {
      throw new OrchestratorValidationError('E2EE_LOCKED: Cloud sync locked during delta apply.');
    }
    return { hasRetryableFailure: false, hasRetryableProviderFailure: false };
  }
  if (!hasWork) {
    return { hasRetryableFailure: false, hasRetryableProviderFailure: false };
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
    decryptedEvents.push({ record, payload: dec.payload });
  }

  assertActive();
  ctx.setUnlockedE2ee(unlocked);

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
  let hasRetryableProviderFailure = false;
  const trackedItemsCtx: DeltaApplyItemsContext = {
    ...ctx.applyItemsCtx,
    assertActive,
    onRetryableFailure: (itemKind, itemKey) => {
      hasRetryableFailure = true;
      if (itemKind === 'provider') hasRetryableProviderFailure = true;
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
  return { hasRetryableFailure, hasRetryableProviderFailure };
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
  const ackByComposite = new Map<string, NonNullable<CloudDeltaPushResponse['itemAcks']>[number]>();
  let sawLwwRejection = false;
  for (const ack of res.itemAcks ?? []) {
    const composite = itemCompositeKey(ack.itemKind, ack.itemKey);
    ackByComposite.set(composite, ack);
    if (!ack.applied) {
      sawLwwRejection = true;
    }
  }
  for (const [composite, pushed] of itemEntries) {
    const ack = ackByComposite.get(composite);
    const wasApplied = ackByComposite.size === 0 ? true : ack?.applied === true;
    if (wasApplied) {
      const ackStamp: LwwVersionStamp = ack
        ? { calibratedTsMs: ack.winnerTsMs, deviceId: ack.winnerDeviceId }
        : { calibratedTsMs: pushed.calibratedTsMs, deviceId: pushed.deviceId };
      const prevStamp = Object.hasOwn(liveMeta.itemVersions, composite)
        ? liveMeta.itemVersions[composite]
        : undefined;
      if (!prevStamp || compareLwwTimestamps(ackStamp, prevStamp) >= 0) {
        liveMeta.itemVersions[composite] = ackStamp;
        if (pushed.deleted) {
          delete liveMeta.itemDigests[composite];
        } else {
          liveMeta.itemDigests[composite] = pushed.digest;
        }
      }
      const ackConvId = extractConversationIdFromItemKey(pushed.itemKind, pushed.itemKey);
      if (pushed.itemKind === 'conversation_meta' && pushed.deleted) {
        ctx.stateStore.markConversationDeletedInMemory(pushed.itemKey);
        liveMeta.syncedConversationIds = liveMeta.syncedConversationIds.filter((id) => id !== pushed.itemKey);
      } else if (
        !pushed.deleted &&
        ackConvId &&
        !ctx.stateStore.hasDeletedConversationId(ackConvId) &&
        !liveMeta.syncedConversationIds.includes(ackConvId)
      ) {
        liveMeta.syncedConversationIds.push(ackConvId);
      }
    } else if (ack && pushed.deleted) {
      ctx.stateStore.bumpLastIssuedCalibratedTsMs(ack.winnerTsMs);
    }
    if (ackByComposite.size === 0 || ackByComposite.has(composite)) {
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
      if (pushedEvent.eventType === 'conversation.deleted') {
        ctx.stateStore.markConversationDeletedInMemory(pushedEvent.conversationId);
        liveMeta.syncedConversationIds = liveMeta.syncedConversationIds.filter(
          (id) => id !== pushedEvent.conversationId
        );
      } else if (
        (pushedEvent.eventType === 'message.user' ||
          pushedEvent.eventType === 'message.assistant_result') &&
        !ctx.stateStore.hasDeletedConversationId(pushedEvent.conversationId)
      ) {
        if (!liveMeta.syncedConversationIds.includes(pushedEvent.conversationId)) {
          liveMeta.syncedConversationIds.push(pushedEvent.conversationId);
        }
      }
      pendingOutboxEventIds.delete(pushedEvent.eventId);
      const idx = pendingEventOutbox.indexOf(pushedEvent);
      if (idx >= 0) {
        pendingEventOutbox.splice(idx, 1);
      }
    }
  }

  return { sawLwwRejection };
}
