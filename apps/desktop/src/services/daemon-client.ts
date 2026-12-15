import type {
  AgentDeleteRpcResult,
  AgentEngineType,
  AgentInstanceSummary,
  AgentUpdateConfigRpcParams,
  BlackboardTask,
  BoardMessage,
  BridgeConfigureRpcParams,
  BridgeListStatusRpcResult,
  BridgeStatusSummary,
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
  KbHistoryRpcParams,
  KbIngestDocumentRpcParams,
  KbListCollectionsRpcParams,
  KbListDocumentsRpcParams,
  KbReadSectionRpcParams,
  KbSearchRpcParams,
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
  SessionGetHistoryRpcParams,
  SessionGetHistoryRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SessionSideChatRpcParams,
  SessionSideChatRpcResult,
  SessionSubscribeRpcParams,
  SessionSubscribeRpcResult,
  SwarmGetSessionRpcParams,
  SwarmGetSessionRpcResult,
  SwarmGetWorkerMessagesRpcParams,
  SwarmGetWorkerMessagesRpcResult,
  SwarmStopAllRpcParams,
  SwarmStopAllRpcResult,
  WorkspaceGitDiffRpcParams,
  WorkspaceGitDiffRpcResult,
  WorkspaceIsolationMode,
  WorkspaceListTreeRpcParams,
  WorkspaceListTreeRpcResult,
  WorkspaceReadFileRpcParams,
  WorkspaceReadFileRpcResult,
  WorkspaceRunCommandRpcParams,
  WorkspaceRunCommandRpcResult
} from '@fugue/protocol';
import type { EnvelopeSubscriber } from '../index';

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
      source: 'tauri-ipc' | 'env';
    }
  | {
      mode: 'error';
      reason: string;
      source: 'tauri-ipc';
    }
  | {
      mode: 'demo';
      reason: string;
    };

export interface ResolveDaemonConnectionOptions {
  /** Optional injectable Tauri IPC invoker for deterministic tests. */
  invokeTauri?: <T>(command: string) => Promise<T>;
  /** Optional explicit fallback URL & token (e.g., remote preview dev env). */
  envBaseUrl?: string;
  envDaemonToken?: string;
}

