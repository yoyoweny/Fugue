import type { CloudSyncItemKind } from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { ALL_STATE_CARD_SECTIONS, parseConversationStateItemKey } from './delta-state-plan-validation.js';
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
  const digest = deleted ? '__deleted__' : computePayloadDigest(payload);
  const pending = outbox.pendingItemOutbox.get(composite);
  const ackedDigest = Object.hasOwn(meta.itemDigests, composite) ? meta.itemDigests[composite] : undefined;
  const ackedStamp = Object.hasOwn(meta.itemVersions, composite) ? meta.itemVersions[composite] : undefined;
  const parsedStateKey = itemKind === 'conversation_state' ? parseConversationStateItemKey(itemKey) : undefined;
  let externalFloorStamp = ackedStamp;
  const raiseExternalFloor = (candidate: LwwVersionStamp | undefined): void => {
    if (candidate && (!externalFloorStamp || compareLwwTimestamps(candidate, externalFloorStamp) > 0)) {
      externalFloorStamp = candidate;
    }
  };
  let hasAckedStateSection = false;
  if (parsedStateKey && !parsedStateKey.section) {
    for (const sec of ALL_STATE_CARD_SECTIONS) {
      const secComposite = itemCompositeKey('conversation_state', `card:${parsedStateKey.conversationId}:${sec}`);
      const secVersion = Object.hasOwn(meta.itemVersions, secComposite) ? meta.itemVersions[secComposite] : undefined;
      if (Object.hasOwn(meta.itemDigests, secComposite) || secVersion !== undefined) {
        hasAckedStateSection = true;
      }
      raiseExternalFloor(secVersion);
      const pendingSec = outbox.pendingItemOutbox.get(secComposite);
      if (pendingSec) raiseExternalFloor({ calibratedTsMs: pendingSec.calibratedTsMs, deviceId: pendingSec.deviceId });
    }
  }

  if (pending) {
    const pendingStamp: LwwVersionStamp = { calibratedTsMs: pending.calibratedTsMs, deviceId: pending.deviceId };
    if (
      (pending.deleted === true) === deleted &&
      pending.digest === digest &&
      (!externalFloorStamp || compareLwwTimestamps(pendingStamp, externalFloorStamp) > 0)
    ) {
      return;
    }
  } else {
    if (!deleted && ackedDigest === digest) return;
    if (deleted && ackedDigest === undefined && ackedStamp === undefined && !hasAckedStateSection) return;
  }

  const calibratedTsMs = options?.explicitTsMs ?? stateStore.nextCalibratedTimestampMs();
  const stamp: LwwVersionStamp = { calibratedTsMs, deviceId: meta.deviceId };
  let floorStamp = externalFloorStamp;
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
    stateStore.hasAppliedEventId(entry.eventId) ||
    outbox.pendingOutboxEventIds.has(entry.eventId)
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
  // `rewind-service` deletes the agent's disk StateCard; purge any pre-rewind live whole/section items.
  for (const [composite, entry] of [...outbox.pendingItemOutbox.entries()]) {
    if (entry.itemKind !== 'conversation_state' || entry.deleted === true) continue;
    const parsed = parseConversationStateItemKey(entry.itemKey);
    if (parsed?.conversationId === agentId) {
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
    if (!activeConvIds.has(ev.conversationId)) {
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
    liveMeta.syncedConversationIds.filter((id) => !activeConvIds.has(id))
  );

  const maxScrubbedTsByConv = new Map<string, number>();
  const keptTombstones: Array<{ composite: string; convId: string; calibratedTsMs: number }> = [];
  for (const [composite, entry] of [...outbox.pendingItemOutbox.entries()]) {
    let convId: string | undefined;
    let isStateSection = false;
    if (entry.itemKind === 'conversation_meta') {
      convId = entry.itemKey;
    } else if (entry.itemKind === 'conversation_state') {
      const parsed = parseConversationStateItemKey(entry.itemKey);
      convId = parsed?.conversationId;
      isStateSection = Boolean(parsed?.section);
    } else if (entry.itemKind === 'conversation_plan') {
      convId = entry.itemKey.startsWith('plan:') ? entry.itemKey.slice('plan:'.length) : entry.itemKey;
    }
    if (!convId || activeConvIds.has(convId)) continue;

    const wasAcked =
      syncedConvSet.has(convId) ||
      Object.hasOwn(liveMeta.itemDigests, composite) ||
      Object.hasOwn(liveMeta.itemVersions, composite);
    if (entry.deleted !== true || isStateSection || !wasAcked) {
      // Never upload live items, residual section keys, or never-ACKed tombstones for deleted conversations.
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

export function stageDeletedConversationTombstones(
  stateStore: CloudStateStore,
  outbox: DeltaOutboxBuffers,
  ackedDeletedConvIds: ReadonlySet<string>
): void {
  if (ackedDeletedConvIds.size === 0) return;
  const deviceId = stateStore.getDeviceId();
  for (const prevConvId of ackedDeletedConvIds) {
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
