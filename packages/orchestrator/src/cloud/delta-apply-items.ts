import type {
  CloudSyncItemKind,
  CloudSyncItemRecord,
  EmbeddingProviderConfig,
  ExecutionPermissionPolicy,
  GeneralUserPreferences,
  ProviderModelConfigItem
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { normalizeProviderId, type LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import {
  applyRemoteConversationMetaItem,
  canApplyConversationMetaRecord,
  captureConversationMetaPayload
} from './delta-apply-events.js';
import {
  applyRemoteConversationPlanItem,
  applyRemoteConversationStateItem,
  canApplyConversationPlanRecord,
  canApplyConversationStateRecord,
  parseConversationPlanItemKey,
  parseConversationStateItemKey,
  shouldAcceptConversationStateTimestamp
} from './delta-state-plan.js';
import { compareLwwTimestamps } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import {
  computePayloadDigest,
  isRecord,
  itemCompositeKey,
  type CloudKnowledgeClearanceReader,
  type CloudStateCardAnchorAccess,
  type LwwVersionStamp,
  type PendingOutboxItemEntry
} from './types.js';

export interface DeltaApplyItemsContext {
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  anchors?: CloudStateCardAnchorAccess;
  knowledge?: CloudKnowledgeClearanceReader;
  stateStore: CloudStateStore;
  pendingItemOutbox: Map<string, PendingOutboxItemEntry>;
  onStandaloneAgentDeleted?: (agentId: string) => Promise<void> | void;
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => void;
}

const IMPLEMENTED_REMOTE_ITEM_KINDS = new Set<CloudSyncItemKind>([
  'provider',
  'model',
  'skill',
  'memory',
  'preference',
  'conversation_meta',
  'conversation_state',
  'conversation_plan'
]);

function normalizeRemoteItemKey(itemKind: CloudSyncItemKind, rawKey: string): string {
  if (itemKind === 'provider') return normalizeProviderId(rawKey) || rawKey.trim();
  if (itemKind === 'conversation_meta') return rawKey.trim();
  if (itemKind === 'memory') return 'global';
  if (itemKind === 'conversation_plan') {
    const parsedConv = parseConversationPlanItemKey(rawKey);
    return parsedConv ? `plan:${parsedConv}` : rawKey.trim();
  }
  if (itemKind === 'conversation_state') {
    const parsedState = parseConversationStateItemKey(rawKey);
    if (parsedState) {
      return parsedState.section
        ? `card:${parsedState.conversationId}:${parsedState.section}`
        : `card:${parsedState.conversationId}`;
    }
    return rawKey.trim();
  }
  return rawKey;
}

export async function applyIncomingLwwItem(
  ctx: DeltaApplyItemsContext,
  record: CloudSyncItemRecord,
  payload: unknown
): Promise<void> {
  if (!IMPLEMENTED_REMOTE_ITEM_KINDS.has(record.itemKind)) {
    return;
  }
  const normalizedItemKey = normalizeRemoteItemKey(record.itemKind, record.itemKey);
  if (record.itemKind === 'conversation_meta' && !canApplyConversationMetaRecord(ctx.orchestrator, normalizedItemKey, payload, Boolean(record.deleted))) return;
  if (record.itemKind === 'conversation_state' && !canApplyConversationStateRecord(ctx.orchestrator, ctx.anchors, normalizedItemKey, payload, Boolean(record.deleted))) return;
  if (record.itemKind === 'conversation_plan' && !canApplyConversationPlanRecord(ctx.orchestrator, normalizedItemKey, payload, Boolean(record.deleted))) return;
  const meta = ctx.stateStore.current;
  const composite = itemCompositeKey(record.itemKind, normalizedItemKey);
  const incomingStamp: LwwVersionStamp = { calibratedTsMs: record.calibratedTsMs, deviceId: record.deviceId };
  if (record.itemKind === 'conversation_state' && !shouldAcceptConversationStateTimestamp(ctx.stateStore, normalizedItemKey, incomingStamp)) return;

  const localStamp = meta.itemVersions[composite];
  if (localStamp && compareLwwTimestamps(incomingStamp, localStamp) <= 0) {
    return;
  }

  const pendingLocal = ctx.pendingItemOutbox.get(composite);
  if (pendingLocal) {
    const pendingStamp: LwwVersionStamp = {
      calibratedTsMs: pendingLocal.calibratedTsMs,
      deviceId: pendingLocal.deviceId
    };
    if (compareLwwTimestamps(incomingStamp, pendingStamp) <= 0) {
      return;
    }
    ctx.pendingItemOutbox.delete(composite);
  }

  // For `conversation_state`, delegate LWW metadata updates to `applyRemoteConversationStateItem`
  // so cross-granularity whole/section/tombstone clocks stay monotonic and never poison each other.
  if (record.itemKind === 'conversation_state') {
    if (record.deviceId === meta.deviceId) {
      meta.itemVersions[composite] = incomingStamp;
      if (record.deleted) delete meta.itemDigests[composite];
      else meta.itemDigests[composite] = computePayloadDigest(payload);
      return;
    }
    await applyRemoteConversationStateItem(
      ctx,
      normalizedItemKey,
      payload,
      Boolean(record.deleted),
      incomingStamp
    );
    return;
  }

  meta.itemVersions[composite] = incomingStamp;
  if (record.deleted) {
    delete meta.itemDigests[composite];
  } else {
    meta.itemDigests[composite] = computePayloadDigest(payload);
  }

  if (record.deviceId === meta.deviceId) {
    return;
  }

  if (record.itemKind === 'provider') {
    await applyRemoteProviderItem(ctx, normalizedItemKey, payload, Boolean(record.deleted));
    return;
  }
  if (record.itemKind === 'model') {
    await applyRemoteModelItem(ctx, normalizedItemKey, payload, Boolean(record.deleted));
    return;
  }
  if (record.itemKind === 'skill') {
    await applyRemoteSkillItem(ctx, normalizedItemKey, payload, Boolean(record.deleted));
    return;
  }
  if (record.itemKind === 'memory') {
    await applyRemoteMemoryItem(ctx, payload, Boolean(record.deleted));
    return;
  }
  if (record.itemKind === 'preference') {
    await applyRemotePreferenceItem(ctx, normalizedItemKey, payload, Boolean(record.deleted));
    return;
  }
  if (record.itemKind === 'conversation_meta') {
    await applyRemoteConversationMetaItem(ctx, normalizedItemKey, payload, Boolean(record.deleted));
    if (!record.deleted) {
      const refreshed = captureConversationMetaPayload(ctx.orchestrator, normalizedItemKey);
      if (refreshed) {
        meta.itemDigests[composite] = computePayloadDigest(refreshed);
      }
    }
    return;
  }
  if (record.itemKind === 'conversation_plan') {
    await applyRemoteConversationPlanItem(ctx, normalizedItemKey, payload, Boolean(record.deleted));
  }
}

async function applyRemoteProviderItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  const accountId = normalizeProviderId(itemKey);
  if (!accountId) {
    return;
  }
  if (deleted) {
    const existing = ctx.providerVault.resolveRawCredentialByAccountId(accountId);
    if (existing) {
      await ctx.providerVault
        .clearCredential(existing.provider, accountId)
        .catch(() => undefined);
    }
    return;
  }
  if (!isRecord(payload) || typeof payload.apiKey !== 'string' || !payload.apiKey.trim()) {
    return;
  }
  await ctx.providerVault
    .importSyncCredentials({
      accounts: {
        [accountId]: payload
      }
    })
    .catch(() => undefined);
  const exported = ctx.providerVault.exportSyncCredentials().accounts[accountId];
  if (exported) {
    ctx.stateStore.current.itemDigests[itemCompositeKey('provider', accountId)] =
      computePayloadDigest(exported);
  }
}

async function applyRemoteModelItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.runtimeSettings) {
    return;
  }
  if (deleted) {
    const modelId =
      isRecord(payload) && typeof payload.modelId === 'string' ? payload.modelId : itemKey;
    await ctx.runtimeSettings.removeConfiguredModel(modelId).catch(() => undefined);
    if (isRecord(payload) && typeof payload.modelId === 'string') {
      ctx.onModelConfigSynced?.(payload as unknown as ProviderModelConfigItem, true);
    }
    return;
  }
  if (!isRecord(payload) || typeof payload.modelId !== 'string') {
    return;
  }
  const saved = await ctx.runtimeSettings
    .upsertConfiguredModel(payload as unknown as ProviderModelConfigItem)
    .catch(() => undefined);
  if (saved) {
    ctx.stateStore.current.itemDigests[itemCompositeKey('model', itemKey)] =
      computePayloadDigest(saved);
    ctx.onModelConfigSynced?.(saved, false);
  }
}

