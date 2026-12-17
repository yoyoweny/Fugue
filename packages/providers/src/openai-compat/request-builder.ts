import {
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type CanonicalMessage,
  type ExplicitReasoningEffort,
  type InferenceRequest,
  type ProviderDialect
} from '@fugue/protocol';
import {
  createToolCallIdSanitizer,
  repairUnpairedToolCallsForProvider,
  resolveFlatSystemPrompt
} from '../adapter-utils.js';
import { canonicalizeJsonValue, sanitizeToolSchemas } from '../schema-sanitizer.js';
import { normalizeOpenAICompatBaseUrl } from '../url-utils.js';

const EFFORT_RANK_ORDER: readonly Exclude<ExplicitReasoningEffort, 'none'>[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
];

const QWEN_EFFORT_BUDGET_TOKENS: Readonly<
  Record<Exclude<ExplicitReasoningEffort, 'none'>, number>
> = {
  minimal: 1_024,
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 24_576,
  max: 32_768
};

export function buildCompletionsUrl(baseUrl?: string): string {
  return `${normalizeOpenAICompatBaseUrl(baseUrl)}/chat/completions`;
}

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

export function convertMessagesToOpenAI(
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

export function buildOpenAICompatRequestBody(request: InferenceRequest): Record<string, unknown> {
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

  return requestBody;
}
