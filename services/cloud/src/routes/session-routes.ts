import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudAuthSession, CloudDevicePlatform } from '@fugue/protocol';
import {
  generateOpaqueToken,
  sha256Hex,
  signAccessToken,
  verifyAccessToken
} from '../jwt-tokens.js';
import { CloudHttpError } from '../types.js';
import type { CloudRouteContext } from './context.js';
import { DEVICE_PLATFORM_SET } from './validators.js';

export async function handlePairCreate(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const user = ctx.authenticateRequest(req);
  const body = await ctx.readJsonBody<{ targetDeviceId?: unknown }>(req, { allowEmpty: true });
  const targetDeviceId =
    typeof body.targetDeviceId === 'string' && body.targetDeviceId.trim().length > 0
      ? body.targetDeviceId.trim()
      : undefined;

  const now = Date.now();
  const expiresInSec = 300;
  const expiresAt = now + expiresInSec * 1000;
  const pairingToken = generateOpaqueToken(24);
  ctx.store.createPairingToken({
    tokenHash: sha256Hex(pairingToken),
    userId: user.userId,
    ...(targetDeviceId ? { targetDeviceId } : {}),
    expiresAt,
    now
  });

  const serverUrl = ctx.resolveRequestBaseUrl(req);
  const qrParams = new URLSearchParams({
    server: serverUrl,
    token: pairingToken
  });
  if (targetDeviceId) {
    qrParams.set('deviceId', targetDeviceId);
  }

  ctx.sendJson(req, res, 200, {
    pairingToken,
    expiresAt,
    expiresInSec,
    serverUrl,
    ...(targetDeviceId ? { targetDeviceId } : {}),
    pairUri: `fugue://pair?${qrParams.toString()}`
  });
}

export async function handlePairRedeem(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await ctx.readJsonBody<{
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
  const redeemed = ctx.store.redeemPairingToken(sha256Hex(pairingToken), now);
  if (!redeemed) {
    throw new CloudHttpError(
      401,
      'invalid_or_expired_pairing_token',
      'Pairing token is invalid, expired, or already used'
    );
  }

  const user = ctx.store.getUserById(redeemed.userId);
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

  ctx.recordDeviceMetadataIfAbsent({
    userId: user.userId,
    deviceId,
    deviceName,
    platform,
    now
  });

  const { session } = ctx.issueSession(user, req, deviceId);
  ctx.sendJson(req, res, 200, session);
}

export async function handleRefresh(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await ctx.readJsonBody<{ refreshToken?: unknown }>(req);
  const refreshToken =
    typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
  if (!refreshToken) {
    throw new CloudHttpError(400, 'missing_refresh_token', 'refreshToken is required');
  }

  const now = Date.now();
  const newRefreshToken = generateOpaqueToken(32);
  const rotated = ctx.store.rotateRefreshToken({
    currentTokenHash: sha256Hex(refreshToken),
    newTokenHash: sha256Hex(newRefreshToken),
    newExpiresAt: now + ctx.config.refreshTokenTtlSec * 1000,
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

  const user = ctx.store.getUserById(rotated.userId);
  if (!user) {
    throw new CloudHttpError(401, 'user_not_found', 'User account no longer exists');
  }

  const access = signAccessToken(
    { sub: user.userId, email: user.email },
    ctx.config.jwtSigningKey,
    ctx.config.accessTokenTtlSec,
    now
  );

  const session: CloudAuthSession = {
    accessToken: access.token,
    refreshToken: newRefreshToken,
    expiresAt: access.expiresAt,
    serverUrl: ctx.resolveRequestBaseUrl(req),
    user
  };
  ctx.sendJson(req, res, 200, session);
}

export async function handleLogout(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await ctx.readJsonBody<{
    refreshToken?: unknown;
    allDevices?: unknown;
    deviceId?: unknown;
  }>(req, { allowEmpty: true });

  const bearerToken = ctx.extractBearerToken(req);
  const claims = bearerToken
    ? verifyAccessToken(bearerToken, ctx.config.jwtSigningKey)
    : null;
  const now = Date.now();

  const deviceId =
    typeof body.deviceId === 'string' && body.deviceId.trim().length > 0
      ? body.deviceId.trim()
      : undefined;

  if (body.allDevices === true && claims) {
    ctx.store.revokeAllUserRefreshTokens(claims.sub, now);
  } else if (typeof body.refreshToken === 'string' && body.refreshToken.trim()) {
    ctx.store.revokeRefreshTokenFamily(sha256Hex(body.refreshToken.trim()), now);
  } else if (!claims) {
    throw new CloudHttpError(
      401,
      'unauthorized',
      'Provide a valid Bearer token or refreshToken to log out'
    );
  }

  if (claims && deviceId) {
    ctx.store.revokeDeviceRefreshTokens(claims.sub, deviceId, now);
    ctx.relayHub.disconnectDevice(claims.sub, deviceId, 'Logged out');
  }

  ctx.sendJson(req, res, 200, { ok: true });
}

export function handleDeleteAccount(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): void {
  const user = ctx.authenticateRequest(req);
  const deletedAt = Date.now();
  const deleted = ctx.store.deleteUserAccount(user.userId, deletedAt);
  if (!deleted) {
    throw new CloudHttpError(401, 'user_not_found', 'User account no longer exists');
  }
  ctx.relayHub.disconnectUser(user.userId, 'Account deleted');
  ctx.sendJson(req, res, 200, {
    ok: true,
    deletedUserId: user.userId,
    deletedAt
  });
}
