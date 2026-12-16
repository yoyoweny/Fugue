import { decryptE2eeEnvelope, encryptE2eeEnvelope } from './e2ee-crypto';
import {
  DEFAULT_CLOUD_SERVER_URL,
  type AcpAgentDescriptor,
  type AgentCreateRpcParams,
  type AgentInstanceSummary,
  type CloudAuthProvider,
  type CloudAuthSession,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudPushTokenRegistration,
  type CloudRelayFrame,
  type CloudSyncPullResponse,
  type CloudSyncPushRequest,
  type CloudSyncPushResponse,
  type E2eeEncryptedEnvelope,
  type EventEnvelope,
  type ProjectWorkspace,
  type SessionAbortRpcParams,
  type SessionAbortRpcResult,
  type SessionAnswerChoiceRpcParams,
  type SessionAnswerChoiceRpcResult,
  type SessionApproveToolRpcParams,
  type SessionApproveToolRpcResult,
  type SessionGetHistoryRpcParams,
  type SessionGetHistoryRpcResult,
  type SessionSendRpcParams,
  type SessionSendRpcResult,
  type SwarmSessionSnapshot,
  type WorkspaceGitDiffRpcResult
} from './protocol-contracts';

export interface MobileFetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type MobileFetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<MobileFetchResponseLike>;

export interface WebSocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

const WS_READY_OPEN = 1;

export function normalizeCloudServerUrl(serverUrl?: string): string {
  const trimmed = (serverUrl ?? '').trim();
  if (!trimmed) {
    return DEFAULT_CLOUD_SERVER_URL;
  }
  return trimmed.replace(/\/+$/, '');
}

export function toRelayWebSocketUrl(
  serverUrl: string,
  params: { accessToken?: string; deviceId: string }
): string {
  const base = normalizeCloudServerUrl(serverUrl);
  const wsBase = base.startsWith('https://')
    ? `wss://${base.slice('https://'.length)}`
    : base.startsWith('http://')
      ? `ws://${base.slice('http://'.length)}`
      : base.startsWith('wss://') || base.startsWith('ws://')
        ? base
        : `wss://${base}`;

  const query = new URLSearchParams();
  query.set('deviceId', params.deviceId);
  if (params.accessToken) {
    query.set('token', params.accessToken);
  }
  return `${wsBase}/v1/relay?${query.toString()}`;
}

export function computeReconnectDelayMs(
  attempt: number,
  baseMs = 800,
  maxMs = 20_000
): number {
  const safeAttempt = Math.max(0, Math.min(12, Math.floor(attempt)));
  return Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
}

export interface DesktopQrPairingPayload {
  serverUrl: string;
  pairingToken?: string;
  accessToken?: string;
  refreshToken?: string;
  targetDeviceId?: string;
  targetDeviceName?: string;
}

/**
 * Parses either a `fugue://pair?...` deep-link QR code or a JSON QR pairing payload from desktop.
 */
export function parseDesktopPairingQr(rawQr: string): DesktopQrPairingPayload {
  const trimmed = rawQr.trim();
  if (!trimmed) {
    throw new Error('Empty QR pairing payload');
  }
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return {
      serverUrl: normalizeCloudServerUrl(
        typeof parsed.serverUrl === 'string' ? parsed.serverUrl : DEFAULT_CLOUD_SERVER_URL
      ),
      pairingToken: typeof parsed.pairingToken === 'string' ? parsed.pairingToken : undefined,
      accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : undefined,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
      targetDeviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : undefined,
      targetDeviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : undefined
    };
  }
  if (trimmed.startsWith('fugue://') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    const url = new URL(trimmed);
    const serverParam = url.searchParams.get('server') ?? url.searchParams.get('serverUrl');
    const inferredServer =
      serverParam ||
      (trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? `${url.protocol}//${url.host}`
        : DEFAULT_CLOUD_SERVER_URL);
    return {
      serverUrl: normalizeCloudServerUrl(inferredServer),
      pairingToken: url.searchParams.get('token') ?? url.searchParams.get('pairingToken') ?? undefined,
      accessToken: url.searchParams.get('accessToken') ?? undefined,
      targetDeviceId: url.searchParams.get('deviceId') ?? undefined,
      targetDeviceName: url.searchParams.get('deviceName') ?? undefined
    };
  }
  throw new Error('Unrecognized Fugue QR pairing code');
}

