export {
  assertValidSseResponseHeaders,
  extractErrorSummary,
  isContextOverflowResponse,
  looksLikeHtmlBody,
  ProviderHttpError,
  redactSnapshotHeaders,
  redactSnapshotUrl,
  type FetchLike,
  type FetchRequestInit
} from './adapter-utils/http-errors.js';

export {
  createToolCallIdSanitizer,
  createUniqueFallbackToolCallId,
  PROVIDER_TOOL_INTERRUPTED_NOTICE,
  repairUnpairedToolCallsForProvider,
  resolveFlatSystemPrompt
} from './adapter-utils/message-repair.js';

export {
  DEFAULT_SSE_IDLE_TIMEOUT_MS,
  readSseEvents,
  type ReadSseEventsOptions,
  type SseEvent
} from './adapter-utils/sse-reader.js';
