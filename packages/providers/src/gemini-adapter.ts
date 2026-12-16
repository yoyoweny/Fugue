import {
  ContextOverflowError,
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type AuthStrategy,
  type CanonicalMessage,
  type ExplicitReasoningEffort,
  type InferenceRequest,
  type ModelProviderAdapter,
  type ProviderStopReason,
  type ProviderStreamChunk,
  type TokenUsage
} from '@fugue/protocol';
import {
  assertValidSseResponseHeaders,
  createToolCallIdSanitizer,
  createUniqueFallbackToolCallId,
  extractErrorSummary,
  isContextOverflowResponse,
  ProviderHttpError,
  readSseEvents,
  redactSnapshotHeaders,
  redactSnapshotUrl,
  repairUnpairedToolCallsForProvider,
  type FetchLike,
  type FetchRequestInit
} from './adapter-utils.js';
import { canonicalizeJsonValue, sanitizeToolSchemas } from './schema-sanitizer.js';
import { normalizeGeminiBaseUrl, redactKeyFragments } from './url-utils.js';

export interface GeminiAdapterOptions {
  /** Optional auth strategy (e.g. `ApiKeyAuth` with `x-goog-api-key` header). */
  auth?: AuthStrategy;
  /** Default API base URL (defaults to 'https://generativelanguage.googleapis.com/v1beta'). */
  baseUrl?: string;
  /** Optional API key passed via `?key=` query parameter (redacted in `request_snapshot`). */
  apiKeyQueryParam?: string;
  /** Optional injectable fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Optional default headers merged into every outbound request. */
  defaultHeaders?: Record<string, string>;
  /** Optional Gemini thinking budget tokens for thinking-capable models. */
  thinkingBudgetTokens?: number;
  /** Whether to request thought summaries in streaming output when thinkingConfig is active. */
  includeThoughts?: boolean;
}

const GEMINI_EFFORT_BUDGET_TOKENS: Readonly<Record<ExplicitReasoningEffort, number>> = {
  none: 0,
  minimal: 1_024,
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 20_480,
  max: 24_576
};

const GEMINI_EFFORT_RANK_ORDER: readonly Exclude<ExplicitReasoningEffort, 'none'>[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
];

/**
 * Gemini 3+ / 4+ models control thinking depth via `thinkingConfig.thinkingLevel`
 * (MINIMAL / LOW / MEDIUM / HIGH / XHIGH), whereas Gemini 2.5 models use `thinkingBudget`.
 */
function usesGeminiThinkingLevel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase().replace(/^models\//, '');
  return /^gemini-(?:[3-9]|\d{2})(?:[.-]|$)/.test(normalized);
}

function isGemini25ProModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase().replace(/^models\//, '');
  return /^gemini-2\.5-pro(?:[-._]|$)/.test(normalized);
}

function clampGeminiEffort(
  effort: ExplicitReasoningEffort,
  supported: readonly ExplicitReasoningEffort[]
): ExplicitReasoningEffort | undefined {
  if (supported.includes(effort)) {
    return effort;
  }
  if (effort === 'none') {
    return undefined;
  }
  const targetRank = GEMINI_EFFORT_RANK_ORDER.indexOf(effort);
  if (targetRank < 0) {
    return undefined;
  }
  let best: Exclude<ExplicitReasoningEffort, 'none'> | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < GEMINI_EFFORT_RANK_ORDER.length; i += 1) {
    const candidate = GEMINI_EFFORT_RANK_ORDER[i];
    if (!candidate || !supported.includes(candidate)) {
      continue;
    }
    const dist = Math.abs(i - targetRank);
    if (dist <= bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function mapEffortToGeminiThinkingLevel(
  effort: ExplicitReasoningEffort,
  supportedEfforts: readonly ExplicitReasoningEffort[]
): 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH' | undefined {
  const clamped = clampGeminiEffort(effort, supportedEfforts);
  if (!clamped || clamped === 'none') {
    return undefined;
  }
  switch (clamped) {
    case 'minimal':
      return 'MINIMAL';
    case 'low':
      return 'LOW';
    case 'medium':
      return 'MEDIUM';
    case 'high':
      return 'HIGH';
    case 'xhigh':
      return 'XHIGH';
    case 'max':
      return supportedEfforts.includes('xhigh') ? 'XHIGH' : 'HIGH';
  }
}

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

interface GeminiContentPayload {
  role: 'user' | 'model';
  parts: Array<Record<string, unknown>>;
}

function buildGeminiStreamUrl(
  baseUrl: string | undefined,
  modelId: string,
  apiKeyQueryParam?: string
): string {
  const parsed = new URL(normalizeGeminiBaseUrl(baseUrl));
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!cleanPath.endsWith(':streamGenerateContent')) {
    const cleanModelId = modelId.replace(/^models\//, '');
    parsed.pathname = `${cleanPath}/models/${encodeURIComponent(cleanModelId)}:streamGenerateContent`;
  }
  parsed.searchParams.set('alt', 'sse');
  if (
    apiKeyQueryParam !== undefined &&
    apiKeyQueryParam.trim().length > 0 &&
    !parsed.searchParams.has('key')
  ) {
    parsed.searchParams.set('key', apiKeyQueryParam);
  }
  return parsed.toString();
}

function pushCoalescedGeminiContent(
  contents: GeminiContentPayload[],
  role: 'user' | 'model',
  parts: Array<Record<string, unknown>>
): void {
  if (parts.length === 0) {
    return;
  }
  const previous = contents[contents.length - 1];
  if (previous && previous.role === role) {
    previous.parts.push(...parts);
    return;
  }
  contents.push({
    role,
    parts
  });
}

function buildGeminiSystemInstruction(
  request: InferenceRequest,
  extraSystemTexts: readonly string[]
): { parts: Array<{ text: string }> } | undefined {
  const parts: Array<{ text: string }> = [];

  if (request.systemSegments && request.systemSegments.length > 0) {
    for (const segment of request.systemSegments) {
      if (segment.content.length > 0) {
        parts.push({ text: segment.content });
      }
    }
  } else if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
    parts.push({ text: request.systemPrompt });
  }

  for (const text of extraSystemTexts) {
    if (text.length > 0) {
      parts.push({ text });
    }
  }

  return parts.length > 0 ? { parts } : undefined;
}

