import {
  computeDefaultEffectiveContextLimit,
  computeOutputReserve,
  DEFAULT_REASONING_EFFORTS,
  EXPLICIT_REASONING_EFFORTS,
  inferProviderAccountId,
  normalizeExplicitReasoningEffort,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderFetchModelsRpcResult,
  type ThinkingMetadataSource,
  type ThinkingSupportMode
} from '@fugue/protocol';
import {
  extractErrorSummary,
  ProviderHttpError,
  redactSnapshotUrl,
  type FetchLike
} from './adapter-utils.js';
import {
  BUILTIN_MODEL_PROFILES,
  inferModelThinkingCapabilities
} from './model-registry.js';
import {
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl,
  redactKeyFragments
} from './url-utils.js';

export interface FetchProviderModelsOptions {
  provider: ProviderFamily;
  /** Optional logical provider account ID (`'openai'`, `'deepseek'`, `'anthropic'`, `'gemini'`, `'custom'`). */
  providerId?: string;
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

const DEFAULT_MAX_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

const NON_CHAT_OPENAI_MODEL_PATTERN =
  /(?:^|[-_/.])(?:text-)?embeddings?(?:$|[-_/.0-9])|(?:^|[-_/.])(?:tts|whisper|dall-?e|(?:omni-)?moderation|realtime|audio|images?|babbage|davinci|transcribe)(?:$|[-_/.0-9])/i;

const NON_CHAT_GEMINI_MODEL_PATTERN =
  /(?:^|[-_/.])(?:nano-banana|imagen|lyria|veo|aqa|robotics|computer-use|transcribe|(?:text-)?embeddings?)(?:$|[-_/.0-9])|-(?:image|tts|audio|live)(?:$|[-_/.0-9])/i;

function isNonChatOpenAIModelId(modelId: string): boolean {
  return NON_CHAT_OPENAI_MODEL_PATTERN.test(modelId.trim());
}

function isNonChatGeminiModelId(modelId: string): boolean {
  return NON_CHAT_GEMINI_MODEL_PATTERN.test(modelId.trim());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function readPositiveInteger(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return Math.floor(val);
    }
  }
  return undefined;
}

function readNonEmptyString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function sanitizeText(text: string, apiKey: string): string {
  let cleaned = redactKeyFragments(text);
  const trimmedKey = apiKey.trim();
  if (trimmedKey.length > 0) {
    cleaned = cleaned.split(trimmedKey).join('[REDACTED]');
  }
  return cleaned;
}

function buildOpenAICompatModelsUrl(baseUrl?: string): string {
  const normalized = normalizeOpenAICompatBaseUrl(baseUrl);
  return `${normalized}/models`;
}

