import {
  normalizeReasoningEffort,
  type BridgeRuntimeCapabilities,
  type EventEnvelope,
  type ReasoningEffortLevel,
  type TokenUsage
} from '@fugue/protocol';
import {
  addUsage,
  BridgeEventSequencer,
  createCombinedAbortSignal,
  createEmptyUsage,
  formatErrorMessage,
  isAbortError,
  isRecord,
  parseUsageObject,
  readSseEvents,
  truncatePreview
} from './bridge-utils.js';
import type {
  BridgeDispatchParams,
  BridgeFetchLike,
  BridgeFetchRequestInit,
  ExternalRuntimeBridge
} from './types.js';

export interface OpenCodeBridgeOptions {
  /** Public OpenCode HTTP/SSE/ACP server base URL (default: 'http://127.0.0.1:4096'). */
  baseUrl?: string;
  /** Optional static auth headers sent to the OpenCode server. */
  authHeaders?: Record<string, string>;
  /** Optional Bearer API key used if `authHeaders` does not already set Authorization. */
  apiKey?: string;
  /** Health check path relative to `baseUrl` (default: '/global/health'). */
  healthPath?: string;
  /** Streaming prompt endpoint path relative to `baseUrl` (default: '/session/prompt'). */
  promptPath?: string;
  /** Model label recorded in `run.started` and forwarded when set (default: 'opencode/default'). */
  modelId?: string;
  /** Alias for `modelId` for parity with `CodexBridgeOptions`. */
  model?: string;
  /** Default reasoning effort forwarded when per-run effort is unset or `'default'`. */
  reasoningEffort?: ReasoningEffortLevel;
  /** Request timeout in milliseconds for `dispatchPrompt` (default: 300_000). */
  timeoutMs?: number;
  /** Health probe timeout in milliseconds for `isAvailable` (default: 5_000). */
  healthTimeoutMs?: number;
  /** Optional injectable fetch implementation for offline tests. */
  fetchImpl?: BridgeFetchLike;
}

const DEFAULT_OPENCODE_BASE_URL = 'http://127.0.0.1:4096';
const DEFAULT_HEALTH_PATH = '/global/health';
const DEFAULT_PROMPT_PATH = '/session/prompt';
const DEFAULT_MODEL_ID = 'opencode/default';
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;

export const OPENCODE_BRIDGE_CAPABILITIES: Readonly<BridgeRuntimeCapabilities> = {
  supportsInteractiveApproval: false,
  supportsSessionHistory: true,
  supportsMidRunModelSwitch: false,
  supportsTokenUsage: true
};

function joinUrl(baseUrl: string, endpointPath: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  return `${cleanBase}${cleanPath}`;
}

function readStringField(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      return val;
    }
  }
  return undefined;
}

function normalizeArgsObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

function extractHttpErrorSummary(bodyText: string, fallback: string): string {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (isRecord(parsed)) {
      if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
        return parsed.error.message;
      }
      if (typeof parsed.message === 'string' && parsed.message.length > 0) {
        return parsed.message;
      }
      if (typeof parsed.error === 'string' && parsed.error.length > 0) {
        return parsed.error;
      }
    }
  } catch {
    // Non-JSON error body; fall back to raw trimmed text.
  }
  const trimmed = bodyText.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 300) : fallback;
}

/**
 * External runtime bridge for OpenCode Server / ACP over sanctioned public HTTP/SSE protocols.
 * Never reads third-party private credential files.
 */
export class OpenCodeBridge implements ExternalRuntimeBridge {
  readonly engineType = 'bridge:opencode' as const;
  readonly capabilities: BridgeRuntimeCapabilities = { ...OPENCODE_BRIDGE_CAPABILITIES };

