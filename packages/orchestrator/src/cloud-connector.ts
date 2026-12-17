import {
  createCipheriv,
  createDecipheriv,
  createHash,
  pbkdf2,
  randomBytes,
  randomUUID
} from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import path from 'node:path';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  ALL_CLOUD_SYNC_DOMAINS,
  buildScopedModelKey,
  type AgentInstanceSummary,
  type CanonicalMessage,
  type CloudAuthProvider,
  type CloudAuthSession,
  type CloudClockSyncResponse,
  type CloudCompleteOAuthRpcParams,
  type CloudCompleteOAuthRpcResult,
  type CloudConnectionStatus,
  type CloudCreatePairTokenRpcResult,
  type CloudDeltaPullResponse,
  type CloudDeltaPushRequest,
  type CloudDeltaPushResponse,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudGetStatusRpcResult,
  type CloudLanPairingInfo,
  type CloudLogoutRpcResult,
  type CloudProxyRemoteRpcParams,
  type CloudProxyRemoteRpcResult,
  type CloudRelayFrame,
  type CloudRequestEmailCodeRpcParams,
  type CloudRequestEmailCodeRpcResult,
  type CloudRevokeDeviceRpcParams,
  type CloudRevokeDeviceRpcResult,
  type CloudSetHostRelayRpcParams,
  type CloudSetHostRelayRpcResult,
  type CloudStartOAuthRpcParams,
  type CloudStartOAuthRpcResult,
  type CloudSyncConversationEventType,
  type CloudSyncDomain,
  type CloudSyncEventPushInput,
  type CloudSyncEventRecord,
  type CloudSyncItemKind,
  type CloudSyncItemPushInput,
  type CloudSyncItemRecord,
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
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type SyncedConversationMessagePayload,
  type SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from './orchestrator.js';
import {
  normalizeProviderId,
  requireProvider,
  type LocalProviderVault
} from './provider-vault.js';
import type { RuntimeSettingsStore } from './runtime-config.js';
import type { SkillsManager } from './skills-manager.js';
import { isInternalSystemUserPromptText } from './store.js';

declare const __FUGUE_BUILD_CLOUD_SERVER_URL__: string | undefined;

export const LEGACY_PLACEHOLDER_CLOUD_SERVER_URL = 'https://cloud.fugue.app';

export function resolveDefaultCloudServerUrl(): string {
  const envUrl =
    typeof process !== 'undefined' && process.env
      ? process.env.FUGUE_CLOUD_SERVER_URL?.trim() || process.env.FUGUE_CLOUD_URL?.trim()
      : undefined;
  if (envUrl && envUrl.length > 0) {
    return envUrl.replace(/\/+$/, '');
  }
  const buildUrl =
    typeof __FUGUE_BUILD_CLOUD_SERVER_URL__ !== 'undefined' &&
    typeof __FUGUE_BUILD_CLOUD_SERVER_URL__ === 'string'
      ? __FUGUE_BUILD_CLOUD_SERVER_URL__.trim()
      : '';
  if (buildUrl.length > 0) {
    return buildUrl.replace(/\/+$/, '');
  }
  return LEGACY_PLACEHOLDER_CLOUD_SERVER_URL;
}

export const DEFAULT_CLOUD_SERVER_URL: string = resolveDefaultCloudServerUrl();
export const E2EE_PBKDF2_ITERATIONS = 210_000;
export const E2EE_KEY_BYTES = 32;
export const REMOTE_SYNC_EVENT_RUN_PREFIX = 'sync_remote_';
const DEFAULT_REMOTE_RPC_TIMEOUT_MS = 30_000;
const MAX_APPLIED_EVENT_IDS = 2_048;
const DEFAULT_OAUTH_PROVIDERS: readonly CloudAuthProvider[] = [
  'email',
  'github',
  'google',
  'apple'
];
const VALID_DEVICE_PLATFORMS = new Set<string>(ALL_CLOUD_DEVICE_PLATFORMS);

export interface LwwVersionStamp {
  calibratedTsMs: number;
  deviceId: string;
}

/**
 * Deterministic Last-Write-Wins (LWW) total order across `(calibratedTsMs, deviceId)`.
 * Returns `> 0` when `a` is strictly newer than `b`, `< 0` when older, and `0` when equal.
 */
export function compareLwwTimestamps(a: LwwVersionStamp, b: LwwVersionStamp): number {
  if (a.calibratedTsMs !== b.calibratedTsMs) {
    return a.calibratedTsMs - b.calibratedTsMs;
  }
  return a.deviceId.localeCompare(b.deviceId);
}

/**
 * Checks whether an IPv4 address belongs to a private RFC-1918 LAN subnet (`10/8`, `172.16/12`, `192.168/16`).
 */
export function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) {
    return false;
  }
  const nums = parts.map((segment) => {
    if (!/^\d{1,3}$/.test(segment)) {
      return -1;
    }
    return Number.parseInt(segment, 10);
  });
  if (nums.some((n) => n < 0 || n > 255)) {
    return false;
  }
  const a = nums[0]!;
  const b = nums[1]!;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Detects the primary non-internal IPv4 LAN address of the current desktop machine
 * for zero-account Wi-Fi QR pairing (`fugue://lan?...`).
 */
export function detectPrimaryLanIpv4(
  interfacesOverride?: ReturnType<typeof networkInterfaces>
): string | undefined {
  const ifaces = interfacesOverride ?? networkInterfaces();
  const fallbackCandidates: string[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    // Deprioritize virtual bridge/tunnel interfaces behind physical Wi-Fi / Ethernet NICs.
    const isVirtual =
      lowerName.startsWith('utun') ||
      lowerName.startsWith('tun') ||
      lowerName.startsWith('tap') ||
      lowerName.startsWith('docker') ||
      lowerName.startsWith('br-') ||
      lowerName.startsWith('veth') ||
      lowerName.startsWith('vmnet') ||
      lowerName.startsWith('vboxnet') ||
      lowerName.includes('wsl');

    for (const entry of entries) {
      const family = String(entry.family);
      if (entry.internal || (family !== 'IPv4' && family !== '4')) {
        continue;
      }
      const addr = entry.address.trim();
      if (!isPrivateLanIpv4(addr)) {
        continue;
      }
      if (!isVirtual) {
        return addr;
      }
      fallbackCandidates.push(addr);
    }
  }

  return fallbackCandidates[0];
}

export interface StrippedSyncTranscriptEntry {
  messageId: string;
  role: 'user' | 'assistant';
  text: string;
  createdAtMs: number;
}

/**
 * Extracts clean user prompts and final assistant answers from canonical session history,
 * stripping intermediate `thinking` blocks and `tool_call` / `tool_result` logs (`v0.8.0`).
 */
