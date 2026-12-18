import type { AgentEngineType } from './collaboration.js';
import type { EventEnvelope } from './events.js';

export type CloudAuthProvider = 'email' | 'github' | 'google' | 'apple';

export interface CloudUserProfile {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  providers: CloudAuthProvider[];
  createdAt: number;
}

export interface CloudAuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  serverUrl: string;
  user: CloudUserProfile;
}

export type CloudDevicePlatform =
  | 'macos'
  | 'windows'
  | 'linux'
  | 'ios'
  | 'android'
  | 'harmonyos'
  | 'harmonyos-pc'
  | 'web';

export const ALL_CLOUD_DEVICE_PLATFORMS: readonly CloudDevicePlatform[] = [
  'macos',
  'windows',
  'linux',
  'ios',
  'android',
  'harmonyos',
  'harmonyos-pc',
  'web'
];

export interface CloudDeviceEngineCapability {
  engineType: AgentEngineType;
  displayName: string;
  modelId?: string;
  available: boolean;
}

export interface CloudDeviceSummary {
  deviceId: string;
  name: string;
  platform: CloudDevicePlatform;
  isHostNode: boolean;
  online: boolean;
  lastSeenAt: number;
  activeRunCount: number;
  engines: CloudDeviceEngineCapability[];
  appVersion?: string;
  e2eeEnabled?: boolean;
}

export interface E2eeEncryptedEnvelope {
  version: 1;
  kdfSaltBase64: string;
  ivBase64: string;
  ciphertextBase64: string;
  authTagBase64: string;
  keyFingerprint: string;
  revision: number;
  updatedAt: number;
  updatedByDeviceId: string;
}

export type CloudSyncDomain =
  | 'providers_and_models'
  | 'skills_and_memory'
  | 'preferences'
  | 'standalone_sessions';

export const ALL_CLOUD_SYNC_DOMAINS: readonly CloudSyncDomain[] = [
  'providers_and_models',
  'skills_and_memory',
  'preferences',
  'standalone_sessions'
];

export interface CloudSyncPullResponse {
  items: Partial<Record<CloudSyncDomain, E2eeEncryptedEnvelope>>;
}

export interface CloudSyncPushRequest {
  domain: CloudSyncDomain;
  expectedRevision?: number;
  envelope: E2eeEncryptedEnvelope;
}

export interface CloudSyncPushResponse {
  ok: boolean;
  domain: CloudSyncDomain;
  revision: number;
  conflictEnvelope?: E2eeEncryptedEnvelope;
}

export type CloudRelayFrame =
  | {
      type: 'relay.hello';
      deviceId: string;
      name: string;
      platform: CloudDevicePlatform;
      isHostNode: boolean;
      activeRunCount: number;
      engines: CloudDeviceEngineCapability[];
      appVersion?: string;
      e2eeEnabled?: boolean;
    }
  | {
      type: 'relay.presence';
      devices: CloudDeviceSummary[];
    }
  | {
      type: 'relay.rpc_request';
      requestId: string;
      sourceDeviceId: string;
      targetDeviceId: string;
      method: string;
      params?: unknown;
      encryptedPayload?: E2eeEncryptedEnvelope;
    }
  | {
      type: 'relay.rpc_response';
      requestId: string;
      sourceDeviceId: string;
      targetDeviceId: string;
      ok: boolean;
      result?: unknown;
      error?: { code: number; message: string };
      encryptedPayload?: E2eeEncryptedEnvelope;
      e2eeEnabled?: boolean;
    }
  | {
      type: 'relay.event';
      sourceDeviceId: string;
      targetDeviceId?: string;
      envelope?: EventEnvelope;
      encryptedPayload?: E2eeEncryptedEnvelope;
    }
  | {
      type: 'sync.delta';
      serverTimeMs: number;
      latestSeq: number;
      sourceDeviceId: string;
      items?: CloudSyncItemRecord[];
      events?: CloudSyncEventRecord[];
    }
  | { type: 'relay.ping'; ts: number; serverTimeMs?: number }
  | { type: 'relay.pong'; ts: number; serverTimeMs?: number };

export interface CloudPushTokenRegistration {
  deviceId: string;
  platform: 'ios' | 'android' | 'harmonyos';
  pushProvider: 'apns' | 'fcm' | 'expo' | 'pushkit';
  token: string;
}

// ============================================================================
// v0.8 Lock-Free Calibrated-Millisecond Append-Only Delta Sync & Per-Item LWW
// - Zero distributed session locks ("collide freely, order by calibrated ms").
// - Strips intermediate thinking & verbose tool logs; syncs user prompt +
//   final assistant answer in real time across 10..30+ multi-instance devices.
// - NTP-style server clock offset calibration prevents delayed subway /
//   high-speed-rail offline packets from overwriting newer settings.
// ============================================================================

export interface CloudClockSyncResponse {
  serverTimeMs: number;
}

export type CloudSyncItemKind =
  | 'provider'
  | 'model'
  | 'skill'
  | 'memory'
  | 'preference'
  | 'conversation_meta';

export const ALL_CLOUD_SYNC_ITEM_KINDS: readonly CloudSyncItemKind[] = [
  'provider',
  'model',
  'skill',
  'memory',
  'preference',
  'conversation_meta'
];

export interface CloudSyncItemPushInput {
  itemKind: CloudSyncItemKind;
  itemKey: string;
  calibratedTsMs: number;
  deviceId: string;
  deleted?: boolean;
  envelope: E2eeEncryptedEnvelope;
}

export interface CloudSyncItemRecord extends CloudSyncItemPushInput {
  seq: number;
}

