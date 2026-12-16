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
import { redactKeyFragments } from './url-utils.js';

export interface AnthropicAdapterOptions {
  auth: AuthStrategy;
  /** Default API base URL (defaults to 'https://api.anthropic.com'). */
  baseUrl?: string;
  /** Anthropic API version header value (defaults to '2023-06-01'). */
  anthropicVersion?: string;
  /** Optional injectable fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Optional default headers merged into every outbound request. */
  defaultHeaders?: Record<string, string>;
  /** Optional Extended Thinking budget_tokens when enabled on thinking-capable models. */
  thinkingBudgetTokens?: number;
}

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const EPHEMERAL_CACHE_CONTROL = { type: 'ephemeral' } as const;
const ANTHROPIC_EFFORT_BUDGET_TOKENS: Readonly<Record<ExplicitReasoningEffort, number>> = {
  none: 0,
  minimal: 1_024,
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 24_576,
  max: 32_768
};

const ANTHROPIC_EFFORT_RANK_ORDER: readonly Exclude<ExplicitReasoningEffort, 'none'>[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
];

function clampAnthropicEffort(
  effort: ExplicitReasoningEffort,
  supported: readonly ExplicitReasoningEffort[]
): ExplicitReasoningEffort | undefined {
  if (supported.includes(effort)) {
    return effort;
  }
  if (effort === 'none') {
    return undefined;
  }
  const targetRank = ANTHROPIC_EFFORT_RANK_ORDER.indexOf(effort);
  if (targetRank < 0) {
    return undefined;
  }
  let best: Exclude<ExplicitReasoningEffort, 'none'> | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ANTHROPIC_EFFORT_RANK_ORDER.length; i += 1) {
    const candidate = ANTHROPIC_EFFORT_RANK_ORDER[i];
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

/**
 * Claude 4.6+ / 5.x models support adaptive thinking with `output_config.effort`
 * instead of manual `thinking.budget_tokens`.
 */
function usesAnthropicAdaptiveEffort(
  modelId: string,
  supportedEfforts: readonly ExplicitReasoningEffort[]
): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (/claude-(?:(?:opus|sonnet|haiku|fable|mythos)-)?(?:5|6|4[.-][6789])/.test(normalized)) {
    return true;
  }
  return supportedEfforts.includes('xhigh');
}

interface AnthropicUsagePayload {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface AnthropicSsePayload {
  type?: string;
  index?: number;
  message?: {
    usage?: AnthropicUsagePayload;
  };
  content_block?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    data?: string;
    id?: string;
    name?: string;
    input?: Record<string, unknown>;
  };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  usage?: AnthropicUsagePayload;
  error?: {
    type?: string;
    message?: string;
  };
}

type AnthropicActiveBlock =
  | {
      kind: 'thinking';
      signature: string;
      signatureEmitted: boolean;
    }
  | {
      kind: 'redacted_thinking';
    }
  | {
      kind: 'text';
    }
  | {
      kind: 'tool_use';
      toolCallIndex: number;
      receivedArgsDelta: boolean;
      initialInputJson?: string;
      ended: boolean;
    };

interface AnthropicMessagePayload {
  role: 'user' | 'assistant';
  content: Array<Record<string, unknown>>;
}

