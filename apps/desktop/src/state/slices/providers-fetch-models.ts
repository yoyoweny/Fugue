import {
  inferProviderAccountId,
  type ModelProfile,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderFetchModelsRpcResult,
  type ProviderFetchedModelItem,
  type ProviderModelConfigItem,
  type ProviderVaultState
} from '@fugue/protocol';
import { clampSweetSpot } from '../helpers/interaction-and-utils';
import { syncModelProfileFromConfig } from '../helpers/model-capabilities';
import {
  createDemoFetchedModels,
  deriveAccountsFromFamilyCredentials
} from '../helpers/provider-defaults';
import type { WorkbenchStoreContext } from './context';

export async function fetchProviderModels(
  ctx: WorkbenchStoreContext,
  provider: ProviderFamily,
  apiKey?: string,
  baseUrl?: string,
  providerId?: string
): Promise<ProviderFetchModelsRpcResult> {
  const cleanKey = apiKey?.trim() || undefined;
  const cleanBaseUrl = baseUrl?.trim() || undefined;
  const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
  const accountId =
    cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

  let refreshedCredentials: ProviderCredentialStatus[] | undefined;
  let refreshedAccounts: ProviderCredentialStatus[] | undefined;
  let refreshedVaultState: ProviderVaultState | undefined;
  let refreshedVaultError: string | undefined;
  let hasRefreshedCredList = false;
  let liveConfiguredModels: ProviderModelConfigItem[] | undefined;
  let liveModels: ModelProfile[] | undefined;
  let result: ProviderFetchModelsRpcResult;

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    result = await client.fetchProviderModels({
      provider,
      ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
      ...(cleanKey ? { apiKey: cleanKey } : {}),
      ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return { ...result, providerId: result.providerId?.trim().toLowerCase() || accountId };
    }
    const [configuredRes, profileRes, credList] = await Promise.all([
      client.listConfiguredModels().catch(() => undefined),
      client.listModelProfiles().catch(() => undefined),
      cleanKey || result.source === 'remote'
        ? client.listProviderCredentials().catch(() => undefined)
        : Promise.resolve(undefined)
    ]);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return { ...result, providerId: result.providerId?.trim().toLowerCase() || accountId };
    }
    liveConfiguredModels = configuredRes?.models;
    liveModels = profileRes?.models;
    if (credList) {
      hasRefreshedCredList = true;
      refreshedCredentials = credList.credentials;
      refreshedAccounts = credList.accounts;
      refreshedVaultState =
        credList.vaultState ??
        credList.accounts?.find((a) => a.vaultState)?.vaultState ??
        credList.credentials.find((c) => c.vaultState)?.vaultState ??
        'ready';
      refreshedVaultError = credList.vaultError;
    }
  } else {
    result = {
      provider,
      providerId: accountId,
      models: createDemoFetchedModels(provider, accountId),
      source: 'catalog'
    };
  }

  const resolvedAccountId = result.providerId?.trim().toLowerCase() || accountId;
  const taggedFetchedModels: ProviderFetchedModelItem[] = result.models.map((item) => ({
    ...item,
    providerId:
      item.providerId?.trim().toLowerCase() ||
      resolvedAccountId ||
      inferProviderAccountId({
        provider: item.provider,
        dialect: item.dialect,
        baseUrl: cleanBaseUrl,
        modelId: item.id
      })
  }));

  ctx.setState((prev) => {
    let nextConfiguredModels = liveConfiguredModels ?? prev.configuredModels;
    let nextModels = liveModels && liveModels.length > 0 ? liveModels : prev.models;

    if (!liveConfiguredModels) {
      const fetchedById = new Map(taggedFetchedModels.map((item) => [item.id, item]));
      nextConfiguredModels = prev.configuredModels.map((existing) => {
        const fetched = fetchedById.get(existing.modelId);
        if (!fetched) {
          return existing;
        }
        const itemProviderId =
          fetched.providerId ??
          resolvedAccountId ??
          inferProviderAccountId({
            provider: fetched.provider,
            dialect: fetched.dialect,
            baseUrl: cleanBaseUrl,
            modelId: fetched.id
          });
        const existingAccountId = inferProviderAccountId({
          provider: existing.provider,
          providerId: existing.providerId,
          dialect: existing.dialect,
          baseUrl: existing.baseUrl,
          modelId: existing.modelId
        });
        if (existing.provider !== fetched.provider || existingAccountId !== itemProviderId) {
          return existing;
        }
        const nextThinkingSupport = fetched.thinkingSupport ?? existing.thinkingSupport;
        const nextSupportedEfforts =
          nextThinkingSupport === 'effort_levels'
            ? (fetched.supportedReasoningEfforts ?? existing.supportedReasoningEfforts)
            : undefined;
        const nextDefaultEffort =
          nextThinkingSupport === 'effort_levels'
            ? (fetched.defaultReasoningEffort ?? existing.defaultReasoningEffort)
            : undefined;
        const refreshed: ProviderModelConfigItem = {
          ...existing,
          providerId: existing.providerId ?? itemProviderId,
          displayName: fetched.displayName || existing.displayName,
          dialect: fetched.dialect,
          maxContextWindow: fetched.maxContextWindow,
          effectiveContextLimit: Math.min(existing.effectiveContextLimit, fetched.maxContextWindow),
          maxOutputTokens: fetched.maxOutputTokens,
          ...(existing.baseUrl
            ? { baseUrl: existing.baseUrl }
            : cleanBaseUrl
              ? { baseUrl: cleanBaseUrl }
              : {}),
          ...(nextThinkingSupport !== undefined ? { thinkingSupport: nextThinkingSupport } : {}),
          ...(nextSupportedEfforts !== undefined
            ? { supportedReasoningEfforts: [...nextSupportedEfforts] }
            : { supportedReasoningEfforts: undefined }),
          ...(nextDefaultEffort !== undefined
            ? { defaultReasoningEffort: nextDefaultEffort }
            : { defaultReasoningEffort: undefined })
        };
        nextModels = syncModelProfileFromConfig(nextModels, refreshed);
        return refreshed;
      });
    }

    const nextProviderCredentials = refreshedCredentials ?? prev.providerCredentials;
    const nextProviderAccounts =
      refreshedAccounts && refreshedAccounts.length > 0
        ? refreshedAccounts
        : refreshedCredentials
          ? deriveAccountsFromFamilyCredentials(nextProviderCredentials)
          : prev.providerAccounts;

    return {
      ...prev,
      providerCredentials: nextProviderCredentials,
      providerAccounts: nextProviderAccounts,
      ...(hasRefreshedCredList
        ? {
            vaultState: refreshedVaultState ?? prev.vaultState,
            vaultError: refreshedVaultError
          }
        : {}),
      fetchedModelsByProvider: {
        ...prev.fetchedModelsByProvider,
        [provider]: taggedFetchedModels
      },
      fetchedModelsByAccount: {
        ...prev.fetchedModelsByAccount,
        [resolvedAccountId]: taggedFetchedModels
      },
      configuredModels: nextConfiguredModels,
      models: nextModels
    };
  });

  return {
    ...result,
    providerId: resolvedAccountId,
    models: taggedFetchedModels
  };
}