  private readonly baseUrl: string;
  private readonly authHeaders: Record<string, string>;
  private readonly apiKey?: string;
  private readonly healthPath: string;
  private readonly promptPath: string;
  private readonly configuredModel?: string;
  private readonly modelId: string;
  private readonly reasoningEffort: ReasoningEffortLevel;
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly fetchImpl: BridgeFetchLike;

  constructor(options: OpenCodeBridgeOptions = {}) {
    this.baseUrl = options.baseUrl?.trim() || DEFAULT_OPENCODE_BASE_URL;
    this.authHeaders = options.authHeaders ? { ...options.authHeaders } : {};
    this.apiKey = options.apiKey;
    this.healthPath = options.healthPath?.trim() || DEFAULT_HEALTH_PATH;
    this.promptPath = options.promptPath?.trim() || DEFAULT_PROMPT_PATH;
    const rawConfiguredModel = options.modelId?.trim() || options.model?.trim();
    this.configuredModel =
      rawConfiguredModel && rawConfiguredModel !== DEFAULT_MODEL_ID
        ? rawConfiguredModel
        : undefined;
    this.modelId = this.configuredModel ?? DEFAULT_MODEL_ID;
    this.reasoningEffort = normalizeReasoningEffort(options.reasoningEffort) ?? 'default';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getConfiguredReasoningEffort(): ReasoningEffortLevel {
    return this.reasoningEffort;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.authHeaders,
      ...extra
    };
    const hasAuthorization = Object.keys(headers).some(
      (key) => key.toLowerCase() === 'authorization'
    );
    if (!hasAuthorization && this.apiKey && this.apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  async isAvailable(): Promise<boolean> {
    const url = joinUrl(this.baseUrl, this.healthPath);
    const abortHandle = createCombinedAbortSignal(undefined, this.healthTimeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: this.buildHeaders({ Accept: 'application/json' }),
        signal: abortHandle.signal
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      abortHandle.cleanup();
    }
  }

  async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
    const sequencer = new BridgeEventSequencer(params);
    const totalUsage = createEmptyUsage();
    const runStartMs = Date.now();

    const trimmedOverrideModel = params.model?.trim();
    const explicitModel =
      (trimmedOverrideModel && trimmedOverrideModel.length > 0 ? trimmedOverrideModel : undefined) ??
      this.configuredModel;
    const effectiveModelId = explicitModel ?? this.modelId;
    const requestedEffort = normalizeReasoningEffort(params.reasoningEffort);
    const effectiveEffort: ReasoningEffortLevel =
      requestedEffort !== undefined && requestedEffort !== 'default'
        ? requestedEffort
        : this.reasoningEffort;

    yield sequencer.next({
      type: 'run.started',
      modelId: effectiveModelId,
      workspaceRoot: params.workspaceRoot
    });

    if (params.signal?.aborted) {
      yield sequencer.next({
        type: 'run.finished',
        status: 'aborted',
        totalUsage: { ...totalUsage }
      });
      return;
    }

    const abortHandle = createCombinedAbortSignal(params.signal, this.timeoutMs);
    const url = joinUrl(this.baseUrl, this.promptPath);
    const headers = this.buildHeaders({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
      'x-opencode-directory': params.workspaceRoot
    });

    const permissionPayload =
      params.permissionMode === 'ask'
        ? {
            permissionMode: 'ask',
            approvalPolicy: 'read_only',
            allowMutations: false
          }
        : params.permissionMode === 'auto'
          ? {
              permissionMode: 'auto',
              approvalPolicy: 'workspace_write',
              allowMutations: true
            }
          : params.permissionMode === 'full_auto'
            ? {
                permissionMode: 'full_auto',
                approvalPolicy: 'full_auto',
                allowMutations: true
              }
            : {};

    const requestBody: Record<string, unknown> = {
      projectId: params.projectId,
      agentId: params.agentId,
      ...(params.groupId !== undefined ? { groupId: params.groupId } : {}),
      runId: params.runId,
      directory: params.workspaceRoot,
      prompt: params.prompt,
      ...(explicitModel !== undefined ? { model: explicitModel } : {}),
      ...(effectiveEffort !== 'default' ? { reasoningEffort: effectiveEffort } : {}),
      ...permissionPayload,
      stream: true
    };

    const init: BridgeFetchRequestInit = {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal: abortHandle.signal
    };

    const toolStartTimes = new Map<string, number>();
    const startedToolCalls = new Set<string>();
    const finishedToolCalls = new Set<string>();
    let currentTurn = 1;
    let turnStartMs = runStartMs;
    let firstTokenMs: number | undefined;
    let emittedTurnResponse = false;
    let sawContentDelta = false;
    let streamError: string | undefined;

    const mapEventObject = (
      rawObj: Record<string, unknown>,
      sseEventName?: string
    ): { envelopes: EventEnvelope[]; stopStream: boolean } => {
      const envelopes: EventEnvelope[] = [];
      const eventType = readStringField(rawObj, ['type', 'event']) ?? sseEventName ?? '';
      const props = isRecord(rawObj.properties) ? rawObj.properties : rawObj;

      // 1. OpenCode Server `message.part.updated` envelope shape
      if (eventType === 'message.part.updated' && isRecord(props.part)) {
        const part = props.part;
        const partType = readStringField(part, ['type']);

        if (partType === 'text' || partType === 'reasoning') {
          const delta =
            readStringField(props, ['delta']) ?? readStringField(part, ['text', 'content']) ?? '';
          if (delta.length > 0) {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now();
            }
            sawContentDelta = true;
            envelopes.push(
              sequencer.next({
                type: 'message.delta',
                turn: currentTurn,
                channel: partType === 'reasoning' ? 'thinking' : 'text',
                delta
              })
            );
          }
          return { envelopes, stopStream: false };
        }

        if (partType === 'tool') {
          const callId =
            readStringField(part, ['callID', 'callId', 'id']) ?? `opencode_tool_${startedToolCalls.size + 1}`;
          const toolName = readStringField(part, ['tool', 'name', 'toolName']) ?? 'unknown_tool';
          const state = isRecord(part.state) ? part.state : {};
          const status = readStringField(state, ['status']) ?? '';

          if (!startedToolCalls.has(callId)) {
            startedToolCalls.add(callId);
            toolStartTimes.set(callId, Date.now());
            envelopes.push(
              sequencer.next({
                type: 'tool.started',
                callId,
                toolName,
                args: normalizeArgsObject(state.input ?? part.input ?? part.args)
              })
            );
          }

          if ((status === 'completed' || status === 'error') && !finishedToolCalls.has(callId)) {
            finishedToolCalls.add(callId);
            const timeObj = isRecord(state.time) ? state.time : undefined;
            const startTs =
              timeObj && typeof timeObj.start === 'number'
                ? timeObj.start
                : (toolStartTimes.get(callId) ?? Date.now());
            const endTs =
              timeObj && typeof timeObj.end === 'number' ? timeObj.end : Date.now();
            const output =
              readStringField(state, ['output', 'error', 'content']) ??
              (status === 'error' ? 'Tool failed' : '');
            const filePath = readStringField(state, ['filePath', 'path']);
            const diffPreview = readStringField(state, ['diffPreview', 'diff']);

            envelopes.push(
              sequencer.next({
                type: 'tool.finished',
                callId,
                toolName,
                ok: status === 'completed',
                outputPreview: truncatePreview(output),
                durationMs: Math.max(0, endTs - startTs),
                ...(filePath !== undefined ? { filePath } : {}),
                ...(diffPreview !== undefined ? { diffPreview } : {})
              })
            );
          }
          return { envelopes, stopStream: false };
        }

        if (partType === 'step-finish' || partType === 'step_finish') {
          const usage = parseUsageObject(part.tokens ?? part.usage) ?? createEmptyUsage();
          addUsage(totalUsage, usage);
          const now = Date.now();
          const totalLatencyMs = Math.max(0, now - turnStartMs);
          const ttftMs =
            firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
          envelopes.push(
            sequencer.next({
              type: 'turn.llm_response',
              turn: currentTurn,
              usage,
              stopReason: readStringField(part, ['reason', 'stopReason']) ?? 'end_turn',
              ttftMs,
              totalLatencyMs
            })
          );
          emittedTurnResponse = true;
          currentTurn += 1;
          turnStartMs = now;
          firstTokenMs = undefined;
          return { envelopes, stopStream: false };
        }
      }

      // 2. Canonical / ACP text & thinking delta events
      if (
        eventType === 'message.delta' ||
        eventType === 'text_delta' ||
        eventType === 'text' ||
        eventType === 'agent_message_chunk' ||
        eventType === 'thinking_delta' ||
        eventType === 'reasoning_delta' ||
        eventType === 'agent_thought_chunk'
      ) {
        const explicitChannel = readStringField(props, ['channel']);
        const channel: 'text' | 'thinking' =
          explicitChannel === 'thinking' ||
          eventType === 'thinking_delta' ||
          eventType === 'reasoning_delta' ||
          eventType === 'agent_thought_chunk'
            ? 'thinking'
            : 'text';
        const delta =
          readStringField(props, ['delta', 'text', 'thinking', 'content']) ?? '';
        if (delta.length > 0) {
          if (firstTokenMs === undefined) {
            firstTokenMs = Date.now();
          }
          sawContentDelta = true;
          const turnNum =
            typeof props.turn === 'number' && Number.isFinite(props.turn)
              ? props.turn
              : currentTurn;
          envelopes.push(
            sequencer.next({
              type: 'message.delta',
              turn: turnNum,
              channel,
              delta
            })
          );
        }
        return { envelopes, stopStream: false };
      }

      // 3. Tool started events
      if (
        eventType === 'tool.started' ||
        eventType === 'tool_call' ||
        eventType === 'tool.call' ||
        eventType === 'tool_use'
      ) {
        const callId =
          readStringField(props, ['callId', 'callID', 'id']) ??
          `opencode_tool_${startedToolCalls.size + 1}`;
        const toolName = readStringField(props, ['toolName', 'tool', 'name']) ?? 'unknown_tool';
        if (!startedToolCalls.has(callId)) {
          startedToolCalls.add(callId);
          toolStartTimes.set(callId, Date.now());
          envelopes.push(
            sequencer.next({
              type: 'tool.started',
              callId,
              toolName,
              args: normalizeArgsObject(props.args ?? props.input ?? props.arguments)
            })
          );
        }
        return { envelopes, stopStream: false };
      }

      // 4. Tool finished events
      if (
        eventType === 'tool.finished' ||
        eventType === 'tool_result' ||
        eventType === 'tool.result'
      ) {
        const callId =
          readStringField(props, ['callId', 'callID', 'id']) ??
          `opencode_tool_${finishedToolCalls.size + 1}`;
        const toolName = readStringField(props, ['toolName', 'tool', 'name']) ?? 'unknown_tool';
        if (!finishedToolCalls.has(callId)) {
          finishedToolCalls.add(callId);
          const startedAt = toolStartTimes.get(callId) ?? Date.now();
          const durationMs =
            typeof props.durationMs === 'number' && Number.isFinite(props.durationMs)
              ? Math.max(0, props.durationMs)
              : Math.max(0, Date.now() - startedAt);
          const ok =
            typeof props.ok === 'boolean'
              ? props.ok
              : typeof props.isError === 'boolean'
                ? !props.isError
                : props.error === undefined;
          const rawOutput =
            readStringField(props, ['outputPreview', 'output', 'content', 'result', 'error']) ?? '';
          const filePath = readStringField(props, ['filePath', 'path']);
          const diffPreview = readStringField(props, ['diffPreview', 'diff']);

          envelopes.push(
            sequencer.next({
              type: 'tool.finished',
              callId,
              toolName,
              ok,
              outputPreview: truncatePreview(rawOutput),
              durationMs,
              ...(filePath !== undefined ? { filePath } : {}),
              ...(diffPreview !== undefined ? { diffPreview } : {})
            })
          );
        }
        return { envelopes, stopStream: false };
      }

      // 5. Turn LLM response / usage events
      if (
        eventType === 'turn.llm_response' ||
        eventType === 'step.finish' ||
        eventType === 'step_finish' ||
        eventType === 'usage'
      ) {
        const usage = parseUsageObject(props.usage ?? props.tokens ?? props) ?? createEmptyUsage();
        addUsage(totalUsage, usage);
        const now = Date.now();
        const totalLatencyMs =
          typeof props.totalLatencyMs === 'number' && Number.isFinite(props.totalLatencyMs)
            ? Math.max(0, props.totalLatencyMs)
            : Math.max(0, now - turnStartMs);
        const ttftMs =
          typeof props.ttftMs === 'number' && Number.isFinite(props.ttftMs)
            ? Math.max(0, props.ttftMs)
            : firstTokenMs !== undefined
              ? Math.max(0, firstTokenMs - turnStartMs)
              : totalLatencyMs;
        const turnNum =
          typeof props.turn === 'number' && Number.isFinite(props.turn) ? props.turn : currentTurn;
        const stopReason =
          readStringField(props, ['stopReason', 'stop_reason', 'finish_reason', 'reason']) ??
          'end_turn';

        envelopes.push(
          sequencer.next({
            type: 'turn.llm_response',
            turn: turnNum,
            usage,
            stopReason,
            ttftMs,
            totalLatencyMs
          })
        );
        emittedTurnResponse = true;
        currentTurn = turnNum + 1;
        turnStartMs = now;
        firstTokenMs = undefined;
        return { envelopes, stopStream: false };
      }

      // 6. Error events
      if (eventType === 'error' || eventType === 'session.error' || eventType === 'run.error') {
        const errField = props.error;
        if (isRecord(errField) && typeof errField.message === 'string') {
          streamError = errField.message;
        } else if (typeof errField === 'string' && errField.length > 0) {
          streamError = errField;
        } else {
          streamError = readStringField(props, ['message']) ?? 'OpenCode server reported an error';
        }
        return { envelopes, stopStream: true };
      }

      // 7. Explicit completion events
      if (
        eventType === 'run.finished' ||
        eventType === 'session.idle' ||
        eventType === 'done' ||
        eventType === 'completed'
      ) {
        const maybeUsage = parseUsageObject(props.usage ?? props.totalUsage ?? props.tokens);
        if (maybeUsage && !emittedTurnResponse) {
          addUsage(totalUsage, maybeUsage);
          const now = Date.now();
          const totalLatencyMs = Math.max(0, now - turnStartMs);
          const ttftMs =
            firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
          envelopes.push(
            sequencer.next({
              type: 'turn.llm_response',
              turn: currentTurn,
              usage: maybeUsage,
              stopReason: readStringField(props, ['stopReason', 'reason']) ?? 'end_turn',
              ttftMs,
              totalLatencyMs
            })
          );
          emittedTurnResponse = true;
        }
        const statusStr = readStringField(props, ['status']);
        if (statusStr === 'failed') {
          streamError = readStringField(props, ['error', 'message']) ?? 'OpenCode run failed';
        }
        return { envelopes, stopStream: true };
      }

      return { envelopes, stopStream: false };
    };

    try {
      const response = await this.fetchImpl(url, init);

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        const summary = extractHttpErrorSummary(errorBody, response.statusText || 'HTTP error');
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `OpenCode bridge HTTP ${response.status}: ${summary}`
        });
        return;
      }

      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';

      if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
        const rawText = await response.text();
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          yield sequencer.next({
            type: 'run.finished',
            status: 'failed',
            totalUsage: { ...totalUsage },
            error: 'OpenCode bridge received invalid JSON response body'
          });
          return;
        }

        if (isRecord(parsed)) {
          const thinking = readStringField(parsed, ['thinking', 'reasoning']);
          if (thinking && thinking.length > 0) {
            firstTokenMs = Date.now();
            sawContentDelta = true;
            yield sequencer.next({
              type: 'message.delta',
              turn: 1,
              channel: 'thinking',
              delta: thinking
            });
          }

          const text = readStringField(parsed, ['text', 'content', 'output', 'response']);
          if (text && text.length > 0) {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now();
            }
            sawContentDelta = true;
            yield sequencer.next({
              type: 'message.delta',
              turn: 1,
              channel: 'text',
              delta: text
            });
          }

          const usage = parseUsageObject(parsed.usage ?? parsed.tokens);
          if (usage) {
            addUsage(totalUsage, usage);
          }

          const errMsg = isRecord(parsed.error)
            ? readStringField(parsed.error, ['message'])
            : readStringField(parsed, ['error']);
          if (errMsg) {
            streamError = errMsg;
          } else if (usage || sawContentDelta) {
            const totalLatencyMs = Math.max(0, Date.now() - runStartMs);
            yield sequencer.next({
              type: 'turn.llm_response',
              turn: 1,
              usage: usage ?? createEmptyUsage(),
              stopReason: readStringField(parsed, ['stopReason', 'stop_reason']) ?? 'end_turn',
              ttftMs: firstTokenMs !== undefined ? Math.max(0, firstTokenMs - runStartMs) : totalLatencyMs,
              totalLatencyMs
            });
            emittedTurnResponse = true;
          }
        }
      } else if (response.body) {
        for await (const sseEvent of readSseEvents(response.body, abortHandle.signal)) {
          if (params.signal?.aborted) {
            yield sequencer.next({
              type: 'run.finished',
              status: 'aborted',
              totalUsage: { ...totalUsage }
            });
            return;
          }

          const trimmed = sseEvent.data.trim();
          if (trimmed.length === 0) {
            continue;
          }
          if (trimmed === '[DONE]') {
            break;
          }

          let parsed: unknown;
          try {
            parsed = JSON.parse(trimmed);
          } catch {
            // Skip malformed SSE frames resiliently without crashing the bridge stream.
            continue;
          }

          if (!isRecord(parsed)) {
            continue;
          }

          const mapped = mapEventObject(parsed, sseEvent.event);
          for (const envelope of mapped.envelopes) {
            yield envelope;
          }
          if (mapped.stopStream) {
            break;
          }
        }
      }

      if (abortHandle.didTimeout()) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `OpenCode bridge timed out after ${this.timeoutMs}ms`
        });
        return;
      }

      if (params.signal?.aborted) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      if (streamError !== undefined) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: streamError
        });
        return;
      }

      if (!emittedTurnResponse && sawContentDelta) {
        const now = Date.now();
        const totalLatencyMs = Math.max(0, now - turnStartMs);
        const ttftMs =
          firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
        const turnUsage: TokenUsage = { ...totalUsage };
        yield sequencer.next({
          type: 'turn.llm_response',
          turn: currentTurn,
          usage: turnUsage,
          stopReason: 'end_turn',
          ttftMs,
          totalLatencyMs
        });
      }

      yield sequencer.next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { ...totalUsage }
      });
    } catch (err) {
      if (abortHandle.didTimeout()) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `OpenCode bridge timed out after ${this.timeoutMs}ms`
        });
        return;
      }
      if (params.signal?.aborted || isAbortError(err)) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }
      yield sequencer.next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: `OpenCode bridge error: ${formatErrorMessage(err)}`
      });
    } finally {
      abortHandle.cleanup();
    }
  }
}