function buildAnthropicModelsUrl(baseUrl?: string): string {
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

function buildGeminiModelsUrl(baseUrl?: string): string {
  const cleaned = baseUrl
    ?.trim()
    .replace(/\/models\/[^/?#]+:(?:streamGenerateContent|generateContent)$/i, '');
  const normalized = normalizeGeminiBaseUrl(cleaned);
  return `${normalized}/models`;
}

export function inferOpenAICompatDialect(modelId: string, baseUrl?: string): ProviderDialect {
  const normalizedId = modelId.trim().toLowerCase();
  if (/(?:^|\/)deepseek/i.test(normalizedId)) {
    return 'deepseek-reasoning';
  }
  if (/(?:^|\/)(?:qwen|qwq)/i.test(normalizedId)) {
    return 'qwen-compatible';
  }
  if (/(?:^|\/)(?:glm|chatglm)/i.test(normalizedId)) {
    return 'glm-compatible';
  }
  if (/(?:^|\/)(?:minimax|abab)/i.test(normalizedId)) {
    return 'minimax-compatible';
  }

  const normalizedUrl = (baseUrl ?? '').toLowerCase();
  if (normalizedUrl.includes('deepseek')) {
    return 'deepseek-reasoning';
  }
  if (normalizedUrl.includes('dashscope') || normalizedUrl.includes('aliyuncs')) {
    return 'qwen-compatible';
  }
  if (normalizedUrl.includes('bigmodel.cn') || normalizedUrl.includes('zhipu')) {
    return 'glm-compatible';
  }
  if (normalizedUrl.includes('minimax')) {
    return 'minimax-compatible';
  }

  return 'openai-standard';
}

function buildBuiltinIndex(): Map<string, ModelProfile> {
  const map = new Map<string, ModelProfile>();
  for (const profile of BUILTIN_MODEL_PROFILES) {
    map.set(profile.id, profile);
  }
  return map;
}

function parseExplicitEffortList(raw: unknown): ExplicitReasoningEffort[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<ExplicitReasoningEffort>();
  for (const item of raw) {
    const normalized = normalizeExplicitReasoningEffort(item);
    if (normalized) {
      seen.add(normalized);
    }
  }
  return EXPLICIT_REASONING_EFFORTS.filter((tier) => seen.has(tier));
}

function readBooleanFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value;
  }
  if (isRecord(value) && typeof value.supported === 'boolean') {
    return value.supported;
  }
  return undefined;
}

function sanitizeTokenLimits(
  rawContextWindow: number | undefined,
  rawMaxOutput: number | undefined,
  preset: ModelProfile | undefined
): {
  maxContextWindow: number;
  maxOutputTokens: number;
  effectiveContextLimit: number;
} {
  const maxContextWindow = Math.max(
    8_192,
    rawContextWindow ?? preset?.maxContextWindow ?? DEFAULT_MAX_CONTEXT_WINDOW
  );
  const candidateOutput = rawMaxOutput ?? preset?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  // Guard against anomalous payloads where output limit exceeds or crowds out the context window.
  const maxAllowedOutput = Math.max(1_024, maxContextWindow - 4_096);
  const maxOutputTokens = Math.max(1_024, Math.min(candidateOutput, maxAllowedOutput));
  const matchesPresetWindow =
    preset !== undefined &&
    (rawContextWindow === undefined || rawContextWindow === preset.maxContextWindow) &&
    preset.effectiveContextLimit <= maxContextWindow &&
    preset.effectiveContextLimit > computeOutputReserve({ maxOutputTokens });
  const effectiveContextLimit = matchesPresetWindow
    ? preset.effectiveContextLimit
    : computeDefaultEffectiveContextLimit(maxContextWindow, maxOutputTokens);

  return {
    maxContextWindow,
    maxOutputTokens,
    effectiveContextLimit
  };
}

function extractRemoteTokenLimits(entry: Record<string, unknown>): {
  contextWindow?: number;
  maxOutputTokens?: number;
} {
  const topProvider = isRecord(entry.top_provider) ? entry.top_provider : undefined;
  const perRequestLimits = isRecord(entry.per_request_limits)
    ? entry.per_request_limits
    : undefined;
  const limits = isRecord(entry.limits) ? entry.limits : undefined;

  const contextWindow =
    readPositiveInteger(entry, [
      'context_window',
      'max_input_tokens',
      'inputTokenLimit',
      'input_token_limit',
      'context_length',
      'max_context_length',
      'max_model_len',
      'max_prompt_length',
      'maxContextWindow'
    ]) ??
    (topProvider
      ? readPositiveInteger(topProvider, ['context_length', 'context_window', 'max_input_tokens'])
      : undefined) ??
    (limits
      ? readPositiveInteger(limits, ['context_window', 'max_input_tokens', 'context_length'])
      : undefined);

  const maxOutputTokens =
    readPositiveInteger(entry, [
      'max_output_tokens',
      'max_completion_tokens',
      'outputTokenLimit',
      'output_token_limit',
      'max_tokens',
      'maxOutputTokens'
    ]) ??
    (topProvider
      ? readPositiveInteger(topProvider, [
          'max_completion_tokens',
          'max_output_tokens',
          'max_tokens'
        ])
      : undefined) ??
    (perRequestLimits
      ? readPositiveInteger(perRequestLimits, ['completion_tokens', 'max_output_tokens'])
      : undefined) ??
    (limits ? readPositiveInteger(limits, ['max_output_tokens', 'max_tokens']) : undefined);

  return {
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {})
  };
}

