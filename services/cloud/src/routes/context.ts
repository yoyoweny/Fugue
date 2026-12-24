import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  CloudAuthSession,
  CloudDevicePlatform,
  CloudUserProfile
} from '@fugue/protocol';
import { sha256Hex, signAccessToken, verifyAccessToken } from '../jwt-tokens.js';
import { maybeCompressJsonResponse, readHttpBodyWithCompression } from '../http-compression.js';
import type { CloudRelayHub } from '../relay-hub.js';
import {
  CloudHttpError,
  type CloudServerConfig,
  type CloudStore,
  type EmailOtpSender,
  type OAuthProvider,
  type OAuthVerifier
} from '../types.js';

const SAFE_HEADER_HOST_RE = /^[A-Za-z0-9.\-:\[\]]+$/;
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function firstForwardedValue(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') {
    return undefined;
  }
  const first = value.split(',')[0]?.trim();
  return first && first.length > 0 ? first : undefined;
}

function parseCommaHeaderList(raw: string | string[] | undefined): string[] {
  const values = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  const entries: string[] = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0) entries.push(trimmed);
    }
  }
  return entries;
}

function normalizeIpAddress(raw: string | undefined): string {
  if (!raw) {
    return 'unknown';
  }
  let value = raw.trim();
  if (!value) {
    return 'unknown';
  }
  if (value.startsWith('[')) {
    const endBracket = value.indexOf(']');
    if (endBracket > 1) {
      value = value.slice(1, endBracket);
    }
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(value)) {
    value = value.slice(0, value.indexOf(':'));
  }
  if (value.toLowerCase().startsWith('::ffff:')) {
    value = value.slice(7);
  }
  return value.toLowerCase();
}

