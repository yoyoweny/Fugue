import type {
  CloudAuthProvider,
  CloudDeltaPullResponse,
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudDeviceEngineCapability,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudPushTokenRegistration,
  CloudRelayFrame,
  CloudSyncDomain,
  CloudSyncEventRecord,
  CloudSyncItemRecord,
  CloudSyncPullResponse,
  CloudSyncPushRequest,
  CloudSyncPushResponse,
  CloudUserProfile,
  E2eeEncryptedEnvelope,
  EventEnvelope
} from '@fugue/protocol';
import type {
  CloudStorageStats,
  CompactSyncEventsOptions,
  CompactSyncEventsResult
} from './store/sync-compaction.js';

export type OAuthProvider = Exclude<CloudAuthProvider, 'email'>;

export interface CloudSyncUpdatedFrame {
  type: 'sync.updated';
  domain: CloudSyncDomain;
  revision: number;
  updatedAt: number;
  updatedByDeviceId: string;
}

export type CloudWireFrame = CloudRelayFrame | CloudSyncUpdatedFrame;

export interface CloudFetchRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface CloudFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type CloudFetchLike = (
  url: string,
  init?: CloudFetchRequestInit
) => Promise<CloudFetchResponse>;

export interface GitHubOAuthConfig {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
}

export interface GoogleOAuthConfig {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  iosClientId?: string;
  androidClientId?: string;
}

export interface AppleOAuthConfig {
  clientId?: string;
  teamId?: string;
  keyId?: string;
  privateKeyPem?: string;
  redirectUri?: string;
  bundleId?: string;
}

export interface EmailDeliveryConfig {
  fromAddress: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  smtpEhloDomain?: string;
  resendApiKey?: string;
  webhookUrl?: string;
  webhookBearerToken?: string;
}

export interface ApnsPushConfig {
  teamId?: string;
  keyId?: string;
  privateKeyPem?: string;
  bundleId?: string;
  sandbox: boolean;
}

export interface FcmPushConfig {
  projectId?: string;
  clientEmail?: string;
  privateKeyPem?: string;
  accessToken?: string;
}

export interface ExpoPushConfig {
  accessToken?: string;
}

export interface CloudTlsConfig {
  certPem?: string;
  keyPem?: string;
  caPem?: string;
}

export interface CloudServerConfig {
  host: string;
  port: number;
  publicBaseUrl?: string;
  trustProxy: boolean;
  trustedProxyHops?: number;
  trustedIpHeader?: string;
  dbPath: string;
  nodeEnv: string;
  corsOrigin: string;
  jwtSigningKey: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  emailOtpTtlSec: number;
  emailOtpWindowMs: number;
  emailOtpMaxSendsPerWindow: number;
  emailOtpMaxVerifyAttempts: number;
  allowDevCodeHint: boolean;
  reviewDemoEmail?: string;
  reviewDemoCode?: string;
  maxJsonBodyBytes: number;
  maxWsPayloadBytes: number;
  wsHeartbeatIntervalMs: number;
  wsHeartbeatTimeoutMs?: number;
  wsMaxPreHelloPerIp?: number;
  wsMaxPreHelloGlobal?: number;
  wsPreHelloTimeoutMs?: number;
  maxDevicesPerUser: number;
  agentsManifestPath?: string;
  tls?: CloudTlsConfig;
  oauth: {
    github: GitHubOAuthConfig;
    google: GoogleOAuthConfig;
    apple: AppleOAuthConfig;
  };
  email: EmailDeliveryConfig;
  push: {
    apns: ApnsPushConfig;
    fcm: FcmPushConfig;
    expo: ExpoPushConfig;
  };
}

export interface StoredUserRecord {
  user: CloudUserProfile;
  passwordHash?: string;
}

export interface StoredEmailOtpRecord {
  email: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
  windowStartedAt: number;
  sendCountInWindow: number;
  updatedAt: number;
}

export interface StoredOAuthStateRecord {
  state: string;
  provider: OAuthProvider;
  redirectUri?: string;
  expiresAt: number;
  createdAt: number;
}

export interface CreateRefreshTokenInput {
  tokenHash: string;
  userId: string;
  familyId: string;
  deviceId?: string;
  expiresAt: number;
  now: number;
}

export type RotateRefreshTokenResult =
  | {
      status: 'ok';
      userId: string;
      familyId: string;
      deviceId?: string;
    }
  | {
      status: 'invalid';
    }
  | {
      status: 'reused';
      userId: string;
      familyId: string;
    };

export interface CreatePairingTokenInput {
  tokenHash: string;
  userId: string;
  targetDeviceId?: string;
  expiresAt: number;
  now: number;
}

export interface RedeemedPairingToken {
  userId: string;
  targetDeviceId?: string;
}

export interface UpsertDeviceInput {
  userId: string;
  deviceId: string;
  name: string;
  platform: CloudDevicePlatform;
  isHostNode: boolean;
  activeRunCount: number;
  engines: CloudDeviceEngineCapability[];
  appVersion?: string;
  now: number;
  maxDevicesPerUser?: number;
}