const GEMINI_SKIP_THOUGHT_SIGNATURE_SENTINEL = 'skip_thought_signature_validator';

function convertMessagesToGemini(
  messages: readonly CanonicalMessage[],
  modelId: string
): {
  contents: GeminiContentPayload[];
  inlineSystemTexts: string[];
} {
  const sanitizedMessages = repairUnpairedToolCallsForProvider(messages);
  const contents: GeminiContentPayload[] = [];
  const inlineSystemTexts: string[] = [];
  const sanitizeCallId = createToolCallIdSanitizer();
  const requiresFunctionCallThoughtSignature = usesGeminiThinkingLevel(modelId);

  for (const msg of sanitizedMessages) {
    if (msg.role === 'system') {
      const textParts: string[] = [];
      for (const block of msg.blocks) {
        if (block.type === 'text' && block.text.length > 0) {
          textParts.push(block.text);
        }
      }
      if (textParts.length > 0) {
        inlineSystemTexts.push(textParts.join('\n'));
      }
      continue;
    }

    if (msg.role === 'user') {
      const parts: Array<Record<string, unknown>> = [];
      for (const block of msg.blocks) {
        if (block.type === 'text' && block.text.length > 0) {
          parts.push({ text: block.text });
        } else if (block.type === 'image') {
          parts.push({
            inlineData: {
              mimeType: block.mimeType,
              data: block.dataBase64
            }
          });
        } else if (block.type === 'tool_result') {
          parts.push({
            functionResponse: {
              ...(block.callId ? { id: sanitizeCallId(block.callId) } : {}),
              name: block.toolName,
              response: block.isError ? { error: block.content } : { output: block.content }
            }
          });
        }
      }
      pushCoalescedGeminiContent(contents, 'user', parts);
      continue;
    }

    if (msg.role === 'tool') {
      const parts: Array<Record<string, unknown>> = [];
      for (const block of msg.blocks) {
        if (block.type === 'tool_result') {
          parts.push({
            functionResponse: {
              ...(block.callId ? { id: sanitizeCallId(block.callId) } : {}),
              name: block.toolName,
              response: block.isError ? { error: block.content } : { output: block.content }
            }
          });
        }
      }
      pushCoalescedGeminiContent(contents, 'user', parts);
      continue;
    }

    // Assistant -> Gemini 'model' content:
    // - ONLY replay native Gemini thinking / thoughtSignature blocks (never foreign DeepSeek/Claude/OpenAI thinking).
    // - On Gemini 3/4, attach official bypass sentinel on unsigned/foreign historical functionCall turns so replay never 400s.
    const modelParts: Array<Record<string, unknown>> = [];
    let pendingToolThoughtSignature: string | undefined;
    let attachedFunctionCallSignature = false;

    for (let i = 0; i < msg.blocks.length; i += 1) {
      const block = msg.blocks[i];
      if (!block) {
        continue;
      }

      if (block.type === 'thinking') {
        const effectiveOrigin = block.originProvider ?? msg.originProvider;
        const thoughtSignature = block.providerOpaqueMeta?.thoughtSignature;
        const hasThoughtSignature =
          typeof thoughtSignature === 'string' && thoughtSignature.length > 0;
        const isGeminiNativeThinking =
          effectiveOrigin === 'gemini' || (effectiveOrigin === undefined && hasThoughtSignature);
        if (!isGeminiNativeThinking) {
          continue;
        }

        if (block.thinking.length > 0) {
          const thoughtPart: Record<string, unknown> = {
            thought: true,
            text: block.thinking
          };
          if (hasThoughtSignature) {
            thoughtPart.thoughtSignature = thoughtSignature;
          }
          modelParts.push(thoughtPart);
        } else if (hasThoughtSignature) {
          const nextBlock = msg.blocks[i + 1];
          if (nextBlock?.type === 'tool_call') {
            pendingToolThoughtSignature = thoughtSignature;
          } else {
            modelParts.push({
              thought: true,
              text: '',
              thoughtSignature
            });
          }
        }
      } else if (block.type === 'text') {
        if (block.text.length > 0) {
          modelParts.push({ text: block.text });
        }
      } else if (block.type === 'tool_call') {
        const fcPart: Record<string, unknown> = {
          functionCall: {
            ...(block.callId ? { id: sanitizeCallId(block.callId) } : {}),
            name: block.toolName,
            args: canonicalizeJsonValue(block.args) as Record<string, unknown>
          }
        };
        if (pendingToolThoughtSignature !== undefined) {
          fcPart.thoughtSignature = pendingToolThoughtSignature;
          pendingToolThoughtSignature = undefined;
          attachedFunctionCallSignature = true;
        } else if (
          requiresFunctionCallThoughtSignature &&
          !attachedFunctionCallSignature &&
          msg.originProvider !== 'gemini'
        ) {
          fcPart.thoughtSignature = GEMINI_SKIP_THOUGHT_SIGNATURE_SENTINEL;
          attachedFunctionCallSignature = true;
        }
        modelParts.push(fcPart);
      }
    }

    if (pendingToolThoughtSignature !== undefined) {
      modelParts.push({
        thought: true,
        text: '',
        thoughtSignature: pendingToolThoughtSignature
      });
    }

    pushCoalescedGeminiContent(contents, 'model', modelParts);
  }

  return { contents, inlineSystemTexts };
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

/**
 * Google Gemini native REST API (`/models/{modelId}:streamGenerateContent?alt=sse`)
 * streaming adapter with:
 * - Deterministic `systemInstruction` and sanitized `functionDeclarations`
 * - Lossless `thought: true` + `thoughtSignature` multi-turn round-tripping
 * - `usageMetadata` cache & reasoning token extraction
 * - URL `?key=` and `x-goog-api-key` redaction in `request_snapshot`
 * - Context overflow detection (`ContextOverflowError`)
 */
export class GeminiAdapter implements ModelProviderAdapter {
  readonly family = 'gemini' as const;

  private readonly auth?: AuthStrategy;
  private readonly baseUrl?: string;
  private readonly apiKeyQueryParam?: string;
  private readonly fetchImpl: FetchLike;
  private readonly defaultHeaders: Record<string, string>;
  private readonly thinkingBudgetTokens?: number;
  private readonly includeThoughts?: boolean;

  constructor(options: GeminiAdapterOptions) {
    this.auth = options.auth;
    this.baseUrl = options.baseUrl;
    this.apiKeyQueryParam = options.apiKeyQueryParam;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.defaultHeaders = options.defaultHeaders ? { ...options.defaultHeaders } : {};
    this.thinkingBudgetTokens = options.thinkingBudgetTokens;
    this.includeThoughts = options.includeThoughts;
  }

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    const url = buildGeminiStreamUrl(
      this.baseUrl ?? request.model.baseUrl,
      request.model.id,
      this.apiKeyQueryParam
    );

    const authHeaders = this.auth ? await this.auth.resolveHeaders() : {};
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...this.defaultHeaders,
      ...authHeaders
    };

    const { contents, inlineSystemTexts } = convertMessagesToGemini(
      request.messages,
      request.model.id
    );
    const systemInstruction = buildGeminiSystemInstruction(request, inlineSystemTexts);
    const sanitizedTools =
      request.tools.length > 0 ? sanitizeToolSchemas(request.tools, request.model.dialect) : [];

    const requestBody: Record<string, unknown> = {
      contents
    };

    if (systemInstruction !== undefined) {
      requestBody.systemInstruction = systemInstruction;
    }

    if (sanitizedTools.length > 0) {
      requestBody.tools = [
        {
          functionDeclarations: sanitizedTools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
          }))
        }
      ];
    }

    const generationConfig: Record<string, unknown> = {};
    if (request.temperature !== undefined) {
      generationConfig.temperature = request.temperature;
    }
    if (request.maxOutputTokens !== undefined) {
      generationConfig.maxOutputTokens = request.maxOutputTokens;
    }
    const thinkingSupport = resolveModelThinkingSupport(request.model.capabilities);
    const normalizedEffort = normalizeReasoningEffort(request.reasoningEffort);
    const useLevelEnum = usesGeminiThinkingLevel(request.model.id);
    const gemini25Pro = isGemini25ProModel(request.model.id);

    if (
      thinkingSupport.mode === 'effort_levels' &&
      normalizedEffort !== undefined &&
      normalizedEffort !== 'default'
    ) {
      if (useLevelEnum) {
        // Never emit `thinkingBudget: 0` on Gemini 3/4 `thinkingLevel` models (HTTP 400).
        const levelEnum = mapEffortToGeminiThinkingLevel(
          normalizedEffort,
          thinkingSupport.efforts
        );
        if (levelEnum !== undefined) {
          generationConfig.thinkingConfig = {
            thinkingLevel: levelEnum,
            includeThoughts: this.includeThoughts ?? true
          };
        } else {
          generationConfig.thinkingConfig = {
            includeThoughts: this.includeThoughts ?? true
          };
        }
      } else if (normalizedEffort === 'none') {
        // Never emit `thinkingBudget: 0` on `gemini-2.5-pro` (minimum budget is 128) or models disallowing 'none'.
        if (!gemini25Pro && thinkingSupport.efforts.includes('none')) {
          generationConfig.thinkingConfig = {
            includeThoughts: false,
            thinkingBudget: 0
          };
        } else {
          generationConfig.thinkingConfig = {
            includeThoughts: this.includeThoughts ?? true
          };
        }
      } else {
        const clampedEffort =
          clampGeminiEffort(normalizedEffort, thinkingSupport.efforts) ?? normalizedEffort;
        const rawBudget = GEMINI_EFFORT_BUDGET_TOKENS[clampedEffort];
        const resolvedBudget = gemini25Pro ? Math.max(128, rawBudget) : rawBudget;
        generationConfig.thinkingConfig = {
          includeThoughts: resolvedBudget === 0 ? false : (this.includeThoughts ?? true),
          thinkingBudget: resolvedBudget
        };
      }
    } else if (thinkingSupport.mode !== 'none') {
      // Request thought summaries on thinking-capable Gemini models even on `'default'` effort.
      const disallowZeroBudget = useLevelEnum || gemini25Pro;
      const safeBudget =
        this.thinkingBudgetTokens !== undefined &&
        !(this.thinkingBudgetTokens === 0 && disallowZeroBudget)
          ? this.thinkingBudgetTokens
          : undefined;
      const thinkingConfig: Record<string, unknown> = {
        includeThoughts: safeBudget === 0 ? false : (this.includeThoughts ?? true)
      };
      if (safeBudget !== undefined) {
        thinkingConfig.thinkingBudget = safeBudget;
      }
      generationConfig.thinkingConfig = thinkingConfig;
    }

    if (Object.keys(generationConfig).length > 0) {
      requestBody.generationConfig = generationConfig;
    }

    const serializedBody = JSON.stringify(requestBody);

    // Emit redacted request snapshot as the first frame (masking x-goog-api-key and ?key=)
    yield {
      type: 'request_snapshot',
      url: redactSnapshotUrl(url),
      headers: redactSnapshotHeaders(requestHeaders),
      body: JSON.parse(serializedBody) as Record<string, unknown>
    };

    const init: FetchRequestInit = {
      method: 'POST',
      headers: requestHeaders,
      body: serializedBody
    };
    if (request.signal !== undefined) {
      init.signal = request.signal;
    }

    const response = await this.fetchImpl(url, init);

    if (!response.ok) {
      const rawErrorBody = await response.text().catch(() => '');
      const errorBody = redactKeyFragments(rawErrorBody);
      const summary = redactKeyFragments(
        extractErrorSummary(errorBody, response.statusText || 'HTTP error')
      );
      if (isContextOverflowResponse(response.status, errorBody)) {
        throw new ContextOverflowError(
          `Gemini context overflow (HTTP ${response.status}): ${summary}`,
          response.status,
          errorBody
        );
      }
      throw new ProviderHttpError(
        `Gemini request failed (HTTP ${response.status}): ${summary}`,
        response.status,
        errorBody
      );
    }

    await assertValidSseResponseHeaders(response, 'Gemini');

    if (!response.body) {
      throw new Error('Gemini returned an empty response body for streaming request');
    }

    let nextToolCallIndex = 0;
    let sawToolCalls = false;
    let rawFinishReason: string | undefined;
    let latestUsage: TokenUsage | undefined;

    for await (const sseEvent of readSseEvents(response.body, {
      signal: request.signal,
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

              const argsJson = JSON.stringify(
                canonicalizeJsonValue(part.functionCall.args ?? {})
              );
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
}
