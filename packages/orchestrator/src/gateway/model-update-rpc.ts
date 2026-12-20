import {
  computeDefaultEffectiveContextLimit,
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  validateSweetSpotConfig,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ModelTrustDomain,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ThinkingMetadataSource,
  type ThinkingSupportMode
} from '@fugue/protocol';
import {
  inferModelThinkingCapabilities,
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl,
  type ModelRegistry
} from '@fugue/providers';
import { OrchestratorValidationError } from '../orchestrator.js';
import { normalizeProviderId, requireProvider } from '../provider-vault.js';
import {
  readRpcOptionalExplicitEffort,
  readRpcOptionalFiniteNumber,
  readRpcOptionalString,
  readRpcOptionalSupportedEfforts,
  readRpcRequiredString,
  VALID_DIALECTS,
  VALID_THINKING_METADATA_SOURCES,
  VALID_THINKING_SUPPORT,
  VALID_TRUST_DOMAINS
} from '../rpc/rpc-utils.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { GatewaySessionController, RpcMethodHandler } from './types.js';

function defaultDialectForProvider(provider: ProviderFamily): ProviderDialect {
  if (provider === 'anthropic') return 'anthropic-messages';
  if (provider === 'gemini') return 'gemini-native';
  return 'openai-standard';
}

function normalizeModelBaseUrl(provider: ProviderFamily, rawUrl: string): string {
  if (provider === 'openai-compat') {
    return normalizeOpenAICompatBaseUrl(rawUrl);
  }
  if (provider === 'gemini') {
    return normalizeGeminiBaseUrl(rawUrl);
  }
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/v1/messages'.length).replace(/\/+$/, '');
  } else if (/\/models$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/models'.length).replace(/\/+$/, '');
  }
  return trimmed;
}

