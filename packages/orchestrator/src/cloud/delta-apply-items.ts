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
import { applyWholeCardTombstoneSectionCleanup } from './delta-state-card-merge.js';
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

type RemoteItemApplyOutcome =
  | { applied: true; digestOverride?: string }
  | { applied: false; retryable: boolean };

function isCloudAbortError(err: unknown): boolean {
  return err instanceof Error && (err.message.includes('CLOUD_CLOSED') || err.message.includes('E2EE_LOCKED') || err.message.includes('CLOUD_AUTH_ABORTED'));
}

function commitRemoteLwwMetadata(
  ctx: DeltaApplyItemsContext, composite: string, incomingStamp: LwwVersionStamp,
  deleted: boolean, digest: string, pendingLocal: PendingOutboxItemEntry | undefined
): void {
  if (pendingLocal && ctx.pendingItemOutbox.get(composite) === pendingLocal) ctx.pendingItemOutbox.delete(composite);
  const liveMeta = ctx.stateStore.current;
  const latestStamp = Object.hasOwn(liveMeta.itemVersions, composite) ? liveMeta.itemVersions[composite] : undefined;
  if (!latestStamp || compareLwwTimestamps(incomingStamp, latestStamp) > 0) {
    liveMeta.itemVersions[composite] = incomingStamp;
    if (deleted) delete liveMeta.itemDigests[composite];
    else liveMeta.itemDigests[composite] = digest;
  }
}