function buildAnthropicMessagesUrl(baseUrl: string): string {
  let trimmed = baseUrl.replace(/\/+$/, '');
  if (/\/models$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/models'.length).replace(/\/+$/, '');
  }
  if (trimmed.endsWith('/v1/messages')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/messages`;
  }
  return `${trimmed}/v1/messages`;
}

function buildSystemBlocks(
  request: InferenceRequest,
  extraSystemTexts: readonly string[]
): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];

  if (request.systemSegments && request.systemSegments.length > 0) {
    for (const segment of request.systemSegments) {
      if (segment.content.length === 0) {
        continue;
      }
      const block: Record<string, unknown> = {
        type: 'text',
        text: segment.content
      };
      if (segment.cacheable) {
        block.cache_control = { ...EPHEMERAL_CACHE_CONTROL };
      }
      blocks.push(block);
    }
  } else if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
    blocks.push({
      type: 'text',
      text: request.systemPrompt
    });
  }

  for (const text of extraSystemTexts) {
    if (text.length > 0) {
      blocks.push({
        type: 'text',
        text
      });
    }
  }

  return blocks;
}

function pushCoalescedMessage(
  messages: AnthropicMessagePayload[],
  role: 'user' | 'assistant',
  blocks: Array<Record<string, unknown>>
): void {
  if (blocks.length === 0) {
    return;
  }
  const previous = messages[messages.length - 1];
  if (previous && previous.role === role) {
    previous.content.push(...blocks);
    return;
  }
  messages.push({
    role,
    content: blocks
  });
}

function convertMessagesToAnthropic(messages: readonly CanonicalMessage[]): {
  anthropicMessages: AnthropicMessagePayload[];
  inlineSystemTexts: string[];
} {
  const sanitizedMessages = repairUnpairedToolCallsForProvider(messages);
  const anthropicMessages: AnthropicMessagePayload[] = [];
  const inlineSystemTexts: string[] = [];
  const sanitizeCallId = createToolCallIdSanitizer();

  for (const msg of sanitizedMessages) {
    if (msg.role === 'system') {
      const parts: string[] = [];
      for (const block of msg.blocks) {
        if (block.type === 'text' && block.text.length > 0) {
          parts.push(block.text);
        }
      }
      if (parts.length > 0) {
        inlineSystemTexts.push(parts.join('\n'));
      }
      continue;
    }

    if (msg.role === 'user') {
      const userBlocks: Array<Record<string, unknown>> = [];
      for (const block of msg.blocks) {
        if (block.type === 'text' && block.text.length > 0) {
          userBlocks.push({
            type: 'text',
            text: block.text
          });
        } else if (block.type === 'image') {
          userBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: block.mimeType,
              data: block.dataBase64
            }
          });
        } else if (block.type === 'tool_result') {
          const resultBlock: Record<string, unknown> = {
            type: 'tool_result',
            tool_use_id: sanitizeCallId(block.callId),
            content: block.content
          };
          if (block.isError) {
            resultBlock.is_error = true;
          }
          userBlocks.push(resultBlock);
        }
      }
      pushCoalescedMessage(anthropicMessages, 'user', userBlocks);
      continue;
    }

    if (msg.role === 'tool') {
      const resultBlocks: Array<Record<string, unknown>> = [];
      for (const block of msg.blocks) {
        if (block.type === 'tool_result') {
          const resultBlock: Record<string, unknown> = {
            type: 'tool_result',
            tool_use_id: sanitizeCallId(block.callId),
            content: block.content
          };
          if (block.isError) {
            resultBlock.is_error = true;
          }
          resultBlocks.push(resultBlock);
        }
      }
      pushCoalescedMessage(anthropicMessages, 'user', resultBlocks);
      continue;
    }

    // Assistant message: preserve Anthropic-native thinking + cryptographic signature;
    // strip foreign provider thinking blocks and drop empty assistant messages cleanly.
    const assistantBlocks: Array<Record<string, unknown>> = [];
    for (const block of msg.blocks) {
      if (block.type === 'thinking') {
        const effectiveOrigin = block.originProvider ?? msg.originProvider;
        if (effectiveOrigin !== undefined && effectiveOrigin !== 'anthropic') {
          continue;
        }
        const redactedPayload = block.providerOpaqueMeta?.redactedPayload;
        const signature = block.providerOpaqueMeta?.signature;
        if (typeof redactedPayload === 'string' && redactedPayload.length > 0) {
          assistantBlocks.push({
            type: 'redacted_thinking',
            data: redactedPayload
          });
        } else if (typeof signature === 'string' && signature.length > 0) {
          assistantBlocks.push({
            type: 'thinking',
            thinking: block.thinking,
            signature
          });
        }
      } else if (block.type === 'text') {
        if (block.text.length > 0) {
          assistantBlocks.push({
            type: 'text',
            text: block.text
          });
        }
      } else if (block.type === 'tool_call') {
        assistantBlocks.push({
          type: 'tool_use',
          id: sanitizeCallId(block.callId),
          name: block.toolName,
          input: canonicalizeJsonValue(block.args) as Record<string, unknown>
        });
      }
    }

    pushCoalescedMessage(anthropicMessages, 'assistant', assistantBlocks);
  }

  return { anthropicMessages, inlineSystemTexts };
}

function mapAnthropicStopReason(reason: string): ProviderStopReason {
  switch (reason) {
    case 'end_turn':
      return 'end_turn';
    case 'tool_use':
      return 'tool_calls';
    case 'max_tokens':
      return 'max_tokens';
    case 'stop_sequence':
      return 'stop_sequence';
    case 'refusal':
      return 'error';
    default:
      return 'end_turn';
  }
}

function applyAnthropicUsage(target: TokenUsage, raw: AnthropicUsagePayload | undefined): boolean {
  if (!raw) {
    return false;
  }
  let updated = false;
  if (typeof raw.input_tokens === 'number' && Number.isFinite(raw.input_tokens)) {
    target.inputTokens = raw.input_tokens;
    updated = true;
  }
  if (
    typeof raw.cache_read_input_tokens === 'number' &&
    Number.isFinite(raw.cache_read_input_tokens)
  ) {
    target.cacheReadTokens = raw.cache_read_input_tokens;
    updated = true;
  }
  if (
    typeof raw.cache_creation_input_tokens === 'number' &&
    Number.isFinite(raw.cache_creation_input_tokens)
  ) {
    target.cacheWriteTokens = raw.cache_creation_input_tokens;
    updated = true;
  }
  if (typeof raw.output_tokens === 'number' && Number.isFinite(raw.output_tokens)) {
    target.outputTokens = raw.output_tokens;
    updated = true;
  }
  return updated;
}

function flushOpenAnthropicBlocks(
  activeBlocks: Map<number, AnthropicActiveBlock>
): ProviderStreamChunk[] {
  const chunks: ProviderStreamChunk[] = [];
  const sortedIndices = Array.from(activeBlocks.keys()).sort((a, b) => a - b);

  for (const idx of sortedIndices) {
    const block = activeBlocks.get(idx);
    if (!block) {
      continue;
    }
    if (block.kind === 'thinking' && !block.signatureEmitted && block.signature.length > 0) {
      block.signatureEmitted = true;
      chunks.push({
        type: 'thinking_delta',
        delta: '',
        providerOpaqueMeta: { signature: block.signature }
      });
    } else if (block.kind === 'tool_use' && !block.ended) {
      if (!block.receivedArgsDelta && block.initialInputJson !== undefined) {
        chunks.push({
          type: 'tool_call_args_delta',
          index: block.toolCallIndex,
          argsDelta: block.initialInputJson
        });
      }
      block.ended = true;
      chunks.push({
        type: 'tool_call_end',
        index: block.toolCallIndex
      });
    }
  }

  return chunks;
}

/**
 * Anthropic Messages API (`/v1/messages`) streaming adapter with:
 * - Deterministic Prompt Caching breakpoints (`cache_control: { type: 'ephemeral' }`)
 *   on cacheable `systemSegments` and the final sanitized tool definition
 * - Lossless Extended Thinking (`thinking` + `signature` / `redacted_thinking`) round-tripping
 * - Context overflow detection (`ContextOverflowError`)
 */
export class AnthropicAdapter implements ModelProviderAdapter {
  readonly family = 'anthropic' as const;

  private readonly auth: AuthStrategy;
  private readonly baseUrl?: string;
  private readonly anthropicVersion: string;
  private readonly fetchImpl: FetchLike;
  private readonly defaultHeaders: Record<string, string>;
  private readonly thinkingBudgetTokens?: number;

  constructor(options: AnthropicAdapterOptions) {
    this.auth = options.auth;
    this.baseUrl = options.baseUrl;
    this.anthropicVersion = options.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.defaultHeaders = options.defaultHeaders ? { ...options.defaultHeaders } : {};
    this.thinkingBudgetTokens = options.thinkingBudgetTokens;
  }

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    const url = buildAnthropicMessagesUrl(
      this.baseUrl ?? request.model.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL
    );

    const authHeaders = await this.auth.resolveHeaders();
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'anthropic-version': this.anthropicVersion,
      ...this.defaultHeaders,
      ...authHeaders
    };

    const { anthropicMessages, inlineSystemTexts } = convertMessagesToAnthropic(request.messages);
    const systemBlocks = buildSystemBlocks(request, inlineSystemTexts);
    const sanitizedTools =
      request.tools.length > 0 ? sanitizeToolSchemas(request.tools, request.model.dialect) : [];

    const maxTokens = request.maxOutputTokens ?? request.model.maxOutputTokens;
    const requestBody: Record<string, unknown> = {
      model: request.model.id,
      max_tokens: maxTokens,
      messages: anthropicMessages,
      stream: true
    };

    if (systemBlocks.length > 0) {
      requestBody.system = systemBlocks;
    }

    if (sanitizedTools.length > 0) {
      requestBody.tools = sanitizedTools.map((tool, index) => {
        const entry: Record<string, unknown> = {
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema
        };
        if (index === sanitizedTools.length - 1) {
          entry.cache_control = { ...EPHEMERAL_CACHE_CONTROL };
        }
        return entry;
      });
    }

    const thinkingSupport = resolveModelThinkingSupport(request.model.capabilities);
    const normalizedEffort = normalizeReasoningEffort(request.reasoningEffort);
    const adaptiveEffortMode = usesAnthropicAdaptiveEffort(
      request.model.id,
      thinkingSupport.efforts
    );

    if (
      adaptiveEffortMode &&
      thinkingSupport.mode === 'effort_levels' &&
      normalizedEffort !== undefined &&
      normalizedEffort !== 'default'
    ) {
      if (normalizedEffort === 'none') {
        if (thinkingSupport.efforts.includes('none')) {
          requestBody.thinking = { type: 'disabled' };
        }
        if (request.temperature !== undefined) {
          requestBody.temperature = request.temperature;
        }
      } else {
        const clampedEffort = clampAnthropicEffort(normalizedEffort, thinkingSupport.efforts);
        const wireEffort =
          clampedEffort === 'minimal' && !thinkingSupport.efforts.includes('minimal')
            ? 'low'
            : clampedEffort;
        if (wireEffort !== undefined && wireEffort !== 'none') {
          requestBody.thinking = { type: 'adaptive' };
          requestBody.output_config = { effort: wireEffort };
        } else if (request.temperature !== undefined) {
          requestBody.temperature = request.temperature;
        }
      }
    } else {
      let effectiveThinkingBudget: number | undefined;
      if (
        thinkingSupport.mode === 'effort_levels' &&
        normalizedEffort !== undefined &&
        normalizedEffort !== 'default'
      ) {
        effectiveThinkingBudget =
          normalizedEffort === 'none' ? 0 : ANTHROPIC_EFFORT_BUDGET_TOKENS[normalizedEffort];
      } else if (
        this.thinkingBudgetTokens !== undefined &&
        this.thinkingBudgetTokens > 0 &&
        thinkingSupport.mode !== 'none'
      ) {
        effectiveThinkingBudget = this.thinkingBudgetTokens;
      }

      if (effectiveThinkingBudget !== undefined && effectiveThinkingBudget > 0) {
        // Anthropic requires `max_tokens > budget_tokens`, rejects `max_tokens > model.maxOutputTokens`,
        // and rejects non-default `temperature` when Extended Thinking is enabled.
        const modelOutputCap = Math.max(2_048, request.model.maxOutputTokens);
        const maxAllowedBudget = Math.max(1_024, modelOutputCap - 1_024);
        const clampedBudget = Math.min(effectiveThinkingBudget, maxAllowedBudget);
        if (maxTokens <= clampedBudget) {
          requestBody.max_tokens = Math.min(modelOutputCap, clampedBudget + 1_024);
        }
        requestBody.thinking = {
          type: 'enabled',
          budget_tokens: clampedBudget
        };
      } else if (request.temperature !== undefined) {
        requestBody.temperature = request.temperature;
      }
    }

    const serializedBody = JSON.stringify(requestBody);

    // Emit redacted request snapshot as the first frame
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
          `Anthropic context overflow (HTTP ${response.status}): ${summary}`,
          response.status,
          errorBody
        );
      }
      throw new ProviderHttpError(
        `Anthropic request failed (HTTP ${response.status}): ${summary}`,
        response.status,
        errorBody
      );
    }

    await assertValidSseResponseHeaders(response, 'Anthropic');

    if (!response.body) {
      throw new Error('Anthropic returned an empty response body for streaming request');
    }

    const activeBlocks = new Map<number, AnthropicActiveBlock>();
    const usage: TokenUsage = {
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0
    };
    let hasUsage = false;
    let nextToolCallIndex = 0;
    let sawToolCalls = false;
    let sawMessageStop = false;
    let finalStopReason: ProviderStopReason | undefined;

    for await (const sseEvent of readSseEvents(response.body, {
      signal: request.signal,
      rejectHtmlBody: true,
      providerLabel: 'Anthropic'
    })) {
      const trimmed = sseEvent.data.trim();
      if (trimmed.length === 0) {
        continue;
      }

      let parsed: AnthropicSsePayload;
      try {
        parsed = JSON.parse(trimmed) as AnthropicSsePayload;
      } catch {
        continue;
      }

      const eventType = parsed.type ?? sseEvent.event;

      if (eventType === 'error' || parsed.error) {
        const safeTrimmed = redactKeyFragments(trimmed);
        const message = redactKeyFragments(parsed.error?.message ?? 'Anthropic stream error');
        if (isContextOverflowResponse(400, safeTrimmed)) {
          throw new ContextOverflowError(`Anthropic context overflow: ${message}`, 400, safeTrimmed);
        }
        throw new ProviderHttpError(`Anthropic stream error: ${message}`, 400, safeTrimmed);
      }

      if (eventType === 'message_start') {
        if (applyAnthropicUsage(usage, parsed.message?.usage)) {
          hasUsage = true;
        }
        continue;
      }

      if (eventType === 'content_block_start') {
        const blockIndex = typeof parsed.index === 'number' ? parsed.index : activeBlocks.size;
        const cb = parsed.content_block;
        if (!cb) {
          continue;
        }

        if (cb.type === 'thinking') {
          const initialSig = typeof cb.signature === 'string' ? cb.signature : '';
          activeBlocks.set(blockIndex, {
            kind: 'thinking',
            signature: initialSig,
            signatureEmitted: false
          });
          if (typeof cb.thinking === 'string' && cb.thinking.length > 0) {
            yield {
              type: 'thinking_delta',
              delta: cb.thinking
            };
          }
        } else if (cb.type === 'redacted_thinking') {
          activeBlocks.set(blockIndex, { kind: 'redacted_thinking' });
          if (typeof cb.data === 'string' && cb.data.length > 0) {
            yield {
              type: 'thinking_delta',
              delta: '',
              providerOpaqueMeta: { redactedPayload: cb.data }
            };
          }
        } else if (cb.type === 'text') {
          activeBlocks.set(blockIndex, { kind: 'text' });
          if (typeof cb.text === 'string' && cb.text.length > 0) {
            yield {
              type: 'text_delta',
              delta: cb.text
            };
          }
        } else if (cb.type === 'tool_use') {
          const toolCallIndex = nextToolCallIndex;
          nextToolCallIndex += 1;
          sawToolCalls = true;

          const callId =
            typeof cb.id === 'string' && cb.id.length > 0
              ? cb.id
              : createUniqueFallbackToolCallId('toolu', toolCallIndex);
          const toolName = typeof cb.name === 'string' ? cb.name : '';
          const initialInputJson =
            cb.input && Object.keys(cb.input).length > 0
              ? JSON.stringify(canonicalizeJsonValue(cb.input))
              : undefined;

          activeBlocks.set(blockIndex, {
            kind: 'tool_use',
            toolCallIndex,
            receivedArgsDelta: false,
            ...(initialInputJson !== undefined ? { initialInputJson } : {}),
            ended: false
          });

          yield {
            type: 'tool_call_start',
            index: toolCallIndex,
            callId,
            toolName
          };
        }
        continue;
      }

      if (eventType === 'content_block_delta') {
        const blockIndex = typeof parsed.index === 'number' ? parsed.index : 0;
        const delta = parsed.delta;
        if (!delta) {
          continue;
        }

        if (delta.type === 'thinking_delta') {
          if (typeof delta.thinking === 'string' && delta.thinking.length > 0) {
            yield {
              type: 'thinking_delta',
              delta: delta.thinking
            };
          }
        } else if (delta.type === 'signature_delta') {
          if (typeof delta.signature === 'string' && delta.signature.length > 0) {
            let block = activeBlocks.get(blockIndex);
            if (!block || block.kind !== 'thinking') {
              block = { kind: 'thinking', signature: '', signatureEmitted: false };
              activeBlocks.set(blockIndex, block);
            }
            block.signature += delta.signature;
          }
        } else if (delta.type === 'text_delta') {
          if (typeof delta.text === 'string' && delta.text.length > 0) {
            yield {
              type: 'text_delta',
              delta: delta.text
            };
          }
        } else if (delta.type === 'input_json_delta') {
          const block = activeBlocks.get(blockIndex);
          if (
            block &&
            block.kind === 'tool_use' &&
            typeof delta.partial_json === 'string' &&
            delta.partial_json.length > 0
          ) {
            block.receivedArgsDelta = true;
            yield {
              type: 'tool_call_args_delta',
              index: block.toolCallIndex,
              argsDelta: delta.partial_json
            };
          }
        }
        continue;
      }

      if (eventType === 'content_block_stop') {
        const blockIndex = typeof parsed.index === 'number' ? parsed.index : 0;
        const block = activeBlocks.get(blockIndex);
        if (!block) {
          continue;
        }
        if (block.kind === 'thinking' && !block.signatureEmitted && block.signature.length > 0) {
          block.signatureEmitted = true;
          yield {
            type: 'thinking_delta',
            delta: '',
            providerOpaqueMeta: { signature: block.signature }
          };
        } else if (block.kind === 'tool_use' && !block.ended) {
          if (!block.receivedArgsDelta && block.initialInputJson !== undefined) {
            yield {
              type: 'tool_call_args_delta',
              index: block.toolCallIndex,
              argsDelta: block.initialInputJson
            };
          }
          block.ended = true;
          yield {
            type: 'tool_call_end',
            index: block.toolCallIndex
          };
        }
        continue;
      }

      if (eventType === 'message_delta') {
        if (typeof parsed.delta?.stop_reason === 'string' && parsed.delta.stop_reason.length > 0) {
          finalStopReason = mapAnthropicStopReason(parsed.delta.stop_reason);
        }
        if (applyAnthropicUsage(usage, parsed.usage)) {
          hasUsage = true;
        }
        continue;
      }

      if (eventType === 'message_stop') {
        sawMessageStop = true;
        break;
      }
    }

    if (!sawMessageStop) {
      if (hasUsage) {
        yield {
          type: 'usage',
          usage: { ...usage }
        };
      }
      yield {
        type: 'done',
        stopReason: 'interrupted',
        error: 'Anthropic SSE stream terminated unexpectedly before message_stop.'
      };
      return;
    }

    for (const chunk of flushOpenAnthropicBlocks(activeBlocks)) {
      yield chunk;
    }

    if (hasUsage) {
      yield {
        type: 'usage',
        usage: { ...usage }
      };
    }

    yield {
      type: 'done',
      stopReason: finalStopReason ?? (sawToolCalls ? 'tool_calls' : 'end_turn')
    };
  }
}
