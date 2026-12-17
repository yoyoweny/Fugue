import { randomUUID } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  ALL_CLOUD_SYNC_DOMAINS,
  ALL_CLOUD_SYNC_ITEM_KINDS,
  type CloudAuthSession,
  type CloudDeltaPushRequest,
  type CloudDevicePlatform,
  type CloudPushTokenRegistration,
  type CloudSyncConversationEventType,
  type CloudSyncDomain,
  type CloudSyncEventPushInput,
  type CloudSyncItemKind,
  type CloudSyncItemPushInput,
  type CloudSyncPushRequest,
  type CloudUserProfile,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import { getEnabledAuthProviders, loadCloudConfigFromEnv } from './config.js';
import { createDefaultEmailSender } from './email-sender.js';
import {
  generateOpaqueToken,
  generateSixDigitOtp,
  hashPassword,
  sha256Hex,
  signAccessToken,
  timingSafeEqualStrings,
  verifyAccessToken,
  verifyPassword
} from './jwt-tokens.js';
import {
  buildOAuthAuthorizeUrl,
  DefaultOAuthVerifier
} from './oauth-providers.js';
import { DefaultPushGateway } from './push-gateway.js';
import { CloudRelayHub } from './relay-hub.js';
import { SqliteCloudStore } from './store.js';
import {
  CloudHttpError,
  type CloudServerConfig,
  type CloudStore,
  type EmailOtpSender,
  type OAuthProvider,
  type OAuthVerifier,
  type PushSender
} from './types.js';
import { rejectUpgrade, upgradeToWebSocket } from './ws-server.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SYNC_DOMAIN_SET = new Set<string>(ALL_CLOUD_SYNC_DOMAINS);
const SYNC_ITEM_KIND_SET = new Set<string>(ALL_CLOUD_SYNC_ITEM_KINDS);
const SYNC_EVENT_TYPE_SET = new Set<string>([
  'message.user',
  'message.assistant_result',
  'conversation.deleted'
]);
const OAUTH_PROVIDER_SET = new Set<string>(['github', 'google', 'apple']);
const DEVICE_PLATFORM_SET = new Set<string>(ALL_CLOUD_DEVICE_PLATFORMS);
const PUSH_PLATFORM_SET = new Set<string>(['ios', 'android', 'harmonyos']);
const PUSH_PROVIDER_SET = new Set<string>(['apns', 'fcm', 'expo', 'pushkit']);

export type CloudServerConfigOverrides = Partial<
  Omit<CloudServerConfig, 'oauth' | 'email' | 'push'>
> & {
  oauth?: Partial<CloudServerConfig['oauth']>;
  email?: Partial<CloudServerConfig['email']>;
  push?: {
    apns?: Partial<CloudServerConfig['push']['apns']>;
    fcm?: Partial<CloudServerConfig['push']['fcm']>;
    expo?: Partial<CloudServerConfig['push']['expo']>;
  };
};

export interface FugueCloudServerOptions {
  config?: CloudServerConfigOverrides;
  store?: CloudStore;
  oauthVerifier?: OAuthVerifier;
  emailSender?: EmailOtpSender;
  pushSender?: PushSender;
  onEmailDevCode?: (message: { email: string; code: string; expiresInSec: number }) => void;
  onPushError?: (err: unknown) => void;
}

function mergeConfig(overrides?: CloudServerConfigOverrides): CloudServerConfig {
  const base = loadCloudConfigFromEnv();
  if (!overrides) {
    return base;
  }
  const mergedNodeEnv = overrides.nodeEnv ?? base.nodeEnv;
  const allowDevCodeHint =
    mergedNodeEnv === 'production'
      ? false
      : (overrides.allowDevCodeHint ?? base.allowDevCodeHint);

  return {
    ...base,
    ...overrides,
    nodeEnv: mergedNodeEnv,
    allowDevCodeHint,
    oauth: {
      github: { ...base.oauth.github, ...overrides.oauth?.github },
      google: { ...base.oauth.google, ...overrides.oauth?.google },
      apple: { ...base.oauth.apple, ...overrides.oauth?.apple }
    },
    email: {
      ...base.email,
      ...overrides.email
    },
    push: {
      apns: { ...base.push.apns, ...overrides.push?.apns },
      fcm: { ...base.push.fcm, ...overrides.push?.fcm },
      expo: { ...base.push.expo, ...overrides.push?.expo }
    }
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderOAuthCallbackHtml(params: {
  ok: boolean;
  title: string;
  message: string;
  provider?: OAuthProvider;
  email?: string;
}): string {
  const title = escapeHtml(params.title);
  const message = escapeHtml(params.message);
  const metaLine =
    params.ok && params.email
      ? `<p class="meta">Signed in as <strong>${escapeHtml(params.email)}</strong>${params.provider ? ` (${escapeHtml(params.provider)})` : ''}</p>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1115; color: #f3f4f6; margin: 0; display: grid; place-items: center; min-height: 100vh; }
    main { max-width: 420px; padding: 32px; background: #171a21; border: 1px solid #262b36; border-radius: 14px; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 12px; color: ${params.ok ? '#f9fafb' : '#fca5a5'}; }
    p { font-size: 14px; line-height: 1.5; color: #9ca3af; margin: 0 0 10px; }
    .meta { color: #d1d5db; }
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    ${metaLine}
    <p>${message}</p>
  </main>
</body>
</html>`;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateEnvelope(raw: unknown): E2eeEncryptedEnvelope {
  if (!raw || typeof raw !== 'object') {
    throw new CloudHttpError(400, 'invalid_envelope', 'Missing E2EE envelope object');
  }
  const env = raw as Record<string, unknown>;
  if (env.version !== 1) {
    throw new CloudHttpError(400, 'invalid_envelope', 'Unsupported E2EE envelope version');
  }
  if (
    !isNonEmptyString(env.kdfSaltBase64) ||
    !isNonEmptyString(env.ivBase64) ||
    !isNonEmptyString(env.ciphertextBase64) ||
    !isNonEmptyString(env.authTagBase64) ||
    !isNonEmptyString(env.keyFingerprint) ||
    !isNonEmptyString(env.updatedByDeviceId)
  ) {
    throw new CloudHttpError(
      400,
      'invalid_envelope',
      'E2EE envelope is missing required cryptographic fields'
    );
  }
  if (
    typeof env.revision !== 'number' ||
    !Number.isFinite(env.revision) ||
    env.revision < 0 ||
    typeof env.updatedAt !== 'number' ||
    !Number.isFinite(env.updatedAt)
  ) {
    throw new CloudHttpError(
      400,
      'invalid_envelope',
      'E2EE envelope revision and updatedAt must be valid numbers'
    );
  }
  return {
    version: 1,
    kdfSaltBase64: env.kdfSaltBase64.trim(),
    ivBase64: env.ivBase64.trim(),
    ciphertextBase64: env.ciphertextBase64.trim(),
    authTagBase64: env.authTagBase64.trim(),
    keyFingerprint: env.keyFingerprint.trim(),
    revision: Math.floor(env.revision),
    updatedAt: env.updatedAt,
    updatedByDeviceId: env.updatedByDeviceId.trim()
  };
}

function requireNonEmptyString(
  value: unknown,
  code: string,
  message: string
): string {
  if (!isNonEmptyString(value)) {
    throw new CloudHttpError(400, code, message);
  }
  return value.trim();
}

function requireFiniteNumber(
  value: unknown,
  code: string,
  message: string
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CloudHttpError(400, code, message);
  }
  return value;
}

function parseQueryInt(
  raw: string | null,
  fallback: number,
  options: { min: number; code: string; message: string }
): number {
  if (raw === null) {
    return fallback;
  }
  const trimmed = raw.trim();
  const parsed = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < options.min) {
    throw new CloudHttpError(400, options.code, options.message);
  }
  return parsed;
}

function parseDeltaPushItem(raw: unknown): CloudSyncItemPushInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CloudHttpError(
      400,
      'invalid_delta_item',
      'Each delta sync item must be an object'
    );
  }
  const item = raw as Record<string, unknown>;
  if (typeof item.itemKind !== 'string' || !SYNC_ITEM_KIND_SET.has(item.itemKind)) {
    throw new CloudHttpError(
      400,
      'invalid_delta_item',
      'Delta sync item has an invalid or missing itemKind'
    );
  }
  const itemKey = requireNonEmptyString(
    item.itemKey,
    'invalid_delta_item',
    'Delta sync item requires a non-empty itemKey'
  );
  const calibratedTsMs = requireFiniteNumber(
    item.calibratedTsMs,
    'invalid_delta_item',
    'Delta sync item requires a finite calibratedTsMs'
  );
  const deviceId = requireNonEmptyString(
    item.deviceId,
    'invalid_delta_item',
    'Delta sync item requires a non-empty deviceId'
  );
  if (item.deleted !== undefined && typeof item.deleted !== 'boolean') {
    throw new CloudHttpError(
      400,
      'invalid_delta_item',
      'Delta sync item deleted flag must be a boolean'
    );
  }
  return {
    itemKind: item.itemKind as CloudSyncItemKind,
    itemKey,
    calibratedTsMs,
    deviceId,
    ...(typeof item.deleted === 'boolean' ? { deleted: item.deleted } : {}),
    envelope: validateEnvelope(item.envelope)
  };
}

