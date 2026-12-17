import {
  inferProviderAccountId,
  type ModelProfile,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ThinkingMetadataSource
} from '@fugue/protocol';
import {
  BUILTIN_MODEL_PROFILES,
  inferModelThinkingCapabilities
} from '../model-registry.js';
import {
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl
} from '../url-utils.js';
import {
  compareIds,
  extractRemoteThinkingMetadata,
  extractRemoteTokenLimits,
  inferOpenAICompatDialect,
  isNonChatGeminiModelId,
  isNonChatOpenAIModelId,
  isRecord,
  readNonEmptyString,
  sanitizeTokenLimits
} from './metadata-parser.js';

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

export function buildOpenAICompatModelsUrl(baseUrl?: string): string {
  const normalized = normalizeOpenAICompatBaseUrl(baseUrl);
  return `${normalized}/models`;
}

export function buildAnthropicModelsUrl(baseUrl?: string): string {
  const raw = baseUrl?.trim() || DEFAULT_ANTHROPIC_BASE_URL;
  let trimmed = raw.replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/messages'.length);
  }
  if (/\/v1\/models$/i.test(trimmed)) {
    return trimmed;
  }
  if (/\/v1$/i.test(trimmed)) {
    return `${trimmed}/models`;
  }
  return `${trimmed}/v1/models`;
}

export function buildGeminiModelsUrl(baseUrl?: string): string {
  const cleaned = baseUrl
    ?.trim()
    .replace(/\/models\/[^/?#]+:(?:streamGenerateContent|generateContent)$/i, '');
  const normalized = normalizeGeminiBaseUrl(cleaned);
  return `${normalized}/models`;
}

export function buildCatalogModelsForProvider(
  provider: ProviderFamily,
  effectiveProviderId?: string,
  stampProviderId?: string
): ProviderFetchedModelItem[] {
  const familyModels = BUILTIN_MODEL_PROFILES.filter((profile) => profile.provider === provider);
  const filtered =
    effectiveProviderId && provider === 'openai-compat'
      ? familyModels.filter(
          (profile) =>
            inferProviderAccountId({
              provider: profile.provider,
              providerId: profile.providerId,
              dialect: profile.dialect,
              baseUrl: profile.baseUrl,
              modelId: profile.id
            }) === effectiveProviderId
        )
      : familyModels;

  return filtered
    .map((profile): ProviderFetchedModelItem => {
      const inferred = inferModelThinkingCapabilities(
        profile.id,
        profile.provider,
        profile.dialect
      );
      const thinkingSupport = profile.capabilities.thinkingSupport ?? inferred.thinkingSupport;
      const supportedReasoningEfforts = profile.capabilities.supportedReasoningEfforts
        ? [...profile.capabilities.supportedReasoningEfforts]
        : inferred.supportedReasoningEfforts;
      const defaultReasoningEffort =
        profile.capabilities.defaultReasoningEffort ?? inferred.defaultReasoningEffort;
      return {
        id: profile.id,
        displayName: profile.displayName,
        provider: profile.provider,
        ...(stampProviderId ? { providerId: stampProviderId } : {}),
        dialect: profile.dialect,
        maxContextWindow: profile.maxContextWindow,
        effectiveContextLimit: profile.effectiveContextLimit,
        maxOutputTokens: profile.maxOutputTokens,
        thinkingSupport,
        ...(supportedReasoningEfforts ? { supportedReasoningEfforts } : {}),
        ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {}),
        thinkingMetadataSource: 'catalog'
      };
    })
    .sort((a, b) => compareIds(a.id, b.id));
}

export function parseOpenAICompatModels(
  payload: unknown,
  baseUrl: string | undefined,
  builtinById: ReadonlyMap<string, ModelProfile>
): ProviderFetchedModelItem[] {
  let rawEntries: unknown[];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (isRecord(payload) && Array.isArray(payload.data)) {
    rawEntries = payload.data;
  } else if (isRecord(payload) && Array.isArray(payload.models)) {
    rawEntries = payload.models;
  } else {
    throw new Error('Unexpected OpenAI-compatible /models response shape');
  }

  const deduped = new Map<string, ProviderFetchedModelItem>();

  for (const entry of rawEntries) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = readNonEmptyString(entry, ['id', 'model']);
    if (!id) {
      continue;
    }

    const preset = builtinById.get(id);
    if (!preset && isNonChatOpenAIModelId(id)) {
      continue;
    }
    const rawDisplayName = readNonEmptyString(entry, ['display_name', 'displayName', 'name']);
    const remoteLimits = extractRemoteTokenLimits(entry);
    const { maxContextWindow, maxOutputTokens, effectiveContextLimit } = sanitizeTokenLimits(
      remoteLimits.contextWindow,
      remoteLimits.maxOutputTokens,
      preset
    );

    const dialect: ProviderDialect =
      preset && preset.provider === 'openai-compat'
        ? preset.dialect
        : inferOpenAICompatDialect(id, baseUrl);

    const remoteThinking = extractRemoteThinkingMetadata(entry, id, 'openai-compat', dialect);
    const thinkingMeta =
      remoteThinking ?? inferModelThinkingCapabilities(id, 'openai-compat', dialect);
    const thinkingMetadataSource: Exclude<ThinkingMetadataSource, 'manual'> =
      remoteThinking?.thinkingMetadataSource ?? 'catalog';

    deduped.set(id, {
      id,
      displayName: preset?.displayName ?? rawDisplayName ?? id,
      provider: 'openai-compat',
      dialect,
      maxContextWindow,
      effectiveContextLimit,
      maxOutputTokens,
      thinkingSupport: thinkingMeta.thinkingSupport,
      ...(thinkingMeta.supportedReasoningEfforts
        ? { supportedReasoningEfforts: thinkingMeta.supportedReasoningEfforts }
        : {}),
      ...(thinkingMeta.defaultReasoningEffort !== undefined
        ? { defaultReasoningEffort: thinkingMeta.defaultReasoningEffort }
        : {}),
      thinkingMetadataSource
    });
  }

  return Array.from(deduped.values()).sort((a, b) => compareIds(a.id, b.id));
}

