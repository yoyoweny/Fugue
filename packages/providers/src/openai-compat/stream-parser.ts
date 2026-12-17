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
import { redactKeyFragments } from '../url-utils.js';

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

export async function* parseOpenAICompatSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncIterable<ProviderStreamChunk> {
  const activeToolCalls = new Map<number, ActiveToolCallState>();
  let finalStopReason: ProviderStopReason | undefined;
  let sawDoneSentinel = false;

  for await (const sseEvent of readSseEvents(body, {
    signal,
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
