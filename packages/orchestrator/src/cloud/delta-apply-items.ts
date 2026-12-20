import type {
  CloudSyncItemKind,
  CloudSyncItemRecord,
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
  extractStrictPreferencePatch,
  resolveAndValidateRemoteItemTarget,
  type ResolvedModelDeletionScope
} from './delta-apply-items-validation.js';
import {
  applyRemoteConversationPlanItem,
  applyRemoteConversationStateItem,
  canApplyConversationPlanRecord,
  canApplyConversationStateRecord,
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
  type PendingOutboxItemEntry,
  type StandaloneAgentConfigSyncEvent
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
  assertActive?: () => void;
  onStandaloneAgentDeleted?: (agentId: string) => void | Promise<void>;
  onStandaloneAgentConfigSynced?: (event: StandaloneAgentConfigSyncEvent) => Promise<void> | void;
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => Promise<void> | void;
  onProviderCredentialSynced?: (accountId: string, deleted: boolean) => void;
  onRetryableFailure?: (itemKind: CloudSyncItemKind, itemKey: string) => void;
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

export async function applyIncomingLwwItem(
  ctx: DeltaApplyItemsContext,
  record: CloudSyncItemRecord,
  payload: unknown
): Promise<void> {
  ctx.assertActive?.();
  if (!IMPLEMENTED_REMOTE_ITEM_KINDS.has(record.itemKind)) return;
  const deleted = Boolean(record.deleted);
  const resolved = resolveAndValidateRemoteItemTarget({
    itemKind: record.itemKind,
    rawKey: record.itemKey,
    payload,
    deleted,
    runtimeSettings: ctx.runtimeSettings,
    skillsManager: ctx.skillsManager
  });
  if (!resolved) return;

  const { normalizedItemKey, normalizedModel, modelScope } = resolved;
  if (
    record.itemKind === 'conversation_meta' &&
    !canApplyConversationMetaRecord(ctx.orchestrator, normalizedItemKey, payload, deleted)
  ) {
    return;
  }
  if (
    record.itemKind === 'conversation_state' &&
    !canApplyConversationStateRecord(ctx.orchestrator, ctx.anchors, normalizedItemKey, payload, deleted)
  ) {
    return;
  }
  if (
    record.itemKind === 'conversation_plan' &&
    !canApplyConversationPlanRecord(ctx.orchestrator, normalizedItemKey, payload, deleted)
  ) {
    return;
  }

  const meta = ctx.stateStore.current;
  const composite = itemCompositeKey(record.itemKind, normalizedItemKey);
  const incomingStamp: LwwVersionStamp = {
    calibratedTsMs: record.calibratedTsMs,
    deviceId: record.deviceId
  };
  if (
    record.itemKind === 'conversation_state' &&
    !shouldAcceptConversationStateTimestamp(ctx.stateStore, normalizedItemKey, incomingStamp)
  ) {
    return;
  }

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
  }

  // For `conversation_state`, delegate LWW metadata updates to `applyRemoteConversationStateItem`
  // so cross-granularity whole/section/tombstone clocks stay monotonic and never poison each other.
  if (record.itemKind === 'conversation_state') {
    if (pendingLocal) ctx.pendingItemOutbox.delete(composite);
    if (record.deviceId === meta.deviceId) {
      meta.itemVersions[composite] = incomingStamp;
      if (deleted) delete meta.itemDigests[composite];
      else meta.itemDigests[composite] = computePayloadDigest(payload);
      return;
    }
    await applyRemoteConversationStateItem(ctx, normalizedItemKey, payload, deleted, incomingStamp);
    return;
  }

  // For remote `provider` writes/deletes, persist to vault BEFORE advancing LWW clock or draining outbox.
  if (record.itemKind === 'provider' && record.deviceId !== meta.deviceId) {
    const applied = await applyRemoteProviderItem(ctx, normalizedItemKey, payload, deleted);
    ctx.assertActive?.();
    if (!applied) {
      ctx.onRetryableFailure?.('provider', normalizedItemKey);
      return;
    }
    if (pendingLocal) ctx.pendingItemOutbox.delete(composite);
    const liveMeta = ctx.stateStore.current;
    liveMeta.itemVersions[composite] = incomingStamp;
    if (deleted) {
      delete liveMeta.itemDigests[composite];
    } else {
      const exportedAccounts = ctx.providerVault.exportSyncCredentials().accounts;
      const exported = Object.hasOwn(exportedAccounts, normalizedItemKey)
        ? exportedAccounts[normalizedItemKey]
        : undefined;
      liveMeta.itemDigests[composite] = computePayloadDigest(exported ?? payload);
    }
    ctx.onProviderCredentialSynced?.(normalizedItemKey, deleted);
    return;
  }

  if (pendingLocal) ctx.pendingItemOutbox.delete(composite);
  meta.itemVersions[composite] = incomingStamp;
  if (deleted) delete meta.itemDigests[composite];
  else meta.itemDigests[composite] = computePayloadDigest(payload);
  if (record.deviceId === meta.deviceId) return;

  if (record.itemKind === 'model') { await applyRemoteModelItem(ctx, normalizedItemKey, payload, deleted, normalizedModel, modelScope); return; }
  if (record.itemKind === 'skill') { await applyRemoteSkillItem(ctx, normalizedItemKey, payload, deleted); return; }
  if (record.itemKind === 'memory') { await applyRemoteMemoryItem(ctx, payload, deleted); return; }
  if (record.itemKind === 'preference') { await applyRemotePreferenceItem(ctx, normalizedItemKey, payload, deleted); return; }
  if (record.itemKind === 'conversation_meta') {
    await applyRemoteConversationMetaItem(ctx, normalizedItemKey, payload, deleted);
    ctx.assertActive?.();
    if (!deleted) {
      const refreshed = captureConversationMetaPayload(ctx.orchestrator, normalizedItemKey);
      if (refreshed) ctx.stateStore.current.itemDigests[composite] = computePayloadDigest(refreshed);
    }
    return;
  }
  if (record.itemKind === 'conversation_plan') {
    await applyRemoteConversationPlanItem(ctx, normalizedItemKey, payload, deleted);
  }
}

