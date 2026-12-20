import type { DatabaseSync } from 'node:sqlite';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  ALL_CLOUD_SYNC_DOMAINS,
  ALL_CLOUD_SYNC_EVENT_TYPES,
  ALL_CLOUD_SYNC_ITEM_KINDS,
  type CloudAuthProvider,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudPushTokenRegistration,
  type CloudSyncConversationEventType,
  type CloudSyncItemKind,
  type CloudSyncItemRecord,
  type CloudSyncEventRecord,
  type CloudUserProfile,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import { CloudHttpError } from '../types.js';

export const DEVICE_PLATFORM_SET = new Set<string>(ALL_CLOUD_DEVICE_PLATFORMS);
export const PUSH_PLATFORM_SET = new Set<string>(['ios', 'android', 'harmonyos']);
export const PUSH_PROVIDER_SET = new Set<string>(['apns', 'fcm', 'expo', 'pushkit']);
const ALLOWED_ITEM_KINDS = new Set<string>(ALL_CLOUD_SYNC_ITEM_KINDS);
const ALLOWED_EVENT_TYPES = new Set<string>(ALL_CLOUD_SYNC_EVENT_TYPES);
const ALLOWED_SYNC_DOMAINS = new Set<string>(ALL_CLOUD_SYNC_DOMAINS);

export function assertValidSyncDomain(domain: unknown): void {
  if (typeof domain !== 'string' || !ALLOWED_SYNC_DOMAINS.has(domain)) {
    throw new CloudHttpError(
      400,
      'invalid_sync_domain',
      `Disallowed or unknown sync domain: ${String(domain)}`
    );
  }
}

export function assertValidSyncItemKind(itemKind: unknown): void {
  if (typeof itemKind !== 'string' || !ALLOWED_ITEM_KINDS.has(itemKind)) {
    throw new CloudHttpError(
      400,
      'invalid_delta_item',
      `Disallowed or unknown sync itemKind: ${String(itemKind)}`
    );
  }
}

export function assertValidSyncEventType(eventType: unknown): void {
  if (typeof eventType !== 'string' || !ALLOWED_EVENT_TYPES.has(eventType)) {
    throw new CloudHttpError(
      400,
      'invalid_delta_event',
      `Disallowed or unknown sync eventType: ${String(eventType)}`
    );
  }
}

export type SqlRow = Record<string, unknown>;

export interface SqliteContext {
  readonly db: DatabaseSync;
  withTransaction<T>(fn: () => T): T;
}

