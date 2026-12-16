import {
  createCipheriv,
  createDecipheriv,
  createHash,
  pbkdf2,
  randomBytes,
  randomUUID
} from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import {
  ALL_CLOUD_SYNC_DOMAINS,
  type AgentInstanceSummary,
  type CanonicalMessage,
  type CloudAuthProvider,
  type CloudAuthSession,
  type CloudCompleteOAuthRpcParams,
  type CloudCompleteOAuthRpcResult,
  type CloudConnectionStatus,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudGetStatusRpcResult,
  type CloudLogoutRpcResult,
  type CloudProxyRemoteRpcParams,
  type CloudProxyRemoteRpcResult,
  type CloudRelayFrame,
  type CloudRequestEmailCodeRpcParams,
  type CloudRequestEmailCodeRpcResult,
  type CloudSetHostRelayRpcParams,
  type CloudSetHostRelayRpcResult,
  type CloudStartOAuthRpcParams,
  type CloudStartOAuthRpcResult,
  type CloudSyncDomain,
  type CloudSyncNowRpcResult,
  type CloudSyncPullResponse,
  type CloudSyncPushRequest,
  type CloudSyncPushResponse,
  type CloudUnlockSyncRpcParams,
  type CloudUnlockSyncRpcResult,
  type CloudUserProfile,
  type CloudVerifyEmailRpcParams,
  type CloudVerifyEmailRpcResult,
  type E2eeEncryptedEnvelope,
  type EmbeddingProviderConfig,
  type EventEnvelope,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from './orchestrator.js';
import type { LocalProviderVault } from './provider-vault.js';
import type { RuntimeSettingsStore } from './runtime-config.js';
import type { SkillsManager } from './skills-manager.js';

export const DEFAULT_CLOUD_SERVER_URL = 'https://cloud.fugue.app';
export const E2EE_PBKDF2_ITERATIONS = 210_000;
export const E2EE_KEY_BYTES = 32;
const DEFAULT_REMOTE_RPC_TIMEOUT_MS = 30_000;
const DEFAULT_OAUTH_PROVIDERS: readonly CloudAuthProvider[] = [
  'email',
  'github',
  'google',
  'apple'
];

export interface RelayWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener?(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: { data?: unknown }) => void
  ): void;
  onopen?: ((ev: unknown) => void) | null;
  onmessage?: ((ev: { data?: unknown }) => void) | null;
  onclose?: ((ev: unknown) => void) | null;
  onerror?: ((ev: unknown) => void) | null;
}

export type RelayWebSocketFactory = (
  url: string,
  headers: Record<string, string>
) => RelayWebSocketLike;

export type CloudFetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

interface PersistedCloudMetadata {
  version: 1;
  deviceId: string;
  deviceName: string;
  serverUrl: string;
  hostRelayEnabled: boolean;
  kdfSaltBase64?: string;
  keyFingerprint?: string;
  lastSyncedAt?: number;
  domainRevisions: Partial<Record<CloudSyncDomain, number>>;
}

interface StandaloneSyncedAgentRecord {
  agent: AgentInstanceSummary;
  messages: CanonicalMessage[];
}

export interface CloudConnectorOptions {
  dataDir: string;
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  appVersion?: string;
  defaultServerUrl?: string;
  /** Supplies live engine capabilities advertised in `relay.hello` (`acp:*`, `native`, etc.). */
  getDeviceEngines?: () => Promise<CloudDeviceEngineCapability[]> | CloudDeviceEngineCapability[];
  /** Supplies live active run count advertised in `relay.hello`. */
  getActiveRunCount?: () => number;
  /** Executes incoming `relay.rpc_request` frames against local `gateway` RPC handlers. */
  dispatchLocalRpc?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Optional listener invoked when a remote Host Node streams a `relay.event` to this client. */
  onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  /** Optional HTTP fetch override for deterministic offline unit/E2E tests. */
  fetchImpl?: CloudFetchLike;
  /** Optional WebSocket factory override for deterministic offline unit/E2E tests. */
  webSocketFactory?: RelayWebSocketFactory;
  /** Optional clock override. */
  now?: () => number;
}

function detectHostPlatform(): CloudDevicePlatform {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

function normalizeServerUrl(raw: string | undefined, fallback = DEFAULT_CLOUD_SERVER_URL): string {
  const trimmed = (raw ?? '').trim();
  const candidate = trimmed.length > 0 ? trimmed : fallback;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new OrchestratorValidationError(`Invalid Cloud server URL: "${candidate}".`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new OrchestratorValidationError(
      `Cloud server URL must use http:// or https://, got "${parsed.protocol}".`
    );
  }
  if (parsed.username || parsed.password) {
    throw new OrchestratorValidationError('Cloud server URL must not contain embedded credentials.');
  }
  return candidate.replace(/\/+$/, '');
}

function toRelayWebSocketUrl(serverUrl: string, accessToken: string, deviceId: string): string {
  const base = normalizeServerUrl(serverUrl);
  const wsBase = base.startsWith('https://')
    ? `wss://${base.slice('https://'.length)}`
    : `ws://${base.slice('http://'.length)}`;
  const url = new URL(`${wsBase}/v1/relay`);
  url.searchParams.set('token', accessToken);
  url.searchParams.set('deviceId', deviceId);
  return url.toString();
}

function computeKeyFingerprint(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function pbkdf2Sha256Async(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    pbkdf2(
      Buffer.from(passphrase.normalize('NFKC'), 'utf8'),
      salt,
      E2EE_PBKDF2_ITERATIONS,
      E2EE_KEY_BYTES,
      'sha256',
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      }
    );
  });
}

/**
 * Derives a 256-bit AES-GCM key from the user's sync passphrase using `PBKDF2-SHA256`
 * with 210,000 iterations (`v0.7.0` Zero-Knowledge E2EE Sync).
 */
export async function deriveE2eeKey(
  passphrase: string,
  kdfSaltBase64?: string
): Promise<{ key: Buffer; kdfSaltBase64: string; keyFingerprint: string }> {
  if (typeof passphrase !== 'string' || passphrase.trim().length < 4) {
    throw new OrchestratorValidationError(
      'E2EE sync passphrase must be at least 4 characters long.'
    );
  }
  const salt =
    kdfSaltBase64 && kdfSaltBase64.trim().length > 0
      ? Buffer.from(kdfSaltBase64.trim(), 'base64')
      : randomBytes(16);
  if (salt.length < 8) {
    throw new OrchestratorValidationError('Invalid E2EE KDF salt length.');
  }
  const key = await pbkdf2Sha256Async(passphrase, salt);
  return {
    key,
    kdfSaltBase64: salt.toString('base64'),
    keyFingerprint: computeKeyFingerprint(key)
  };
}

/**
 * Encrypts a JSON-serializable payload into a versioned `E2eeEncryptedEnvelope` (`AES-256-GCM`).
 */
