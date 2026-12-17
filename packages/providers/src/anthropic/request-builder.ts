import {
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type CanonicalMessage,
  type ExplicitReasoningEffort,
  type InferenceRequest
} from '@fugue/protocol';
import {
  createToolCallIdSanitizer,
  repairUnpairedToolCallsForProvider
} from '../adapter-utils.js';
import { canonicalizeJsonValue, sanitizeToolSchemas } from '../schema-sanitizer.js';

export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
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

interface AnthropicMessagePayload {
  role: 'user' | 'assistant';
  content: Array<Record<string, unknown>>;
}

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

export function buildAnthropicMessagesUrl(baseUrl: string): string {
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

export function buildAnthropicRequestBody(
  request: InferenceRequest,
  thinkingBudgetTokens?: number
): Record<string, unknown> {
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
      thinkingBudgetTokens !== undefined &&
      thinkingBudgetTokens > 0 &&
      thinkingSupport.mode !== 'none'
    ) {
      effectiveThinkingBudget = thinkingBudgetTokens;
    }

    if (effectiveThinkingBudget !== undefined && effectiveThinkingBudget > 0) {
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

  return requestBody;
}
