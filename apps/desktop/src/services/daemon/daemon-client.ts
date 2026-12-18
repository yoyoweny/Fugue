import { createCloudApi, type DaemonCloudApi } from './cloud-api';
import { createKbSettingsApi, type DaemonKbSettingsApi } from './kb-settings-api';
import { createProjectApi, type DaemonProjectApi } from './project-api';
import { createProviderApi, type DaemonProviderApi } from './provider-api';
import {
  executeDaemonRpcCall,
  generateDaemonClientId,
  normalizeBaseUrl,
  type DaemonRpcTransportContext
} from './rpc-transport';
import { createSessionApi, type DaemonSessionApi } from './session-api';
import { openSseSubscription, type SseStreamTransportConfig } from './sse-stream';
import {
  DEFAULT_RPC_TIMEOUT_MS,
  DEFAULT_SSE_STALE_TIMEOUT_MS,
  type DaemonGatewayClientOptions,
  type DaemonRpcCaller,
  type EventStreamSubscription,
  type FetchFn,
  type SubscribeAllEventsOptions,
  type SubscribeEventsOptions
} from './types';
import { createWorkbenchApi, type DaemonWorkbenchApi } from './workbench-api';

export interface DaemonGatewayClient
  extends DaemonProjectApi,
    DaemonSessionApi,
    DaemonProviderApi,
    DaemonKbSettingsApi,
    DaemonWorkbenchApi,
    DaemonCloudApi {}

/**
 * Authenticated HTTP JSON-RPC 2.0 + Streaming SSE client for the local loopback Fugue daemon.
 * Never exposes tokens in query strings; always transmits `Authorization: Bearer <token>`.
 */
export class DaemonGatewayClient {
  readonly baseUrl: string;
  readonly clientId: string;
  private readonly daemonToken: string;
  private readonly fetchImpl: FetchFn;
  private readonly defaultReconnectDelayMs: number;
  private readonly defaultMaxReconnectAttempts: number;
  private readonly defaultRpcTimeoutMs: number;
  private readonly defaultSseStaleTimeoutMs: number;
  private nextRpcId = 1;

  constructor(options: DaemonGatewayClientOptions) {
    if (!options.daemonToken || options.daemonToken.trim().length === 0) {
      throw new Error('DaemonGatewayClient requires a non-empty `daemonToken`.');
    }
    this.baseUrl = normalizeBaseUrl(options);
    this.clientId = options.clientId?.trim() || generateDaemonClientId();
    this.daemonToken = options.daemonToken;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.defaultReconnectDelayMs = options.defaultReconnectDelayMs ?? 1_500;
    this.defaultMaxReconnectAttempts = options.defaultMaxReconnectAttempts ?? 5;
    this.defaultRpcTimeoutMs = options.defaultRpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.defaultSseStaleTimeoutMs = options.defaultSseStaleTimeoutMs ?? DEFAULT_SSE_STALE_TIMEOUT_MS;

    const call: DaemonRpcCaller = (method, params, signal, timeoutMs) =>
      this.call(method, params, signal, timeoutMs);

    Object.assign(
      this,
      createProjectApi(call),
      createSessionApi(call),
      createProviderApi(call),
      createKbSettingsApi(call),
      createWorkbenchApi(call, this.defaultRpcTimeoutMs),
      createCloudApi(call)
    );
  }

  private getRpcTransport(): DaemonRpcTransportContext {
    return {
      baseUrl: this.baseUrl,
      daemonToken: this.daemonToken,
      fetchImpl: this.fetchImpl,
      defaultRpcTimeoutMs: this.defaultRpcTimeoutMs,
      nextRequestId: () => this.nextRpcId++
    };
  }

  private getSseTransport(): SseStreamTransportConfig {
    return {
      baseUrl: this.baseUrl,
      clientId: this.clientId,
      daemonToken: this.daemonToken,
      fetchImpl: this.fetchImpl,
      defaultReconnectDelayMs: this.defaultReconnectDelayMs,
      defaultMaxReconnectAttempts: this.defaultMaxReconnectAttempts,
      defaultSseStaleTimeoutMs: this.defaultSseStaleTimeoutMs
    };
  }

  async call<TResult = unknown, TParams = Record<string, unknown>>(
    method: string,
    params?: TParams,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<TResult> {
    return executeDaemonRpcCall(this.getRpcTransport(), method, params, signal, timeoutMs);
  }

  /**
   * Opens a single multiplexed global SSE stream (`GET /events?scope=all&clientId=...`) covering
   * ALL projects with per-project `X-Fugue-Project-Cursors` replay so offline/reconnect drops
   * never lose durable events (`tool.approval_required`, `interaction.choice_requested`, `run.finished`).
   * Gracefully falls back to `?projectId=...` if an older daemon returns HTTP 400.
   */
  subscribeAllEvents(options: SubscribeAllEventsOptions): EventStreamSubscription {
    return openSseSubscription(this.getSseTransport(), {
      scope: 'all',
      projectId: options.fallbackProjectId,
      lastSeenSeqByProject: options.lastSeenSeqByProject,
      getProjectCursors: options.getProjectCursors,
      clientId: this.clientId,
      onEnvelope: options.onEnvelope,
      onError: options.onError,
      onStatusChange: options.onStatusChange,
      onReconnect: options.onReconnect,
      autoReconnect: options.autoReconnect,
      reconnectDelayMs: options.reconnectDelayMs,
      maxReconnectAttempts: options.maxReconnectAttempts,
      staleTimeoutMs: options.staleTimeoutMs
    });
  }

  /**
   * Opens an authenticated SSE stream against `GET /events?projectId=...&lastSeenSeq=...`
   * using streaming `fetch` (allowing custom `Authorization: Bearer` headers unavailable on native EventSource).
   * Handles partial UTF-8/line chunks across frames, `Last-Event-ID`, monotonic `seq` deduplication,
   * gapless reconnection replay, stale-stream watchdog, and explicit `reader.cancel()` + `AbortController` teardown.
   */
  subscribeEvents(options: SubscribeEventsOptions): EventStreamSubscription {
    return openSseSubscription(this.getSseTransport(), {
      scope: 'project',
      projectId: options.projectId,
      lastSeenSeq: options.lastSeenSeq,
      clientId: options.clientId,
      onEnvelope: options.onEnvelope,
      onError: options.onError,
      onStatusChange: options.onStatusChange,
      onReconnect: options.onReconnect,
      autoReconnect: options.autoReconnect,
      reconnectDelayMs: options.reconnectDelayMs,
      maxReconnectAttempts: options.maxReconnectAttempts,
      staleTimeoutMs: options.staleTimeoutMs
    });
  }
}
