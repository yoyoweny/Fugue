import { createHash } from 'node:crypto';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  type AccessClearanceTier,
  type AgentInstanceSummary,
  type AnchoredStateCard,
  type CanonicalMessage,
  type CloudAuthProvider,
  type CloudConnectionStatus,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform,
  type CloudLanPairingInfo,
  type CloudSyncConversationEventType,
  type CloudSyncDomain,
  type CloudSyncItemKind,
  type EventEnvelope,
  type MessageOriginEngineType,
  type PeerHandoffMetadata,
  type PeerOriginMetadata,
  type PersistedHandoffSummary,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ReferencedPeerSnapshot
} from '@fugue/protocol';

export interface StandaloneAgentConfigSyncEvent {
  agentId: string;
  prevModelId: string;
  nextModelId: string;
  reasoningEffort?: ReasoningEffortLevel;
}
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import type { CloudHttpClient } from './http-client.js';
import type { CloudStateStore } from './state-store.js';

declare const __FUGUE_BUILD_CLOUD_SERVER_URL__: string | undefined;

const PLACEHOLDER_CLOUD_SERVER_URL = 'https://cloud.fugue.app';
export const LEGACY_PLACEHOLDER_CLOUD_SERVER_URL = PLACEHOLDER_CLOUD_SERVER_URL;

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
export const DEFAULT_REMOTE_RPC_TIMEOUT_MS = 30_000;
export const MAX_APPLIED_EVENT_IDS = 2_048;
export const MAX_DELETED_CONVERSATION_IDS = 5_000;

export const DEFAULT_OAUTH_PROVIDERS: readonly CloudAuthProvider[] = [
  'email',
  'github',
  'google',
  'apple'
];

export const VALID_DEVICE_PLATFORMS = new Set<string>(ALL_CLOUD_DEVICE_PLATFORMS);

export const BLOCKED_RELAY_RPC_PREFIXES: readonly string[] = ['cloud.'];
export const BLOCKED_RELAY_RPC_METHODS = new Set<string>([
  'provider.setCredential',
  'provider.clearCredential'
]);
export const E2EE_REQUIRED_RELAY_METHODS = new Set<string>([
  'acp.installAgent',
  'acp.updateAgent',
  'acp.uninstallAgent',
  'acp.cancelAgentTask',
  'acp.setRegistryMirror'
]);

export interface LwwVersionStamp {
  calibratedTsMs: number;
  deviceId: string;
}

export interface CloudStateCardAnchorAccess {
  loadStateCard?(projectId: string, agentId: string): Promise<AnchoredStateCard | undefined>;
  saveStateCard?(projectId: string, agentId: string, card: AnchoredStateCard): Promise<void>;
  deleteStateCard?(projectId: string, agentId: string): Promise<void>;
}

export interface CloudKnowledgeClearanceReader {
  listCollections?(filter?: { projectId?: string }): Promise<Array<{ collectionId: string }>>;
  listDocuments?(
    collectionId: string
  ): Promise<Array<{ docId: string; lineageId: string; accessTier: AccessClearanceTier }>>;
}

export interface StrippedSyncTranscriptEntry {
  messageId: string;
  role: 'user' | 'assistant';
  text: string;
  createdAtMs: number;
  originEngineType?: MessageOriginEngineType;
  originModelId?: string;
  handoffSummary?: PersistedHandoffSummary;
  referencedPeers?: ReferencedPeerSnapshot[];
  peerOrigin?: PeerOriginMetadata;
  peerHandoff?: PeerHandoffMetadata;
}

export interface RelayWebSocketEventLike {
  data?: unknown;
  code?: number;
  reason?: string;
  message?: string;
  error?: unknown;
}

export interface RelayWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener?(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: RelayWebSocketEventLike) => void
  ): void;
  onopen?: ((ev: unknown) => void) | null;
  onmessage?: ((ev: { data?: unknown }) => void) | null;
  onclose?: ((ev: RelayWebSocketEventLike) => void) | null;
  onerror?: ((ev: RelayWebSocketEventLike) => void) | null;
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

export interface PersistedCloudMetadata {
  version: 2;
  deviceId: string;
  deviceName: string;
  serverUrl: string;
  hostRelayEnabled: boolean;
  lastAccountUserId?: string;
  kdfSaltBase64?: string;
  keyFingerprint?: string;
  lastSyncedAt?: number;
  domainRevisions: Partial<Record<CloudSyncDomain, number>>;
  syncCursorSeq: number;
  clockOffsetMs: number;
  itemVersions: Record<string, LwwVersionStamp>;
  itemDigests: Record<string, string>;
  syncedConversationIds: string[];
  deletedConversationIds: string[];
  appliedEventIds: string[];
}

export interface StandaloneSyncedAgentRecord {
  agent: AgentInstanceSummary;
  messages: CanonicalMessage[];
}

export interface PendingOutboxItemEntry {
  itemKind: CloudSyncItemKind;
  itemKey: string;
  calibratedTsMs: number;
  deviceId: string;
  deleted?: boolean;
  payload: unknown;
  digest: string;
}

export interface PendingOutboxEventEntry {
  eventId: string;
  conversationId: string;
  eventType: CloudSyncConversationEventType;
  calibratedTsMs: number;
  deviceId: string;
  payload: unknown;
}

