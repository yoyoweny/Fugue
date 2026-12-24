import type { DerivedE2eeKeyMaterial } from '@fugue/client-core';
import type {
  AcpAgentDescriptor,
  AcpAgentInstallProgress,
  AcpRegistryMirrorId,
  AgentCreateRpcParams,
  AgentInstanceSummary,
  AgentPlanSnapshot,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudAuthSession,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudSyncConversationEventType,
  CloudSyncDomain,
  CloudSyncItemKind,
  EventEnvelope,
  GeneralUserPreferences,
  ProjectWorkspace,
  ReasoningEffortLevel,
  SwarmSessionSnapshot,
  SyncedConversationMetaPayload,
  UserChoiceRequest
} from '@fugue/protocol';
import type { DirectProviderClient } from '../core/direct';
import type {
  AndroidReleaseUpdateInfo,
  DiagnosticLogCategory,
  DiagnosticLogEntry,
  DiagnosticLogLevel,
  DirectVendorSlotId,
  FontScalePreset,
  HapticsIntensity,
  HostNodeSummary,
  LanHostRecord,
  MobileArtifactItem,
  MobileChatMessage,
  MobileDiffEntry,
  MobileDirectCredential,
  MobileDirectModelSpec,
  MobileReferencedPeerSnapshot,
  MobileUiError,
  MobileUiErrorCode,
  PendingToolApproval,
  QueuedMobilePrompt,
  StandaloneMobileSession,
  SyncedSkillEntry,
  ThemeTint,
  VoiceEngineMode,
  VoiceLanguageMode,
  VoiceTriggerMode
} from '../core/mobile-types';
import type {
  CloudApiClient,
  HostRelayClient,
  LanDirectClient,
  LanEndpointTarget,
  MobileFetchLike,
  RelayConnectionState,
  WebSocketFactory
} from '../core/relay';

export interface MobileStorageAdapter {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export class InMemoryMobileStorage implements MobileStorageAdapter {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

export interface MobileDocumentStore {
  readJson<T>(relativePath: string): Promise<T | null>;
  writeJson(relativePath: string, value: unknown): Promise<void>;
  deletePath(relativePath: string): Promise<void>;
  clearAll(): Promise<void>;
  getStorageStats?(): Promise<{ conversationDocCount: number; totalBytes: number }>;
  clearConversationCaches?(keepSegments?: readonly string[]): Promise<{ evictedCount: number; freedBytes: number }>;
}

export class InMemoryMobileDocumentStore implements MobileDocumentStore {
  private readonly files = new Map<string, string>();

