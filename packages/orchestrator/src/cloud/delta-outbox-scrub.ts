import type { CloudSyncItemKind } from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { extractConversationIdFromItemKey, parseConversationStateItemKey } from './delta-state-plan-validation.js';
import { compareLwwTimestamps } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import {
  computePayloadDigest,
  itemCompositeKey,
  type LwwVersionStamp,
  type PendingOutboxEventEntry,
  type PendingOutboxItemEntry
} from './types.js';

export interface DeltaOutboxBuffers {
  pendingItemOutbox: Map<string, PendingOutboxItemEntry>;
  pendingEventOutbox: PendingOutboxEventEntry[];
  pendingOutboxEventIds: Set<string>;
  /** Digest table of single-item 413 oversized entries skipped until local content changes (`P2-1`). */
  oversizedItemDigests?: Map<string, string>;
  /** Event IDs of single-event 413 oversized entries skipped from repeated upload retries (`P2-1`). */
  oversizedEventIds?: Set<string>;
}

const fallbackOversizedItemsByOutbox = new WeakMap<DeltaOutboxBuffers, Map<string, string>>();
const fallbackOversizedEventsByOutbox = new WeakMap<DeltaOutboxBuffers, Set<string>>();

function getOversizedItemDigests(outbox: DeltaOutboxBuffers): Map<string, string> {
  if (outbox.oversizedItemDigests) return outbox.oversizedItemDigests;
  let map = fallbackOversizedItemsByOutbox.get(outbox);
  if (!map) {
    map = new Map<string, string>();
    fallbackOversizedItemsByOutbox.set(outbox, map);
  }
  return map;
}

function getOversizedEventIds(outbox: DeltaOutboxBuffers): Set<string> {
  if (outbox.oversizedEventIds) return outbox.oversizedEventIds;
  let set = fallbackOversizedEventsByOutbox.get(outbox);
  if (!set) {
    set = new Set<string>();
    fallbackOversizedEventsByOutbox.set(outbox, set);
  }
  return set;
}

export function markOversizedItemSkipped(
  outbox: DeltaOutboxBuffers,
  composite: string,
  digest: string
): void {
  getOversizedItemDigests(outbox).set(composite, digest);
}

export function markOversizedEventSkipped(outbox: DeltaOutboxBuffers, eventId: string): void {
  getOversizedEventIds(outbox).add(eventId);
}

export function isOversizedItemSkipped(
  outbox: DeltaOutboxBuffers,
  composite: string,
  digest: string
): boolean {
  const skipped = getOversizedItemDigests(outbox);
  const prev = skipped.get(composite);
  if (prev === undefined) return false;
  if (prev === digest) return true;
  skipped.delete(composite);
  return false;
}

export function isOversizedEventSkipped(outbox: DeltaOutboxBuffers, eventId: string): boolean {
  return getOversizedEventIds(outbox).has(eventId);
}

export function clearOversizedSkipCaches(outbox: DeltaOutboxBuffers): void {
  outbox.oversizedItemDigests?.clear();
  outbox.oversizedEventIds?.clear();
  fallbackOversizedItemsByOutbox.get(outbox)?.clear();
  fallbackOversizedEventsByOutbox.get(outbox)?.clear();
}

export interface ScrubDeletedOutboxParams {
  orchestrator: LocalWorkspaceOrchestrator;
  stateStore: CloudStateStore;
  outbox: DeltaOutboxBuffers;
  isAgentRunActive?: (agentId: string) => boolean;
  activeStandaloneRunText?: ReadonlyMap<string, { agentId: string; text: string }>;
  rewindEpochs?: Map<string, number>;
}

const fallbackRewindEpochsByOutbox = new WeakMap<DeltaOutboxBuffers, Map<string, number>>();

export function resolveObserverRewindEpochs(
  outbox: DeltaOutboxBuffers,
  explicit?: Map<string, number>
): Map<string, number> {
  if (explicit) return explicit;
  let map = fallbackRewindEpochsByOutbox.get(outbox);
  if (!map) {
    map = new Map<string, number>();
    fallbackRewindEpochsByOutbox.set(outbox, map);
  }
  return map;
}