export interface StoredPushToken extends CloudPushTokenRegistration {
  userId: string;
  updatedAt: number;
}

/**
 * Storage abstraction so SQLite (`node:sqlite`) can be swapped cleanly
 * for Postgres in multi-instance production deployments.
 */
export interface CloudStore {
  getSchemaVersion?(): number;
  getUserById(userId: string): CloudUserProfile | null;
  deleteUserAccount(userId: string, now: number): boolean;
  getUserByEmail(email: string): StoredUserRecord | null;
  createUserWithEmail(params: {
    email: string;
    displayName: string;
    passwordHash?: string;
    now: number;
  }): CloudUserProfile;
  setUserPasswordHash(userId: string, passwordHash: string): void;
  findOrLinkOAuthUser(params: {
    provider: OAuthProvider;
    subject: string;
    email?: string;
    emailVerified: boolean;
    displayName?: string;
    avatarUrl?: string;
    now: number;
  }): CloudUserProfile;

  getEmailOtp(email: string): StoredEmailOtpRecord | null;
  upsertEmailOtp(record: StoredEmailOtpRecord): void;
  incrementEmailOtpAttempts(email: string, now: number): number;
  deleteEmailOtp(email: string): void;

  createRefreshToken(input: CreateRefreshTokenInput): void;
  rotateRefreshToken(params: {
    currentTokenHash: string;
    newTokenHash: string;
    newExpiresAt: number;
    now: number;
  }): RotateRefreshTokenResult;
  revokeRefreshToken(tokenHash: string, now: number): boolean;
  revokeRefreshTokenFamily(tokenHash: string, now: number): number;
  revokeAllUserRefreshTokens(userId: string, now: number): number;
  revokeDeviceRefreshTokens(userId: string, deviceId: string, now: number): number;

  createOAuthState(record: StoredOAuthStateRecord): void;
  consumeOAuthState(state: string, provider: OAuthProvider, now: number): StoredOAuthStateRecord | null;

  createPairingToken(input: CreatePairingTokenInput): void;
  redeemPairingToken(tokenHash: string, now: number): RedeemedPairingToken | null;

  upsertDevice(input: UpsertDeviceInput): CloudDeviceSummary;
  touchDeviceLastSeen(userId: string, deviceId: string, now: number): void;
  listDevices(userId: string): CloudDeviceSummary[];
  deleteDevice(userId: string, deviceId: string): boolean;

  pullSyncEnvelopes(userId: string, domains?: readonly CloudSyncDomain[]): CloudSyncPullResponse;
  pushSyncEnvelope(
    userId: string,
    request: CloudSyncPushRequest,
    now: number
  ): CloudSyncPushResponse & { storedEnvelope?: E2eeEncryptedEnvelope };

  pushDelta(
    userId: string,
    request: CloudDeltaPushRequest,
    serverTimeMs: number
  ): {
    response: CloudDeltaPushResponse;
    appliedItems: CloudSyncItemRecord[];
    newEvents: CloudSyncEventRecord[];
  };
  pullDelta(
    userId: string,
    options: { afterSeq?: number; limit?: number; serverTimeMs?: number }
  ): CloudDeltaPullResponse;

  upsertPushToken(userId: string, registration: CloudPushTokenRegistration, now: number): StoredPushToken;
  deletePushTokens(
    userId: string,
    deviceId: string,
    pushProvider?: CloudPushTokenRegistration['pushProvider']
  ): number;
  listPushTokens(userId: string): StoredPushToken[];

  ping?(): boolean;
  pruneExpired?(now: number): number;
  compactUserSyncEvents?(userId: string, options?: CompactSyncEventsOptions): CompactSyncEventsResult;
  compactAllUsersSyncEvents?(options?: CompactSyncEventsOptions): CompactSyncEventsResult[];
  getStorageStats?(): CloudStorageStats;
  close(): void;
}

export interface OAuthIdentityProfile {
  provider: OAuthProvider;
  subject: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
  avatarUrl?: string;
}

export interface OAuthVerifyInput {
  provider: OAuthProvider;
  code: string;
  idToken?: string;
  redirectUri?: string;
  rawUserPayload?: string;
}

export interface OAuthVerifier {
  verifyOAuth(input: OAuthVerifyInput): Promise<OAuthIdentityProfile>;
}

export interface EmailOtpMessage {
  email: string;
  code: string;
  expiresInSec: number;
}

export interface EmailOtpSender {
  sendOtp(message: EmailOtpMessage): Promise<void>;
}

export interface CloudPushNotification {
  eventType: EventEnvelope['payload']['type'];
  title: string;
  body: string;
  hostDeviceId: string;
  hostDeviceName: string;
  projectId: string;
  agentId: string;
  runId: string;
  data: Record<string, string>;
}

export interface PushDeliveryResult {
  ok: boolean;
  provider: CloudPushTokenRegistration['pushProvider'];
  deviceId: string;
  statusCode?: number;
  error?: string;
}

export interface PushSender {
  send(target: StoredPushToken, notification: CloudPushNotification): Promise<PushDeliveryResult>;
}

export class CloudHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CloudHttpError';
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
