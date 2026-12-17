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

export async function* parseAnthropicSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncIterable<ProviderStreamChunk> {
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

  for await (const sseEvent of readSseEvents(body, {
    signal,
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