export function hasNewerStandaloneRun(params: {
  agent: { agentId: string; lifecycleState: string };
  runId: string;
  companionRunId: string;
  activeStandaloneRunText: ReadonlyMap<string, { agentId: string }>;
  isAgentRunActive?: (agentId: string) => boolean;
}): boolean {
  const { agent, runId, companionRunId, activeStandaloneRunText, isAgentRunActive } = params;
  if (agent.lifecycleState === 'WORKING' || agent.lifecycleState === 'AWAITING_APPROVAL') return true;
  if (isAgentRunActive?.(agent.agentId) === true) return true;
  for (const [key, entry] of activeStandaloneRunText.entries()) {
    if (entry.agentId === agent.agentId && key !== runId && key !== companionRunId) return true;
  }
  return false;
}

export function stageItemIfChanged(
  stateStore: CloudStateStore,
  outbox: DeltaOutboxBuffers,
  itemKind: CloudSyncItemKind,
  itemKey: string,
  payload: unknown,
  options?: { deleted?: boolean; explicitTsMs?: number }
): void {
  const meta = stateStore.current;
  const composite = itemCompositeKey(itemKind, itemKey);
  const deleted = options?.deleted === true;
  if (!deleted) {
    const convId = extractConversationIdFromItemKey(itemKind, itemKey);
    if (convId && stateStore.hasDeletedConversationId(convId)) return;
  }
  const digest = deleted ? '__deleted__' : computePayloadDigest(payload);
  if (!deleted && isOversizedItemSkipped(outbox, composite, digest)) {
    return;
  }
  const pending = outbox.pendingItemOutbox.get(composite);
  const ackedDigest = Object.hasOwn(meta.itemDigests, composite) ? meta.itemDigests[composite] : undefined;
  const ackedStamp = Object.hasOwn(meta.itemVersions, composite) ? meta.itemVersions[composite] : undefined;

  if (pending) {
    const pendingStamp: LwwVersionStamp = { calibratedTsMs: pending.calibratedTsMs, deviceId: pending.deviceId };
    if (
      (pending.deleted === true) === deleted &&
      pending.digest === digest &&
      (!ackedStamp || compareLwwTimestamps(pendingStamp, ackedStamp) > 0)
    ) {
      return;
    }
  } else {
    if (!deleted && ackedDigest === digest) return;
    if (deleted && ackedDigest === undefined && ackedStamp === undefined) return;
  }

  const calibratedTsMs = options?.explicitTsMs ?? stateStore.nextCalibratedTimestampMs();
  const stamp: LwwVersionStamp = { calibratedTsMs, deviceId: meta.deviceId };
  let floorStamp = ackedStamp;
  if (pending) {
    const pendingStamp: LwwVersionStamp = { calibratedTsMs: pending.calibratedTsMs, deviceId: pending.deviceId };
    if (!floorStamp || compareLwwTimestamps(pendingStamp, floorStamp) > 0) floorStamp = pendingStamp;
  }
  if (floorStamp && compareLwwTimestamps(stamp, floorStamp) <= 0) {
    stamp.calibratedTsMs = floorStamp.calibratedTsMs + 1;
    stateStore.bumpLastIssuedCalibratedTsMs(stamp.calibratedTsMs);
  }

  // Never mutate `meta.itemVersions` or `meta.itemDigests` during local staging;
  // only server ACK (or applied remote delta) commits them so failed pushes never lose edits/deletes.
  outbox.pendingItemOutbox.set(composite, {
    itemKind, itemKey, calibratedTsMs: stamp.calibratedTsMs, deviceId: meta.deviceId,
    ...(deleted ? { deleted: true } : {}), payload, digest
  });
}

export function stageConversationEvent(
  stateStore: CloudStateStore,
  outbox: DeltaOutboxBuffers,
  entry: PendingOutboxEventEntry
): void {
  if (
    entry.eventType !== 'conversation.deleted' &&
    stateStore.hasDeletedConversationId(entry.conversationId)
  ) {
    return;
  }
  if (
    stateStore.hasAppliedEventId(entry.eventId) ||
    outbox.pendingOutboxEventIds.has(entry.eventId) ||
    isOversizedEventSkipped(outbox, entry.eventId)
  ) {
    return;
  }
  outbox.pendingOutboxEventIds.add(entry.eventId);
  outbox.pendingEventOutbox.push(entry);
}