/**
 * Universally extracts authoritative thinking / reasoning-effort metadata directly from an
 * upstream `/models` entry across all current and future providers:
 * - DeepSeek (`effort: { supported_levels, default_level }`)
 * - Anthropic (`capabilities.effort: { supported, levels, default }` + `capabilities.thinking.types`)
 * - OpenRouter & aggregators (`reasoning: { supported_efforts, default_effort, mandatory }` + `supported_parameters`)
 * - Google Gemini (`thinking: boolean`, plus optional future `supportedThinkingLevels`)
 * - xAI / Ollama / gateways (`capabilities: string[]`, `capabilities.reasoning_effort`, `supported_reasoning_efforts`, `supports_thinking`)
 *
 * Returns `undefined` when the endpoint publishes no thinking metadata so callers cleanly fall back
 * to built-in profiles and model-family heuristics.
 */
function extractRemoteThinkingMetadata(
  entry: Record<string, unknown>,
  modelId: string,
  provider: ProviderFamily,
  dialect: ProviderDialect
):
  | {
      thinkingSupport: ThinkingSupportMode;
      supportedReasoningEfforts?: ExplicitReasoningEffort[];
      defaultReasoningEffort?: ExplicitReasoningEffort;
      thinkingMetadataSource: Exclude<ThinkingMetadataSource, 'manual'>;
    }
  | undefined {
  const capabilities = isRecord(entry.capabilities) ? entry.capabilities : undefined;
  const capabilityTags = Array.isArray(entry.capabilities)
    ? entry.capabilities
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
    : undefined;

  const capEffortObj =
    capabilities && isRecord(capabilities.effort) ? capabilities.effort : undefined;
  const capThinkingObj =
    capabilities && isRecord(capabilities.thinking) ? capabilities.thinking : undefined;
  const capThinkingTypes =
    capThinkingObj && isRecord(capThinkingObj.types) ? capThinkingObj.types : undefined;
  const disabledTypeSupported = capThinkingTypes
    ? readBooleanFlag(capThinkingTypes.disabled)
    : undefined;

  const reasoningObj = isRecord(entry.reasoning) ? entry.reasoning : undefined;
  const effortObj =
    (isRecord(entry.effort) ? entry.effort : undefined) ??
    (capEffortObj && capEffortObj.supported !== false ? capEffortObj : undefined) ??
    (capabilities && isRecord(capabilities.reasoning_effort)
      ? capabilities.reasoning_effort
      : undefined) ??
    (isRecord(entry.reasoning_effort) ? entry.reasoning_effort : undefined) ??
    reasoningObj ??
    (capabilities && isRecord(capabilities.reasoning) ? capabilities.reasoning : undefined) ??
    (isRecord(entry.thinking) ? entry.thinking : undefined);

  const rawLevels =
    effortObj?.supported_levels ??
    effortObj?.supported_efforts ??
    effortObj?.levels ??
    effortObj?.supportedLevels ??
    effortObj?.supportedEfforts ??
    entry.supported_reasoning_efforts ??
    entry.supportedReasoningEfforts ??
    entry.supported_thinking_levels ??
    entry.supportedThinkingLevels ??
    entry.effort_levels ??
    entry.reasoning_effort_levels ??
    entry.thinking_levels;

  const parsedLevels = parseExplicitEffortList(rawLevels);
  if (parsedLevels.length > 0) {
    const defaultLevel = normalizeExplicitReasoningEffort(
      effortObj?.default_level ??
        effortObj?.default_effort ??
        effortObj?.defaultLevel ??
        effortObj?.defaultEffort ??
        effortObj?.default ??
        entry.default_reasoning_effort ??
        entry.defaultReasoningEffort ??
        entry.default_thinking_level ??
        entry.defaultThinkingLevel
    );

    const disableDisallowed =
      effortObj?.mandatory === true ||
      effortObj?.allow_disable === false ||
      disabledTypeSupported === false;
    const disableAllowed =
      disabledTypeSupported === true ||
      effortObj?.mandatory === false ||
      effortObj?.default_enabled === false ||
      effortObj?.allow_disable === true ||
      ((dialect === 'deepseek-reasoning' || isRecord(entry.effort)) && !disableDisallowed);

    const supportedReasoningEfforts: ExplicitReasoningEffort[] =
      disableAllowed && !disableDisallowed && !parsedLevels.includes('none')
        ? ['none', ...parsedLevels]
        : parsedLevels;

    return {
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts,
      ...(defaultLevel !== undefined && supportedReasoningEfforts.includes(defaultLevel)
        ? { defaultReasoningEffort: defaultLevel }
        : {}),
      thinkingMetadataSource: 'remote'
    };
  }

  // OpenRouter / aggregator mandatory thinking without explicit effort tiers
  if (reasoningObj && reasoningObj.mandatory === true) {
    return { thinkingSupport: 'always_on', thinkingMetadataSource: 'remote' };
  }

  // Explicit supported_parameters list (e.g., OpenRouter)
  const supportedParams = Array.isArray(entry.supported_parameters)
    ? entry.supported_parameters
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
    : undefined;

  if (entry.reasoning === null && supportedParams && supportedParams.length > 0) {
    return { thinkingSupport: 'none', thinkingMetadataSource: 'remote' };
  }
  if (supportedParams && supportedParams.length > 0) {
    const hasReasoningParam = supportedParams.some(
      (param) =>
        param === 'reasoning' || param === 'reasoning_effort' || param === 'include_reasoning'
    );
    if (!hasReasoningParam) {
      return { thinkingSupport: 'none', thinkingMetadataSource: 'remote' };
    }
    const inferred = inferModelThinkingCapabilities(modelId, provider, dialect);
    if (inferred.thinkingSupport !== 'none') {
      return {
        thinkingSupport: inferred.thinkingSupport,
        ...(inferred.supportedReasoningEfforts
          ? { supportedReasoningEfforts: inferred.supportedReasoningEfforts }
          : {}),
        ...(inferred.defaultReasoningEffort !== undefined
          ? { defaultReasoningEffort: inferred.defaultReasoningEffort }
          : {}),
        thinkingMetadataSource: 'remote'
      };
    }
    return {
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS],
      thinkingMetadataSource: 'remote'
    };
  }

  // Explicit boolean thinking/reasoning flags (Gemini `thinking: true|false`, Ollama tags, Anthropic capabilities)
  let explicitThinkingFlag: boolean | undefined;
  if (typeof entry.thinking === 'boolean') {
    explicitThinkingFlag = entry.thinking;
  } else if (typeof entry.supports_thinking === 'boolean') {
    explicitThinkingFlag = entry.supports_thinking;
  } else if (typeof entry.supports_reasoning === 'boolean') {
    explicitThinkingFlag = entry.supports_reasoning;
  } else if (capabilities) {
    const capThink = readBooleanFlag(capabilities.thinking);
    const capReason = readBooleanFlag(capabilities.reasoning);
    const capEnabledType = capThinkingTypes ? readBooleanFlag(capThinkingTypes.enabled) : undefined;
    explicitThinkingFlag = capThink ?? capEnabledType ?? capReason;
  } else if (capabilityTags && capabilityTags.length > 0) {
    explicitThinkingFlag = capabilityTags.includes('thinking') || capabilityTags.includes('reasoning');
  }

  if (explicitThinkingFlag === false) {
    return { thinkingSupport: 'none', thinkingMetadataSource: 'remote' };
  }

  if (explicitThinkingFlag === true) {
    if (capEffortObj?.supported === false && disabledTypeSupported === false) {
      return { thinkingSupport: 'always_on', thinkingMetadataSource: 'remote' };
    }
    const inferred = inferModelThinkingCapabilities(modelId, provider, dialect);
    if (inferred.thinkingSupport !== 'none') {
      return {
        thinkingSupport: inferred.thinkingSupport,
        ...(inferred.supportedReasoningEfforts
          ? { supportedReasoningEfforts: inferred.supportedReasoningEfforts }
          : {}),
        ...(inferred.defaultReasoningEffort !== undefined
          ? { defaultReasoningEffort: inferred.defaultReasoningEffort }
          : {}),
        thinkingMetadataSource: 'catalog'
      };
    }
    return {
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS],
      thinkingMetadataSource: 'catalog'
    };
  }

  return undefined;
}

