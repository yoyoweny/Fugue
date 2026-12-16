export type {
  AuthStrategy,
  InferenceRequest,
  ModelProviderAdapter,
  ProviderFetchedModelItem,
  ProviderFetchModelsRpcParams,
  ProviderFetchModelsRpcResult,
  ProviderStopReason,
  ProviderStreamChunk,
  SystemPromptSegment
} from '@fugue/protocol';
export { ContextOverflowError } from '@fugue/protocol';

export {
  BUILTIN_MODEL_PROFILES,
  inferModelThinkingCapabilities,
  ModelRegistry,
  type ScopedModelLookup
} from './model-registry.js';
export { ApiKeyAuth, type ApiKeyAuthConfig, type ApiKeyAuthOptions } from './auth.js';
export {
  canonicalizeJsonValue,
  sanitizeJsonSchema,
  sanitizeToolSchemas
} from './schema-sanitizer.js';
export {
  assertValidSseResponseHeaders,
  createToolCallIdSanitizer,
  createUniqueFallbackToolCallId,
  DEFAULT_SSE_IDLE_TIMEOUT_MS,
  isContextOverflowResponse,
  looksLikeHtmlBody,
  PROVIDER_TOOL_INTERRUPTED_NOTICE,
  ProviderHttpError,
  readSseEvents,
  redactSnapshotHeaders,
  redactSnapshotUrl,
  repairUnpairedToolCallsForProvider,
  resolveFlatSystemPrompt,
  type FetchLike,
  type FetchRequestInit,
  type ReadSseEventsOptions,
  type SseEvent
} from './adapter-utils.js';
export {
  OpenAICompatAdapter,
  type OpenAICompatAdapterOptions
} from './openai-compat-adapter.js';
export { AnthropicAdapter, type AnthropicAdapterOptions } from './anthropic-adapter.js';
export { GeminiAdapter, type GeminiAdapterOptions } from './gemini-adapter.js';
export {
  createProviderAdapter,
  type CreateProviderAdapterInput,
  type CreateProviderAdapterOptions,
  type ProviderAdapterModelTarget
} from './factory.js';
export {
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_OPENAI_COMPAT_BASE_URL,
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl,
  redactKeyFragments
} from './url-utils.js';
export {
  fetchProviderModels,
  inferOpenAICompatDialect,
  type FetchProviderModelsOptions
} from './model-fetcher.js';
