import { readUniversalSseEvents } from './direct-provider-client';
import { decryptE2eeEnvelope, encryptE2eeEnvelope } from './e2ee-crypto';
import {
  DEFAULT_CLOUD_SERVER_URL,
  MOBILE_APP_VERSION,
  PLACEHOLDER_CLOUD_SERVER_URL,
  type AcpAgentDescriptor,
  type AgentCreateRpcParams,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AndroidReleaseUpdateInfo,
  type CloudAuthProvider,
  type CloudAuthSession,
  type CloudClockSyncResponse,
  type CloudDeltaPullResponse,
  type CloudDeltaPushRequest,
  type CloudDeltaPushResponse,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudPushTokenRegistration,
  type CloudRelayFrame,
  type CloudSyncPullResponse,
  type CloudSyncPushRequest,
  type CloudSyncPushResponse,
  type E2eeEncryptedEnvelope,
  type EventEnvelope,
  type LanHostRecord,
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
const GITHUB_LATEST_RELEASE_URL = 'https://api.github.com/repos/yoyoweny/Fugue/releases/latest';

function normalizeSingleCloudUrlValue(rawValue: string): string {
  const stripped = rawValue.trim().replace(/\/+$/, '');
  if (!stripped) {
    return PLACEHOLDER_CLOUD_SERVER_URL;
  }
  if (stripped.startsWith('http://') || stripped.startsWith('https://')) {
    return stripped;
  }
  if (stripped.startsWith('ws://')) {
    return `http://${stripped.slice('ws://'.length)}`;
  }
  if (stripped.startsWith('wss://')) {
    return `https://${stripped.slice('wss://'.length)}`;
  }
  if (
    /^localhost(?::\d+)?(?:\/.*)?$/i.test(stripped) ||
    /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(stripped)
  ) {
    return `http://${stripped}`;
  }
  return `https://${stripped}`;
}

export function normalizeCloudServerUrl(serverUrl?: string): string {
  const trimmed = (serverUrl ?? '').trim();
  if (!trimmed) {
    return normalizeSingleCloudUrlValue(DEFAULT_CLOUD_SERVER_URL);
  }
  return normalizeSingleCloudUrlValue(trimmed);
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
  if (
    trimmed.startsWith('fugue://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://')
  ) {
    const url = new URL(trimmed);
    const serverParam = url.searchParams.get('server') ?? url.searchParams.get('serverUrl');
    const inferredServer =
      serverParam ||
      (trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? `${url.protocol}//${url.host}`
        : DEFAULT_CLOUD_SERVER_URL);
    return {
      serverUrl: normalizeCloudServerUrl(inferredServer),
      pairingToken:
        url.searchParams.get('token') ?? url.searchParams.get('pairingToken') ?? undefined,
      accessToken: url.searchParams.get('accessToken') ?? undefined,
      targetDeviceId: url.searchParams.get('deviceId') ?? undefined,
      targetDeviceName: url.searchParams.get('deviceName') ?? undefined
    };
  }
  throw new Error('Unrecognized Fugue QR pairing code');
}

export interface ParsedLanPairingUri {
  host: string;
  port: number;
  token?: string;
  name?: string;
  deviceId?: string;
  protocol: 'http' | 'https';
}

function parseValidatedPort(rawPort: string | number | undefined | null): number {
  const num = typeof rawPort === 'number' ? rawPort : Number.parseInt(String(rawPort ?? ''), 10);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error('Invalid LAN daemon port (expected 1..65535)');
  }
  return num;
}

/**
 * Parses zero-account LAN direct pairing URIs (`fugue://lan?host=...&port=...&token=...&name=...`),
 * JSON LAN pairing payloads, `http(s)://host:port`, or bare `host:port` endpoints.
 */
