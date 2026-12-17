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
import { normalizeGeminiBaseUrl } from '../url-utils.js';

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

const GEMINI_SKIP_THOUGHT_SIGNATURE_SENTINEL = 'skip_thought_signature_validator';

interface GeminiContentPayload {
  role: 'user' | 'model';
  parts: Array<Record<string, unknown>>;
}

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

export function buildGeminiStreamUrl(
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
    // - ONLY replay native Gemini thinking / thoughtSignature blocks (never foreign thinking).
    // - On Gemini 3/4, attach official bypass sentinel on unsigned/foreign historical functionCall turns.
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

export function buildGeminiRequestBody(
  request: InferenceRequest,
  options: { thinkingBudgetTokens?: number; includeThoughts?: boolean }
): Record<string, unknown> {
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
      const levelEnum = mapEffortToGeminiThinkingLevel(normalizedEffort, thinkingSupport.efforts);
      if (levelEnum !== undefined) {
        generationConfig.thinkingConfig = {
          thinkingLevel: levelEnum,
          includeThoughts: options.includeThoughts ?? true
        };
      } else {
        generationConfig.thinkingConfig = {
          includeThoughts: options.includeThoughts ?? true
        };
      }
    } else if (normalizedEffort === 'none') {
      if (!gemini25Pro && thinkingSupport.efforts.includes('none')) {
        generationConfig.thinkingConfig = {
          includeThoughts: false,
          thinkingBudget: 0
        };
      } else {
        generationConfig.thinkingConfig = {
          includeThoughts: options.includeThoughts ?? true
        };
      }
    } else {
      const clampedEffort =
        clampGeminiEffort(normalizedEffort, thinkingSupport.efforts) ?? normalizedEffort;
      const rawBudget = GEMINI_EFFORT_BUDGET_TOKENS[clampedEffort];
      const resolvedBudget = gemini25Pro ? Math.max(128, rawBudget) : rawBudget;
      generationConfig.thinkingConfig = {
        includeThoughts: resolvedBudget === 0 ? false : (options.includeThoughts ?? true),
        thinkingBudget: resolvedBudget
      };
    }
  } else if (thinkingSupport.mode !== 'none') {
    const disallowZeroBudget = useLevelEnum || gemini25Pro;
    const safeBudget =
      options.thinkingBudgetTokens !== undefined &&
      !(options.thinkingBudgetTokens === 0 && disallowZeroBudget)
        ? options.thinkingBudgetTokens
        : undefined;
    const thinkingConfig: Record<string, unknown> = {
      includeThoughts: safeBudget === 0 ? false : (options.includeThoughts ?? true)
    };
    if (safeBudget !== undefined) {
      thinkingConfig.thinkingBudget = safeBudget;
    }
    generationConfig.thinkingConfig = thinkingConfig;
  }

  if (Object.keys(generationConfig).length > 0) {
    requestBody.generationConfig = generationConfig;
  }

  return requestBody;
}
