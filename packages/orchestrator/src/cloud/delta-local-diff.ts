import {
  buildScopedModelKey,
  type CloudSyncItemKind,
  type SyncedConversationMessagePayload
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import { captureConversationMetaPayload } from './delta-apply-events.js';
import {
  auditConversationForCloudSync,
  sanitizePlanForCloudWithAudit,
  sanitizeStateCardForCloudWithAudit
} from './delta-clearance.js';
import { loadCloudClearanceMaps } from './delta-state-plan.js';
import { compareLwwTimestamps, stripCanonicalMessagesForSync } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import {
  computePayloadDigest,
  itemCompositeKey,
  type CloudKnowledgeClearanceReader,
  type CloudStateCardAnchorAccess,
  type LwwVersionStamp,
  type PendingOutboxEventEntry,
  type PendingOutboxItemEntry
} from './types.js';

export interface DeltaOutboxBuffers {
  pendingItemOutbox: Map<string, PendingOutboxItemEntry>;
  pendingEventOutbox: PendingOutboxEventEntry[];
  pendingOutboxEventIds: Set<string>;
}

export interface DeltaLocalDiffContext {
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  anchors?: CloudStateCardAnchorAccess;
  knowledge?: CloudKnowledgeClearanceReader;
  activeStandaloneRunText?: ReadonlyMap<string, { agentId: string; text: string }>;
  isAgentRunActive?: (agentId: string) => boolean;
  stateStore: CloudStateStore;
  outbox: DeltaOutboxBuffers;
  assertActive?: () => void;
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

  if (pending) {
    if ((pending.deleted === true) === deleted && pending.digest === digest) return;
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
    stateStore.hasAppliedEventId(entry.eventId) ||
    outbox.pendingOutboxEventIds.has(entry.eventId)
  ) {
    return;
  }
  outbox.pendingOutboxEventIds.add(entry.eventId);
  outbox.pendingEventOutbox.push(entry);
}

export async function enqueueLocalStateDiffs(ctx: DeltaLocalDiffContext): Promise<void> {
  ctx.assertActive?.();
  const { orchestrator, providerVault, runtimeSettings, skillsManager, stateStore, outbox } = ctx;

  // 1. Providers (skip diffing/tombstones when vault is locked or corrupt to prevent wiping cloud credentials)
  if (providerVault.getVaultState() === 'ready') {
    const exportedCreds = providerVault.exportSyncCredentials();
    const currentProviderKeys = new Set<string>();
    for (const [accountId, cred] of Object.entries(exportedCreds.accounts)) {
      currentProviderKeys.add(accountId);
      stageItemIfChanged(stateStore, outbox, 'provider', accountId, cred);
    }
    for (const composite of new Set([...Object.keys(stateStore.current.itemDigests), ...outbox.pendingItemOutbox.keys()])) {
      if (composite.startsWith('provider:')) {
        const key = composite.slice('provider:'.length);
        if (!currentProviderKeys.has(key)) stageItemIfChanged(stateStore, outbox, 'provider', key, { deleted: true }, { deleted: true });
      }
    }
  }

  // 2. Models & 3. Preferences
  if (runtimeSettings) {
    const currentModelKeys = new Set<string>();
    for (const item of runtimeSettings.listConfiguredModels()) {
      const key = buildScopedModelKey({
        modelId: item.modelId,
        providerId: item.providerId,
        provider: item.provider,
        dialect: item.dialect,
        baseUrl: item.baseUrl
      });
      currentModelKeys.add(key);
      stageItemIfChanged(stateStore, outbox, 'model', key, item);
    }
    for (const composite of new Set([...Object.keys(stateStore.current.itemDigests), ...outbox.pendingItemOutbox.keys()])) {
      if (composite.startsWith('model:')) {
        const key = composite.slice('model:'.length);
        if (!currentModelKeys.has(key)) stageItemIfChanged(stateStore, outbox, 'model', key, { modelId: key }, { deleted: true });
      }
    }

    stageItemIfChanged(stateStore, outbox, 'preference', 'general', {
      generalPreferences: runtimeSettings.getGeneralPreferences()
    });
    stageItemIfChanged(stateStore, outbox, 'preference', 'permissions', {
      permissionPolicy: runtimeSettings.getPermissionPolicy()
    });
    stageItemIfChanged(stateStore, outbox, 'preference', 'embedding', {
      embeddingConfig: runtimeSettings.getEmbeddingConfig()
    });
  }

  // 4. Skills & Memory
  if (skillsManager) {
    ctx.assertActive?.();
    const listed = await skillsManager.listSkills({ scope: 'global' });
    ctx.assertActive?.();
    const currentSkillKeys = new Set<string>();
    for (const summary of listed.skills) {
      ctx.assertActive?.();
      const detail = await skillsManager
        .getSkill({ id: summary.id })
        .then((r) => r.skill)
        .catch(() => undefined);
      ctx.assertActive?.();
      if (detail) {
        currentSkillKeys.add(detail.slug);
        stageItemIfChanged(stateStore, outbox, 'skill', detail.slug, {
          slug: detail.slug,
          name: detail.name,
          description: detail.description,
          enabled: detail.enabled,
          content: detail.content
        });
      }
    }
    ctx.assertActive?.();
    for (const composite of new Set([...Object.keys(stateStore.current.itemDigests), ...outbox.pendingItemOutbox.keys()])) {
      if (composite.startsWith('skill:')) {
        const slug = composite.slice('skill:'.length);
        if (!currentSkillKeys.has(slug)) stageItemIfChanged(stateStore, outbox, 'skill', slug, { slug }, { deleted: true });
      }
    }

    stageItemIfChanged(stateStore, outbox, 'memory', 'global', {
      content: listed.globalMemory
    });
  }

  // 5. Standalone Conversations, StateCards, Plans & Stripped Messages (`__general__`)
  ctx.assertActive?.();
  const generalWorkspaceRoot = orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)?.workspaceRoot;
  const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
  ctx.assertActive?.();
  const standaloneAgents = orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID);
  const activeConvIds = new Set<string>();
  for (const agent of standaloneAgents) {
    ctx.assertActive?.();
    activeConvIds.add(agent.agentId);
    const metaPayload = captureConversationMetaPayload(orchestrator, agent);
    if (metaPayload) {
      stageItemIfChanged(stateStore, outbox, 'conversation_meta', agent.agentId, metaPayload);
    }

    // P0-1 + P1-3: Skip pushing StateCard, Plan, and in-flight messages while a standalone run is active
    // (including pre-persist before WORKING and AWAITING_APPROVAL); `run.finished` audits after durable persist.
    const hasActiveRun =
      agent.lifecycleState === 'WORKING' ||
      agent.lifecycleState === 'AWAITING_APPROVAL' ||
      ctx.isAgentRunActive?.(agent.agentId) === true ||
      (ctx.activeStandaloneRunText !== undefined &&
        [...ctx.activeStandaloneRunText.values()].some((entry) => entry.agentId === agent.agentId));
    if (hasActiveRun) {
      continue;
    }

    const canonicalMessages = orchestrator.store.listAgentMessages(agent.agentId);
    const clearanceAudit = auditConversationForCloudSync(canonicalMessages, clearance);

    if (ctx.anchors?.loadStateCard) {
      const cardItemKey = `card:${agent.agentId}`;
      const cardComposite = itemCompositeKey('conversation_state', cardItemKey);
      const rawCard = await withStateCardLock(
        GENERAL_WORKSPACE_PROJECT_ID,
        agent.agentId,
        () => ctx.anchors!.loadStateCard!(GENERAL_WORKSPACE_PROJECT_ID, agent.agentId)
      ).catch(() => undefined);
      ctx.assertActive?.();
      if (rawCard) {
        const sanitizedCard = sanitizeStateCardForCloudWithAudit(
          rawCard,
          clearanceAudit,
          generalWorkspaceRoot,
          clearance
        );
        stageItemIfChanged(stateStore, outbox, 'conversation_state', cardItemKey, {
          conversationId: agent.agentId,
          card: sanitizedCard
        });
      } else if (
        stateStore.current.itemDigests[cardComposite] !== undefined ||
        (outbox.pendingItemOutbox.get(cardComposite) !== undefined && !outbox.pendingItemOutbox.get(cardComposite)?.deleted)
      ) {
        stageItemIfChanged(stateStore, outbox, 'conversation_state', cardItemKey, { conversationId: agent.agentId, deleted: true }, { deleted: true });
      }
    }

    const planItemKey = `plan:${agent.agentId}`;
    const planComposite = itemCompositeKey('conversation_plan', planItemKey);
    const rawPlan = orchestrator.store.getAgentPlan(agent.agentId);
    if (rawPlan && rawPlan.steps.length > 0) {
      const sanitizedPlan = sanitizePlanForCloudWithAudit(rawPlan, clearanceAudit, generalWorkspaceRoot, clearance);
      stageItemIfChanged(stateStore, outbox, 'conversation_plan', planItemKey, { conversationId: agent.agentId, plan: sanitizedPlan });
    } else if (
      stateStore.current.itemDigests[planComposite] !== undefined ||
      (outbox.pendingItemOutbox.get(planComposite) !== undefined && !outbox.pendingItemOutbox.get(planComposite)?.deleted)
    ) {
      stageItemIfChanged(stateStore, outbox, 'conversation_plan', planItemKey, { conversationId: agent.agentId, deleted: true }, { deleted: true });
    }

    const stripped = stripCanonicalMessagesForSync(clearanceAudit.sanitizedMessages);
    for (const entry of stripped) {
      if (stateStore.hasAppliedEventId(entry.messageId)) {
        continue;
      }
      const calibratedTsMs =
        Number.isFinite(entry.createdAtMs) && entry.createdAtMs > 0
          ? entry.createdAtMs
          : stateStore.nextCalibratedTimestampMs();
      const originEngineType =
        entry.originEngineType ?? (entry.role === 'assistant' ? agent.engineType : undefined);
      const originModelId =
        entry.originModelId ?? (entry.role === 'assistant' ? agent.modelId : undefined);
      const deviceId = stateStore.getDeviceId();
      const msgPayload: SyncedConversationMessagePayload = {
        messageId: entry.messageId,
        conversationId: agent.agentId,
        role: entry.role,
        text: entry.text,
        modelId: originModelId ?? agent.modelId,
        ...(originEngineType !== undefined ? { originEngineType } : {}),
        ...(originModelId !== undefined ? { originModelId } : {}),
        ...(entry.handoffSummary !== undefined ? { handoffSummary: entry.handoffSummary } : {}),
        calibratedTsMs,
        sourceDeviceId: deviceId
      };
      stageConversationEvent(stateStore, outbox, {
        eventId: entry.messageId,
        conversationId: agent.agentId,
        eventType: entry.role === 'user' ? 'message.user' : 'message.assistant_result',
        calibratedTsMs,
        deviceId,
        payload: msgPayload
      });
    }
  }

  const liveMeta = stateStore.current;
  const syncedConvSet = new Set(liveMeta.syncedConversationIds);
  for (let i = outbox.pendingEventOutbox.length - 1; i >= 0; i -= 1) {
    const ev = outbox.pendingEventOutbox[i]!;
    if (ev.eventType !== 'conversation.deleted' && !activeConvIds.has(ev.conversationId)) {
      outbox.pendingEventOutbox.splice(i, 1);
      outbox.pendingOutboxEventIds.delete(ev.eventId);
    }
  }
  const ackedDeletedConvIds = new Set<string>(
    liveMeta.syncedConversationIds.filter((id) => !activeConvIds.has(id))
  );
  for (const [composite, entry] of [...outbox.pendingItemOutbox.entries()]) {
    let convId: string | undefined;
    if (entry.itemKind === 'conversation_meta') convId = entry.itemKey;
    else if (entry.itemKind === 'conversation_state') {
      const raw = entry.itemKey.startsWith('card:') ? entry.itemKey.slice('card:'.length) : entry.itemKey;
      convId = raw.split(':')[0];
    } else if (entry.itemKind === 'conversation_plan') {
      convId = entry.itemKey.startsWith('plan:') ? entry.itemKey.slice('plan:'.length) : entry.itemKey;
    }
    if (!convId || activeConvIds.has(convId)) continue;
    const wasAcked =
      syncedConvSet.has(convId) ||
      Object.hasOwn(liveMeta.itemDigests, composite) ||
      Object.hasOwn(liveMeta.itemVersions, composite);
    if (!wasAcked) {
      outbox.pendingItemOutbox.delete(composite);
    } else {
      ackedDeletedConvIds.add(convId);
    }
  }

  const deviceId = stateStore.getDeviceId();
  for (const prevConvId of ackedDeletedConvIds) {
    const delTs = stateStore.nextCalibratedTimestampMs();
    stageItemIfChanged(stateStore, outbox, 'conversation_meta', prevConvId, { conversationId: prevConvId, deleted: true }, { deleted: true, explicitTsMs: delTs });
    stageItemIfChanged(stateStore, outbox, 'conversation_state', `card:${prevConvId}`, { conversationId: prevConvId, deleted: true }, { deleted: true, explicitTsMs: delTs });
    stageItemIfChanged(stateStore, outbox, 'conversation_plan', `plan:${prevConvId}`, { conversationId: prevConvId, deleted: true }, { deleted: true, explicitTsMs: delTs });
    const alreadyQueuedDelete = outbox.pendingEventOutbox.some(
      (ev) => ev.conversationId === prevConvId && ev.eventType === 'conversation.deleted'
    );
    if (!alreadyQueuedDelete) {
      stageConversationEvent(stateStore, outbox, {
        eventId: `conv_del_${prevConvId}_${delTs}`, conversationId: prevConvId,
        eventType: 'conversation.deleted', calibratedTsMs: delTs, deviceId,
        payload: { conversationId: prevConvId, calibratedTsMs: delTs }
      });
    }
  }
}