export interface CloudApiClientOptions {
  serverUrl?: string;
  fetchImpl?: MobileFetchLike;
}

export class CloudApiClient {
  private serverUrl: string;
  private readonly fetchImpl: MobileFetchLike;

  constructor(options?: CloudApiClientOptions) {
    this.serverUrl = normalizeCloudServerUrl(options?.serverUrl);
    this.fetchImpl = options?.fetchImpl ?? ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  setServerUrl(serverUrl: string): void {
    this.serverUrl = normalizeCloudServerUrl(serverUrl);
  }

  private async requestJson<T>(
    path: string,
    options: {
      method?: 'GET' | 'POST';
      accessToken?: string;
      body?: unknown;
    } = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json'
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.accessToken) {
      headers.Authorization = `Bearer ${options.accessToken}`;
    }

    const res = await this.fetchImpl(`${this.serverUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    });

    if (!res.ok) {
      let detail = `${res.status}`;
      try {
        const errBody = await res.text();
        if (errBody) {
          detail = `${res.status}: ${errBody.slice(0, 240)}`;
        }
      } catch {
        // Ignore secondary text read errors.
      }
      throw new Error(`Cloud request ${path} failed (${detail})`);
    }
    return (await res.json()) as T;
  }

  async requestEmailCode(email: string): Promise<{ ok: boolean; expiresInSec: number; devCodeHint?: string }> {
    return this.requestJson('/v1/auth/email/request-code', {
      method: 'POST',
      body: { email: email.trim() }
    });
  }

  async verifyEmailLogin(params: {
    email: string;
    code?: string;
    password?: string;
    displayName?: string;
    deviceId?: string;
    deviceName?: string;
    platform?: CloudDevicePlatform;
  }): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/email/verify',
      {
        method: 'POST',
        body: {
          email: params.email.trim().toLowerCase(),
          ...(params.code?.trim() ? { code: params.code.trim() } : {}),
          ...(params.password ? { password: params.password } : {}),
          ...(params.displayName?.trim() ? { displayName: params.displayName.trim() } : {}),
          ...(params.deviceId ? { deviceId: params.deviceId } : {}),
          ...(params.deviceName ? { deviceName: params.deviceName } : {}),
          ...(params.platform ? { platform: params.platform } : {})
        }
      }
    );
    const session = 'session' in raw ? raw.session : raw;
    return {
      ...session,
      serverUrl: session.serverUrl || this.serverUrl
    };
  }

  async startOAuth(provider: Exclude<CloudAuthProvider, 'email'>): Promise<{ authorizeUrl: string; state: string }> {
    return this.requestJson('/v1/auth/oauth/start', {
      method: 'POST',
      body: { provider }
    });
  }

  async completeOAuth(params: {
    provider: Exclude<CloudAuthProvider, 'email'>;
    code: string;
    state?: string;
    idToken?: string;
    displayName?: string;
    deviceId?: string;
    deviceName?: string;
    platform?: CloudDevicePlatform;
  }): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/oauth/complete',
      {
        method: 'POST',
        body: params
      }
    );
    const session = 'session' in raw ? raw.session : raw;
    return {
      ...session,
      serverUrl: session.serverUrl || this.serverUrl
    };
  }

  async refreshSession(refreshToken: string): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/refresh',
      {
        method: 'POST',
        body: { refreshToken }
      }
    );
    const session = 'session' in raw ? raw.session : raw;
    return {
      ...session,
      serverUrl: session.serverUrl || this.serverUrl
    };
  }

  async logout(accessToken: string, deviceId?: string): Promise<void> {
    await this.requestJson('/v1/auth/logout', {
      method: 'POST',
      accessToken,
      body: deviceId ? { deviceId } : {}
    });
  }

  async listDevices(accessToken: string): Promise<CloudDeviceSummary[]> {
    const raw = await this.requestJson<CloudDeviceSummary[] | { devices: CloudDeviceSummary[] }>(
      '/v1/devices',
      {
        method: 'GET',
        accessToken
      }
    );
    return Array.isArray(raw) ? raw : (raw?.devices ?? []);
  }

  async redeemPairingToken(pairingToken: string, deviceName: string): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/pair/redeem',
      {
        method: 'POST',
        body: { pairingToken, deviceName }
      }
    );
    const session = 'session' in raw ? raw.session : raw;
    return {
      ...session,
      serverUrl: session.serverUrl || this.serverUrl
    };
  }

  async pullSyncEnvelopes(accessToken: string): Promise<CloudSyncPullResponse> {
    return this.requestJson<CloudSyncPullResponse>('/v1/sync', {
      method: 'GET',
      accessToken
    });
  }

  async pushSyncEnvelope(
    accessToken: string,
    payload: CloudSyncPushRequest
  ): Promise<CloudSyncPushResponse> {
    return this.requestJson<CloudSyncPushResponse>('/v1/sync', {
      method: 'POST',
      accessToken,
      body: payload
    });
  }

  async registerPushToken(
    accessToken: string,
    registration: CloudPushTokenRegistration
  ): Promise<{ ok: boolean }> {
    return this.requestJson<{ ok: boolean }>('/v1/push/register', {
      method: 'POST',
      accessToken,
      body: registration
    });
  }
}

export type RelayConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface HostRelayClientOptions {
  deviceId: string;
  deviceName: string;
  platform: Extract<CloudDevicePlatform, 'ios' | 'android'>;
  appVersion?: string;
  webSocketFactory?: WebSocketFactory;
  rpcTimeoutMs?: number;
  autoReconnect?: boolean;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  /** Optional E2EE passphrase provider enabling zero-knowledge relay frame encryption/decryption. */
  getE2eePassphrase?: () => string | undefined;
  /** When true and an E2EE passphrase is available, wraps outbound RPC params in `encryptedPayload`. */
  encryptOutboundRpc?: boolean;
  onStateChange?: (state: RelayConnectionState, error?: string) => void;
  onPresenceUpdate?: (devices: CloudDeviceSummary[]) => void;
  onRemoteEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  onSyncUpdated?: (frame: {
    domain: string;
    revision: number;
    updatedAt: number;
    updatedByDeviceId: string;
  }) => void;
}

type RelayInboundWireFrame =
  | CloudRelayFrame
  | {
      type: 'sync.updated';
      domain: string;
      revision: number;
      updatedAt: number;
      updatedByDeviceId: string;
    };

interface PendingRelayRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  targetDeviceId: string;
  method: string;
}

export class HostRelayClient {
  private readonly options: HostRelayClientOptions;
  private readonly wsFactory: WebSocketFactory;
  private socket: WebSocketLike | null = null;
  private state: RelayConnectionState = 'disconnected';
  private serverUrl: string = DEFAULT_CLOUD_SERVER_URL;
  private accessToken: string | undefined;
  private manualDisconnect = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private requestCounter = 0;
  private readonly pendingRpcs = new Map<string, PendingRelayRpc>();
  private devices: CloudDeviceSummary[] = [];

  constructor(options: HostRelayClientOptions) {
    this.options = options;
    this.wsFactory =
      options.webSocketFactory ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
  }

  getState(): RelayConnectionState {
    return this.state;
  }

  getDevices(): CloudDeviceSummary[] {
    return this.devices;
  }

  connect(serverUrl: string, accessToken?: string): void {
    this.manualDisconnect = false;
    this.serverUrl = normalizeCloudServerUrl(serverUrl);
    this.accessToken = accessToken;
    this.clearReconnectTimer();
    this.openSocket(false);
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.rejectAllPending('Relay connection closed');
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, 'client_disconnect');
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
    this.setState('disconnected');
  }

  private setState(next: RelayConnectionState, error?: string): void {
    this.state = next;
    this.options.onStateChange?.(next, error);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private openSocket(isReconnect: boolean): void {
    if (this.socket) {
      try {
        this.socket.onclose = null;
        this.socket.close();
      } catch {
        // Ignore stale socket cleanup.
      }
      this.socket = null;
    }

    this.setState(isReconnect ? 'reconnecting' : 'connecting');
    const url = toRelayWebSocketUrl(this.serverUrl, {
      accessToken: this.accessToken,
      deviceId: this.options.deviceId
    });

    let ws: WebSocketLike;
    try {
      ws = this.wsFactory(url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.scheduleReconnect(message);
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) {
        return;
      }
      this.reconnectAttempt = 0;
      this.setState('connected');
      this.sendFrame({
        type: 'relay.hello',
        deviceId: this.options.deviceId,
        name: this.options.deviceName,
        platform: this.options.platform,
        isHostNode: false,
        activeRunCount: 0,
        engines: [],
        appVersion: this.options.appVersion ?? '0.7.0'
      });
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws) {
        return;
      }
      if (typeof event.data === 'string') {
        this.handleRawFrame(event.data);
      }
    };

    ws.onerror = () => {
      // Detailed reconnect handling occurs in onclose across RN and browser WebSocket implementations.
    };

    ws.onclose = (event) => {
      if (this.socket !== ws) {
        return;
      }
      this.socket = null;
      this.rejectAllPending(event?.reason || 'Relay WebSocket disconnected');
      if (!this.manualDisconnect && (this.options.autoReconnect ?? true)) {
        this.scheduleReconnect(event?.reason);
      } else {
        this.setState('disconnected');
      }
    };
  }

  private scheduleReconnect(error?: string): void {
    if (this.manualDisconnect || !(this.options.autoReconnect ?? true)) {
      this.setState('disconnected', error);
      return;
    }
    this.clearReconnectTimer();
    const delayMs = computeReconnectDelayMs(
      this.reconnectAttempt,
      this.options.baseReconnectMs ?? 800,
      this.options.maxReconnectMs ?? 20_000
    );
    this.reconnectAttempt += 1;
    this.setState('reconnecting', error);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect) {
        this.openSocket(true);
      }
    }, delayMs);
  }

  private sendFrame(frame: CloudRelayFrame): void {
    if (!this.socket || this.socket.readyState !== WS_READY_OPEN) {
      throw new Error('Host relay socket is not connected');
    }
    this.socket.send(JSON.stringify(frame));
  }

  private async unwrapEncryptedIfNeeded<T>(
    plaintext: T | undefined,
    encryptedPayload?: E2eeEncryptedEnvelope
  ): Promise<T | undefined> {
    if (plaintext !== undefined) {
      return plaintext;
    }
    if (!encryptedPayload) {
      return undefined;
    }
    const passphrase = this.options.getE2eePassphrase?.();
    if (!passphrase) {
      throw new Error('Received E2EE relay frame before unlocking sync passphrase');
    }
    return decryptE2eeEnvelope<T>(encryptedPayload, passphrase);
  }

  private async resolveEncryptedRpcResponse(
    frame: Extract<CloudRelayFrame, { type: 'relay.rpc_response' }>,
    encryptedPayload: E2eeEncryptedEnvelope,
    pending: PendingRelayRpc
  ): Promise<void> {
    try {
      const decrypted = await this.unwrapEncryptedIfNeeded<{
        ok?: boolean;
        result?: unknown;
        error?: { code: number; message: string };
      }>(undefined, encryptedPayload);
      if (decrypted && typeof decrypted === 'object' && 'ok' in decrypted) {
        if (decrypted.ok === false) {
          pending.reject(
            new Error(decrypted.error?.message || `Remote RPC ${pending.method} failed`)
          );
          return;
        }
        pending.resolve(decrypted.result);
        return;
      }
      if (!frame.ok) {
        pending.reject(
          new Error(frame.error?.message || `Remote RPC ${pending.method} failed`)
        );
        return;
      }
      pending.resolve(decrypted);
    } catch (err) {
      pending.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private async dispatchEncryptedEvent(
    sourceDeviceId: string,
    encryptedPayload: E2eeEncryptedEnvelope
  ): Promise<void> {
    try {
      const rawEvt = await this.unwrapEncryptedIfNeeded<
        EventEnvelope | { envelope?: EventEnvelope }
      >(undefined, encryptedPayload);
      const envelope =
        rawEvt && typeof rawEvt === 'object' && 'envelope' in rawEvt && rawEvt.envelope
          ? rawEvt.envelope
          : (rawEvt as EventEnvelope | undefined);
      if (envelope) {
        this.options.onRemoteEvent?.(sourceDeviceId, envelope);
      }
    } catch {
      // Drop undecryptable frame safely without crashing active streams.
    }
  }

  private handleRawFrame(raw: string): void {
    let frame: RelayInboundWireFrame;
    try {
      frame = JSON.parse(raw) as RelayInboundWireFrame;
    } catch {
      return;
    }

    if (frame.type === 'sync.updated') {
      this.options.onSyncUpdated?.(frame);
      return;
    }

    switch (frame.type) {
      case 'relay.ping': {
        if (this.socket && this.socket.readyState === WS_READY_OPEN) {
          this.sendFrame({ type: 'relay.pong', ts: frame.ts });
        }
        return;
      }
      case 'relay.presence': {
        this.devices = frame.devices;
        this.options.onPresenceUpdate?.(frame.devices);
        return;
      }
      case 'relay.rpc_response': {
        if (frame.targetDeviceId && frame.targetDeviceId !== this.options.deviceId) {
          return;
        }
        const pending = this.pendingRpcs.get(frame.requestId);
        if (!pending) {
          return;
        }
        this.pendingRpcs.delete(frame.requestId);
        clearTimeout(pending.timer);

        if (frame.encryptedPayload && frame.result === undefined) {
          void this.resolveEncryptedRpcResponse(frame, frame.encryptedPayload, pending);
          return;
        }

        if (!frame.ok) {
          pending.reject(
            new Error(frame.error?.message || `Remote RPC ${pending.method} failed`)
          );
          return;
        }

        pending.resolve(frame.result);
        return;
      }
      case 'relay.event': {
        if (frame.sourceDeviceId === this.options.deviceId) {
          return;
        }
        if (frame.targetDeviceId && frame.targetDeviceId !== this.options.deviceId) {
          return;
        }
        if (frame.envelope !== undefined) {
          this.options.onRemoteEvent?.(frame.sourceDeviceId, frame.envelope);
          return;
        }
        if (frame.encryptedPayload) {
          void this.dispatchEncryptedEvent(frame.sourceDeviceId, frame.encryptedPayload);
        }
        return;
      }
      default:
        return;
    }
  }

  private rejectAllPending(reason: string): void {
    for (const [reqId, entry] of this.pendingRpcs.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pendingRpcs.delete(reqId);
    }
  }

  async callRpc<TResult = unknown>(
    targetDeviceId: string,
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<TResult> {
    if (!this.socket || this.socket.readyState !== WS_READY_OPEN) {
      throw new Error('Cannot send remote RPC while relay is offline');
    }
    this.requestCounter += 1;
    const requestId = `mob-rpc-${Date.now()}-${this.requestCounter}`;
    const passphrase = this.options.getE2eePassphrase?.();
    const shouldEncrypt = Boolean(this.options.encryptOutboundRpc && passphrase);

    let encryptedPayload: E2eeEncryptedEnvelope | undefined;
    if (shouldEncrypt && passphrase) {
      encryptedPayload = await encryptE2eeEnvelope(
        { method, params: params ?? {} },
        {
          passphrase,
          deviceId: this.options.deviceId
        }
      );
    }

    const effectiveTimeout = timeoutMs ?? this.options.rpcTimeoutMs ?? 15_000;

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(new Error(`Remote RPC ${method} timed out after ${effectiveTimeout}ms`));
      }, effectiveTimeout);

      this.pendingRpcs.set(requestId, {
        resolve: (val) => resolve(val as TResult),
        reject,
        timer,
        targetDeviceId,
        method
      });

      try {
        this.sendFrame({
          type: 'relay.rpc_request',
          requestId,
          sourceDeviceId: this.options.deviceId,
          targetDeviceId,
          method: shouldEncrypt ? 'e2ee.encrypted' : method,
          ...(shouldEncrypt ? { encryptedPayload } : { params })
        });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpcs.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async listProjects(targetDeviceId: string): Promise<ProjectWorkspace[]> {
    const res = await this.callRpc<ProjectWorkspace[] | { projects: ProjectWorkspace[] }>(
      targetDeviceId,
      'project.list',
      {}
    );
    return Array.isArray(res) ? res : (res?.projects ?? []);
  }

  async listAgents(targetDeviceId: string, projectId: string): Promise<AgentInstanceSummary[]> {
    const res = await this.callRpc<AgentInstanceSummary[] | { agents: AgentInstanceSummary[] }>(
      targetDeviceId,
      'agent.list',
      { projectId }
    );
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }

  async listAcpAgents(targetDeviceId: string): Promise<AcpAgentDescriptor[]> {
    const res = await this.callRpc<{ agents: AcpAgentDescriptor[] } | AcpAgentDescriptor[]>(
      targetDeviceId,
      'acp.listAgents',
      {}
    );
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }

  async createAgent(
    targetDeviceId: string,
    params: AgentCreateRpcParams
  ): Promise<AgentInstanceSummary> {
    const res = await this.callRpc<AgentInstanceSummary | { agent: AgentInstanceSummary }>(
      targetDeviceId,
      'agent.create',
      params
    );
    return 'agent' in res ? res.agent : res;
  }

  async getSessionHistory(
    targetDeviceId: string,
    params: SessionGetHistoryRpcParams
  ): Promise<SessionGetHistoryRpcResult> {
    return this.callRpc<SessionGetHistoryRpcResult>(
      targetDeviceId,
      'session.getHistory',
      params
    );
  }

  async sendPrompt(
    targetDeviceId: string,
    params: SessionSendRpcParams
  ): Promise<SessionSendRpcResult> {
    return this.callRpc<SessionSendRpcResult>(targetDeviceId, 'session.send', params);
  }

  async abortSession(
    targetDeviceId: string,
    params: SessionAbortRpcParams
  ): Promise<SessionAbortRpcResult> {
    return this.callRpc<SessionAbortRpcResult>(targetDeviceId, 'session.abort', params);
  }

  async approveTool(
    targetDeviceId: string,
    params: SessionApproveToolRpcParams
  ): Promise<SessionApproveToolRpcResult> {
    return this.callRpc<SessionApproveToolRpcResult>(
      targetDeviceId,
      'session.approveTool',
      params
    );
  }

  async answerChoice(
    targetDeviceId: string,
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    return this.callRpc<SessionAnswerChoiceRpcResult>(
      targetDeviceId,
      'session.answerChoice',
      params
    );
  }

  async getSwarmSession(
    targetDeviceId: string,
    params: { projectId: string; agentId: string }
  ): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ swarm: SwarmSessionSnapshot | null }>(
      targetDeviceId,
      'swarm.getSession',
      params
    );
    return res?.swarm ?? null;
  }

  async stopAllSwarm(
    targetDeviceId: string,
    params: { projectId: string; coordinatorAgentId: string }
  ): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ ok: boolean; swarm: SwarmSessionSnapshot | null }>(
      targetDeviceId,
      'swarm.stopAll',
      params
    );
    return res?.swarm ?? null;
  }

  async getWorkspaceGitDiff(
    targetDeviceId: string,
    params: { projectId: string; agentId?: string }
  ): Promise<WorkspaceGitDiffRpcResult> {
    return this.callRpc<WorkspaceGitDiffRpcResult>(
      targetDeviceId,
      'workspace.gitDiff',
      params
    );
  }
}
