import {
  inferProviderAccountId,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderFetchModelsRpcResult
} from '@fugue/protocol';
import {
  extractErrorSummary,
  ProviderHttpError,
  redactSnapshotUrl,
  type FetchLike
} from './adapter-utils.js';
import {
  buildBuiltinIndex,
  inferOpenAICompatDialect,
  sanitizeText
} from './model-fetcher/metadata-parser.js';
import {
  buildAnthropicModelsUrl,
  buildCatalogModelsForProvider,
  buildGeminiModelsUrl,
  buildOpenAICompatModelsUrl,
  parseAnthropicModels,
  parseGeminiModels,
  parseOpenAICompatModels
} from './model-fetcher/provider-parsers.js';

export { inferOpenAICompatDialect };

export interface FetchProviderModelsOptions {
  provider: ProviderFamily;
  /** Optional logical provider account ID (`'openai'`, `'deepseek'`, `'anthropic'`, `'gemini'`, `'custom'`). */
  providerId?: string;
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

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