export function parseAnthropicModels(
  payload: unknown,
  builtinById: ReadonlyMap<string, ModelProfile>
): ProviderFetchedModelItem[] {
  let rawEntries: unknown[];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (isRecord(payload) && Array.isArray(payload.data)) {
    rawEntries = payload.data;
  } else {
    throw new Error('Unexpected Anthropic /v1/models response shape');
  }

  const deduped = new Map<string, ProviderFetchedModelItem>();

  for (const entry of rawEntries) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = readNonEmptyString(entry, ['id']);
    if (!id) {
      continue;
    }

    const preset = builtinById.get(id);
    const rawDisplayName = readNonEmptyString(entry, ['display_name', 'displayName', 'name']);
    const remoteLimits = extractRemoteTokenLimits(entry);
    const { maxContextWindow, maxOutputTokens, effectiveContextLimit } = sanitizeTokenLimits(
      remoteLimits.contextWindow,
      remoteLimits.maxOutputTokens,
      preset
    );

    const remoteThinking = extractRemoteThinkingMetadata(
      entry,
      id,
      'anthropic',
      'anthropic-messages'
    );
    const thinkingMeta =
      remoteThinking ?? inferModelThinkingCapabilities(id, 'anthropic', 'anthropic-messages');
    const thinkingMetadataSource: Exclude<ThinkingMetadataSource, 'manual'> =
      remoteThinking?.thinkingMetadataSource ?? 'catalog';

    deduped.set(id, {
      id,
      displayName: rawDisplayName ?? preset?.displayName ?? id,
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow,
      effectiveContextLimit,
      maxOutputTokens,
      thinkingSupport: thinkingMeta.thinkingSupport,
      ...(thinkingMeta.supportedReasoningEfforts
        ? { supportedReasoningEfforts: thinkingMeta.supportedReasoningEfforts }
        : {}),
      ...(thinkingMeta.defaultReasoningEffort !== undefined
        ? { defaultReasoningEffort: thinkingMeta.defaultReasoningEffort }
        : {}),
      thinkingMetadataSource
    });
  }

  return Array.from(deduped.values()).sort((a, b) => compareIds(a.id, b.id));
}

export function parseGeminiModels(
  payload: unknown,
  builtinById: ReadonlyMap<string, ModelProfile>
): ProviderFetchedModelItem[] {
  let rawEntries: unknown[];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (isRecord(payload) && Array.isArray(payload.models)) {
    rawEntries = payload.models;
  } else {
    throw new Error('Unexpected Gemini /v1beta/models response shape');
  }

  const deduped = new Map<string, ProviderFetchedModelItem>();

  for (const entry of rawEntries) {
    if (!isRecord(entry)) {
      continue;
    }

    if (
      Array.isArray(entry.supportedGenerationMethods) &&
      entry.supportedGenerationMethods.length > 0 &&
      !entry.supportedGenerationMethods.includes('generateContent')
    ) {
      continue;
    }

    const rawName = readNonEmptyString(entry, ['name', 'id']);
    if (!rawName) {
      continue;
    }
    const id = rawName.replace(/^models\//, '').trim();
    if (id.length === 0) {
      continue;
    }

    const preset = builtinById.get(id);
    if (!preset && isNonChatGeminiModelId(id)) {
      continue;
    }
    const rawDisplayName = readNonEmptyString(entry, ['displayName', 'display_name']);
    const remoteLimits = extractRemoteTokenLimits(entry);
    const { maxContextWindow, maxOutputTokens, effectiveContextLimit } = sanitizeTokenLimits(
      remoteLimits.contextWindow,
      remoteLimits.maxOutputTokens,
      preset
    );

    const remoteThinking = extractRemoteThinkingMetadata(entry, id, 'gemini', 'gemini-native');
    const thinkingMeta =
      remoteThinking ?? inferModelThinkingCapabilities(id, 'gemini', 'gemini-native');
    const thinkingMetadataSource: Exclude<ThinkingMetadataSource, 'manual'> =
      remoteThinking?.thinkingMetadataSource ?? 'catalog';

    deduped.set(id, {
      id,
      displayName: rawDisplayName ?? preset?.displayName ?? id,
      provider: 'gemini',
      dialect: 'gemini-native',
      maxContextWindow,
      effectiveContextLimit,
      maxOutputTokens,
      thinkingSupport: thinkingMeta.thinkingSupport,
      ...(thinkingMeta.supportedReasoningEfforts
        ? { supportedReasoningEfforts: thinkingMeta.supportedReasoningEfforts }
        : {}),
      ...(thinkingMeta.defaultReasoningEffort !== undefined
        ? { defaultReasoningEffort: thinkingMeta.defaultReasoningEffort }
        : {}),
      thinkingMetadataSource
    });
  }

  return Array.from(deduped.values()).sort((a, b) => compareIds(a.id, b.id));
}