export function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string for column "${field}", received ${typeof value}`);
  }
  return value;
}

export function asOptionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return String(value);
}

export function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new Error(`Expected number for column "${field}", received ${typeof value}`);
}

export function parseProvidersJson(value: unknown): CloudAuthProvider[] {
  const raw = asString(value, 'providers_json');
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return ['email'];
  }
  const valid = new Set<CloudAuthProvider>(['email', 'github', 'google', 'apple']);
  const result: CloudAuthProvider[] = [];
  for (const item of parsed) {
    if (typeof item === 'string' && valid.has(item as CloudAuthProvider)) {
      const provider = item as CloudAuthProvider;
      if (!result.includes(provider)) {
        result.push(provider);
      }
    }
  }
  return result;
}

export function parseEnginesJson(value: unknown): CloudDeviceEngineCapability[] {
  const raw = asString(value, 'engines_json');
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return [];
  }
  const engines: CloudDeviceEngineCapability[] = [];
  for (const item of parsed) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as CloudDeviceEngineCapability).engineType === 'string' &&
      typeof (item as CloudDeviceEngineCapability).displayName === 'string' &&
      typeof (item as CloudDeviceEngineCapability).available === 'boolean'
    ) {
      const cap = item as CloudDeviceEngineCapability;
      engines.push({
        engineType: cap.engineType,
        displayName: cap.displayName,
        available: cap.available,
        ...(cap.modelId !== undefined ? { modelId: cap.modelId } : {})
      });
    }
  }
  return engines;
}

export function toUserProfile(row: SqlRow): CloudUserProfile {
  const avatarUrl = asOptionalString(row.avatar_url);
  return {
    userId: asString(row.user_id, 'user_id'),
    email: asString(row.email, 'email'),
    displayName: asString(row.display_name, 'display_name'),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
    providers: parseProvidersJson(row.providers_json),
    createdAt: asNumber(row.created_at, 'created_at')
  };
}

export function parseDevicePlatform(value: unknown): CloudDevicePlatform {
  const raw = asString(value, 'platform');
  if (!DEVICE_PLATFORM_SET.has(raw)) {
    throw new Error(`Unsupported device platform "${raw}"`);
  }
  return raw as CloudDevicePlatform;
}

export function parsePushPlatform(
  value: unknown
): CloudPushTokenRegistration['platform'] {
  const raw = asString(value, 'platform');
  if (!PUSH_PLATFORM_SET.has(raw)) {
    throw new Error(`Unsupported push platform "${raw}"`);
  }
  return raw as CloudPushTokenRegistration['platform'];
}

export function parsePushProvider(
  value: unknown
): CloudPushTokenRegistration['pushProvider'] {
  const raw = asString(value, 'push_provider');
  if (!PUSH_PROVIDER_SET.has(raw)) {
    throw new Error(`Unsupported push provider "${raw}"`);
  }
  return raw as CloudPushTokenRegistration['pushProvider'];
}

export function parseEnvelopeJson(value: unknown): E2eeEncryptedEnvelope {
  const raw = asString(value, 'envelope_json');
  return JSON.parse(raw) as E2eeEncryptedEnvelope;
}

export function toDeviceSummary(row: SqlRow): CloudDeviceSummary {
  const appVersion = asOptionalString(row.app_version);
  return {
    deviceId: asString(row.device_id, 'device_id'),
    name: asString(row.name, 'name'),
    platform: parseDevicePlatform(row.platform),
    isHostNode: asNumber(row.is_host_node, 'is_host_node') === 1,
    online: false,
    lastSeenAt: asNumber(row.last_seen_at, 'last_seen_at'),
    activeRunCount: asNumber(row.active_run_count, 'active_run_count'),
    engines: parseEnginesJson(row.engines_json),
    ...(appVersion !== undefined ? { appVersion } : {})
  };
}

export function toSyncItemRecord(row: SqlRow): CloudSyncItemRecord {
  const deleted = asNumber(row.deleted, 'deleted') !== 0;
  return {
    itemKind: asString(row.item_kind, 'item_kind') as CloudSyncItemKind,
    itemKey: asString(row.item_key, 'item_key'),
    calibratedTsMs: asNumber(row.calibrated_ts_ms, 'calibrated_ts_ms'),
    deviceId: asString(row.device_id, 'device_id'),
    ...(deleted ? { deleted: true } : {}),
    envelope: parseEnvelopeJson(row.envelope_json),
    seq: asNumber(row.seq, 'seq')
  };
}

export function toSyncEventRecord(row: SqlRow): CloudSyncEventRecord {
  return {
    eventId: asString(row.event_id, 'event_id'),
    conversationId: asString(row.conversation_id, 'conversation_id'),
    eventType: asString(
      row.event_type,
      'event_type'
    ) as CloudSyncConversationEventType,
    calibratedTsMs: asNumber(row.calibrated_ts_ms, 'calibrated_ts_ms'),
    deviceId: asString(row.device_id, 'device_id'),
    envelope: parseEnvelopeJson(row.envelope_json),
    seq: asNumber(row.seq, 'seq')
  };
}

export function toEnvelope(row: SqlRow): E2eeEncryptedEnvelope {
  return {
    version: 1,
    kdfSaltBase64: asString(row.kdf_salt_b64, 'kdf_salt_b64'),
    ivBase64: asString(row.iv_b64, 'iv_b64'),
    ciphertextBase64: asString(row.ciphertext_b64, 'ciphertext_b64'),
    authTagBase64: asString(row.auth_tag_b64, 'auth_tag_b64'),
    keyFingerprint: asString(row.key_fingerprint, 'key_fingerprint'),
    revision: asNumber(row.revision, 'revision'),
    updatedAt: asNumber(row.updated_at, 'updated_at'),
    updatedByDeviceId: asString(row.updated_by_device_id, 'updated_by_device_id')
  };
}

export function defaultDisplayNameFromEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex > 0) {
    return email.slice(0, atIndex);
  }
  return 'Fugue User';
}

export function mergeDeltaPage(
  itemRows: SqlRow[],
  eventRows: SqlRow[],
  limit: number
): {
  items: CloudSyncItemRecord[];
  events: CloudSyncEventRecord[];
  hasMore: boolean;
  lastSeq?: number;
} {
  type MergedDeltaEntry =
    | { kind: 'item'; seq: number; record: CloudSyncItemRecord }
    | { kind: 'event'; seq: number; record: CloudSyncEventRecord };

  const merged: MergedDeltaEntry[] = [];
  for (const row of itemRows) {
    const record = toSyncItemRecord(row);
    merged.push({ kind: 'item', seq: record.seq, record });
  }
  for (const row of eventRows) {
    const record = toSyncEventRecord(row);
    merged.push({ kind: 'event', seq: record.seq, record });
  }
  merged.sort((a, b) => a.seq - b.seq);

  const hasMore = merged.length > limit;
  const page = hasMore ? merged.slice(0, limit) : merged;

  const items: CloudSyncItemRecord[] = [];
  const events: CloudSyncEventRecord[] = [];
  for (const entry of page) {
    if (entry.kind === 'item') {
      items.push(entry.record);
    } else {
      events.push(entry.record);
    }
  }

  const lastEntry = page[page.length - 1];
  return {
    items,
    events,
    hasMore,
    ...(lastEntry ? { lastSeq: lastEntry.seq } : {})
  };
}