export type CloudSyncConversationEventType =
  | 'message.user'
  | 'message.assistant_result'
  | 'conversation.deleted';

export interface CloudSyncEventPushInput {
  eventId: string;
  conversationId: string;
  eventType: CloudSyncConversationEventType;
  calibratedTsMs: number;
  deviceId: string;
  envelope: E2eeEncryptedEnvelope;
}

export interface CloudSyncEventRecord extends CloudSyncEventPushInput {
  seq: number;
}

export interface CloudDeltaPushRequest {
  deviceId: string;
  clientSentAtMs: number;
  items?: CloudSyncItemPushInput[];
  events?: CloudSyncEventPushInput[];
}

export interface CloudDeltaPushItemAck {
  itemKind: CloudSyncItemKind;
  itemKey: string;
  applied: boolean;
  seq: number;
  winnerTsMs: number;
  winnerDeviceId: string;
}

export interface CloudDeltaPushEventAck {
  eventId: string;
  accepted: boolean;
  deduplicated: boolean;
  seq: number;
}

export interface CloudDeltaPushResponse {
  ok: boolean;
  serverTimeMs: number;
  latestSeq: number;
  itemAcks: CloudDeltaPushItemAck[];
  eventAcks: CloudDeltaPushEventAck[];
}

export interface CloudDeltaPullResponse {
  serverTimeMs: number;
  latestSeq: number;
  hasMore: boolean;
  items: CloudSyncItemRecord[];
  events: CloudSyncEventRecord[];
}

/** Client-side plaintext schemas encrypted inside E2eeEncryptedEnvelope (zero-knowledge to server). */
export interface SyncedConversationMetaPayload {
  conversationId: string;
  title: string;
  providerId?: string;
  modelId: string;
  reasoningEffort?: string;
  createdAtMs: number;
  updatedAtMs: number;
  archived?: boolean;
}

/**
 * Stripped final-result message payload for multi-device conversation sync.
 * Intentionally excludes intermediate `thinking` streams and raw `tool` stdout/stderr
 * so multi-device sync cuts 90%+ bandwidth while staying 100% real-time.
 */
export interface SyncedConversationMessagePayload {
  messageId: string;
  conversationId: string;
  role: 'user' | 'assistant';
  text: string;
  modelId?: string;
  calibratedTsMs: number;
  sourceDeviceId: string;
  attachmentsMeta?: Array<{
    id: string;
    fileName?: string;
    mimeType?: string;
  }>;
}

export interface CloudRevokeDeviceRpcParams {
  targetDeviceId: string;
}

export interface CloudRevokeDeviceRpcResult {
  ok: boolean;
  status: CloudConnectionStatus;
}

export interface CloudCreatePairTokenRpcResult {
  token: string;
  qrPayload: string;
  expiresAt: string;
}

export interface CloudLanPairingInfo {
  lanUrl: string;
  qrPayload: string;
  host: string;
  port: number;
  deviceName: string;
}

export interface CloudConnectionStatus {
  loggedIn: boolean;
  serverUrl: string;
  user?: CloudUserProfile;
  deviceId: string;
  deviceName: string;
  hostRelayEnabled: boolean;
  relayConnected: boolean;
  e2eeUnlocked: boolean;
  keyFingerprint?: string;
  lastSyncedAt?: number;
  availableOAuthProviders: CloudAuthProvider[];
  devices: CloudDeviceSummary[];
  syncCursorSeq?: number;
  clockOffsetMs?: number;
  pendingOutboxCount?: number;
  lanPairing?: CloudLanPairingInfo;
  error?: string;
}

export interface CloudGetStatusRpcResult {
  status: CloudConnectionStatus;
}

export interface CloudRequestEmailCodeRpcParams {
  serverUrl?: string;
  email: string;
}

export interface CloudRequestEmailCodeRpcResult {
  ok: boolean;
  expiresInSec: number;
  devCodeHint?: string;
}

export interface CloudVerifyEmailRpcParams {
  serverUrl?: string;
  email: string;
  code?: string;
  password?: string;
  displayName?: string;
}

export interface CloudVerifyEmailRpcResult {
  status: CloudConnectionStatus;
}

export interface CloudStartOAuthRpcParams {
  serverUrl?: string;
  provider: Exclude<CloudAuthProvider, 'email'>;
}

export interface CloudStartOAuthRpcResult {
  authorizeUrl: string;
  state: string;
}

export interface CloudCompleteOAuthRpcParams {
  serverUrl?: string;
  provider: Exclude<CloudAuthProvider, 'email'>;
  code: string;
  state?: string;
  idToken?: string;
}

export interface CloudCompleteOAuthRpcResult {
  status: CloudConnectionStatus;
}

export interface CloudLogoutRpcResult {
  status: CloudConnectionStatus;
}

export interface CloudUnlockSyncRpcParams {
  passphrase: string;
}

export interface CloudUnlockSyncRpcResult {
  status: CloudConnectionStatus;
  syncedDomains: CloudSyncDomain[];
}

export interface CloudSyncNowRpcResult {
  status: CloudConnectionStatus;
  syncedDomains: CloudSyncDomain[];
}

export interface CloudSetHostRelayRpcParams {
  enabled: boolean;
  deviceName?: string;
}

export interface CloudSetHostRelayRpcResult {
  status: CloudConnectionStatus;
}

export interface CloudProxyRemoteRpcParams {
  targetDeviceId: string;
  method: string;
  params?: unknown;
}

export interface CloudProxyRemoteRpcResult {
  result: unknown;
}
