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

export type CloudDevicePlatform = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'web';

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
    }
  | {
      type: 'relay.event';
      sourceDeviceId: string;
      targetDeviceId?: string;
      envelope?: EventEnvelope;
      encryptedPayload?: E2eeEncryptedEnvelope;
    }
  | { type: 'relay.ping'; ts: number }
  | { type: 'relay.pong'; ts: number };

export interface CloudPushTokenRegistration {
  deviceId: string;
  platform: 'ios' | 'android';
  pushProvider: 'apns' | 'fcm' | 'expo';
  token: string;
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