export function stripCanonicalMessagesForSync(
  messages: readonly CanonicalMessage[]
): StrippedSyncTranscriptEntry[] {
  const result: StrippedSyncTranscriptEntry[] = [];
  let pendingAssistantGroup: CanonicalMessage[] = [];

  const flushAssistantGroup = (): void => {
    if (pendingAssistantGroup.length === 0) {
      return;
    }
    // Prefer terminal assistant turns without tool_call blocks; fall back to the last text-bearing turn.
    let chosen: CanonicalMessage | undefined;
    for (let i = pendingAssistantGroup.length - 1; i >= 0; i -= 1) {
      const candidate = pendingAssistantGroup[i]!;
      const hasToolCall = candidate.blocks.some((b) => b.type === 'tool_call');
      const hasText = candidate.blocks.some((b) => b.type === 'text' && b.text.trim().length > 0);
      if (!hasToolCall && hasText) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) {
      for (let i = pendingAssistantGroup.length - 1; i >= 0; i -= 1) {
        const candidate = pendingAssistantGroup[i]!;
        if (candidate.blocks.some((b) => b.type === 'text' && b.text.trim().length > 0)) {
          chosen = candidate;
          break;
        }
      }
    }
    pendingAssistantGroup = [];
    if (!chosen) {
      return;
    }
    const cleanText = chosen.blocks
      .filter((b): b is Extract<CanonicalMessage['blocks'][number], { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (cleanText.length > 0) {
      result.push({
        messageId: chosen.id,
        role: 'assistant',
        text: cleanText,
        createdAtMs: chosen.createdAt
      });
    }
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      const hasOnlyToolResults =
        msg.blocks.length > 0 && msg.blocks.every((b) => b.type === 'tool_result');
      if (hasOnlyToolResults) {
        continue;
      }
      flushAssistantGroup();
      const userText = msg.blocks
        .filter((b): b is Extract<CanonicalMessage['blocks'][number], { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      if (!userText || isInternalSystemUserPromptText(userText)) {
        continue;
      }
      result.push({
        messageId: msg.id,
        role: 'user',
        text: userText,
        createdAtMs: msg.createdAt
      });
      continue;
    }

    if (msg.role === 'assistant') {
      pendingAssistantGroup.push(msg);
    }
  }

  flushAssistantGroup();
  return result;
}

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
  version: 2;
  deviceId: string;
  deviceName: string;
  serverUrl: string;
  hostRelayEnabled: boolean;
  kdfSaltBase64?: string;
  keyFingerprint?: string;
  lastSyncedAt?: number;
  domainRevisions: Partial<Record<CloudSyncDomain, number>>;
  syncCursorSeq: number;
  clockOffsetMs: number;
  itemVersions: Record<string, LwwVersionStamp>;
  itemDigests: Record<string, string>;
  syncedConversationIds: string[];
  appliedEventIds: string[];
}

interface StandaloneSyncedAgentRecord {
  agent: AgentInstanceSummary;
  messages: CanonicalMessage[];
}

interface PendingOutboxItemEntry {
  itemKind: CloudSyncItemKind;
  itemKey: string;
  calibratedTsMs: number;
  deviceId: string;
  deleted?: boolean;
  payload: unknown;
  digest: string;
}

interface PendingOutboxEventEntry {
  eventId: string;
  conversationId: string;
  eventType: CloudSyncConversationEventType;
  calibratedTsMs: number;
  deviceId: string;
  payload: unknown;
}

class CloudHttpStatusError extends OrchestratorValidationError {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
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
  /** Supplies zero-account LAN direct pairing coordinates (`fugue://lan?...`) when gateway is listening. */
  getLanPairingInfo?: (deviceName: string) => CloudLanPairingInfo | undefined;
  /** Executes incoming `relay.rpc_request` frames against local `gateway` RPC handlers. */
  dispatchLocalRpc?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Optional listener invoked when a remote Host Node streams a `relay.event` to this client. */
  onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  /** Optional callback invoked when remote `sync.delta` updates a standalone session's canonical messages. */
  onStandaloneSessionSynced?: (agentId: string, messages: CanonicalMessage[]) => void;
  /** Optional callback invoked when remote `sync.delta` upserts or removes a configured model profile. */
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => void;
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

function computePayloadDigest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function itemCompositeKey(itemKind: CloudSyncItemKind, itemKey: string): string {
  return `${itemKind}:${itemKey}`;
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
 * with 210,000 iterations (`v0.7.0+` Zero-Knowledge E2EE Sync).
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
    version: 2,
    deviceId: `dev_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    deviceName: fallbackName,
    serverUrl: defaultServerUrl,
    hostRelayEnabled: false,
    domainRevisions: {},
    syncCursorSeq: 0,
    clockOffsetMs: 0,
    itemVersions: {},
    itemDigests: {},
    syncedConversationIds: [],
    appliedEventIds: []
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
    let upgradedLegacyServerUrl = false;
    if (typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim().length > 0) {
      try {
        const normalizedPersisted = normalizeServerUrl(parsed.serverUrl, defaultServerUrl);
        if (
          normalizedPersisted === LEGACY_PLACEHOLDER_CLOUD_SERVER_URL &&
          defaultServerUrl !== LEGACY_PLACEHOLDER_CLOUD_SERVER_URL
        ) {
          serverUrl = defaultServerUrl;
          upgradedLegacyServerUrl = true;
        } else {
          serverUrl = normalizedPersisted;
        }
      } catch {
        serverUrl = defaultServerUrl;
      }
    }

    const itemVersions: Record<string, LwwVersionStamp> = {};
    if (isRecord(parsed.itemVersions)) {
      for (const [k, v] of Object.entries(parsed.itemVersions)) {
        if (
          isRecord(v) &&
          typeof v.calibratedTsMs === 'number' &&
          Number.isFinite(v.calibratedTsMs) &&
          typeof v.deviceId === 'string' &&
          v.deviceId.trim().length > 0
        ) {
          itemVersions[k] = {
            calibratedTsMs: v.calibratedTsMs,
            deviceId: v.deviceId.trim()
          };
        }
      }
    }

    const itemDigests: Record<string, string> = {};
    if (isRecord(parsed.itemDigests)) {
      for (const [k, v] of Object.entries(parsed.itemDigests)) {
        if (typeof v === 'string' && v.length > 0) {
          itemDigests[k] = v;
        }
      }
    }

    const syncedConversationIds = Array.isArray(parsed.syncedConversationIds)
      ? parsed.syncedConversationIds.filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0
        )
      : [];
    const appliedEventIds = Array.isArray(parsed.appliedEventIds)
      ? parsed.appliedEventIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .slice(-MAX_APPLIED_EVENT_IDS)
      : [];

    const loadedMeta: PersistedCloudMetadata = {
      version: 2,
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
      domainRevisions,
      syncCursorSeq:
        typeof parsed.syncCursorSeq === 'number' &&
        Number.isSafeInteger(parsed.syncCursorSeq) &&
        parsed.syncCursorSeq >= 0
          ? parsed.syncCursorSeq
          : 0,
      clockOffsetMs:
        typeof parsed.clockOffsetMs === 'number' && Number.isFinite(parsed.clockOffsetMs)
          ? Math.round(parsed.clockOffsetMs)
          : 0,
      itemVersions,
      itemDigests,
      syncedConversationIds,
      appliedEventIds
    };
    if (upgradedLegacyServerUrl) {
      try {
        const tmp = `${filePath}.${randomUUID()}.tmp`;
        writeFileSync(tmp, JSON.stringify(loadedMeta, null, 2), { mode: 0o600, flag: 'wx' });
        chmodSync(tmp, 0o600);
        renameSync(tmp, filePath);
        chmodSync(filePath, 0o600);
      } catch {
        // Best-effort persistence of upgraded default serverUrl.
      }
    }
    return loadedMeta;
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

function normalizeRemoteDeviceSummary(raw: unknown): CloudDeviceSummary | undefined {
  if (!isRecord(raw) || typeof raw.deviceId !== 'string' || !raw.deviceId.trim()) {
    return undefined;
  }
  const rawPlatform = typeof raw.platform === 'string' ? raw.platform.trim() : 'web';
  const platform: CloudDevicePlatform = VALID_DEVICE_PLATFORMS.has(rawPlatform)
    ? (rawPlatform as CloudDevicePlatform)
    : 'web';
  return {
    deviceId: raw.deviceId.trim(),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.deviceId.trim(),
    platform,
    isHostNode: raw.isHostNode === true,
    online: raw.online === true,
    lastSeenAt:
      typeof raw.lastSeenAt === 'number' && Number.isFinite(raw.lastSeenAt)
        ? raw.lastSeenAt
        : Date.now(),
    activeRunCount:
      typeof raw.activeRunCount === 'number' && Number.isFinite(raw.activeRunCount)
        ? Math.max(0, Math.floor(raw.activeRunCount))
        : 0,
    engines: Array.isArray(raw.engines)
      ? (raw.engines as CloudDeviceEngineCapability[])
      : [],
    ...(typeof raw.appVersion === 'string' && raw.appVersion.trim()
      ? { appVersion: raw.appVersion.trim() }
      : {})
  };
}

const BLOCKED_RELAY_RPC_PREFIXES: readonly string[] = ['cloud.'];
const BLOCKED_RELAY_RPC_METHODS = new Set<string>([
  'provider.setCredential',
  'provider.clearCredential'
]);

/**
 * Local daemon Cloud Lock-Free Delta Sync, Zero-Knowledge E2EE & Host-Node Relay Connector (`v0.8.0`).
 *
 * - Calibrates NTP-style `clockOffsetMs` via `GET /v1/time`, `/v1/delta/*`, and `relay.pong`.
 * - Pushes/pulls per-item millisecond LWW records (`provider`, `model`, `skill`, `memory`,
 *   `preference`, `conversation_meta`) and stripped real-time standalone conversation messages
 *   (`message.user`, `message.assistant_result`) via `/v1/delta/*` + live WS `sync.delta`,
 *   with automatic fallback to legacy `v0.7.0` `/v1/sync` servers.
 * - Supports multi-instance device revocation (`DELETE /v1/devices/:id`) and zero-account
 *   LAN direct pairing (`status.lanPairing` -> `fugue://lan?...`).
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
  private getLanPairingInfoFn?: (deviceName: string) => CloudLanPairingInfo | undefined;
  private dispatchLocalRpcFn?: (
    method: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;
  private readonly onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  private readonly onStandaloneSessionSynced?: (
    agentId: string,
    messages: CanonicalMessage[]
  ) => void;
  private readonly onModelConfigSynced?: (
    item: ProviderModelConfigItem,
    deleted: boolean
  ) => void;
  private readonly fetchImpl: CloudFetchLike;
  private readonly webSocketFactory: RelayWebSocketFactory;
  private readonly nowFn: () => number;

  private meta: PersistedCloudMetadata;
  private metaWriteQueue: Promise<void> = Promise.resolve();
  private syncQueue: Promise<void> = Promise.resolve();
  private lastIssuedCalibratedTsMs = 0;

  private unlockedE2ee?: {
    passphrase: string;
    key: Buffer;
    kdfSaltBase64: string;
    keyFingerprint: string;
  };
  private availableOAuthProviders: CloudAuthProvider[] = [...DEFAULT_OAUTH_PROVIDERS];
  private remoteDevices: CloudDeviceSummary[] = [];
  private lastError?: string;

  private readonly pendingItemOutbox = new Map<string, PendingOutboxItemEntry>();
  private readonly pendingEventOutbox: PendingOutboxEventEntry[] = [];
  private readonly pendingOutboxEventIds = new Set<string>();
  private readonly appliedEventIdSet = new Set<string>();
  private readonly activeStandaloneRunText = new Map<
    string,
    { agentId: string; text: string }
  >();
  private deltaEndpointSupported: boolean | undefined;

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
    const defaultUrl = normalizeServerUrl(
      options.defaultServerUrl,
      resolveDefaultCloudServerUrl()
    );
    this.filePath = path.resolve(options.dataDir, 'cloud-state.json');
    this.orchestrator = options.orchestrator;
    this.providerVault = options.providerVault;
    this.runtimeSettings = options.runtimeSettings;
    this.skillsManager = options.skillsManager;
    this.appVersion = options.appVersion ?? '0.8.0';
    this.getDeviceEnginesFn = options.getDeviceEngines;
    this.getActiveRunCountFn = options.getActiveRunCount;
    this.getLanPairingInfoFn = options.getLanPairingInfo;
    this.dispatchLocalRpcFn = options.dispatchLocalRpc;
    this.onRemoteRelayEvent = options.onRemoteRelayEvent;
    this.onStandaloneSessionSynced = options.onStandaloneSessionSynced;
    this.onModelConfigSynced = options.onModelConfigSynced;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.webSocketFactory =
      options.webSocketFactory ??
      ((url) => {
        const GlobalWs = (
          globalThis as unknown as { WebSocket?: new (u: string) => RelayWebSocketLike }
        ).WebSocket;
        if (!GlobalWs) {
          throw new Error('Global WebSocket runtime is unavailable in this Node.js process.');
        }
        return new GlobalWs(url);
      });
    this.nowFn = options.now ?? Date.now;
    this.meta = loadCloudMetadataSync(this.filePath, defaultUrl);
    for (const id of this.meta.appliedEventIds) {
      this.appliedEventIdSet.add(id);
    }

    this.unsubscribeOrchestratorEvents = this.orchestrator.onEvent((envelope) => {
      this.forwardLiveEventOverRelay(envelope);
      this.observeLocalStandaloneConversationEvent(envelope);
    });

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

  setLanPairingInfoProvider(
    provider: (deviceName: string) => CloudLanPairingInfo | undefined
  ): void {
    this.getLanPairingInfoFn = provider;
  }

  getDeviceId(): string {
    return this.meta.deviceId;
  }

  getDeviceName(): string {
    return this.meta.deviceName;
  }

  isHostRelayEnabled(): boolean {
    return this.meta.hostRelayEnabled;
  }

  getClockOffsetMs(): number {
    return this.meta.clockOffsetMs;
  }

  /**
   * Returns current wall-clock time in milliseconds adjusted by the NTP-calibrated server offset.
   */
  calibratedNowMs(): number {
    return Math.round(this.nowFn() + this.meta.clockOffsetMs);
  }

  private nextCalibratedTimestampMs(): number {
    const candidate = this.calibratedNowMs();
    const monotonic =
      candidate > this.lastIssuedCalibratedTsMs ? candidate : this.lastIssuedCalibratedTsMs + 1;
    this.lastIssuedCalibratedTsMs = monotonic;
    return monotonic;
  }

  private updateClockOffsetFromServerTime(serverTimeMs: unknown, localReferenceMs?: number): void {
    if (typeof serverTimeMs !== 'number' || !Number.isFinite(serverTimeMs) || serverTimeMs <= 0) {
      return;
    }
    const refLocal =
      typeof localReferenceMs === 'number' && Number.isFinite(localReferenceMs)
        ? localReferenceMs
        : this.nowFn();
    const measuredOffset = Math.round(serverTimeMs - refLocal);
    this.meta.clockOffsetMs = measuredOffset;
  }

  /**
   * Performs an NTP-style round-trip clock offset measurement against `GET /v1/time`.
   * Gracefully returns the existing offset when offline or against legacy `v0.7.0` servers.
   */
  async calibrateClock(serverUrl?: string): Promise<number> {
    const t0 = this.nowFn();
    try {
      const res = await this.requestJson<CloudClockSyncResponse>({
        ...(serverUrl ? { serverUrl } : {}),
        path: '/v1/time',
        method: 'GET',
        authenticated: Boolean(this.safeGetCloudSession())
      });
      const t1 = this.nowFn();
      if (isRecord(res) && typeof res.serverTimeMs === 'number') {
        const midpoint = t0 + (t1 - t0) / 2;
        this.updateClockOffsetFromServerTime(res.serverTimeMs, midpoint);
        await this.persistMetadata((draft) => {
          draft.clockOffsetMs = this.meta.clockOffsetMs;
        });
      }
    } catch {
      // Offline or v0.7.0 server without /v1/time: retain last calibrated offset.
    }
    return this.meta.clockOffsetMs;
  }

  getPendingOutboxCount(): number {
    return this.pendingItemOutbox.size + this.pendingEventOutbox.length;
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
        version: 2,
        domainRevisions: { ...this.meta.domainRevisions },
        itemVersions: { ...this.meta.itemVersions },
        itemDigests: { ...this.meta.itemDigests },
        syncedConversationIds: [...this.meta.syncedConversationIds],
        appliedEventIds: [...this.meta.appliedEventIds]
      };
      updater(next);
      if (next.appliedEventIds.length > MAX_APPLIED_EVENT_IDS) {
        next.appliedEventIds = next.appliedEventIds.slice(-MAX_APPLIED_EVENT_IDS);
      }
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

  private markEventAppliedInMemory(eventId: string): boolean {
    if (!eventId || this.appliedEventIdSet.has(eventId)) {
      return false;
    }
    this.appliedEventIdSet.add(eventId);
    this.meta.appliedEventIds.push(eventId);
    if (this.meta.appliedEventIds.length > MAX_APPLIED_EVENT_IDS) {
      const evicted = this.meta.appliedEventIds.splice(
        0,
        this.meta.appliedEventIds.length - MAX_APPLIED_EVENT_IDS
      );
      for (const oldId of evicted) {
        this.appliedEventIdSet.delete(oldId);
      }
    }
    return true;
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
      lastSeenAt: this.calibratedNowMs(),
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
    const lanPairing = this.getLanPairingInfoFn?.(this.meta.deviceName);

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
      syncCursorSeq: this.meta.syncCursorSeq,
      clockOffsetMs: this.meta.clockOffsetMs,
      pendingOutboxCount: this.getPendingOutboxCount(),
      ...(lanPairing !== undefined ? { lanPairing } : {}),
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

    const t0 = this.nowFn();
    let res = await doFetch(params.authenticated ? accessToken : undefined);
    if (res.status === 401 && params.authenticated && session?.refreshToken) {
      const refreshed = await this.tryRefreshSession(session);
      res = await doFetch(refreshed.accessToken);
    }
    const t1 = this.nowFn();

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
      throw new CloudHttpStatusError(res.status, errMsg);
    }

    const json = (await res.json()) as T;
    if (isRecord(json) && typeof json.serverTimeMs === 'number') {
      this.updateClockOffsetFromServerTime(json.serverTimeMs, t0 + (t1 - t0) / 2);
    }
    return json;
  }

  private async tryRefreshSession(session: CloudAuthSession): Promise<CloudAuthSession> {
    try {
      const res = await this.fetchImpl(`${normalizeServerUrl(session.serverUrl)}/v1/auth/refresh`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ refreshToken: session.refreshToken, deviceId: this.meta.deviceId })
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
      const list = Array.isArray(raw)
        ? raw
        : isRecord(raw) && Array.isArray(raw.devices)
          ? raw.devices
          : undefined;
      if (list) {
        this.remoteDevices = list
          .map(normalizeRemoteDeviceSummary)
          .filter((d): d is CloudDeviceSummary => d !== undefined);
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
    this.deltaEndpointSupported = undefined;
    await this.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    this.lastError = undefined;
    await this.calibrateClock(serverUrl);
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
    this.deltaEndpointSupported = undefined;
    await this.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    this.lastError = undefined;
    await this.calibrateClock(serverUrl);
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

  async createPairToken(): Promise<CloudCreatePairTokenRpcResult> {
    const session = this.safeGetCloudSession();
    if (!session) {
      throw new OrchestratorValidationError(
        'CLOUD_UNAUTHENTICATED: Sign in to Fugue Cloud before generating a pairing QR code.'
      );
    }
    const serverUrl = normalizeServerUrl(
      session.serverUrl || this.meta.serverUrl,
      this.meta.serverUrl
    );
    const res = await this.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/pair/create',
      method: 'POST',
      body: {
        deviceId: this.meta.deviceId,
        targetDeviceId: this.meta.deviceId
      },
      authenticated: true
    });
    const token =
      (typeof res.token === 'string' && res.token.trim()) ||
      (typeof res.pairingToken === 'string' && res.pairingToken.trim()) ||
      '';
    if (!token) {
      throw new OrchestratorValidationError(
        'Cloud server returned an empty pairing token from /v1/auth/pair/create.'
      );
    }
    const expiresAt =
      typeof res.expiresAt === 'string' && res.expiresAt.trim().length > 0
        ? res.expiresAt.trim()
        : typeof res.expiresAt === 'number' && Number.isFinite(res.expiresAt)
          ? new Date(res.expiresAt).toISOString()
          : new Date(this.calibratedNowMs() + 300_000).toISOString();
    const qrPayload = `fugue://pair?server=${encodeURIComponent(serverUrl)}&token=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(this.meta.deviceId)}`;
    this.lastError = undefined;
    return {
      token,
      qrPayload,
      expiresAt
    };
  }

  async revokeDevice(params: CloudRevokeDeviceRpcParams): Promise<CloudRevokeDeviceRpcResult> {
    const targetDeviceId = params.targetDeviceId.trim();
    if (!targetDeviceId) {
      throw new OrchestratorValidationError('targetDeviceId is required.');
    }
    if (targetDeviceId === this.meta.deviceId) {
      throw new OrchestratorValidationError(
        'Cannot revoke the current active device; use cloud.logout instead.'
      );
    }
    await this.requestJson<unknown>({
      path: `/v1/devices/${encodeURIComponent(targetDeviceId)}`,
      method: 'DELETE',
      authenticated: true
    });
    this.remoteDevices = this.remoteDevices.filter((dev) => dev.deviceId !== targetDeviceId);
    await this.refreshRemoteDevicesBestEffort();
    this.lastError = undefined;
    return {
      ok: true,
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
    this.pendingItemOutbox.clear();
    this.pendingEventOutbox.length = 0;
    this.pendingOutboxEventIds.clear();
    this.lastError = undefined;
    await this.providerVault.clearCloudSession().catch(() => undefined);
    return {
      status: await this.buildStatusSnapshot()
    };
  }

  // ---------------------------------------------------------------------------
  // Zero-Knowledge E2EE Sync (`v0.8.0` Lock-Free Delta LWW + `v0.7.0` Fallback)
  // ---------------------------------------------------------------------------

  private runSerializedSync<T>(task: () => Promise<T>): Promise<T> {
    const next = this.syncQueue.catch(() => undefined).then(task);
    this.syncQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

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
      // Connect WebSocket in background so live `sync.delta` frames stream in real time.
      void this.ensureRelayConnected().catch(() => undefined);
      return synced;
    } catch (err) {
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

    return this.runSerializedSync(async () => {
      await this.calibrateClock();

      if (this.deltaEndpointSupported !== false) {
        try {
          return await this.syncNowViaDeltaEngine();
        } catch (err) {
          if (err instanceof CloudHttpStatusError && err.status === 404) {
            this.deltaEndpointSupported = false;
          } else {
            throw err;
          }
        }
      }

      return this.syncNowLegacyDomains();
    });
  }

  // ---------------------------------------------------------------------------
  // v0.8.0 Lock-Free Calibrated-Millisecond Delta Engine (`/v1/delta/*` + WS)
  // ---------------------------------------------------------------------------

  private async syncNowViaDeltaEngine(): Promise<CloudSyncNowRpcResult> {
    await this.pullAndApplyDeltasInternal();
    await this.enqueueLocalStateDiffs();
    await this.flushOutboxInternal();
    // Catch up any concurrent deltas inserted by other devices before/during our push.
    await this.pullAndApplyDeltasInternal();

    this.deltaEndpointSupported = true;
    const syncedAt = this.calibratedNowMs();
    const activeE2ee = this.unlockedE2ee!;
    await this.persistMetadata((draft) => {
      draft.kdfSaltBase64 = activeE2ee.kdfSaltBase64;
      draft.keyFingerprint = activeE2ee.keyFingerprint;
      draft.lastSyncedAt = syncedAt;
      draft.clockOffsetMs = this.meta.clockOffsetMs;
      draft.syncCursorSeq = this.meta.syncCursorSeq;
      draft.itemVersions = { ...this.meta.itemVersions };
      draft.itemDigests = { ...this.meta.itemDigests };
      draft.syncedConversationIds = [...this.meta.syncedConversationIds];
      draft.appliedEventIds = [...this.meta.appliedEventIds];
    });
    this.lastError = undefined;

    return {
      status: await this.buildStatusSnapshot(),
      syncedDomains: [...ALL_CLOUD_SYNC_DOMAINS]
    };
  }

  private async pullAndApplyDeltasInternal(): Promise<void> {
    if (!this.unlockedE2ee) {
      return;
    }
    let safetyPages = 0;
    while (safetyPages < 50) {
      safetyPages += 1;
      const afterSeq = this.meta.syncCursorSeq;
      const pullRes = await this.requestJson<CloudDeltaPullResponse>({
        path: `/v1/delta/pull?afterSeq=${afterSeq}`,
        method: 'GET',
        authenticated: true
      });
      this.deltaEndpointSupported = true;
      const items = Array.isArray(pullRes.items) ? pullRes.items : [];
      const events = Array.isArray(pullRes.events) ? pullRes.events : [];

      await this.decryptAndApplyDeltaBatch(items, events);

      if (typeof pullRes.latestSeq === 'number' && pullRes.latestSeq > this.meta.syncCursorSeq) {
        this.meta.syncCursorSeq = pullRes.latestSeq;
      }
      if (!pullRes.hasMore || (items.length === 0 && events.length === 0)) {
        break;
      }
    }
  }

  private async decryptAndApplyDeltaBatch(
    items: readonly CloudSyncItemRecord[],
    events: readonly CloudSyncEventRecord[]
  ): Promise<void> {
    if (!this.unlockedE2ee || (items.length === 0 && events.length === 0)) {
      return;
    }

    // Pass 1: Decrypt & authenticate every envelope BEFORE mutating local state so an
    // incorrect passphrase throws `E2EE_PASSPHRASE_MISMATCH` atomically without partial writes.
    const decryptedItems: Array<{ record: CloudSyncItemRecord; payload: unknown }> = [];
    for (const record of items) {
      const dec: {
        payload: unknown;
        key: Buffer;
        kdfSaltBase64: string;
        keyFingerprint: string;
      } = await decryptE2eeEnvelope({
        envelope: record.envelope,
        passphrase: this.unlockedE2ee.passphrase,
        cachedKey: {
          key: this.unlockedE2ee.key,
          kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64
        }
      });
      this.unlockedE2ee = {
        passphrase: this.unlockedE2ee.passphrase,
        key: dec.key,
        kdfSaltBase64: dec.kdfSaltBase64,
        keyFingerprint: dec.keyFingerprint
      };
      decryptedItems.push({ record, payload: dec.payload });
    }

    const decryptedEvents: Array<{ record: CloudSyncEventRecord; payload: unknown }> = [];
    for (const record of events) {
      const dec: {
        payload: unknown;
        key: Buffer;
        kdfSaltBase64: string;
        keyFingerprint: string;
      } = await decryptE2eeEnvelope({
        envelope: record.envelope,
        passphrase: this.unlockedE2ee.passphrase,
        cachedKey: {
          key: this.unlockedE2ee.key,
          kdfSaltBase64: this.unlockedE2ee.kdfSaltBase64
        }
      });
      this.unlockedE2ee = {
        passphrase: this.unlockedE2ee.passphrase,
        key: dec.key,
        kdfSaltBase64: dec.kdfSaltBase64,
        keyFingerprint: dec.keyFingerprint
      };
      decryptedEvents.push({ record, payload: dec.payload });
    }

    // Pass 2: Apply LWW items strictly when `(incoming.calibratedTsMs, incoming.deviceId)` wins.
    for (const { record, payload } of decryptedItems) {
      await this.applyIncomingLwwItem(record, payload);
    }

    // Pass 3: Sort conversation events by `(calibratedTsMs, deviceId, seq)` and apply idempotently.
    const orderedEvents = [...decryptedEvents].sort((a, b) => {
      if (a.record.calibratedTsMs !== b.record.calibratedTsMs) {
        return a.record.calibratedTsMs - b.record.calibratedTsMs;
      }
      const devCmp = a.record.deviceId.localeCompare(b.record.deviceId);
      if (devCmp !== 0) {
        return devCmp;
      }
      return a.record.seq - b.record.seq;
    });
    for (const { record, payload } of orderedEvents) {
      await this.applyIncomingConversationEvent(record, payload);
    }
  }

  private async applyIncomingLwwItem(
    record: CloudSyncItemRecord,
    payload: unknown
  ): Promise<void> {
    const composite = itemCompositeKey(record.itemKind, record.itemKey);
    const incomingStamp: LwwVersionStamp = {
      calibratedTsMs: record.calibratedTsMs,
      deviceId: record.deviceId
    };

    const localStamp = this.meta.itemVersions[composite];
    if (localStamp && compareLwwTimestamps(incomingStamp, localStamp) <= 0) {
      return;
    }

    const pendingLocal = this.pendingItemOutbox.get(composite);
    if (pendingLocal) {
      const pendingStamp: LwwVersionStamp = {
        calibratedTsMs: pendingLocal.calibratedTsMs,
        deviceId: pendingLocal.deviceId
      };
      if (compareLwwTimestamps(incomingStamp, pendingStamp) <= 0) {
        // Unpushed local mutation has a newer calibrated timestamp; keep local winner in outbox.
        return;
      }
      this.pendingItemOutbox.delete(composite);
    }

    // Update LWW version & digest before/after applying so subsequent local diff scan won't re-push.
    this.meta.itemVersions[composite] = incomingStamp;
    if (record.deleted) {
      delete this.meta.itemDigests[composite];
    } else {
      this.meta.itemDigests[composite] = computePayloadDigest(payload);
    }

    if (record.deviceId === this.meta.deviceId) {
      return;
    }

    if (record.itemKind === 'provider') {
      await this.applyRemoteProviderItem(record.itemKey, payload, Boolean(record.deleted));
      return;
    }
    if (record.itemKind === 'model') {
      await this.applyRemoteModelItem(record.itemKey, payload, Boolean(record.deleted));
      return;
    }
    if (record.itemKind === 'skill') {
      await this.applyRemoteSkillItem(record.itemKey, payload, Boolean(record.deleted));
      return;
    }
    if (record.itemKind === 'memory') {
      await this.applyRemoteMemoryItem(payload, Boolean(record.deleted));
      return;
    }
    if (record.itemKind === 'preference') {
      await this.applyRemotePreferenceItem(record.itemKey, payload, Boolean(record.deleted));
      return;
    }
    if (record.itemKind === 'conversation_meta') {
      await this.applyRemoteConversationMetaItem(
        record.itemKey,
        payload,
        Boolean(record.deleted)
      );
      if (!record.deleted) {
        const refreshed = this.captureConversationMetaPayload(record.itemKey);
        if (refreshed) {
          this.meta.itemDigests[composite] = computePayloadDigest(refreshed);
        }
      }
    }
  }

  private async applyRemoteProviderItem(
    itemKey: string,
    payload: unknown,
    deleted: boolean
  ): Promise<void> {
    const accountId = normalizeProviderId(itemKey);
    if (!accountId) {
      return;
    }
    if (deleted) {
      const existing = this.providerVault.resolveRawCredentialByAccountId(accountId);
      if (existing) {
        await this.providerVault
          .clearCredential(existing.provider, accountId)
          .catch(() => undefined);
      }
      return;
    }
    if (!isRecord(payload) || typeof payload.apiKey !== 'string' || !payload.apiKey.trim()) {
      return;
    }
    await this.providerVault
      .importSyncCredentials({
        accounts: {
          [accountId]: payload
        }
      })
      .catch(() => undefined);
    const exported = this.providerVault.exportSyncCredentials().accounts[accountId];
    if (exported) {
      this.meta.itemDigests[itemCompositeKey('provider', accountId)] =
        computePayloadDigest(exported);
    }
  }

  private async applyRemoteModelItem(
    itemKey: string,
    payload: unknown,
    deleted: boolean
  ): Promise<void> {
    if (!this.runtimeSettings) {
      return;
    }
    if (deleted) {
      const modelId = isRecord(payload) && typeof payload.modelId === 'string'
        ? payload.modelId
        : itemKey;
      await this.runtimeSettings.removeConfiguredModel(modelId).catch(() => undefined);
      if (isRecord(payload) && typeof payload.modelId === 'string') {
        this.onModelConfigSynced?.(payload as unknown as ProviderModelConfigItem, true);
      }
      return;
    }
    if (!isRecord(payload) || typeof payload.modelId !== 'string') {
      return;
    }
    const saved = await this.runtimeSettings
      .upsertConfiguredModel(payload as unknown as ProviderModelConfigItem)
      .catch(() => undefined);
    if (saved) {
      this.meta.itemDigests[itemCompositeKey('model', itemKey)] = computePayloadDigest(saved);
      this.onModelConfigSynced?.(saved, false);
    }
  }

  private async applyRemoteSkillItem(
    itemKey: string,
    payload: unknown,
    deleted: boolean
  ): Promise<void> {
    if (!this.skillsManager) {
      return;
    }
    if (deleted) {
      const listed = await this.skillsManager.listSkills({ scope: 'global' }).catch(() => undefined);
      const target = listed?.skills.find((s) => s.slug === itemKey || s.id === itemKey);
      if (target) {
        await this.skillsManager.deleteSkill({ id: target.id }).catch(() => undefined);
      }
      return;
    }
    if (!isRecord(payload) || typeof payload.name !== 'string' || typeof payload.content !== 'string') {
      return;
    }
    await this.skillsManager
      .upsertSkill({
        slug: typeof payload.slug === 'string' ? payload.slug : itemKey,
        name: payload.name,
        ...(typeof payload.description === 'string' ? { description: payload.description } : {}),
        scope: 'global',
        ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {}),
        content: payload.content
      })
      .catch(() => undefined);
  }

  private async applyRemoteMemoryItem(payload: unknown, deleted: boolean): Promise<void> {
    if (!this.skillsManager) {
      return;
    }
    const content = deleted
      ? ''
      : typeof payload === 'string'
        ? payload
        : isRecord(payload) && typeof payload.content === 'string'
          ? payload.content
          : undefined;
    if (content === undefined) {
      return;
    }
    await this.skillsManager
      .updateMemory({
        scope: 'global',
        content
      })
      .catch(() => undefined);
    this.meta.itemDigests[itemCompositeKey('memory', 'global')] = computePayloadDigest({
      content
    });
  }

  private async applyRemotePreferenceItem(
    itemKey: string,
    payload: unknown,
    deleted: boolean
  ): Promise<void> {
    if (!this.runtimeSettings || deleted || !isRecord(payload)) {
      return;
    }
    const generalPatch = isRecord(payload.generalPreferences)
      ? (payload.generalPreferences as Partial<GeneralUserPreferences>)
      : itemKey === 'general'
        ? (payload as Partial<GeneralUserPreferences>)
        : undefined;
    if (generalPatch) {
      const updated = await this.runtimeSettings
        .updateGeneralPreferences(generalPatch)
        .catch(() => undefined);
      if (updated) {
        this.meta.itemDigests[itemCompositeKey('preference', 'general')] = computePayloadDigest({
          generalPreferences: updated
        });
      }
    }

    const permPatch = isRecord(payload.permissionPolicy)
      ? (payload.permissionPolicy as Partial<ExecutionPermissionPolicy>)
      : itemKey === 'permissions'
        ? (payload as Partial<ExecutionPermissionPolicy>)
        : undefined;
    if (permPatch) {
      const updated = await this.runtimeSettings
        .updatePermissionPolicy(permPatch)
        .catch(() => undefined);
      if (updated) {
        this.meta.itemDigests[itemCompositeKey('preference', 'permissions')] = computePayloadDigest(
          { permissionPolicy: updated }
        );
      }
    }

    const embPatch = isRecord(payload.embeddingConfig)
      ? (payload.embeddingConfig as unknown as EmbeddingProviderConfig)
      : itemKey === 'embedding' && typeof payload.mode === 'string'
        ? (payload as unknown as EmbeddingProviderConfig)
        : undefined;
    if (embPatch && typeof embPatch.mode === 'string') {
      const updated = await this.runtimeSettings
        .updateEmbeddingConfig({
          mode: embPatch.mode,
          ...(embPatch.baseUrl !== undefined ? { baseUrl: embPatch.baseUrl } : {}),
          ...(embPatch.model !== undefined ? { model: embPatch.model } : {}),
          ...(embPatch.credentialProviderId !== undefined
            ? { credentialProviderId: embPatch.credentialProviderId }
            : {}),
          ...(embPatch.dimensions !== undefined ? { dimensions: embPatch.dimensions } : {})
        })
        .catch(() => undefined);
      if (updated) {
        this.meta.itemDigests[itemCompositeKey('preference', 'embedding')] = computePayloadDigest({
          embeddingConfig: updated
        });
      }
    }
  }

  private async applyRemoteConversationMetaItem(
    itemKey: string,
    payload: unknown,
    deleted: boolean
  ): Promise<void> {
    if (!this.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)) {
      return;
    }
    const conversationId =
      isRecord(payload) && typeof payload.conversationId === 'string'
        ? payload.conversationId.trim()
        : itemKey.trim();
    if (!conversationId) {
      return;
    }

    if (deleted) {
      const existing = this.orchestrator.store.getAgent(conversationId);
      if (existing && existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
        this.orchestrator.store.deleteAgent(conversationId);
      }
      this.meta.syncedConversationIds = this.meta.syncedConversationIds.filter(
        (id) => id !== conversationId
      );
      return;
    }

    if (!isRecord(payload)) {
      return;
    }
    const meta = payload as unknown as SyncedConversationMetaPayload;
    const title =
      typeof meta.title === 'string' && meta.title.trim().length > 0
        ? meta.title.trim()
        : 'Synced Chat';
    const modelId =
      typeof meta.modelId === 'string' && meta.modelId.trim().length > 0
        ? meta.modelId.trim()
        : 'gpt-4.1';

    const existing = this.orchestrator.store.getAgent(conversationId);
    if (!existing) {
      await this.orchestrator
        .createAgent({
          agentId: conversationId,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: title,
          engineType: 'native',
          modelId,
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          ...(typeof meta.reasoningEffort === 'string'
            ? { reasoningEffort: meta.reasoningEffort as ReasoningEffortLevel }
            : {})
        })
        .catch(() => undefined);
      if (meta.archived === true) {
        this.orchestrator.store.updateAgentConfig(
          { agentId: conversationId, archived: true },
          typeof meta.updatedAtMs === 'number' ? meta.updatedAtMs : this.calibratedNowMs()
        );
      }
    } else if (existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      this.orchestrator.store.updateAgentConfig(
        {
          agentId: conversationId,
          displayName: title,
          modelId,
          ...(typeof meta.archived === 'boolean' ? { archived: meta.archived } : {})
        },
        typeof meta.updatedAtMs === 'number' ? meta.updatedAtMs : this.calibratedNowMs()
      );
    }

    if (!this.meta.syncedConversationIds.includes(conversationId)) {
      this.meta.syncedConversationIds.push(conversationId);
    }
  }

  private async applyIncomingConversationEvent(
    record: CloudSyncEventRecord,
    rawPayload: unknown
  ): Promise<void> {
    if (!this.markEventAppliedInMemory(record.eventId)) {
      return;
    }
    if (record.deviceId === this.meta.deviceId) {
      return;
    }
    const generalProject = this.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
    if (!generalProject) {
      return;
    }

    const conversationId = record.conversationId.trim();
    if (!conversationId) {
      return;
    }

    if (record.eventType === 'conversation.deleted') {
      const existing = this.orchestrator.store.getAgent(conversationId);
      if (existing && existing.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
        this.orchestrator.store.deleteAgent(conversationId);
      }
      this.meta.syncedConversationIds = this.meta.syncedConversationIds.filter(
        (id) => id !== conversationId
      );
      return;
    }

    if (!isRecord(rawPayload)) {
      return;
    }
    const msgPayload = rawPayload as unknown as SyncedConversationMessagePayload;
    const messageId =
      typeof msgPayload.messageId === 'string' && msgPayload.messageId.trim()
        ? msgPayload.messageId.trim()
        : record.eventId;
    const role: 'user' | 'assistant' =
      record.eventType === 'message.user' || msgPayload.role === 'user' ? 'user' : 'assistant';
    const text = typeof msgPayload.text === 'string' ? msgPayload.text : '';
    const tsMs =
      typeof msgPayload.calibratedTsMs === 'number' && Number.isFinite(msgPayload.calibratedTsMs)
        ? msgPayload.calibratedTsMs
        : record.calibratedTsMs;
    const modelId =
      typeof msgPayload.modelId === 'string' && msgPayload.modelId.trim()
        ? msgPayload.modelId.trim()
        : 'gpt-4.1';

    let agent = this.orchestrator.store.getAgent(conversationId);
    if (!agent) {
      const fallbackTitle = text.trim().slice(0, 36) || 'Synced Chat';
      agent = await this.orchestrator
        .createAgent({
          agentId: conversationId,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: fallbackTitle,
          engineType: 'native',
          modelId,
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING'
        })
        .catch(() => undefined);
    }
    if (!agent || agent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
      return;
    }
    if (!this.meta.syncedConversationIds.includes(conversationId)) {
      this.meta.syncedConversationIds.push(conversationId);
    }

    const currentMessages = this.orchestrator.store.listAgentMessages(conversationId);
    if (currentMessages.some((m) => m.id === messageId)) {
      return;
    }

    const newCanonical: CanonicalMessage = {
      id: messageId,
      role,
      turnIndex: currentMessages.length,
      blocks: [{ type: 'text', text }],
      createdAt: tsMs
    };

    const merged = [...currentMessages, newCanonical]
      .sort((a, b) => {
        if (a.createdAt !== b.createdAt) {
          return a.createdAt - b.createdAt;
        }
        if (a.role !== b.role) {
          return a.role === 'user' ? -1 : 1;
        }
        return a.id.localeCompare(b.id);
      })
      .map((msg, idx) => ({
        ...msg,
        turnIndex: idx
      }));

    this.orchestrator.store.replaceAgentMessages({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: conversationId,
      messages: merged,
      modelId: agent.modelId
    });
    this.onStandaloneSessionSynced?.(conversationId, merged);

    // Emit live SSE events tagged with REMOTE_SYNC_EVENT_RUN_PREFIX so open Desktop UI windows
    // update in real time without triggering outbound sync re-echo!
    const remoteRunId = `${REMOTE_SYNC_EVENT_RUN_PREFIX}${record.eventId}`;
    const turnNumber = merged.length;
    if (role === 'user') {
      this.orchestrator.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: conversationId,
        runId: remoteRunId,
        timestamp: tsMs,
        payload: {
          type: 'message.user',
          turn: turnNumber,
          messageId,
          text,
          source: 'user'
        }
      });
    } else {
      this.orchestrator.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: conversationId,
        runId: remoteRunId,
        timestamp: tsMs,
        payload: {
          type: 'run.started',
          modelId: msgPayload.modelId ?? agent.modelId,
          workspaceRoot: generalProject.workspaceRoot
        }
      });
      this.orchestrator.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: conversationId,
        runId: remoteRunId,
        timestamp: tsMs,
        payload: {
          type: 'message.delta',
          turn: turnNumber,
          channel: 'text',
          delta: text
        }
      });
      this.orchestrator.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: conversationId,
        runId: remoteRunId,
        timestamp: tsMs,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: {
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0
          }
        }
      });
    }
  }

  private captureConversationMetaPayload(
    agentOrId: AgentInstanceSummary | string
  ): SyncedConversationMetaPayload | undefined {
    const agent =
      typeof agentOrId === 'string'
        ? this.orchestrator.store.getAgent(agentOrId)
        : agentOrId;
    if (!agent || agent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
      return undefined;
    }
    return {
      conversationId: agent.agentId,
      title: agent.displayName,
      modelId: agent.modelId,
      ...(agent.reasoningEffort !== undefined ? { reasoningEffort: agent.reasoningEffort } : {}),
      createdAtMs: agent.createdAt,
      updatedAtMs: agent.archivedAt ?? agent.createdAt,
      archived: agent.archivedAt !== undefined
    };
  }

  private stageItemIfChanged(
    itemKind: CloudSyncItemKind,
    itemKey: string,
    payload: unknown,
    options?: { deleted?: boolean; explicitTsMs?: number }
  ): void {
    const composite = itemCompositeKey(itemKind, itemKey);
    const deleted = options?.deleted === true;
    const digest = deleted ? '__deleted__' : computePayloadDigest(payload);
    if (!deleted && this.meta.itemDigests[composite] === digest && !this.pendingItemOutbox.has(composite)) {
      return;
    }
    if (deleted && !(composite in this.meta.itemDigests) && !(composite in this.meta.itemVersions)) {
      return;
    }

    const calibratedTsMs = options?.explicitTsMs ?? this.nextCalibratedTimestampMs();
    const stamp: LwwVersionStamp = {
      calibratedTsMs,
      deviceId: this.meta.deviceId
    };
    const existingStamp = this.meta.itemVersions[composite];
    if (existingStamp && compareLwwTimestamps(stamp, existingStamp) <= 0) {
      stamp.calibratedTsMs = existingStamp.calibratedTsMs + 1;
      this.lastIssuedCalibratedTsMs = Math.max(this.lastIssuedCalibratedTsMs, stamp.calibratedTsMs);
    }

    this.meta.itemVersions[composite] = stamp;
    if (deleted) {
      delete this.meta.itemDigests[composite];
    } else {
      this.meta.itemDigests[composite] = digest;
    }

    this.pendingItemOutbox.set(composite, {
      itemKind,
      itemKey,
      calibratedTsMs: stamp.calibratedTsMs,
      deviceId: this.meta.deviceId,
      ...(deleted ? { deleted: true } : {}),
      payload,
      digest
    });
  }

  private stageConversationEvent(entry: PendingOutboxEventEntry): void {
    if (
      this.appliedEventIdSet.has(entry.eventId) ||
      this.pendingOutboxEventIds.has(entry.eventId)
    ) {
      return;
    }
    this.pendingOutboxEventIds.add(entry.eventId);
    this.pendingEventOutbox.push(entry);
  }

  private async enqueueLocalStateDiffs(): Promise<void> {
    // 1. Providers
    const exportedCreds = this.providerVault.exportSyncCredentials();
    const currentProviderKeys = new Set<string>();
    for (const [accountId, cred] of Object.entries(exportedCreds.accounts)) {
      currentProviderKeys.add(accountId);
      this.stageItemIfChanged('provider', accountId, cred);
    }
    for (const composite of Object.keys(this.meta.itemDigests)) {
      if (composite.startsWith('provider:')) {
        const key = composite.slice('provider:'.length);
        if (!currentProviderKeys.has(key)) {
          this.stageItemIfChanged('provider', key, { deleted: true }, { deleted: true });
        }
      }
    }

    // 2. Models
    if (this.runtimeSettings) {
      const currentModelKeys = new Set<string>();
      for (const item of this.runtimeSettings.listConfiguredModels()) {
        const key = buildScopedModelKey({
          modelId: item.modelId,
          providerId: item.providerId,
          provider: item.provider,
          dialect: item.dialect,
          baseUrl: item.baseUrl
        });
        currentModelKeys.add(key);
        this.stageItemIfChanged('model', key, item);
      }
      for (const composite of Object.keys(this.meta.itemDigests)) {
        if (composite.startsWith('model:')) {
          const key = composite.slice('model:'.length);
          if (!currentModelKeys.has(key)) {
            this.stageItemIfChanged('model', key, { modelId: key }, { deleted: true });
          }
        }
      }

      // 3. Preferences
      this.stageItemIfChanged('preference', 'general', {
        generalPreferences: this.runtimeSettings.getGeneralPreferences()
      });
      this.stageItemIfChanged('preference', 'permissions', {
        permissionPolicy: this.runtimeSettings.getPermissionPolicy()
      });
      this.stageItemIfChanged('preference', 'embedding', {
        embeddingConfig: this.runtimeSettings.getEmbeddingConfig()
      });
    }

    // 4. Skills & Memory
    if (this.skillsManager) {
      const listed = await this.skillsManager.listSkills({ scope: 'global' });
      const currentSkillKeys = new Set<string>();
      for (const summary of listed.skills) {
        const detail = await this.skillsManager
          .getSkill({ id: summary.id })
          .then((r) => r.skill)
          .catch(() => undefined);
        if (detail) {
          currentSkillKeys.add(detail.slug);
          this.stageItemIfChanged('skill', detail.slug, {
            slug: detail.slug,
            name: detail.name,
            description: detail.description,
            enabled: detail.enabled,
            content: detail.content
          });
        }
      }
      for (const composite of Object.keys(this.meta.itemDigests)) {
        if (composite.startsWith('skill:')) {
          const slug = composite.slice('skill:'.length);
          if (!currentSkillKeys.has(slug)) {
            this.stageItemIfChanged('skill', slug, { slug }, { deleted: true });
          }
        }
      }

      this.stageItemIfChanged('memory', 'global', {
        content: listed.globalMemory
      });
    }

    // 5. Standalone Conversations & Stripped Messages (`__general__`)
    const standaloneAgents = this.orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID);
    const activeConvIds = new Set<string>();
    for (const agent of standaloneAgents) {
      activeConvIds.add(agent.agentId);
      if (!this.meta.syncedConversationIds.includes(agent.agentId)) {
        this.meta.syncedConversationIds.push(agent.agentId);
      }
      const metaPayload = this.captureConversationMetaPayload(agent);
      if (metaPayload) {
        this.stageItemIfChanged('conversation_meta', agent.agentId, metaPayload);
      }

      const stripped = stripCanonicalMessagesForSync(
        this.orchestrator.store.listAgentMessages(agent.agentId)
      );
      for (const entry of stripped) {
        if (this.appliedEventIdSet.has(entry.messageId)) {
          continue;
        }
        const calibratedTsMs =
          Number.isFinite(entry.createdAtMs) && entry.createdAtMs > 0
            ? entry.createdAtMs
            : this.nextCalibratedTimestampMs();
        const msgPayload: SyncedConversationMessagePayload = {
          messageId: entry.messageId,
          conversationId: agent.agentId,
          role: entry.role,
          text: entry.text,
          modelId: agent.modelId,
          calibratedTsMs,
          sourceDeviceId: this.meta.deviceId
        };
        this.stageConversationEvent({
          eventId: entry.messageId,
          conversationId: agent.agentId,
          eventType: entry.role === 'user' ? 'message.user' : 'message.assistant_result',
          calibratedTsMs,
          deviceId: this.meta.deviceId,
          payload: msgPayload
        });
      }
    }

    for (const prevConvId of [...this.meta.syncedConversationIds]) {
      if (!activeConvIds.has(prevConvId)) {
        this.meta.syncedConversationIds = this.meta.syncedConversationIds.filter(
          (id) => id !== prevConvId
        );
        const delTs = this.nextCalibratedTimestampMs();
        this.stageItemIfChanged(
          'conversation_meta',
          prevConvId,
          { conversationId: prevConvId, deleted: true },
          { deleted: true, explicitTsMs: delTs }
        );
        this.stageConversationEvent({
          eventId: `conv_del_${prevConvId}_${delTs}`,
          conversationId: prevConvId,
          eventType: 'conversation.deleted',
          calibratedTsMs: delTs,
          deviceId: this.meta.deviceId,
          payload: { conversationId: prevConvId, calibratedTsMs: delTs }
        });
      }
    }
  }

  private async flushOutboxInternal(): Promise<void> {
    if (!this.unlockedE2ee || !this.safeGetCloudSession()) {
      return;
    }
    if (this.pendingItemOutbox.size === 0 && this.pendingEventOutbox.length === 0) {
      return;
    }

    const activeE2ee = this.unlockedE2ee;
    const itemEntries = Array.from(this.pendingItemOutbox.entries());
    const eventEntries = [...this.pendingEventOutbox];

    const itemsPayload: CloudSyncItemPushInput[] = itemEntries.map(([, entry]) => ({
      itemKind: entry.itemKind,
      itemKey: entry.itemKey,
      calibratedTsMs: entry.calibratedTsMs,
      deviceId: entry.deviceId,
      ...(entry.deleted ? { deleted: true } : {}),
      envelope: encryptE2eeEnvelope({
        payload: entry.payload,
        key: activeE2ee.key,
        kdfSaltBase64: activeE2ee.kdfSaltBase64,
        keyFingerprint: activeE2ee.keyFingerprint,
        revision: 1,
        deviceId: this.meta.deviceId,
        now: entry.calibratedTsMs
      })
    }));

    const eventsPayload: CloudSyncEventPushInput[] = eventEntries.map((entry) => ({
      eventId: entry.eventId,
      conversationId: entry.conversationId,
      eventType: entry.eventType,
      calibratedTsMs: entry.calibratedTsMs,
      deviceId: entry.deviceId,
      envelope: encryptE2eeEnvelope({
        payload: entry.payload,
        key: activeE2ee.key,
        kdfSaltBase64: activeE2ee.kdfSaltBase64,
        keyFingerprint: activeE2ee.keyFingerprint,
        revision: 1,
        deviceId: this.meta.deviceId,
        now: entry.calibratedTsMs
      })
    }));

    const reqBody: CloudDeltaPushRequest = {
      deviceId: this.meta.deviceId,
      clientSentAtMs: this.calibratedNowMs(),
      ...(itemsPayload.length > 0 ? { items: itemsPayload } : {}),
      ...(eventsPayload.length > 0 ? { events: eventsPayload } : {})
    };

    const res = await this.requestJson<CloudDeltaPushResponse>({
      path: '/v1/delta/push',
      method: 'POST',
      body: reqBody,
      authenticated: true
    });
    this.deltaEndpointSupported = true;

    const ackedItemKeys = new Set<string>();
    let sawLwwRejection = false;
    for (const ack of res.itemAcks ?? []) {
      const composite = itemCompositeKey(ack.itemKind, ack.itemKey);
      ackedItemKeys.add(composite);
      if (ack.applied) {
        this.meta.itemVersions[composite] = {
          calibratedTsMs: ack.winnerTsMs,
          deviceId: ack.winnerDeviceId
        };
      } else {
        sawLwwRejection = true;
      }
    }
    for (const [composite, pushed] of itemEntries) {
      if (ackedItemKeys.size === 0 || ackedItemKeys.has(composite)) {
        const current = this.pendingItemOutbox.get(composite);
        if (current === pushed) {
          this.pendingItemOutbox.delete(composite);
        }
      }
    }

    const ackedEventIds = new Set<string>((res.eventAcks ?? []).map((a) => a.eventId));
    for (const pushedEvent of eventEntries) {
      if (ackedEventIds.size === 0 || ackedEventIds.has(pushedEvent.eventId)) {
        this.markEventAppliedInMemory(pushedEvent.eventId);
        this.pendingOutboxEventIds.delete(pushedEvent.eventId);
        const idx = this.pendingEventOutbox.indexOf(pushedEvent);
        if (idx >= 0) {
          this.pendingEventOutbox.splice(idx, 1);
        }
      }
    }

    if (sawLwwRejection) {
      await this.pullAndApplyDeltasInternal();
    }
  }

  /**
   * Non-blocking background delta flush triggered when local settings or standalone
   * conversation messages mutate while E2EE sync is unlocked.
   */
  notifyLocalMutation(): void {
    if (
      this.closed ||
      !this.unlockedE2ee ||
      !this.safeGetCloudSession() ||
      this.deltaEndpointSupported === false
    ) {
      return;
    }
    void this.runSerializedSync(async () => {
      await this.enqueueLocalStateDiffs();
      await this.flushOutboxInternal();
      await this.persistMetadata((draft) => {
        draft.lastSyncedAt = this.calibratedNowMs();
        draft.clockOffsetMs = this.meta.clockOffsetMs;
        draft.syncCursorSeq = this.meta.syncCursorSeq;
        draft.itemVersions = { ...this.meta.itemVersions };
        draft.itemDigests = { ...this.meta.itemDigests };
        draft.syncedConversationIds = [...this.meta.syncedConversationIds];
        draft.appliedEventIds = [...this.meta.appliedEventIds];
      });
    }).catch((err) => {
      this.lastError = err instanceof Error ? err.message : String(err);
    });
  }

  private observeLocalStandaloneConversationEvent(envelope: EventEnvelope): void {
    if (
      this.closed ||
      envelope.projectId !== GENERAL_WORKSPACE_PROJECT_ID ||
      envelope.runId.startsWith(REMOTE_SYNC_EVENT_RUN_PREFIX)
    ) {
      return;
    }

    const payload = envelope.payload;
    if (payload.type === 'message.user') {
      if (payload.source === 'wakeup' || isInternalSystemUserPromptText(payload.text)) {
        return;
      }
      const agent = this.orchestrator.store.getAgent(envelope.agentId);
      if (!agent) {
        return;
      }
      const ts = this.nextCalibratedTimestampMs();
      const metaPayload = this.captureConversationMetaPayload(agent);
      if (metaPayload) {
        this.stageItemIfChanged(
          'conversation_meta',
          agent.agentId,
          { ...metaPayload, updatedAtMs: ts },
          { explicitTsMs: ts }
        );
      }
      if (!this.meta.syncedConversationIds.includes(agent.agentId)) {
        this.meta.syncedConversationIds.push(agent.agentId);
      }

      const attachmentsMeta: NonNullable<SyncedConversationMessagePayload['attachmentsMeta']> = [];
      for (const img of payload.attachments ?? []) {
        attachmentsMeta.push({
          id: img.id ?? randomUUID(),
          ...(img.fileName ? { fileName: img.fileName } : {}),
          mimeType: img.mimeType
        });
      }
      for (const file of payload.fileAttachments ?? []) {
        attachmentsMeta.push({
          id: file.id ?? randomUUID(),
          fileName: file.fileName,
          ...(file.mimeType ? { mimeType: file.mimeType } : {})
        });
      }

      const userSyncPayload: SyncedConversationMessagePayload = {
        messageId: payload.messageId,
        conversationId: agent.agentId,
        role: 'user',
        text: payload.text,
        modelId: agent.modelId,
        calibratedTsMs: ts,
        sourceDeviceId: this.meta.deviceId,
        ...(attachmentsMeta.length > 0 ? { attachmentsMeta } : {})
      };
      this.stageConversationEvent({
        eventId: payload.messageId,
        conversationId: agent.agentId,
        eventType: 'message.user',
        calibratedTsMs: ts,
        deviceId: this.meta.deviceId,
        payload: userSyncPayload
      });

      this.flushRealtimeOutboxIfUnlocked();
      return;
    }

    if (payload.type === 'message.delta') {
      // Strictly accumulate ONLY final answer text (`channel === 'text'`), never `thinking`!
      if (payload.channel === 'text' && payload.delta.length > 0) {
        const current = this.activeStandaloneRunText.get(envelope.runId);
        if (current) {
          current.text += payload.delta;
        } else {
          this.activeStandaloneRunText.set(envelope.runId, {
            agentId: envelope.agentId,
            text: payload.delta
          });
        }
      }
      return;
    }

    if (payload.type === 'run.finished') {
      const tracked = this.activeStandaloneRunText.get(envelope.runId);
      this.activeStandaloneRunText.delete(envelope.runId);
      if (payload.status !== 'completed') {
        return;
      }

      // Defer one microtask so `AgentSessionHost` finishes committing canonical `session_messages`.
      queueMicrotask(() => {
        if (this.closed) {
          return;
        }
        const agent = this.orchestrator.store.getAgent(envelope.agentId);
        if (!agent) {
          return;
        }
        const stripped = stripCanonicalMessagesForSync(
          this.orchestrator.store.listAgentMessages(agent.agentId)
        );
        const lastAssistant = [...stripped].reverse().find((m) => m.role === 'assistant');
        const cleanText = lastAssistant?.text ?? tracked?.text.trim() ?? '';
        if (!cleanText) {
          return;
        }
        const messageId = lastAssistant?.messageId ?? `${envelope.runId}_assistant_result`;
        const ts = this.nextCalibratedTimestampMs();

        const metaPayload = this.captureConversationMetaPayload(agent);
        if (metaPayload) {
          this.stageItemIfChanged(
            'conversation_meta',
            agent.agentId,
            { ...metaPayload, updatedAtMs: ts },
            { explicitTsMs: ts }
          );
        }
        const assistantSyncPayload: SyncedConversationMessagePayload = {
          messageId,
          conversationId: agent.agentId,
          role: 'assistant',
          text: cleanText,
          modelId: agent.modelId,
          calibratedTsMs: ts,
          sourceDeviceId: this.meta.deviceId
        };
        this.stageConversationEvent({
          eventId: messageId,
          conversationId: agent.agentId,
          eventType: 'message.assistant_result',
          calibratedTsMs: ts,
          deviceId: this.meta.deviceId,
          payload: assistantSyncPayload
        });

        this.flushRealtimeOutboxIfUnlocked();
      });
    }
  }

  private flushRealtimeOutboxIfUnlocked(): void {
    if (
      this.closed ||
      !this.unlockedE2ee ||
      !this.safeGetCloudSession() ||
      this.deltaEndpointSupported === false
    ) {
      return;
    }
    void this.runSerializedSync(async () => {
      try {
        await this.flushOutboxInternal();
        await this.persistMetadata((draft) => {
          draft.lastSyncedAt = this.calibratedNowMs();
          draft.clockOffsetMs = this.meta.clockOffsetMs;
          draft.syncCursorSeq = this.meta.syncCursorSeq;
          draft.itemVersions = { ...this.meta.itemVersions };
          draft.itemDigests = { ...this.meta.itemDigests };
          draft.syncedConversationIds = [...this.meta.syncedConversationIds];
          draft.appliedEventIds = [...this.meta.appliedEventIds];
        });
      } catch (err) {
        if (err instanceof CloudHttpStatusError && err.status === 404) {
          this.deltaEndpointSupported = false;
          return;
        }
        throw err;
      }
    }).catch((err) => {
      this.lastError = err instanceof Error ? err.message : String(err);
    });
  }

  // ---------------------------------------------------------------------------
  // Legacy v0.7.0 4-Domain Snapshot Fallback (`/v1/sync`)
  // ---------------------------------------------------------------------------

  private async syncNowLegacyDomains(): Promise<CloudSyncNowRpcResult> {
    if (!this.unlockedE2ee) {
      throw new OrchestratorValidationError('E2EE_LOCKED: Unlock E2EE sync with your passphrase first.');
    }

    const pullRes = await this.requestJson<CloudSyncPullResponse>({
      path: '/v1/sync',
      method: 'GET',
      authenticated: true
    });
    const remoteItems = isRecord(pullRes?.items) ? pullRes.items : {};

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
        now: this.calibratedNowMs()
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
          now: this.calibratedNowMs()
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

    // Legacy v0.7.0 server consumed any auto-staged events via full domain snapshot; clear outbox.
    this.pendingItemOutbox.clear();
    this.pendingEventOutbox.length = 0;
    this.pendingOutboxEventIds.clear();

    const syncedAt = this.calibratedNowMs();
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
    const sessions: StandaloneSyncedAgentRecord[] = standaloneAgents.map((agent) => {
      // Strip intermediate thinking & tool bloat even in legacy snapshot fallback
      const stripped = stripCanonicalMessagesForSync(
        this.orchestrator.store.listAgentMessages(agent.agentId)
      );
      const cleanMessages: CanonicalMessage[] = stripped.map((entry, idx) => ({
        id: entry.messageId,
        role: entry.role,
        turnIndex: idx,
        blocks: [{ type: 'text', text: entry.text }],
        createdAt: entry.createdAtMs
      }));
      return {
        agent,
        messages: cleanMessages
      };
    });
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
            const saved = await this.runtimeSettings
              .upsertConfiguredModel(item as unknown as ProviderModelConfigItem)
              .catch(() => undefined);
            if (saved) {
              this.onModelConfigSynced?.(saved, false);
            }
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
          this.onStandaloneSessionSynced?.(remoteAgent.agentId, remoteMessages);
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
        if (this.clientRelayDemand || Boolean(this.unlockedE2ee)) {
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
            now: this.calibratedNowMs()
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
      (this.meta.hostRelayEnabled || this.clientRelayDemand || Boolean(this.unlockedE2ee))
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
    if (
      !this.relayConnected ||
      !this.meta.hostRelayEnabled ||
      !this.relaySocket ||
      envelope.runId.startsWith(REMOTE_SYNC_EVENT_RUN_PREFIX)
    ) {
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
              now: this.calibratedNowMs()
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
      if (typeof frame.serverTimeMs === 'number') {
        this.updateClockOffsetFromServerTime(frame.serverTimeMs);
      }
      try {
        this.sendRelayFrame({
          type: 'relay.pong',
          ts: frame.ts,
          serverTimeMs: this.calibratedNowMs()
        });
      } catch {
        // Ignore
      }
      return;
    }

    if (frame.type === 'relay.pong') {
      if (typeof frame.serverTimeMs === 'number') {
        const now = this.nowFn();
        const midpoint =
          typeof frame.ts === 'number' && frame.ts > 0 && frame.ts <= now
            ? frame.ts + (now - frame.ts) / 2
            : now;
        this.updateClockOffsetFromServerTime(frame.serverTimeMs, midpoint);
      }
      return;
    }

    if (frame.type === 'relay.presence') {
      if (Array.isArray(frame.devices)) {
        this.remoteDevices = frame.devices
          .map(normalizeRemoteDeviceSummary)
          .filter((d): d is CloudDeviceSummary => d !== undefined);
      }
      return;
    }

    if (frame.type === 'sync.delta') {
      if (typeof frame.serverTimeMs === 'number') {
        this.updateClockOffsetFromServerTime(frame.serverTimeMs);
      }
      if (!this.unlockedE2ee) {
        return;
      }
      void this.runSerializedSync(async () => {
        const items = Array.isArray(frame.items) ? frame.items : [];
        const events = Array.isArray(frame.events) ? frame.events : [];
        const allSeqs = [
          ...items.map((i) => i.seq),
          ...events.map((e) => e.seq)
        ].filter((s): s is number => typeof s === 'number' && Number.isSafeInteger(s));
        const minIncomingSeq = allSeqs.length > 0 ? Math.min(...allSeqs) : undefined;

        await this.decryptAndApplyDeltaBatch(items, events);

        // If a gap exists between local syncCursorSeq and incoming frame seq, pull missing range.
        if (
          (minIncomingSeq !== undefined && minIncomingSeq > this.meta.syncCursorSeq + 1) ||
          (allSeqs.length === 0 && frame.latestSeq > this.meta.syncCursorSeq)
        ) {
          await this.pullAndApplyDeltasInternal().catch(() => undefined);
        } else if (
          typeof frame.latestSeq === 'number' &&
          frame.latestSeq > this.meta.syncCursorSeq
        ) {
          this.meta.syncCursorSeq = frame.latestSeq;
        }

        await this.persistMetadata((draft) => {
          draft.lastSyncedAt = this.calibratedNowMs();
          draft.clockOffsetMs = this.meta.clockOffsetMs;
          draft.syncCursorSeq = this.meta.syncCursorSeq;
          draft.itemVersions = { ...this.meta.itemVersions };
          draft.itemDigests = { ...this.meta.itemDigests };
          draft.syncedConversationIds = [...this.meta.syncedConversationIds];
          draft.appliedEventIds = [...this.meta.appliedEventIds];
        });
      }).catch(() => undefined);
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
                now: this.calibratedNowMs()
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
