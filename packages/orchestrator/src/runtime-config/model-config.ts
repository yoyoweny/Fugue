import {
  computeDefaultEffectiveContextLimit,
  normalizeExplicitReasoningEffort,
  normalizeProviderBaseUrl,
  type ExplicitReasoningEffort,
  type ModelTrustDomain,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ThinkingMetadataSource,
  type ThinkingSupportMode
} from '@fugue/protocol';
import {
  buildConfiguredModelStoreKey,
  VALID_DIALECTS,
  VALID_PROVIDERS,
  VALID_THINKING_METADATA_SOURCES,
  VALID_THINKING_SUPPORT,
  VALID_TRUST_DOMAINS,
  type ConfiguredModelLookupScope
} from './types.js';

export function cloneModelConfig(item: ProviderModelConfigItem): ProviderModelConfigItem {
  const providerId =
    typeof item.providerId === 'string' && item.providerId.trim().length > 0
      ? item.providerId.trim().toLowerCase()
      : undefined;
  return {
    modelId: item.modelId,
    displayName: item.displayName,
    provider: item.provider,
    ...(providerId !== undefined ? { providerId } : {}),
    dialect: item.dialect,
    enabled: item.enabled,
    maxContextWindow: item.maxContextWindow,
    effectiveContextLimit: item.effectiveContextLimit,
    ...(typeof item.effectiveContextLimitCustomized === 'boolean'
      ? { effectiveContextLimitCustomized: item.effectiveContextLimitCustomized }
      : {}),
    maxOutputTokens: item.maxOutputTokens,
    trustDomain: item.trustDomain,
    ...(item.baseUrl !== undefined ? { baseUrl: item.baseUrl } : {}),
    ...(item.thinkingSupport !== undefined ? { thinkingSupport: item.thinkingSupport } : {}),
    ...(item.supportedReasoningEfforts !== undefined
      ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
      : {}),
    ...(item.defaultReasoningEffort !== undefined
      ? { defaultReasoningEffort: item.defaultReasoningEffort }
      : {}),
    ...(item.thinkingMetadataSource !== undefined
      ? { thinkingMetadataSource: item.thinkingMetadataSource }
      : {})
  };
}

export function normalizeModelConfig(raw: unknown): ProviderModelConfigItem | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.modelId !== 'string' ||
    !obj.modelId.trim() ||
    typeof obj.displayName !== 'string' ||
    !obj.displayName.trim() ||
    typeof obj.provider !== 'string' ||
    !VALID_PROVIDERS.has(obj.provider as ProviderFamily) ||
    typeof obj.dialect !== 'string' ||
    !VALID_DIALECTS.has(obj.dialect as ProviderDialect) ||
    typeof obj.enabled !== 'boolean' ||
    typeof obj.maxContextWindow !== 'number' ||
    !Number.isFinite(obj.maxContextWindow) ||
    typeof obj.effectiveContextLimit !== 'number' ||
    !Number.isFinite(obj.effectiveContextLimit) ||
    typeof obj.maxOutputTokens !== 'number' ||
    !Number.isFinite(obj.maxOutputTokens) ||
    typeof obj.trustDomain !== 'string' ||
    !VALID_TRUST_DOMAINS.has(obj.trustDomain as ModelTrustDomain)
  ) {
    return undefined;
  }
  const providerId =
    typeof obj.providerId === 'string' && obj.providerId.trim().length > 0
      ? obj.providerId.trim().toLowerCase()
      : undefined;
  const baseUrl =
    typeof obj.baseUrl === 'string' && obj.baseUrl.trim().length > 0
      ? obj.baseUrl.trim()
      : undefined;
  const thinkingSupport =
    typeof obj.thinkingSupport === 'string' &&
    VALID_THINKING_SUPPORT.has(obj.thinkingSupport as ThinkingSupportMode)
      ? (obj.thinkingSupport as ThinkingSupportMode)
      : undefined;
  const supportedReasoningEfforts = Array.isArray(obj.supportedReasoningEfforts)
    ? obj.supportedReasoningEfforts
        .map((effort) => normalizeExplicitReasoningEffort(effort))
        .filter((effort): effort is ExplicitReasoningEffort => effort !== undefined)
    : undefined;
  const effectiveContextLimitCustomized =
    typeof obj.effectiveContextLimitCustomized === 'boolean'
      ? obj.effectiveContextLimitCustomized
      : undefined;
  const defaultReasoningEffort = normalizeExplicitReasoningEffort(obj.defaultReasoningEffort);
  const thinkingMetadataSource =
    typeof obj.thinkingMetadataSource === 'string' &&
    VALID_THINKING_METADATA_SOURCES.has(obj.thinkingMetadataSource as ThinkingMetadataSource)
      ? (obj.thinkingMetadataSource as ThinkingMetadataSource)
      : undefined;
  return {
    modelId: obj.modelId.trim(),
    displayName: obj.displayName.trim(),
    provider: obj.provider as ProviderFamily,
    ...(providerId !== undefined ? { providerId } : {}),
    dialect: obj.dialect as ProviderDialect,
    enabled: obj.enabled,
    maxContextWindow: obj.maxContextWindow,
    effectiveContextLimit: obj.effectiveContextLimit,
    ...(effectiveContextLimitCustomized !== undefined ? { effectiveContextLimitCustomized } : {}),
    maxOutputTokens: obj.maxOutputTokens,
    trustDomain: obj.trustDomain as ModelTrustDomain,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(thinkingSupport !== undefined ? { thinkingSupport } : {}),
    ...(supportedReasoningEfforts !== undefined && supportedReasoningEfforts.length > 0
      ? { supportedReasoningEfforts }
      : {}),
    ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {}),
    ...(thinkingMetadataSource !== undefined ? { thinkingMetadataSource } : {})
  };
}