function parseRfc7239Forwarded(headerValue: string | undefined): {
  proto?: 'http' | 'https';
  host?: string;
} {
  if (!headerValue) {
    return {};
  }
  const firstHop = headerValue.split(',')[0] ?? '';
  let proto: 'http' | 'https' | undefined;
  let host: string | undefined;
  for (const part of firstHop.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim().toLowerCase();
    const v = part.slice(eq + 1).trim().replace(/^"|"$/g, '');
    if (k === 'proto' && (v.toLowerCase() === 'http' || v.toLowerCase() === 'https')) {
      proto = v.toLowerCase() as 'http' | 'https';
    } else if (k === 'host' && SAFE_HEADER_HOST_RE.test(v)) {
      host = v;
    }
  }
  return { ...(proto ? { proto } : {}), ...(host ? { host } : {}) };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderOAuthCallbackHtml(params: {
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

export class CloudRouteContext {
  readonly config: CloudServerConfig;
  readonly store: CloudStore;
  readonly relayHub: CloudRelayHub;
  readonly oauthVerifier: OAuthVerifier;
  readonly emailSender: EmailOtpSender;
  private readonly getFallbackBaseUrl: () => string;

  constructor(deps: {
    config: CloudServerConfig;
    store: CloudStore;
    relayHub: CloudRelayHub;
    oauthVerifier: OAuthVerifier;
    emailSender: EmailOtpSender;
    getFallbackBaseUrl: () => string;
  }) {
    this.config = deps.config;
    this.store = deps.store;
    this.relayHub = deps.relayHub;
    this.oauthVerifier = deps.oauthVerifier;
    this.emailSender = deps.emailSender;
    this.getFallbackBaseUrl = deps.getFallbackBaseUrl;
  }

  resolveRequestBaseUrl(req: IncomingMessage): string {
    if (this.config.publicBaseUrl) {
      return this.config.publicBaseUrl;
    }

    const socketEncrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted);
    let proto: 'http' | 'https' = socketEncrypted ? 'https' : 'http';
    let host = firstForwardedValue(req.headers.host);
    if (host && !SAFE_HEADER_HOST_RE.test(host)) {
      host = undefined;
    }

    if (this.config.trustProxy) {
      const forwardedHeader = Array.isArray(req.headers.forwarded)
        ? req.headers.forwarded[0]
        : req.headers.forwarded;
      const rfc = parseRfc7239Forwarded(forwardedHeader);
      const xProto = firstForwardedValue(req.headers['x-forwarded-proto'])?.toLowerCase();
      if (rfc.proto) {
        proto = rfc.proto;
      } else if (xProto === 'https' || xProto === 'http') {
        proto = xProto;
      }
      const xHost = firstForwardedValue(req.headers['x-forwarded-host']);
      if (rfc.host) {
        host = rfc.host;
      } else if (xHost && SAFE_HEADER_HOST_RE.test(xHost)) {
        host = xHost;
      }
      const xPort = firstForwardedValue(req.headers['x-forwarded-port']);
      if (
        host &&
        xPort &&
        /^\d{1,5}$/.test(xPort) &&
        !host.includes(':') &&
        !((proto === 'https' && xPort === '443') || (proto === 'http' && xPort === '80'))
      ) {
        host = `${host}:${xPort}`;
      }
    }

    if (host) {
      return `${proto}://${host}`;
    }
    return this.getFallbackBaseUrl();
  }

  isHttpsRequest(req: IncomingMessage): boolean {
    return this.resolveRequestBaseUrl(req).startsWith('https://');
  }

  resolveClientIp(req: IncomingMessage): string {
    if (this.config.trustProxy) {
      const explicitHeader = this.config.trustedIpHeader?.trim().toLowerCase();
      if (explicitHeader) {
        const headerIps = parseCommaHeaderList(req.headers[explicitHeader]);
        const explicitIp = headerIps[headerIps.length - 1];
        if (explicitIp) {
          return normalizeIpAddress(explicitIp);
        }
      }
      const xffChain = parseCommaHeaderList(req.headers['x-forwarded-for']);
      if (xffChain.length > 0) {
        const hops = Math.max(1, Math.floor(this.config.trustedProxyHops ?? 1));
        const idx = Math.max(0, xffChain.length - hops);
        return normalizeIpAddress(xffChain[idx]);
      }
    }
    return normalizeIpAddress(req.socket.remoteAddress);
  }

  applySecurityHeaders(req: IncomingMessage, res: ServerResponse): void {
    const reqIdRaw = firstForwardedValue(req.headers['x-request-id']);
    const requestId = reqIdRaw && SAFE_REQUEST_ID_RE.test(reqIdRaw) ? reqIdRaw : randomUUID();
    res.setHeader('X-Request-Id', requestId);

    const configured = this.config.corsOrigin.trim() || '*';
    if (configured === '*') {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else {
      const allowed = configured
        .split(',')
        .map((v) => v.trim())
        .filter((v) => v.length > 0);
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      if (origin && allowed.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
      } else if (allowed[0]) {
        res.setHeader('Access-Control-Allow-Origin', allowed[0]);
      }
      res.setHeader('Vary', 'Origin');
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Accept, If-None-Match, Last-Event-ID, X-Request-Id'
    );
    res.setHeader('Access-Control-Expose-Headers', 'ETag');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (this.isHttpsRequest(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  }

  sendJson(req: IncomingMessage, res: ServerResponse, statusCode: number, body: unknown): void {
    this.applySecurityHeaders(req, res);
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const encoded = Buffer.from(JSON.stringify(body), 'utf8');
    const payload = maybeCompressJsonResponse(req, res, encoded);
    res.end(payload);
  }

  sendHtml(req: IncomingMessage, res: ServerResponse, statusCode: number, html: string): void {
    this.applySecurityHeaders(req, res);
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('Cache-Control', 'no-store');
    res.end(html);
  }

  async readRawBody(req: IncomingMessage): Promise<string> {
    return readHttpBodyWithCompression(req, this.config.maxJsonBodyBytes);
  }

  async readJsonBody<T = Record<string, unknown>>(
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

  extractBearerToken(req: IncomingMessage): string | null {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string') {
      return null;
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    return match?.[1]?.trim() || null;
  }

  authenticateRequest(req: IncomingMessage): CloudUserProfile {
    const token = this.extractBearerToken(req);
    if (!token) {
      throw new CloudHttpError(401, 'unauthorized', 'Missing Bearer access token');
    }
    const claims = verifyAccessToken(token, this.config.jwtSigningKey);
    if (!claims) {
      throw new CloudHttpError(401, 'invalid_token', 'Invalid or expired access token');
    }
    const user = this.store.getUserById(claims.sub);
    if (!user) {
      throw new CloudHttpError(401, 'user_not_found', 'User account no longer exists');
    }
    return user;
  }

  issueSession(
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
    const refreshToken = generateOpaqueTokenForContext();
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

  recordDeviceMetadataIfAbsent(params: {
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
}

import { generateOpaqueToken } from '../jwt-tokens.js';

function generateOpaqueTokenForContext(): string {
  return generateOpaqueToken(32);
}
