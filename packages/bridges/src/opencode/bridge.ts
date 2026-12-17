import {
  normalizeReasoningEffort,
  type BridgeRuntimeCapabilities,
  type EventEnvelope,
  type ReasoningEffortLevel,
  type TokenUsage
} from '@fugue/protocol';
import {
  BridgeEventSequencer,
  createCombinedAbortSignal,
  createEmptyUsage,
  formatErrorMessage,
  isAbortError,
  isRecord,
  readSseEvents
} from '../bridge-utils.js';
import type {
  BridgeDispatchParams,
  BridgeFetchLike,
  BridgeFetchRequestInit,
  ExternalRuntimeBridge
} from '../types.js';
import {
  createOpenCodeStreamState,
  mapOpenCodeEventObject,
  mapOpenCodeJsonResponse
} from './event-mapper.js';
import {
  buildOpenCodePermissionPayload,
  DEFAULT_OPENCODE_BASE_URL,
  DEFAULT_OPENCODE_HEALTH_PATH,
  DEFAULT_OPENCODE_HEALTH_TIMEOUT_MS,
  DEFAULT_OPENCODE_MODEL_ID,
  DEFAULT_OPENCODE_PROMPT_PATH,
  DEFAULT_OPENCODE_TIMEOUT_MS,
  extractOpenCodeHttpErrorSummary,
  joinOpenCodeUrl,
  OPENCODE_BRIDGE_CAPABILITIES,
  type OpenCodeBridgeOptions
} from './types.js';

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
    this.healthPath = options.healthPath?.trim() || DEFAULT_OPENCODE_HEALTH_PATH;
    this.promptPath = options.promptPath?.trim() || DEFAULT_OPENCODE_PROMPT_PATH;
    const rawConfiguredModel = options.modelId?.trim() || options.model?.trim();
    this.configuredModel =
      rawConfiguredModel && rawConfiguredModel !== DEFAULT_OPENCODE_MODEL_ID
        ? rawConfiguredModel
        : undefined;
    this.modelId = this.configuredModel ?? DEFAULT_OPENCODE_MODEL_ID;
    this.reasoningEffort = normalizeReasoningEffort(options.reasoningEffort) ?? 'default';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_OPENCODE_TIMEOUT_MS;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_OPENCODE_HEALTH_TIMEOUT_MS;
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
    const url = joinOpenCodeUrl(this.baseUrl, this.healthPath);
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
    const url = joinOpenCodeUrl(this.baseUrl, this.promptPath);
    const headers = this.buildHeaders({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
      'x-opencode-directory': params.workspaceRoot
    });

    const requestBody: Record<string, unknown> = {
      projectId: params.projectId,
      agentId: params.agentId,
      ...(params.groupId !== undefined ? { groupId: params.groupId } : {}),
      runId: params.runId,
      directory: params.workspaceRoot,
      prompt: params.prompt,
      ...(explicitModel !== undefined ? { model: explicitModel } : {}),
      ...(effectiveEffort !== 'default' ? { reasoningEffort: effectiveEffort } : {}),
      ...buildOpenCodePermissionPayload(params.permissionMode),
      stream: true
    };

    const init: BridgeFetchRequestInit = {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal: abortHandle.signal
    };

    const streamState = createOpenCodeStreamState(runStartMs);

    try {
      const response = await this.fetchImpl(url, init);

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        const summary = extractOpenCodeHttpErrorSummary(
          errorBody,
          response.statusText || 'HTTP error'
        );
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
          const envelopes = mapOpenCodeJsonResponse(
            parsed,
            streamState,
            sequencer,
            totalUsage,
            runStartMs
          );
          for (const envelope of envelopes) {
            yield envelope;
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

          const mapped = mapOpenCodeEventObject(
            parsed,
            streamState,
            sequencer,
            totalUsage,
            sseEvent.event
          );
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

      if (streamState.streamError !== undefined) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: streamState.streamError
        });
        return;
      }

      if (!streamState.emittedTurnResponse && streamState.sawContentDelta) {
        const now = Date.now();
        const totalLatencyMs = Math.max(0, now - streamState.turnStartMs);
        const ttftMs =
          streamState.firstTokenMs !== undefined
            ? Math.max(0, streamState.firstTokenMs - streamState.turnStartMs)
            : totalLatencyMs;
        const turnUsage: TokenUsage = { ...totalUsage };
        yield sequencer.next({
          type: 'turn.llm_response',
          turn: streamState.currentTurn,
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
