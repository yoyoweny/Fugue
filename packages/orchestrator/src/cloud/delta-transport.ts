import type {
  CloudRelayFrame,
  CloudSyncEventRecord,
  CloudSyncItemRecord
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  applyIncomingConversationEvent,
  type DeltaApplyEventsContext
} from './delta-apply-events.js';
import { applyIncomingLwwItem, type DeltaApplyItemsContext } from './delta-apply-items.js';
import {
  compareLwwTimestamps,
  decryptE2eeEnvelope
} from './e2ee-helpers.js';
import type { UnlockedE2eeState } from './types.js';

export {
  flushDeltaOutboxBatch,
  MAX_DELTA_PUSH_BATCH_BYTES,
  MAX_DELTA_PUSH_BATCH_ENTRIES,
  type DeltaOutboxFlushContext
} from './delta-outbox-flush.js';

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
