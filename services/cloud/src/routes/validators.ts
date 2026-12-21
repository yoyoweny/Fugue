import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  ALL_CLOUD_SYNC_DOMAINS,
  ALL_CLOUD_SYNC_EVENT_TYPES,
  ALL_CLOUD_SYNC_ITEM_KINDS,
  type CloudDeltaPushRequest,
  type CloudSyncConversationEventType,
  type CloudSyncEventPushInput,
  type CloudSyncItemKind,
  type CloudSyncItemPushInput,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import { assertValidSyncItemKey } from '../sync-key-validation.js';
import { CloudHttpError, type OAuthProvider } from '../types.js';

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const SYNC_DOMAIN_SET = new Set<string>(ALL_CLOUD_SYNC_DOMAINS);
export const SYNC_ITEM_KIND_SET = new Set<string>(ALL_CLOUD_SYNC_ITEM_KINDS);
export const SYNC_EVENT_TYPE_SET = new Set<string>(ALL_CLOUD_SYNC_EVENT_TYPES);
export const OAUTH_PROVIDER_SET = new Set<string>(['github', 'google', 'apple']);
export const DEVICE_PLATFORM_SET = new Set<string>(ALL_CLOUD_DEVICE_PLATFORMS);
export const PUSH_PLATFORM_SET = new Set<string>(['ios', 'android', 'harmonyos']);
export const PUSH_PROVIDER_SET = new Set<string>(['apns', 'fcm', 'expo', 'pushkit']);

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function requireNonEmptyString(
  value: unknown,
  code: string,
  message: string
): string {
  if (!isNonEmptyString(value)) {
    throw new CloudHttpError(400, code, message);
  }
  return value.trim();
}

export function requireFiniteNumber(
  value: unknown,
  code: string,
  message: string
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CloudHttpError(400, code, message);
  }
  return value;
}

export function parseQueryInt(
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

export function assertOAuthProvider(raw: string): OAuthProvider {
  if (!OAUTH_PROVIDER_SET.has(raw)) {
    throw new CloudHttpError(
      400,
      'unsupported_oauth_provider',
      `Unsupported OAuth provider: ${raw}`
    );
  }
  return raw as OAuthProvider;
}

export function validateEnvelope(raw: unknown): E2eeEncryptedEnvelope {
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

export function parseDeltaPushItem(raw: unknown): CloudSyncItemPushInput {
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
  assertValidSyncItemKey(item.itemKind as CloudSyncItemKind, itemKey);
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

export function parseDeltaPushEvent(raw: unknown): CloudSyncEventPushInput {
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

export function parseDeltaPushRequest(raw: Record<string, unknown>): CloudDeltaPushRequest {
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