const IMPLEMENTED_REMOTE_ITEM_KINDS = new Set<CloudSyncItemKind>([
  'provider', 'model', 'skill', 'memory', 'preference', 'conversation_meta', 'conversation_state', 'conversation_plan'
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
    !shouldAcceptConversationStateTimestamp(ctx.stateStore, normalizedItemKey, incomingStamp, ctx.pendingItemOutbox)
  ) {
    return;
  }

  const localStamp = meta.itemVersions[composite];
  if (localStamp && compareLwwTimestamps(incomingStamp, localStamp) <= 0) return;

  const pendingLocal = ctx.pendingItemOutbox.get(composite);
  if (pendingLocal && compareLwwTimestamps(incomingStamp, { calibratedTsMs: pendingLocal.calibratedTsMs, deviceId: pendingLocal.deviceId }) <= 0) return;

  // For `conversation_state`, delegate LWW metadata updates to `applyRemoteConversationStateItem`
  // so cross-granularity whole/section/tombstone clocks stay monotonic and never poison each other.
  if (record.itemKind === 'conversation_state') {
    if (record.deviceId === meta.deviceId) {
      commitRemoteLwwMetadata(ctx, composite, incomingStamp, deleted, computePayloadDigest(payload), pendingLocal);
      const parsed = parseConversationStateItemKey(normalizedItemKey);
      const liveMeta = ctx.stateStore.current;
      if (parsed) {
        if (deleted && !parsed.section) {
          applyWholeCardTombstoneSectionCleanup(liveMeta, parsed.conversationId, incomingStamp);
        } else if (!deleted && !liveMeta.syncedConversationIds.includes(parsed.conversationId)) {
          liveMeta.syncedConversationIds.push(parsed.conversationId);
        }
      }
      return;
    }
    const stateRes = await applyRemoteConversationStateItem(ctx, normalizedItemKey, payload, deleted, incomingStamp);
    ctx.assertActive?.();
    if (!stateRes.applied) {
      if (stateRes.retryable) ctx.onRetryableFailure?.('conversation_state', normalizedItemKey);
      return;
    }
    if (pendingLocal && ctx.pendingItemOutbox.get(composite) === pendingLocal) ctx.pendingItemOutbox.delete(composite);
    return;
  }

  // For remote `provider` writes/deletes, persist to vault BEFORE advancing LWW clock or draining outbox.
  if (record.itemKind === 'provider' && record.deviceId !== meta.deviceId) {
    const applied = await applyRemoteProviderItem(ctx, normalizedItemKey, payload, deleted);
    ctx.assertActive?.();
    if (!applied) { ctx.onRetryableFailure?.('provider', normalizedItemKey); return; }
    const exportedAccounts = deleted ? undefined : ctx.providerVault.exportSyncCredentials().accounts;
    const exported = exportedAccounts && Object.hasOwn(exportedAccounts, normalizedItemKey) ? exportedAccounts[normalizedItemKey] : undefined;
    commitRemoteLwwMetadata(ctx, composite, incomingStamp, deleted, computePayloadDigest(exported ?? payload), pendingLocal);
    ctx.onProviderCredentialSynced?.(normalizedItemKey, deleted);
    return;
  }

  if (record.deviceId === meta.deviceId) {
    commitRemoteLwwMetadata(ctx, composite, incomingStamp, deleted, computePayloadDigest(payload), pendingLocal);
    const liveMeta = ctx.stateStore.current;
    if (record.itemKind === 'conversation_meta') {
      if (deleted) liveMeta.syncedConversationIds = liveMeta.syncedConversationIds.filter((id) => id !== normalizedItemKey);
      else if (!liveMeta.syncedConversationIds.includes(normalizedItemKey)) liveMeta.syncedConversationIds.push(normalizedItemKey);
    } else if (!deleted && record.itemKind === 'conversation_plan') {
      const convId = parseConversationPlanItemKey(normalizedItemKey);
      if (convId && !liveMeta.syncedConversationIds.includes(convId)) liveMeta.syncedConversationIds.push(convId);
    }
    return;
  }

  // Commit non-provider LWW metadata ONLY AFTER async local write & `assertActive()` succeed
  // so storage failures or mid-write `logout()`/`close()` never leave phantom LWW stamps or drop outbox edits.
  let outcome: RemoteItemApplyOutcome = { applied: false, retryable: false };
  if (record.itemKind === 'model') {
    outcome = await applyRemoteModelItem(ctx, normalizedItemKey, payload, deleted, normalizedModel, modelScope);
  } else if (record.itemKind === 'skill') {
    outcome = await applyRemoteSkillItem(ctx, normalizedItemKey, payload, deleted);
  } else if (record.itemKind === 'memory') {
    outcome = await applyRemoteMemoryItem(ctx, payload, deleted);
  } else if (record.itemKind === 'preference') {
    outcome = await applyRemotePreferenceItem(ctx, normalizedItemKey, payload, deleted);
  } else if (record.itemKind === 'conversation_meta') {
    const metaRes = await applyRemoteConversationMetaItem(ctx, normalizedItemKey, payload, deleted);
    ctx.assertActive?.();
    if (metaRes.applied) {
      const refreshed = deleted ? undefined : captureConversationMetaPayload(ctx.orchestrator, normalizedItemKey);
      outcome = { applied: true, ...(refreshed ? { digestOverride: computePayloadDigest(refreshed) } : {}) };
    } else {
      outcome = { applied: false, retryable: Boolean(metaRes.retryable) };
    }
  } else if (record.itemKind === 'conversation_plan') {
    const planRes = await applyRemoteConversationPlanItem(ctx, normalizedItemKey, payload, deleted);
    ctx.assertActive?.();
    outcome = planRes.applied
      ? { applied: true, ...(planRes.digestOverride ? { digestOverride: planRes.digestOverride } : {}) }
      : { applied: false, retryable: Boolean(planRes.retryable) };
  }

  ctx.assertActive?.();
  if (!outcome.applied) {
    if (outcome.retryable) ctx.onRetryableFailure?.(record.itemKind, normalizedItemKey);
    return;
  }
  commitRemoteLwwMetadata(ctx, composite, incomingStamp, deleted, outcome.digestOverride ?? computePayloadDigest(payload), pendingLocal);
  if (!deleted && record.itemKind === 'conversation_plan') {
    const convId = parseConversationPlanItemKey(normalizedItemKey);
    const liveMeta = ctx.stateStore.current;
    if (convId && !liveMeta.syncedConversationIds.includes(convId)) liveMeta.syncedConversationIds.push(convId);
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
  const vaultWriteOptions = ctx.assertActive
    ? { shouldProceed: () => { try { ctx.assertActive!(); return true; } catch { return false; } } }
    : undefined;
  if (deleted) {
    const existing = ctx.providerVault.resolveRawCredentialByAccountId(accountId);
    if (existing) {
      try { await ctx.providerVault.clearCredential(existing.provider, accountId, vaultWriteOptions); } catch (err) { if (isCloudAbortError(err)) throw err; return false; }
      ctx.assertActive?.();
    }
    return true;
  }
  if (!isRecord(payload) || typeof payload.apiKey !== 'string' || !payload.apiKey.trim()) return false;
  try { await ctx.providerVault.importSyncCredentials({ accounts: { [accountId]: payload } }, vaultWriteOptions); } catch (err) { if (isCloudAbortError(err)) throw err; return false; }
  ctx.assertActive?.();
  const exportedAccounts = ctx.providerVault.exportSyncCredentials().accounts;
  return Object.hasOwn(exportedAccounts, accountId) && Boolean(exportedAccounts[accountId]);
}

async function applyRemoteModelItem(
  ctx: DeltaApplyItemsContext,
  _itemKey: string,
  _payload: unknown,
  deleted: boolean,
  normalizedModel?: ProviderModelConfigItem,
  modelScope?: ResolvedModelDeletionScope
): Promise<RemoteItemApplyOutcome> {
  if (!ctx.runtimeSettings) return { applied: false, retryable: false };
  ctx.assertActive?.();
  try {
    if (deleted) {
      if (!modelScope) return { applied: false, retryable: false };
      const scopeObj = {
        ...(modelScope.providerId !== undefined ? { providerId: modelScope.providerId } : {}),
        ...(modelScope.provider !== undefined ? { provider: modelScope.provider } : {}),
        ...(modelScope.dialect !== undefined ? { dialect: modelScope.dialect } : {}),
        ...(modelScope.baseUrl !== undefined ? { baseUrl: modelScope.baseUrl } : {})
      };
      await ctx.runtimeSettings.removeConfiguredModel(modelScope.modelId, scopeObj);
      ctx.assertActive?.();
      await ctx.onModelConfigSynced?.({ modelId: modelScope.modelId, ...scopeObj } as ProviderModelConfigItem, true);
      ctx.assertActive?.();
      return { applied: true };
    }
    if (!normalizedModel) return { applied: false, retryable: false };
    const saved = await ctx.runtimeSettings.upsertConfiguredModel(normalizedModel);
    ctx.assertActive?.();
    if (!saved) return { applied: false, retryable: true };
    await ctx.onModelConfigSynced?.(saved, false);
    ctx.assertActive?.();
    return { applied: true, digestOverride: computePayloadDigest(saved) };
  } catch (err) {
    if (isCloudAbortError(err)) throw err;
    return { applied: false, retryable: true };
  }
}

async function applyRemoteSkillItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<RemoteItemApplyOutcome> {
  if (!ctx.skillsManager) return { applied: false, retryable: false };
  ctx.assertActive?.();
  try {
    if (deleted) {
      const listed = await ctx.skillsManager.listSkills({ scope: 'global' });
      ctx.assertActive?.();
      const target = listed.skills.find((s) => s.slug === itemKey || s.id === itemKey);
      if (target) { await ctx.skillsManager.deleteSkill({ id: target.id }); ctx.assertActive?.(); }
      return { applied: true };
    }
    if (!isRecord(payload) || typeof payload.name !== 'string' || typeof payload.content !== 'string') return { applied: false, retryable: false };
    const saved = await ctx.skillsManager.upsertSkill({
      slug: itemKey, name: payload.name,
      ...(typeof payload.description === 'string' ? { description: payload.description } : {}),
      scope: 'global',
      ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {}),
      content: payload.content
    });
    ctx.assertActive?.();
    if (!saved?.skill) return { applied: false, retryable: true };
    return {
      applied: true,
      digestOverride: computePayloadDigest({
        slug: saved.skill.slug, name: saved.skill.name, description: saved.skill.description,
        enabled: saved.skill.enabled, content: saved.skill.content
      })
    };
  } catch (err) {
    if (isCloudAbortError(err)) throw err;
    return { applied: false, retryable: true };
  }
}

