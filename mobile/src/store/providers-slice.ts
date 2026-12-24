import type { ProviderDialect, ProviderFamily } from '@fugue/protocol';
import { DEFAULT_VENDOR_BASE_URLS, inferDirectModelSpec } from '../core/direct';
import type {
  DirectVendorSlotId,
  MobileDirectCredential,
  MobileDirectModelSpec,
  SyncedMemoryItemPayload,
  SyncedProviderItemPayload,
  SyncedSkillEntry
} from '../core/mobile-types';
import type { MobileStoreInternals } from './types';

export function setStoreDirectCredential(
  store: MobileStoreInternals,
  slotId: DirectVendorSlotId,
  apiKey: string,
  baseUrl?: string
): void {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    clearStoreDirectCredential(store, slotId);
    return;
  }
  const provider: ProviderFamily =
    slotId === 'anthropic'
      ? 'anthropic'
      : slotId === 'gemini'
        ? 'gemini'
        : 'openai-compat';
  const dialect: ProviderDialect =
    slotId === 'anthropic'
      ? 'anthropic-messages'
      : slotId === 'gemini'
        ? 'gemini-native'
        : slotId === 'deepseek'
          ? 'deepseek-reasoning'
          : 'openai-standard';

  const ts = store.calibratedNowMs();
  const credential: MobileDirectCredential = {
    slotId,
    provider,
    dialect,
    apiKey: trimmedKey,
    baseUrl: baseUrl?.trim() || DEFAULT_VENDOR_BASE_URLS[slotId],
    updatedAt: ts
  };

  store.recordLocalLwwAndEnqueue({
    itemKind: 'provider',
    itemKey: slotId,
    payload: credential satisfies SyncedProviderItemPayload,
    calibratedTsMs: ts
  });

  store.updateSnapshot({
    onboardingDismissed: true,
    directCredentials: {
      ...store.snapshot.directCredentials,
      [slotId]: credential
    },
    lastUiError: undefined,
    lastBannerError: undefined
  });
}

export function clearStoreDirectCredential(
  store: MobileStoreInternals,
  slotId: DirectVendorSlotId
): void {
  const ts = store.calibratedNowMs();
  const next = { ...store.snapshot.directCredentials };
  delete next[slotId];

  store.recordLocalLwwAndEnqueue({
    itemKind: 'provider',
    itemKey: slotId,
    deleted: true,
    payload: { slotId, deleted: true, updatedAt: ts },
    calibratedTsMs: ts
  });

  store.updateSnapshot({ directCredentials: next });
}

export function upsertStoreDirectModel(
  store: MobileStoreInternals,
  params: {
    modelId: string;
    slotId: DirectVendorSlotId;
    displayName?: string;
    baseUrl?: string;
    enabled?: boolean;
  }
): MobileDirectModelSpec {
  const baseSpec = inferDirectModelSpec(params);
  const spec: MobileDirectModelSpec = {
    ...baseSpec,
    enabled: params.enabled ?? baseSpec.enabled
  };
  const ts = store.calibratedNowMs();
  store.recordLocalLwwAndEnqueue({
    itemKind: 'model',
    itemKey: spec.modelId,
    payload: spec,
    calibratedTsMs: ts
  });

  const filtered = store.snapshot.directModels.filter((m) => m.modelId !== spec.modelId);
  store.updateSnapshot({
    directModels: [spec, ...filtered]
  });
  return spec;
}

export function toggleStoreDirectModelEnabled(
  store: MobileStoreInternals,
  modelId: string,
  enabled: boolean
): void {
  const existing = store.snapshot.directModels.find((m) => m.modelId === modelId);
  if (!existing) return;
  const updated: MobileDirectModelSpec = { ...existing, enabled };
  const ts = store.calibratedNowMs();
  store.recordLocalLwwAndEnqueue({
    itemKind: 'model',
    itemKey: modelId,
    payload: updated,
    calibratedTsMs: ts
  });

  store.updateSnapshot({
    directModels: store.snapshot.directModels.map((m) => (m.modelId === modelId ? updated : m))
  });
}

function isProviderCallStale(
  store: MobileStoreInternals,
  startEpoch: number,
  startUserId: string | undefined
): boolean {
  return (
    store.authEpoch !== startEpoch ||
    (Boolean(startUserId) && store.snapshot.authSession?.user?.userId !== startUserId)
  );
}

