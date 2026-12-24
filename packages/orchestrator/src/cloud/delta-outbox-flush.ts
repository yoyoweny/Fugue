import type {
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudSyncEventPushInput,
  CloudSyncItemPushInput
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  markOversizedEventSkipped,
  markOversizedItemSkipped,
  type DeltaOutboxBuffers
} from './delta-outbox-scrub.js';
import { extractConversationIdFromItemKey } from './delta-state-plan-validation.js';
import { compareLwwTimestamps, encryptE2eeEnvelope } from './e2ee-helpers.js';
import type { CloudHttpClient } from './http-client.js';
import type { CloudStateStore } from './state-store.js';
import {
  CloudHttpStatusError,
  itemCompositeKey,
  type LwwVersionStamp,
  type PendingOutboxEventEntry,
  type PendingOutboxItemEntry,
  type UnlockedE2eeState
} from './types.js';

export const MAX_DELTA_PUSH_BATCH_ENTRIES = 50;
export const MAX_DELTA_PUSH_BATCH_BYTES = 512 * 1024;
const BATCH_ENVELOPE_OVERHEAD_BYTES = 256;

export interface DeltaOutboxFlushContext {
  isClosed?: () => boolean;
  stateStore: CloudStateStore;
  httpClient: CloudHttpClient;
  outbox: DeltaOutboxBuffers;
  getUnlockedE2ee: () => UnlockedE2eeState | undefined;
  markDeltaSupported: () => void;
  onOversizedEntrySkipped?: (detail: string) => void;
  maxBatchEntries?: number;
  maxBatchBytes?: number;
}

type OutboxPushUnit =
  | {
      kind: 'item';
      composite: string;
      entry: PendingOutboxItemEntry;
      wire: CloudSyncItemPushInput;
      bytes: number;
    }
  | {
      kind: 'event';
      entry: PendingOutboxEventEntry;
      wire: CloudSyncEventPushInput;
      bytes: number;
    };

function buildPushRequest(
  deviceId: string,
  clientSentAtMs: number,
  units: readonly OutboxPushUnit[]
): CloudDeltaPushRequest {
  const items: CloudSyncItemPushInput[] = [];
  const events: CloudSyncEventPushInput[] = [];
  for (const unit of units) {
    if (unit.kind === 'item') items.push(unit.wire);
    else events.push(unit.wire);
  }
  return {
    deviceId,
    clientSentAtMs,
    ...(items.length > 0 ? { items } : {}),
    ...(events.length > 0 ? { events } : {})
  };
}

function partitionOutboxUnits(
  units: readonly OutboxPushUnit[],
  maxEntries: number,
  maxBytes: number
): OutboxPushUnit[][] {
  const batches: OutboxPushUnit[][] = [];
  let current: OutboxPushUnit[] = [];
  let currentBytes = BATCH_ENVELOPE_OVERHEAD_BYTES;
  for (const unit of units) {
    const wouldExceedEntries = current.length >= maxEntries;
    const wouldExceedBytes =
      current.length > 0 && currentBytes + unit.bytes > maxBytes;
    if (wouldExceedEntries || wouldExceedBytes) {
      batches.push(current);
      current = [];
      currentBytes = BATCH_ENVELOPE_OVERHEAD_BYTES;
    }
    current.push(unit);
    currentBytes += unit.bytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function dropOversizedUnitFromOutbox(
  outbox: DeltaOutboxBuffers,
  unit: OutboxPushUnit
): string {
  if (unit.kind === 'item') {
    if (outbox.pendingItemOutbox.get(unit.composite) === unit.entry) {
      outbox.pendingItemOutbox.delete(unit.composite);
    }
    markOversizedItemSkipped(outbox, unit.composite, unit.entry.digest);
    return `item:${unit.composite} (${unit.bytes} bytes)`;
  }
  outbox.pendingOutboxEventIds.delete(unit.entry.eventId);
  const idx = outbox.pendingEventOutbox.indexOf(unit.entry);
  if (idx >= 0) outbox.pendingEventOutbox.splice(idx, 1);
  markOversizedEventSkipped(outbox, unit.entry.eventId);
  return `event:${unit.entry.eventId} (${unit.bytes} bytes)`;
}

function applyBatchAcks(
  ctx: DeltaOutboxFlushContext,
  units: readonly OutboxPushUnit[],
  res: CloudDeltaPushResponse
): boolean {
  const { pendingItemOutbox, pendingEventOutbox, pendingOutboxEventIds } = ctx.outbox;
  const liveMeta = ctx.stateStore.current;
  const ackByComposite = new Map<
    string,
    NonNullable<CloudDeltaPushResponse['itemAcks']>[number]
  >();
  let sawLwwRejection = false;
  for (const ack of res.itemAcks ?? []) {
    const composite = itemCompositeKey(ack.itemKind, ack.itemKey);
    ackByComposite.set(composite, ack);
    if (!ack.applied) sawLwwRejection = true;
  }
  const ackedEventIds = new Set<string>((res.eventAcks ?? []).map((a) => a.eventId));

  for (const unit of units) {
    if (unit.kind === 'item') {
      const { composite, entry: pushed } = unit;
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
          if (pushed.deleted) delete liveMeta.itemDigests[composite];
          else liveMeta.itemDigests[composite] = pushed.digest;
        }
        const ackConvId = extractConversationIdFromItemKey(pushed.itemKind, pushed.itemKey);
        if (pushed.itemKind === 'conversation_meta' && pushed.deleted) {
          ctx.stateStore.markConversationDeletedInMemory(pushed.itemKey);
          liveMeta.syncedConversationIds = liveMeta.syncedConversationIds.filter(
            (id) => id !== pushed.itemKey
          );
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
        if (pendingItemOutbox.get(composite) === pushed) {
          pendingItemOutbox.delete(composite);
        }
      }
      continue;
    }

    const pushedEvent = unit.entry;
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
        !ctx.stateStore.hasDeletedConversationId(pushedEvent.conversationId) &&
        !liveMeta.syncedConversationIds.includes(pushedEvent.conversationId)
      ) {
        liveMeta.syncedConversationIds.push(pushedEvent.conversationId);
      }
      pendingOutboxEventIds.delete(pushedEvent.eventId);
      const idx = pendingEventOutbox.indexOf(pushedEvent);
      if (idx >= 0) pendingEventOutbox.splice(idx, 1);
    }
  }
  return sawLwwRejection;
}