async function applyRemoteMemoryItem(
  ctx: DeltaApplyItemsContext,
  payload: unknown,
  deleted: boolean
): Promise<RemoteItemApplyOutcome> {
  if (!ctx.skillsManager) return { applied: false, retryable: false };
  ctx.assertActive?.();
  const content = deleted ? '' : typeof payload === 'string' ? payload : isRecord(payload) && typeof payload.content === 'string' ? payload.content : undefined;
  if (content === undefined) return { applied: false, retryable: false };
  try {
    await ctx.skillsManager.updateMemory({ scope: 'global', content });
    ctx.assertActive?.();
    return { applied: true, digestOverride: computePayloadDigest({ content }) };
  } catch (err) {
    if (isCloudAbortError(err)) throw err;
    return { applied: false, retryable: true };
  }
}

async function applyRemotePreferenceItem(
  ctx: DeltaApplyItemsContext,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<RemoteItemApplyOutcome> {
  if (!ctx.runtimeSettings || deleted) return { applied: false, retryable: false };
  ctx.assertActive?.();
  const strict = extractStrictPreferencePatch(itemKey, payload);
  if (!strict) return { applied: false, retryable: false };
  try {
    if (strict.subKey === 'general' && strict.generalPatch) {
      const updated = await ctx.runtimeSettings.updateGeneralPreferences(strict.generalPatch);
      ctx.assertActive?.();
      return updated ? { applied: true, digestOverride: computePayloadDigest({ generalPreferences: updated }) } : { applied: false, retryable: true };
    }
    if (strict.subKey === 'permissions' && strict.permissionPatch) {
      const updated = await ctx.runtimeSettings.updatePermissionPolicy(strict.permissionPatch);
      ctx.assertActive?.();
      return updated ? { applied: true, digestOverride: computePayloadDigest({ permissionPolicy: updated }) } : { applied: false, retryable: true };
    }
    if (strict.subKey === 'embedding' && strict.embeddingPatch) {
      const emb = strict.embeddingPatch;
      const updated = await ctx.runtimeSettings.updateEmbeddingConfig({
        mode: emb.mode, baseUrl: emb.baseUrl ?? null, model: emb.model ?? null,
        credentialProviderId: emb.credentialProviderId ?? null, dimensions: emb.dimensions ?? null
      });
      ctx.assertActive?.();
      return updated ? { applied: true, digestOverride: computePayloadDigest({ embeddingConfig: updated }) } : { applied: false, retryable: true };
    }
    return { applied: false, retryable: false };
  } catch (err) {
    if (isCloudAbortError(err)) throw err;
    return { applied: false, retryable: true };
  }
}