  async readJson<T>(relativePath: string): Promise<T | null> {
    const raw = this.files.get(relativePath);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async writeJson(relativePath: string, value: unknown): Promise<void> {
    this.files.set(relativePath, JSON.stringify(value));
  }

  async deletePath(relativePath: string): Promise<void> {
    const prefix = relativePath.endsWith('/') ? relativePath : `${relativePath}/`;
    this.files.delete(relativePath);
    for (const key of Array.from(this.files.keys())) {
      if (key.startsWith(prefix)) {
        this.files.delete(key);
      }
    }
  }

  async clearAll(): Promise<void> {
    this.files.clear();
  }

  async getStorageStats(): Promise<{ conversationDocCount: number; totalBytes: number }> {
    const dirs = new Set<string>();
    let totalBytes = 0;
    for (const [key, raw] of this.files.entries()) {
      totalBytes += raw.length;
      if (key.startsWith('conversations/')) {
        const seg = key.split('/')[1];
        if (seg) dirs.add(seg);
      }
    }
    return { conversationDocCount: dirs.size, totalBytes };
  }

  async clearConversationCaches(
    keepSegments: readonly string[] = []
  ): Promise<{ evictedCount: number; freedBytes: number }> {
    const keepSet = new Set(keepSegments);
    const evictedDirs = new Set<string>();
    let freedBytes = 0;
    for (const key of Array.from(this.files.keys())) {
      if (!key.startsWith('conversations/')) continue;
      const seg = key.split('/')[1];
      if (!seg || keepSet.has(seg)) continue;
      freedBytes += (this.files.get(key) ?? '').length;
      evictedDirs.add(seg);
      this.files.delete(key);
    }
    return { evictedCount: evictedDirs.size, freedBytes };
  }
}

export interface HostNodeWorkspaceCache {
  deviceId: string;
  projects: ProjectWorkspace[];
  agentsByProject: Record<string, AgentInstanceSummary[]>;
  acpAgents?: AcpAgentDescriptor[];
  acpProgressByAgentId?: Record<string, AcpAgentInstallProgress>;
  acpRegistryMirror?: AcpRegistryMirrorId;
  selectedProjectId?: string;
  selectedAgentId?: string;
  messagesByAgent: Record<string, MobileChatMessage[]>;
  pendingApprovalsByAgent: Record<string, PendingToolApproval[]>;
  pendingChoicesByAgent: Record<string, UserChoiceRequest[]>;
  activePlanByAgent: Record<string, AgentPlanSnapshot | undefined>;
  activeSwarmByAgent: Record<string, SwarmSessionSnapshot | null | undefined>;
  diffsByAgent: Record<string, MobileDiffEntry[]>;
  artifactsByAgent: Record<string, MobileArtifactItem[]>;
}

export interface MobileNotificationPreferences {
  approvals: boolean;
  runCompleted: boolean;
  swarmAlerts: boolean;
}

export interface LwwItemTimestampEntry {
  ts: number;
  deviceId: string;
}

export interface RemoteGeneratingIndicator {
  deviceId: string;
  sinceMs: number;
}

export interface MobileStoreSnapshot {
  deviceId: string;
  deviceName: string;
  platform: Extract<CloudDevicePlatform, 'ios' | 'android' | 'harmonyos'>;
  onboardingDismissed: boolean;
  themePreference: 'system' | 'dark' | 'light';
  themeTint: ThemeTint;
  fontScalePreset: FontScalePreset;
  compactMode: boolean;
  localePreference: 'system' | 'zh-CN' | 'en';
  hapticsEnabled: boolean;
  hapticsIntensity: HapticsIntensity;
  voiceEngine: VoiceEngineMode;
  voiceLanguage: VoiceLanguageMode;
  voiceTriggerMode: VoiceTriggerMode;
  pushNotifications: MobileNotificationPreferences;
  anonymousDiagnosticsEnabled: boolean;
  shareCrossEngineMemory: boolean;
  allowPeerAgentCollaboration: boolean;
  syncedGeneralPreferences: Partial<GeneralUserPreferences>;
  deletedConversationIds: string[];

  serverUrl: string;
  authSession: CloudAuthSession | null;
  relayState: RelayConnectionState;
  relayError?: string;
  e2eeUnlocked: boolean;
  hostE2eeLockedByDeviceId: Record<string, 'locked' | 'decrypt_failed'>;
  keyFingerprint?: string;
  kdfSaltBase64?: string;
  lastSyncedAt?: number;
  syncInFlight: boolean;
  domainRevisions: Partial<Record<CloudSyncDomain, number>>;
  clockOffsetMs: number;
  syncCursorSeq: number;
  pendingOutboxCount: number;
  itemTimestamps: Record<string, LwwItemTimestampEntry>;
  accountDevices: CloudDeviceSummary[];

  selectedNodeId: string;
  hostDevices: HostNodeSummary[];
  lanHosts: LanHostRecord[];
  hostWorkspaces: Record<string, HostNodeWorkspaceCache>;

  directCredentials: Partial<Record<DirectVendorSlotId, MobileDirectCredential>>;
  directModels: MobileDirectModelSpec[];
  standaloneSessions: StandaloneMobileSession[];
  activeStandaloneSessionId: string;
  activeDirectStreaming: boolean;
  remoteGeneratingBySessionId: Record<string, RemoteGeneratingIndicator>;

  globalSkills: SyncedSkillEntry[];
  globalMemory: string;
  globalMemoryUpdatedAt: number;

  queuedPromptsByTarget: Record<string, QueuedMobilePrompt[]>;
  draftsByTargetKey: Record<string, string>;
  unreadCountByTarget: Record<string, number>;
  totalUnreadCount: number;

