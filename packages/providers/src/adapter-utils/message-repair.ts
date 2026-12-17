import { createHash, randomUUID } from 'node:crypto';
import type {
  CanonicalMessage,
  InferenceRequest,
  ToolCallContentBlock,
  ToolResultContentBlock
} from '@fugue/protocol';

const VALID_TOOL_CALL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export const PROVIDER_TOOL_INTERRUPTED_NOTICE =
  'TOOL_INTERRUPTED_BY_APP_RESTART: The application restarted or stopped before this tool call finished. Check current workspace state if needed and continue.';

/**
 * Creates a per-request deterministic tool `callId` sanitizer ensuring every emitted
 * call/result ID satisfies `^[a-zA-Z0-9_-]{1,64}$` consistently across matching
 * `tool_call` and `tool_result` pairs while leaving already-valid IDs untouched.
 */
export function createToolCallIdSanitizer(): (rawId: string | undefined) => string {
  const mapped = new Map<string, string>();
  const used = new Set<string>();
  let collisionCounter = 0;

  return (rawId: string | undefined): string => {
    const key = rawId ?? '';
    const existing = mapped.get(key);
    if (existing !== undefined) {
      return existing;
    }

    if (key.length > 0 && VALID_TOOL_CALL_ID_PATTERN.test(key) && !used.has(key)) {
      mapped.set(key, key);
      used.add(key);
      return key;
    }

    const digest = createHash('sha256')
      .update(key.length > 0 ? key : `empty_${collisionCounter}`, 'utf8')
      .digest('hex')
      .slice(0, 12);
    const cleanPrefix = key
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32);
    let candidate =
      cleanPrefix.length > 0 ? `call_${cleanPrefix}_${digest}` : `call_${digest}`;
    candidate = candidate.slice(0, 64);

    while (used.has(candidate)) {
      collisionCounter += 1;
      const suffix = `_${collisionCounter}`;
      candidate = `${candidate.slice(0, 64 - suffix.length)}${suffix}`;
    }

    mapped.set(key, candidate);
    used.add(candidate);
    return candidate;
  };
}

/**
 * Generates a collision-resistant fallback tool call ID (`<prefix>_<8hex>_<index>`)
 * when an upstream provider omits `functionCall.id` / `tool_calls[].id` (`P1-11`).
 */
export function createUniqueFallbackToolCallId(prefix: string, index: number): string {
  const entropy = randomUUID().replace(/-/g, '').slice(0, 8);
  return `${prefix}_${entropy}_${index}`;
}

/**
 * Defense-in-depth provider-layer repair ensuring every `assistant` message with
 * `tool_call` blocks is immediately followed by `role: 'tool'` `tool_result` blocks
 * for every `callId`. Never mutates the caller's message array or message objects.
 */
export function repairUnpairedToolCallsForProvider(
  messages: readonly CanonicalMessage[]
): CanonicalMessage[] {
  const usedIds = new Set<string>(messages.map((msg) => msg.id));
  const repaired: CanonicalMessage[] = [];

  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    if (!msg) {
      i += 1;
      continue;
    }

    repaired.push(msg);

    if (msg.role !== 'assistant') {
      i += 1;
      continue;
    }

    const toolCalls = msg.blocks.filter(
      (block): block is ToolCallContentBlock => block.type === 'tool_call'
    );
    if (toolCalls.length === 0) {
      i += 1;
      continue;
    }

    const coveredCallIds = new Set<string>();
    let j = i + 1;
    let lastToolRepairedIdx = -1;
    while (j < messages.length && messages[j]?.role === 'tool') {
      const toolMsg = messages[j];
      if (!toolMsg) {
        j += 1;
        continue;
      }
      lastToolRepairedIdx = repaired.length;
      repaired.push(toolMsg);
      for (const block of toolMsg.blocks) {
        if (block.type === 'tool_result') {
          coveredCallIds.add(block.callId);
        }
      }
      j += 1;
    }

    const missingResults: ToolResultContentBlock[] = [];
    for (const tc of toolCalls) {
      if (coveredCallIds.has(tc.callId)) {
        continue;
      }
      coveredCallIds.add(tc.callId);
      missingResults.push({
        type: 'tool_result',
        callId: tc.callId,
        toolName: tc.toolName,
        content: PROVIDER_TOOL_INTERRUPTED_NOTICE,
        isError: true
      });
    }

    if (missingResults.length > 0) {
      if (lastToolRepairedIdx >= 0) {
        const existingToolMsg = repaired[lastToolRepairedIdx];
        if (existingToolMsg) {
          repaired[lastToolRepairedIdx] = {
            ...existingToolMsg,
            blocks: [...existingToolMsg.blocks, ...missingResults]
          };
        }
      } else {
        let syntheticId = `${msg.id}_repaired_tool`;
        let suffix = 1;
        while (usedIds.has(syntheticId)) {
          suffix += 1;
          syntheticId = `${msg.id}_repaired_tool_${suffix}`;
        }
        usedIds.add(syntheticId);
        repaired.push({
          id: syntheticId,
          role: 'tool',
          turnIndex: msg.turnIndex,
          blocks: missingResults,
          createdAt: msg.createdAt + 1
        });
      }
    }

    i = j;
  }

  return repaired;
}

/**
 * Deterministically flattens `request.systemSegments` (when provided) into a single
 * system prompt string in exact segment order, falling back to `request.systemPrompt`.
 */
export function resolveFlatSystemPrompt(
  request: Pick<InferenceRequest, 'systemPrompt' | 'systemSegments'>
): string | undefined {
  if (request.systemSegments && request.systemSegments.length > 0) {
    const parts = request.systemSegments
      .map((segment) => segment.content)
      .filter((content) => content.length > 0);
    if (parts.length > 0) {
      return parts.join('\n\n');
    }
  }
  if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
    return request.systemPrompt;
  }
  return undefined;
}
