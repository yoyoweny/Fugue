import {
  createEventEnvelope,
  type AgentEventPayload,
  type EventEnvelope,
  type TokenUsage
} from '@fugue/protocol';
import type { BridgeDispatchParams, BridgeFailureReason } from './types.js';

export interface SseEvent {
  event?: string;
  data: string;
}

export interface CombinedAbortHandle {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

export function createEmptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0
  };
}

export function addUsage(target: TokenUsage, delta: TokenUsage): void {
  target.inputTokens += delta.inputTokens;
  target.cacheReadTokens += delta.cacheReadTokens;
  target.cacheWriteTokens += delta.cacheWriteTokens;
  target.outputTokens += delta.outputTokens;
  if (delta.reasoningTokens !== undefined) {
    target.reasoningTokens = (target.reasoningTokens ?? 0) + delta.reasoningTokens;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readFiniteNumber(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
  }
  return undefined;
}

/**
 * Normalizes heterogeneous external runtime usage payloads (OpenAI, Anthropic,
 * Codex JSONL, OpenCode ACP, camelCase) into canonical `TokenUsage`.
 */
export function parseUsageObject(raw: unknown): TokenUsage | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  const promptDetails = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : undefined;
  const completionDetails = isRecord(raw.completion_tokens_details)
    ? raw.completion_tokens_details
    : undefined;
  const cacheObj = isRecord(raw.cache) ? raw.cache : undefined;

  const input = readFiniteNumber(raw, [
    'inputTokens',
    'input_tokens',
    'prompt_tokens',
    'promptTokenCount',
    'input'
  ]);
  const output = readFiniteNumber(raw, [
    'outputTokens',
    'output_tokens',
    'completion_tokens',
    'candidatesTokenCount',
    'output'
  ]);
  const cacheRead =
    readFiniteNumber(raw, [
      'cacheReadTokens',
      'cache_read_input_tokens',
      'cached_input_tokens',
      'cachedContentTokenCount',
      'prompt_cache_hit_tokens'
    ]) ??
    (promptDetails ? readFiniteNumber(promptDetails, ['cached_tokens']) : undefined) ??
    (cacheObj ? readFiniteNumber(cacheObj, ['read']) : undefined);
  const cacheWrite =
    readFiniteNumber(raw, [
      'cacheWriteTokens',
      'cache_write_input_tokens',
      'cache_creation_input_tokens',
      'cacheCreationInputTokens'
    ]) ??
    (promptDetails ? readFiniteNumber(promptDetails, ['cache_creation_tokens']) : undefined) ??
    (cacheObj ? readFiniteNumber(cacheObj, ['write']) : undefined);
  const reasoning =
    readFiniteNumber(raw, [
      'reasoningTokens',
      'reasoning_output_tokens',
      'reasoning_tokens',
      'thoughtsTokenCount',
      'reasoning'
    ]) ??
    (completionDetails ? readFiniteNumber(completionDetails, ['reasoning_tokens']) : undefined);

  if (
    input === undefined &&
    output === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined &&
    reasoning === undefined
  ) {
    return undefined;
  }

  const usage: TokenUsage = {
    inputTokens: input ?? 0,
    cacheReadTokens: cacheRead ?? 0,
    cacheWriteTokens: cacheWrite ?? 0,
    outputTokens: output ?? 0
  };
  if (reasoning !== undefined) {
    usage.reasoningTokens = reasoning;
  }
  return usage;
}

export function truncatePreview(text: string, maxChars = 400): string {
  if (text.length <= maxChars) {
    return text;
  }
  const safeLimit = Math.max(16, maxChars);
  return `${text.slice(0, safeLimit - 3)}...`;
}

export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

const SENSITIVE_BRIDGE_ENV_PREFIX_RE = /^(?:FUGUE_|ELECTRON_)/i;

export interface SanitizeBridgeChildEnvOptions {
  /**
   * Strictly opt-in: preserves ONLY `ELECTRON_RUN_AS_NODE=1` when spawning the Electron/Node
   * host binary directly for a Fugue-managed JS entrypoint. All `FUGUE_*` and all other
   * `ELECTRON_*` variables remain unconditionally scrubbed (`SEC-01`).
   */
  preserveElectronRunAsNode?: boolean;
}

/**
 * Strips Fugue-internal and Electron runtime secrets (`FUGUE_*`, `ELECTRON_*`,
 * including `FUGUE_VAULT_KEY`, `FUGUE_DAEMON_TOKEN`, `ELECTRON_RUN_AS_NODE`)
 * from spawned bridge child environments (`SEC-01`) while preserving proxy and
 * standard developer environment variables.
 */
export function sanitizeBridgeChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: SanitizeBridgeChildEnvOptions = {}
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue;
    }
    if (SENSITIVE_BRIDGE_ENV_PREFIX_RE.test(key)) {
      if (
        options.preserveElectronRunAsNode === true &&
        key.toUpperCase() === 'ELECTRON_RUN_AS_NODE' &&
        value === '1'
      ) {
        sanitized.ELECTRON_RUN_AS_NODE = '1';
      }
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof Error) {
    return err.name === 'AbortError' || /abort/i.test(err.message);
  }
  return false;
}

