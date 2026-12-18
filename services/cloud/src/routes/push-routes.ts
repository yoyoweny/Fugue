import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudPushTokenRegistration } from '@fugue/protocol';
import { CloudHttpError } from '../types.js';
import type { CloudRouteContext } from './context.js';
import {
  isNonEmptyString,
  PUSH_PLATFORM_SET,
  PUSH_PROVIDER_SET
} from './validators.js';

export async function handlePushRegister(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const user = ctx.authenticateRequest(req);
  const body = await ctx.readJsonBody<Partial<CloudPushTokenRegistration>>(req);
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
    pushProvider: body.pushProvider as CloudPushTokenRegistration['pushProvider'],
    token: body.token.trim()
  };
  ctx.store.upsertPushToken(user.userId, registration, Date.now());
  ctx.sendJson(req, res, 200, { ok: true, registration });
}

export async function handlePushUnregister(
  ctx: CloudRouteContext,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const user = ctx.authenticateRequest(req);
  const body = await ctx.readJsonBody<{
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

  const deleted = ctx.store.deletePushTokens(user.userId, deviceId, pushProvider);
  ctx.sendJson(req, res, 200, { ok: true, deleted });
}