export function registerModelUpdateRpcMethod(ctx: {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  modelRegistry?: ModelRegistry;
  runtimeSettings?: RuntimeSettingsStore;
  sessionHost?: GatewaySessionController;
}): void {
  const { registerMethod, modelRegistry, runtimeSettings } = ctx;
  if (!runtimeSettings || !modelRegistry) {
    return;
  }

  registerMethod('model.updateConfig', async (params): Promise<ProviderModelConfigItem> => {
    const modelId = readRpcRequiredString(params, 'modelId').trim();
    const rawProvider = readRpcOptionalString(params, 'provider');
    const explicitProviderId = normalizeProviderId(params.providerId);
    let explicitBaseUrl: string | null | undefined;
    if (params.baseUrl !== undefined) {
      if (params.baseUrl === null) {
        explicitBaseUrl = null;
      } else if (typeof params.baseUrl === 'string') {
        explicitBaseUrl = params.baseUrl.trim();
      } else {
        throw new OrchestratorValidationError('RPC parameter "baseUrl" must be a string.');
      }
    }

    const hasExplicitScope =
      explicitProviderId !== undefined ||
      (typeof explicitBaseUrl === 'string' && explicitBaseUrl.length > 0);
    const fallbackUnscopedCfg = runtimeSettings.getConfiguredModel(modelId);
    const builtinProfile = modelRegistry.get(modelId);

    const provider = rawProvider
      ? requireProvider(rawProvider)
      : (fallbackUnscopedCfg?.provider ?? builtinProfile?.provider);
    if (!provider) {
      throw new OrchestratorValidationError(
        `RPC parameter "provider" is required when configuring unknown model "${modelId}".`
      );
    }

    const normalizedExplicitBaseUrl =
      typeof explicitBaseUrl === 'string' && explicitBaseUrl.length > 0
        ? normalizeModelBaseUrl(provider, explicitBaseUrl)
        : undefined;

    const rawDialect = readRpcOptionalString(params, 'dialect');
    if (rawDialect !== undefined && !VALID_DIALECTS.has(rawDialect as ProviderDialect)) {
      throw new OrchestratorValidationError(`Unsupported model dialect: "${rawDialect}".`);
    }

    const existingCfg = hasExplicitScope
      ? runtimeSettings.getConfiguredModel(modelId, {
          provider,
          ...(explicitProviderId !== undefined ? { providerId: explicitProviderId } : {}),
          ...(rawDialect !== undefined ? { dialect: rawDialect as ProviderDialect } : {}),
          ...(normalizedExplicitBaseUrl !== undefined
            ? { baseUrl: normalizedExplicitBaseUrl }
            : {})
        })
      : fallbackUnscopedCfg;

    let baseUrl: string | undefined;
    if (explicitBaseUrl === null) {
      baseUrl = undefined;
    } else if (normalizedExplicitBaseUrl !== undefined) {
      baseUrl = normalizedExplicitBaseUrl;
    } else if (existingCfg?.baseUrl !== undefined) {
      baseUrl = existingCfg.baseUrl;
    } else if (!hasExplicitScope) {
      baseUrl = builtinProfile?.baseUrl;
    }

    const dialect: ProviderDialect =
      (rawDialect as ProviderDialect | undefined) ??
      existingCfg?.dialect ??
      builtinProfile?.dialect ??
      defaultDialectForProvider(provider);

    const inheritedProviderId =
      existingCfg?.provider === provider
        ? existingCfg.providerId
        : !hasExplicitScope && builtinProfile?.provider === provider
          ? builtinProfile.providerId
          : undefined;
    const resolvedProviderId = inferProviderAccountId({
      provider,
      providerId: explicitProviderId ?? inheritedProviderId,
      dialect,
      baseUrl,
      modelId
    });

    const existingScopedProfile = modelRegistry.getScoped({
      modelId,
      providerId: resolvedProviderId,
      provider,
      dialect,
      ...(baseUrl !== undefined ? { baseUrl } : {})
    });
    const referenceProfile = existingScopedProfile ?? builtinProfile;

    const rawDisplayName = readRpcOptionalString(params, 'displayName');
    const displayName =
      rawDisplayName && rawDisplayName.trim().length > 0
        ? rawDisplayName.trim()
        : (existingCfg?.displayName ?? referenceProfile?.displayName ?? modelId);

    let enabled = existingCfg?.enabled ?? false;
    if (params.enabled !== undefined && params.enabled !== null) {
      if (typeof params.enabled !== 'boolean') {
        throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
      }
      enabled = params.enabled;
    }

    const maxContextWindow =
      readRpcOptionalFiniteNumber(params, 'maxContextWindow') ??
      existingCfg?.maxContextWindow ??
      referenceProfile?.maxContextWindow ??
      128_000;
    const maxOutputTokens =
      readRpcOptionalFiniteNumber(params, 'maxOutputTokens') ??
      existingCfg?.maxOutputTokens ??
      referenceProfile?.maxOutputTokens ??
      16_384;
    const effectiveContextLimit =
      readRpcOptionalFiniteNumber(params, 'effectiveContextLimit') ??
      existingCfg?.effectiveContextLimit ??
      referenceProfile?.effectiveContextLimit ??
      computeDefaultEffectiveContextLimit(maxContextWindow, maxOutputTokens);

    let effectiveContextLimitCustomized = existingCfg?.effectiveContextLimitCustomized;
    if (
      params.effectiveContextLimitCustomized !== undefined &&
      params.effectiveContextLimitCustomized !== null
    ) {
      if (typeof params.effectiveContextLimitCustomized !== 'boolean') {
        throw new OrchestratorValidationError(
          'RPC parameter "effectiveContextLimitCustomized" must be a boolean.'
        );
      }
      effectiveContextLimitCustomized = params.effectiveContextLimitCustomized;
    }

    const rawTrustDomain = readRpcOptionalString(params, 'trustDomain');
    if (
      rawTrustDomain !== undefined &&
      !VALID_TRUST_DOMAINS.has(rawTrustDomain as ModelTrustDomain)
    ) {
      throw new OrchestratorValidationError(`Unsupported trustDomain: "${rawTrustDomain}".`);
    }
    const trustDomain: ModelTrustDomain =
      (rawTrustDomain as ModelTrustDomain | undefined) ??
      existingCfg?.trustDomain ??
      existingScopedProfile?.trustDomain ??
      'public_cloud';

    const rawThinkingSupport = readRpcOptionalString(params, 'thinkingSupport');
    if (
      rawThinkingSupport !== undefined &&
      !VALID_THINKING_SUPPORT.has(rawThinkingSupport as ThinkingSupportMode)
    ) {
      throw new OrchestratorValidationError(
        `Unsupported thinkingSupport: "${rawThinkingSupport}".`
      );
    }
    const explicitEfforts = readRpcOptionalSupportedEfforts(params);
    const clearingDefaultEffort = params.defaultReasoningEffort === null;
    const explicitDefaultEffort = clearingDefaultEffort
      ? undefined
      : readRpcOptionalExplicitEffort(params);
    const inferredThinking = inferModelThinkingCapabilities(modelId, provider, dialect);

    const thinkingSupport: ThinkingSupportMode =
      (rawThinkingSupport as ThinkingSupportMode | undefined) ??
      existingCfg?.thinkingSupport ??
      referenceProfile?.capabilities.thinkingSupport ??
      inferredThinking.thinkingSupport;

    const supportedReasoningEfforts: ExplicitReasoningEffort[] | undefined =
      thinkingSupport === 'effort_levels'
        ? explicitEfforts && explicitEfforts.length > 0
          ? explicitEfforts
          : existingCfg?.supportedReasoningEfforts &&
              existingCfg.supportedReasoningEfforts.length > 0
            ? [...existingCfg.supportedReasoningEfforts]
            : referenceProfile?.capabilities.supportedReasoningEfforts &&
                referenceProfile.capabilities.supportedReasoningEfforts.length > 0
              ? [...referenceProfile.capabilities.supportedReasoningEfforts]
              : inferredThinking.supportedReasoningEfforts ?? [...DEFAULT_REASONING_EFFORTS]
        : undefined;

    const candidateDefaultEffort: ExplicitReasoningEffort | undefined =
      thinkingSupport === 'effort_levels' && !clearingDefaultEffort
        ? (explicitDefaultEffort ??
          existingCfg?.defaultReasoningEffort ??
          referenceProfile?.capabilities.defaultReasoningEffort ??
          inferredThinking.defaultReasoningEffort)
        : undefined;
    const defaultReasoningEffort: ExplicitReasoningEffort | undefined =
      candidateDefaultEffort !== undefined &&
      supportedReasoningEfforts?.includes(candidateDefaultEffort)
        ? candidateDefaultEffort
        : undefined;

    const rawThinkingMetadataSource = readRpcOptionalString(params, 'thinkingMetadataSource');
    if (
      rawThinkingMetadataSource !== undefined &&
      !VALID_THINKING_METADATA_SOURCES.has(
        rawThinkingMetadataSource as ThinkingMetadataSource
      )
    ) {
      throw new OrchestratorValidationError(
        `Unsupported thinkingMetadataSource: "${rawThinkingMetadataSource}".`
      );
    }
    const thinkingMetadataSource: ThinkingMetadataSource | undefined =
      (rawThinkingMetadataSource as ThinkingMetadataSource | undefined) ??
      existingCfg?.thinkingMetadataSource;

    const nextProfile: ModelProfile = {
      id: modelId,
      displayName,
      provider,
      providerId: resolvedProviderId,
      dialect,
      maxContextWindow,
      effectiveContextLimit,
      maxOutputTokens,
      capabilities: {
        tools: referenceProfile?.capabilities.tools ?? true,
        thinking: thinkingSupport !== 'none',
        vision:
          referenceProfile?.capabilities.vision ??
          (provider === 'anthropic' || provider === 'gemini'),
        promptCaching: referenceProfile?.capabilities.promptCaching ?? true,
        thinkingSupport,
        ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
        ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
      },
      ...(existingScopedProfile?.pricingPerMillion
        ? { pricingPerMillion: existingScopedProfile.pricingPerMillion }
        : !hasExplicitScope && builtinProfile?.pricingPerMillion
          ? { pricingPerMillion: builtinProfile.pricingPerMillion }
          : {}),
      trustDomain,
      ...(baseUrl !== undefined ? { baseUrl } : {})
    };

    validateSweetSpotConfig(nextProfile);

    const item: ProviderModelConfigItem = {
      modelId,
      displayName,
      provider,
      providerId: resolvedProviderId,
      dialect,
      enabled,
      maxContextWindow,
      effectiveContextLimit,
      ...(typeof effectiveContextLimitCustomized === 'boolean'
        ? { effectiveContextLimitCustomized }
        : {}),
      maxOutputTokens,
      trustDomain,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      thinkingSupport,
      ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
      ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {}),
      ...(thinkingMetadataSource !== undefined ? { thinkingMetadataSource } : {})
    };

    const persisted = await runtimeSettings.upsertConfiguredModel(item);
    if (hasExplicitScope) {
      modelRegistry.registerScoped(nextProfile);
    } else {
      modelRegistry.register(nextProfile);
    }
    if (referenceProfile?.trustDomain !== trustDomain || existingCfg?.trustDomain !== trustDomain) {
      await ctx.sessionHost?.invalidateModelClearance?.(modelId);
    }
    return persisted;
  });
}