const QUOTA_EXHAUSTED_PATTERNS: readonly RegExp[] = [
  /weekly\s+(?:usage\s+)?limit/i,
  /usage\s+limit/i,
  /insufficient_quota/i,
  /\bquota\b/i,
  /limit\s+(?:has\s+been\s+)?reached/i,
  /try\s+again\s+in\b/i,
  /out\s+of\s+(?:credits|usage|quota)/i,
  /exceeded\s+your\s+current\s+quota/i,
  /周额度|额度已用完|额度耗尽|使用上限/
];

const RATE_LIMITED_PATTERNS: readonly RegExp[] = [
  /\b429\b/,
  /rate[\s_-]?limit(?:ed|ing)?/i,
  /too\s+many\s+requests/i,
  /throttl(?:ed|ing)/i,
  /限流|请求过于频繁/
];

const UNAVAILABLE_PATTERNS: readonly RegExp[] = [
  /\bENOENT\b/,
  /\bECONNREFUSED\b/,
  /\bEHOSTUNREACH\b/,
  /command\s+not\s+found/i,
  /\bnot\s+found\b/i,
  /\bunauthorized\b/i,
  /\b401\b/,
  /not\s+logged\s+in/i,
  /authentication\s+required/i,
  /login\s+required/i,
  /service\s+unavailable/i,
  /\b503\b/,
  /不可用|未登录|未找到/
];

/**
 * Classifies an external bridge error message into a canonical failure reason
 * used by Layer 2 `AgentSessionHost` to trigger automatic native fallback.
 */
export function classifyBridgeFailureReason(message: string): BridgeFailureReason {
  if (!message || message.trim().length === 0) {
    return 'error';
  }
  if (QUOTA_EXHAUSTED_PATTERNS.some((pattern) => pattern.test(message))) {
    return 'quota_exhausted';
  }
  if (RATE_LIMITED_PATTERNS.some((pattern) => pattern.test(message))) {
    return 'rate_limited';
  }
  if (UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(message))) {
    return 'unavailable';
  }
  return 'error';
}

export function formatBridgeErrorWithFallbackTag(
  detail: string,
  reason: BridgeFailureReason
): string {
  if (reason === 'error') {
    return detail;
  }
  const tag = `[BRIDGE_FALLBACK:${reason}]`;
  if (detail.startsWith(tag)) {
    return detail;
  }
  return `${tag} ${detail}`;
}

/**
 * Generates monotonically increasing EventEnvelopes starting from `initialSeq + 1`
 * (matching Layer 2/3 `initialSeq` offset semantics) while preserving projectId,
 * agentId, optional groupId, and runId.
 */
export class BridgeEventSequencer {
  private seq: number;
  private readonly params: Pick<BridgeDispatchParams, 'projectId' | 'agentId' | 'groupId' | 'runId'>;

  constructor(params: Pick<BridgeDispatchParams, 'projectId' | 'agentId' | 'groupId' | 'runId' | 'initialSeq'>) {
    this.seq = params.initialSeq ?? 0;
    this.params = params;
  }

  next<T extends AgentEventPayload>(payload: T, timestamp?: number): EventEnvelope<T> {
    this.seq += 1;
    return createEventEnvelope({
      projectId: this.params.projectId,
      agentId: this.params.agentId,
      ...(this.params.groupId !== undefined ? { groupId: this.params.groupId } : {}),
      runId: this.params.runId,
      seq: this.seq,
      payload,
      ...(timestamp !== undefined ? { timestamp } : {})
    });
  }
}

export function createCombinedAbortSignal(
  userSignal?: AbortSignal,
  timeoutMs?: number
): CombinedAbortHandle {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onUserAbort = (): void => {
    controller.abort(userSignal?.reason ?? new Error('Aborted by caller'));
  };

  if (userSignal) {
    if (userSignal.aborted) {
      controller.abort(userSignal.reason ?? new Error('Aborted by caller'));
    } else {
      userSignal.addEventListener('abort', onUserAbort, { once: true });
    }
  }

  if (timeoutMs !== undefined && timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  }

  const cleanup = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (userSignal) {
      userSignal.removeEventListener('abort', onUserAbort);
    }
  };

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup
  };
}

/**
 * Streaming WHATWG-compliant SSE parser safe across arbitrary UTF-8 and line chunk splits.
 */
export async function* readSseEvents(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncIterable<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');

  let lineBuffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const onAbort = (): void => {
    void reader.cancel(signal?.reason).catch(() => undefined);
  };

  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    while (true) {
      if (signal?.aborted) {
        break;
      }
      const { done, value } = await reader.read();
      if (value !== undefined) {
        lineBuffer += decoder.decode(value, { stream: true });
      }
      if (done) {
        lineBuffer += decoder.decode();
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
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
    reader.releaseLock();
  }
}
