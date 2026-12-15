import {
  computeOutputReserve,
  normalizeExplicitReasoningEffort,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderFetchModelsRpcResult,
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

export interface FetchProviderModelsOptions {
  provider: ProviderFamily;
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

const DEFAULT_MAX_CONTEXT_WINDOW = 128_000;
const DEFAULT_EFFECTIVE_CONTEXT_LIMIT = 96_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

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
  let cleaned = redactSnapshotUrl(text);
  const trimmedKey = apiKey.trim();
  if (trimmedKey.length > 0) {
    cleaned = cleaned.split(trimmedKey).join('[REDACTED]');
  }
  return cleaned;
}

function buildOpenAICompatModelsUrl(baseUrl?: string): string {
  const raw = baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL;
  let trimmed = raw.replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) {
    trimmed = trimmed.slice(0, -'/chat/completions'.length);
  }
  if (trimmed.endsWith('/models')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${trimmed}/v1/models`;
    }
  } catch {
    // Non-standard URL string; fall back to appending /models directly.
  }
  return `${trimmed}/models`;
}

function buildAnthropicModelsUrl(baseUrl?: string): string {
  const raw = baseUrl?.trim() || DEFAULT_ANTHROPIC_BASE_URL;
  let trimmed = raw.replace(/\/+$/, '');
  if (trimmed.endsWith('/v1/messages')) {
    trimmed = trimmed.slice(0, -'/messages'.length);
  }
  if (trimmed.endsWith('/v1/models')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/models`;
  }
  return `${trimmed}/v1/models`;
}