function parseDeltaPushEvent(raw: unknown): CloudSyncEventPushInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CloudHttpError(
      400,
      'invalid_delta_event',
      'Each delta sync event must be an object'
    );
  }
  const ev = raw as Record<string, unknown>;
  const eventId = requireNonEmptyString(
    ev.eventId,
    'invalid_delta_event',
    'Delta sync event requires a non-empty eventId'
  );
  const conversationId = requireNonEmptyString(
    ev.conversationId,
    'invalid_delta_event',
    'Delta sync event requires a non-empty conversationId'
  );
  if (typeof ev.eventType !== 'string' || !SYNC_EVENT_TYPE_SET.has(ev.eventType)) {
    throw new CloudHttpError(
      400,
      'invalid_delta_event',
      'Delta sync event has an invalid or missing eventType'
    );
  }
  const calibratedTsMs = requireFiniteNumber(
    ev.calibratedTsMs,
    'invalid_delta_event',
    'Delta sync event requires a finite calibratedTsMs'
  );
  const deviceId = requireNonEmptyString(
    ev.deviceId,
    'invalid_delta_event',
    'Delta sync event requires a non-empty deviceId'
  );
  return {
    eventId,
    conversationId,
    eventType: ev.eventType as CloudSyncConversationEventType,
    calibratedTsMs,
    deviceId,
    envelope: validateEnvelope(ev.envelope)
  };
}

function parseDeltaPushRequest(raw: Record<string, unknown>): CloudDeltaPushRequest {
  const deviceId = requireNonEmptyString(
    raw.deviceId,
    'invalid_delta_push',
    'deviceId must be a non-empty string'
  );
  const clientSentAtMs = requireFiniteNumber(
    raw.clientSentAtMs,
    'invalid_delta_push',
    'clientSentAtMs must be a finite number'
  );
  let items: CloudSyncItemPushInput[] | undefined;
  if (raw.items !== undefined) {
    if (!Array.isArray(raw.items)) {
      throw new CloudHttpError(400, 'invalid_delta_push', 'items must be an array');
    }
    items = raw.items.map(parseDeltaPushItem);
  }
  let events: CloudSyncEventPushInput[] | undefined;
  if (raw.events !== undefined) {
    if (!Array.isArray(raw.events)) {
      throw new CloudHttpError(400, 'invalid_delta_push', 'events must be an array');
    }
    events = raw.events.map(parseDeltaPushEvent);
  }
  return {
    deviceId,
    clientSentAtMs,
    ...(items !== undefined ? { items } : {}),
    ...(events !== undefined ? { events } : {})
  };
}

export class FugueCloudServer {
  readonly config: CloudServerConfig;
  readonly store: CloudStore;
  readonly relayHub: CloudRelayHub;
  private readonly oauthVerifier: OAuthVerifier;
  private readonly emailSender: EmailOtpSender;
  private readonly pushSender: PushSender;
  private readonly ownsStore: boolean;
  private readonly httpServer: Server;
  private actualPort = 0;

