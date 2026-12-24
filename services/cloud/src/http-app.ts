import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { getEnabledAuthProviders } from './config.js';
import { handleGetAgentsManifest } from './agents-manifest.js';
import { verifyAccessToken } from './jwt-tokens.js';
import {
  handleEmailRequestCode,
  handleEmailVerify
} from './routes/auth-routes.js';
import {
  handleDeleteAccount,
  handleLogout,
  handlePairCreate,
  handlePairRedeem,
  handleRefresh
} from './routes/session-routes.js';
import type { CloudRouteContext } from './routes/context.js';
import { handleDeleteDevice, handleListDevices } from './routes/devices-routes.js';
import {
  handleOAuthCallback,
  handleOAuthCompletePost,
  handleOAuthStart,
  handleOAuthStartPost
} from './routes/oauth-routes.js';
import { handlePushRegister, handlePushUnregister } from './routes/push-routes.js';
import {
  handleDeltaPull,
  handleDeltaPush,
  handleSyncPull,
  handleSyncPush
} from './routes/sync-routes.js';
import { parseQueryInt } from './routes/validators.js';
import { CloudHttpError } from './types.js';
import { rejectUpgrade, upgradeToWebSocket } from './ws-server.js';

function parseOptionalAfterSeq(
  rawQuery: string | null,
  rawHeader?: string | string[]
): number | undefined {
  const headerStr = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const candidate = rawQuery ?? headerStr ?? null;
  if (candidate === null || candidate.trim().length === 0) {
    return undefined;
  }
  return parseQueryInt(candidate, 0, {
    min: 0,
    code: 'invalid_after_seq',
    message: 'afterSeq / Last-Event-ID must be a non-negative integer'
  });
}

function tryParseRequestUrl(rawUrl: string | undefined): URL | null {
  try {
    return new URL(rawUrl ?? '/', 'http://127.0.0.1');
  } catch {
    return null;
  }
}

export function handleCloudUpgrade(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer
): void {
  socket.on('error', () => {
    // Guard against abrupt TCP/TLS RSTs prior to handshake completion.
  });

  try {
    const url = tryParseRequestUrl(req.url);
    if (!url) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== '/v1/relay') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const token =
      ctx.extractBearerToken(req) ?? url.searchParams.get('token')?.trim() ?? null;
    if (!token) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const claims = verifyAccessToken(token, ctx.config.jwtSigningKey);
    if (!claims) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const user = ctx.store.getUserById(claims.sub);
    if (!user) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const rawAfterSeq = url.searchParams.get('afterSeq');
    let afterSeq: number | undefined;
    if (rawAfterSeq !== null && rawAfterSeq.trim().length > 0) {
      const parsed = Number(rawAfterSeq.trim());
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        rejectUpgrade(socket, 400, 'Bad Request');
        return;
      }
      afterSeq = parsed;
    }

    const clientIp = ctx.resolveClientIp(req);
    const admission = ctx.relayHub.canAcceptPreHello(user.userId, clientIp);
    if (!admission.ok) {
      rejectUpgrade(socket, 429, 'Too Many Requests');
      return;
    }

    const ws = upgradeToWebSocket(req, socket, head, {
      maxPayloadBytes: ctx.config.maxWsPayloadBytes
    });
    if (!ws) {
      return;
    }
    ctx.relayHub.attachConnection(user.userId, ws, {
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      clientIp
    });
  } catch (err) {
    console.error('[fugue-cloud] unhandled WS upgrade error:', err);
    rejectUpgrade(socket, 500, 'Internal Server Error');
  }
}

