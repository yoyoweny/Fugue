import {
  ContextOverflowError,
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type AuthStrategy,
  type CanonicalMessage,
  type ExplicitReasoningEffort,
  type InferenceRequest,
  type ModelProviderAdapter,
  type ProviderDialect,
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
  resolveFlatSystemPrompt,
  type FetchLike,
  type FetchRequestInit
} from './adapter-utils.js';
import { canonicalizeJsonValue, sanitizeToolSchemas } from './schema-sanitizer.js';
import { normalizeOpenAICompatBaseUrl, redactKeyFragments } from './url-utils.js';

export { isContextOverflowResponse, ProviderHttpError, type FetchLike, type FetchRequestInit };

export interface OpenAICompatAdapterOptions {
  auth: AuthStrategy;
  /** Default API base URL used when `request.model.baseUrl` is unset. */
  baseUrl?: string;
  /** Optional injectable fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Optional default headers merged into every outbound request. */
  defaultHeaders?: Record<string, string>;
}

interface OpenAIToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface OpenAIStreamChoice {
  index?: number;
  delta?: {
    role?: string;
    content?: string | null;
    reasoning_content?: string | null;
    reasoning?: string | null;
    tool_calls?: OpenAIToolCallDelta[];
  };
  finish_reason?: string | null;
}

interface OpenAIUsagePayload {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  cache_creation_input_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
    cache_creation_tokens?: number;
  };
  completion_tokens_details?: {
    reasoning_tokens?: number;
  };
}

interface OpenAISseChunkPayload {
  choices?: OpenAIStreamChoice[];
  usage?: OpenAIUsagePayload | null;
  error?: {
    message?: string;
    type?: string;
    code?: string | number;
  };
}

interface ActiveToolCallState {
  callId: string;
  toolName: string;
  started: boolean;
  ended: boolean;
  pendingArgs: string[];
}

const EFFORT_RANK_ORDER: readonly Exclude<ExplicitReasoningEffort, 'none'>[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
];

const QWEN_EFFORT_BUDGET_TOKENS: Readonly<Record<Exclude<ExplicitReasoningEffort, 'none'>, number>> = {
  minimal: 1_024,
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 24_576,
  max: 32_768
};

function isOpenAIReasoningModel(dialect: ProviderDialect, modelId: string): boolean {
  if (dialect !== 'openai-standard') {
    return false;
  }
  const normalized = modelId.trim().toLowerCase();
  return (
    /(?:^|\/)(?:o1|o3|o4|gpt-5|gpt-6)(?:[-._]|$)/.test(normalized) || /codex/.test(normalized)
  );
}