async function applyRemoteSkillItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.skillsManager) {
    return;
  }
  if (deleted) {
    const listed = await ctx.skillsManager.listSkills({ scope: 'global' }).catch(() => undefined);
    const target = listed?.skills.find((s) => s.slug === itemKey || s.id === itemKey);
    if (target) {
      await ctx.skillsManager.deleteSkill({ id: target.id }).catch(() => undefined);
    }
    return;
  }
  if (
    !isRecord(payload) ||
    typeof payload.name !== 'string' ||
    typeof payload.content !== 'string'
  ) {
    return;
  }
  await ctx.skillsManager
    .upsertSkill({
      slug: typeof payload.slug === 'string' ? payload.slug : itemKey,
      name: payload.name,
      ...(typeof payload.description === 'string' ? { description: payload.description } : {}),
      scope: 'global',
      ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {}),
      content: payload.content
    })
    .catch(() => undefined);
}

async function applyRemoteMemoryItem(
  ctx: DeltaApplyItemsContext,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.skillsManager) {
    return;
  }
  const content = deleted
    ? ''
    : typeof payload === 'string'
      ? payload
      : isRecord(payload) && typeof payload.content === 'string'
        ? payload.content
        : undefined;
  if (content === undefined) {
    return;
  }
  await ctx.skillsManager
    .updateMemory({
      scope: 'global',
      content
    })
    .catch(() => undefined);
  ctx.stateStore.current.itemDigests[itemCompositeKey('memory', 'global')] =
    computePayloadDigest({ content });
}

