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
  let hasAckedStateSection = false;
  if (parsedStateKey && !parsedStateKey.section) {
    for (const sec of ALL_STATE_CARD_SECTIONS) {
      const secComposite = itemCompositeKey('conversation_state', `card:${parsedStateKey.conversationId}:${sec}`);
      if (Object.hasOwn(meta.itemDigests, secComposite) || Object.hasOwn(meta.itemVersions, secComposite)) {
        hasAckedStateSection = true;
        break;
      }
    }
  }

  if (pending) {
    if ((pending.deleted === true) === deleted && pending.digest === digest) return;
  } else {
    if (!deleted && ackedDigest === digest) return;
    if (deleted && ackedDigest === undefined && ackedStamp === undefined && !hasAckedStateSection) return;
  }

  const calibratedTsMs = options?.explicitTsMs ?? stateStore.nextCalibratedTimestampMs();
  const stamp: LwwVersionStamp = { calibratedTsMs, deviceId: meta.deviceId };
  let floorStamp = ackedStamp;
  const raiseFloor = (candidate: LwwVersionStamp | undefined): void => {
    if (candidate && (!floorStamp || compareLwwTimestamps(candidate, floorStamp) > 0)) floorStamp = candidate;
  };
  if (pending) raiseFloor({ calibratedTsMs: pending.calibratedTsMs, deviceId: pending.deviceId });
  if (parsedStateKey && !parsedStateKey.section) {
    for (const sec of ALL_STATE_CARD_SECTIONS) {
      const secComposite = itemCompositeKey('conversation_state', `card:${parsedStateKey.conversationId}:${sec}`);
      raiseFloor(Object.hasOwn(meta.itemVersions, secComposite) ? meta.itemVersions[secComposite] : undefined);
      const pendingSec = outbox.pendingItemOutbox.get(secComposite);
      if (pendingSec) raiseFloor({ calibratedTsMs: pendingSec.calibratedTsMs, deviceId: pendingSec.deviceId });
    }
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
  const { orchestrator, stateStore, outbox, isAgentRunActive, activeStandaloneRunText } = params;
  const standaloneAgents = orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID);
  const activeConvIds = new Set<string>();
  const agentById = new Map<string, (typeof standaloneAgents)[number]>();
  for (const agent of standaloneAgents) {
    activeConvIds.add(agent.agentId);
    agentById.set(agent.agentId, agent);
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
      outbox.pendingItemOutbox.delete(composite);
    }
    if (wasAcked) {
      ackedDeletedConvIds.add(convId);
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