export async function handleCloudHttpRequest(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (req.method === 'OPTIONS') {
    ctx.applySecurityHeaders(req, res);
    res.statusCode = 204;
    res.end();
    return;
  }

  const method = (req.method ?? 'GET').toUpperCase();
  let path = req.url ?? '/';

  try {
    const url = tryParseRequestUrl(req.url);
    if (!url) {
      throw new CloudHttpError(400, 'bad_request', 'Malformed request URL');
    }
    path = url.pathname;
    if (method === 'GET' && (path === '/healthz' || path === '/v1/health')) {
      const storageStats = ctx.store.getStorageStats?.();
      ctx.sendJson(req, res, 200, {
        ok: true,
        service: '@fugue/cloud',
        version: '0.10.0',
        providers: getEnabledAuthProviders(ctx.config),
        ...(storageStats ? { storageBytes: storageStats.storageBytes } : {})
      });
      return;
    }

    if (method === 'GET' && path === '/readyz') {
      const dbOk = ctx.store.ping ? ctx.store.ping() : true;
      const stats = ctx.relayHub.getStats();
      const storageStats = ctx.store.getStorageStats?.();
      ctx.sendJson(req, res, dbOk ? 200 : 503, {
        ok: dbOk,
        service: '@fugue/cloud',
        version: '0.10.0',
        db: dbOk ? 'ok' : 'unavailable',
        relay: stats,
        ...(storageStats ? { storageBytes: storageStats.storageBytes } : {})
      });
      return;
    }

    if (method === 'GET' && path === '/v1/time') {
      ctx.sendJson(req, res, 200, { serverTimeMs: Date.now() });
      return;
    }

    if (method === 'GET' && path === '/v1/auth/providers') {
      ctx.sendJson(req, res, 200, { providers: getEnabledAuthProviders(ctx.config) });
      return;
    }

    if (method === 'GET' && path === '/v1/agents/manifest') {
      handleGetAgentsManifest(ctx, req, res);
      return;
    }

    if (method === 'POST' && path === '/v1/auth/email/request-code') {
      await handleEmailRequestCode(ctx, req, res);
      return;
    }
    if (method === 'POST' && path === '/v1/auth/email/verify') {
      await handleEmailVerify(ctx, req, res);
      return;
    }

    const oauthStartMatch = /^\/v1\/auth\/oauth\/([a-z]+)\/start$/.exec(path);
    if (method === 'GET' && oauthStartMatch?.[1]) {
      handleOAuthStart(ctx, oauthStartMatch[1], url, req, res);
      return;
    }
    if (method === 'POST' && path === '/v1/auth/oauth/start') {
      await handleOAuthStartPost(ctx, req, res);
      return;
    }
    if (method === 'POST' && path === '/v1/auth/oauth/complete') {
      await handleOAuthCompletePost(ctx, req, res);
      return;
    }
    const oauthCallbackMatch = /^\/v1\/auth\/oauth\/([a-z]+)\/callback$/.exec(path);
    if ((method === 'GET' || method === 'POST') && oauthCallbackMatch?.[1]) {
      await handleOAuthCallback(ctx, oauthCallbackMatch[1], url, req, res);
      return;
    }

    if (method === 'POST' && path === '/v1/auth/pair/create') {
      await handlePairCreate(ctx, req, res);
      return;
    }
    if (method === 'POST' && path === '/v1/auth/pair/redeem') {
      await handlePairRedeem(ctx, req, res);
      return;
    }
    if (method === 'POST' && path === '/v1/auth/refresh') {
      await handleRefresh(ctx, req, res);
      return;
    }
    if (method === 'POST' && path === '/v1/auth/logout') {
      await handleLogout(ctx, req, res);
      return;
    }

    if (method === 'GET' && path === '/v1/me') {
      const user = ctx.authenticateRequest(req);
      ctx.sendJson(req, res, 200, { user });
      return;
    }
    if (method === 'DELETE' && path === '/v1/account') {
      handleDeleteAccount(ctx, req, res);
      return;
    }

    if (method === 'GET' && path === '/v1/devices') {
      handleListDevices(ctx, req, res);
      return;
    }
    const deleteDeviceMatch = /^\/v1\/devices\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && deleteDeviceMatch?.[1]) {
      handleDeleteDevice(ctx, deleteDeviceMatch[1], req, res);
      return;
    }

    if (method === 'GET' && (path === '/v1/sync/pull' || path === '/v1/sync')) {
      handleSyncPull(ctx, url, req, res);
      return;
    }
    if (method === 'POST' && path === '/v1/sync/push') {
      await handleSyncPush(ctx, req, res, 409);
      return;
    }
    if (method === 'POST' && path === '/v1/sync') {
      await handleSyncPush(ctx, req, res, 200);
      return;
    }
    if (method === 'POST' && path === '/v1/delta/push') {
      await handleDeltaPush(ctx, req, res);
      return;
    }
    if (method === 'GET' && path === '/v1/delta/pull') {
      handleDeltaPull(ctx, url, req, res);
      return;
    }

    if (method === 'GET' && path === '/v1/relay/events') {
      const user = ctx.authenticateRequest(req);
      const afterSeq = parseOptionalAfterSeq(
        url.searchParams.get('afterSeq'),
        req.headers['last-event-id']
      );
      const deviceId = url.searchParams.get('deviceId')?.trim() || undefined;
      ctx.applySecurityHeaders(req, res);
      ctx.relayHub.subscribeSse({
        userId: user.userId,
        ...(deviceId ? { deviceId } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        req,
        res
      });
      return;
    }

    if (method === 'POST' && path === '/v1/push/register') {
      await handlePushRegister(ctx, req, res);
      return;
    }
    if (method === 'DELETE' && path === '/v1/push/register') {
      await handlePushUnregister(ctx, url, req, res);
      return;
    }

    ctx.sendJson(req, res, 404, {
      error: 'not_found',
      message: `Route not found: ${method} ${path}`
    });
  } catch (err) {
    if (err instanceof CloudHttpError) {
      if (!res.headersSent && !res.destroyed) {
        if (err.statusCode === 413) {
          res.setHeader('Connection', 'close');
        }
        ctx.sendJson(req, res, err.statusCode, {
          error: err.code,
          message: err.message,
          ...(err.details ? err.details : {})
        });
      } else if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
      return;
    }
    console.error(`[fugue-cloud] unhandled HTTP error on ${method} ${path}:`, err);
    if (!res.headersSent && !res.destroyed) {
      const message =
        ctx.config.nodeEnv === 'production'
          ? 'Internal server error'
          : err instanceof Error
            ? err.message
            : 'Internal server error';
      ctx.sendJson(req, res, 500, { error: 'internal_error', message });
    } else if (!res.destroyed && !res.writableEnded) {
      res.end();
    }
  }
}