async function applyRemoteProviderItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<boolean> {
  ctx.assertActive?.();
  const vaultState = ctx.providerVault.getVaultState();
  if (vaultState === 'locked' || vaultState === 'corrupt') return false;
  const accountId = normalizeProviderId(itemKey);
  if (!accountId) return false;
  if (deleted) {
    const existing = ctx.providerVault.resolveRawCredentialByAccountId(accountId);
    if (existing) {
      try { await ctx.providerVault.clearCredential(existing.provider, accountId); } catch { return false; }
      ctx.assertActive?.();
    }
    return true;
  }
  if (!isRecord(payload) || typeof payload.apiKey !== 'string' || !payload.apiKey.trim()) return false;
  try { await ctx.providerVault.importSyncCredentials({ accounts: { [accountId]: payload } }); } catch { return false; }
  ctx.assertActive?.();
  const exportedAccounts = ctx.providerVault.exportSyncCredentials().accounts;
  return Object.hasOwn(exportedAccounts, accountId) && Boolean(exportedAccounts[accountId]);
}

async function applyRemoteModelItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  _payload: unknown,
  deleted: boolean,
  normalizedModel?: ProviderModelConfigItem,
  modelScope?: ResolvedModelDeletionScope
): Promise<void> {
  if (!ctx.runtimeSettings) return;
  ctx.assertActive?.();
  if (deleted) {
    if (!modelScope) return;
    await ctx.runtimeSettings
      .removeConfiguredModel(modelScope.modelId, {
        ...(modelScope.providerId !== undefined ? { providerId: modelScope.providerId } : {}),
        ...(modelScope.provider !== undefined ? { provider: modelScope.provider } : {}),
        ...(modelScope.dialect !== undefined ? { dialect: modelScope.dialect } : {}),
        ...(modelScope.baseUrl !== undefined ? { baseUrl: modelScope.baseUrl } : {})
      })
      .catch(() => undefined);
    ctx.assertActive?.();
    const scopedDeletePayload = {
      modelId: modelScope.modelId,
      ...(modelScope.providerId !== undefined ? { providerId: modelScope.providerId } : {}),
      ...(modelScope.provider !== undefined ? { provider: modelScope.provider } : {}),
      ...(modelScope.dialect !== undefined ? { dialect: modelScope.dialect } : {}),
      ...(modelScope.baseUrl !== undefined ? { baseUrl: modelScope.baseUrl } : {})
    } as ProviderModelConfigItem;
    await ctx.onModelConfigSynced?.(scopedDeletePayload, true);
    return;
  }
  if (!normalizedModel) return;
  const saved = await ctx.runtimeSettings.upsertConfiguredModel(normalizedModel).catch(() => undefined);
  ctx.assertActive?.();
  if (saved) {
    ctx.stateStore.current.itemDigests[itemCompositeKey('model', itemKey)] = computePayloadDigest(saved);
    await ctx.onModelConfigSynced?.(saved, false);
  }
}