export interface UnlockedE2eeState {
  passphrase: string;
  key: Buffer;
  kdfSaltBase64: string;
  keyFingerprint: string;
}

export class CloudHttpStatusError extends OrchestratorValidationError {
  readonly status: number;
  readonly code?: string;
  readonly maxBytes?: number;

  constructor(status: number, message: string, details?: { code?: string; maxBytes?: number }) {
    super(message);
    this.status = status;
    if (details?.code !== undefined) this.code = details.code;
    if (details?.maxBytes !== undefined) this.maxBytes = details.maxBytes;
  }
}

export interface CloudE2eeSyncEngineDeps {
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  anchors?: CloudStateCardAnchorAccess;
  knowledge?: CloudKnowledgeClearanceReader;
  isAgentRunActive?: (agentId: string) => boolean;
  stateStore: CloudStateStore;
  httpClient: CloudHttpClient;
  isClosed: () => boolean;
  getAuthEpoch?: () => number;
  setLastError: (err: string | undefined) => void;
  ensureRelayConnected: () => Promise<void>;
  buildStatusSnapshot: () => Promise<CloudConnectionStatus>;
  onStandaloneSessionSynced?: (
    agentId: string,
    messages: CanonicalMessage[],
    newlySyncedRemoteMessages?: readonly CanonicalMessage[]
  ) => void;
  onStandaloneAgentDeleted?: (agentId: string) => Promise<void> | void;
  onStandaloneAgentConfigSynced?: (event: StandaloneAgentConfigSyncEvent) => Promise<void> | void;
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => Promise<void> | void;
  onProviderCredentialSynced?: (accountId: string, deleted: boolean) => void;
}

export interface CloudConnectorOptions {
  dataDir: string;
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  anchors?: CloudStateCardAnchorAccess;
  knowledge?: CloudKnowledgeClearanceReader;
  appVersion?: string;
  defaultServerUrl?: string;
  /** Supplies live engine capabilities advertised in `relay.hello` (`acp:*`, `native`, etc.). */
  getDeviceEngines?: () => Promise<CloudDeviceEngineCapability[]> | CloudDeviceEngineCapability[];
  /** Supplies live active run count advertised in `relay.hello`. */
  getActiveRunCount?: () => number;
  /** Returns true when a local agent has an active in-flight run (including pre-persist before WORKING). */
  isAgentRunActive?: (agentId: string) => boolean;
  /** Supplies zero-account LAN direct pairing coordinates (`fugue://lan?...`) when gateway is listening. */
  getLanPairingInfo?: (deviceName: string) => CloudLanPairingInfo | undefined;
  /** Executes incoming `relay.rpc_request` frames against local `gateway` RPC handlers. */
  dispatchLocalRpc?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Optional listener invoked when a remote Host Node streams a `relay.event` to this client. */
  onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  /** Optional callback invoked when remote `sync.delta` updates a standalone session's canonical messages. */
  onStandaloneSessionSynced?: (
    agentId: string,
    messages: CanonicalMessage[],
    newlySyncedRemoteMessages?: readonly CanonicalMessage[]
  ) => void;
  /** Optional callback invoked BEFORE deleting a remotely-deleted standalone agent (evicts warm ACP processes). */
  onStandaloneAgentDeleted?: (agentId: string) => Promise<void> | void;
  /** Optional callback invoked when remote `conversation_meta` changes a standalone agent's model or reasoning effort. */
  onStandaloneAgentConfigSynced?: (event: StandaloneAgentConfigSyncEvent) => Promise<void> | void;
  /** Optional callback invoked when remote `sync.delta` upserts or removes a configured model profile. */
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => Promise<void> | void;
  /** Optional callback invoked when remote sync updates or deletes a provider credential. */
  onProviderCredentialSynced?: (accountId: string, deleted: boolean) => void;
  /** Optional HTTP fetch override for deterministic offline unit/E2E tests. */
  fetchImpl?: CloudFetchLike;
  /** Optional WebSocket factory override for deterministic offline unit/E2E tests. */
  webSocketFactory?: RelayWebSocketFactory;
  /** Optional clock override. */
  now?: () => number;
}

export function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function detectHostPlatform(): CloudDevicePlatform {
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

export function normalizeServerUrl(
  raw: string | undefined,
  fallback = DEFAULT_CLOUD_SERVER_URL
): string {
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
    throw new OrchestratorValidationError(
      'Cloud server URL must not contain embedded credentials.'
    );
  }
  return candidate.replace(/\/+$/, '');
}

export function toRelayWebSocketUrl(
  serverUrl: string,
  deviceId: string
): string {
  const base = normalizeServerUrl(serverUrl);
  const wsBase = base.startsWith('https://')
    ? `wss://${base.slice('https://'.length)}`
    : `ws://${base.slice('http://'.length)}`;
  const url = new URL(`${wsBase}/v1/relay`);
  url.searchParams.set('deviceId', deviceId);
  return url.toString();
}

export function computeKeyFingerprint(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export function computePayloadDigest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function itemCompositeKey(itemKind: CloudSyncItemKind, itemKey: string): string {
  return `${itemKind}:${itemKey}`;
}
