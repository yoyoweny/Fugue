import type {
  AcpConfigureAgentRpcParams,
  AcpConfigureAgentRpcResult,
  AcpListAgentsRpcResult,
  AcpRemoveCustomAgentRpcParams,
  AcpRemoveCustomAgentRpcResult,
  AgentDeleteRpcParams,
  AgentDeleteRpcResult,
  AgentEngineType,
  AgentForkRpcParams,
  AgentInspectDeleteSafetyRpcParams,
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  AgentUpdateConfigRpcParams,
  BlackboardTask,
  BoardMessage,
  BridgeConfigureRpcParams,
  BridgeListStatusRpcResult,
  BridgeStatusSummary,
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudCreatePairTokenRpcResult,
  CloudGetStatusRpcResult,
  CloudLogoutRpcResult,
  CloudProxyRemoteRpcParams,
  CloudProxyRemoteRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudRevokeDeviceRpcParams,
  CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcParams,
  CloudSetHostRelayRpcResult,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcParams,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams,
  CloudVerifyEmailRpcResult,
  CollabGroup,
  CollabGroupMember,
  CollabListBoardMessagesRpcParams,
  DaemonHandshakeBeacon,
  EventEnvelope,
  ExecutionPermissionMode,
  JsonRpcRequest,
  JsonRpcResponse,
  KbCreateCollectionRpcParams,
  KbDeleteDocumentRpcParams,
  KbGetEmbeddingConfigRpcResult,
  KbHistoryRpcParams,
  KbIngestDocumentRpcParams,
  KbIngestFileRpcParams,
  KbIngestFileRpcResult,
  KbListCollectionsRpcParams,
  KbListDocumentsRpcParams,
  KbReadSectionRpcParams,
  KbSearchRpcParams,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeChunkHit,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  McpListServersRpcResult,
  McpRemoveServerRpcParams,
  McpRemoveServerRpcResult,
  McpTestServerRpcParams,
  McpTestServerRpcResult,
  McpUpsertServerRpcParams,
  McpUpsertServerRpcResult,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  ModelListConfiguredRpcResult,
  ModelListProfilesRpcResult,
  ModelProfile,
  ModelRemoveConfigRpcParams,
  ModelRemoveConfigRpcResult,
  ModelUpdateConfigRpcParams,
  ModelUpdateSweetSpotRpcParams,
  PermissionsGetPolicyRpcResult,
  PermissionsUpdatePolicyRpcParams,
  PermissionsUpdatePolicyRpcResult,
  PreferencesGetRpcResult,
  PreferencesUpdateRpcParams,
  PreferencesUpdateRpcResult,
  ProjectDeleteRpcParams,
  ProjectDeleteRpcResult,
  ProjectInspectDeleteSafetyRpcParams,
  ProjectInspectDeleteSafetyRpcResult,
  ProjectInspectGitRpcResult,
  ProjectRenameRpcParams,
  ProjectRenameRpcResult,
  ProjectWorkspace,
  ProviderClearCredentialRpcParams,
  ProviderCredentialStatus,
  ProviderFetchModelsRpcParams,
  ProviderFetchModelsRpcResult,
  ProviderListCredentialsRpcResult,
  ProviderModelConfigItem,
  ProviderSetCredentialRpcParams,
  ReasoningEffortLevel,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  SessionCompactRpcParams,
  SessionCompactRpcResult,
  SessionExtractFileAttachmentRpcParams,
  SessionExtractFileAttachmentRpcResult,
  SessionGetHistoryRpcParams,
  SessionGetHistoryRpcResult,
  SessionRewindToMessageRpcParams,
  SessionRewindToMessageRpcResult,
  SessionSearchMessagesRpcParams,
  SessionSearchMessagesRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SessionSideChatRpcParams,
  SessionSideChatRpcResult,
  SessionSubscribeRpcParams,
  SessionSubscribeRpcResult,
  SkillsDeleteRpcParams,
  SkillsDeleteRpcResult,
  SkillsGetRpcParams,
  SkillsGetRpcResult,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcParams,
  SkillsListRpcResult,
  SkillsToggleRpcParams,
  SkillsToggleRpcResult,
  SkillsUpsertRpcParams,
  SkillsUpsertRpcResult,
  SwarmGetSessionRpcParams,
  SwarmGetSessionRpcResult,
  SwarmGetWorkerMessagesRpcParams,
  SwarmGetWorkerMessagesRpcResult,
  SwarmStopAllRpcParams,
  SwarmStopAllRpcResult,
  WorkspaceGitCommitRpcParams,
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcParams,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitDiscardRpcParams,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitGenerateCommitMessageRpcParams,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceIsolationMode,
  WorktreeDeleteAction,
  WorkspaceListTreeRpcParams,
  WorkspaceListTreeRpcResult,
  WorkspaceReadFileRpcParams,
  WorkspaceReadFileRpcResult,
  WorkspaceRunCommandRpcParams,
  WorkspaceRunCommandRpcResult
} from '@fugue/protocol';
import type { EnvelopeSubscriber } from '../index';
import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc,
  type DesktopBridgeTestOptions
} from './desktop-bridge';

export type FetchFn = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface DaemonConnectionInfo {
  port: number;
  daemonToken: string;
  baseUrl: string;
}

export type ResolvedDaemonConnection =
  | {
      mode: 'live';
      connection: DaemonConnectionInfo;
      source: 'desktop-ipc' | 'env';
    }
  | {
      mode: 'error';
      reason: string;
      source: 'desktop-ipc';
    }
  | {
      mode: 'demo';
      reason: string;
    };

export interface ResolveDaemonConnectionOptions {
  /** Optional injectable Electron desktop API bridge for deterministic tests. */
  desktopBridge?: DesktopBridgeTestOptions['desktopBridge'];
  /** Optional injectable desktop IPC invoker for deterministic tests. */
  invokeDesktopIpc?: <T>(command: string) => Promise<T>;
  /** @deprecated Legacy alias for `invokeDesktopIpc`, kept for backward-compatible test stubs. */
  invokeTauri?: <T>(command: string) => Promise<T>;
  /** Optional explicit fallback URL & token (e.g., remote preview dev env). */
  envBaseUrl?: string;
  envDaemonToken?: string;
}

export interface PickWorkspaceDirectoryOptions {
  /** Optional injectable Electron desktop API bridge for deterministic tests. */
  desktopBridge?: DesktopBridgeTestOptions['desktopBridge'];
  /** Optional injectable desktop IPC invoker for deterministic tests. */
  invokeDesktopIpc?: <T>(command: string) => Promise<T>;
  /** @deprecated Legacy alias for `invokeDesktopIpc`, kept for backward-compatible test stubs. */
  invokeTauri?: <T>(command: string) => Promise<T>;
}