export function scrubRewoundAgentEvents(
  orchestrator: LocalWorkspaceOrchestrator,
  outbox: DeltaOutboxBuffers,
  agentId: string
): void {
  const liveMsgIds = new Set(orchestrator.store.listAgentMessages(agentId).map((m) => m.id));
  for (let i = outbox.pendingEventOutbox.length - 1; i >= 0; i -= 1) {
    const ev = outbox.pendingEventOutbox[i]!;
    if (
      ev.conversationId === agentId &&
      (ev.eventType === 'message.user' || ev.eventType === 'message.assistant_result') &&
      !liveMsgIds.has(ev.eventId)
    ) {
      outbox.pendingEventOutbox.splice(i, 1);
      outbox.pendingOutboxEventIds.delete(ev.eventId);
    }
  }
  // `rewind-service` deletes the agent's disk StateCard; purge any pre-rewind live whole-card item.
  for (const [composite, entry] of [...outbox.pendingItemOutbox.entries()]) {
    if (entry.itemKind !== 'conversation_state' || entry.deleted === true) continue;
    if (parseConversationStateItemKey(entry.itemKey) === agentId) {
      outbox.pendingItemOutbox.delete(composite);
    }
  }
}

export function scrubDeletedOutboxEntries(params: ScrubDeletedOutboxParams): {
  activeConvIds: Set<string>;
  ackedDeletedConvIds: Set<string>;
} {
  const { orchestrator, stateStore, outbox, isAgentRunActive, activeStandaloneRunText, rewindEpochs } = params;
  const standaloneAgents = orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID);
  const activeConvIds = new Set<string>();
  const agentById = new Map<string, (typeof standaloneAgents)[number]>();
  for (const agent of standaloneAgents) {
    activeConvIds.add(agent.agentId);
    agentById.set(agent.agentId, agent);
  }
  if (rewindEpochs) {
    for (const agentId of [...rewindEpochs.keys()]) {
      if (!activeConvIds.has(agentId)) rewindEpochs.delete(agentId);
    }
  }

  const hasActiveRun = (agentId: string): boolean => {
    const agent = agentById.get(agentId);
    if (!agent) return false;
    return (
      agent.lifecycleState === 'WORKING' ||
      agent.lifecycleState === 'AWAITING_APPROVAL' ||
      isAgentRunActive?.(agentId) === true ||
      (activeStandaloneRunText !== undefined &&
        [...activeStandaloneRunText.values()].some((entry) => entry.agentId === agentId))
    );
  };

  const liveMsgIdsCache = new Map<string, Set<string>>();
  for (let i = outbox.pendingEventOutbox.length - 1; i >= 0; i -= 1) {
    const ev = outbox.pendingEventOutbox[i]!;
    if (ev.eventType === 'conversation.deleted') continue;
    if (!activeConvIds.has(ev.conversationId) || stateStore.hasDeletedConversationId(ev.conversationId)) {
      if (!activeConvIds.has(ev.conversationId)) stateStore.markConversationDeletedInMemory(ev.conversationId);
      outbox.pendingEventOutbox.splice(i, 1);
      outbox.pendingOutboxEventIds.delete(ev.eventId);
      continue;
    }
    if (
      (ev.eventType === 'message.user' || ev.eventType === 'message.assistant_result') &&
      !hasActiveRun(ev.conversationId)
    ) {
      let liveIds = liveMsgIdsCache.get(ev.conversationId);
      if (!liveIds) {
        liveIds = new Set(orchestrator.store.listAgentMessages(ev.conversationId).map((m) => m.id));
        liveMsgIdsCache.set(ev.conversationId, liveIds);
      }
      if (!liveIds.has(ev.eventId)) {
        outbox.pendingEventOutbox.splice(i, 1);
        outbox.pendingOutboxEventIds.delete(ev.eventId);
      }
    }
  }

  const liveMeta = stateStore.current;
  const syncedConvSet = new Set(liveMeta.syncedConversationIds);
  const ackedDeletedConvIds = new Set<string>(
    liveMeta.syncedConversationIds.filter((id) => !activeConvIds.has(id) || stateStore.hasDeletedConversationId(id))
  );

  const maxScrubbedTsByConv = new Map<string, number>();
  const keptTombstones: Array<{ composite: string; convId: string; calibratedTsMs: number }> = [];
  for (const [composite, entry] of [...outbox.pendingItemOutbox.entries()]) {
    const convId = extractConversationIdFromItemKey(entry.itemKind, entry.itemKey);
    if (!convId || (activeConvIds.has(convId) && !stateStore.hasDeletedConversationId(convId))) continue;

    stateStore.markConversationDeletedInMemory(convId);
    const wasAcked =
      syncedConvSet.has(convId) ||
      Object.hasOwn(liveMeta.itemDigests, composite) ||
      Object.hasOwn(liveMeta.itemVersions, composite);
    if (entry.deleted !== true || !wasAcked) {
      // Never upload live items or never-ACKed tombstones for deleted conversations.
      stateStore.bumpLastIssuedCalibratedTsMs(entry.calibratedTsMs);
      const prevMax = maxScrubbedTsByConv.get(convId);
      if (prevMax === undefined || entry.calibratedTsMs > prevMax) maxScrubbedTsByConv.set(convId, entry.calibratedTsMs);
      outbox.pendingItemOutbox.delete(composite);
    } else {
      keptTombstones.push({ composite, convId, calibratedTsMs: entry.calibratedTsMs });
    }
    if (wasAcked) {
      ackedDeletedConvIds.add(convId);
    }
  }
  for (const kept of keptTombstones) {
    const maxScrubbed = maxScrubbedTsByConv.get(kept.convId);
    if (maxScrubbed !== undefined && kept.calibratedTsMs <= maxScrubbed) {
      outbox.pendingItemOutbox.delete(kept.composite);
      ackedDeletedConvIds.add(kept.convId);
    }
  }

  return { activeConvIds, ackedDeletedConvIds };
}

