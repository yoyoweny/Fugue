import { createHash, randomUUID } from 'node:crypto';
import {
  ContextOverflowError,
  type CanonicalMessage,
  type InferenceRequest,
  type ToolCallContentBlock,
  type ToolResultContentBlock
} from '@fugue/protocol';

export interface FetchRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type FetchLike = (url: string, init?: FetchRequestInit) => Promise<Response>;

export class ProviderHttpError extends Error {
  readonly statusCode: number;
  readonly providerBody: string;

  constructor(message: string, statusCode: number, providerBody: string) {
    super(message);
    this.name = 'ProviderHttpError';
    this.statusCode = statusCode;
    this.providerBody = providerBody;
  }
}

export interface SseEvent {
  event?: string;
  data: string;
}

const SENSITIVE_HEADER_PATTERNS: readonly RegExp[] = [
  /authorization/i,
  /api[-_]?key/i,
  /secret/i,
  /password/i,
  /cookie/i,
  /credential/i,
  /(?:^|[-_])token$/i
];

const SENSITIVE_QUERY_PARAM_REGEX =
  /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|auth)=)[^&#]*/gi;

const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /context_length_exceeded/i,
  /maximum context length/i,
  /context (?:window|length|limit).*(?:exceed|limit|too long|overflow)/i,
  /exceed.*context limit/i,
  /(?:prompt|input|message|request)\s+(?:is\s+)?too\s+(?:long|large)/i,
  /request_too_large/i,
  /too many tokens/i,
  /tokens?.*(?:exceed|limit|maximum)/i,
  /exceeds?\s+the\s+maximum/i,
  /payload\s+(?:size\s+)?(?:too large|exceeds)/i,
  /range of input length should be/i,
  /上下文长度|超出最大|超过最大长度|输入过长/
];

/**
 * Determines whether a provider HTTP status + error body represents a context window overflow.
 */
export function isContextOverflowResponse(statusCode: number, bodyText: string): boolean {
  if (statusCode === 413) {
    return true;
  }
  if (statusCode !== 400) {
    return false;
  }
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(bodyText));
}

export function extractErrorSummary(bodyText: string, fallback: string): string {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: unknown; code?: unknown };
      message?: unknown;
    };
    if (typeof parsed.error?.message === 'string' && parsed.error.message.length > 0) {
      return parsed.error.message;
    }
    if (typeof parsed.message === 'string' && parsed.message.length > 0) {
      return parsed.message;
    }
  } catch {
    // Non-JSON error body; fall back to trimmed raw text.
  }
  const trimmed = bodyText.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 300) : fallback;
}

export function redactSnapshotHeaders(headers: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const isSensitive = SENSITIVE_HEADER_PATTERNS.some((pattern) => pattern.test(key));
    if (!isSensitive) {
      redacted[key] = value;
      continue;
    }
    const schemeMatch = /^(Bearer|Basic|Token)\s+.+$/i.exec(value);
    redacted[key] = schemeMatch?.[1] ? `${schemeMatch[1]} [REDACTED]` : '[REDACTED]';
  }
  return redacted;
}

/**
 * Redacts sensitive query string parameters (e.g., Gemini `?key=...`) in request snapshots.
 */
export function redactSnapshotUrl(url: string): string {
  return url.replace(SENSITIVE_QUERY_PARAM_REGEX, '$1[REDACTED]');
}

const VALID_TOOL_CALL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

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

export const PROVIDER_TOOL_INTERRUPTED_NOTICE =
  'TOOL_INTERRUPTED_BY_APP_RESTART: The application restarted or stopped before this tool call finished. Check current workspace state if needed and continue.';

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

export const DEFAULT_SSE_IDLE_TIMEOUT_MS = 120_000;

export interface ReadSseEventsOptions {
  /** Optional abort signal that immediately cancels the stream reader and terminates iteration. */
  signal?: AbortSignal;
  /** Maximum idle gap (ms) waiting for the next chunk before failing (default: 120_000; <= 0 disables). */
  idleTimeoutMs?: number;
  /** When true, rejects HTTP 200 HTML error pages masquerading as SSE streams (`P1-14`). */
  rejectHtmlBody?: boolean;
  /** Human-readable provider label used in HTML gateway error messages. */
  providerLabel?: string;
}

/**
 * Generates a collision-resistant fallback tool call ID (`<prefix>_<8hex>_<index>`)
 * when an upstream provider omits `functionCall.id` / `tool_calls[].id` (`P1-11`).
 */
export function createUniqueFallbackToolCallId(prefix: string, index: number): string {
  const entropy = randomUUID().replace(/-/g, '').slice(0, 8);
  return `${prefix}_${entropy}_${index}`;
}

const HTML_BODY_START_PATTERN = /^[\s\uFEFF]*(?:<!doctype\s+html\b|<html\b|<head\b|<body\b)/i;

export function looksLikeHtmlBody(text: string): boolean {
  return HTML_BODY_START_PATTERN.test(text);
}

/**
 * Validates HTTP 200 streaming response headers before starting SSE parsing (`P1-14`).
 * Rejects upstream reverse-proxy HTML error pages (`text/html`) and JSON error envelopes
 * (`application/json`) rather than silently completing an empty stream as `end_turn`.
 */