export function listSortedConfiguredModels(
  configuredModels: Record<string, ProviderModelConfigItem>
): ProviderModelConfigItem[] {
  return Object.values(configuredModels)
    .map(cloneModelConfig)
    .sort((a, b) => {
      const idCmp = a.modelId.localeCompare(b.modelId);
      if (idCmp !== 0) {
        return idCmp;
      }
      const acctCmp = (a.providerId ?? '').localeCompare(b.providerId ?? '');
      if (acctCmp !== 0) {
        return acctCmp;
      }
      return (a.baseUrl ?? '').localeCompare(b.baseUrl ?? '');
    });
}

export function findConfiguredModel(
  configuredModels: Record<string, ProviderModelConfigItem>,
  modelId: string,
  scope?: ConfiguredModelLookupScope
): ProviderModelConfigItem | undefined {
  const trimmedId = modelId.trim();
  if (!trimmedId) {
    return undefined;
  }

  if (
    scope &&
    (scope.providerId !== undefined || scope.baseUrl !== undefined || scope.provider !== undefined)
  ) {
    const exactKey = buildConfiguredModelStoreKey({
      modelId: trimmedId,
      providerId: scope.providerId,
      provider: scope.provider,
      dialect: scope.dialect,
      baseUrl: scope.baseUrl
    });
    const exact = Object.hasOwn(configuredModels, exactKey) ? configuredModels[exactKey] : undefined;
    if (exact) {
      return cloneModelConfig(exact);
    }

    const targetUrl = normalizeProviderBaseUrl(scope.baseUrl);
    if (targetUrl.length > 0) {
      return undefined;
    }

    const rawAcct = (scope.providerId ?? '').trim().toLowerCase();
    if (rawAcct.length > 0 && rawAcct !== 'openai-compat') {
      for (const [k, item] of Object.entries(configuredModels)) {
        if (item.modelId === trimmedId && k.startsWith(`${rawAcct}::`)) {
          return cloneModelConfig(item);
        }
      }
      return undefined;
    }
  }

  const direct = Object.hasOwn(configuredModels, trimmedId) ? configuredModels[trimmedId] : undefined;
  if (direct) {
    return cloneModelConfig(direct);
  }

  let fallbackMatch: ProviderModelConfigItem | undefined;
  for (const item of Object.values(configuredModels)) {
    if (item.modelId !== trimmedId) {
      continue;
    }
    if (!fallbackMatch) {
      fallbackMatch = item;
    } else if (fallbackMatch.providerId === 'custom' && item.providerId !== 'custom') {
      fallbackMatch = item;
    }
  }
  return fallbackMatch ? cloneModelConfig(fallbackMatch) : undefined;
}

export function computeStaleModelLimitUpgrades(
  configuredModels: Record<string, ProviderModelConfigItem>
): ProviderModelConfigItem[] {
  const updates: ProviderModelConfigItem[] = [];
  for (const item of Object.values(configuredModels)) {
    if (
      item.effectiveContextLimitCustomized !== true &&
      item.maxContextWindow >= 256_000 &&
      item.effectiveContextLimit <= 96_000
    ) {
      const target = computeDefaultEffectiveContextLimit(
        item.maxContextWindow,
        item.maxOutputTokens
      );
      if (target > item.effectiveContextLimit) {
        updates.push({
          ...cloneModelConfig(item),
          effectiveContextLimit: target
        });
      }
    }
  }
  return updates;
}
