import {
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  type ModelProfile,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import {
  createProviderAdapter,
  inferModelThinkingCapabilities,
  type ModelRegistry
} from '@fugue/providers';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { ProviderResolver } from '../session-host.js';
import { formatProviderAccountLabel } from './types.js';

export function restorePersistedModelsIntoRegistry(
  runtimeSettings: RuntimeSettingsStore,
  modelRegistry: ModelRegistry
): void {
  for (const item of runtimeSettings.listConfiguredModels()) {
    const existing = modelRegistry.getScoped({
      modelId: item.modelId,
      providerId: item.providerId,
      provider: item.provider,
      dialect: item.dialect,
      baseUrl: item.baseUrl
    });
    const inferred = inferModelThinkingCapabilities(item.modelId, item.provider, item.dialect);
    const thinkingSupport =
      item.thinkingSupport ?? existing?.capabilities.thinkingSupport ?? inferred.thinkingSupport;
    const supportedReasoningEfforts =
      thinkingSupport === 'effort_levels'
        ? item.supportedReasoningEfforts && item.supportedReasoningEfforts.length > 0
          ? [...item.supportedReasoningEfforts]
          : existing?.capabilities.supportedReasoningEfforts &&
              existing.capabilities.supportedReasoningEfforts.length > 0
            ? [...existing.capabilities.supportedReasoningEfforts]
            : inferred.supportedReasoningEfforts ?? [...DEFAULT_REASONING_EFFORTS]
        : undefined;
    const defaultReasoningEffort =
      thinkingSupport === 'effort_levels'
        ? (item.defaultReasoningEffort ??
          existing?.capabilities.defaultReasoningEffort ??
          inferred.defaultReasoningEffort)
        : undefined;
    const providerId = inferProviderAccountId({
      provider: item.provider,
      providerId: item.providerId,
      dialect: item.dialect,
      baseUrl: item.baseUrl,
      modelId: item.modelId
    });
    const restoredProfile: ModelProfile = {
      id: item.modelId,
      displayName: item.displayName,
      provider: item.provider,
      providerId,
      dialect: item.dialect,
      maxContextWindow: item.maxContextWindow,
      effectiveContextLimit: item.effectiveContextLimit,
      maxOutputTokens: item.maxOutputTokens,
      capabilities: {
        tools: existing?.capabilities.tools ?? true,
        thinking: thinkingSupport !== 'none',
        vision:
          existing?.capabilities.vision ??
          (item.provider === 'anthropic' || item.provider === 'gemini'),
        promptCaching: existing?.capabilities.promptCaching ?? true,
        thinkingSupport,
        ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
        ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
      },
      ...(existing?.pricingPerMillion ? { pricingPerMillion: existing.pricingPerMillion } : {}),
      trustDomain: item.trustDomain,
      ...(item.baseUrl !== undefined ? { baseUrl: item.baseUrl } : {})
    };
    try {
      if (item.providerId === 'custom' || (item.baseUrl && !existing)) {
        modelRegistry.registerScoped(restoredProfile);
      } else {
        modelRegistry.register(restoredProfile);
      }
    } catch {
      // Skip invalid persisted entry without blocking daemon startup.
    }
  }
}

export function registerSyncedModelConfigInRegistry(
  modelRegistry: ModelRegistry,
  item: ProviderModelConfigItem
): void {
  const inferred = inferModelThinkingCapabilities(item.modelId, item.provider, item.dialect);
  const thinkingSupport = item.thinkingSupport ?? inferred.thinkingSupport;
  const providerId = inferProviderAccountId({
    provider: item.provider,
    providerId: item.providerId,
    dialect: item.dialect,
    baseUrl: item.baseUrl,
    modelId: item.modelId
  });
  const profile: ModelProfile = {
    id: item.modelId,
    displayName: item.displayName,
    provider: item.provider,
    providerId,
    dialect: item.dialect,
    maxContextWindow: item.maxContextWindow,
    effectiveContextLimit: item.effectiveContextLimit,
    maxOutputTokens: item.maxOutputTokens,
    capabilities: {
      tools: true,
      thinking: thinkingSupport !== 'none',
      vision: item.provider === 'anthropic' || item.provider === 'gemini',
      promptCaching: true,
      thinkingSupport,
      ...(item.supportedReasoningEfforts !== undefined
        ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
        : {}),
      ...(item.defaultReasoningEffort !== undefined
        ? { defaultReasoningEffort: item.defaultReasoningEffort }
        : {})
    },
    trustDomain: item.trustDomain,
    ...(item.baseUrl !== undefined ? { baseUrl: item.baseUrl } : {})
  };
  try {
    if (item.providerId === 'custom' || item.baseUrl) {
      modelRegistry.registerScoped(profile);
    } else {
      modelRegistry.register(profile);
    }
  } catch {
    // Ignore invalid custom synced model specs
  }
}

export function createDefaultProviderResolver(providerVault: LocalProviderVault): ProviderResolver {
  return (_agent, model) => {
    const credential = providerVault.resolveAuthForModel(model);
    if (!credential) {
      const accountId = inferProviderAccountId({
        provider: model.provider,
        providerId: model.providerId,
        dialect: model.dialect,
        baseUrl: model.baseUrl,
        modelId: model.id
      });
      const accountLabel = formatProviderAccountLabel(accountId);
      throw new OrchestratorValidationError(
        `No API key configured for ${accountLabel} (${model.id}). Open Settings → Models & Engines → ${accountLabel} to save your API key.`
      );
    }
    return createProviderAdapter(model, credential);
  };
}