export async function assertValidSseResponseHeaders(
  response: Response,
  providerLabel: string
): Promise<void> {
  const rawContentType = response.headers?.get('content-type') ?? '';
  const contentType = rawContentType.toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
    const snippet = (await response.text().catch(() => '')).slice(0, 500);
    throw new ProviderHttpError(
      `${providerLabel} upstream gateway error (HTTP ${response.status}): expected SSE stream, received HTML (${rawContentType || 'text/html'}).`,
      response.status,
      snippet
    );
  }
  if (contentType.includes('application/json')) {
    const bodyText = (await response.text().catch(() => '')).slice(0, 1_000);
    const summary = extractErrorSummary(
      bodyText,
      `expected SSE stream, received JSON (${rawContentType})`
    );
    if (isContextOverflowResponse(400, bodyText)) {
      throw new ContextOverflowError(
        `${providerLabel} context overflow (HTTP ${response.status}): ${summary}`,
        response.status,
        bodyText
      );
    }
    throw new ProviderHttpError(
      `${providerLabel} protocol error (HTTP ${response.status}): ${summary}`,
      response.status,
      bodyText
    );
  }
}

function createAbortError(message = 'Provider stream aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

type StreamChunkReadResult = Awaited<
  ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>
>;

async function readChunkWithGuards(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | undefined,
  idleTimeoutMs: number
): Promise<StreamChunkReadResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const useTimeout = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0;
  if (!signal && !useTimeout) {
    return reader.read();
  }

  const readPromise = reader.read();

  return new Promise<StreamChunkReadResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener('abort', onAbort);
    };

    const failAndCancel = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      // Suppress any late rejection from the abandoned read() call.
      void readPromise.catch(() => undefined);
      void reader.cancel().catch(() => undefined);
      reject(err);
    };

    const onAbort = (): void => {
      failAndCancel(createAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (useTimeout) {
      timer = setTimeout(() => {
        failAndCancel(
          new Error(`Provider SSE stream stalled with no data for ${idleTimeoutMs}ms.`)
        );
      }, idleTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
    }

    readPromise.then(
      (result) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(result);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

/**
 * Streaming WHATWG-compliant SSE parser safe across arbitrary UTF-8 and line chunk splits,
 * guarded by AbortSignal cancellation and per-chunk idle timeout.
 */
export async function* readSseEvents(
  body: ReadableStream<Uint8Array>,
  options: ReadSseEventsOptions = {}
): AsyncIterable<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const signal = options.signal;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_SSE_IDLE_TIMEOUT_MS;
  const rejectHtmlBody = options.rejectHtmlBody === true;
  const providerLabel = options.providerLabel ?? 'Provider';

  let lineBuffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];
  let streamEnded = false;
  let inspectedHeaderPrefix = false;
  let leadingRawSample = '';

  try {
    while (true) {
      const { done, value } = await readChunkWithGuards(reader, signal, idleTimeoutMs);
      if (value !== undefined) {
        const decodedChunk = decoder.decode(value, { stream: true });
        if (rejectHtmlBody && !inspectedHeaderPrefix) {
          leadingRawSample += decodedChunk;
          if (looksLikeHtmlBody(leadingRawSample)) {
            throw new ProviderHttpError(
              `${providerLabel} upstream gateway returned HTML instead of an SSE stream.`,
              502,
              leadingRawSample.slice(0, 500)
            );
          }
          if (leadingRawSample.trimStart().length >= 32) {
            inspectedHeaderPrefix = true;
          }
        }
        lineBuffer += decodedChunk;
      }
      if (done) {
        streamEnded = true;
        const tailDecoded = decoder.decode();
        if (rejectHtmlBody && !inspectedHeaderPrefix) {
          leadingRawSample += tailDecoded;
          if (looksLikeHtmlBody(leadingRawSample)) {
            throw new ProviderHttpError(
              `${providerLabel} upstream gateway returned HTML instead of an SSE stream.`,
              502,
              leadingRawSample.slice(0, 500)
            );
          }
          inspectedHeaderPrefix = true;
        }
        lineBuffer += tailDecoded;
      }

      let newlineIdx = lineBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = lineBuffer.slice(0, newlineIdx);
        lineBuffer = lineBuffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

        if (line.length === 0) {
          if (dataLines.length > 0) {
            const eventPayload: SseEvent = {
              data: dataLines.join('\n'),
              ...(currentEvent !== undefined ? { event: currentEvent } : {})
            };
            dataLines = [];
            currentEvent = undefined;
            yield eventPayload;
          } else {
            currentEvent = undefined;
          }
        } else if (line.startsWith('data:')) {
          const afterColon = line.slice(5);
          dataLines.push(afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon);
        } else if (line.startsWith('event:')) {
          const afterColon = line.slice(6);
          currentEvent = (afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon).trim();
        }
        // Ignore SSE comments (': ...') and metadata lines ('id:', 'retry:')

        newlineIdx = lineBuffer.indexOf('\n');
      }

      if (done) {
        const trailingLine = lineBuffer.endsWith('\r') ? lineBuffer.slice(0, -1) : lineBuffer;
        lineBuffer = '';

        if (trailingLine.startsWith('data:')) {
          const afterColon = trailingLine.slice(5);
          dataLines.push(afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon);
        } else if (trailingLine.startsWith('event:')) {
          const afterColon = trailingLine.slice(6);
          currentEvent = (afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon).trim();
        }

        if (dataLines.length > 0) {
          const eventPayload: SseEvent = {
            data: dataLines.join('\n'),
            ...(currentEvent !== undefined ? { event: currentEvent } : {})
          };
          dataLines = [];
          currentEvent = undefined;
          yield eventPayload;
        }
        break;
      }
    }
  } finally {
    if (!streamEnded) {
      await reader.cancel().catch(() => undefined);
    }
    try {
      reader.releaseLock();
    } catch {
      // Reader may already be released after cancel.
    }
  }
}