export async function removeModelConfig(
  ctx: WorkbenchStoreContext,
  modelId: string
): Promise<void> {
  const cleanModelId = modelId.trim();
  if (!cleanModelId) {
    return;
  }

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.removeModelConfig({ modelId: cleanModelId });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    await ctx.refreshRuntimeSettings();
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    ctx.setState((prev) => ({
      ...prev,
      configuredModels: prev.configuredModels.filter((item) => item.modelId !== cleanModelId),
      statusBanner: `Removed model configuration "${cleanModelId}".`
    }));
    return;
  }

  ctx.setState((prev) => ({
    ...prev,
    configuredModels: prev.configuredModels.filter((item) => item.modelId !== cleanModelId),
    statusBanner: `Removed model configuration "${cleanModelId}".`
  }));
}

export async function updateModelSweetSpot(
  ctx: WorkbenchStoreContext,
  modelId: string,
  requestedLimit: number
): Promise<void> {
  const state = ctx.getState();
  const model = state.models.find((m) => m.id === modelId);
  if (!model) {
    return;
  }
  const clamped = clampSweetSpot(requestedLimit, model.maxContextWindow, model.maxOutputTokens);

  ctx.setState((prev) => ({
    ...prev,
    models: prev.models.map((m) =>
      m.id === modelId ? { ...m, effectiveContextLimit: clamped } : m
    ),
    configuredModels: prev.configuredModels.map((cm) =>
      cm.modelId === modelId ? { ...cm, effectiveContextLimit: clamped } : cm
    )
  }));

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    try {
      const updated = await client.updateModelSweetSpot({
        modelId,
        effectiveContextLimit: clamped
      });
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        return;
      }
      ctx.setState((prev) => ({
        ...prev,
        models: prev.models.map((m) => (m.id === modelId ? updated : m))
      }));
    } catch (err) {
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        return;
      }
      ctx.setState((prev) => ({
        ...prev,
        statusBanner: `Smart context update rejected: ${err instanceof Error ? err.message : String(err)}`
      }));
    }
  }
}