  diagnosticLogs: DiagnosticLogEntry[];
  latestUpdateInfo?: AndroidReleaseUpdateInfo;
  lastUiError?: MobileUiError;
  lastBannerError?: string;
}

export interface UnlockCredentialOverride {
  passphrase: string;
  kdfSaltBase64?: string;
  keyFingerprint?: string;
  allowCache?: () => boolean;
  tempCache?: Map<string, DerivedE2eeKeyMaterial>;
  isUnlockActive?: () => boolean;
}

export interface MobileStoreOptions {
  deviceId?: string;
  deviceName?: string;
  platform?: Extract<CloudDevicePlatform, 'ios' | 'android' | 'harmonyos'>;
  serverUrl?: string;
  storage?: MobileStorageAdapter;
  documentStore?: MobileDocumentStore;
  fetchImpl?: MobileFetchLike;
  webSocketFactory?: WebSocketFactory;
  encryptRelayRpc?: boolean;
  autoReconnectRelay?: boolean;
  now?: () => number;
}

export interface SendPromptOptions {
  attachments?: readonly ChatImageAttachment[];
  fileAttachments?: readonly ChatFileAttachment[];
  reasoningEffort?: ReasoningEffortLevel;
  swarmMode?: boolean;
  referencedPeerAgentIds?: string[];
  referencedPeers?: MobileReferencedPeerSnapshot[];
  targetOverride?: { deviceId: string; projectId: string; agentId: string };
  forceImmediate?: boolean;
  steerLive?: boolean;
}

export interface SendPromptResult {
  mode: 'host-relay' | 'pocket-direct';
  queued?: boolean;
  enqueued?: boolean;
  queueId?: string;
}

export interface PendingOutboxItemIntent {
  itemKind: CloudSyncItemKind;
  itemKey: string;
  calibratedTsMs: number;
  deviceId: string;
  deleted?: boolean;
  payload: unknown;
}

export interface PendingOutboxEventIntent {
  eventId: string;
  conversationId: string;
  eventType: CloudSyncConversationEventType;
  calibratedTsMs: number;
  deviceId: string;
  payload: unknown;
}

export interface MobilePreferencesPatch {
  themePreference?: 'system' | 'dark' | 'light';
  themeTint?: ThemeTint;
  fontScalePreset?: FontScalePreset;
  compactMode?: boolean;
  localePreference?: 'system' | 'zh-CN' | 'en';
  hapticsEnabled?: boolean;
  hapticsIntensity?: HapticsIntensity;
  voiceEngine?: VoiceEngineMode;
  voiceLanguage?: VoiceLanguageMode;
  voiceTriggerMode?: VoiceTriggerMode;
  pushNotifications?: Partial<MobileNotificationPreferences>;
  anonymousDiagnosticsEnabled?: boolean;
  shareCrossEngineMemory?: boolean;
  allowPeerAgentCollaboration?: boolean;
}

export interface MobileStoreInternals {
  snapshot: MobileStoreSnapshot;
  readonly defaultServerUrl: string;
  readonly storage: MobileStorageAdapter;
  readonly documentStore: MobileDocumentStore;
  readonly fetchImpl: MobileFetchLike | undefined;
  readonly cloudApi: CloudApiClient;
  readonly relayClient: HostRelayClient;
  readonly lanClient: LanDirectClient;
  readonly directClient: DirectProviderClient;
  readonly nowFn: () => number;

  e2eePassphrase: string | undefined;
  authEpoch: number;
  lastAccountUserId?: string;
  readonly derivedKeyCache: Map<string, DerivedE2eeKeyMaterial>;
  activeDirectAbortController: AbortController | null;
  cloudRelayDevices: CloudDeviceSummary[];
  readonly lanSubscriptions: Map<string, { close: () => void }>;
  readonly outboxItems: Map<string, PendingOutboxItemIntent>;
  readonly outboxEvents: PendingOutboxEventIntent[];
  readonly seenSyncEventIds: Set<string>;
  readonly syncedLocalMessageIds: Set<string>;
  readonly deletedConversationIds: Set<string>;
  readonly dirtyConversationIds: Set<string>;
  readonly conversationVersions: Map<string, number>;
  persistChain: Promise<void>;
  hydrationInFlight: Promise<void> | null;
  deltaPushInFlight: Promise<void> | null;