export async function fetchStoreModelsForProvider(
  store: MobileStoreInternals,
  slotId: DirectVendorSlotId
): Promise<MobileDirectModelSpec[]> {
  const credential = store.snapshot.directCredentials[slotId];
  if (!credential || !credential.apiKey.trim()) {
    store.raiseUiError('ERR_MISSING_API_KEY', { provider: slotId });
    throw new Error(`API key not configured for ${slotId}`);
  }
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isStale = () => isProviderCallStale(store, startEpoch, startUserId);

  try {
    const fetched = await store.directClient.fetchModels(credential);
    if (isStale()) return [];
    const existingById = new Map<string, MobileDirectModelSpec>();
    for (const m of store.snapshot.directModels) {
      existingById.set(m.modelId, m);
    }

    const ts = store.calibratedNowMs();
    for (const spec of fetched) {
      const prior = existingById.get(spec.modelId);
      const merged: MobileDirectModelSpec = prior ? { ...spec, enabled: prior.enabled } : spec;
      existingById.set(spec.modelId, merged);
      store.recordLocalLwwAndEnqueue({
        itemKind: 'model',
        itemKey: merged.modelId,
        payload: merged,
        calibratedTsMs: ts
      });
    }

    store.recordLog('provider', 'info', `Fetched ${fetched.length} models for ${slotId}`);
    store.updateSnapshot({
      directModels: Array.from(existingById.values()),
      lastUiError: undefined,
      lastBannerError: undefined
    });
    return fetched;
  } catch (err) {
    if (isStale()) return [];
    const code = store.classifyErrorCode(err, 'ERR_NETWORK');
    store.recordLog(
      'provider',
      'error',
      `Model fetch failed for ${slotId}`,
      err instanceof Error ? err.message : String(err)
    );
    store.raiseUiError(code, { provider: slotId });
    throw err;
  }
}

export async function testStoreProviderConnection(
  store: MobileStoreInternals,
  slotId: DirectVendorSlotId
): Promise<{ ok: boolean; latencyMs: number; modelCount: number }> {
  const credential = store.snapshot.directCredentials[slotId];
  if (!credential || !credential.apiKey.trim()) {
    store.raiseUiError('ERR_MISSING_API_KEY', { provider: slotId });
    throw new Error(`API key not configured for ${slotId}`);
  }
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isStale = () => isProviderCallStale(store, startEpoch, startUserId);
  try {
    const res = await store.directClient.testConnectivity(credential, store.nowFn);
    if (isStale()) return { ok: false, latencyMs: 0, modelCount: 0 };
    store.recordLog(
      'provider',
      'info',
      `Connectivity OK for ${slotId} (${res.latencyMs}ms, ${res.modelCount} models)`
    );
    store.clearUiError();
    return res;
  } catch (err) {
    if (isStale()) return { ok: false, latencyMs: 0, modelCount: 0 };
    const code = store.classifyErrorCode(err, 'ERR_NETWORK');
    store.recordLog(
      'provider',
      'error',
      `Connectivity check failed for ${slotId}`,
      err instanceof Error ? err.message : String(err)
    );
    store.raiseUiError(code, { provider: slotId });
    throw err;
  }
}

export function upsertStoreGlobalSkill(
  store: MobileStoreInternals,
  input: {
    id?: string;
    slug?: string;
    name: string;
    description?: string;
    enabled?: boolean;
    content: string;
  }
): SyncedSkillEntry {
  const ts = store.calibratedNowMs();
  const slug =
    (input.slug ?? input.name)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || `skill-${ts}`;
  const id = input.id ?? `global:${slug}`;
  const entry: SyncedSkillEntry = {
    id,
    slug,
    name: input.name.trim(),
    description: input.description?.trim() ?? '',
    enabled: input.enabled ?? true,
    content: input.content,
    updatedAt: ts
  };
  store.recordLocalLwwAndEnqueue({
    itemKind: 'skill',
    itemKey: slug,
    payload: entry,
    calibratedTsMs: ts
  });
  const filtered = store.snapshot.globalSkills.filter((sk) => sk.slug !== slug && sk.id !== id);
  store.updateSnapshot({ globalSkills: [entry, ...filtered] });
  return entry;
}

export function toggleStoreGlobalSkill(
  store: MobileStoreInternals,
  idOrSlug: string,
  enabled: boolean
): void {
  const ts = store.calibratedNowMs();
  let updatedSkill: SyncedSkillEntry | undefined;
  const nextSkills = store.snapshot.globalSkills.map((sk) => {
    if (sk.id === idOrSlug || sk.slug === idOrSlug) {
      updatedSkill = { ...sk, enabled, updatedAt: ts };
      return updatedSkill;
    }
    return sk;
  });
  if (updatedSkill) {
    store.recordLocalLwwAndEnqueue({
      itemKind: 'skill',
      itemKey: updatedSkill.slug,
      payload: updatedSkill,
      calibratedTsMs: ts
    });
  }
  store.updateSnapshot({ globalSkills: nextSkills });
}

export function updateStoreGlobalMemory(store: MobileStoreInternals, content: string): void {
  const ts = store.calibratedNowMs();
  store.recordLocalLwwAndEnqueue({
    itemKind: 'memory',
    itemKey: 'global',
    payload: { content, updatedAt: ts } satisfies SyncedMemoryItemPayload,
    calibratedTsMs: ts
  });
  store.updateSnapshot({
    globalMemory: content,
    globalMemoryUpdatedAt: ts
  });
}