export function markMissingSyncedConversationsDeleted(
  orchestrator: LocalWorkspaceOrchestrator,
  stateStore: CloudStateStore
): boolean {
  const synced = stateStore.current.syncedConversationIds;
  if (synced.length === 0) return false;
  const activeConvIds = new Set(
    orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID).map((a) => a.agentId)
  );
  let added = false;
  for (const id of synced) {
    if (!activeConvIds.has(id) && stateStore.markConversationDeletedInMemory(id)) {
      added = true;
    }
  }
  return added;
}

export function stageDeletedConversationTombstones(
  stateStore: CloudStateStore,
  outbox: DeltaOutboxBuffers,
  ackedDeletedConvIds: ReadonlySet<string>
): void {
  if (ackedDeletedConvIds.size === 0) return;
  const deviceId = stateStore.getDeviceId();
  for (const prevConvId of ackedDeletedConvIds) {
    stateStore.markConversationDeletedInMemory(prevConvId);
    const delTs = stateStore.nextCalibratedTimestampMs();
    stageItemIfChanged(
      stateStore,
      outbox,
      'conversation_meta',
      prevConvId,
      { conversationId: prevConvId, deleted: true },
      { deleted: true, explicitTsMs: delTs }
    );
    stageItemIfChanged(
      stateStore,
      outbox,
      'conversation_state',
      `card:${prevConvId}`,
      { conversationId: prevConvId, deleted: true },
      { deleted: true, explicitTsMs: delTs }
    );
    stageItemIfChanged(
      stateStore,
      outbox,
      'conversation_plan',
      `plan:${prevConvId}`,
      { conversationId: prevConvId, deleted: true },
      { deleted: true, explicitTsMs: delTs }
    );
    const alreadyQueuedDelete = outbox.pendingEventOutbox.some(
      (ev) => ev.conversationId === prevConvId && ev.eventType === 'conversation.deleted'
    );
    if (!alreadyQueuedDelete) {
      stageConversationEvent(stateStore, outbox, {
        eventId: `conv_del_${prevConvId}_${delTs}`,
        conversationId: prevConvId,
        eventType: 'conversation.deleted',
        calibratedTsMs: delTs,
        deviceId,
        payload: { conversationId: prevConvId, calibratedTsMs: delTs }
      });
    }
  }
}
