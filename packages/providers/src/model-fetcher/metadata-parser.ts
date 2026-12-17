import {
  computeDefaultEffectiveContextLimit,
  computeOutputReserve,
  DEFAULT_REASONING_EFFORTS,
  EXPLICIT_REASONING_EFFORTS,
  normalizeExplicitReasoningEffort,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ProviderDialect,
  type ProviderFamily,
  type ThinkingMetadataSource,
  type ThinkingSupportMode
} from '@fugue/protocol';
import {
  BUILTIN_MODEL_PROFILES,
  inferModelThinkingCapabilities
} from '../model-registry.js';
import { redactKeyFragments } from '../url-utils.js';

const DEFAULT_MAX_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

const NON_CHAT_OPENAI_MODEL_PATTERN =
  /(?:^|[-_/.])(?:text-)?embeddings?(?:$|[-_/.0-9])|(?:^|[-_/.])(?:tts|whisper|dall-?e|(?:omni-)?moderation|realtime|audio|images?|babbage|davinci|transcribe)(?:$|[-_/.0-9])/i;

const NON_CHAT_GEMINI_MODEL_PATTERN =
  /(?:^|[-_/.])(?:nano-banana|imagen|lyria|veo|aqa|robotics|computer-use|transcribe|(?:text-)?embeddings?)(?:$|[-_/.0-9])|-(?:image|tts|audio|live)(?:$|[-_/.0-9])/i;

export function isNonChatOpenAIModelId(modelId: string): boolean {
  return NON_CHAT_OPENAI_MODEL_PATTERN.test(modelId.trim());
}

export function isNonChatGeminiModelId(modelId: string): boolean {
  return NON_CHAT_GEMINI_MODEL_PATTERN.test(modelId.trim());
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function readPositiveInteger(
  obj: Record<string, unknown>,
  keys: readonly string[]
): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return Math.floor(val);
    }
  }
  return undefined;
}

export function readNonEmptyString(
  obj: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

export function sanitizeText(text: string, apiKey: string): string {
  let cleaned = redactKeyFragments(text);
  const trimmedKey = apiKey.trim();
  if (trimmedKey.length > 0) {
    cleaned = cleaned.split(trimmedKey).join('[REDACTED]');
  }
  return cleaned;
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

export function buildBuiltinIndex(): Map<string, ModelProfile> {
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

export function sanitizeTokenLimits(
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

export function extractRemoteTokenLimits(entry: Record<string, unknown>): {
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
 * upstream `/models` entry across all current and future providers.
 */
export function extractRemoteThinkingMetadata(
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

  if (reasoningObj && reasoningObj.mandatory === true) {
    return { thinkingSupport: 'always_on', thinkingMetadataSource: 'remote' };
  }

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
