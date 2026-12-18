import type { IncomingMessage, ServerResponse } from 'node:http';
import { CloudHttpError } from '../types.js';
import type { CloudRouteContext } from './context.js';

export function handleListDevices(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): void {
  const user = ctx.authenticateRequest(req);
  ctx.sendJson(req, res, 200, {
    devices: ctx.relayHub.listDevicesWithPresence(user.userId)
  });
}

export function handleDeleteDevice(
  ctx: CloudRouteContext,
  rawEncodedDeviceId: string,
  req: IncomingMessage,
  res: ServerResponse
): void {
  const user = ctx.authenticateRequest(req);
  let deviceId = '';
  try {
    deviceId = decodeURIComponent(rawEncodedDeviceId).trim();
  } catch {
    throw new CloudHttpError(400, 'invalid_device_id', 'Malformed deviceId encoding');
  }
  if (!deviceId) {
    throw new CloudHttpError(400, 'invalid_device_id', 'Missing deviceId');
  }
  const deleted = ctx.store.deleteDevice(user.userId, deviceId);
  if (!deleted) {
    throw new CloudHttpError(404, 'device_not_found', 'Device not found');
  }
  ctx.store.revokeDeviceRefreshTokens(user.userId, deviceId, Date.now());
  ctx.relayHub.disconnectDevice(user.userId, deviceId, 'Device deleted');
  ctx.sendJson(req, res, 200, { ok: true, deviceId });
}