export function encryptE2eeEnvelope(params: {
  payload: unknown;
  key: Buffer;
  kdfSaltBase64: string;
  keyFingerprint?: string;
  revision: number;
  deviceId: string;
  now?: number;
}): E2eeEncryptedEnvelope {
  if (params.key.length !== E2EE_KEY_BYTES) {
    throw new OrchestratorValidationError('E2EE encryption key must be 32 bytes (AES-256).');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', params.key, iv);
  const plaintext = Buffer.from(JSON.stringify(params.payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    version: 1,
    kdfSaltBase64: params.kdfSaltBase64,
    ivBase64: iv.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    keyFingerprint: params.keyFingerprint ?? computeKeyFingerprint(params.key),
    revision: params.revision,
    updatedAt: params.now ?? Date.now(),
    updatedByDeviceId: params.deviceId
  };
}

/**
 * Decrypts and authenticates an `E2eeEncryptedEnvelope` (`AES-256-GCM`), re-deriving the key
 * via `PBKDF2-SHA256` whenever the envelope's `kdfSaltBase64` differs from the cached salt.
 */
export async function decryptE2eeEnvelope<T = unknown>(params: {
  envelope: E2eeEncryptedEnvelope;
  passphrase?: string;
  cachedKey?: { key: Buffer; kdfSaltBase64: string };
}): Promise<{ payload: T; key: Buffer; kdfSaltBase64: string; keyFingerprint: string }> {
  const { envelope } = params;
  if (envelope.version !== 1) {
    throw new OrchestratorValidationError(
      `Unsupported E2EE envelope version: ${String(envelope.version)}.`
    );
  }

  let key: Buffer;
  let kdfSaltBase64: string;
  if (params.cachedKey && params.cachedKey.kdfSaltBase64 === envelope.kdfSaltBase64) {
    key = params.cachedKey.key;
    kdfSaltBase64 = params.cachedKey.kdfSaltBase64;
  } else if (params.passphrase !== undefined) {
    const derived = await deriveE2eeKey(params.passphrase, envelope.kdfSaltBase64);
    key = derived.key;
    kdfSaltBase64 = derived.kdfSaltBase64;
  } else if (params.cachedKey) {
    key = params.cachedKey.key;
    kdfSaltBase64 = params.cachedKey.kdfSaltBase64;
  } else {
    throw new OrchestratorValidationError('E2EE_LOCKED: Unlock E2EE sync with your passphrase first.');
  }

  const iv = Buffer.from(envelope.ivBase64, 'base64');
  const authTag = Buffer.from(envelope.authTagBase64, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new OrchestratorValidationError('E2EE_CORRUPT: Invalid IV or authentication tag size.');
  }

  let plaintext: string;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new OrchestratorValidationError(
      'E2EE_PASSPHRASE_MISMATCH: Unable to decrypt E2EE payload (incorrect passphrase or tampered ciphertext).'
    );
  }

  let parsed: T;
  try {
    parsed = JSON.parse(plaintext) as T;
  } catch {
    throw new OrchestratorValidationError('E2EE_CORRUPT: Decrypted E2EE payload is not valid JSON.');
  }

  return {
    payload: parsed,
    key,
    kdfSaltBase64,
    keyFingerprint: computeKeyFingerprint(key)
  };
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function loadCloudMetadataSync(filePath: string, defaultServerUrl: string): PersistedCloudMetadata {
  const fallbackName = hostname().trim() || 'Fugue Desktop';
  const fallback: PersistedCloudMetadata = {
    version: 1,
    deviceId: `dev_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    deviceName: fallbackName,
    serverUrl: defaultServerUrl,
    hostRelayEnabled: false,
    domainRevisions: {}
  };

  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
        const tmp = `${filePath}.${randomUUID()}.tmp`;
        writeFileSync(tmp, JSON.stringify(fallback, null, 2), { mode: 0o600, flag: 'wx' });
        chmodSync(tmp, 0o600);
        renameSync(tmp, filePath);
        chmodSync(filePath, 0o600);
      } catch {
        // Best-effort initial deviceId persistence.
      }
      return fallback;
    }
    return fallback;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) {
      return fallback;
    }
    const domainRevisions: Partial<Record<CloudSyncDomain, number>> = {};
    if (isRecord(parsed.domainRevisions)) {
      for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
        const rev = parsed.domainRevisions[domain];
        if (typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0) {
          domainRevisions[domain] = rev;
        }
      }
    }
    let serverUrl = defaultServerUrl;
    if (typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim().length > 0) {
      try {
        serverUrl = normalizeServerUrl(parsed.serverUrl, defaultServerUrl);
      } catch {
        serverUrl = defaultServerUrl;
      }
    }
    return {
      version: 1,
      deviceId:
        typeof parsed.deviceId === 'string' && parsed.deviceId.trim().length >= 4
          ? parsed.deviceId.trim()
          : fallback.deviceId,
      deviceName:
        typeof parsed.deviceName === 'string' && parsed.deviceName.trim().length > 0
          ? parsed.deviceName.trim().slice(0, 80)
          : fallbackName,
      serverUrl,
      hostRelayEnabled: parsed.hostRelayEnabled === true,
      ...(typeof parsed.kdfSaltBase64 === 'string' && parsed.kdfSaltBase64.trim()
        ? { kdfSaltBase64: parsed.kdfSaltBase64.trim() }
        : {}),
      ...(typeof parsed.keyFingerprint === 'string' && parsed.keyFingerprint.trim()
        ? { keyFingerprint: parsed.keyFingerprint.trim() }
        : {}),
      ...(typeof parsed.lastSyncedAt === 'number' && Number.isFinite(parsed.lastSyncedAt)
        ? { lastSyncedAt: parsed.lastSyncedAt }
        : {}),
      domainRevisions
    };
  } catch {
    return fallback;
  }
}

function extractCloudAuthSession(raw: unknown, serverUrl: string): CloudAuthSession {
  const root = isRecord(raw) && isRecord(raw.session) ? raw.session : raw;
  if (!isRecord(root)) {
    throw new OrchestratorValidationError('Cloud server returned an invalid auth session payload.');
  }
  const accessToken = typeof root.accessToken === 'string' ? root.accessToken.trim() : '';
  const refreshToken =
    typeof root.refreshToken === 'string' ? root.refreshToken.trim() : accessToken;
  const expiresAt =
    typeof root.expiresAt === 'number' && Number.isFinite(root.expiresAt)
      ? root.expiresAt
      : Date.now() + 7 * 24 * 60 * 60 * 1000;
  const rawUser = isRecord(root.user) ? root.user : undefined;
  if (!accessToken || !rawUser || typeof rawUser.userId !== 'string') {
    throw new OrchestratorValidationError(
      'Cloud auth response is missing accessToken or user profile.'
    );
  }
  const providers: CloudAuthProvider[] = Array.isArray(rawUser.providers)
    ? rawUser.providers.filter(
        (p): p is CloudAuthProvider =>
          p === 'email' || p === 'github' || p === 'google' || p === 'apple'
      )
    : ['email'];
  const email = typeof rawUser.email === 'string' ? rawUser.email.trim() : '';
  const user: CloudUserProfile = {
    userId: rawUser.userId.trim(),
    email,
    displayName:
      typeof rawUser.displayName === 'string' && rawUser.displayName.trim().length > 0
        ? rawUser.displayName.trim()
        : email || rawUser.userId.trim(),
    ...(typeof rawUser.avatarUrl === 'string' && rawUser.avatarUrl.trim().length > 0
      ? { avatarUrl: rawUser.avatarUrl.trim() }
      : {}),
    providers,
    createdAt:
      typeof rawUser.createdAt === 'number' && Number.isFinite(rawUser.createdAt)
        ? rawUser.createdAt
        : Date.now()
  };
  return {
    accessToken,
    refreshToken,
    expiresAt,
    serverUrl,
    user
  };
}

const BLOCKED_RELAY_RPC_PREFIXES: readonly string[] = ['cloud.'];
const BLOCKED_RELAY_RPC_METHODS = new Set<string>([
  'provider.setCredential',
  'provider.clearCredential'
]);

/**
 * Local daemon Cloud E2EE Sync & Host-Node WebSocket Relay Connector (`v0.7.0`).
 *
 * - Persists sensitive `CloudAuthSession` tokens encrypted inside `LocalProviderVault`.
 * - Encrypts/decrypts all 4 sync domains (`providers_and_models`, `skills_and_memory`,
 *   `preferences`, `standalone_sessions`) client-side with `PBKDF2-SHA256` (210k) + `AES-256-GCM`.
 * - Maintains an opt-in auto-reconnecting `/v1/relay` WebSocket advertising live ACP/Native
 *   engine capabilities, serving `relay.rpc_request` against local gateway handlers, and
 *   streaming live `EventEnvelope`s to mobile and secondary desktop devices.
 */
export class CloudConnector {
  private readonly filePath: string;
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly providerVault: LocalProviderVault;
  private readonly runtimeSettings?: RuntimeSettingsStore;
  private readonly skillsManager?: SkillsManager;
  private readonly appVersion: string;
  private readonly getDeviceEnginesFn?: CloudConnectorOptions['getDeviceEngines'];
  private readonly getActiveRunCountFn?: () => number;
  private dispatchLocalRpcFn?: (
    method: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;
  private readonly onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  private readonly fetchImpl: CloudFetchLike;
  private readonly webSocketFactory: RelayWebSocketFactory;
  private readonly nowFn: () => number;

  private meta: PersistedCloudMetadata;
  private metaWriteQueue: Promise<void> = Promise.resolve();
  private unlockedE2ee?: {
    passphrase: string;
    key: Buffer;
    kdfSaltBase64: string;
    keyFingerprint: string;
  };
  private availableOAuthProviders: CloudAuthProvider[] = [...DEFAULT_OAUTH_PROVIDERS];
  private remoteDevices: CloudDeviceSummary[] = [];
  private lastError?: string;

  private relaySocket?: RelayWebSocketLike;
  private relayConnected = false;
  private relayConnectPromise?: Promise<void>;
  private clientRelayDemand = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  private closed = false;
  private readonly unsubscribeOrchestratorEvents: () => void;
  private readonly pendingRemoteRpcs = new Map<
    string,
    {
      resolve: (result: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(options: CloudConnectorOptions) {
    const defaultUrl = normalizeServerUrl(options.defaultServerUrl, DEFAULT_CLOUD_SERVER_URL);
    this.filePath = path.resolve(options.dataDir, 'cloud-state.json');
    this.orchestrator = options.orchestrator;
    this.providerVault = options.providerVault;
    this.runtimeSettings = options.runtimeSettings;
    this.skillsManager = options.skillsManager;
    this.appVersion = options.appVersion ?? '0.7.0';
    this.getDeviceEnginesFn = options.getDeviceEngines;
    this.getActiveRunCountFn = options.getActiveRunCount;
    this.dispatchLocalRpcFn = options.dispatchLocalRpc;
    this.onRemoteRelayEvent = options.onRemoteRelayEvent;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.webSocketFactory =
      options.webSocketFactory ??
      ((url) => {
        const GlobalWs = (globalThis as unknown as { WebSocket?: new (u: string) => RelayWebSocketLike })
          .WebSocket;
        if (!GlobalWs) {
          throw new Error('Global WebSocket runtime is unavailable in this Node.js process.');
        }
        return new GlobalWs(url);
      });
    this.nowFn = options.now ?? Date.now;
    this.meta = loadCloudMetadataSync(this.filePath, defaultUrl);

    this.unsubscribeOrchestratorEvents = this.orchestrator.onEvent((envelope) => {
      this.forwardLiveEventOverRelay(envelope);
    });

    // If already logged in and hostRelayEnabled was opted-in previously, connect non-blockingly.
    const existingSession = this.safeGetCloudSession();
    if (existingSession && this.meta.hostRelayEnabled) {
      queueMicrotask(() => {
        if (!this.closed) {
          void this.ensureRelayConnected().catch(() => undefined);
        }
      });
    }
  }

  setLocalRpcDispatcher(
    dispatcher: (method: string, params: Record<string, unknown>) => Promise<unknown>
  ): void {
    this.dispatchLocalRpcFn = dispatcher;
  }

  private safeGetCloudSession(): CloudAuthSession | undefined {
    try {
      return this.providerVault.getCloudSession();
    } catch {
      return undefined;
    }
  }

  private async persistMetadata(updater: (draft: PersistedCloudMetadata) => void): Promise<void> {
    const write = this.metaWriteQueue.then(async () => {
      const next: PersistedCloudMetadata = {
        ...this.meta,
        domainRevisions: { ...this.meta.domainRevisions }
      };
      updater(next);
      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
        await chmod(tmp, 0o600);
        await rename(tmp, this.filePath);
        this.meta = next;
        await chmod(this.filePath, 0o600);
      } finally {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
    });
    this.metaWriteQueue = write.catch(() => {});
    return write;
  }

  private async buildSelfDeviceSummary(): Promise<CloudDeviceSummary> {
    const engines = (await this.getDeviceEnginesFn?.()) ?? [];
    const activeRunCount = this.getActiveRunCountFn?.() ?? 0;
    return {
      deviceId: this.meta.deviceId,
      name: this.meta.deviceName,
      platform: detectHostPlatform(),
      isHostNode: this.meta.hostRelayEnabled,
      online: true,
      lastSeenAt: this.nowFn(),
      activeRunCount,
      engines,
      appVersion: this.appVersion
    };
  }

  private async buildStatusSnapshot(): Promise<CloudConnectionStatus> {
    const session = this.safeGetCloudSession();
    const serverUrl = session?.serverUrl ?? this.meta.serverUrl;
    const selfDevice = await this.buildSelfDeviceSummary();
    const mergedDevices: CloudDeviceSummary[] = [];
    if (session) {
      mergedDevices.push(selfDevice);
      for (const dev of this.remoteDevices) {
        if (dev.deviceId !== selfDevice.deviceId) {
          mergedDevices.push(dev);
        }
      }
    }

    const keyFingerprint = this.unlockedE2ee?.keyFingerprint ?? this.meta.keyFingerprint;
    return {
      loggedIn: Boolean(session),
      serverUrl,
      ...(session ? { user: session.user } : {}),
      deviceId: this.meta.deviceId,
      deviceName: this.meta.deviceName,
      hostRelayEnabled: this.meta.hostRelayEnabled,
      relayConnected: this.relayConnected,
      e2eeUnlocked: Boolean(this.unlockedE2ee),
      ...(keyFingerprint !== undefined ? { keyFingerprint } : {}),
      ...(this.meta.lastSyncedAt !== undefined ? { lastSyncedAt: this.meta.lastSyncedAt } : {}),
      availableOAuthProviders: [...this.availableOAuthProviders],
      devices: mergedDevices,
      ...(this.lastError !== undefined ? { error: this.lastError } : {})
    };
  }

  private async requestJson<T>(params: {
    serverUrl?: string;
    path: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    authenticated?: boolean;
  }): Promise<T> {
    const session = this.safeGetCloudSession();
    const baseUrl = normalizeServerUrl(
      params.serverUrl ?? session?.serverUrl ?? this.meta.serverUrl,
      this.meta.serverUrl
    );
    let accessToken = session?.accessToken;

    if (params.authenticated) {
      if (!session) {
        throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Sign in to Fugue Cloud first.');
      }
      if (this.nowFn() >= session.expiresAt - 60_000 && session.refreshToken) {
        const refreshed = await this.tryRefreshSession(session);
        accessToken = refreshed.accessToken;
      }
    }

    const doFetch = async (token?: string) =>
      this.fetchImpl(`${baseUrl}${params.path}`, {
        method: params.method,
        headers: {
          Accept: 'application/json',
          ...(params.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {})
      });

    let res = await doFetch(params.authenticated ? accessToken : undefined);
    if (res.status === 401 && params.authenticated && session?.refreshToken) {
      const refreshed = await this.tryRefreshSession(session);
      res = await doFetch(refreshed.accessToken);
    }

    if (!res.ok) {
      const rawErrText = await res.text().catch(() => '');
      let errMsg = `Cloud HTTP ${res.status}`;
      if (rawErrText) {
        try {
          const parsedErr = JSON.parse(rawErrText) as { error?: unknown; message?: unknown };
          const extracted =
            typeof parsedErr.message === 'string'
              ? parsedErr.message
              : typeof parsedErr.error === 'string'
                ? parsedErr.error
                : rawErrText.slice(0, 240);
          errMsg = `${errMsg}: ${extracted}`;
        } catch {
          errMsg = `${errMsg}: ${rawErrText.slice(0, 240)}`;
        }
      }
      throw new OrchestratorValidationError(errMsg);
    }

    return (await res.json()) as T;
  }

  private async tryRefreshSession(session: CloudAuthSession): Promise<CloudAuthSession> {
    try {
      const res = await this.fetchImpl(`${normalizeServerUrl(session.serverUrl)}/v1/auth/refresh`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ refreshToken: session.refreshToken })
      });
      if (!res.ok) {
        return session;
      }
      const next = extractCloudAuthSession(await res.json(), session.serverUrl);
      await this.providerVault.setCloudSession(next);
      return next;
    } catch {
      return session;
    }
  }

  private async refreshRemoteDevicesBestEffort(): Promise<void> {
    const session = this.safeGetCloudSession();
    if (!session) {
      return;
    }
    try {
      const raw = await this.requestJson<unknown>({
        path: '/v1/devices',
        method: 'GET',
        authenticated: true
      });
      if (Array.isArray(raw)) {
        this.remoteDevices = raw as CloudDeviceSummary[];
      } else if (isRecord(raw) && Array.isArray(raw.devices)) {
        this.remoteDevices = raw.devices as CloudDeviceSummary[];
      }
    } catch {
      // Keep last known presence list when offline or relay-only.
    }
  }

  async getStatus(): Promise<CloudGetStatusRpcResult> {
    if (this.safeGetCloudSession() && !this.relayConnected) {
      await this.refreshRemoteDevicesBestEffort();
    }
    return {
      status: await this.buildStatusSnapshot()
    };
  }

  async requestEmailCode(
    params: CloudRequestEmailCodeRpcParams
  ): Promise<CloudRequestEmailCodeRpcResult> {
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new OrchestratorValidationError('A valid email address is required.');
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.meta.serverUrl);
    await this.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    const res = await this.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/email/request-code',
      method: 'POST',
      body: { email }
    });
    this.lastError = undefined;
    return {
      ok: res.ok !== false,
      expiresInSec:
        typeof res.expiresInSec === 'number' && Number.isFinite(res.expiresInSec)
          ? res.expiresInSec
          : 600,
      ...(typeof res.devCodeHint === 'string' ? { devCodeHint: res.devCodeHint } : {})
    };
  }

  async verifyEmail(params: CloudVerifyEmailRpcParams): Promise<CloudVerifyEmailRpcResult> {
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new OrchestratorValidationError('A valid email address is required.');
    }
    if (!params.code?.trim() && !params.password?.trim()) {
      throw new OrchestratorValidationError('Verification code or password is required.');
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.meta.serverUrl);
    const raw = await this.requestJson<unknown>({
      serverUrl,
      path: '/v1/auth/email/verify',
      method: 'POST',
      body: {
        email,
        ...(params.code?.trim() ? { code: params.code.trim() } : {}),
        ...(params.password ? { password: params.password } : {}),
        ...(params.displayName?.trim() ? { displayName: params.displayName.trim() } : {}),
        deviceId: this.meta.deviceId,
        deviceName: this.meta.deviceName,
        platform: detectHostPlatform()
      }
    });
    const session = extractCloudAuthSession(raw, serverUrl);
    await this.providerVault.setCloudSession(session);
    await this.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    this.lastError = undefined;
    await this.refreshRemoteDevicesBestEffort();
    if (this.meta.hostRelayEnabled) {
      await this.ensureRelayConnected().catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
      });
    }
    return {
      status: await this.buildStatusSnapshot()
    };
  }

  async startOAuth(params: CloudStartOAuthRpcParams): Promise<CloudStartOAuthRpcResult> {
    if (
      params.provider !== 'github' &&
      params.provider !== 'google' &&
      params.provider !== 'apple'
    ) {
      throw new OrchestratorValidationError(`Unsupported OAuth provider: "${String(params.provider)}".`);
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.meta.serverUrl);
    await this.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    const res = await this.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/oauth/start',
      method: 'POST',
      body: {
        provider: params.provider,
        deviceId: this.meta.deviceId
      }
    });
    const authorizeUrl = typeof res.authorizeUrl === 'string' ? res.authorizeUrl.trim() : '';
    const state = typeof res.state === 'string' ? res.state.trim() : randomUUID();
    if (!authorizeUrl) {
      throw new OrchestratorValidationError('Cloud OAuth start response missing authorizeUrl.');
    }
    return { authorizeUrl, state };
  }

  async completeOAuth(params: CloudCompleteOAuthRpcParams): Promise<CloudCompleteOAuthRpcResult> {
    if (
      params.provider !== 'github' &&
      params.provider !== 'google' &&
      params.provider !== 'apple'
    ) {
      throw new OrchestratorValidationError(`Unsupported OAuth provider: "${String(params.provider)}".`);
    }
    const code = params.code.trim();
    if (!code && !params.idToken?.trim()) {
      throw new OrchestratorValidationError('OAuth authorization code or idToken is required.');
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.meta.serverUrl);
    const raw = await this.requestJson<unknown>({
      serverUrl,
      path: '/v1/auth/oauth/complete',
      method: 'POST',
      body: {
        provider: params.provider,
        code,
        ...(params.state?.trim() ? { state: params.state.trim() } : {}),
        ...(params.idToken?.trim() ? { idToken: params.idToken.trim() } : {}),
        deviceId: this.meta.deviceId,
        deviceName: this.meta.deviceName,
        platform: detectHostPlatform()
      }
    });
    const session = extractCloudAuthSession(raw, serverUrl);
    await this.providerVault.setCloudSession(session);
    await this.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    this.lastError = undefined;
    await this.refreshRemoteDevicesBestEffort();
    if (this.meta.hostRelayEnabled) {
      await this.ensureRelayConnected().catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
      });
    }
    return {
      status: await this.buildStatusSnapshot()
    };
  }

  async logout(): Promise<CloudLogoutRpcResult> {
    const existing = this.safeGetCloudSession();
    if (existing) {
      await this.requestJson<unknown>({
        path: '/v1/auth/logout',
        method: 'POST',
        body: { deviceId: this.meta.deviceId },
        authenticated: true
      }).catch(() => undefined);
    }
    this.clientRelayDemand = false;
    this.disconnectRelay();
    this.unlockedE2ee = undefined;
    this.remoteDevices = [];
    this.lastError = undefined;
    await this.providerVault.clearCloudSession().catch(() => undefined);
    return {
      status: await this.buildStatusSnapshot()
    };
  }

  // ---------------------------------------------------------------------------
  // Zero-Knowledge E2EE Sync (`PBKDF2-SHA256` 210k -> `AES-256-GCM`)
  // ---------------------------------------------------------------------------

  async unlockSync(params: CloudUnlockSyncRpcParams): Promise<CloudUnlockSyncRpcResult> {
    if (!this.safeGetCloudSession()) {
      throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Sign in before unlocking E2EE sync.');
    }
    const derived = await deriveE2eeKey(params.passphrase, this.meta.kdfSaltBase64);
    this.unlockedE2ee = {
      passphrase: params.passphrase,
      key: derived.key,
      kdfSaltBase64: derived.kdfSaltBase64,
      keyFingerprint: derived.keyFingerprint
    };
    try {
      const synced = await this.syncNow();
      return synced;
    } catch (err) {
      // If passphrase verification against existing remote ciphertext failed, do not stay unlocked.
      if (err instanceof Error && err.message.includes('E2EE_PASSPHRASE_MISMATCH')) {
        this.unlockedE2ee = undefined;
      }
      throw err;
    }
  }

  async syncNow(): Promise<CloudSyncNowRpcResult> {
    if (!this.safeGetCloudSession()) {
      throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Sign in before syncing.');
    }
    if (!this.unlockedE2ee) {
      throw new OrchestratorValidationError('E2EE_LOCKED: Unlock E2EE sync with your passphrase first.');
    }

    const pullRes = await this.requestJson<CloudSyncPullResponse>({
      path: '/v1/sync',
      method: 'GET',
      authenticated: true
    });
    const remoteItems = isRecord(pullRes?.items) ? pullRes.items : {};

    // First pass: verify & decrypt ALL remote envelopes BEFORE mutating any local domain so an
    // incorrect passphrase on an existing account never half-applies or overwrites remote data.
    const decryptedByDomain = new Map<
      CloudSyncDomain,
      { envelope: E2eeEncryptedEnvelope; payload: unknown }
    >();

    for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
      const remoteEnv = remoteItems[domain];
      if (!remoteEnv) {
        continue;
      }
      const decrypted: {
        payload: unknown;
        key: Buffer;
        kdfSaltBase64: string;
        keyFingerprint: string;
      } = await decryptE2eeEnvelope({
        envelope: remoteEnv,
        passphrase: this.unlockedE2ee.passphrase,
        cachedKey: {
          key: this.unlockedE2ee.key,
          kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64
        }
      });
      // Adopt canonical account salt from the first remote envelope so all 4 devices converge on 1 salt.
      this.unlockedE2ee = {
        passphrase: this.unlockedE2ee.passphrase,
        key: decrypted.key,
        kdfSaltBase64: decrypted.kdfSaltBase64,
        keyFingerprint: decrypted.keyFingerprint
      };
      decryptedByDomain.set(domain, {
        envelope: remoteEnv,
        payload: decrypted.payload
      });
    }

    const syncedDomains: CloudSyncDomain[] = [];
    const nextRevisions: Partial<Record<CloudSyncDomain, number>> = {
      ...this.meta.domainRevisions
    };

    for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
      const remoteEntry = decryptedByDomain.get(domain);
      const localRev = nextRevisions[domain] ?? 0;
      let baseRevision = localRev;

      if (remoteEntry) {
        if (remoteEntry.envelope.revision > localRev) {
          await this.applyDomainSnapshot(domain, remoteEntry.payload);
        }
        baseRevision = Math.max(localRev, remoteEntry.envelope.revision);
      }

      const localPayload = await this.captureDomainSnapshot(domain);
      const nextRevision = baseRevision + 1;
      const outboundEnvelope = encryptE2eeEnvelope({
        payload: localPayload,
        key: this.unlockedE2ee.key,
        kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64,
        keyFingerprint: this.unlockedE2ee.keyFingerprint,
        revision: nextRevision,
        deviceId: this.meta.deviceId,
        now: this.nowFn()
      });

      const pushReq: CloudSyncPushRequest = {
        domain,
        ...(baseRevision > 0 ? { expectedRevision: baseRevision } : {}),
        envelope: outboundEnvelope
      };
      const pushRes = await this.requestJson<CloudSyncPushResponse>({
        path: '/v1/sync',
        method: 'POST',
        body: pushReq,
        authenticated: true
      });

      if (!pushRes.ok && pushRes.conflictEnvelope) {
        const conflictDecrypted = await decryptE2eeEnvelope({
          envelope: pushRes.conflictEnvelope,
          passphrase: this.unlockedE2ee.passphrase,
          cachedKey: {
            key: this.unlockedE2ee.key,
            kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64
          }
        });
        await this.applyDomainSnapshot(domain, conflictDecrypted.payload);
        const mergedPayload = await this.captureDomainSnapshot(domain);
        const retryRev = pushRes.conflictEnvelope.revision + 1;
        const retryEnv = encryptE2eeEnvelope({
          payload: mergedPayload,
          key: conflictDecrypted.key,
          kdfSaltBase64: conflictDecrypted.kdfSaltBase64,
          keyFingerprint: conflictDecrypted.keyFingerprint,
          revision: retryRev,
          deviceId: this.meta.deviceId,
          now: this.nowFn()
        });
        const retryRes = await this.requestJson<CloudSyncPushResponse>({
          path: '/v1/sync',
          method: 'POST',
          body: {
            domain,
            expectedRevision: pushRes.conflictEnvelope.revision,
            envelope: retryEnv
          },
          authenticated: true
        });
        nextRevisions[domain] = retryRes.revision ?? retryRev;
      } else {
        nextRevisions[domain] = pushRes.revision ?? nextRevision;
      }

      syncedDomains.push(domain);
    }

    const syncedAt = this.nowFn();
    const activeE2ee = this.unlockedE2ee;
    await this.persistMetadata((draft) => {
      draft.kdfSaltBase64 = activeE2ee.kdfSaltBase64;
      draft.keyFingerprint = activeE2ee.keyFingerprint;
      draft.lastSyncedAt = syncedAt;
      draft.domainRevisions = nextRevisions;
    });
    this.lastError = undefined;

    return {
      status: await this.buildStatusSnapshot(),
      syncedDomains
    };
  }

  private async captureDomainSnapshot(domain: CloudSyncDomain): Promise<unknown> {
    if (domain === 'providers_and_models') {
      return {
        credentials: this.providerVault.exportSyncCredentials(),
        configuredModels: this.runtimeSettings?.listConfiguredModels() ?? [],
        ...(this.runtimeSettings
          ? { embeddingConfig: this.runtimeSettings.getEmbeddingConfig() }
          : {})
      };
    }

    if (domain === 'skills_and_memory') {
      if (!this.skillsManager) {
        return { skills: [], globalMemory: '' };
      }
      const listed = await this.skillsManager.listSkills({ scope: 'global' });
      const detailedSkills = [];
      for (const summary of listed.skills) {
        const detail = await this.skillsManager
          .getSkill({ id: summary.id })
          .then((r) => r.skill)
          .catch(() => undefined);
        if (detail) {
          detailedSkills.push({
            slug: detail.slug,
            name: detail.name,
            description: detail.description,
            enabled: detail.enabled,
            content: detail.content
          });
        }
      }
      return {
        skills: detailedSkills,
        globalMemory: listed.globalMemory
      };
    }

    if (domain === 'preferences') {
      return {
        generalPreferences: this.runtimeSettings?.getGeneralPreferences(),
        permissionPolicy: this.runtimeSettings?.getPermissionPolicy()
      };
    }

    // domain === 'standalone_sessions'
    const standaloneAgents = this.orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID);
    const sessions: StandaloneSyncedAgentRecord[] = standaloneAgents.map((agent) => ({
      agent,
      messages: this.orchestrator.store.listAgentMessages(agent.agentId)
    }));
    return { sessions };
  }

  private async applyDomainSnapshot(domain: CloudSyncDomain, rawPayload: unknown): Promise<void> {
    if (!isRecord(rawPayload)) {
      return;
    }

    if (domain === 'providers_and_models') {
      if (isRecord(rawPayload.credentials)) {
        await this.providerVault.importSyncCredentials(
          rawPayload.credentials as { accounts?: Record<string, unknown> }
        );
      }
      if (this.runtimeSettings && Array.isArray(rawPayload.configuredModels)) {
        for (const item of rawPayload.configuredModels) {
          if (isRecord(item) && typeof item.modelId === 'string') {
            await this.runtimeSettings
              .upsertConfiguredModel(item as unknown as ProviderModelConfigItem)
              .catch(() => undefined);
          }
        }
      }
      if (this.runtimeSettings && isRecord(rawPayload.embeddingConfig)) {
        const emb = rawPayload.embeddingConfig as unknown as EmbeddingProviderConfig;
        if (typeof emb.mode === 'string') {
          await this.runtimeSettings
            .updateEmbeddingConfig({
              mode: emb.mode,
              ...(emb.baseUrl !== undefined ? { baseUrl: emb.baseUrl } : {}),
              ...(emb.model !== undefined ? { model: emb.model } : {}),
              ...(emb.credentialProviderId !== undefined
                ? { credentialProviderId: emb.credentialProviderId }
                : {}),
              ...(emb.dimensions !== undefined ? { dimensions: emb.dimensions } : {})
            })
            .catch(() => undefined);
        }
      }
      return;
    }

    if (domain === 'skills_and_memory') {
      if (!this.skillsManager) {
        return;
      }
      if (Array.isArray(rawPayload.skills)) {
        for (const sk of rawPayload.skills) {
          if (isRecord(sk) && typeof sk.name === 'string' && typeof sk.content === 'string') {
            await this.skillsManager
              .upsertSkill({
                ...(typeof sk.slug === 'string' ? { slug: sk.slug } : {}),
                name: sk.name,
                ...(typeof sk.description === 'string' ? { description: sk.description } : {}),
                scope: 'global',
                ...(typeof sk.enabled === 'boolean' ? { enabled: sk.enabled } : {}),
                content: sk.content
              })
              .catch(() => undefined);
          }
        }
      }
      if (typeof rawPayload.globalMemory === 'string' && rawPayload.globalMemory.trim().length > 0) {
        const localMem = await this.skillsManager.readMemory('global');
        if (localMem.trim().length === 0 || localMem !== rawPayload.globalMemory) {
          await this.skillsManager
            .updateMemory({
              scope: 'global',
              content: rawPayload.globalMemory
            })
            .catch(() => undefined);
        }
      }
      return;
    }

    if (domain === 'preferences') {
      if (this.runtimeSettings && isRecord(rawPayload.generalPreferences)) {
        await this.runtimeSettings
          .updateGeneralPreferences(
            rawPayload.generalPreferences as Partial<GeneralUserPreferences>
          )
          .catch(() => undefined);
      }
      if (this.runtimeSettings && isRecord(rawPayload.permissionPolicy)) {
        await this.runtimeSettings
          .updatePermissionPolicy(
            rawPayload.permissionPolicy as Partial<ExecutionPermissionPolicy>
          )
          .catch(() => undefined);
      }
      return;
    }

    // domain === 'standalone_sessions'
    if (
      Array.isArray(rawPayload.sessions) &&
      this.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)
    ) {
      for (const entry of rawPayload.sessions) {
        if (!isRecord(entry) || !isRecord(entry.agent) || !Array.isArray(entry.messages)) {
          continue;
        }
        const remoteAgent = entry.agent as unknown as AgentInstanceSummary;
        const remoteMessages = entry.messages as CanonicalMessage[];
        if (
          typeof remoteAgent.agentId !== 'string' ||
          !remoteAgent.agentId.trim() ||
          typeof remoteAgent.displayName !== 'string' ||
          typeof remoteAgent.modelId !== 'string'
        ) {
          continue;
        }
        const existing = this.orchestrator.store.getAgent(remoteAgent.agentId);
        if (!existing) {
          await this.orchestrator
            .createAgent({
              agentId: remoteAgent.agentId,
              projectId: GENERAL_WORKSPACE_PROJECT_ID,
              displayName: remoteAgent.displayName,
              engineType: remoteAgent.engineType ?? 'native',
              modelId: remoteAgent.modelId,
              isolationMode: 'shared_tree',
              lifecycleState: 'WAITING',
              ...(remoteAgent.reasoningEffort !== undefined
                ? { reasoningEffort: remoteAgent.reasoningEffort }
                : {}),
              ...(remoteAgent.permissionMode !== undefined
                ? { permissionMode: remoteAgent.permissionMode }
                : {})
            })
            .catch(() => undefined);
          if (remoteAgent.archivedAt !== undefined) {
            this.orchestrator.store.updateAgentConfig(
              { agentId: remoteAgent.agentId, archived: true },
              remoteAgent.archivedAt
            );
          }
        }
        const localMessages = this.orchestrator.store.listAgentMessages(remoteAgent.agentId);
        if (
          this.orchestrator.store.getAgent(remoteAgent.agentId) &&
          remoteMessages.length > localMessages.length
        ) {
          this.orchestrator.store.replaceAgentMessages({
            projectId: GENERAL_WORKSPACE_PROJECT_ID,
            agentId: remoteAgent.agentId,
            messages: remoteMessages,
            modelId: remoteAgent.modelId
          });
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Host-Node & Multi-Device WebSocket Relay (`/v1/relay`)
  // ---------------------------------------------------------------------------

  async setHostRelay(params: CloudSetHostRelayRpcParams): Promise<CloudSetHostRelayRpcResult> {
    const trimmedName = params.deviceName?.trim();
    await this.persistMetadata((draft) => {
      draft.hostRelayEnabled = Boolean(params.enabled);
      if (trimmedName && trimmedName.length > 0) {
        draft.deviceName = trimmedName.slice(0, 80);
      }
    });

    const session = this.safeGetCloudSession();
    if (session) {
      if (this.meta.hostRelayEnabled) {
        await this.ensureRelayConnected().catch((err) => {
          this.lastError = err instanceof Error ? err.message : String(err);
        });
        await this.sendRelayHello();
      } else if (this.relayConnected) {
        if (this.clientRelayDemand) {
          await this.sendRelayHello();
        } else {
          this.disconnectRelay();
        }
      }
    } else if (!this.meta.hostRelayEnabled) {
      this.disconnectRelay();
    }

    return {
      status: await this.buildStatusSnapshot()
    };
  }

  async notifyCapabilitiesChanged(): Promise<void> {
    if (this.relayConnected) {
      await this.sendRelayHello().catch(() => undefined);
    }
  }

  async proxyRemoteRpc(params: CloudProxyRemoteRpcParams): Promise<CloudProxyRemoteRpcResult> {
    const targetDeviceId = params.targetDeviceId.trim();
    const method = params.method.trim();
    if (!targetDeviceId || !method) {
      throw new OrchestratorValidationError(
        'cloud.proxyRemoteRpc requires non-empty targetDeviceId and method.'
      );
    }
    if (targetDeviceId === this.meta.deviceId) {
      if (!this.dispatchLocalRpcFn) {
        throw new OrchestratorValidationError('Local RPC dispatcher is not attached.');
      }
      const localParams = isRecord(params.params) ? params.params : {};
      return { result: await this.dispatchLocalRpcFn(method, localParams) };
    }
    if (!this.safeGetCloudSession()) {
      throw new OrchestratorValidationError(
        'CLOUD_UNAUTHENTICATED: Sign in before proxying RPCs to another device.'
      );
    }

    this.clientRelayDemand = true;
    await this.ensureRelayConnected();

    const requestId = `rrpc_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const frame: CloudRelayFrame = this.unlockedE2ee
      ? {
          type: 'relay.rpc_request',
          requestId,
          sourceDeviceId: this.meta.deviceId,
          targetDeviceId,
          method: 'e2ee.encrypted',
          encryptedPayload: encryptE2eeEnvelope({
            payload: { method, params: params.params ?? {} },
            key: this.unlockedE2ee.key,
            kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64,
            keyFingerprint: this.unlockedE2ee.keyFingerprint,
            revision: 1,
            deviceId: this.meta.deviceId,
            now: this.nowFn()
          })
        }
      : {
          type: 'relay.rpc_request',
          requestId,
          sourceDeviceId: this.meta.deviceId,
          targetDeviceId,
          method,
          ...(params.params !== undefined ? { params: params.params } : {})
        };

    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRemoteRpcs.delete(requestId);
        reject(
          new OrchestratorValidationError(
            `Timed out waiting for remote Host Node "${targetDeviceId}" to respond to "${method}".`
          )
        );
      }, DEFAULT_REMOTE_RPC_TIMEOUT_MS);
      timer.unref?.();
      this.pendingRemoteRpcs.set(requestId, { resolve, reject, timer });
      try {
        this.sendRelayFrame(frame);
      } catch (err) {
        this.pendingRemoteRpcs.delete(requestId);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    return { result };
  }

  private shouldMaintainRelay(): boolean {
    return (
      !this.closed &&
      Boolean(this.safeGetCloudSession()) &&
      (this.meta.hostRelayEnabled || this.clientRelayDemand)
    );
  }

  private async ensureRelayConnected(): Promise<void> {
    if (this.relayConnected && this.relaySocket?.readyState === 1) {
      return;
    }
    if (this.relayConnectPromise) {
      return this.relayConnectPromise;
    }

    const session = this.safeGetCloudSession();
    if (!session) {
      throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Not signed in.');
    }

    const activeSession =
      this.nowFn() >= session.expiresAt - 60_000 && session.refreshToken
        ? await this.tryRefreshSession(session)
        : session;

    const wsUrl = toRelayWebSocketUrl(
      activeSession.serverUrl,
      activeSession.accessToken,
      this.meta.deviceId
    );

    this.relayConnectPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: RelayWebSocketLike;
      try {
        ws = this.webSocketFactory(wsUrl, {
          Authorization: `Bearer ${activeSession.accessToken}`
        });
      } catch (err) {
        this.relayConnectPromise = undefined;
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      this.relaySocket = ws;
      const connectTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.relayConnectPromise = undefined;
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
        reject(new Error('Timed out connecting to Fugue Cloud /v1/relay WebSocket.'));
      }, 10_000);
      connectTimeout.unref?.();

      const handleOpen = (): void => {
        if (this.relaySocket !== ws) return;
        this.relayConnected = true;
        this.reconnectAttempts = 0;
        this.lastError = undefined;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = undefined;
        }
        void this.sendRelayHello()
          .catch(() => undefined)
          .finally(() => {
            if (!settled) {
              settled = true;
              clearTimeout(connectTimeout);
              this.relayConnectPromise = undefined;
              resolve();
            }
          });
      };

      const handleMessage = (ev: { data?: unknown }): void => {
        if (this.relaySocket !== ws) return;
        const rawText =
          typeof ev.data === 'string'
            ? ev.data
            : Buffer.isBuffer(ev.data)
              ? ev.data.toString('utf8')
              : undefined;
        if (!rawText) return;
        void this.handleIncomingRelayFrame(rawText);
      };

      const handleCloseOrError = (): void => {
        if (this.relaySocket === ws) {
          this.relaySocket = undefined;
          this.relayConnected = false;
        }
        if (!settled) {
          settled = true;
          clearTimeout(connectTimeout);
          this.relayConnectPromise = undefined;
          reject(new Error('Cloud WebSocket relay connection failed or closed during handshake.'));
        }
        this.scheduleRelayReconnect();
      };

      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener('open', handleOpen);
        ws.addEventListener('message', handleMessage);
        ws.addEventListener('close', handleCloseOrError);
        ws.addEventListener('error', handleCloseOrError);
      } else {
        ws.onopen = handleOpen;
        ws.onmessage = handleMessage;
        ws.onclose = handleCloseOrError;
        ws.onerror = handleCloseOrError;
      }
    });

    return this.relayConnectPromise;
  }

  private scheduleRelayReconnect(): void {
    if (!this.shouldMaintainRelay() || this.reconnectTimer) {
      return;
    }
    const baseDelay = Math.min(30_000, 1_000 * Math.pow(2, Math.min(5, this.reconnectAttempts)));
    const jitter = Math.floor(Math.random() * 400);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.shouldMaintainRelay()) {
        return;
      }
      void this.ensureRelayConnected().catch(() => {
        this.scheduleRelayReconnect();
      });
    }, baseDelay + jitter);
    this.reconnectTimer.unref?.();
  }

  private disconnectRelay(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const ws = this.relaySocket;
    this.relaySocket = undefined;
    this.relayConnected = false;
    this.relayConnectPromise = undefined;
    if (ws) {
      try {
        ws.close(1000, 'Relay disabled');
      } catch {
        // Ignore close errors.
      }
    }
    for (const pending of this.pendingRemoteRpcs.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Cloud WebSocket relay disconnected.'));
    }
    this.pendingRemoteRpcs.clear();
  }

  private sendRelayFrame(frame: CloudRelayFrame): void {
    if (!this.relaySocket || !this.relayConnected) {
      throw new OrchestratorValidationError('Cloud WebSocket relay is not connected.');
    }
    this.relaySocket.send(JSON.stringify(frame));
  }

  private async sendRelayHello(): Promise<void> {
    if (!this.relaySocket || !this.relayConnected) {
      return;
    }
    const self = await this.buildSelfDeviceSummary();
    this.sendRelayFrame({
      type: 'relay.hello',
      deviceId: self.deviceId,
      name: self.name,
      platform: self.platform,
      isHostNode: self.isHostNode,
      activeRunCount: self.activeRunCount,
      engines: self.engines,
      ...(self.appVersion !== undefined ? { appVersion: self.appVersion } : {})
    });
  }

  private forwardLiveEventOverRelay(envelope: EventEnvelope): void {
    if (!this.relayConnected || !this.meta.hostRelayEnabled || !this.relaySocket) {
      return;
    }
    try {
      const frame: CloudRelayFrame = this.unlockedE2ee
        ? {
            type: 'relay.event',
            sourceDeviceId: this.meta.deviceId,
            encryptedPayload: encryptE2eeEnvelope({
              payload: envelope,
              key: this.unlockedE2ee.key,
              kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64,
              keyFingerprint: this.unlockedE2ee.keyFingerprint,
              revision: 1,
              deviceId: this.meta.deviceId,
              now: this.nowFn()
            })
          }
        : {
            type: 'relay.event',
            sourceDeviceId: this.meta.deviceId,
            envelope
          };
      this.sendRelayFrame(frame);
    } catch {
      // Never disrupt local orchestrator event dispatch on transient relay socket errors.
    }
  }

  private async handleIncomingRelayFrame(rawJson: string): Promise<void> {
    let frame: CloudRelayFrame;
    try {
      frame = JSON.parse(rawJson) as CloudRelayFrame;
    } catch {
      return;
    }
    if (!isRecord(frame) || typeof frame.type !== 'string') {
      return;
    }

    if (frame.type === 'relay.ping') {
      try {
        this.sendRelayFrame({ type: 'relay.pong', ts: frame.ts });
      } catch {
        // Ignore
      }
      return;
    }

    if (frame.type === 'relay.presence') {
      if (Array.isArray(frame.devices)) {
        this.remoteDevices = frame.devices;
      }
      return;
    }

    if (frame.type === 'relay.rpc_response') {
      if (frame.targetDeviceId && frame.targetDeviceId !== this.meta.deviceId) {
        return;
      }
      const pending = this.pendingRemoteRpcs.get(frame.requestId);
      if (!pending) {
        return;
      }
      this.pendingRemoteRpcs.delete(frame.requestId);
      clearTimeout(pending.timer);

      if (frame.encryptedPayload) {
        try {
          const decrypted = await decryptE2eeEnvelope<{
            ok: boolean;
            result?: unknown;
            error?: { code: number; message: string };
          }>({
            envelope: frame.encryptedPayload,
            ...(this.unlockedE2ee
              ? {
                  passphrase: this.unlockedE2ee.passphrase,
                  cachedKey: {
                    key: this.unlockedE2ee.key,
                    kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64
                  }
                }
              : {})
          });
          if (!decrypted.payload.ok) {
            pending.reject(
              new OrchestratorValidationError(
                decrypted.payload.error?.message ?? 'Remote Host Node RPC failed.'
              )
            );
            return;
          }
          pending.resolve(decrypted.payload.result);
        } catch (err) {
          pending.reject(err instanceof Error ? err : new Error(String(err)));
        }
        return;
      }

      if (!frame.ok) {
        pending.reject(
          new OrchestratorValidationError(frame.error?.message ?? 'Remote Host Node RPC failed.')
        );
        return;
      }
      pending.resolve(frame.result);
      return;
    }

    if (frame.type === 'relay.event') {
      if (frame.sourceDeviceId === this.meta.deviceId) {
        return;
      }
      if (frame.targetDeviceId && frame.targetDeviceId !== this.meta.deviceId) {
        return;
      }
      let envelope = frame.envelope;
      if (!envelope && frame.encryptedPayload && this.unlockedE2ee) {
        try {
          const decrypted = await decryptE2eeEnvelope<
            EventEnvelope | { envelope?: EventEnvelope }
          >({
            envelope: frame.encryptedPayload,
            passphrase: this.unlockedE2ee.passphrase,
            cachedKey: {
              key: this.unlockedE2ee.key,
              kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64
            }
          });
          const unwrapped = decrypted.payload;
          envelope =
            isRecord(unwrapped) && isRecord((unwrapped as { envelope?: unknown }).envelope)
              ? ((unwrapped as { envelope: EventEnvelope }).envelope)
              : (unwrapped as EventEnvelope);
        } catch {
          return;
        }
      }
      if (envelope) {
        this.onRemoteRelayEvent?.(frame.sourceDeviceId, envelope);
      }
      return;
    }

    if (frame.type === 'relay.rpc_request') {
      if (frame.targetDeviceId !== this.meta.deviceId) {
        return;
      }
      const sendResponse = (payload: {
        ok: boolean;
        result?: unknown;
        error?: { code: number; message: string };
      }): void => {
        try {
          if (frame.encryptedPayload && this.unlockedE2ee) {
            this.sendRelayFrame({
              type: 'relay.rpc_response',
              requestId: frame.requestId,
              sourceDeviceId: this.meta.deviceId,
              targetDeviceId: frame.sourceDeviceId,
              ok: payload.ok,
              encryptedPayload: encryptE2eeEnvelope({
                payload,
                key: this.unlockedE2ee.key,
                kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64,
                keyFingerprint: this.unlockedE2ee.keyFingerprint,
                revision: 1,
                deviceId: this.meta.deviceId,
                now: this.nowFn()
              })
            });
            return;
          }
          this.sendRelayFrame({
            type: 'relay.rpc_response',
            requestId: frame.requestId,
            sourceDeviceId: this.meta.deviceId,
            targetDeviceId: frame.sourceDeviceId,
            ok: payload.ok,
            ...(payload.result !== undefined ? { result: payload.result } : {}),
            ...(payload.error !== undefined ? { error: payload.error } : {})
          });
        } catch {
          // Ignore send errors on closed socket.
        }
      };

      if (!this.meta.hostRelayEnabled || !this.dispatchLocalRpcFn) {
        sendResponse({
          ok: false,
          error: {
            code: -32001,
            message: 'Host Node remote relay is disabled on this desktop.'
          }
        });
        return;
      }

      let method = frame.method;
      let rpcParams: Record<string, unknown> = isRecord(frame.params) ? frame.params : {};

      if (frame.encryptedPayload) {
        if (!this.unlockedE2ee) {
          sendResponse({
            ok: false,
            error: {
              code: -32002,
              message: 'E2EE_LOCKED: Target Host Node has not unlocked E2EE sync yet.'
            }
          });
          return;
        }
        try {
          const decrypted = await decryptE2eeEnvelope<{
            method: string;
            params?: unknown;
          }>({
            envelope: frame.encryptedPayload,
            passphrase: this.unlockedE2ee.passphrase,
            cachedKey: {
              key: this.unlockedE2ee.key,
              kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64
            }
          });
          method = decrypted.payload.method;
          rpcParams = isRecord(decrypted.payload.params) ? decrypted.payload.params : {};
        } catch (err) {
          sendResponse({
            ok: false,
            error: {
              code: -32003,
              message: err instanceof Error ? err.message : String(err)
            }
          });
          return;
        }
      }

      if (
        BLOCKED_RELAY_RPC_METHODS.has(method) ||
        BLOCKED_RELAY_RPC_PREFIXES.some((prefix) => method.startsWith(prefix))
      ) {
        sendResponse({
          ok: false,
          error: {
            code: -32601,
            message: `RPC method "${method}" is restricted from remote relay execution.`
          }
        });
        return;
      }

      try {
        const result = await this.dispatchLocalRpcFn(method, rpcParams);
        sendResponse({ ok: true, result });
      } catch (err) {
        sendResponse({
          ok: false,
          error: {
            code: -32000,
            message: err instanceof Error ? err.message : String(err)
          }
        });
      }
    }
  }

  close(): void {
    this.closed = true;
    this.unsubscribeOrchestratorEvents();
    this.disconnectRelay();
    this.unlockedE2ee = undefined;
  }
}
