import type {
  CloudDeviceSummary,
  CloudPushTokenRegistration
} from '@fugue/protocol';
import { CloudHttpError, type StoredPushToken, type UpsertDeviceInput } from '../types.js';
import {
  asNumber,
  asString,
  DEVICE_PLATFORM_SET,
  parsePushPlatform,
  parsePushProvider,
  PUSH_PLATFORM_SET,
  PUSH_PROVIDER_SET,
  toDeviceSummary,
  type SqliteContext,
  type SqlRow
} from './sqlite-helpers.js';

export class DevicesRepo {
  private readonly ctx: SqliteContext;

  constructor(ctx: SqliteContext) {
    this.ctx = ctx;
  }

  upsertDevice(input: UpsertDeviceInput): CloudDeviceSummary {
    if (!DEVICE_PLATFORM_SET.has(input.platform)) {
      throw new CloudHttpError(
        400,
        'invalid_platform',
        `Unsupported device platform: ${input.platform}`
      );
    }

    return this.ctx.withTransaction(() => {
      if (input.maxDevicesPerUser !== undefined && input.maxDevicesPerUser > 0) {
        const existing = this.ctx.db
          .prepare('SELECT 1 AS present FROM devices WHERE user_id = ? AND device_id = ?')
          .get(input.userId, input.deviceId) as SqlRow | undefined;
        if (!existing) {
          const countRow = this.ctx.db
            .prepare('SELECT COUNT(*) AS cnt FROM devices WHERE user_id = ?')
            .get(input.userId) as SqlRow | undefined;
          const cnt = countRow ? asNumber(countRow.cnt, 'cnt') : 0;
          if (cnt >= input.maxDevicesPerUser) {
            throw new CloudHttpError(
              403,
              'device_limit_reached',
              'Maximum registered devices limit reached for this account'
            );
          }
        }
      }

      this.ctx.db
        .prepare(
          `INSERT INTO devices (
             user_id, device_id, name, platform, is_host_node, active_run_count, engines_json, app_version, last_seen_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, device_id) DO UPDATE SET
             name = excluded.name,
             platform = excluded.platform,
             is_host_node = excluded.is_host_node,
             active_run_count = excluded.active_run_count,
             engines_json = excluded.engines_json,
             app_version = excluded.app_version,
             last_seen_at = excluded.last_seen_at`
        )
        .run(
          input.userId,
          input.deviceId,
          input.name,
          input.platform,
          input.isHostNode ? 1 : 0,
          input.activeRunCount,
          JSON.stringify(input.engines),
          input.appVersion ?? null,
          input.now
        );

      return {
        deviceId: input.deviceId,
        name: input.name,
        platform: input.platform,
        isHostNode: input.isHostNode,
        online: true,
        lastSeenAt: input.now,
        activeRunCount: input.activeRunCount,
        engines: input.engines,
        ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {})
      };
    });
  }

  touchDeviceLastSeen(userId: string, deviceId: string, now: number): void {
    this.ctx.db
      .prepare('UPDATE devices SET last_seen_at = ? WHERE user_id = ? AND device_id = ?')
      .run(now, userId, deviceId);
  }

  listDevices(userId: string): CloudDeviceSummary[] {
    const rows = this.ctx.db
      .prepare(
        `SELECT device_id, name, platform, is_host_node, active_run_count, engines_json, app_version, last_seen_at
         FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC`
      )
      .all(userId) as SqlRow[];
    return rows.map(toDeviceSummary);
  }

  deleteDevice(userId: string, deviceId: string, now = Date.now()): boolean {
    return this.ctx.withTransaction(() => {
      const result = this.ctx.db
        .prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?')
        .run(userId, deviceId);
      this.ctx.db
        .prepare('DELETE FROM push_tokens WHERE user_id = ? AND device_id = ?')
        .run(userId, deviceId);
      this.ctx.db
        .prepare(
          'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL'
        )
        .run(now, userId, deviceId);
      return Number(result.changes) > 0;
    });
  }

  upsertPushToken(
    userId: string,
    registration: CloudPushTokenRegistration,
    now: number
  ): StoredPushToken {
    if (!PUSH_PLATFORM_SET.has(registration.platform)) {
      throw new CloudHttpError(
        400,
        'invalid_platform',
        `Unsupported push platform: ${registration.platform}`
      );
    }
    if (!PUSH_PROVIDER_SET.has(registration.pushProvider)) {
      throw new CloudHttpError(
        400,
        'invalid_push_provider',
        `Unsupported pushProvider: ${registration.pushProvider}`
      );
    }
    this.ctx.db
      .prepare(
        `INSERT INTO push_tokens (user_id, device_id, platform, push_provider, token, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id, push_provider) DO UPDATE SET
           platform = excluded.platform,
           token = excluded.token,
           updated_at = excluded.updated_at`
      )
      .run(
        userId,
        registration.deviceId,
        registration.platform,
        registration.pushProvider,
        registration.token,
        now
      );
    return {
      userId,
      deviceId: registration.deviceId,
      platform: registration.platform,
      pushProvider: registration.pushProvider,
      token: registration.token,
      updatedAt: now
    };
  }

  deletePushTokens(
    userId: string,
    deviceId: string,
    pushProvider?: CloudPushTokenRegistration['pushProvider']
  ): number {
    if (pushProvider) {
      const res = this.ctx.db
        .prepare(
          'DELETE FROM push_tokens WHERE user_id = ? AND device_id = ? AND push_provider = ?'
        )
        .run(userId, deviceId, pushProvider);
      return Number(res.changes);
    }
    const res = this.ctx.db
      .prepare('DELETE FROM push_tokens WHERE user_id = ? AND device_id = ?')
      .run(userId, deviceId);
    return Number(res.changes);
  }

  listPushTokens(userId: string): StoredPushToken[] {
    const rows = this.ctx.db
      .prepare(
        `SELECT user_id, device_id, platform, push_provider, token, updated_at
         FROM push_tokens WHERE user_id = ? ORDER BY updated_at DESC`
      )
      .all(userId) as SqlRow[];
    return rows.map((row) => ({
      userId: asString(row.user_id, 'user_id'),
      deviceId: asString(row.device_id, 'device_id'),
      platform: parsePushPlatform(row.platform),
      pushProvider: parsePushProvider(row.push_provider),
      token: asString(row.token, 'token'),
      updatedAt: asNumber(row.updated_at, 'updated_at')
    }));
  }
}