  constructor(options: FugueCloudServerOptions = {}) {
    this.config = mergeConfig(options.config);
    this.ownsStore = !options.store;
    this.store = options.store ?? new SqliteCloudStore(this.config.dbPath);
    this.oauthVerifier = options.oauthVerifier ?? new DefaultOAuthVerifier(this.config);
    this.emailSender =
      options.emailSender ??
      createDefaultEmailSender(this.config, {
        ...(options.onEmailDevCode ? { onDevEmail: options.onEmailDevCode } : {})
      });
    this.pushSender = options.pushSender ?? new DefaultPushGateway(this.config);
    this.relayHub = new CloudRelayHub(this.store, this.pushSender, {
      heartbeatIntervalMs: this.config.wsHeartbeatIntervalMs,
      maxDevicesPerUser: this.config.maxDevicesPerUser,
      ...(options.onPushError ? { onPushError: options.onPushError } : {})
    });

    this.httpServer = createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.httpServer.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  get port(): number {
    return this.actualPort;
  }

  get baseUrl(): string {
    if (this.config.publicBaseUrl) {
      return this.config.publicBaseUrl;
    }
    const host =
      this.config.host === '0.0.0.0' || this.config.host === '::'
        ? '127.0.0.1'
        : this.config.host;
    return `http://${host}:${this.actualPort}`;
  }

  async start(): Promise<{ host: string; port: number; baseUrl: string }> {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.httpServer.off('error', onError);
        const addr = this.httpServer.address() as AddressInfo | null;
        this.actualPort = addr?.port ?? this.config.port;
        resolve();
      };
      this.httpServer.once('error', onError);
      this.httpServer.once('listening', onListening);
      this.httpServer.listen(this.config.port, this.config.host);
    });
    return {
      host: this.config.host,
      port: this.actualPort,
      baseUrl: this.baseUrl
    };
  }

  async stop(): Promise<void> {
    this.relayHub.closeAll();
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => {
        resolve();
      });
    });
    if (this.ownsStore) {
      this.store.close();
    }
  }

  private resolveRequestBaseUrl(req: IncomingMessage): string {
    if (this.config.publicBaseUrl) {
      return this.config.publicBaseUrl;
    }
    const forwardedProto = req.headers['x-forwarded-proto'];
    const proto =
      typeof forwardedProto === 'string' && forwardedProto.trim().length > 0
        ? forwardedProto.split(',')[0]?.trim() || 'http'
        : 'http';
    const host = req.headers.host;
    if (typeof host === 'string' && host.trim().length > 0) {
      return `${proto}://${host.trim()}`;
    }
    return this.baseUrl;
  }

  private writeCorsHeaders(res: ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', this.config.corsOrigin);
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, PATCH, DELETE, OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Accept'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }

  private sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
    this.writeCorsHeaders(res);
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
  }

  private sendHtml(res: ServerResponse, statusCode: number, html: string): void {
    this.writeCorsHeaders(res);
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'"
    );
    res.setHeader('Cache-Control', 'no-store');
    res.end(html);
  }

  private async readRawBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > this.config.maxJsonBodyBytes) {
        throw new CloudHttpError(
          413,
          'payload_too_large',
          'Request body exceeds maximum allowed size'
        );
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  private async readJsonBody<T = Record<string, unknown>>(
    req: IncomingMessage,
    options: { allowEmpty?: boolean } = {}
  ): Promise<T> {
    const raw = await this.readRawBody(req);
    const trimmed = raw.trim();
    if (!trimmed) {
      if (options.allowEmpty) {
        return {} as T;
      }
      throw new CloudHttpError(400, 'invalid_json', 'Request body is required');
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected JSON object');
      }
      return parsed as T;
    } catch {
      throw new CloudHttpError(400, 'invalid_json', 'Malformed JSON request body');
    }
  }

  private extractBearerToken(req: IncomingMessage): string | null {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string') {
      return null;
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    return match?.[1]?.trim() || null;
  }

  private authenticateRequest(req: IncomingMessage): CloudUserProfile {
    const token = this.extractBearerToken(req);
    if (!token) {
      throw new CloudHttpError(401, 'unauthorized', 'Missing Bearer access token');
    }
    const claims = verifyAccessToken(token, this.config.jwtSigningKey);
    if (!claims) {
      throw new CloudHttpError(
        401,
        'invalid_token',
        'Invalid or expired access token'
      );
    }
    const user = this.store.getUserById(claims.sub);
    if (!user) {
      throw new CloudHttpError(401, 'user_not_found', 'User account no longer exists');
    }
    return user;
  }

  private issueSession(
    user: CloudUserProfile,
    req: IncomingMessage,
    deviceId?: string,
    existingFamilyId?: string
  ): { session: CloudAuthSession; refreshToken: string } {
    const now = Date.now();
    const access = signAccessToken(
      { sub: user.userId, email: user.email },
      this.config.jwtSigningKey,
      this.config.accessTokenTtlSec,
      now
    );
    const refreshToken = generateOpaqueToken(32);
    const familyId = existingFamilyId ?? randomUUID();
    this.store.createRefreshToken({
      tokenHash: sha256Hex(refreshToken),
      userId: user.userId,
      familyId,
      ...(deviceId ? { deviceId } : {}),
      expiresAt: now + this.config.refreshTokenTtlSec * 1000,
      now
    });

    const session: CloudAuthSession = {
      accessToken: access.token,
      refreshToken,
      expiresAt: access.expiresAt,
      serverUrl: this.resolveRequestBaseUrl(req),
      user
    };
    return { session, refreshToken };
  }

  private handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): void {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/v1/relay') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const token =
      this.extractBearerToken(req) ?? url.searchParams.get('token')?.trim() ?? null;
    if (!token) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const claims = verifyAccessToken(token, this.config.jwtSigningKey);
    if (!claims) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const user = this.store.getUserById(claims.sub);
    if (!user) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const ws = upgradeToWebSocket(req, socket, head, {
      maxPayloadBytes: this.config.maxWsPayloadBytes
    });
    if (!ws) {
      return;
    }
    this.relayHub.attachConnection(user.userId, ws);
  }

  private async handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    if (req.method === 'OPTIONS') {
      this.writeCorsHeaders(res);
      res.statusCode = 204;
      res.end();
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    try {
      if (method === 'GET' && (path === '/healthz' || path === '/v1/health')) {
        this.sendJson(res, 200, {
          ok: true,
          service: '@fugue/cloud',
          version: '0.8.0',
          providers: getEnabledAuthProviders(this.config)
        });
        return;
      }

      if (method === 'GET' && path === '/v1/time') {
        this.sendJson(res, 200, {
          serverTimeMs: Date.now()
        });
        return;
      }

      if (method === 'GET' && path === '/v1/auth/providers') {
        this.sendJson(res, 200, {
          providers: getEnabledAuthProviders(this.config)
        });
        return;
      }

      if (method === 'POST' && path === '/v1/auth/email/request-code') {
        await this.handleEmailRequestCode(req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/email/verify') {
        await this.handleEmailVerify(req, res);
        return;
      }

      const oauthStartMatch = /^\/v1\/auth\/oauth\/([a-z]+)\/start$/.exec(path);
      if (method === 'GET' && oauthStartMatch?.[1]) {
        this.handleOAuthStart(oauthStartMatch[1], url, req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/oauth/start') {
        await this.handleOAuthStartPost(req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/oauth/complete') {
        await this.handleOAuthCompletePost(req, res);
        return;
      }

      const oauthCallbackMatch = /^\/v1\/auth\/oauth\/([a-z]+)\/callback$/.exec(path);
      if (
        (method === 'GET' || method === 'POST') &&
        oauthCallbackMatch?.[1]
      ) {
        await this.handleOAuthCallback(oauthCallbackMatch[1], url, req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/pair/create') {
        await this.handlePairCreate(req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/pair/redeem') {
        await this.handlePairRedeem(req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/refresh') {
        await this.handleRefresh(req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/auth/logout') {
        await this.handleLogout(req, res);
        return;
      }

      if (method === 'GET' && path === '/v1/me') {
        const user = this.authenticateRequest(req);
        this.sendJson(res, 200, { user });
        return;
      }

      if (method === 'GET' && path === '/v1/devices') {
        const user = this.authenticateRequest(req);
        this.sendJson(res, 200, {
          devices: this.relayHub.listDevicesWithPresence(user.userId)
        });
        return;
      }

      const deleteDeviceMatch = /^\/v1\/devices\/([^/]+)$/.exec(path);
      if (method === 'DELETE' && deleteDeviceMatch?.[1]) {
        const user = this.authenticateRequest(req);
        let deviceId = '';
        try {
          deviceId = decodeURIComponent(deleteDeviceMatch[1]).trim();
        } catch {
          throw new CloudHttpError(400, 'invalid_device_id', 'Malformed deviceId encoding');
        }
        if (!deviceId) {
          throw new CloudHttpError(400, 'invalid_device_id', 'Missing deviceId');
        }
        const deleted = this.store.deleteDevice(user.userId, deviceId);
        if (!deleted) {
          throw new CloudHttpError(404, 'device_not_found', 'Device not found');
        }
        this.store.revokeDeviceRefreshTokens(user.userId, deviceId, Date.now());
        this.relayHub.disconnectDevice(user.userId, deviceId, 'Device deleted');
        this.sendJson(res, 200, { ok: true, deviceId });
        return;
      }

      if (method === 'GET' && (path === '/v1/sync/pull' || path === '/v1/sync')) {
        this.handleSyncPull(url, req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/sync/push') {
        await this.handleSyncPush(req, res, 409);
        return;
      }

      if (method === 'POST' && path === '/v1/sync') {
        await this.handleSyncPush(req, res, 200);
        return;
      }

      if (method === 'POST' && path === '/v1/delta/push') {
        await this.handleDeltaPush(req, res);
        return;
      }

      if (method === 'GET' && path === '/v1/delta/pull') {
        this.handleDeltaPull(url, req, res);
        return;
      }

      if (method === 'POST' && path === '/v1/push/register') {
        const user = this.authenticateRequest(req);
        const body = await this.readJsonBody<Partial<CloudPushTokenRegistration>>(req);
        if (
          !isNonEmptyString(body.deviceId) ||
          typeof body.platform !== 'string' ||
          !PUSH_PLATFORM_SET.has(body.platform) ||
          typeof body.pushProvider !== 'string' ||
          !PUSH_PROVIDER_SET.has(body.pushProvider) ||
          !isNonEmptyString(body.token)
        ) {
          throw new CloudHttpError(
            400,
            'invalid_push_registration',
            'Valid deviceId, platform, pushProvider, and token are required'
          );
        }
        const registration: CloudPushTokenRegistration = {
          deviceId: body.deviceId.trim(),
          platform: body.platform as CloudPushTokenRegistration['platform'],
          pushProvider:
            body.pushProvider as CloudPushTokenRegistration['pushProvider'],
          token: body.token.trim()
        };
        this.store.upsertPushToken(user.userId, registration, Date.now());
        this.sendJson(res, 200, { ok: true, registration });
        return;
      }

      if (method === 'DELETE' && path === '/v1/push/register') {
        const user = this.authenticateRequest(req);
        const body = await this.readJsonBody<{
          deviceId?: unknown;
          pushProvider?: unknown;
        }>(req, { allowEmpty: true });
        const deviceIdRaw =
          url.searchParams.get('deviceId') ??
          (typeof body.deviceId === 'string' ? body.deviceId : '');
        const deviceId = deviceIdRaw.trim();
        if (!deviceId) {
          throw new CloudHttpError(400, 'invalid_device_id', 'deviceId is required');
        }
        const providerRaw =
          url.searchParams.get('pushProvider') ??
          (typeof body.pushProvider === 'string' ? body.pushProvider : undefined);
        let pushProvider: CloudPushTokenRegistration['pushProvider'] | undefined;
        if (providerRaw && providerRaw.trim().length > 0) {
          const trimmed = providerRaw.trim();
          if (!PUSH_PROVIDER_SET.has(trimmed)) {
            throw new CloudHttpError(
              400,
              'invalid_push_provider',
              `Unsupported pushProvider: ${trimmed}`
            );
          }
          pushProvider = trimmed as CloudPushTokenRegistration['pushProvider'];
        }
        const deleted = this.store.deletePushTokens(
          user.userId,
          deviceId,
          pushProvider
        );
        this.sendJson(res, 200, { ok: true, deleted });
        return;
      }

      this.sendJson(res, 404, {
        error: 'not_found',
        message: `Route not found: ${method} ${path}`
      });
    } catch (err) {
      if (err instanceof CloudHttpError) {
        this.sendJson(res, err.statusCode, {
          error: err.code,
          message: err.message,
          ...(err.details ? err.details : {})
        });
        return;
      }
      this.sendJson(res, 500, {
        error: 'internal_error',
        message: err instanceof Error ? err.message : 'Internal server error'
      });
    }
  }

  private async handleEmailRequestCode(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const body = await this.readJsonBody<{ email?: unknown }>(req);
    const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL_REGEX.test(rawEmail)) {
      throw new CloudHttpError(400, 'invalid_email', 'Please provide a valid email address');
    }

    const now = Date.now();
    const existing = this.store.getEmailOtp(rawEmail);
    let windowStartedAt = now;
    let sendCountInWindow = 1;

    if (existing && now - existing.windowStartedAt < this.config.emailOtpWindowMs) {
      if (existing.sendCountInWindow >= this.config.emailOtpMaxSendsPerWindow) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil(
            (existing.windowStartedAt + this.config.emailOtpWindowMs - now) / 1000
          )
        );
        res.setHeader('Retry-After', String(retryAfterSec));
        throw new CloudHttpError(
          429,
          'rate_limited',
          'Too many verification code requests. Please try again later.',
          { retryAfterSec }
        );
      }
      windowStartedAt = existing.windowStartedAt;
      sendCountInWindow = existing.sendCountInWindow + 1;
    }

    const code = generateSixDigitOtp();
    const codeHash = sha256Hex(`${rawEmail}:${code}`);
    const expiresInSec = this.config.emailOtpTtlSec;

    await this.emailSender.sendOtp({
      email: rawEmail,
      code,
      expiresInSec
    });

    this.store.upsertEmailOtp({
      email: rawEmail,
      codeHash,
      expiresAt: now + expiresInSec * 1000,
      attempts: 0,
      windowStartedAt,
      sendCountInWindow,
      updatedAt: now
    });

    this.sendJson(res, 200, {
      ok: true,
      expiresInSec,
      ...(this.config.allowDevCodeHint ? { devCodeHint: code } : {})
    });
  }

  private async handleEmailVerify(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const body = await this.readJsonBody<{
      email?: unknown;
      code?: unknown;
      password?: unknown;
      displayName?: unknown;
      deviceId?: unknown;
    }>(req);

    const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL_REGEX.test(rawEmail)) {
      throw new CloudHttpError(400, 'invalid_email', 'Please provide a valid email address');
    }

    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName =
      typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const deviceId =
      typeof body.deviceId === 'string' && body.deviceId.trim().length > 0
        ? body.deviceId.trim()
        : undefined;
    const deviceName =
      typeof (body as { deviceName?: unknown }).deviceName === 'string'
        ? ((body as { deviceName?: string }).deviceName ?? '').trim() || undefined
        : undefined;
    const platformRaw = (body as { platform?: unknown }).platform;
    const platform =
      typeof platformRaw === 'string' && DEVICE_PLATFORM_SET.has(platformRaw)
        ? (platformRaw as CloudDevicePlatform)
        : undefined;

    if (!code && !password) {
      throw new CloudHttpError(
        400,
        'missing_credentials',
        'Either a verification code or password is required'
      );
    }

    const now = Date.now();
    let user: CloudUserProfile;

    if (code) {
      const otp = this.store.getEmailOtp(rawEmail);
      if (!otp || otp.expiresAt <= now) {
        if (otp) {
          this.store.deleteEmailOtp(rawEmail);
        }
        throw new CloudHttpError(
          401,
          'invalid_or_expired_code',
          'Verification code is invalid or expired'
        );
      }

      if (otp.attempts >= this.config.emailOtpMaxVerifyAttempts) {
        this.store.deleteEmailOtp(rawEmail);
        throw new CloudHttpError(
          429,
          'too_many_attempts',
          'Too many invalid code attempts; please request a new code'
        );
      }

      const candidateHash = sha256Hex(`${rawEmail}:${code}`);
      if (!timingSafeEqualStrings(candidateHash, otp.codeHash)) {
        const attempts = this.store.incrementEmailOtpAttempts(rawEmail, now);
        if (attempts >= this.config.emailOtpMaxVerifyAttempts) {
          this.store.deleteEmailOtp(rawEmail);
        }
        throw new CloudHttpError(
          401,
          'invalid_or_expired_code',
          'Verification code is invalid or expired'
        );
      }

      this.store.deleteEmailOtp(rawEmail);

      if (password && password.length < 8) {
        throw new CloudHttpError(
          400,
          'weak_password',
          'Password must be at least 8 characters'
        );
      }

      const existing = this.store.getUserByEmail(rawEmail);
      if (existing) {
        user = existing.user;
        if (password && !existing.passwordHash) {
          this.store.setUserPasswordHash(user.userId, hashPassword(password));
        }
      } else {
        user = this.store.createUserWithEmail({
          email: rawEmail,
          displayName,
          ...(password ? { passwordHash: hashPassword(password) } : {}),
          now
        });
      }
    } else {
      const existing = this.store.getUserByEmail(rawEmail);
      if (existing) {
        if (!existing.passwordHash) {
          throw new CloudHttpError(
            401,
            'password_not_set',
            'This account does not have a password set; sign in with email code or OAuth first'
          );
        }
        if (!verifyPassword(password, existing.passwordHash)) {
          throw new CloudHttpError(
            401,
            'invalid_credentials',
            'Incorrect email or password'
          );
        }
        user = existing.user;
      } else {
        if (password.length < 8) {
          throw new CloudHttpError(
            400,
            'weak_password',
            'Password must be at least 8 characters'
          );
        }
        user = this.store.createUserWithEmail({
          email: rawEmail,
          displayName,
          passwordHash: hashPassword(password),
          now
        });
      }
    }

    this.recordDeviceMetadataIfAbsent({
      userId: user.userId,
      deviceId,
      deviceName,
      platform,
      now
    });
    const { session } = this.issueSession(user, req, deviceId);
    this.sendJson(res, 200, session);
  }

  private recordDeviceMetadataIfAbsent(params: {
    userId: string;
    deviceId?: string;
    deviceName?: string;
    platform?: CloudDevicePlatform;
    now: number;
  }): void {
    if (!params.deviceId || !params.deviceName || !params.platform) {
      return;
    }
    const existing = this.store.listDevices(params.userId);
    if (existing.some((d) => d.deviceId === params.deviceId)) {
      this.store.touchDeviceLastSeen(params.userId, params.deviceId, params.now);
      return;
    }
    this.store.upsertDevice({
      userId: params.userId,
      deviceId: params.deviceId,
      name: params.deviceName,
      platform: params.platform,
      isHostNode:
        params.platform === 'macos' ||
        params.platform === 'windows' ||
        params.platform === 'linux',
      activeRunCount: 0,
      engines: [],
      maxDevicesPerUser: this.config.maxDevicesPerUser,
      now: params.now
    });
  }

  private handleSyncPull(url: URL, req: IncomingMessage, res: ServerResponse): void {
    const user = this.authenticateRequest(req);
    const domainsRaw = url.searchParams.get('domains');
    let domains: CloudSyncDomain[] | undefined;
    if (domainsRaw && domainsRaw.trim().length > 0) {
      domains = [];
      for (const part of domainsRaw.split(',')) {
        const trimmed = part.trim();
        if (!SYNC_DOMAIN_SET.has(trimmed)) {
          throw new CloudHttpError(
            400,
            'invalid_sync_domain',
            `Invalid sync domain: ${trimmed}`
          );
        }
        domains.push(trimmed as CloudSyncDomain);
      }
    }
    this.sendJson(res, 200, this.store.pullSyncEnvelopes(user.userId, domains));
  }

  private async handleSyncPush(
    req: IncomingMessage,
    res: ServerResponse,
    conflictStatusCode: number
  ): Promise<void> {
    const user = this.authenticateRequest(req);
    const body = await this.readJsonBody<Partial<CloudSyncPushRequest>>(req);
    if (typeof body.domain !== 'string' || !SYNC_DOMAIN_SET.has(body.domain)) {
      throw new CloudHttpError(
        400,
        'invalid_sync_domain',
        'Invalid or missing sync domain'
      );
    }
    if (
      body.expectedRevision !== undefined &&
      (typeof body.expectedRevision !== 'number' ||
        !Number.isInteger(body.expectedRevision) ||
        body.expectedRevision < 0)
    ) {
      throw new CloudHttpError(
        400,
        'invalid_expected_revision',
        'expectedRevision must be a non-negative integer'
      );
    }
    const envelope = validateEnvelope(body.envelope);
    const result = this.store.pushSyncEnvelope(
      user.userId,
      {
        domain: body.domain as CloudSyncDomain,
        ...(body.expectedRevision !== undefined
          ? { expectedRevision: body.expectedRevision }
          : {}),
        envelope
      },
      Date.now()
    );

    if (!result.ok) {
      this.sendJson(res, conflictStatusCode, {
        ok: false,
        domain: result.domain,
        revision: result.revision,
        ...(result.conflictEnvelope
          ? { conflictEnvelope: result.conflictEnvelope }
          : {})
      });
      return;
    }

    if (result.storedEnvelope) {
      this.relayHub.broadcastSyncUpdated(user.userId, {
        type: 'sync.updated',
        domain: result.domain,
        revision: result.revision,
        updatedAt: result.storedEnvelope.updatedAt,
        updatedByDeviceId: result.storedEnvelope.updatedByDeviceId
      });
    }

    this.sendJson(res, 200, {
      ok: true,
      domain: result.domain,
      revision: result.revision
    });
  }

  private async handleDeltaPush(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const user = this.authenticateRequest(req);
    const body = await this.readJsonBody<Record<string, unknown>>(req);
    const request = parseDeltaPushRequest(body);

    const serverTimeMs = Date.now();
    const { response, appliedItems, newEvents } = this.store.pushDelta(
      user.userId,
      request,
      serverTimeMs
    );

    if (appliedItems.length > 0 || newEvents.length > 0) {
      this.relayHub.broadcastSyncDelta(user.userId, {
        type: 'sync.delta',
        serverTimeMs: response.serverTimeMs,
        latestSeq: response.latestSeq,
        sourceDeviceId: request.deviceId,
        ...(appliedItems.length > 0 ? { items: appliedItems } : {}),
        ...(newEvents.length > 0 ? { events: newEvents } : {})
      });
    }

    this.sendJson(res, 200, response);
  }

  private handleDeltaPull(
    url: URL,
    req: IncomingMessage,
    res: ServerResponse
  ): void {
    const user = this.authenticateRequest(req);
    const afterSeq = parseQueryInt(url.searchParams.get('afterSeq'), 0, {
      min: 0,
      code: 'invalid_after_seq',
      message: 'afterSeq must be a non-negative integer'
    });
    const limit = Math.min(
      1000,
      parseQueryInt(url.searchParams.get('limit'), 200, {
        min: 1,
        code: 'invalid_limit',
        message: 'limit must be a positive integer'
      })
    );

    const result = this.store.pullDelta(user.userId, {
      afterSeq,
      limit,
      serverTimeMs: Date.now()
    });
    this.sendJson(res, 200, result);
  }

  private assertOAuthProvider(raw: string): OAuthProvider {
    if (!OAUTH_PROVIDER_SET.has(raw)) {
      throw new CloudHttpError(
        400,
        'unsupported_oauth_provider',
        `Unsupported OAuth provider: ${raw}`
      );
    }
    return raw as OAuthProvider;
  }

  private startOAuthFlow(
    rawProvider: string,
    redirectUriParam: string | undefined,
    req: IncomingMessage
  ): { authorizeUrl: string; state: string } {
    const provider = this.assertOAuthProvider(rawProvider);
    if (redirectUriParam) {
      try {
        new URL(redirectUriParam);
      } catch {
        throw new CloudHttpError(
          400,
          'invalid_redirect_uri',
          'Invalid redirectUri parameter'
        );
      }
    }

    const state = generateOpaqueToken(24);
    const requestBaseUrl = this.resolveRequestBaseUrl(req);
    const authorizeUrl = buildOAuthAuthorizeUrl(provider, state, this.config, {
      ...(redirectUriParam ? { redirectUri: redirectUriParam } : {}),
      requestBaseUrl
    });

    const now = Date.now();
    this.store.createOAuthState({
      state,
      provider,
      ...(redirectUriParam ? { redirectUri: redirectUriParam } : {}),
      expiresAt: now + 10 * 60 * 1000,
      createdAt: now
    });

    return { authorizeUrl, state };
  }

  private handleOAuthStart(
    rawProvider: string,
    url: URL,
    req: IncomingMessage,
    res: ServerResponse
  ): void {
    const redirectUriParam = url.searchParams.get('redirectUri')?.trim() || undefined;
    const result = this.startOAuthFlow(rawProvider, redirectUriParam, req);
    this.sendJson(res, 200, result);
  }

  private async handleOAuthStartPost(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const body = await this.readJsonBody<{
      provider?: unknown;
      redirectUri?: unknown;
    }>(req);
    const rawProvider = typeof body.provider === 'string' ? body.provider.trim() : '';
    const redirectUriParam =
      typeof body.redirectUri === 'string' && body.redirectUri.trim().length > 0
        ? body.redirectUri.trim()
        : undefined;
    const result = this.startOAuthFlow(rawProvider, redirectUriParam, req);
    this.sendJson(res, 200, result);
  }

  private async handleOAuthCompletePost(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const body = await this.readJsonBody<{
      provider?: unknown;
      code?: unknown;
      state?: unknown;
      idToken?: unknown;
      id_token?: unknown;
      redirectUri?: unknown;
      displayName?: unknown;
      deviceId?: unknown;
      deviceName?: unknown;
      platform?: unknown;
    }>(req);
    const provider = this.assertOAuthProvider(
      typeof body.provider === 'string' ? body.provider.trim() : ''
    );
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const state =
      typeof body.state === 'string' && body.state.trim().length > 0
        ? body.state.trim()
        : undefined;
    const idToken =
      typeof body.idToken === 'string' && body.idToken.trim().length > 0
        ? body.idToken.trim()
        : typeof body.id_token === 'string' && body.id_token.trim().length > 0
          ? body.id_token.trim()
          : undefined;
    const redirectUri =
      typeof body.redirectUri === 'string' && body.redirectUri.trim().length > 0
        ? body.redirectUri.trim()
        : undefined;
    const displayNameOverride =
      typeof body.displayName === 'string' && body.displayName.trim().length > 0
        ? body.displayName.trim()
        : undefined;
    const deviceId =
      typeof body.deviceId === 'string' && body.deviceId.trim().length > 0
        ? body.deviceId.trim()
        : undefined;
    const deviceName =
      typeof body.deviceName === 'string' && body.deviceName.trim().length > 0
        ? body.deviceName.trim()
        : undefined;
    const platform =
      typeof body.platform === 'string' && DEVICE_PLATFORM_SET.has(body.platform)
        ? (body.platform as CloudDevicePlatform)
        : undefined;

    const now = Date.now();
    let effectiveRedirectUri = redirectUri;
    if (state) {
      const consumed = this.store.consumeOAuthState(state, provider, now);
      if (!consumed) {
        throw new CloudHttpError(
          400,
          'invalid_oauth_state',
          'OAuth state is invalid, expired, or already used'
        );
      }
      effectiveRedirectUri = effectiveRedirectUri ?? consumed.redirectUri;
    } else if (!idToken) {
      throw new CloudHttpError(
        400,
        'missing_oauth_state',
        'OAuth state is required when completing authorization code flow'
      );
    }

    const identity = await this.oauthVerifier.verifyOAuth({
      provider,
      code,
      ...(idToken ? { idToken } : {}),
      ...(effectiveRedirectUri ? { redirectUri: effectiveRedirectUri } : {})
    });
    const user = this.store.findOrLinkOAuthUser({
      ...identity,
      ...(!identity.displayName && displayNameOverride
        ? { displayName: displayNameOverride }
        : {}),
      now
    });

    this.recordDeviceMetadataIfAbsent({
      userId: user.userId,
      deviceId,
      deviceName,
      platform,
      now
    });

    const { session } = this.issueSession(user, req, deviceId);
    this.sendJson(res, 200, session);
  }

  private async handlePairCreate(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const user = this.authenticateRequest(req);
    const body = await this.readJsonBody<{ targetDeviceId?: unknown }>(req, {
      allowEmpty: true
    });
    const targetDeviceId =
      typeof body.targetDeviceId === 'string' &&
      body.targetDeviceId.trim().length > 0
        ? body.targetDeviceId.trim()
        : undefined;

    const now = Date.now();
    const expiresInSec = 300;
    const expiresAt = now + expiresInSec * 1000;
    const pairingToken = generateOpaqueToken(24);
    this.store.createPairingToken({
      tokenHash: sha256Hex(pairingToken),
      userId: user.userId,
      ...(targetDeviceId ? { targetDeviceId } : {}),
      expiresAt,
      now
    });

    const serverUrl = this.resolveRequestBaseUrl(req);
    const qrParams = new URLSearchParams({
      server: serverUrl,
      token: pairingToken
    });
    if (targetDeviceId) {
      qrParams.set('deviceId', targetDeviceId);
    }

    this.sendJson(res, 200, {
      pairingToken,
      expiresAt,
      expiresInSec,
      serverUrl,
      ...(targetDeviceId ? { targetDeviceId } : {}),
      pairUri: `fugue://pair?${qrParams.toString()}`
    });
  }

  private async handlePairRedeem(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const body = await this.readJsonBody<{
      pairingToken?: unknown;
      deviceName?: unknown;
      deviceId?: unknown;
      platform?: unknown;
    }>(req);
    const pairingToken =
      typeof body.pairingToken === 'string' ? body.pairingToken.trim() : '';
    const deviceName =
      typeof body.deviceName === 'string' ? body.deviceName.trim() : '';
    if (!pairingToken || !deviceName) {
      throw new CloudHttpError(
        400,
        'invalid_pairing_request',
        'pairingToken and deviceName are required'
      );
    }

    const now = Date.now();
    const redeemed = this.store.redeemPairingToken(sha256Hex(pairingToken), now);
    if (!redeemed) {
      throw new CloudHttpError(
        401,
        'invalid_or_expired_pairing_token',
        'Pairing token is invalid, expired, or already used'
      );
    }

    const user = this.store.getUserById(redeemed.userId);
    if (!user) {
      throw new CloudHttpError(401, 'user_not_found', 'User account no longer exists');
    }

    const deviceId =
      typeof body.deviceId === 'string' && body.deviceId.trim().length > 0
        ? body.deviceId.trim()
        : `mobile-${randomUUID()}`;
    const platform =
      typeof body.platform === 'string' && DEVICE_PLATFORM_SET.has(body.platform)
        ? (body.platform as CloudDevicePlatform)
        : 'ios';

    this.recordDeviceMetadataIfAbsent({
      userId: user.userId,
      deviceId,
      deviceName,
      platform,
      now
    });

    const { session } = this.issueSession(user, req, deviceId);
    this.sendJson(res, 200, session);
  }

  private async handleOAuthCallback(
    rawProvider: string,
    url: URL,
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const provider = this.assertOAuthProvider(rawProvider);
    const method = (req.method ?? 'GET').toUpperCase();
    const acceptHeader = (req.headers.accept ?? '').toLowerCase();
    const contentType = (req.headers['content-type'] ?? '').toLowerCase();
    const wantsHtml =
      method === 'GET'
        ? !acceptHeader.includes('application/json')
        : contentType.includes('application/x-www-form-urlencoded') &&
          acceptHeader.includes('text/html');

    let code = '';
    let state: string | undefined;
    let idToken: string | undefined;
    let redirectUri: string | undefined;
    let rawUserPayload: string | undefined;
    let deviceId: string | undefined;
    let oauthError: string | undefined;
    let oauthErrorDescription: string | undefined;

    if (method === 'GET') {
      code = url.searchParams.get('code')?.trim() ?? '';
      state = url.searchParams.get('state')?.trim() || undefined;
      idToken =
        url.searchParams.get('idToken')?.trim() ||
        url.searchParams.get('id_token')?.trim() ||
        undefined;
      redirectUri = url.searchParams.get('redirectUri')?.trim() || undefined;
      oauthError = url.searchParams.get('error')?.trim() || undefined;
      oauthErrorDescription =
        url.searchParams.get('error_description')?.trim() || undefined;
    } else if (contentType.includes('application/x-www-form-urlencoded')) {
      const raw = await this.readRawBody(req);
      const form = new URLSearchParams(raw);
      code = form.get('code')?.trim() ?? '';
      state = form.get('state')?.trim() || undefined;
      idToken =
        form.get('idToken')?.trim() || form.get('id_token')?.trim() || undefined;
      redirectUri = form.get('redirectUri')?.trim() || undefined;
      rawUserPayload = form.get('user')?.trim() || undefined;
      deviceId = form.get('deviceId')?.trim() || undefined;
      oauthError = form.get('error')?.trim() || undefined;
      oauthErrorDescription =
        form.get('error_description')?.trim() || undefined;
    } else {
      const body = await this.readJsonBody<{
        code?: unknown;
        state?: unknown;
        idToken?: unknown;
        id_token?: unknown;
        redirectUri?: unknown;
        user?: unknown;
        deviceId?: unknown;
        error?: unknown;
        error_description?: unknown;
      }>(req);
      code = typeof body.code === 'string' ? body.code.trim() : '';
      state =
        typeof body.state === 'string' && body.state.trim().length > 0
          ? body.state.trim()
          : undefined;
      idToken =
        typeof body.idToken === 'string' && body.idToken.trim().length > 0
          ? body.idToken.trim()
          : typeof body.id_token === 'string' && body.id_token.trim().length > 0
            ? body.id_token.trim()
            : undefined;
      redirectUri =
        typeof body.redirectUri === 'string' && body.redirectUri.trim().length > 0
          ? body.redirectUri.trim()
          : undefined;
      if (typeof body.user === 'string') {
        rawUserPayload = body.user;
      } else if (body.user && typeof body.user === 'object') {
        rawUserPayload = JSON.stringify(body.user);
      }
      deviceId =
        typeof body.deviceId === 'string' && body.deviceId.trim().length > 0
          ? body.deviceId.trim()
          : undefined;
      oauthError =
        typeof body.error === 'string' && body.error.trim().length > 0
          ? body.error.trim()
          : undefined;
      oauthErrorDescription =
        typeof body.error_description === 'string' &&
        body.error_description.trim().length > 0
          ? body.error_description.trim()
          : undefined;
    }

    if (oauthError) {
      const desc = oauthErrorDescription || oauthError;
      if (wantsHtml) {
        this.sendHtml(
          res,
          400,
          renderOAuthCallbackHtml({
            ok: false,
            title: 'Sign-In Cancelled or Denied',
            message: desc
          })
        );
        return;
      }
      throw new CloudHttpError(400, 'oauth_provider_error', desc);
    }

    const now = Date.now();
    let effectiveRedirectUri = redirectUri;

    if (state) {
      const consumed = this.store.consumeOAuthState(state, provider, now);
      if (!consumed) {
        if (wantsHtml) {
          this.sendHtml(
            res,
            400,
            renderOAuthCallbackHtml({
              ok: false,
              title: 'Invalid or Expired Sign-In Session',
              message: 'Please restart sign-in from the Fugue app.'
            })
          );
          return;
        }
        throw new CloudHttpError(
          400,
          'invalid_oauth_state',
          'OAuth state is invalid, expired, or already used'
        );
      }
      effectiveRedirectUri = effectiveRedirectUri ?? consumed.redirectUri;
    } else if (!idToken) {
      throw new CloudHttpError(
        400,
        'missing_oauth_state',
        'OAuth state is required when completing authorization code flow'
      );
    }

    const identity = await this.oauthVerifier.verifyOAuth({
      provider,
      code,
      ...(idToken ? { idToken } : {}),
      ...(effectiveRedirectUri ? { redirectUri: effectiveRedirectUri } : {}),
      ...(rawUserPayload ? { rawUserPayload } : {})
    });

    const user = this.store.findOrLinkOAuthUser({
      ...identity,
      now
    });

    const { session } = this.issueSession(user, req, deviceId);

    if (wantsHtml) {
      this.sendHtml(
        res,
        200,
        renderOAuthCallbackHtml({
          ok: true,
          title: 'Sign-In Successful',
          message: 'You can close this browser window and return to Fugue.',
          provider,
          email: user.email
        })
      );
      return;
    }

    this.sendJson(res, 200, session);
  }

  private async handleRefresh(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const body = await this.readJsonBody<{
      refreshToken?: unknown;
      deviceId?: unknown;
    }>(req);
    const refreshToken =
      typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
    if (!refreshToken) {
      throw new CloudHttpError(
        400,
        'missing_refresh_token',
        'refreshToken is required'
      );
    }

    const now = Date.now();
    const newRefreshToken = generateOpaqueToken(32);
    const rotated = this.store.rotateRefreshToken({
      currentTokenHash: sha256Hex(refreshToken),
      newTokenHash: sha256Hex(newRefreshToken),
      newExpiresAt: now + this.config.refreshTokenTtlSec * 1000,
      now
    });

    if (rotated.status === 'reused') {
      throw new CloudHttpError(
        401,
        'refresh_token_reused',
        'Refresh token reuse detected; session family revoked'
      );
    }
    if (rotated.status === 'invalid') {
      throw new CloudHttpError(
        401,
        'invalid_refresh_token',
        'Refresh token is invalid or expired'
      );
    }

    const user = this.store.getUserById(rotated.userId);
    if (!user) {
      throw new CloudHttpError(401, 'user_not_found', 'User account no longer exists');
    }

    const access = signAccessToken(
      { sub: user.userId, email: user.email },
      this.config.jwtSigningKey,
      this.config.accessTokenTtlSec,
      now
    );

    const session: CloudAuthSession = {
      accessToken: access.token,
      refreshToken: newRefreshToken,
      expiresAt: access.expiresAt,
      serverUrl: this.resolveRequestBaseUrl(req),
      user
    };
    this.sendJson(res, 200, session);
  }

  private async handleLogout(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const body = await this.readJsonBody<{
      refreshToken?: unknown;
      allDevices?: unknown;
      deviceId?: unknown;
    }>(req, { allowEmpty: true });

    const bearerToken = this.extractBearerToken(req);
    const claims = bearerToken
      ? verifyAccessToken(bearerToken, this.config.jwtSigningKey)
      : null;
    const now = Date.now();

    if (body.allDevices === true && claims) {
      this.store.revokeAllUserRefreshTokens(claims.sub, now);
    } else if (typeof body.refreshToken === 'string' && body.refreshToken.trim()) {
      this.store.revokeRefreshToken(sha256Hex(body.refreshToken.trim()), now);
    } else if (!claims) {
      throw new CloudHttpError(
        401,
        'unauthorized',
        'Provide a valid Bearer token or refreshToken to log out'
      );
    }

    if (
      claims &&
      typeof body.deviceId === 'string' &&
      body.deviceId.trim().length > 0
    ) {
      this.relayHub.disconnectDevice(claims.sub, body.deviceId.trim(), 'Logged out');
    }

    this.sendJson(res, 200, { ok: true });
  }
}