export function parseLanPairingUri(raw: string): ParsedLanPairingUri {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Empty LAN pairing URI');
  }

  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.qrPayload === 'string' && parsed.qrPayload.trim().startsWith('fugue://lan')) {
      return parseLanPairingUri(parsed.qrPayload);
    }
    const lanUrl = typeof parsed.lanUrl === 'string' ? parsed.lanUrl.trim() : '';
    let host = typeof parsed.host === 'string' ? parsed.host.trim() : '';
    let portRaw: string | number | undefined =
      typeof parsed.port === 'number' || typeof parsed.port === 'string'
        ? (parsed.port as number | string)
        : undefined;
    let protocol: 'http' | 'https' = 'http';
    if (lanUrl && (!host || portRaw === undefined)) {
      const parsedUrl = new URL(
        lanUrl.startsWith('http://') || lanUrl.startsWith('https://') ? lanUrl : `http://${lanUrl}`
      );
      host = host || parsedUrl.hostname;
      portRaw = portRaw ?? parsedUrl.port;
      protocol = parsedUrl.protocol === 'https:' ? 'https' : 'http';
    }
    if (!host) {
      throw new Error('LAN pairing JSON is missing host');
    }
    return {
      host,
      port: parseValidatedPort(portRaw),
      ...(typeof parsed.token === 'string' && parsed.token.trim()
        ? { token: parsed.token.trim() }
        : {}),
      ...(typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
        ? { name: parsed.deviceName.trim() }
        : typeof parsed.name === 'string' && parsed.name.trim()
          ? { name: parsed.name.trim() }
          : {}),
      ...(typeof parsed.deviceId === 'string' && parsed.deviceId.trim()
        ? { deviceId: parsed.deviceId.trim() }
        : {}),
      protocol
    };
  }

  if (trimmed.toLowerCase().startsWith('fugue://lan')) {
    const url = new URL(trimmed);
    const embeddedUrl = url.searchParams.get('lanUrl') ?? url.searchParams.get('url');
    let host = (url.searchParams.get('host') ?? '').trim();
    let portStr = (url.searchParams.get('port') ?? '').trim();
    let protocol: 'http' | 'https' =
      url.searchParams.get('protocol') === 'https' ? 'https' : 'http';

    if (embeddedUrl && (!host || !portStr)) {
      const sub = new URL(
        embeddedUrl.startsWith('http://') || embeddedUrl.startsWith('https://')
          ? embeddedUrl
          : `http://${embeddedUrl}`
      );
      host = host || sub.hostname;
      portStr = portStr || sub.port;
      protocol = sub.protocol === 'https:' ? 'https' : protocol;
    }

    if (host && !portStr && host.includes(':') && !host.endsWith(']')) {
      const sub = new URL(`http://${host}`);
      host = sub.hostname;
      portStr = sub.port;
    }

    if (!host) {
      throw new Error('LAN pairing link is missing host parameter');
    }

    const token =
      (url.searchParams.get('token') ?? url.searchParams.get('daemonToken') ?? '').trim() ||
      undefined;
    const name =
      (url.searchParams.get('name') ?? url.searchParams.get('deviceName') ?? '').trim() ||
      undefined;
    const deviceId = (url.searchParams.get('deviceId') ?? '').trim() || undefined;

    return {
      host,
      port: parseValidatedPort(portStr),
      ...(token ? { token } : {}),
      ...(name ? { name } : {}),
      ...(deviceId ? { deviceId } : {}),
      protocol
    };
  }

  const normalizedHttp =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `http://${trimmed}`;
  const url = new URL(normalizedHttp);
  const host = url.hostname.trim();
  if (!host) {
    throw new Error('Invalid LAN host address');
  }
  const port = parseValidatedPort(url.port);
  const token =
    (url.searchParams.get('token') ?? url.searchParams.get('daemonToken') ?? '').trim() ||
    undefined;
  const name =
    (url.searchParams.get('name') ?? url.searchParams.get('deviceName') ?? '').trim() ||
    undefined;
  const deviceId = (url.searchParams.get('deviceId') ?? '').trim() || undefined;

  return {
    host,
    port,
    ...(token ? { token } : {}),
    ...(name ? { name } : {}),
    ...(deviceId ? { deviceId } : {}),
    protocol: url.protocol === 'https:' ? 'https' : 'http'
  };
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
    this.fetchImpl =
      options?.fetchImpl ?? ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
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
      method?: 'GET' | 'POST' | 'DELETE';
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

  async getServerTime(
    nowFn: () => number = Date.now
  ): Promise<{ serverTimeMs: number; rttMs: number; midpointLocalMs: number }> {
    const t0 = nowFn();
    const res = await this.requestJson<CloudClockSyncResponse>('/v1/time', {
      method: 'GET'
    });
    const t1 = nowFn();
    const rttMs = Math.max(0, t1 - t0);
    return {
      serverTimeMs: res.serverTimeMs,
      rttMs,
      midpointLocalMs: t0 + rttMs / 2
    };
  }

  async pushDelta(
    accessToken: string,
    request: CloudDeltaPushRequest
  ): Promise<CloudDeltaPushResponse> {
    return this.requestJson<CloudDeltaPushResponse>('/v1/delta/push', {
      method: 'POST',
      accessToken,
      body: request
    });
  }

  async pullDelta(
    accessToken: string,
    afterSeq: number,
    limit = 200
  ): Promise<CloudDeltaPullResponse> {
    const safeAfter = Math.max(0, Math.floor(afterSeq));
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    return this.requestJson<CloudDeltaPullResponse>(
      `/v1/delta/pull?afterSeq=${safeAfter}&limit=${safeLimit}`,
      {
        method: 'GET',
        accessToken
      }
    );
  }

  async revokeDevice(
    accessToken: string,
    targetDeviceId: string
  ): Promise<{ ok: boolean; deviceId?: string }> {
    return this.requestJson<{ ok: boolean; deviceId?: string }>(
      `/v1/devices/${encodeURIComponent(targetDeviceId.trim())}`,
      {
        method: 'DELETE',
        accessToken
      }
    );
  }

  async requestEmailCode(
    email: string
  ): Promise<{ ok: boolean; expiresInSec: number; devCodeHint?: string }> {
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

  async startOAuth(
    provider: Exclude<CloudAuthProvider, 'email'>
  ): Promise<{ authorizeUrl: string; state: string }> {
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
  platform: Extract<CloudDevicePlatform, 'ios' | 'android' | 'harmonyos'>;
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
  onSyncDelta?: (frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>) => void;
  onServerTimeSample?: (serverTimeMs: number) => void;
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
        appVersion: this.options.appVersion ?? MOBILE_APP_VERSION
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
        if (typeof frame.serverTimeMs === 'number' && Number.isFinite(frame.serverTimeMs)) {
          this.options.onServerTimeSample?.(frame.serverTimeMs);
        }
        if (this.socket && this.socket.readyState === WS_READY_OPEN) {
          this.sendFrame({ type: 'relay.pong', ts: frame.ts });
        }
        return;
      }
      case 'relay.pong': {
        if (typeof frame.serverTimeMs === 'number' && Number.isFinite(frame.serverTimeMs)) {
          this.options.onServerTimeSample?.(frame.serverTimeMs);
        }
        return;
      }
      case 'sync.delta': {
        if (typeof frame.serverTimeMs === 'number' && Number.isFinite(frame.serverTimeMs)) {
          this.options.onServerTimeSample?.(frame.serverTimeMs);
        }
        this.options.onSyncDelta?.(frame);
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

export interface LanEndpointTarget {
  host: string;
  port: number;
  token: string;
  protocol?: 'http' | 'https';
}

export interface LanDirectClientOptions {
  fetchImpl?: MobileFetchLike;
  now?: () => number;
}

/**
 * Zero-account local network client talking directly to a desktop daemon's
 * `POST http://<host>:<port>/rpc` (JSON-RPC 2.0) and `GET http://<host>:<port>/events` (SSE).
 */
export class LanDirectClient {
  private readonly fetchImpl: MobileFetchLike;
  private readonly nowFn: () => number;
  private rpcCounter = 0;

  constructor(options?: LanDirectClientOptions) {
    this.fetchImpl =
      options?.fetchImpl ?? ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
    this.nowFn = options?.now ?? Date.now;
  }

  buildBaseUrl(endpoint: LanEndpointTarget): string {
    const proto = endpoint.protocol ?? 'http';
    const formattedHost =
      endpoint.host.includes(':') && !endpoint.host.startsWith('[')
        ? `[${endpoint.host}]`
        : endpoint.host;
    return `${proto}://${formattedHost}:${endpoint.port}`;
  }

  async callRpcWithTiming<TResult = unknown>(
    endpoint: LanEndpointTarget,
    method: string,
    params?: unknown,
    signal?: AbortSignal
  ): Promise<{ result: TResult; latencyMs: number }> {
    this.rpcCounter += 1;
    const id = `lan-rpc-${this.rpcCounter}`;
    const baseUrl = this.buildBaseUrl(endpoint);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (endpoint.token.trim()) {
      headers.Authorization = `Bearer ${endpoint.token.trim()}`;
    }

    const t0 = this.nowFn();
    const res = await this.fetchImpl(`${baseUrl}/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        params: params ?? {}
      }),
      signal
    });
    const latencyMs = Math.max(0, this.nowFn() - t0);

    if (!res.ok) {
      let detail = `${res.status}`;
      try {
        const bodyText = await res.text();
        if (bodyText) {
          detail = `${res.status}: ${bodyText.slice(0, 200)}`;
        }
      } catch {
        // Ignore body read error.
      }
      throw new Error(`LAN RPC ${method} HTTP failed (${detail})`);
    }

    const payload = (await res.json()) as {
      jsonrpc?: string;
      result?: TResult;
      error?: { code?: number; message?: string };
    };
    if (payload && typeof payload === 'object' && payload.error) {
      throw new Error(payload.error.message || `LAN RPC ${method} error (${payload.error.code ?? -1})`);
    }
    return {
      result: payload.result as TResult,
      latencyMs
    };
  }

  async callRpc<TResult = unknown>(
    endpoint: LanEndpointTarget,
    method: string,
    params?: unknown,
    signal?: AbortSignal
  ): Promise<TResult> {
    const { result } = await this.callRpcWithTiming<TResult>(endpoint, method, params, signal);
    return result;
  }

  async probeHost(input: {
    host: string;
    port: number;
    token: string;
    name?: string;
    deviceId?: string;
    protocol?: 'http' | 'https';
  }): Promise<{ record: LanHostRecord; projects: ProjectWorkspace[] }> {
    const endpoint: LanEndpointTarget = {
      host: input.host.trim(),
      port: input.port,
      token: input.token.trim(),
      protocol: input.protocol
    };
    const { result: rawProjects, latencyMs } = await this.callRpcWithTiming<
      ProjectWorkspace[] | { projects?: ProjectWorkspace[] }
    >(endpoint, 'project.list', {});
    const projects = Array.isArray(rawProjects) ? rawProjects : (rawProjects?.projects ?? []);

    const engines: CloudDeviceEngineCapability[] = [
      {
        engineType: 'native',
        displayName: 'Fugue Native',
        available: true
      }
    ];

    try {
      const rawAcp = await this.callRpc<AcpAgentDescriptor[] | { agents?: AcpAgentDescriptor[] }>(
        endpoint,
        'acp.listAgents',
        {}
      );
      const acpList = Array.isArray(rawAcp) ? rawAcp : (rawAcp?.agents ?? []);
      for (const acp of acpList) {
        const presetId = (acp as { presetId?: string; id?: string }).presetId ?? acp.id;
        const engineType = (
          presetId && !presetId.startsWith('acp:') ? `acp:${presetId}` : presetId
        ) as AgentEngineType;
        if (engineType && !engines.some((e) => e.engineType === engineType)) {
          engines.push({
            engineType,
            displayName:
              (acp as { displayName?: string; name?: string }).displayName ??
              (acp as { name?: string }).name ??
              engineType,
            available: (acp as { available?: boolean; enabled?: boolean }).available ?? true
          });
        }
      }
    } catch {
      // Optional ACP discovery — keep native capability if endpoint does not expose acp.listAgents.
    }

    try {
      const rawBridges = await this.callRpc<
        | Array<{ engineType?: AgentEngineType; displayName?: string; available?: boolean }>
        | { bridges?: Array<{ engineType?: AgentEngineType; displayName?: string; available?: boolean }> }
      >(endpoint, 'bridge.listStatus', {});
      const bridgeList = Array.isArray(rawBridges) ? rawBridges : (rawBridges?.bridges ?? []);
      for (const br of bridgeList) {
        if (br.engineType && !engines.some((e) => e.engineType === br.engineType)) {
          engines.push({
            engineType: br.engineType,
            displayName: br.displayName ?? br.engineType,
            available: br.available ?? true
          });
        }
      }
    } catch {
      // Optional bridge status discovery.
    }

    const sanitizedHost = endpoint.host.replace(/[^A-Za-z0-9._-]/g, '_');
    const deviceId = input.deviceId?.trim() || `lan_${sanitizedHost}_${endpoint.port}`;
    const name = input.name?.trim() || `${endpoint.host}:${endpoint.port}`;

    const record: LanHostRecord = {
      deviceId,
      name,
      host: endpoint.host,
      port: endpoint.port,
      token: endpoint.token,
      online: true,
      latencyMs,
      lastSeenAt: this.nowFn(),
      platform: 'macos',
      activeRunCount: 0,
      engines
    };

    return { record, projects };
  }

  async listProjects(endpoint: LanEndpointTarget): Promise<ProjectWorkspace[]> {
    const res = await this.callRpc<ProjectWorkspace[] | { projects: ProjectWorkspace[] }>(
      endpoint,
      'project.list',
      {}
    );
    return Array.isArray(res) ? res : (res?.projects ?? []);
  }

  async listAgents(endpoint: LanEndpointTarget, projectId: string): Promise<AgentInstanceSummary[]> {
    const res = await this.callRpc<AgentInstanceSummary[] | { agents: AgentInstanceSummary[] }>(
      endpoint,
      'agent.list',
      { projectId }
    );
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }

  async listAcpAgents(endpoint: LanEndpointTarget): Promise<AcpAgentDescriptor[]> {
    const res = await this.callRpc<{ agents: AcpAgentDescriptor[] } | AcpAgentDescriptor[]>(
      endpoint,
      'acp.listAgents',
      {}
    );
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }

  async createAgent(
    endpoint: LanEndpointTarget,
    params: AgentCreateRpcParams
  ): Promise<AgentInstanceSummary> {
    const res = await this.callRpc<AgentInstanceSummary | { agent: AgentInstanceSummary }>(
      endpoint,
      'agent.create',
      params
    );
    return 'agent' in res ? res.agent : res;
  }

  async getSessionHistory(
    endpoint: LanEndpointTarget,
    params: SessionGetHistoryRpcParams
  ): Promise<SessionGetHistoryRpcResult> {
    return this.callRpc<SessionGetHistoryRpcResult>(endpoint, 'session.getHistory', params);
  }

  async sendPrompt(
    endpoint: LanEndpointTarget,
    params: SessionSendRpcParams
  ): Promise<SessionSendRpcResult> {
    return this.callRpc<SessionSendRpcResult>(endpoint, 'session.send', params);
  }

  async abortSession(
    endpoint: LanEndpointTarget,
    params: SessionAbortRpcParams
  ): Promise<SessionAbortRpcResult> {
    return this.callRpc<SessionAbortRpcResult>(endpoint, 'session.abort', params);
  }

  async approveTool(
    endpoint: LanEndpointTarget,
    params: SessionApproveToolRpcParams
  ): Promise<SessionApproveToolRpcResult> {
    return this.callRpc<SessionApproveToolRpcResult>(endpoint, 'session.approveTool', params);
  }

  async answerChoice(
    endpoint: LanEndpointTarget,
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    return this.callRpc<SessionAnswerChoiceRpcResult>(endpoint, 'session.answerChoice', params);
  }

  async getSwarmSession(
    endpoint: LanEndpointTarget,
    params: { projectId: string; agentId: string }
  ): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ swarm: SwarmSessionSnapshot | null }>(
      endpoint,
      'swarm.getSession',
      params
    );
    return res?.swarm ?? null;
  }

  async stopAllSwarm(
    endpoint: LanEndpointTarget,
    params: { projectId: string; coordinatorAgentId: string }
  ): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ ok: boolean; swarm: SwarmSessionSnapshot | null }>(
      endpoint,
      'swarm.stopAll',
      params
    );
    return res?.swarm ?? null;
  }

  async getWorkspaceGitDiff(
    endpoint: LanEndpointTarget,
    params: { projectId: string; agentId?: string }
  ): Promise<WorkspaceGitDiffRpcResult> {
    return this.callRpc<WorkspaceGitDiffRpcResult>(endpoint, 'workspace.gitDiff', params);
  }

  /**
   * Subscribes to live desktop project events via `GET /events?projectId=...` SSE,
   * with graceful fallback to `session.subscribe` RPC if `/events` is unavailable.
   */
  subscribeProjectEvents(
    endpoint: LanEndpointTarget,
    params: { projectId: string; lastSeenSeq?: number; clientId?: string },
    onEvent: (envelope: EventEnvelope) => void
  ): { close: () => void } {
    const controller = new AbortController();
    let closed = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let cursorSeq = Math.max(0, params.lastSeenSeq ?? 0);

    const startRpcFallback = (): void => {
      if (closed) return;
      const pollOnce = async (): Promise<void> => {
        if (closed) return;
        try {
          const res = await this.callRpc<{ events?: EventEnvelope[]; latestSeq?: number }>(
            endpoint,
            'session.subscribe',
            {
              projectId: params.projectId,
              afterSeq: cursorSeq
            },
            controller.signal
          );
          for (const ev of res?.events ?? []) {
            if (ev.seq > cursorSeq) {
              cursorSeq = ev.seq;
              onEvent(ev);
            }
          }
          if (typeof res?.latestSeq === 'number' && res.latestSeq > cursorSeq) {
            cursorSeq = res.latestSeq;
          }
        } catch {
          // Stop quiet fallback polling if method is unsupported or host goes offline.
          return;
        }
        if (!closed) {
          pollTimer = setTimeout(() => {
            void pollOnce();
          }, 1_200);
        }
      };
      void pollOnce();
    };

    const runSse = async (): Promise<void> => {
      const baseUrl = this.buildBaseUrl(endpoint);
      const query = new URLSearchParams();
      query.set('projectId', params.projectId);
      query.set('lastSeenSeq', String(cursorSeq));
      if (params.clientId) {
        query.set('clientId', params.clientId);
      }
      const headers: Record<string, string> = {
        Accept: 'text/event-stream'
      };
      if (endpoint.token.trim()) {
        headers.Authorization = `Bearer ${endpoint.token.trim()}`;
      }
      try {
        const res = await this.fetchImpl(`${baseUrl}/events?${query.toString()}`, {
          method: 'GET',
          headers,
          signal: controller.signal
        });
        if (!res.ok) {
          startRpcFallback();
          return;
        }
        for await (const frame of readUniversalSseEvents(res, controller.signal)) {
          if (closed) break;
          if (!frame.data || frame.data === '[DONE]') continue;
          try {
            const parsed = JSON.parse(frame.data) as EventEnvelope;
            if (parsed && typeof parsed === 'object' && typeof parsed.seq === 'number') {
              if (parsed.seq > cursorSeq) {
                cursorSeq = parsed.seq;
              }
              onEvent(parsed);
            }
          } catch {
            // Skip keepalive or non-envelope frames.
          }
        }
      } catch {
        if (!closed && !controller.signal.aborted) {
          startRpcFallback();
        }
      }
    };

    void runSse();

    return {
      close: () => {
        closed = true;
        if (pollTimer !== null) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        controller.abort();
      }
    };
  }
}

function normalizeSemverTuple(raw: string): [number, number, number] {
  const cleaned = raw.trim().replace(/^v/i, '').split('-')[0] ?? '0.0.0';
  const parts = cleaned.split('.');
  const major = Number.parseInt(parts[0] ?? '0', 10);
  const minor = Number.parseInt(parts[1] ?? '0', 10);
  const patch = Number.parseInt(parts[2] ?? '0', 10);
  return [
    Number.isFinite(major) ? major : 0,
    Number.isFinite(minor) ? minor : 0,
    Number.isFinite(patch) ? patch : 0
  ];
}

export function compareSemverVersions(a: string, b: string): number {
  const [aMaj, aMin, aPat] = normalizeSemverTuple(a);
  const [bMaj, bMin, bPat] = normalizeSemverTuple(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

/**
 * Queries GitHub Releases (`yoyoweny/Fugue`) for the latest Android `.apk` asset
 * and compares semantic versions against the installed app version.
 */
export async function checkGitHubAndroidRelease(
  currentVersion: string = MOBILE_APP_VERSION,
  fetchImpl?: MobileFetchLike
): Promise<AndroidReleaseUpdateInfo> {
  const fetcher: MobileFetchLike =
    fetchImpl ?? ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
  const cleanCurrent = currentVersion.trim().replace(/^v/i, '') || MOBILE_APP_VERSION;

  const res = await fetcher(GITHUB_LATEST_RELEASE_URL, {
    method: 'GET',
    headers: {
      Accept: 'application/vnd.github+json'
    }
  });

  if (!res.ok) {
    throw new Error(`GitHub release check failed (${res.status})`);
  }

  const data = (await res.json()) as {
    tag_name?: string;
    html_url?: string;
    body?: string;
    assets?: Array<{
      name?: string;
      browser_download_url?: string;
      size?: number;
      content_type?: string;
    }>;
  };

  const latestRaw = (data.tag_name ?? cleanCurrent).trim().replace(/^v/i, '');
  const hasUpdate = compareSemverVersions(latestRaw, cleanCurrent) > 0;
  const apkAsset = (data.assets ?? []).find(
    (asset) =>
      Boolean(asset.browser_download_url) &&
      ((asset.name ?? '').toLowerCase().endsWith('.apk') ||
        asset.content_type === 'application/vnd.android.package-archive')
  );

  return {
    hasUpdate,
    currentVersion: cleanCurrent,
    latestVersion: latestRaw,
    ...(apkAsset?.browser_download_url ? { apkDownloadUrl: apkAsset.browser_download_url } : {}),
    ...(typeof apkAsset?.size === 'number' && Number.isFinite(apkAsset.size)
      ? { apkSizeBytes: apkAsset.size }
      : {}),
    releaseUrl: data.html_url || 'https://github.com/yoyoweny/Fugue/releases',
    ...(typeof data.body === 'string' && data.body.trim()
      ? { releaseNotes: data.body.trim() }
      : {})
  };
}
