import {
  ContextOverflowError,
  type ProviderStopReason,
  type ProviderStreamChunk,
  type TokenUsage
} from '@fugue/protocol';
import {
  createUniqueFallbackToolCallId,
  isContextOverflowResponse,
  ProviderHttpError,
  readSseEvents
} from '../adapter-utils.js';
import { canonicalizeJsonValue } from '../schema-sanitizer.js';
import { redactKeyFragments } from '../url-utils.js';

interface GeminiPartPayload {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
}

interface GeminiCandidatePayload {
  content?: {
    role?: string;
    parts?: GeminiPartPayload[];
  };
  finishReason?: string;
}

interface GeminiUsageMetadataPayload {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
}

interface GeminiSseChunkPayload {
  candidates?: GeminiCandidatePayload[];
  usageMetadata?: GeminiUsageMetadataPayload;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function parseGeminiUsageMetadata(raw: GeminiUsageMetadataPayload): TokenUsage | undefined {
  const hasPrompt =
    typeof raw.promptTokenCount === 'number' && Number.isFinite(raw.promptTokenCount);
  const hasCandidates =
    typeof raw.candidatesTokenCount === 'number' && Number.isFinite(raw.candidatesTokenCount);
  const hasCached =
    typeof raw.cachedContentTokenCount === 'number' &&
    Number.isFinite(raw.cachedContentTokenCount);
  const hasThoughts =
    typeof raw.thoughtsTokenCount === 'number' && Number.isFinite(raw.thoughtsTokenCount);

  if (!hasPrompt && !hasCandidates && !hasCached && !hasThoughts) {
    return undefined;
  }

  const usage: TokenUsage = {
    inputTokens: raw.promptTokenCount ?? 0,
    cacheReadTokens: raw.cachedContentTokenCount ?? 0,
    cacheWriteTokens: 0,
    outputTokens: raw.candidatesTokenCount ?? 0
  };

  if (typeof raw.thoughtsTokenCount === 'number' && Number.isFinite(raw.thoughtsTokenCount)) {
    usage.reasoningTokens = raw.thoughtsTokenCount;
  }

  return usage;
}

function mapGeminiFinishReason(
  rawReason: string | undefined,
  sawToolCalls: boolean
): ProviderStopReason {
  if (!rawReason) {
    return sawToolCalls ? 'tool_calls' : 'end_turn';
  }
  switch (rawReason) {
    case 'STOP':
      return sawToolCalls ? 'tool_calls' : 'end_turn';
    case 'MAX_TOKENS':
      return 'max_tokens';
    case 'SAFETY':
    case 'RECITATION':
    case 'PROHIBITED_CONTENT':
    case 'BLOCKLIST':
    case 'SPII':
    case 'MALFORMED_FUNCTION_CALL':
    case 'UNEXPECTED_TOOL_CALL':
    case 'LANGUAGE':
    case 'OTHER':
      return 'error';
    default:
      return sawToolCalls ? 'tool_calls' : 'end_turn';
  }
}

export async function* parseGeminiSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncIterable<ProviderStreamChunk> {
  let nextToolCallIndex = 0;
  let sawToolCalls = false;
  let rawFinishReason: string | undefined;
  let latestUsage: TokenUsage | undefined;

  for await (const sseEvent of readSseEvents(body, {
    signal,
    rejectHtmlBody: true,
    providerLabel: 'Gemini'
  })) {
    const trimmed = sseEvent.data.trim();
    if (trimmed.length === 0 || trimmed === '[DONE]') {
      continue;
    }

    let parsed: GeminiSseChunkPayload;
    try {
      parsed = JSON.parse(trimmed) as GeminiSseChunkPayload;
    } catch {
      continue;
    }

    if (parsed.error && (!parsed.candidates || parsed.candidates.length === 0)) {
      const safeTrimmed = redactKeyFragments(trimmed);
      const errCode = typeof parsed.error.code === 'number' ? parsed.error.code : 400;
      const message = redactKeyFragments(parsed.error.message ?? 'Gemini stream error');
      if (isContextOverflowResponse(errCode, safeTrimmed)) {
        throw new ContextOverflowError(
          `Gemini context overflow (HTTP ${errCode}): ${message}`,
          errCode,
          safeTrimmed
        );
      }
      throw new ProviderHttpError(
        `Gemini stream error (HTTP ${errCode}): ${message}`,
        errCode,
        safeTrimmed
      );
    }

    const candidate = parsed.candidates?.[0];
    if (candidate) {
      const parts = candidate.content?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          const thoughtSignature =
            typeof part.thoughtSignature === 'string' && part.thoughtSignature.length > 0
              ? part.thoughtSignature
              : undefined;

          if (part.thought === true) {
            const thoughtText = typeof part.text === 'string' ? part.text : '';
            if (thoughtText.length > 0 || thoughtSignature !== undefined) {
              yield {
                type: 'thinking_delta',
                delta: thoughtText,
                ...(thoughtSignature !== undefined
                  ? { providerOpaqueMeta: { thoughtSignature } }
                  : {})
              };
            }
            continue;
          }

          if (part.functionCall && typeof part.functionCall.name === 'string') {
            if (thoughtSignature !== undefined) {
              yield {
                type: 'thinking_delta',
                delta: '',
                providerOpaqueMeta: { thoughtSignature }
              };
            }
            const index = nextToolCallIndex;
            nextToolCallIndex += 1;
            sawToolCalls = true;

            const callId =
              typeof part.functionCall.id === 'string' && part.functionCall.id.length > 0
                ? part.functionCall.id
                : createUniqueFallbackToolCallId('gemini_call', index);

            yield {
              type: 'tool_call_start',
              index,
              callId,
              toolName: part.functionCall.name
            };

            const argsJson = JSON.stringify(canonicalizeJsonValue(part.functionCall.args ?? {}));
            yield {
              type: 'tool_call_args_delta',
              index,
              argsDelta: argsJson
            };

            yield {
              type: 'tool_call_end',
              index
            };
            continue;
          }

          if (thoughtSignature !== undefined) {
            yield {
              type: 'thinking_delta',
              delta: '',
              providerOpaqueMeta: { thoughtSignature }
            };
          }

          if (typeof part.text === 'string' && part.text.length > 0) {
            yield {
              type: 'text_delta',
              delta: part.text
            };
          }
        }
      }

      if (typeof candidate.finishReason === 'string' && candidate.finishReason.length > 0) {
        rawFinishReason = candidate.finishReason;
      }
    }

    if (parsed.usageMetadata) {
      const parsedUsage = parseGeminiUsageMetadata(parsed.usageMetadata);
      if (parsedUsage) {
        latestUsage = parsedUsage;
      }
    }
  }

  if (latestUsage !== undefined) {
    yield {
      type: 'usage',
      usage: latestUsage
    };
  }

  if (rawFinishReason === undefined) {
    yield {
      type: 'done',
      stopReason: 'interrupted',
      error: 'Gemini SSE stream terminated unexpectedly before finishReason.'
    };
    return;
  }

  yield {
    type: 'done',
    stopReason: mapGeminiFinishReason(rawFinishReason, sawToolCalls)
  };
}