export async function flushDeltaOutboxBatch(
  ctx: DeltaOutboxFlushContext
): Promise<{ sawLwwRejection: boolean; skippedOversized: string[] }> {
  if (ctx.isClosed?.()) {
    throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
  }
  const activeE2ee = ctx.getUnlockedE2ee();
  if (!activeE2ee || !ctx.httpClient.safeGetCloudSession()) {
    return { sawLwwRejection: false, skippedOversized: [] };
  }
  const { pendingItemOutbox, pendingEventOutbox } = ctx.outbox;
  if (pendingItemOutbox.size === 0 && pendingEventOutbox.length === 0) {
    return { sawLwwRejection: false, skippedOversized: [] };
  }

  const deviceId = ctx.stateStore.getDeviceId();
  const maxEntries = Math.max(1, ctx.maxBatchEntries ?? MAX_DELTA_PUSH_BATCH_ENTRIES);
  const maxBytes = Math.max(1024, ctx.maxBatchBytes ?? MAX_DELTA_PUSH_BATCH_BYTES);

  const units: OutboxPushUnit[] = [];
  for (const [composite, entry] of pendingItemOutbox.entries()) {
    const wire: CloudSyncItemPushInput = {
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
    };
    units.push({
      kind: 'item',
      composite,
      entry,
      wire,
      bytes: Buffer.byteLength(JSON.stringify(wire), 'utf8') + 1
    });
  }
  for (const entry of [...pendingEventOutbox]) {
    const wire: CloudSyncEventPushInput = {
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
    };
    units.push({
      kind: 'event',
      entry,
      wire,
      bytes: Buffer.byteLength(JSON.stringify(wire), 'utf8') + 1
    });
  }

  let sawLwwRejection = false;
  const skippedOversized: string[] = [];

  const pushWithBisect = async (batch: OutboxPushUnit[]): Promise<void> => {
    if (batch.length === 0) return;
    if (ctx.isClosed?.()) {
      throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
    }
    if (!ctx.getUnlockedE2ee()) {
      throw new OrchestratorValidationError('E2EE_LOCKED: Cloud sync locked during delta push.');
    }
    const reqBody = buildPushRequest(deviceId, ctx.stateStore.calibratedNowMs(), batch);
    try {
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
      if (applyBatchAcks(ctx, batch, res)) sawLwwRejection = true;
    } catch (err) {
      if (err instanceof CloudHttpStatusError && err.status === 413) {
        if (batch.length > 1) {
          const mid = Math.floor(batch.length / 2);
          await pushWithBisect(batch.slice(0, mid));
          await pushWithBisect(batch.slice(mid));
          return;
        }
        const single = batch[0]!;
        const desc = dropOversizedUnitFromOutbox(ctx.outbox, single);
        const detail = `PAYLOAD_TOO_LARGE: Isolated oversized delta entry ${desc}${err.maxBytes ? ` (server maxBytes=${err.maxBytes})` : ''}.`;
        skippedOversized.push(detail);
        ctx.onOversizedEntrySkipped?.(detail);
        return;
      }
      throw err;
    }
  };

  for (const batch of partitionOutboxUnits(units, maxEntries, maxBytes)) {
    await pushWithBisect(batch);
  }
  return { sawLwwRejection, skippedOversized };
}