function buildCatalogModelsForProvider(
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

function parseOpenAICompatModels(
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
    const thinkingMeta = remoteThinking ?? inferModelThinkingCapabilities(id, 'openai-compat', dialect);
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

function parseAnthropicModels(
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

function parseGeminiModels(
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

    // If supportedGenerationMethods is provided, skip non-generation models (e.g., embedding-only models).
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

/**
 * Fetches live model lists from a provider's `/models` endpoint using native Node 22 `fetch`,
 * enriches known models with curated `BUILTIN_MODEL_PROFILES` context limits, and falls back
 * gracefully to the built-in provider catalog when an endpoint returns HTTP 404/405.
 */
export async function fetchProviderModels(
  options: FetchProviderModelsOptions
): Promise<ProviderFetchModelsRpcResult> {
  const apiKey = options.apiKey.trim();
  if (apiKey.length === 0) {
    throw new Error(`API key is required to fetch models for provider "${options.provider}"`);
  }

  const fetchImpl: FetchLike =
    options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const timeoutMs =
    options.timeoutMs !== undefined && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_FETCH_TIMEOUT_MS;

  let url: string;
  let headers: Record<string, string>;

  switch (options.provider) {
    case 'openai-compat':
      url = buildOpenAICompatModelsUrl(options.baseUrl);
      headers = {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`
      };
      break;
    case 'anthropic':
      url = buildAnthropicModelsUrl(options.baseUrl);
      headers = {
        Accept: 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': DEFAULT_ANTHROPIC_VERSION
      };
      break;
    case 'gemini':
      url = buildGeminiModelsUrl(options.baseUrl);
      headers = {
        Accept: 'application/json',
        'x-goog-api-key': apiKey
      };
      break;
    default: {
      const unsupported: never = options.provider;
      throw new Error(`Unsupported model provider family: ${String(unsupported)}`);
    }
  }

  const rawProviderId = options.providerId?.trim().toLowerCase();
  const explicitProviderId =
    rawProviderId && rawProviderId.length > 0 && rawProviderId !== 'openai-compat'
      ? rawProviderId
      : undefined;
  const effectiveProviderId =
    explicitProviderId ??
    (options.provider === 'openai-compat' && options.baseUrl?.trim()
      ? inferProviderAccountId({ provider: options.provider, baseUrl: options.baseUrl })
      : options.provider === 'anthropic' || options.provider === 'gemini'
        ? options.provider
        : undefined);

  const safeUrl = redactSnapshotUrl(url);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: controller.signal
      });
    } catch (err) {
      if (timedOut) {
        throw new Error(
          `Timed out after ${timeoutMs}ms while fetching ${options.provider} models from ${safeUrl}`
        );
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Failed to fetch ${options.provider} models from ${safeUrl}: ${sanitizeText(rawMsg, apiKey)}`
      );
    }

    if (response.status === 404 || response.status === 405) {
      return {
        provider: options.provider,
        ...(explicitProviderId ? { providerId: explicitProviderId } : {}),
        models: buildCatalogModelsForProvider(
          options.provider,
          effectiveProviderId,
          explicitProviderId
        ),
        source: 'catalog',
        warning: `Endpoint ${safeUrl} returned HTTP ${response.status} (remote /models listing unsupported); showing built-in ${effectiveProviderId ?? options.provider} catalog for reference.`
      };
    }

    if (!response.ok) {
      const rawBody = await response.text().catch(() => '');
      const safeBody = sanitizeText(rawBody, apiKey);
      const summary = sanitizeText(
        extractErrorSummary(rawBody, response.statusText || 'HTTP error'),
        apiKey
      );
      throw new ProviderHttpError(
        `Failed to fetch ${options.provider} models (HTTP ${response.status}): ${summary}`,
        response.status,
        safeBody
      );
    }

    let payload: unknown;
    try {
      const text = await response.text();
      payload = JSON.parse(text);
    } catch (err) {
      if (timedOut) {
        throw new Error(
          `Timed out after ${timeoutMs}ms while fetching ${options.provider} models from ${safeUrl}`
        );
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Invalid JSON received from ${safeUrl} for provider ${options.provider}: ${sanitizeText(rawMsg, apiKey)}`
      );
    }

    const builtinById = buildBuiltinIndex();
    let models: ProviderFetchedModelItem[];

    switch (options.provider) {
      case 'openai-compat':
        models = parseOpenAICompatModels(payload, options.baseUrl, builtinById);
        break;
      case 'anthropic':
        models = parseAnthropicModels(payload, builtinById);
        break;
      case 'gemini':
        models = parseGeminiModels(payload, builtinById);
        break;
    }

    const stampedModels = explicitProviderId
      ? models.map((item) => ({ ...item, providerId: explicitProviderId }))
      : models;

    return {
      provider: options.provider,
      ...(explicitProviderId ? { providerId: explicitProviderId } : {}),
      models: stampedModels,
      source: 'remote'
    };
  } finally {
    clearTimeout(timer);
  }
}