  computeOutboxCount(): number;
  updateSnapshot(patch: Partial<MobileStoreSnapshot>, persist?: boolean): void;
  persistToStorage(): Promise<void>;
  ensureConversationLoaded(conversationId: string): Promise<void>;
  markConversationDirty(conversationId: string): void;
  calibratedNowMs(): number;
  applyServerTimeSample(serverTimeMs: number, midpointLocalMs?: number): void;

  clearUiError(): void;
  raiseUiError(code: MobileUiErrorCode, params?: Record<string, string>, targetKey?: string): MobileUiError;
  classifyErrorCode(err: unknown, fallback: MobileUiErrorCode): MobileUiErrorCode;
  resolveEffectiveLocale(): 'zh-CN' | 'en';
  resolveHostDisplayName(deviceId: string): string;
  buildHostErrorParams(deviceId: string, extra?: Record<string, string>): Record<string, string>;
  recordLog(category: DiagnosticLogCategory, level: DiagnosticLogLevel, summary: string, detail?: string): void;

  getActiveTargetKey(): string;
  setDraftForActiveTarget(draftText: string): void;
  restoreDraft(targetKey: string, text: string): void;
  clearUnreadForTargetKey(targetKey: string): Record<string, number>;
  getActiveStandaloneSession(): StandaloneMobileSession | undefined;
  updateStandaloneSession(sessionId: string, updater: (session: StandaloneMobileSession) => StandaloneMobileSession): void;
  selectStandaloneSession(sessionId: string): void;
  isTargetRunning(targetKey?: string): boolean;
  enqueuePrompt(rawPrompt: string, options?: SendPromptOptions, targetKey?: string): QueuedMobilePrompt;
  tryAutoDequeueForTarget(targetKey: string): void;
  stopActiveRun(): void;
  sendPrompt(rawPrompt: string, options?: SendPromptOptions): Promise<SendPromptResult>;

  isLanNode(deviceId: string): boolean;
  getLanEndpoint(deviceId: string): LanEndpointTarget | null;
  isHostReachable(deviceId: string): boolean;
  buildCombinedHostDevices(cloudDevices: readonly CloudDeviceSummary[], lanHosts: readonly LanHostRecord[]): HostNodeSummary[];
  closeLanSubscriptionsForDevice(deviceId: string): void;
  connectLanHost(input: { host: string; port: number; token: string; name?: string; deviceId?: string; selectImmediately?: boolean }): Promise<LanHostRecord>;
  selectNode(nodeId: string): Promise<void>;
  refreshHostWorkspace(deviceId: string, options?: { silent?: boolean }): Promise<void>;
  selectRemoteAgent(deviceId: string, projectId: string, agentId: string): Promise<void>;
  createRemoteAgentOnHost(deviceId: string, params: AgentCreateRpcParams): Promise<AgentInstanceSummary>;
  setServerUrl(serverUrl: string): void;
  connectRelayWithFreshToken(): Promise<void>;
  ingestRemoteEvent(sourceDeviceId: string, envelope: EventEnvelope): void;

  recordLocalLwwAndEnqueue(params: { itemKind: CloudSyncItemKind; itemKey: string; payload: unknown; deleted?: boolean; calibratedTsMs?: number }): LwwItemTimestampEntry;
  enqueueConversationEvent(params: { eventId: string; conversationId: string; eventType: CloudSyncConversationEventType; payload: unknown; calibratedTsMs?: number }): void;
  buildConversationMetaPayload(session: StandaloneMobileSession, updatedAtMs: number): SyncedConversationMetaPayload;
  getOrDeriveKeyMaterial(passphrase: string, kdfSaltBase64?: string): Promise<DerivedE2eeKeyMaterial>;
  pushOutboxDeltas(): Promise<void>;
  pullRemoteDeltas(): Promise<{ latestSeq: number; appliedItems: number; appliedEvents: number; canonicalSaltBase64?: string; canonicalFingerprint?: string }>;
  syncAllDomains(initialSaltBase64?: string, initialFingerprint?: string, unlockOverride?: UnlockCredentialOverride): Promise<CloudSyncDomain[]>;
  flushAndPullDeltasBestEffort(): Promise<void>;
}
