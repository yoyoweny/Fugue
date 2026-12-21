import type {
  CloudAuthProvider,
  CloudDeviceSummary,
  CloudSyncDomain,
  CloudUserProfile
} from './cloud.js';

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

export interface CloudDeleteAccountRpcResult {
  ok: boolean;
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