async function applyRemotePreferenceItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.runtimeSettings || deleted || !isRecord(payload)) {
    return;
  }
  const meta = ctx.stateStore.current;
  const generalPatch = isRecord(payload.generalPreferences)
    ? (payload.generalPreferences as Partial<GeneralUserPreferences>)
    : itemKey === 'general'
      ? (payload as Partial<GeneralUserPreferences>)
      : undefined;
  if (generalPatch) {
    const updated = await ctx.runtimeSettings
      .updateGeneralPreferences(generalPatch)
      .catch(() => undefined);
    if (updated) {
      meta.itemDigests[itemCompositeKey('preference', 'general')] = computePayloadDigest({
        generalPreferences: updated
      });
    }
  }

  const permPatch = isRecord(payload.permissionPolicy)
    ? (payload.permissionPolicy as Partial<ExecutionPermissionPolicy>)
    : itemKey === 'permissions'
      ? (payload as Partial<ExecutionPermissionPolicy>)
      : undefined;
  if (permPatch) {
    const updated = await ctx.runtimeSettings
      .updatePermissionPolicy(permPatch)
      .catch(() => undefined);
    if (updated) {
      meta.itemDigests[itemCompositeKey('preference', 'permissions')] = computePayloadDigest({
        permissionPolicy: updated
      });
    }
  }

  const embPatch = isRecord(payload.embeddingConfig)
    ? (payload.embeddingConfig as unknown as EmbeddingProviderConfig)
    : itemKey === 'embedding' && typeof payload.mode === 'string'
      ? (payload as unknown as EmbeddingProviderConfig)
      : undefined;
  if (embPatch && typeof embPatch.mode === 'string') {
    const updated = await ctx.runtimeSettings
      .updateEmbeddingConfig({
        mode: embPatch.mode,
        ...(embPatch.baseUrl !== undefined ? { baseUrl: embPatch.baseUrl } : {}),
        ...(embPatch.model !== undefined ? { model: embPatch.model } : {}),
        ...(embPatch.credentialProviderId !== undefined
          ? { credentialProviderId: embPatch.credentialProviderId }
          : {}),
        ...(embPatch.dimensions !== undefined ? { dimensions: embPatch.dimensions } : {})
      })
      .catch(() => undefined);
    if (updated) {
      meta.itemDigests[itemCompositeKey('preference', 'embedding')] = computePayloadDigest({
        embeddingConfig: updated
      });
    }
  }
}