function clampEffortToSupported(
  effort: ExplicitReasoningEffort,
  supported: readonly ExplicitReasoningEffort[]
): ExplicitReasoningEffort | undefined {
  if (supported.includes(effort)) {
    return effort;
  }
  if (effort === 'none') {
    return undefined;
  }
  const targetRank = EFFORT_RANK_ORDER.indexOf(effort);
  if (targetRank < 0) {
    return undefined;
  }
  let best: Exclude<ExplicitReasoningEffort, 'none'> | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < EFFORT_RANK_ORDER.length; i += 1) {
    const candidate = EFFORT_RANK_ORDER[i];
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

function buildCompletionsUrl(baseUrl?: string): string {
  return `${normalizeOpenAICompatBaseUrl(baseUrl)}/chat/completions`;
}

function shouldRoundTripReasoningContent(dialect: ProviderDialect, modelId: string): boolean {
  if (dialect === 'deepseek-reasoning' || dialect === 'glm-compatible') {
    return true;
  }
  const normalized = modelId.trim().toLowerCase();
  return /(?:^|\/)(?:kimi|moonshot)/.test(normalized);
}

function pushOrCoalesceOpenAIUserMessage(
  out: Array<Record<string, unknown>>,
  content: string | Array<Record<string, unknown>>
): void {
  const previous = out[out.length - 1];
  if (!previous || previous.role !== 'user') {
    out.push({
      role: 'user',
      content
    });
    return;
  }

  const prevContent = previous.content;
  if (typeof prevContent === 'string' && typeof content === 'string') {
    if (prevContent.length === 0) {
      previous.content = content;
    } else if (content.length > 0) {
      previous.content = `${prevContent}\n\n${content}`;
    }
    return;
  }

  const prevParts: Array<Record<string, unknown>> = Array.isArray(prevContent)
    ? [...(prevContent as Array<Record<string, unknown>>)]
    : typeof prevContent === 'string' && prevContent.length > 0
      ? [{ type: 'text', text: prevContent }]
      : [];
  const nextParts: Array<Record<string, unknown>> = Array.isArray(content)
    ? content
    : content.length > 0
      ? [{ type: 'text', text: content }]
      : [];

  previous.content = [...prevParts, ...nextParts];
}

function convertMessagesToOpenAI(
  messages: readonly CanonicalMessage[],
  systemPrompt: string | undefined,
  dialect: ProviderDialect,
  modelId: string
): Array<Record<string, unknown>> {
  const sanitizedMessages = repairUnpairedToolCallsForProvider(messages);
  const out: Array<Record<string, unknown>> = [];
  const sanitizeCallId = createToolCallIdSanitizer();

  if (systemPrompt !== undefined && systemPrompt.length > 0) {
    out.push({
      role: 'system',
      content: systemPrompt
    });
  }

  let lastUserIndex = -1;
  for (let i = 0; i < sanitizedMessages.length; i += 1) {
    if (sanitizedMessages[i]?.role === 'user') {
      lastUserIndex = i;
    }
  }

  const preserveSubturnReasoning = shouldRoundTripReasoningContent(dialect, modelId);

  for (let i = 0; i < sanitizedMessages.length; i += 1) {
    const msg = sanitizedMessages[i];
    if (!msg) {
      continue;
    }

    if (msg.role === 'system') {
      const textParts: string[] = [];
      for (const block of msg.blocks) {
        if (block.type === 'text') {
          textParts.push(block.text);
        }
      }
      out.push({
        role: 'system',
        content: textParts.join('\n')
      });
      continue;
    }

    if (msg.role === 'user') {
      const hasImages = msg.blocks.some((block) => block.type === 'image');
      if (hasImages) {
        const contentParts: Array<Record<string, unknown>> = [];
        for (const block of msg.blocks) {
          if (block.type === 'text' && block.text.length > 0) {
            contentParts.push({
              type: 'text',
              text: block.text
            });
          } else if (block.type === 'image') {
            contentParts.push({
              type: 'image_url',
              image_url: {
                url: `data:${block.mimeType};base64,${block.dataBase64}`
              }
            });
          }
        }
        pushOrCoalesceOpenAIUserMessage(out, contentParts);
      } else {
        const textParts: string[] = [];
        for (const block of msg.blocks) {
          if (block.type === 'text') {
            textParts.push(block.text);
          }
        }
        pushOrCoalesceOpenAIUserMessage(out, textParts.join('\n'));
      }
      continue;
    }

    if (msg.role === 'tool') {
      for (const block of msg.blocks) {
        if (block.type === 'tool_result') {
          out.push({
            role: 'tool',
            tool_call_id: sanitizeCallId(block.callId),
            content: block.content
          });
        }
      }
      continue;
    }

    // Assistant message: ONLY round-trip `reasoning_content` for turns originating from
    // `openai-compat` (never injecting foreign Claude/Gemini thinking chains).
    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    const toolCalls: Array<Record<string, unknown>> = [];
    let strippedForeignThinking = false;

    for (const block of msg.blocks) {
      if (block.type === 'text') {
        textParts.push(block.text);
      } else if (block.type === 'thinking') {
        const effectiveOrigin = block.originProvider ?? msg.originProvider;
        const hasForeignOpaqueMeta = Boolean(
          block.providerOpaqueMeta?.signature ||
            block.providerOpaqueMeta?.redactedPayload ||
            block.providerOpaqueMeta?.thoughtSignature
        );
        const allowOpenAIThinking =
          (effectiveOrigin === undefined || effectiveOrigin === 'openai-compat') &&
          !hasForeignOpaqueMeta;
        if (allowOpenAIThinking) {
          if (block.thinking.length > 0) {
            thinkingParts.push(block.thinking);
          }
        } else {
          strippedForeignThinking = true;
        }
      } else if (block.type === 'tool_call') {
        toolCalls.push({
          id: sanitizeCallId(block.callId),
          type: 'function',
          function: {
            name: block.toolName,
            arguments:
              block.rawArgumentsJson ?? JSON.stringify(canonicalizeJsonValue(block.args))
          }
        });
      }
    }

    const textContent = textParts.join('\n');
    if (strippedForeignThinking && textContent.length === 0 && toolCalls.length === 0) {
      continue;
    }

    const assistantMsg: Record<string, unknown> = {
      role: 'assistant',
      content: textContent.length > 0 ? textContent : toolCalls.length > 0 ? null : ''
    };

    if (toolCalls.length > 0) {
      assistantMsg.tool_calls = toolCalls;
    }

    if (
      preserveSubturnReasoning &&
      thinkingParts.length > 0 &&
      i > lastUserIndex &&
      toolCalls.length > 0
    ) {
      assistantMsg.reasoning_content = thinkingParts.join('\n');
    }

    out.push(assistantMsg);
  }

  return out;
}

function mapFinishReason(reason: string): ProviderStopReason {
  switch (reason) {
    case 'stop':
      return 'end_turn';
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls';
    case 'length':
    case 'max_tokens':
      return 'max_tokens';
    case 'stop_sequence':
      return 'stop_sequence';
    case 'content_filter':
    case 'error':
      return 'error';
    default:
      return 'end_turn';
  }
}

function parseTokenUsage(raw: OpenAIUsagePayload): TokenUsage | undefined {
  const hasPrompt = typeof raw.prompt_tokens === 'number' && Number.isFinite(raw.prompt_tokens);
  const hasCompletion =
    typeof raw.completion_tokens === 'number' && Number.isFinite(raw.completion_tokens);

  if (!hasPrompt && !hasCompletion) {
    return undefined;
  }

  const cacheReadTokens =
    raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? 0;
  const cacheWriteTokens =
    raw.prompt_tokens_details?.cache_creation_tokens ?? raw.cache_creation_input_tokens ?? 0;

  const usage: TokenUsage = {
    inputTokens: raw.prompt_tokens ?? 0,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens: raw.completion_tokens ?? 0
  };

  const reasoningTokens = raw.completion_tokens_details?.reasoning_tokens;
  if (typeof reasoningTokens === 'number' && Number.isFinite(reasoningTokens)) {
    usage.reasoningTokens = reasoningTokens;
  }

  return usage;
}

function flushToolCallClosures(
  activeToolCalls: Map<number, ActiveToolCallState>
): ProviderStreamChunk[] {
  const chunks: ProviderStreamChunk[] = [];
  const sortedIndices = Array.from(activeToolCalls.keys()).sort((a, b) => a - b);

  for (const index of sortedIndices) {
    const state = activeToolCalls.get(index);
    if (!state || state.ended) {
      continue;
    }
    if (!state.started && (state.callId || state.toolName || state.pendingArgs.length > 0)) {
      state.started = true;
      chunks.push({
        type: 'tool_call_start',
        index,
        callId: state.callId || createUniqueFallbackToolCallId('call', index),
        toolName: state.toolName
      });
      for (const argsDelta of state.pendingArgs) {
        chunks.push({
          type: 'tool_call_args_delta',
          index,
          argsDelta
        });
      }
      state.pendingArgs = [];
    }
    if (state.started) {
      state.ended = true;
      chunks.push({
        type: 'tool_call_end',
        index
      });
    }
  }

  return chunks;
}

/**
 * OpenAI-compatible `/chat/completions` streaming adapter covering OpenAI,
 * DeepSeek, Qwen, GLM, MiniMax, and compatible gateways.
 */
export class OpenAICompatAdapter implements ModelProviderAdapter {
  readonly family = 'openai-compat' as const;

  private readonly auth: AuthStrategy;
  private readonly baseUrl?: string;
  private readonly fetchImpl: FetchLike;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: OpenAICompatAdapterOptions) {
    this.auth = options.auth;
    this.baseUrl = options.baseUrl;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.defaultHeaders = options.defaultHeaders ? { ...options.defaultHeaders } : {};
  }

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    const url = buildCompletionsUrl(this.baseUrl ?? request.model.baseUrl);

    const authHeaders = await this.auth.resolveHeaders();
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...this.defaultHeaders,
      ...authHeaders
    };

    const sanitizedTools =
      request.tools.length > 0 ? sanitizeToolSchemas(request.tools, request.model.dialect) : [];

    const effectiveSystemPrompt = resolveFlatSystemPrompt(request);

    const requestBody: Record<string, unknown> = {
      model: request.model.id,
      messages: convertMessagesToOpenAI(
        request.messages,
        effectiveSystemPrompt,
        request.model.dialect,
        request.model.id
      ),
      stream: true,
      stream_options: {
        include_usage: true
      }
    };

    if (sanitizedTools.length > 0) {
      requestBody.tools = sanitizedTools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema
        }
      }));
    }

    const thinkingSupport = resolveModelThinkingSupport(request.model.capabilities);
    const normalizedEffort = normalizeReasoningEffort(request.reasoningEffort);
    const openaiReasoningModel = isOpenAIReasoningModel(request.model.dialect, request.model.id);
    const reasoningDisabled = normalizedEffort === 'none';

    if (request.temperature !== undefined && !(openaiReasoningModel && !reasoningDisabled)) {
      requestBody.temperature = request.temperature;
    }

    if (request.maxOutputTokens !== undefined) {
      if (openaiReasoningModel) {
        requestBody.max_completion_tokens = request.maxOutputTokens;
      } else {
        requestBody.max_tokens = request.maxOutputTokens;
      }
    }

    if (
      thinkingSupport.mode === 'effort_levels' &&
      normalizedEffort !== undefined &&
      normalizedEffort !== 'default'
    ) {
      const wireEffort = clampEffortToSupported(normalizedEffort, thinkingSupport.efforts);
      if (wireEffort !== undefined) {
        if (request.model.dialect === 'qwen-compatible') {
          if (wireEffort === 'none') {
            requestBody.enable_thinking = false;
          } else {
            requestBody.enable_thinking = true;
            requestBody.thinking_budget = QWEN_EFFORT_BUDGET_TOKENS[wireEffort];
          }
        } else if (request.model.dialect === 'glm-compatible') {
          requestBody.thinking = {
            type: wireEffort === 'none' ? 'disabled' : 'enabled'
          };
        } else {
          requestBody.reasoning_effort = wireEffort;
        }
      }
    }

    const serializedBody = JSON.stringify(requestBody);

    // Always emit a redacted request snapshot as the first frame for Inspector / Trace fidelity.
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
          `Provider context overflow (HTTP ${response.status}): ${summary}`,
          response.status,
          errorBody
        );
      }
      throw new ProviderHttpError(
        `Provider request failed (HTTP ${response.status}): ${summary}`,
        response.status,
        errorBody
      );
    }

    await assertValidSseResponseHeaders(response, 'Provider');

    if (!response.body) {
      throw new Error('Provider returned an empty response body for streaming request');
    }

    const activeToolCalls = new Map<number, ActiveToolCallState>();
    let finalStopReason: ProviderStopReason | undefined;
    let sawDoneSentinel = false;

    for await (const sseEvent of readSseEvents(response.body, {
      signal: request.signal,
      rejectHtmlBody: true,
      providerLabel: 'Provider'
    })) {
      const trimmed = sseEvent.data.trim();
      if (trimmed.length === 0) {
        continue;
      }
      if (trimmed === '[DONE]') {
        sawDoneSentinel = true;
        for (const chunk of flushToolCallClosures(activeToolCalls)) {
          yield chunk;
        }
        break;
      }

      let parsed: OpenAISseChunkPayload;
      try {
        parsed = JSON.parse(trimmed) as OpenAISseChunkPayload;
      } catch {
        continue;
      }

      if (parsed.error && (!parsed.choices || parsed.choices.length === 0)) {
        const safeTrimmed = redactKeyFragments(trimmed);
        const message = redactKeyFragments(parsed.error.message ?? 'Provider stream error');
        if (isContextOverflowResponse(400, safeTrimmed)) {
          throw new ContextOverflowError(`Provider context overflow: ${message}`, 400, safeTrimmed);
        }
        throw new ProviderHttpError(`Provider stream error: ${message}`, 400, safeTrimmed);
      }

      const choice = parsed.choices?.[0];
      if (choice) {
        const delta = choice.delta;
        if (delta) {
          const reasoningDelta =
            typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0
              ? delta.reasoning_content
              : typeof delta.reasoning === 'string' && delta.reasoning.length > 0
                ? delta.reasoning
                : undefined;

          if (reasoningDelta !== undefined) {
            yield {
              type: 'thinking_delta',
              delta: reasoningDelta
            };
          }

          if (typeof delta.content === 'string' && delta.content.length > 0) {
            yield {
              type: 'text_delta',
              delta: delta.content
            };
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const index = typeof tc.index === 'number' ? tc.index : 0;
              let state = activeToolCalls.get(index);
              if (!state) {
                state = {
                  callId: '',
                  toolName: '',
                  started: false,
                  ended: false,
                  pendingArgs: []
                };
                activeToolCalls.set(index, state);
              }

              if (typeof tc.id === 'string' && tc.id.length > 0) {
                state.callId = tc.id;
              }
              if (typeof tc.function?.name === 'string' && tc.function.name.length > 0) {
                state.toolName = tc.function.name;
              }

              if (!state.started && state.toolName.length > 0) {
                state.started = true;
                yield {
                  type: 'tool_call_start',
                  index,
                  callId: state.callId || createUniqueFallbackToolCallId('call', index),
                  toolName: state.toolName
                };
                for (const bufferedArgs of state.pendingArgs) {
                  yield {
                    type: 'tool_call_args_delta',
                    index,
                    argsDelta: bufferedArgs
                  };
                }
                state.pendingArgs = [];
              }

              const argsDelta = tc.function?.arguments;
              if (typeof argsDelta === 'string' && argsDelta.length > 0) {
                if (state.started) {
                  yield {
                    type: 'tool_call_args_delta',
                    index,
                    argsDelta
                  };
                } else {
                  state.pendingArgs.push(argsDelta);
                }
              }
            }
          }
        }

        if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
          finalStopReason = mapFinishReason(choice.finish_reason);
          for (const closingChunk of flushToolCallClosures(activeToolCalls)) {
            yield closingChunk;
          }
        }
      }

      if (parsed.usage) {
        const usage = parseTokenUsage(parsed.usage);
        if (usage) {
          yield {
            type: 'usage',
            usage
          };
        }
      }
    }

    // `P1-14`: Require explicit protocol completion evidence ([DONE] or finish_reason).
    // If EOF arrives early without completion, report `interrupted` instead of faking `end_turn` or executing partial tool calls.
    if (!sawDoneSentinel && finalStopReason === undefined) {
      yield {
        type: 'done',
        stopReason: 'interrupted',
        error:
          'Provider SSE stream terminated unexpectedly before completion ([DONE] or finish_reason missing).'
      };
      return;
    }

    for (const closingChunk of flushToolCallClosures(activeToolCalls)) {
      yield closingChunk;
    }

    yield {
      type: 'done',
      stopReason: finalStopReason ?? (activeToolCalls.size > 0 ? 'tool_calls' : 'end_turn')
    };
  }
}