export interface PickWorkspaceDirectoryOptions {
  /** Optional injectable Tauri IPC invoker for deterministic tests. */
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

export interface DaemonGatewayClientOptions {
  baseUrl?: string;
  beacon?: DaemonHandshakeBeacon;
  daemonToken: string;
  fetchImpl?: FetchFn;
  defaultReconnectDelayMs?: number;
  defaultMaxReconnectAttempts?: number;
}

export type EventStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export interface SubscribeEventsOptions {
  projectId: string;
  lastSeenSeq?: number;
  onEnvelope: EnvelopeSubscriber;
  onError?: (error: Error) => void;
  onStatusChange?: (status: EventStreamStatus) => void;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectAttempts?: number;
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

/**
 * Authenticated HTTP JSON-RPC 2.0 + Streaming SSE client for the local loopback Fugue daemon.
 * Never exposes tokens in query strings; always transmits `Authorization: Bearer <token>`.
 */
export class DaemonGatewayClient {
  readonly baseUrl: string;
  private readonly daemonToken: string;
  private readonly fetchImpl: FetchFn;
  private readonly defaultReconnectDelayMs: number;
  private readonly defaultMaxReconnectAttempts: number;
  private nextRpcId = 1;

  constructor(options: DaemonGatewayClientOptions) {
    if (!options.daemonToken || options.daemonToken.trim().length === 0) {
      throw new Error('DaemonGatewayClient requires a non-empty `daemonToken`.');
    }
    this.baseUrl = normalizeBaseUrl(options);
    this.daemonToken = options.daemonToken;
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.defaultReconnectDelayMs = options.defaultReconnectDelayMs ?? 1_500;
    this.defaultMaxReconnectAttempts = options.defaultMaxReconnectAttempts ?? 5;
  }

  async call<TResult = unknown, TParams = Record<string, unknown>>(
    method: string,
    params?: TParams,
    signal?: AbortSignal
  ): Promise<TResult> {
    const requestId = this.nextRpcId++;
    const payload: JsonRpcRequest<TParams> = {
      jsonrpc: '2.0',
      id: requestId,
      method,
      ...(params !== undefined ? { params } : {})
    };

    const response = await this.fetchImpl(`${this.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${this.daemonToken}`
      },
      body: JSON.stringify(payload),
      signal
    });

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
   * Opens an authenticated SSE stream against `GET /events?projectId=...&lastSeenSeq=...`
   * using streaming `fetch` (allowing custom `Authorization: Bearer` headers unavailable on native EventSource).
   * Handles partial UTF-8/line chunks across frames, `Last-Event-ID`, monotonic `seq` deduplication,
   * gapless reconnection replay, and clean `AbortController` teardown.
   */
  subscribeEvents(options: SubscribeEventsOptions): EventStreamSubscription {
    let cursor = Math.max(0, Math.floor(options.lastSeenSeq ?? 0));
    let closed = false;
    let activeController: AbortController | undefined;
    const autoReconnect = options.autoReconnect ?? true;
    const reconnectDelayMs = options.reconnectDelayMs ?? this.defaultReconnectDelayMs;
    const maxReconnectAttempts = options.maxReconnectAttempts ?? this.defaultMaxReconnectAttempts;

    const close = () => {
      if (closed) {
        return;
      }
      closed = true;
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
          if (headerSeq !== undefined && headerSeq > cursor) {
            cursor = headerSeq;
          }
          continue;
        }

        const envelopeSeq =
          typeof envelope.seq === 'number' && Number.isSafeInteger(envelope.seq)
            ? envelope.seq
            : headerSeq;

        if (envelopeSeq !== undefined) {
          if (envelopeSeq <= cursor) {
            continue;
          }
          cursor = envelopeSeq;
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
        const isInitialConnect = !hasConnectedOnce && errorAttempts === 0 && eofAttempts === 0;
        options.onStatusChange?.(isInitialConnect ? 'connecting' : 'reconnecting');

        try {
          const url = `${this.baseUrl}/events?projectId=${encodeURIComponent(
            options.projectId
          )}&lastSeenSeq=${cursor}`;

          const headers: Record<string, string> = {
            Authorization: `Bearer ${this.daemonToken}`,
            Accept: 'text/event-stream'
          };
          if (cursor > 0) {
            headers['Last-Event-ID'] = String(cursor);
          }

          const response = await this.fetchImpl(url, {
            method: 'GET',
            headers,
            signal: controller.signal
          });

          if (!response.ok) {
            const httpErr = await this.buildHttpError(
              response,
              `Daemon SSE subscription failed for project "${options.projectId}"`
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

          hasConnectedOnce = true;
          errorAttempts = 0;
          const connectedAt = Date.now();
          options.onStatusChange?.('connected');

          const reader = response.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';

          try {
            while (!closed) {
              const { value, done: streamDone } = await reader.read();
              if (streamDone) {
                break;
              }
              if (value) {
                buffer += decoder.decode(value, { stream: true });
                buffer = processSseChunk(buffer, false);
              }
            }
          } finally {
            try {
              reader.releaseLock();
            } catch {
              // Reader may already be released after abort.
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

          if (Date.now() - connectedAt >= healthySessionThresholdMs) {
            eofAttempts = 0;
          }
          eofAttempts += 1;
          if (eofAttempts > maxReconnectAttempts) {
            closed = true;
            options.onStatusChange?.('error');
            options.onError?.(
              new Error(
                `Daemon SSE stream for project "${options.projectId}" closed unexpectedly after ${maxReconnectAttempts} reconnect attempt(s).`
              )
            );
            return;
          }

          await sleepAbortable(reconnectDelayMs, controller.signal);
        } catch (err) {
          if (closed || isAbortError(err)) {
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

          await sleepAbortable(reconnectDelayMs, controller.signal);
        }
      }
    })();

    return {
      close,
      getLastSeenSeq: () => cursor,
      done
    };
  }

  // ---------------------------------------------------------------------------
  // Typed JSON-RPC 2.0 Convenience Methods
  // ---------------------------------------------------------------------------

  ping(signal?: AbortSignal): Promise<{ ok: boolean; status: 'ready'; timestamp: number }> {
    return this.call('gateway.ping', undefined, signal);
  }

  listProjects(signal?: AbortSignal): Promise<ProjectWorkspace[]> {
    return this.call('project.list', undefined, signal);
  }

  registerProject(name: string, workspaceRoot: string, signal?: AbortSignal): Promise<ProjectWorkspace> {
    return this.call('project.register', { name, workspaceRoot }, signal);
  }

  inspectProjectGit(projectId: string, signal?: AbortSignal): Promise<ProjectInspectGitRpcResult> {
    return this.call('project.inspectGit', { projectId }, signal);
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

  async deleteAgent(agentId: string, signal?: AbortSignal): Promise<AgentDeleteRpcResult> {
    return this.call('agent.delete', { agentId }, signal);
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
    return this.call('session.abort', params, signal);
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
    return this.call('workspace.runCommand', params, signal);
  }

  runSideChat(
    params: SessionSideChatRpcParams,
    signal?: AbortSignal
  ): Promise<SessionSideChatRpcResult> {
    return this.call('session.sideChat', params, signal);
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

function isRunningInsideTauriWebView(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window === 'object' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

/**
 * Resolves the active local daemon connection:
 * 1. Inside Tauri 2 WebView, queries IPC command `get_daemon_connection` and surfaces
 *    an explicit `'error'` state if the local sidecar failed to start (never silently falling back to Demo Mode).
 * 2. In browser preview, honors explicit env configuration if provided.
 * 3. Otherwise falls back cleanly to Interactive Demo Mode without throwing.
 */
export async function resolveDaemonConnection(
  options: ResolveDaemonConnectionOptions = {}
): Promise<ResolvedDaemonConnection> {
  if (options.invokeTauri || isRunningInsideTauriWebView()) {
    try {
      const info = options.invokeTauri
        ? await options.invokeTauri<DaemonConnectionInfo>('get_daemon_connection')
        : await (await import('@tauri-apps/api/core')).invoke<DaemonConnectionInfo>(
            'get_daemon_connection'
          );
      if (info && info.port > 0 && info.daemonToken && info.baseUrl) {
        return {
          mode: 'live',
          connection: info,
          source: 'tauri-ipc'
        };
      }
      return {
        mode: 'error',
        source: 'tauri-ipc',
        reason: 'Tauri sidecar handshake returned incomplete daemon connection details.'
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        mode: 'error',
        source: 'tauri-ipc',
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
    reason: 'Running in browser preview without Tauri IPC; Interactive Demo Mode enabled.'
  };
}

/**
 * Restarts the managed local Fugue daemon sidecar via Tauri IPC (`restart_daemon`)
 * and returns the refreshed live connection info or an explicit error state.
 */
export async function restartDaemonConnection(
  options: ResolveDaemonConnectionOptions = {}
): Promise<ResolvedDaemonConnection> {
  if (!options.invokeTauri && !isRunningInsideTauriWebView()) {
    return resolveDaemonConnection(options);
  }

  try {
    const info = options.invokeTauri
      ? await options.invokeTauri<DaemonConnectionInfo>('restart_daemon')
      : await (await import('@tauri-apps/api/core')).invoke<DaemonConnectionInfo>(
          'restart_daemon'
        );
    if (info && info.port > 0 && info.daemonToken && info.baseUrl) {
      return {
        mode: 'live',
        connection: info,
        source: 'tauri-ipc'
      };
    }
    return {
      mode: 'error',
      source: 'tauri-ipc',
      reason: 'Daemon restart returned incomplete connection details.'
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      mode: 'error',
      source: 'tauri-ipc',
      reason: detail || 'Failed to restart local Fugue daemon.'
    };
  }
}

/**
 * Opens the native macOS/Windows folder picker via Tauri IPC (`pick_workspace_directory`).
 * Returns the selected absolute directory path, or `null` if cancelled or running outside Tauri.
 */
export async function pickWorkspaceDirectory(
  options: PickWorkspaceDirectoryOptions = {}
): Promise<string | null> {
  if (!options.invokeTauri && !isRunningInsideTauriWebView()) {
    return null;
  }

  try {
    const selected = options.invokeTauri
      ? await options.invokeTauri<string | null>('pick_workspace_directory')
      : await (await import('@tauri-apps/api/core')).invoke<string | null>(
          'pick_workspace_directory'
        );
    if (typeof selected === 'string') {
      const trimmed = selected.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}
