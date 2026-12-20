import {
  buildScopedModelKey,
  validateSweetSpotConfig,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { normalizeModelConfig } from '../runtime-config/model-config.js';
import type { ConfiguredModelLookupScope } from '../runtime-config.js';
import { normalizeProviderId, validateAndNormalizeBaseUrl } from '../vault/validators.js';
import { isRecord } from './types.js';

export interface ResolvedModelDeletionScope extends ConfiguredModelLookupScope {
  modelId: string;
}

export function safeNormalizeProviderId(rawKey: string): string | undefined {
  try {
    return normalizeProviderId(rawKey);
  } catch {
    return undefined;
  }
}

function isValidStrictRemoteBaseUrl(rawUrl: string, provider: ProviderFamily): boolean {
  if (rawUrl.includes('::')) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const normalized = validateAndNormalizeBaseUrl(trimmed, provider);
    return Boolean(normalized && !normalized.includes('::'));
  } catch {
    return false;
  }
}

export function parseScopedModelKey(rawKey: string): {
  scopedKey: string;
  accountId: string;
  baseUrl: string;
  modelId: string;
} | null {
  const trimmed = rawKey.trim();
  const firstSep = trimmed.indexOf('::');
  if (firstSep <= 0) return null;
  const secondSep = trimmed.indexOf('::', firstSep + 2);
  if (secondSep < firstSep + 2) return null;
  const accountId = safeNormalizeProviderId(trimmed.slice(0, firstSep));
  const baseUrl = trimmed.slice(firstSep + 2, secondSep).trim();
  const modelId = trimmed.slice(secondSep + 2).trim();
  if (!accountId || !modelId || modelId.includes('::')) return null;
  if (baseUrl.length > 0 && !isValidStrictRemoteBaseUrl(baseUrl, 'openai-compat')) return null;
  const scopedKey = buildScopedModelKey({ modelId, accountId, baseUrl });
  return { scopedKey, accountId, baseUrl, modelId };
}

export function buildPayloadModelScope(payload: Record<string, unknown>): {
  scopedKey: string;
  scope: ResolvedModelDeletionScope;
} | null {
  if (typeof payload.modelId !== 'string' || !payload.modelId.trim() || payload.modelId.includes('::')) {
    return null;
  }
  const modelId = payload.modelId.trim();
  let providerId: string | undefined;
  if (payload.providerId !== undefined) {
    if (typeof payload.providerId !== 'string') return null;
    providerId = safeNormalizeProviderId(payload.providerId);
    if (!providerId) return null;
  }
  const provider = typeof payload.provider === 'string' ? (payload.provider as ProviderFamily) : undefined;
  const dialect = typeof payload.dialect === 'string' ? (payload.dialect as ProviderDialect) : undefined;
  let baseUrl: string | undefined;
  if (payload.baseUrl !== undefined) {
    if (typeof payload.baseUrl !== 'string' || payload.baseUrl.includes('::')) return null;
    const trimmedUrl = payload.baseUrl.trim();
    if (trimmedUrl.length > 0) {
      if (!isValidStrictRemoteBaseUrl(trimmedUrl, provider ?? 'openai-compat')) return null;
      baseUrl = trimmedUrl;
    }
  }
  const scopedKey = buildScopedModelKey({ modelId, providerId, provider, dialect, baseUrl });
  return {
    scopedKey,
    scope: {
      modelId,
      ...(providerId !== undefined ? { providerId } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(dialect !== undefined ? { dialect } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {})
    }
  };
}

export function validateStrictRemoteModelConfig(payload: unknown): ProviderModelConfigItem | null {
  if (!isRecord(payload)) return null;
  if (
    payload.supportedReasoningEfforts !== undefined &&
    !Array.isArray(payload.supportedReasoningEfforts)
  ) {
    return null;
  }
  if (payload.providerId !== undefined) {
    if (typeof payload.providerId !== 'string' || !safeNormalizeProviderId(payload.providerId)) {
      return null;
    }
  }
  if (payload.baseUrl !== undefined) {
    if (typeof payload.baseUrl !== 'string' || !payload.baseUrl.trim() || payload.baseUrl.includes('::')) {
      return null;
    }
  }
  const normalized = normalizeModelConfig(payload);
  if (!normalized || normalized.modelId.includes('::')) return null;
  if (normalized.baseUrl !== undefined && !isValidStrictRemoteBaseUrl(normalized.baseUrl, normalized.provider)) {
    return null;
  }
  if (
    normalized.maxContextWindow <= 0 ||
    normalized.effectiveContextLimit <= 0 ||
    normalized.maxOutputTokens <= 0 ||
    normalized.effectiveContextLimit > normalized.maxContextWindow
  ) {
    return null;
  }
  try {
    validateSweetSpotConfig({
      id: normalized.modelId,
      displayName: normalized.displayName,
      provider: normalized.provider,
      dialect: normalized.dialect,
      maxContextWindow: normalized.maxContextWindow,
      effectiveContextLimit: normalized.effectiveContextLimit,
      maxOutputTokens: normalized.maxOutputTokens,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
      trustDomain: normalized.trustDomain
    });
  } catch {
    return null;
  }
  return normalized;
}
