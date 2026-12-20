import {
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  type ModelUpdateConfigRpcParams,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { clampSweetSpot } from '../helpers/interaction-and-utils';
import { syncModelProfileFromConfig } from '../helpers/model-capabilities';
import { ownRecordGet } from '../helpers/preferences-storage';
import {
  defaultDialectForProvider,
  inferTrustDomainFromBaseUrl
} from '../helpers/provider-defaults';
import type { WorkbenchStoreContext } from './context';

export async function updateModelConfig(
  ctx: WorkbenchStoreContext,
  params: ModelUpdateConfigRpcParams
): Promise<void> {
  let saved: ProviderModelConfigItem;
  const state = ctx.getState();
  const client = ctx.getClient();

  if (state.connectionMode === 'live' && client) {
    const rpcSaved = await client.updateModelConfig(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    const resolvedProviderId = inferProviderAccountId({
      provider: rpcSaved.provider,
      providerId: rpcSaved.providerId ?? params.providerId,
      dialect: rpcSaved.dialect,
      baseUrl: rpcSaved.baseUrl,
      modelId: rpcSaved.modelId
    });
    saved = { ...rpcSaved, providerId: resolvedProviderId };
  } else {
    const existing = state.configuredModels.find((m) => m.modelId === params.modelId);
    const profileFallback = state.models.find((m) => m.id === params.modelId);
    const normalizedParamAccount = params.providerId?.trim().toLowerCase();
    const fetchedFallback =
      (normalizedParamAccount
        ? ownRecordGet(state.fetchedModelsByAccount, normalizedParamAccount)?.find(
            (item) => item.id === params.modelId
          )
        : undefined) ??
      Object.values(state.fetchedModelsByAccount)
        .flat()
        .find((item) => item.id === params.modelId) ??
      Object.values(state.fetchedModelsByProvider)
        .flatMap((list) => list ?? [])
        .find((item) => item.id === params.modelId);

    const provider =
      params.provider ??
      existing?.provider ??
      fetchedFallback?.provider ??
      profileFallback?.provider ??
      'openai-compat';
    const maxContextWindow = Math.max(
      4_096,
      Math.round(
        params.maxContextWindow ??
          existing?.maxContextWindow ??
          fetchedFallback?.maxContextWindow ??
          profileFallback?.maxContextWindow ??
          128_000
      )
    );
    const maxOutputTokens = Math.max(
      1_024,
      Math.round(
        params.maxOutputTokens ??
          existing?.maxOutputTokens ??
          fetchedFallback?.maxOutputTokens ??
          profileFallback?.maxOutputTokens ??
          16_384
      )
    );
    const rawEffective =
      params.effectiveContextLimit ??
      existing?.effectiveContextLimit ??
      fetchedFallback?.effectiveContextLimit ??
      profileFallback?.effectiveContextLimit ??
      Math.min(maxContextWindow, 128_000);
    const effectiveContextLimit = clampSweetSpot(
      rawEffective,
      maxContextWindow,
      maxOutputTokens
    );

    const resolvedBaseUrl =
      params.baseUrl !== undefined
        ? params.baseUrl.trim() || undefined
        : existing?.baseUrl ?? profileFallback?.baseUrl;

    const resolvedDialect =
      params.dialect ??
      existing?.dialect ??
      fetchedFallback?.dialect ??
      profileFallback?.dialect ??
      defaultDialectForProvider(provider);

    const resolvedProviderId = inferProviderAccountId({
      provider,
      providerId:
        params.providerId ??
        existing?.providerId ??
        fetchedFallback?.providerId ??
        profileFallback?.providerId,
      dialect: resolvedDialect,
      baseUrl: resolvedBaseUrl,
      modelId: params.modelId
    });

    const resolvedThinkingSupport =
      params.thinkingSupport ??
      existing?.thinkingSupport ??
      fetchedFallback?.thinkingSupport ??
      profileFallback?.capabilities.thinkingSupport;
    const resolvedSupportedEfforts =
      resolvedThinkingSupport === 'effort_levels'
        ? params.supportedReasoningEfforts && params.supportedReasoningEfforts.length > 0
          ? [...params.supportedReasoningEfforts]
          : existing?.supportedReasoningEfforts && existing.supportedReasoningEfforts.length > 0
            ? [...existing.supportedReasoningEfforts]
            : fetchedFallback?.supportedReasoningEfforts &&
                fetchedFallback.supportedReasoningEfforts.length > 0
              ? [...fetchedFallback.supportedReasoningEfforts]
              : profileFallback?.capabilities.supportedReasoningEfforts &&
                  profileFallback.capabilities.supportedReasoningEfforts.length > 0
                ? [...profileFallback.capabilities.supportedReasoningEfforts]
                : [...DEFAULT_REASONING_EFFORTS]
        : undefined;

    const resolvedDefaultEffort =
      resolvedThinkingSupport === 'effort_levels'
        ? params.defaultReasoningEffort === null
          ? undefined
          : (params.defaultReasoningEffort ??
            existing?.defaultReasoningEffort ??
            fetchedFallback?.defaultReasoningEffort ??
            profileFallback?.capabilities.defaultReasoningEffort)
        : undefined;

    saved = {
      modelId: params.modelId,
      displayName:
        params.displayName?.trim() ||
        existing?.displayName ||
        fetchedFallback?.displayName ||
        profileFallback?.displayName ||
        params.modelId,
      provider,
      providerId: resolvedProviderId,
      dialect: resolvedDialect,
      enabled: params.enabled ?? existing?.enabled ?? false,
      maxContextWindow,
      effectiveContextLimit,
      maxOutputTokens,
      trustDomain:
        params.trustDomain ??
        existing?.trustDomain ??
        profileFallback?.trustDomain ??
        inferTrustDomainFromBaseUrl(resolvedBaseUrl),
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      ...(resolvedThinkingSupport !== undefined ? { thinkingSupport: resolvedThinkingSupport } : {}),
      ...(resolvedSupportedEfforts !== undefined
        ? { supportedReasoningEfforts: resolvedSupportedEfforts }
        : {}),
      ...(resolvedDefaultEffort !== undefined
        ? { defaultReasoningEffort: resolvedDefaultEffort }
        : {}),
      ...(params.thinkingMetadataSource !== undefined
        ? { thinkingMetadataSource: params.thinkingMetadataSource }
        : existing?.thinkingMetadataSource !== undefined
          ? { thinkingMetadataSource: existing.thinkingMetadataSource }
          : fetchedFallback?.thinkingMetadataSource !== undefined
            ? { thinkingMetadataSource: fetchedFallback.thinkingMetadataSource }
            : {})
    };
  }

  ctx.setState((prev) => {
    const exists = prev.configuredModels.some((item) => item.modelId === saved.modelId);
    const nextConfigured = exists
      ? prev.configuredModels.map((item) => (item.modelId === saved.modelId ? saved : item))
      : [...prev.configuredModels, saved];
    const nextModels = syncModelProfileFromConfig(prev.models, saved);

    return {
      ...prev,
      configuredModels: nextConfigured,
      models: nextModels
    };
  });
}