async function applyRemoteSkillItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.skillsManager) return;
  ctx.assertActive?.();
  if (deleted) {
    const listed = await ctx.skillsManager.listSkills({ scope: 'global' }).catch(() => undefined);
    ctx.assertActive?.();
    const target = listed?.skills.find((s) => s.slug === itemKey || s.id === itemKey);
    if (target) await ctx.skillsManager.deleteSkill({ id: target.id }).catch(() => undefined);
    return;
  }
  if (!isRecord(payload) || typeof payload.name !== 'string' || typeof payload.content !== 'string') return;
  const saved = await ctx.skillsManager
    .upsertSkill({
      slug: itemKey,
      name: payload.name,
      ...(typeof payload.description === 'string' ? { description: payload.description } : {}),
      scope: 'global',
      ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {}),
      content: payload.content
    })
    .catch(() => undefined);
  ctx.assertActive?.();
  if (saved?.skill) {
    ctx.stateStore.current.itemDigests[itemCompositeKey('skill', itemKey)] = computePayloadDigest({
      slug: saved.skill.slug, name: saved.skill.name, description: saved.skill.description,
      enabled: saved.skill.enabled, content: saved.skill.content
    });
  }
}

async function applyRemoteMemoryItem(
  ctx: DeltaApplyItemsContext,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.skillsManager) return;
  ctx.assertActive?.();
  const content = deleted
    ? ''
    : typeof payload === 'string'
      ? payload
      : isRecord(payload) && typeof payload.content === 'string'
        ? payload.content
        : undefined;
  if (content === undefined) return;
  await ctx.skillsManager.updateMemory({ scope: 'global', content }).catch(() => undefined);
  ctx.assertActive?.();
  ctx.stateStore.current.itemDigests[itemCompositeKey('memory', 'global')] = computePayloadDigest({ content });
}

async function applyRemotePreferenceItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.runtimeSettings || deleted) return;
  ctx.assertActive?.();
  const strict = extractStrictPreferencePatch(itemKey, payload);
  if (!strict) return;

  if (strict.subKey === 'general' && strict.generalPatch) {
    const updated = await ctx.runtimeSettings.updateGeneralPreferences(strict.generalPatch).catch(() => undefined);
    ctx.assertActive?.();
    if (updated) ctx.stateStore.current.itemDigests[itemCompositeKey('preference', 'general')] = computePayloadDigest({ generalPreferences: updated });
    return;
  }
  if (strict.subKey === 'permissions' && strict.permissionPatch) {
    const updated = await ctx.runtimeSettings.updatePermissionPolicy(strict.permissionPatch).catch(() => undefined);
    ctx.assertActive?.();
    if (updated) ctx.stateStore.current.itemDigests[itemCompositeKey('preference', 'permissions')] = computePayloadDigest({ permissionPolicy: updated });
    return;
  }
  if (strict.subKey === 'embedding' && strict.embeddingPatch) {
    const emb = strict.embeddingPatch;
    const updated = await ctx.runtimeSettings
      .updateEmbeddingConfig({
        mode: emb.mode, baseUrl: emb.baseUrl ?? null, model: emb.model ?? null,
        credentialProviderId: emb.credentialProviderId ?? null, dimensions: emb.dimensions ?? null
      })
      .catch(() => undefined);
    ctx.assertActive?.();
    if (updated) ctx.stateStore.current.itemDigests[itemCompositeKey('preference', 'embedding')] = computePayloadDigest({ embeddingConfig: updated });
  }
}