export class DaemonHttpError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly body?: unknown;

  constructor(status: number, message: string, errorCode?: string, body?: unknown) {
    super(message);
    this.name = 'DaemonHttpError';
    this.status = status;
    this.errorCode = errorCode;
    this.body = body;
  }
}

export class DaemonRpcError extends Error {
  readonly code: number;
  readonly method: string;
  readonly data?: unknown;

  constructor(code: number, message: string, method: string, data?: unknown) {
    super(message);
    this.name = 'DaemonRpcError';
    this.code = code;
    this.method = method;
    this.data = data;
  }
}

export const DEFAULT_RPC_TIMEOUT_MS = 30_000;
export const ABORT_RPC_TIMEOUT_MS = 3_500;
export const DEFAULT_SSE_STALE_TIMEOUT_MS = 35_000;

export interface DaemonGatewayClientOptions {
  baseUrl?: string;
  beacon?: DaemonHandshakeBeacon;
  daemonToken: string;
  /** Optional stable per-client identifier used for server-side SSE socket eviction. */
  clientId?: string;
  fetchImpl?: FetchFn;
  defaultReconnectDelayMs?: number;
  defaultMaxReconnectAttempts?: number;
  defaultRpcTimeoutMs?: number;
  defaultSseStaleTimeoutMs?: number;
}

export type EventStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export interface SubscribeEventsOptions {
  projectId: string;
  lastSeenSeq?: number;
  clientId?: string;
  onEnvelope: EnvelopeSubscriber;
  onError?: (error: Error) => void;
  onStatusChange?: (status: EventStreamStatus) => void;
  /** Invoked when a dropped SSE stream re-establishes successfully so callers can reconcile state. */
  onReconnect?: () => void;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectAttempts?: number;
  staleTimeoutMs?: number;
}

export interface SubscribeAllEventsOptions {
  lastSeenSeqByProject?: Readonly<Record<string, number>>;
  /** Live supplier for per-project sequence cursors sent in `X-Fugue-Project-Cursors` on connect/reconnect. */
  getProjectCursors?: () => Readonly<Record<string, number>>;
  /** Optional fallback projectId if connected to an older daemon without `scope=all`. */
  fallbackProjectId?: string;
  onEnvelope: EnvelopeSubscriber;
  onError?: (error: Error) => void;
  onStatusChange?: (status: EventStreamStatus) => void;
  /** Invoked when a dropped SSE stream re-establishes successfully so callers can reconcile state. */
  onReconnect?: () => void;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectAttempts?: number;
  staleTimeoutMs?: number;
}

export interface CreateAgentRpcParams {
  agentId?: string;
  projectId: string;
  displayName: string;
  engineType?: AgentEngineType;
  modelId: string;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface CreateStandaloneChatRpcParams {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface EventStreamSubscription {
  close(): void;
  getLastSeenSeq(): number;
  getProjectCursors?(): Record<string, number>;
  readonly done: Promise<void>;
}

interface ParsedSseEvent {
  id?: string;
  event?: string;
  data: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      error instanceof DOMException &&
      error.name === 'AbortError')
  );
}

function parseNonNegativeSeq(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseSseBlock(block: string): ParsedSseEvent | undefined {
  const lines = block.split('\n');
  let id: string | undefined;
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0 || line.startsWith(':')) {
      continue;
    }

    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }

    if (field === 'id') {
      id = value;
    } else if (field === 'event') {
      event = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) {
    return undefined;
  }

  return {
    id,
    event,
    data: dataLines.join('\n')
  };
}