function buildGeminiModelsUrl(baseUrl?: string): string {
  const raw = baseUrl?.trim() || DEFAULT_GEMINI_BASE_URL;
  const trimmed = raw.replace(/\/+$/, '');
  if (trimmed.endsWith('/models')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1beta') || trimmed.endsWith('/v1')) {
    return `${trimmed}/models`;
  }
  return `${trimmed}/v1beta/models`;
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

function computeSafeEffectiveLimit(maxContextWindow: number, maxOutputTokens: number): number {
  if (
    maxContextWindow === DEFAULT_MAX_CONTEXT_WINDOW &&
    maxOutputTokens === DEFAULT_MAX_OUTPUT_TOKENS
  ) {
    return DEFAULT_EFFECTIVE_CONTEXT_LIMIT;
  }
  const reserve = computeOutputReserve({ maxOutputTokens });
  const target = Math.min(256_000, Math.floor(maxContextWindow * 0.75));
  const minSafe = reserve + 1_024;
  if (maxContextWindow <= minSafe) {
    return maxContextWindow;
  }
  return Math.min(maxContextWindow, Math.max(target, minSafe));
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
  const out: ExplicitReasoningEffort[] = [];
  for (const item of raw) {
    const normalized = normalizeExplicitReasoningEffort(item);
    if (normalized && !out.includes(normalized)) {
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Extracts authoritative thinking / reasoning-effort metadata directly from an upstream
 * `/models` entry when the provider publishes it (for example DeepSeek's official
 * `effort: { supported_levels: ["low", "high", "max"], default_level: "high" }`,
 * or compatible gateway variants under `capabilities.effort`, `reasoning`, or
 * `supported_reasoning_efforts`). Returns `undefined` when the endpoint omits it so
 * callers can fall back to built-in profiles and ID heuristics.
 */
function extractRemoteThinkingMetadata(
  entry: Record<string, unknown>,
  dialect: ProviderDialect
):
  | {
      thinkingSupport: ThinkingSupportMode;
      supportedReasoningEfforts?: ExplicitReasoningEffort[];
      defaultReasoningEffort?: ExplicitReasoningEffort;
    }
  | undefined {
  const capabilities = isRecord(entry.capabilities) ? entry.capabilities : undefined;
  const effortObj =
    (isRecord(entry.effort) ? entry.effort : undefined) ??
    (capabilities && isRecord(capabilities.effort) ? capabilities.effort : undefined) ??
    (isRecord(entry.reasoning_effort) ? entry.reasoning_effort : undefined) ??
    (isRecord(entry.reasoning) ? entry.reasoning : undefined) ??
    (isRecord(entry.thinking) ? entry.thinking : undefined);

  const rawLevels =
    effortObj?.supported_levels ??
    effortObj?.levels ??
    effortObj?.supportedLevels ??
    entry.supported_reasoning_efforts ??
    entry.supportedReasoningEfforts ??
    entry.effort_levels ??
    entry.reasoning_effort_levels;

  const parsedLevels = parseExplicitEffortList(rawLevels);
  if (parsedLevels.length > 0) {
    const defaultLevel = normalizeExplicitReasoningEffort(
      effortObj?.default_level ??
        effortObj?.defaultLevel ??
        effortObj?.default ??
        entry.default_reasoning_effort ??
        entry.defaultReasoningEffort
    );
    // DeepSeek's `GET /models` documents `effort.supported_levels` as the thinking-enabled levels
    // (excluding `none`, which disables thinking mode via `reasoning_effort: "none"`).
    const includeOffToggle =
      (dialect === 'deepseek-reasoning' || isRecord(entry.effort)) &&
      !parsedLevels.includes('none');
    const supportedReasoningEfforts: ExplicitReasoningEffort[] = includeOffToggle
      ? ['none', ...parsedLevels]
      : parsedLevels;

    return {
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts,
      ...(defaultLevel !== undefined ? { defaultReasoningEffort: defaultLevel } : {})
    };
  }

  // Some providers explicitly declare a boolean thinking capability without effort tiers.
  const explicitThinkingFlag =
    typeof entry.supports_thinking === 'boolean'
      ? entry.supports_thinking
      : capabilities && typeof capabilities.thinking === 'boolean'
        ? capabilities.thinking
        : undefined;
  if (explicitThinkingFlag === false) {
    return { thinkingSupport: 'none' };
  }

  return undefined;
}

function buildCatalogModelsForProvider(provider: ProviderFamily): ProviderFetchedModelItem[] {
  return BUILTIN_MODEL_PROFILES.filter((profile) => profile.provider === provider)
    .map((profile): ProviderFetchedModelItem => {
      const thinkingMeta = inferModelThinkingCapabilities(
        profile.id,
        profile.provider,
        profile.dialect
      );
      return {
        id: profile.id,
        displayName: profile.displayName,
        provider: profile.provider,
        dialect: profile.dialect,
        maxContextWindow: profile.maxContextWindow,
        effectiveContextLimit: profile.effectiveContextLimit,
        maxOutputTokens: profile.maxOutputTokens,
        thinkingSupport: thinkingMeta.thinkingSupport,
        ...(thinkingMeta.supportedReasoningEfforts
          ? { supportedReasoningEfforts: thinkingMeta.supportedReasoningEfforts }
          : {}),
        ...(thinkingMeta.defaultReasoningEffort !== undefined
          ? { defaultReasoningEffort: thinkingMeta.defaultReasoningEffort }
          : {})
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
    const rawDisplayName = readNonEmptyString(entry, ['display_name', 'displayName', 'name']);
    const rawContextWindow = readPositiveInteger(entry, [
      'context_window',
      'maxContextWindow',
      'context_length',
      'max_context_length',
      'max_model_len',
      'input_token_limit'
    ]);
    const rawMaxOutput = readPositiveInteger(entry, [
      'maxOutputTokens',
      'max_output_tokens',
      'max_completion_tokens',
      'output_token_limit'
    ]);

    const maxContextWindow =
      rawContextWindow ?? preset?.maxContextWindow ?? DEFAULT_MAX_CONTEXT_WINDOW;
    const maxOutputTokens = rawMaxOutput ?? preset?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const effectiveContextLimit =
      rawContextWindow !== undefined
        ? computeSafeEffectiveLimit(maxContextWindow, maxOutputTokens)
        : (preset?.effectiveContextLimit ??
          computeSafeEffectiveLimit(maxContextWindow, maxOutputTokens));

    const dialect: ProviderDialect =
      preset && preset.provider === 'openai-compat'
        ? preset.dialect
        : inferOpenAICompatDialect(id, baseUrl);

    const remoteThinking = extractRemoteThinkingMetadata(entry, dialect);
    const thinkingMeta = remoteThinking ?? inferModelThinkingCapabilities(id, 'openai-compat', dialect);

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
        : {})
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

    const maxContextWindow = preset?.maxContextWindow ?? DEFAULT_MAX_CONTEXT_WINDOW;
    const maxOutputTokens = preset?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const effectiveContextLimit =
      preset?.effectiveContextLimit ??
      computeSafeEffectiveLimit(maxContextWindow, maxOutputTokens);

    const remoteThinking = extractRemoteThinkingMetadata(entry, 'anthropic-messages');
    const thinkingMeta =
      remoteThinking ?? inferModelThinkingCapabilities(id, 'anthropic', 'anthropic-messages');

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
        : {})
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
    const rawDisplayName = readNonEmptyString(entry, ['displayName', 'display_name']);
    const rawInputLimit = readPositiveInteger(entry, ['inputTokenLimit', 'input_token_limit']);
    const rawOutputLimit = readPositiveInteger(entry, ['outputTokenLimit', 'output_token_limit']);

    const maxContextWindow =
      preset?.maxContextWindow ?? rawInputLimit ?? DEFAULT_MAX_CONTEXT_WINDOW;
    const maxOutputTokens =
      preset?.maxOutputTokens ?? rawOutputLimit ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const effectiveContextLimit =
      preset?.effectiveContextLimit ??
      computeSafeEffectiveLimit(maxContextWindow, maxOutputTokens);

    const remoteThinking = extractRemoteThinkingMetadata(entry, 'gemini-native');
    const thinkingMeta =
      remoteThinking ?? inferModelThinkingCapabilities(id, 'gemini', 'gemini-native');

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
        : {})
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
        models: buildCatalogModelsForProvider(options.provider),
        source: 'catalog',
        warning: `Endpoint ${safeUrl} returned HTTP ${response.status} (remote /models listing unsupported); showing built-in ${options.provider} catalog for reference.`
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

    return {
      provider: options.provider,
      models,
      source: 'remote'
    };
  } finally {
    clearTimeout(timer);
  }
}
