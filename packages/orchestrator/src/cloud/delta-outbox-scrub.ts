import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { DeltaOutboxBuffers } from './delta-local-diff.js';
import { parseConversationStateItemKey } from './delta-state-plan-validation.js';
import type { CloudStateStore } from './state-store.js';

export interface ScrubDeletedOutboxParams {
  orchestrator: LocalWorkspaceOrchestrator;
  stateStore: CloudStateStore;
  outbox: DeltaOutboxBuffers;
  isAgentRunActive?: (agentId: string) => boolean;
  activeStandaloneRunText?: ReadonlyMap<string, { agentId: string; text: string }>;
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
    if (isStateSection) {
      // Whole-card tombstone supersedes every section key for deleted conversations.
      outbox.pendingItemOutbox.delete(composite);
      if (wasAcked) ackedDeletedConvIds.add(convId);
    } else if (!wasAcked) {
      outbox.pendingItemOutbox.delete(composite);
    } else {
      ackedDeletedConvIds.add(convId);
    }
  }

  return { activeConvIds, ackedDeletedConvIds };
}