function normalizeBaseUrl(options: DaemonGatewayClientOptions): string {
  if (options.baseUrl) {
    return options.baseUrl.replace(/\/+$/, '');
  }
  if (options.beacon) {
    return `http://127.0.0.1:${options.beacon.port}`;
  }
  throw new Error('DaemonGatewayClient requires either `baseUrl` or `beacon`.');
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function generateDaemonClientId(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) {
    return `fugue_${randomUuid.replace(/-/g, '').slice(0, 12)}`;
  }
  return `fugue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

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
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.defaultReconnectDelayMs = options.defaultReconnectDelayMs ?? 1_500;
    this.defaultMaxReconnectAttempts = options.defaultMaxReconnectAttempts ?? 5;
    this.defaultRpcTimeoutMs = options.defaultRpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.defaultSseStaleTimeoutMs = options.defaultSseStaleTimeoutMs ?? DEFAULT_SSE_STALE_TIMEOUT_MS;
  }

  async call<TResult = unknown, TParams = Record<string, unknown>>(
    method: string,
    params?: TParams,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<TResult> {
    const requestId = this.nextRpcId++;
    const payload: JsonRpcRequest<TParams> = {
      jsonrpc: '2.0',
      id: requestId,
      method,
      ...(params !== undefined ? { params } : {})
    };

    const effectiveTimeoutMs = timeoutMs ?? this.defaultRpcTimeoutMs;
    const useTimeout = Number.isFinite(effectiveTimeoutMs) && effectiveTimeoutMs > 0;
    const controller = useTimeout ? new AbortController() : undefined;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onCallerAbort = (): void => {
      controller?.abort();
    };
    if (controller) {
      if (signal?.aborted) {
        controller.abort();
      } else if (signal) {
        signal.addEventListener('abort', onCallerAbort, { once: true });
      }
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, effectiveTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${this.daemonToken}`
        },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : signal
      });
    } catch (err) {
      if (timedOut) {
        throw new Error(`Daemon RPC "${method}" timed out after ${effectiveTimeoutMs}ms.`);
      }
      throw err;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      signal?.removeEventListener('abort', onCallerAbort);
    }

    if (!response.ok) {
      throw await this.buildHttpError(response, `Daemon RPC "${method}" failed`);
    }

    const body: unknown = await response.json();
    if (!isRecord(body) || body.jsonrpc !== '2.0') {
      throw new DaemonRpcError(-32603, 'Malformed JSON-RPC 2.0 response from daemon.', method, body);
    }

    const rpcResponse = body as unknown as JsonRpcResponse<TResult>;
    if ('error' in rpcResponse) {
      throw new DaemonRpcError(
        rpcResponse.error.code,
        rpcResponse.error.message,
        method,
        rpcResponse.error.data
      );
    }

    return rpcResponse.result;
  }

  /**
   * Opens a single multiplexed global SSE stream (`GET /events?scope=all&clientId=...`) covering
   * ALL projects with per-project `X-Fugue-Project-Cursors` replay so offline/reconnect drops
   * never lose durable events (`tool.approval_required`, `interaction.choice_requested`, `run.finished`).
   * Gracefully falls back to `?projectId=...` if an older daemon returns HTTP 400.
   */
  subscribeAllEvents(options: SubscribeAllEventsOptions): EventStreamSubscription {
    return this.openSseSubscription({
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
    return this.openSseSubscription({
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

  private openSseSubscription(options: {
    scope: 'all' | 'project';
    projectId?: string;
    lastSeenSeq?: number;
    lastSeenSeqByProject?: Readonly<Record<string, number>>;
    getProjectCursors?: () => Readonly<Record<string, number>>;
    clientId?: string;
    onEnvelope: EnvelopeSubscriber;
    onError?: (error: Error) => void;
    onStatusChange?: (status: EventStreamStatus) => void;
    onReconnect?: () => void;
    autoReconnect?: boolean;
    reconnectDelayMs?: number;
    maxReconnectAttempts?: number;
    staleTimeoutMs?: number;
  }): EventStreamSubscription {
    let useGlobalScope = options.scope === 'all';
    let cursor = Math.max(0, Math.floor(options.lastSeenSeq ?? 0));
    const cursorByProject = new Map<string, number>();
    if (options.lastSeenSeqByProject) {
      for (const [projId, seq] of Object.entries(options.lastSeenSeqByProject)) {
        if (typeof seq === 'number' && Number.isFinite(seq) && seq >= 0) {
          cursorByProject.set(projId, Math.floor(seq));
        }
      }
    }
    if (options.projectId && cursor > 0) {
      cursorByProject.set(
        options.projectId,
        Math.max(cursorByProject.get(options.projectId) ?? 0, cursor)
      );
    }

    let closed = false;
    const subscriptionCloseController = new AbortController();
    let activeController: AbortController | undefined;
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    const autoReconnect = options.autoReconnect ?? true;
    const reconnectDelayMs = options.reconnectDelayMs ?? this.defaultReconnectDelayMs;
    const maxReconnectAttempts = options.maxReconnectAttempts ?? this.defaultMaxReconnectAttempts;
    const staleTimeoutMs = options.staleTimeoutMs ?? this.defaultSseStaleTimeoutMs;

    const clearStaleTimer = (): void => {
      if (staleTimer !== undefined) {
        clearTimeout(staleTimer);
        staleTimer = undefined;
      }
    };

    const cancelActiveReader = (): void => {
      const readerToCancel = activeReader;
      activeReader = undefined;
      if (readerToCancel) {
        void readerToCancel.cancel().catch(() => undefined);
      }
    };

    const close = () => {
      if (closed) {
        return;
      }
      closed = true;
      clearStaleTimer();
      // CRITICAL for macOS WKWebView (NSURLSession): explicitly cancel the active stream reader
      // BEFORE aborting fetch so WebKit immediately releases the HTTP/1.1 TCP socket slot.
      cancelActiveReader();
      subscriptionCloseController.abort();
      activeController?.abort();
      options.onStatusChange?.('closed');
    };

    const processSseChunk = (
      buffer: string,
      flushRemainder: boolean
    ): string => {
      const normalized = buffer.replace(/\r\n/g, '\n');
      const parts = normalized.split('\n\n');
      const remainder = flushRemainder ? '' : (parts.pop() ?? '');

      for (const rawBlock of parts) {
        const trimmed = rawBlock.trim();
        if (trimmed.length === 0) {
          continue;
        }
        const parsedEvent = parseSseBlock(rawBlock);
        if (!parsedEvent) {
          continue;
        }

        const headerSeq = parseNonNegativeSeq(parsedEvent.id);
        let envelope: EventEnvelope;
        try {
          envelope = JSON.parse(parsedEvent.data) as EventEnvelope;
        } catch {
          if (!useGlobalScope && headerSeq !== undefined && headerSeq > cursor) {
            cursor = headerSeq;
          }
          continue;
        }

        const envelopeSeq =
          typeof envelope.seq === 'number' && Number.isSafeInteger(envelope.seq)
            ? envelope.seq
            : headerSeq;

        if (envelopeSeq !== undefined) {
          if (useGlobalScope) {
            const projKey = envelope.projectId;
            const prevProjSeq = cursorByProject.get(projKey) ?? 0;
            if (envelopeSeq <= prevProjSeq) {
              continue;
            }
            cursorByProject.set(projKey, envelopeSeq);
            if (envelopeSeq > cursor) {
              cursor = envelopeSeq;
            }
          } else {
            if (envelopeSeq <= cursor) {
              continue;
            }
            cursor = envelopeSeq;
            cursorByProject.set(envelope.projectId, Math.max(cursorByProject.get(envelope.projectId) ?? 0, envelopeSeq));
          }
        }

        options.onEnvelope(envelope);
      }

      return remainder;
    };

    const done = (async () => {
      let hasConnectedOnce = false;
      let errorAttempts = 0;
      let eofAttempts = 0;
      const healthySessionThresholdMs = 5_000;

      while (!closed) {
        const controller = new AbortController();
        activeController = controller;
        let stalled = false;
        const isInitialConnect = !hasConnectedOnce && errorAttempts === 0 && eofAttempts === 0;
        options.onStatusChange?.(isInitialConnect ? 'connecting' : 'reconnecting');

        try {
          let url: string;
          const headers: Record<string, string> = {
            Authorization: `Bearer ${this.daemonToken}`,
            Accept: 'text/event-stream'
          };

          if (useGlobalScope) {
            url = `${this.baseUrl}/events?scope=all&clientId=${encodeURIComponent(
              options.clientId ?? this.clientId
            )}`;
            const externalCursors = options.getProjectCursors?.();
            if (externalCursors) {
              for (const [projId, seq] of Object.entries(externalCursors)) {
                if (
                  projId.trim().length > 0 &&
                  typeof seq === 'number' &&
                  Number.isSafeInteger(seq) &&
                  seq >= 0
                ) {
                  const prev = cursorByProject.get(projId) ?? 0;
                  if (seq > prev) {
                    cursorByProject.set(projId, seq);
                  }
                }
              }
            }
            const cursorPayload: Record<string, number> = {};
            for (const [projId, seq] of cursorByProject.entries()) {
              if (projId.trim().length > 0 && Number.isSafeInteger(seq) && seq >= 0) {
                cursorPayload[projId] = seq;
              }
            }
            if (Object.keys(cursorPayload).length > 0) {
              headers['X-Fugue-Project-Cursors'] = JSON.stringify(cursorPayload);
            }
          } else {
            const targetProjectId = options.projectId ?? '';
            const projectCursor = Math.max(cursor, cursorByProject.get(targetProjectId) ?? 0);
            cursor = projectCursor;
            const clientSuffix = options.clientId
              ? `&clientId=${encodeURIComponent(options.clientId)}`
              : '';
            url = `${this.baseUrl}/events?projectId=${encodeURIComponent(
              targetProjectId
            )}&lastSeenSeq=${projectCursor}${clientSuffix}`;
            if (projectCursor > 0) {
              headers['Last-Event-ID'] = String(projectCursor);
            }
          }

          const response = await this.fetchImpl(url, {
            method: 'GET',
            headers,
            signal: controller.signal
          });

          if (!response.ok) {
            // Graceful backward-compat fallback if an older daemon does not support `scope=all`.
            if (useGlobalScope && response.status === 400 && options.projectId) {
              useGlobalScope = false;
              continue;
            }

            const streamDesc = useGlobalScope
              ? 'global stream'
              : `project "${options.projectId ?? ''}"`;
            const httpErr = await this.buildHttpError(
              response,
              `Daemon SSE subscription failed for ${streamDesc}`
            );
            options.onStatusChange?.('error');
            options.onError?.(httpErr);
            // Non-retryable auth/client errors stop immediately.
            if (
              httpErr.status === 400 ||
              httpErr.status === 401 ||
              httpErr.status === 403 ||
              httpErr.status === 404
            ) {
              closed = true;
              return;
            }
            throw httpErr;
          }

          if (!response.body) {
            throw new Error('Daemon SSE response did not include a readable body stream.');
          }

          const isReconnect = hasConnectedOnce;
          hasConnectedOnce = true;
          errorAttempts = 0;
          const connectedAt = Date.now();
          options.onStatusChange?.('connected');
          if (isReconnect) {
            options.onReconnect?.();
          }

          const reader = response.body.getReader();
          activeReader = reader;
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          let streamFinishedNormally = false;

          const armStaleWatchdog = (): void => {
            clearStaleTimer();
            if (!Number.isFinite(staleTimeoutMs) || staleTimeoutMs <= 0 || closed) {
              return;
            }
            staleTimer = setTimeout(() => {
              staleTimer = undefined;
              if (closed) {
                return;
              }
              stalled = true;
              cancelActiveReader();
              controller.abort();
            }, staleTimeoutMs);
            (staleTimer as { unref?: () => void }).unref?.();
          };

          try {
            while (!closed) {
              armStaleWatchdog();
              const { value, done: streamDone } = await reader.read();
              clearStaleTimer();
              if (streamDone) {
                streamFinishedNormally = true;
                break;
              }
              if (value && value.byteLength > 0) {
                buffer += decoder.decode(value, { stream: true });
                buffer = processSseChunk(buffer, false);
              }
            }
          } finally {
            clearStaleTimer();
            if (activeReader === reader) {
              activeReader = undefined;
            }
            if (!streamFinishedNormally) {
              await reader.cancel().catch(() => undefined);
            }
            try {
              reader.releaseLock();
            } catch {
              // Reader may already be released after cancel/abort.
            }
          }

          // Flush final decoder bytes and any complete trailing SSE frame.
          buffer += decoder.decode();
          if (buffer.trim().length > 0) {
            processSseChunk(buffer, true);
          }

          if (closed || !autoReconnect) {
            if (!closed) {
              closed = true;
              options.onStatusChange?.('closed');
            }
            return;
          }

          if (stalled || Date.now() - connectedAt >= healthySessionThresholdMs) {
            eofAttempts = 0;
          }
          eofAttempts += 1;
          if (eofAttempts > maxReconnectAttempts) {
            closed = true;
            options.onStatusChange?.('error');
            const streamDesc = useGlobalScope
              ? 'global stream'
              : `project "${options.projectId ?? ''}"`;
            options.onError?.(
              new Error(
                `Daemon SSE stream for ${streamDesc} closed unexpectedly after ${maxReconnectAttempts} reconnect attempt(s).`
              )
            );
            return;
          }

          await sleepAbortable(reconnectDelayMs, subscriptionCloseController.signal);
        } catch (err) {
          if (closed) {
            return;
          }
          if (stalled && autoReconnect) {
            // Watchdog triggered on a silent stall: reconnect cleanly without counting as fatal abort.
            errorAttempts = 0;
            await sleepAbortable(Math.min(reconnectDelayMs, 500), subscriptionCloseController.signal);
            continue;
          }
          if (isAbortError(err)) {
            return;
          }
          const error = err instanceof Error ? err : new Error(String(err));
          options.onError?.(error);

          if (!autoReconnect) {
            closed = true;
            options.onStatusChange?.('error');
            return;
          }

          errorAttempts += 1;
          if (errorAttempts > maxReconnectAttempts) {
            closed = true;
            options.onStatusChange?.('error');
            return;
          }

          await sleepAbortable(reconnectDelayMs, subscriptionCloseController.signal);
        }
      }
    })();

    return {
      close,
      getLastSeenSeq: () => cursor,
      getProjectCursors: () => Object.fromEntries(cursorByProject.entries()),
      done
    };
  }

  // ---------------------------------------------------------------------------
  // Typed JSON-RPC 2.0 Convenience Methods
  // ---------------------------------------------------------------------------

  ping(signal?: AbortSignal): Promise<{ ok: boolean; status: 'ready'; timestamp: number }> {
    return this.call('gateway.ping', undefined, signal, 5_000);
  }

  listProjects(signal?: AbortSignal): Promise<ProjectWorkspace[]> {
    return this.call('project.list', undefined, signal);
  }

  registerProject(name: string, workspaceRoot: string, signal?: AbortSignal): Promise<ProjectWorkspace> {
    return this.call('project.register', { name, workspaceRoot }, signal);
  }

  inspectProjectGit(projectId: string, signal?: AbortSignal): Promise<ProjectInspectGitRpcResult> {
    return this.call('project.inspectGit', { projectId }, signal, 10_000);
  }

  renameProject(
    params: ProjectRenameRpcParams,
    signal?: AbortSignal
  ): Promise<ProjectRenameRpcResult> {
    return this.call('project.rename', params, signal);
  }

  deleteProject(
    params: ProjectDeleteRpcParams,
    signal?: AbortSignal
  ): Promise<ProjectDeleteRpcResult> {
    return this.call('project.delete', params, signal);
  }

  inspectDeleteProjectSafety(
    projectIdOrParams: string | ProjectInspectDeleteSafetyRpcParams,
    signal?: AbortSignal
  ): Promise<ProjectInspectDeleteSafetyRpcResult> {
    const params: ProjectInspectDeleteSafetyRpcParams =
      typeof projectIdOrParams === 'string'
        ? { projectId: projectIdOrParams }
        : projectIdOrParams;
    return this.call('project.inspectDeleteSafety', params, signal, 10_000);
  }

  listAgents(projectId: string, signal?: AbortSignal): Promise<AgentInstanceSummary[]> {
    return this.call('agent.list', { projectId }, signal);
  }

  createAgent(
    params: CreateAgentRpcParams,
    signal?: AbortSignal
  ): Promise<AgentInstanceSummary> {
    return this.call('agent.create', params, signal);
  }

  async updateAgentConfig(
    params: AgentUpdateConfigRpcParams,
    signal?: AbortSignal
  ): Promise<AgentInstanceSummary> {
    return this.call('agent.updateConfig', params, signal);
  }

  inspectDeleteAgentSafety(
    agentIdOrParams: string | AgentInspectDeleteSafetyRpcParams,
    signal?: AbortSignal
  ): Promise<AgentInspectDeleteSafetyRpcResult> {
    const params: AgentInspectDeleteSafetyRpcParams =
      typeof agentIdOrParams === 'string' ? { agentId: agentIdOrParams } : agentIdOrParams;
    return this.call('agent.inspectDeleteSafety', params, signal, 10_000);
  }

  async deleteAgent(
    agentIdOrParams: string | AgentDeleteRpcParams,
    worktreeActionOrSignal?: WorktreeDeleteAction | AbortSignal,
    signal?: AbortSignal
  ): Promise<AgentDeleteRpcResult> {
    let params: AgentDeleteRpcParams;
    let effectiveSignal = signal;
    if (typeof agentIdOrParams === 'string') {
      if (typeof worktreeActionOrSignal === 'string') {
        params = { agentId: agentIdOrParams, worktreeAction: worktreeActionOrSignal };
      } else {
        params = { agentId: agentIdOrParams };
        effectiveSignal = worktreeActionOrSignal;
      }
    } else {
      params = agentIdOrParams;
      if (worktreeActionOrSignal && typeof worktreeActionOrSignal !== 'string') {
        effectiveSignal = worktreeActionOrSignal;
      }
    }
    return this.call('agent.delete', params, effectiveSignal);
  }

  async forkAgent(
    params: AgentForkRpcParams,
    signal?: AbortSignal
  ): Promise<AgentInstanceSummary> {
    return this.call('agent.fork', params, signal);
  }

  async createStandaloneChat(
    params?: CreateStandaloneChatRpcParams,
    signal?: AbortSignal
  ): Promise<AgentInstanceSummary> {
    return this.call('chat.createStandalone', params ?? {}, signal);
  }

  listProviderCredentials(signal?: AbortSignal): Promise<ProviderListCredentialsRpcResult> {
    return this.call('provider.listCredentials', undefined, signal);
  }

  setProviderCredential(
    params: ProviderSetCredentialRpcParams,
    signal?: AbortSignal
  ): Promise<ProviderCredentialStatus> {
    return this.call('provider.setCredential', params, signal);
  }

  clearProviderCredential(
    params: ProviderClearCredentialRpcParams,
    signal?: AbortSignal
  ): Promise<{ ok: boolean }> {
    return this.call('provider.clearCredential', params, signal);
  }

  async fetchProviderModels(
    params: ProviderFetchModelsRpcParams,
    signal?: AbortSignal
  ): Promise<ProviderFetchModelsRpcResult> {
    return this.call('provider.fetchModels', params, signal);
  }

  listBridgeStatus(signal?: AbortSignal): Promise<BridgeListStatusRpcResult> {
    return this.call('bridge.listStatus', undefined, signal);
  }

  async configureBridge(
    params: BridgeConfigureRpcParams,
    signal?: AbortSignal
  ): Promise<BridgeStatusSummary> {
    return this.call('bridge.configure', params, signal);
  }

  getPermissionPolicy(signal?: AbortSignal): Promise<PermissionsGetPolicyRpcResult> {
    return this.call('permissions.getPolicy', undefined, signal);
  }

  updatePermissionPolicy(
    params: PermissionsUpdatePolicyRpcParams,
    signal?: AbortSignal
  ): Promise<PermissionsUpdatePolicyRpcResult> {
    return this.call('permissions.updatePolicy', params, signal);
  }

  listCollabGroups(
    projectId: string,
    status?: 'active' | 'archived',
    signal?: AbortSignal
  ): Promise<CollabGroup[]> {
    return this.call('collab.listGroups', { projectId, ...(status ? { status } : {}) }, signal);
  }

  listCollabMembers(groupId: string, signal?: AbortSignal): Promise<CollabGroupMember[]> {
    return this.call('collab.listMembers', { groupId }, signal);
  }

  listGroupTasks(groupId: string, signal?: AbortSignal): Promise<BlackboardTask[]> {
    return this.call('collab.listTasks', { groupId }, signal);
  }

  listBoardMessages(
    params: CollabListBoardMessagesRpcParams,
    signal?: AbortSignal
  ): Promise<BoardMessage[]> {
    return this.call('collab.listBoardMessages', params, signal);
  }

  postBoardMessage(
    params: {
      groupId: string;
      authorAgentId?: string;
      mentions?: string[];
      relatedTaskId?: string;
      content: string;
    },
    signal?: AbortSignal
  ): Promise<{ message: BoardMessage; mentionedAgentIds: string[] }> {
    return this.call('collab.postBoard', params, signal);
  }

  subscribeReplay(
    params: SessionSubscribeRpcParams,
    signal?: AbortSignal
  ): Promise<SessionSubscribeRpcResult> {
    return this.call('session.subscribe', params, signal);
  }

  getSessionHistory(
    params: SessionGetHistoryRpcParams,
    signal?: AbortSignal
  ): Promise<SessionGetHistoryRpcResult> {
    return this.call('session.getHistory', params, signal);
  }

  sendSessionPrompt(
    params: SessionSendRpcParams,
    signal?: AbortSignal
  ): Promise<SessionSendRpcResult> {
    return this.call('session.send', params, signal);
  }

  sendPrompt(params: SessionSendRpcParams, signal?: AbortSignal): Promise<SessionSendRpcResult> {
    return this.sendSessionPrompt(params, signal);
  }

  approveTool(
    params: SessionApproveToolRpcParams,
    signal?: AbortSignal
  ): Promise<SessionApproveToolRpcResult> {
    return this.call('session.approveTool', params, signal);
  }

  abortSession(params: SessionAbortRpcParams, signal?: AbortSignal): Promise<SessionAbortRpcResult> {
    return this.call('session.abort', params, signal, ABORT_RPC_TIMEOUT_MS);
  }

  rewindToMessage(
    params: SessionRewindToMessageRpcParams,
    signal?: AbortSignal
  ): Promise<SessionRewindToMessageRpcResult> {
    return this.call('session.rewindToMessage', params, signal);
  }

  listModelProfiles(signal?: AbortSignal): Promise<ModelListProfilesRpcResult> {
    return this.call('model.listProfiles', undefined, signal);
  }

  async listConfiguredModels(signal?: AbortSignal): Promise<ModelListConfiguredRpcResult> {
    return this.call('model.listConfigured', undefined, signal);
  }

  async updateModelConfig(
    params: ModelUpdateConfigRpcParams,
    signal?: AbortSignal
  ): Promise<ProviderModelConfigItem> {
    return this.call('model.updateConfig', params, signal);
  }

  async removeModelConfig(
    params: ModelRemoveConfigRpcParams,
    signal?: AbortSignal
  ): Promise<ModelRemoveConfigRpcResult> {
    return this.call('model.removeConfig', params, signal);
  }

  updateModelSweetSpot(
    params: ModelUpdateSweetSpotRpcParams,
    signal?: AbortSignal
  ): Promise<ModelProfile> {
    return this.call('model.updateSweetSpot', params, signal);
  }

  listKbCollections(
    params?: KbListCollectionsRpcParams,
    signal?: AbortSignal
  ): Promise<KnowledgeCollection[]> {
    return this.call('kb.listCollections', params, signal);
  }

  createKbCollection(
    params: KbCreateCollectionRpcParams,
    signal?: AbortSignal
  ): Promise<KnowledgeCollection> {
    return this.call('kb.createCollection', params, signal);
  }

  deleteKbCollection(
    params: { collectionId: string },
    signal?: AbortSignal
  ): Promise<{ ok: boolean; collectionId: string; deleted: boolean }> {
    return this.call('kb.deleteCollection', params, signal);
  }

  listKbDocuments(
    params: KbListDocumentsRpcParams,
    signal?: AbortSignal
  ): Promise<KnowledgeDocumentMeta[]> {
    return this.call('kb.listDocuments', params, signal);
  }

  async ingestKbDocument(
    params: KbIngestDocumentRpcParams,
    signal?: AbortSignal
  ): Promise<KnowledgeDocumentMeta> {
    const res = await this.call<
      KnowledgeDocumentMeta | { doc: KnowledgeDocumentMeta },
      KbIngestDocumentRpcParams
    >('kb.ingestDocument', params, signal);
    if (res && typeof res === 'object' && 'doc' in res && res.doc) {
      return res.doc;
    }
    return res as KnowledgeDocumentMeta;
  }

  ingestKbFile(
    params: KbIngestFileRpcParams,
    signal?: AbortSignal
  ): Promise<KbIngestFileRpcResult> {
    return this.call<KbIngestFileRpcResult, KbIngestFileRpcParams>('kb.ingestFile', params, signal);
  }

  getKbEmbeddingConfig(signal?: AbortSignal): Promise<KbGetEmbeddingConfigRpcResult> {
    return this.call<KbGetEmbeddingConfigRpcResult, Record<string, never>>(
      'kb.getEmbeddingConfig',
      {},
      signal
    );
  }

  updateKbEmbeddingConfig(
    params: KbUpdateEmbeddingConfigRpcParams,
    signal?: AbortSignal
  ): Promise<KbUpdateEmbeddingConfigRpcResult> {
    return this.call<KbUpdateEmbeddingConfigRpcResult, KbUpdateEmbeddingConfigRpcParams>(
      'kb.updateEmbeddingConfig',
      params,
      signal
    );
  }

  deleteKbDocument(
    params: KbDeleteDocumentRpcParams,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; docId?: string; deleted?: boolean }> {
    return this.call('kb.deleteDocument', params, signal);
  }

  searchKb(params: KbSearchRpcParams, signal?: AbortSignal): Promise<KnowledgeChunkHit[]> {
    return this.call('kb.search', params, signal);
  }

  getKbHistory(
    params: KbHistoryRpcParams,
    signal?: AbortSignal
  ): Promise<KnowledgeDocumentMeta[]> {
    return this.call('kb.history', params, signal);
  }

  readKbSection(
    params: KbReadSectionRpcParams,
    signal?: AbortSignal
  ): Promise<{ docId: string; sectionId: string; sectionPath: string; content: string } | null> {
    return this.call('kb.readSection', params, signal);
  }

  getGeneralPreferences(signal?: AbortSignal): Promise<PreferencesGetRpcResult> {
    return this.call('preferences.get', undefined, signal);
  }

  updateGeneralPreferences(
    params: PreferencesUpdateRpcParams,
    signal?: AbortSignal
  ): Promise<PreferencesUpdateRpcResult> {
    return this.call('preferences.update', params, signal);
  }

  listMcpServers(signal?: AbortSignal): Promise<McpListServersRpcResult> {
    return this.call('mcp.listServers', undefined, signal);
  }

  upsertMcpServer(
    params: McpUpsertServerRpcParams,
    signal?: AbortSignal
  ): Promise<McpUpsertServerRpcResult> {
    return this.call('mcp.upsertServer', params, signal);
  }

  removeMcpServer(
    params: McpRemoveServerRpcParams,
    signal?: AbortSignal
  ): Promise<McpRemoveServerRpcResult> {
    return this.call('mcp.removeServer', params, signal);
  }

  testMcpServer(
    params: McpTestServerRpcParams,
    signal?: AbortSignal
  ): Promise<McpTestServerRpcResult> {
    return this.call('mcp.testServer', params, signal);
  }

  listWorkspaceTree(
    params: WorkspaceListTreeRpcParams,
    signal?: AbortSignal
  ): Promise<WorkspaceListTreeRpcResult> {
    return this.call('workspace.listTree', params, signal);
  }

  readWorkspaceFile(
    params: WorkspaceReadFileRpcParams,
    signal?: AbortSignal
  ): Promise<WorkspaceReadFileRpcResult> {
    return this.call('workspace.readFile', params, signal);
  }

  getWorkspaceGitDiff(
    params: WorkspaceGitDiffRpcParams,
    signal?: AbortSignal
  ): Promise<WorkspaceGitDiffRpcResult> {
    return this.call('workspace.gitDiff', params, signal);
  }

  runWorkspaceCommand(
    params: WorkspaceRunCommandRpcParams,
    signal?: AbortSignal
  ): Promise<WorkspaceRunCommandRpcResult> {
    const cmdTimeout = Math.max(
      this.defaultRpcTimeoutMs,
      (params.timeoutMs ?? this.defaultRpcTimeoutMs) + 5_000
    );
    return this.call('workspace.runCommand', params, signal, cmdTimeout);
  }

  runSideChat(
    params: SessionSideChatRpcParams,
    signal?: AbortSignal
  ): Promise<SessionSideChatRpcResult> {
    return this.call('session.sideChat', params, signal, 120_000);
  }

  answerUserChoice(
    params: SessionAnswerChoiceRpcParams,
    signal?: AbortSignal
  ): Promise<SessionAnswerChoiceRpcResult> {
    return this.call('session.answerChoice', params, signal);
  }

  getSwarmSession(
    params: SwarmGetSessionRpcParams,
    signal?: AbortSignal
  ): Promise<SwarmGetSessionRpcResult> {
    return this.call('swarm.getSession', params, signal);
  }

  stopSwarm(
    params: SwarmStopAllRpcParams,
    signal?: AbortSignal
  ): Promise<SwarmStopAllRpcResult> {
    return this.call('swarm.stopAll', params, signal);
  }

  getSwarmWorkerMessages(
    params: SwarmGetWorkerMessagesRpcParams,
    signal?: AbortSignal
  ): Promise<SwarmGetWorkerMessagesRpcResult> {
    return this.call('swarm.getWorkerMessages', params, signal);
  }

  compactSession(
    params: SessionCompactRpcParams,
    signal?: AbortSignal
  ): Promise<SessionCompactRpcResult> {
    return this.call('session.compact', params, signal, 90_000);
  }

  searchSessionMessages(
    params: SessionSearchMessagesRpcParams,
    signal?: AbortSignal
  ): Promise<SessionSearchMessagesRpcResult> {
    return this.call('session.searchMessages', params, signal);
  }

  extractFileAttachment(
    params: SessionExtractFileAttachmentRpcParams,
    signal?: AbortSignal
  ): Promise<SessionExtractFileAttachmentRpcResult> {
    return this.call('session.extractFileAttachment', params, signal, 60_000);
  }

  gitDiscardWorkspace(
    params: WorkspaceGitDiscardRpcParams,
    signal?: AbortSignal
  ): Promise<WorkspaceGitDiscardRpcResult> {
    return this.call('workspace.gitDiscard', params, signal);
  }

  gitCommitWorkspace(
    params: WorkspaceGitCommitRpcParams,
    signal?: AbortSignal
  ): Promise<WorkspaceGitCommitRpcResult> {
    return this.call('workspace.gitCommit', params, signal);
  }

  gitGenerateCommitMessage(
    params: WorkspaceGitGenerateCommitMessageRpcParams,
    signal?: AbortSignal
  ): Promise<WorkspaceGitGenerateCommitMessageRpcResult> {
    return this.call('workspace.gitGenerateCommitMessage', params, signal, 60_000);
  }

  listSkills(
    params: SkillsListRpcParams = {},
    signal?: AbortSignal
  ): Promise<SkillsListRpcResult> {
    return this.call('skills.list', params, signal);
  }

  getSkill(
    params: SkillsGetRpcParams,
    signal?: AbortSignal
  ): Promise<SkillsGetRpcResult> {
    return this.call('skills.get', params, signal);
  }

  upsertSkill(
    params: SkillsUpsertRpcParams,
    signal?: AbortSignal
  ): Promise<SkillsUpsertRpcResult> {
    return this.call('skills.upsert', params, signal);
  }

  toggleSkill(
    params: SkillsToggleRpcParams,
    signal?: AbortSignal
  ): Promise<SkillsToggleRpcResult> {
    return this.call('skills.toggle', params, signal);
  }

  deleteSkill(
    params: SkillsDeleteRpcParams,
    signal?: AbortSignal
  ): Promise<SkillsDeleteRpcResult> {
    return this.call('skills.delete', params, signal);
  }

  importExternalSkills(
    params: SkillsImportExternalRpcParams = {},
    signal?: AbortSignal
  ): Promise<SkillsImportExternalRpcResult> {
    return this.call('skills.importExternal', params, signal, 60_000);
  }

  updateMemory(
    params: MemoryUpdateRpcParams,
    signal?: AbortSignal
  ): Promise<MemoryUpdateRpcResult> {
    return this.call('memory.update', params, signal);
  }

  listAcpAgents(signal?: AbortSignal): Promise<AcpListAgentsRpcResult> {
    return this.call('acp.listAgents', undefined, signal);
  }

  configureAcpAgent(
    params: AcpConfigureAgentRpcParams,
    signal?: AbortSignal
  ): Promise<AcpConfigureAgentRpcResult> {
    return this.call('acp.configureAgent', params, signal, 45_000);
  }

  removeCustomAcpAgent(
    params: AcpRemoveCustomAgentRpcParams,
    signal?: AbortSignal
  ): Promise<AcpRemoveCustomAgentRpcResult> {
    return this.call('acp.removeCustomAgent', params, signal);
  }

  getCloudStatus(signal?: AbortSignal): Promise<CloudGetStatusRpcResult> {
    return this.call('cloud.getStatus', undefined, signal);
  }

  requestCloudEmailCode(
    params: CloudRequestEmailCodeRpcParams,
    signal?: AbortSignal
  ): Promise<CloudRequestEmailCodeRpcResult> {
    return this.call('cloud.requestEmailCode', params, signal);
  }

  verifyCloudEmail(
    params: CloudVerifyEmailRpcParams,
    signal?: AbortSignal
  ): Promise<CloudVerifyEmailRpcResult> {
    return this.call('cloud.verifyEmail', params, signal);
  }

  startCloudOAuth(
    params: CloudStartOAuthRpcParams,
    signal?: AbortSignal
  ): Promise<CloudStartOAuthRpcResult> {
    return this.call('cloud.startOAuth', params, signal);
  }

  completeCloudOAuth(
    params: CloudCompleteOAuthRpcParams,
    signal?: AbortSignal
  ): Promise<CloudCompleteOAuthRpcResult> {
    return this.call('cloud.completeOAuth', params, signal);
  }

  logoutCloud(signal?: AbortSignal): Promise<CloudLogoutRpcResult> {
    return this.call('cloud.logout', undefined, signal);
  }

  unlockCloudSync(
    params: CloudUnlockSyncRpcParams,
    signal?: AbortSignal
  ): Promise<CloudUnlockSyncRpcResult> {
    return this.call('cloud.unlockSync', params, signal, 45_000);
  }

  syncCloudNow(signal?: AbortSignal): Promise<CloudSyncNowRpcResult> {
    return this.call('cloud.syncNow', undefined, signal, 45_000);
  }

  setCloudHostRelay(
    params: CloudSetHostRelayRpcParams,
    signal?: AbortSignal
  ): Promise<CloudSetHostRelayRpcResult> {
    return this.call('cloud.setHostRelay', params, signal);
  }

  revokeCloudDevice(
    params: CloudRevokeDeviceRpcParams,
    signal?: AbortSignal
  ): Promise<CloudRevokeDeviceRpcResult> {
    return this.call('cloud.revokeDevice', params, signal);
  }

  createCloudPairToken(signal?: AbortSignal): Promise<CloudCreatePairTokenRpcResult> {
    return this.call('cloud.createPairToken', undefined, signal);
  }

  proxyRemoteRpc(
    params: CloudProxyRemoteRpcParams,
    signal?: AbortSignal
  ): Promise<CloudProxyRemoteRpcResult> {
    return this.call('cloud.proxyRemoteRpc', params, signal, 60_000);
  }

  private async buildHttpError(response: Response, fallbackPrefix: string): Promise<DaemonHttpError> {
    let parsedBody: unknown;
    let errorCode: string | undefined;
    let detailMessage: string | undefined;

    try {
      const text = await response.text();
      if (text.trim().length > 0) {
        try {
          parsedBody = JSON.parse(text);
          if (isRecord(parsedBody)) {
            if (typeof parsedBody.error === 'string') {
              errorCode = parsedBody.error;
            }
            if (typeof parsedBody.message === 'string') {
              detailMessage = parsedBody.message;
            }
          }
        } catch {
          parsedBody = text;
          detailMessage = text;
        }
      }
    } catch {
      // Ignore secondary body read failures.
    }

    const message = detailMessage
      ? `${fallbackPrefix} (HTTP ${response.status}): ${detailMessage}`
      : `${fallbackPrefix} (HTTP ${response.status} ${response.statusText || 'Error'})`;

    return new DaemonHttpError(response.status, message, errorCode, parsedBody);
  }
}

/**
 * Resolves the active local daemon connection:
 * 1. Inside the desktop shell (Electron preload `window.fugueDesktop` or legacy test IPC stub),
 *    queries daemon connection details and surfaces an explicit `'error'` state on failure
 *    (never silently falling back to Demo Mode).
 * 2. In browser preview, honors explicit env configuration if provided.
 * 3. Otherwise falls back cleanly to Interactive Demo Mode without throwing.
 */
export async function resolveDaemonConnection(
  options: ResolveDaemonConnectionOptions = {}
): Promise<ResolvedDaemonConnection> {
  const bridge = getDesktopBridge(options);
  const ipcInvoker = options.invokeDesktopIpc ?? options.invokeTauri;
  if (bridge || ipcInvoker || hasLegacyTestIpcBridge()) {
    try {
      const info = bridge
        ? await bridge.getDaemonConnection()
        : ipcInvoker
          ? await ipcInvoker<DaemonConnectionInfo>('get_daemon_connection')
          : await invokeLegacyTestIpc<DaemonConnectionInfo>('get_daemon_connection');
      if (info && info.port > 0 && info.daemonToken && info.baseUrl) {
        return {
          mode: 'live',
          connection: info,
          source: 'desktop-ipc'
        };
      }
      return {
        mode: 'error',
        source: 'desktop-ipc',
        reason: 'Desktop daemon handshake returned incomplete connection details.'
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        mode: 'error',
        source: 'desktop-ipc',
        reason: detail || 'Local Fugue daemon sidecar failed to start.'
      };
    }
  }

  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const baseUrl = options.envBaseUrl ?? metaEnv?.VITE_DAEMON_URL;
  const daemonToken = options.envDaemonToken ?? metaEnv?.VITE_DAEMON_TOKEN;

  if (baseUrl && daemonToken) {
    try {
      const parsed = new URL(baseUrl);
      const port = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80;
      return {
        mode: 'live',
        connection: {
          port: Number.isFinite(port) ? port : 0,
          daemonToken,
          baseUrl: baseUrl.replace(/\/+$/, '')
        },
        source: 'env'
      };
    } catch {
      return {
        mode: 'demo',
        reason: 'Invalid VITE_DAEMON_URL format; falling back to Interactive Demo Mode.'
      };
    }
  }

  return {
    mode: 'demo',
    reason: 'Running in browser preview without desktop IPC; Interactive Demo Mode enabled.'
  };
}

/**
 * Restarts the managed local Fugue daemon sidecar via Electron preload IPC (or legacy test stub)
 * and returns the refreshed live connection info or an explicit error state.
 */
export async function restartDaemonConnection(
  options: ResolveDaemonConnectionOptions = {}
): Promise<ResolvedDaemonConnection> {
  const bridge = getDesktopBridge(options);
  const ipcInvoker = options.invokeDesktopIpc ?? options.invokeTauri;
  if (!bridge && !ipcInvoker && !hasLegacyTestIpcBridge()) {
    return resolveDaemonConnection(options);
  }

  try {
    const info = bridge
      ? await bridge.restartDaemon()
      : ipcInvoker
        ? await ipcInvoker<DaemonConnectionInfo>('restart_daemon')
        : await invokeLegacyTestIpc<DaemonConnectionInfo>('restart_daemon');
    if (info && info.port > 0 && info.daemonToken && info.baseUrl) {
      return {
        mode: 'live',
        connection: info,
        source: 'desktop-ipc'
      };
    }
    return {
      mode: 'error',
      source: 'desktop-ipc',
      reason: 'Daemon restart returned incomplete connection details.'
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      mode: 'error',
      source: 'desktop-ipc',
      reason: detail || 'Failed to restart local Fugue daemon.'
    };
  }
}

/**
 * Opens the native macOS/Windows/Linux folder picker via Electron preload IPC (or legacy test stub).
 * Returns the selected absolute directory path, or `null` if cancelled or running outside desktop shell.
 */
export async function pickWorkspaceDirectory(
  options: PickWorkspaceDirectoryOptions = {}
): Promise<string | null> {
  const bridge = getDesktopBridge(options);
  const ipcInvoker = options.invokeDesktopIpc ?? options.invokeTauri;
  if (!bridge && !ipcInvoker && !hasLegacyTestIpcBridge()) {
    return null;
  }

  try {
    const selected = bridge
      ? await bridge.pickWorkspaceDirectory()
      : ipcInvoker
        ? await ipcInvoker<string | null>('pick_workspace_directory')
        : await invokeLegacyTestIpc<string | null>('pick_workspace_directory');
    if (typeof selected === 'string') {
      const trimmed = selected.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}
