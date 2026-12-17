import {
  BUILTIN_DIRECT_MODELS,
  DEFAULT_VENDOR_BASE_URLS,
  DirectProviderClient,
  inferDirectModelSpec
} from './direct-provider-client';
import {
  decryptE2eeEnvelope,
  deriveE2eeKeyMaterial,
  E2eeCryptoError,
  encryptE2eeEnvelope,
  type DerivedE2eeKeyMaterial
} from './e2ee-crypto';
import {
  buildInteractionScopedKey,
  DEFAULT_CLOUD_SERVER_URL,
  extractArtifactsFromMarkdown,
  GENERAL_WORKSPACE_PROJECT_ID,
  MAX_DIAGNOSTIC_LOG_ENTRIES,
  MOBILE_APP_VERSION,
  MOBILE_CLOUD_SYNC_DOMAINS,
  PLACEHOLDER_CLOUD_SERVER_URL,
  POCKET_DIRECT_NODE_ID,
  redactDiagnosticText,
  summarizeDiffCounts,
  type AcpAgentDescriptor,
  type AgentCreateRpcParams,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type AndroidReleaseUpdateInfo,
  type CanonicalMessage,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type CloudAuthProvider,
  type CloudAuthSession,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudRelayFrame,
  type CloudSyncConversationEventType,
  type CloudSyncDomain,
  type CloudSyncEventPushInput,
  type CloudSyncEventRecord,
  type CloudSyncItemKind,
  type CloudSyncItemPushInput,
  type CloudSyncItemRecord,
  type DesktopStandaloneSyncedRecord,
  type DiagnosticLogCategory,
  type DiagnosticLogEntry,
  type DiagnosticLogLevel,
  type DirectVendorSlotId,
  type E2eeEncryptedEnvelope,
  type EventEnvelope,
  type FontScalePreset,
  type HostNodeSummary,
  type LanHostRecord,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileDiffEntry,
  type MobileDirectCredential,
  type MobileDirectModelSpec,
  type MobileUiError,
  type MobileUiErrorCode,
  type PendingToolApproval,
  type PersistedToolStep,
  type ProjectWorkspace,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type QueuedMobilePrompt,
  type ReasoningEffortLevel,
  type SessionAbortRpcParams,
  type SessionAbortRpcResult,
  type SessionAnswerChoiceRpcParams,
  type SessionAnswerChoiceRpcResult,
  type SessionApproveToolRpcParams,
  type SessionApproveToolRpcResult,
  type SessionGetHistoryRpcParams,
  type SessionGetHistoryRpcResult,
  type SessionSendRpcParams,
  type SessionSendRpcResult,
  type StandaloneMobileSession,
  type SwarmSessionSnapshot,
  type SyncedConversationMessagePayload,
  type SyncedConversationMetaPayload,
  type SyncedMemoryItemPayload,
  type SyncedPreferenceItemPayload,
  type SyncedPreferencesPayload,
  type SyncedProviderItemPayload,
  type SyncedProvidersAndModelsPayload,
  type SyncedSkillEntry,
  type SyncedSkillsAndMemoryPayload,
  type SyncedStandaloneSessionsPayload,
  type ThemeTint,
  type TokenUsage,
  type UserChoiceRequest,
  type WorkspaceGitDiffRpcResult,
  type WorkspaceRootState
} from './protocol-contracts';
import {
  checkGitHubAndroidRelease,
  CloudApiClient,
  HostRelayClient,
  LanDirectClient,
  normalizeCloudServerUrl,
  parseDesktopPairingQr,
  parseLanPairingUri,
  type LanEndpointTarget,
  type MobileFetchLike,
  type RelayConnectionState,
  type WebSocketFactory
} from './relay-client';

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

export interface HostNodeWorkspaceCache {
  deviceId: string;
  projects: ProjectWorkspace[];
  agentsByProject: Record<string, AgentInstanceSummary[]>;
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
  pushNotifications: MobileNotificationPreferences;

  // Cloud account, NTP clock calibration & v0.8 Lock-Free Delta Sync state
  serverUrl: string;
  authSession: CloudAuthSession | null;
  relayState: RelayConnectionState;
  relayError?: string;
  e2eeUnlocked: boolean;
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

  // Dual-mode + LAN zero-account node selection
  selectedNodeId: string;
  hostDevices: HostNodeSummary[];
  lanHosts: LanHostRecord[];
  hostWorkspaces: Record<string, HostNodeWorkspaceCache>;

  // General Chat / Pocket Direct (local-first, no login required, E2EE real-time synced)
  directCredentials: Partial<Record<DirectVendorSlotId, MobileDirectCredential>>;
  directModels: MobileDirectModelSpec[];
  standaloneSessions: StandaloneMobileSession[];
  activeStandaloneSessionId: string;
  activeDirectStreaming: boolean;
  remoteGeneratingBySessionId: Record<string, RemoteGeneratingIndicator>;

  // Global synced skills & persistent memory
  globalSkills: SyncedSkillEntry[];
  globalMemory: string;
  globalMemoryUpdatedAt: number;

  // Mid-run queued prompts, per-target draft protection & background task badges
  queuedPromptsByTarget: Record<string, QueuedMobilePrompt[]>;
  draftsByTargetKey: Record<string, string>;
  unreadCountByTarget: Record<string, number>;
  totalUnreadCount: number;

  // Diagnostics, Android update check & structured localized UI error
  diagnosticLogs: DiagnosticLogEntry[];
  latestUpdateInfo?: AndroidReleaseUpdateInfo;
  lastUiError?: MobileUiError;
  lastBannerError?: string;
}

export interface MobileStoreOptions {
  deviceId?: string;
  deviceName?: string;
  platform?: Extract<CloudDevicePlatform, 'ios' | 'android' | 'harmonyos'>;
  serverUrl?: string;
  storage?: MobileStorageAdapter;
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
  forceImmediate?: boolean;
  steerLive?: boolean;
}

export interface SendPromptResult {
  mode: 'host-relay' | 'pocket-direct';
  queued?: boolean;
  enqueued?: boolean;
  queueId?: string;
}

interface PendingOutboxItemIntent {
  itemKind: CloudSyncItemKind;
  itemKey: string;
  calibratedTsMs: number;
  deviceId: string;
  deleted?: boolean;
  payload: unknown;
}

interface PendingOutboxEventIntent {
  eventId: string;
  conversationId: string;
  eventType: CloudSyncConversationEventType;
  calibratedTsMs: number;
  deviceId: string;
  payload: unknown;
}

const STORAGE_STATE_KEY = 'fugue.mobile.state.v080';
const LEGACY_STORAGE_STATE_KEY = 'fugue.mobile.state.v070';
const STORAGE_AUTH_KEY = 'fugue.mobile.session.v080';
const LEGACY_STORAGE_AUTH_KEY = 'fugue.mobile.session.v070';

function generateShortId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function createInitialStandaloneSession(
  now: number,
  modelId = 'deepseek-reasoner'
): StandaloneMobileSession {
  return {
    sessionId: `pocket_${now.toString(36)}_init`,
    title: 'New Conversation',
    modelId,
    reasoningEffort: 'medium',
    messages: [],
    artifacts: [],
    createdAt: now,
    updatedAt: now
  };
}

function createEmptyHostCache(deviceId: string): HostNodeWorkspaceCache {
  return {
    deviceId,
    projects: [],
    agentsByProject: {},
    messagesByAgent: {},
    pendingApprovalsByAgent: {},
    pendingChoicesByAgent: {},
    activePlanByAgent: {},
    activeSwarmByAgent: {},
    diffsByAgent: {},
    artifactsByAgent: {}
  };
}

function inferVendorSlotFromKey(
  accountId: string,
  provider: ProviderFamily,
  baseUrl?: string
): { slotId: DirectVendorSlotId; dialect: ProviderDialect } {
  const lower = accountId.toLowerCase();
  const urlLower = (baseUrl ?? '').toLowerCase();
  if (provider === 'anthropic' || lower === 'anthropic') {
    return { slotId: 'anthropic', dialect: 'anthropic-messages' };
  }
  if (provider === 'gemini' || lower === 'gemini') {
    return { slotId: 'gemini', dialect: 'gemini-native' };
  }
  if (lower === 'deepseek' || urlLower.includes('deepseek')) {
    return { slotId: 'deepseek', dialect: 'deepseek-reasoning' };
  }
  if (lower === 'openai' || urlLower.includes('api.openai.com') || !baseUrl) {
    return { slotId: 'openai', dialect: 'openai-standard' };
  }
  return { slotId: 'custom', dialect: 'openai-standard' };
}

function sortMessagesDeterministically(messages: MobileChatMessage[]): MobileChatMessage[] {
  return [...messages]
    .sort((a, b) => {
      const tsA = a.calibratedTsMs ?? a.createdAt;
      const tsB = b.calibratedTsMs ?? b.createdAt;
      if (tsA !== tsB) return tsA - tsB;
      const devA = a.sourceDeviceId ?? '';
      const devB = b.sourceDeviceId ?? '';
      if (devA !== devB) return devA.localeCompare(devB);
      return a.id.localeCompare(b.id);
    })
    .map((msg, idx) => ({
      ...msg,
      turn: msg.turn ?? idx + 1
    }));
}

function rebuildSessionArtifacts(messages: MobileChatMessage[]): MobileArtifactItem[] {
  const artifacts: MobileArtifactItem[] = [];
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.text) {
      artifacts.push(...extractArtifactsFromMarkdown(msg.text, msg.id, msg.createdAt));
    }
  }
  return artifacts;
}

function mobileSessionToDesktopRecord(
  session: StandaloneMobileSession
): DesktopStandaloneSyncedRecord {
  const agent: AgentInstanceSummary = {
    agentId: session.sessionId,
    projectId: GENERAL_WORKSPACE_PROJECT_ID,
    displayName: session.title,
    engineType: 'native',
    modelId: session.modelId,
    isolationMode: 'shared_tree',
    reasoningEffort: session.reasoningEffort,
    lifecycleState: 'WAITING',
    createdAt: session.createdAt,
    ...(session.archivedAt !== undefined ? { archivedAt: session.archivedAt } : {})
  };

  const messages: CanonicalMessage[] = session.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
    .map((m, idx) => {
      const blocks: CanonicalMessage['blocks'] = [];
      if (m.attachments) {
        for (const img of m.attachments) {
          blocks.push({
            type: 'image',
            mimeType: img.mimeType,
            dataBase64: img.dataBase64,
            ...(img.fileName ? { fileName: img.fileName } : {})
          });
        }
      }
      // Note: v0.8 noise-reduction rule omits verbose intermediate thinking from cross-device sync payloads.
      blocks.push({ type: 'text', text: m.text });
      return {
        id: m.id,
        role: m.role,
        turnIndex: m.turn ?? idx + 1,
        blocks,
        createdAt: m.calibratedTsMs ?? m.createdAt
      };
    });

  return { agent, messages };
}

function desktopRecordToMobileSession(
  record: DesktopStandaloneSyncedRecord
): StandaloneMobileSession {
  const messages: MobileChatMessage[] = record.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
    .map((m, idx) => {
      let text = '';
      let thinking = '';
      for (const block of m.blocks ?? []) {
        if (block.type === 'text') {
          text += (text ? '\n' : '') + block.text;
        } else if (block.type === 'thinking') {
          thinking += (thinking ? '\n' : '') + block.thinking;
        }
      }
      const ts = m.createdAt || record.agent.createdAt;
      return {
        id: m.id || `sync_msg_${idx}`,
        projectId: record.agent.projectId || GENERAL_WORKSPACE_PROJECT_ID,
        agentId: record.agent.agentId,
        runId: `sync_run_${record.agent.agentId}`,
        role: m.role as 'user' | 'assistant' | 'system',
        turn: m.turnIndex ?? idx + 1,
        text,
        ...(thinking ? { thinking } : {}),
        modelId: record.agent.modelId,
        createdAt: ts,
        calibratedTsMs: ts
      };
    });

  const artifacts = rebuildSessionArtifacts(messages);
  const lastMsgAt = messages[messages.length - 1]?.createdAt ?? record.agent.createdAt;

  return {
    sessionId: record.agent.agentId,
    title: record.agent.displayName || 'Synced Session',
    modelId: record.agent.modelId || 'deepseek-reasoner',
    reasoningEffort: record.agent.reasoningEffort ?? 'default',
    messages,
    artifacts,
    createdAt: record.agent.createdAt,
    updatedAt: lastMsgAt,
    ...(record.agent.archivedAt !== undefined ? { archivedAt: record.agent.archivedAt } : {})
  };
}

function sortDevicesOnlineFirst<T extends { online: boolean; lastSeenAt: number }>(
  list: readonly T[]
): T[] {
  return [...list].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return b.lastSeenAt - a.lastSeenAt;
  });
}

/**
 * Resolves a persisted cloud server URL against the build/store default URL, silently
 * upgrading legacy placeholder `'https://cloud.fugue.app'` entries whenever a real
 * cloud endpoint (`EXPO_PUBLIC_FUGUE_CLOUD_SERVER_URL` or explicit store default) is configured.
 */
export function resolveHydratedCloudServerUrl(
  persistedUrl: string | undefined,
  defaultUrl: string = DEFAULT_CLOUD_SERVER_URL
): string {
  const normalizedDefault = normalizeCloudServerUrl(defaultUrl);
  if (!persistedUrl || !persistedUrl.trim()) {
    return normalizedDefault;
  }
  const normalizedPersisted = normalizeCloudServerUrl(persistedUrl);
  if (
    normalizedPersisted === PLACEHOLDER_CLOUD_SERVER_URL &&
    normalizedDefault !== PLACEHOLDER_CLOUD_SERVER_URL
  ) {
    return normalizedDefault;
  }
  return normalizedPersisted;
}

export class MobileStore {
  private snapshot: MobileStoreSnapshot;
  private readonly defaultServerUrl: string;
  private readonly listeners = new Set<() => void>();
  private readonly storage: MobileStorageAdapter;
  private readonly fetchImpl: MobileFetchLike | undefined;
  private readonly cloudApi: CloudApiClient;
  private readonly relayClient: HostRelayClient;
  private readonly lanClient: LanDirectClient;
  private readonly directClient: DirectProviderClient;
  private readonly nowFn: () => number;

  private e2eePassphrase: string | undefined;
  private readonly derivedKeyCache = new Map<string, DerivedE2eeKeyMaterial>();
  private activeDirectAbortController: AbortController | null = null;
  private cloudRelayDevices: CloudDeviceSummary[] = [];
  private readonly lanSubscriptions = new Map<string, { close: () => void }>();

  // v0.8 Lock-Free Outbox & event deduplication state
  private readonly outboxItems = new Map<string, PendingOutboxItemIntent>();
  private readonly outboxEvents: PendingOutboxEventIntent[] = [];
  private readonly seenSyncEventIds = new Set<string>();
  private readonly syncedLocalMessageIds = new Set<string>();
  private deltaPushInFlight: Promise<void> | null = null;

  constructor(options?: MobileStoreOptions) {
    this.nowFn = options?.now ?? Date.now;
    const now = this.nowFn();
    const deviceId = options?.deviceId ?? generateShortId('mob');
    const platform = options?.platform ?? 'ios';
    const deviceName =
      options?.deviceName ?? (platform === 'ios' ? 'Fugue Go iPhone' : 'Fugue Go Android');
    const serverUrl = normalizeCloudServerUrl(options?.serverUrl ?? DEFAULT_CLOUD_SERVER_URL);
    this.defaultServerUrl = serverUrl;

    this.fetchImpl = options?.fetchImpl;
    this.storage = options?.storage ?? new InMemoryMobileStorage();
    this.cloudApi = new CloudApiClient({
      serverUrl,
      fetchImpl: options?.fetchImpl
    });
    this.lanClient = new LanDirectClient({
      fetchImpl: options?.fetchImpl,
      now: this.nowFn
    });
    this.directClient = new DirectProviderClient({
      fetchImpl: options?.fetchImpl
    });

    const initialSession = createInitialStandaloneSession(now);

    this.snapshot = {
      deviceId,
      deviceName,
      platform,
      onboardingDismissed: false,
      themePreference: 'system',
      themeTint: 'graphite',
      fontScalePreset: 'normal',
      compactMode: false,
      localePreference: 'system',
      hapticsEnabled: true,
      pushNotifications: {
        approvals: true,
        runCompleted: true,
        swarmAlerts: true
      },
      serverUrl,
      authSession: null,
      relayState: 'disconnected',
      e2eeUnlocked: false,
      syncInFlight: false,
      domainRevisions: {},
      clockOffsetMs: 0,
      syncCursorSeq: 0,
      pendingOutboxCount: 0,
      itemTimestamps: {},
      accountDevices: [],
      selectedNodeId: POCKET_DIRECT_NODE_ID,
      hostDevices: [],
      lanHosts: [],
      hostWorkspaces: {},
      directCredentials: {},
      directModels: [...BUILTIN_DIRECT_MODELS],
      standaloneSessions: [initialSession],
      activeStandaloneSessionId: initialSession.sessionId,
      activeDirectStreaming: false,
      remoteGeneratingBySessionId: {},
      globalSkills: [],
      globalMemory: '',
      globalMemoryUpdatedAt: 0,
      queuedPromptsByTarget: {},
      draftsByTargetKey: {},
      unreadCountByTarget: {},
      totalUnreadCount: 0,
      diagnosticLogs: []
    };

    this.relayClient = new HostRelayClient({
      deviceId,
      deviceName,
      platform,
      webSocketFactory: options?.webSocketFactory,
      autoReconnect: options?.autoReconnectRelay ?? true,
      encryptOutboundRpc: options?.encryptRelayRpc ?? false,
      getE2eePassphrase: () => this.e2eePassphrase,
      onStateChange: (state, error) => {
        this.updateSnapshot({
          relayState: state,
          relayError: error
        });
        this.recordLog(
          'relay',
          state === 'connected' ? 'info' : error ? 'warn' : 'info',
          `Relay ${state}`,
          error
        );
        if (state === 'connected' && this.snapshot.authSession && this.e2eePassphrase) {
          void this.flushAndPullDeltasBestEffort();
        }
      },
      onPresenceUpdate: (devices) => {
        this.handlePresenceUpdate(devices);
      },
      onRemoteEvent: (sourceDeviceId, envelope) => {
        this.ingestRemoteEvent(sourceDeviceId, envelope);
      },
      onServerTimeSample: (serverTimeMs) => {
        this.applyServerTimeSample(serverTimeMs);
      },
      onSyncDelta: (frame) => {
        void this.ingestSyncDeltaFrame(frame).catch(() => undefined);
      },
      onSyncUpdated: () => {
        if (this.snapshot.authSession && this.e2eePassphrase && !this.snapshot.syncInFlight) {
          void this.flushAndPullDeltasBestEffort();
        }
      }
    });
  }

  getSnapshot = (): MobileStoreSnapshot => {
    return this.snapshot;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getRelayClient(): HostRelayClient {
    return this.relayClient;
  }

  getLanClient(): LanDirectClient {
    return this.lanClient;
  }

  getCloudApiClient(): CloudApiClient {
    return this.cloudApi;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private computeOutboxCount(): number {
    return this.outboxItems.size + this.outboxEvents.length;
  }

  private updateSnapshot(patch: Partial<MobileStoreSnapshot>, persist = true): void {
    const unreadMap = patch.unreadCountByTarget ?? this.snapshot.unreadCountByTarget;
    let totalUnread = 0;
    for (const count of Object.values(unreadMap)) {
      totalUnread += Math.max(0, count);
    }

    this.snapshot = {
      ...this.snapshot,
      ...patch,
      pendingOutboxCount: patch.pendingOutboxCount ?? this.computeOutboxCount(),
      totalUnreadCount: totalUnread
    };
    this.emit();
    if (persist) {
      void this.persistToStorage();
    }
  }

  // ---------------------------------------------------------------------------
  // Honest 4-State Root Machine & Structured Localized UI Errors
  // ---------------------------------------------------------------------------

  /**
   * Resolves the honest 4-state workspace root view (`onboarding`, `ready_empty`, `active_chat`, `degraded`).
   * Never renders a fake unbound chat input when the user has neither paired a host nor configured a local API key.
   */
  resolveWorkspaceRootState(): WorkspaceRootState {
    const { selectedNodeId } = this.snapshot;

    if (selectedNodeId === POCKET_DIRECT_NODE_ID) {
      const hasDirectKey = Object.values(this.snapshot.directCredentials).some((cred) =>
        Boolean(cred?.apiKey?.trim())
      );
      const hasPairedHost =
        this.snapshot.hostDevices.length > 0 || this.snapshot.lanHosts.length > 0;
      const activeSession = this.getActiveStandaloneSession();
      const messageCount = activeSession?.messages.length ?? 0;

      if (!hasDirectKey && !hasPairedHost && messageCount === 0 && !this.snapshot.onboardingDismissed) {
        return 'onboarding';
      }
      return messageCount > 0 ? 'active_chat' : 'ready_empty';
    }

    const lanHost = this.snapshot.lanHosts.find((h) => h.deviceId === selectedNodeId);
    if (lanHost) {
      if (!lanHost.online) {
        return 'degraded';
      }
    } else {
      const cloudHost = this.snapshot.hostDevices.find((h) => h.deviceId === selectedNodeId);
      if (
        this.snapshot.relayState !== 'connected' ||
        (cloudHost !== undefined && !cloudHost.online)
      ) {
        return 'degraded';
      }
    }

    const cache = this.snapshot.hostWorkspaces[selectedNodeId];
    const selectedAgentId = cache?.selectedAgentId;
    const remoteMsgCount = selectedAgentId
      ? (cache?.messagesByAgent[selectedAgentId]?.length ?? 0)
      : 0;

    return remoteMsgCount > 0 ? 'active_chat' : 'ready_empty';
  }

  dismissOnboarding(dismissed = true): void {
    if (this.snapshot.onboardingDismissed !== dismissed) {
      this.updateSnapshot({ onboardingDismissed: dismissed });
    }
  }

  clearUiError(): void {
    if (this.snapshot.lastUiError !== undefined || this.snapshot.lastBannerError !== undefined) {
      this.updateSnapshot({ lastUiError: undefined, lastBannerError: undefined }, false);
    }
  }

  clearBannerError(): void {
    this.clearUiError();
  }

  private raiseUiError(
    code: MobileUiErrorCode,
    params?: Record<string, string>,
    targetKey?: string
  ): MobileUiError {
    const uiErr: MobileUiError = {
      code,
      ...(params ? { params } : {}),
      ...(targetKey ? { targetKey } : {}),
      timestamp: this.nowFn()
    };
    this.updateSnapshot({
      lastUiError: uiErr,
      lastBannerError: undefined
    });
    return uiErr;
  }

  private resolveEffectiveLocale(): 'zh-CN' | 'en' {
    const pref = this.snapshot.localePreference;
    if (pref === 'zh-CN' || pref === 'en') {
      return pref;
    }
    try {
      const sysLocale = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
      if (sysLocale.toLowerCase().startsWith('zh')) {
        return 'zh-CN';
      }
    } catch {
      // Ignore Intl resolution errors on constrained runtimes.
    }
    return 'en';
  }

  private resolveHostDisplayName(deviceId: string): string {
    const lan = this.snapshot.lanHosts.find((h) => h.deviceId === deviceId);
    if (lan?.name?.trim()) {
      return lan.name.trim();
    }
    const host = this.snapshot.hostDevices.find((h) => h.deviceId === deviceId);
    if (host?.name?.trim()) {
      return host.name.trim();
    }
    const acc = this.snapshot.accountDevices.find((d) => d.deviceId === deviceId);
    if (acc?.name?.trim()) {
      return acc.name.trim();
    }
    if (lan) {
      return `${lan.host}:${lan.port}`;
    }
    return deviceId;
  }

  private buildHostErrorParams(
    deviceId: string,
    extra?: Record<string, string>
  ): Record<string, string> {
    const resolvedHostName = this.resolveHostDisplayName(deviceId);
    return {
      deviceId,
      host: resolvedHostName,
      deviceName: resolvedHostName,
      ...(extra ?? {})
    };
  }

  private classifyErrorCode(err: unknown, fallback: MobileUiErrorCode): MobileUiErrorCode {
    if (err instanceof E2eeCryptoError) {
      return 'ERR_E2EE_PASSPHRASE';
    }
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    if (
      msg.includes('401') ||
      msg.includes('403') ||
      msg.includes('forbidden') ||
      msg.includes('unauthorized') ||
      msg.includes('invalid_credentials') ||
      msg.includes('invalid api key') ||
      msg.includes('invalid_api_key') ||
      msg.includes('authentication')
    ) {
      return 'ERR_AUTH_FAILED';
    }
    if (
      msg.includes('429') ||
      msg.includes('rate limit') ||
      msg.includes('rate_limited') ||
      msg.includes('too many requests') ||
      msg.includes('quota')
    ) {
      return 'ERR_RATE_LIMIT';
    }
    if (msg.includes('e2ee') || msg.includes('passphrase') || msg.includes('decrypt')) {
      return 'ERR_E2EE_PASSPHRASE';
    }
    if (msg.includes('relay is offline') || msg.includes('not connected')) {
      return 'ERR_HOST_OFFLINE';
    }
    if (msg.includes('lan ')) {
      return 'ERR_LAN_UNREACHABLE';
    }
    if (msg.includes('network') || msg.includes('fetch') || msg.includes('timed out')) {
      return 'ERR_NETWORK';
    }
    return fallback;
  }

  // ---------------------------------------------------------------------------
  // 100-Entry Redacted Ring-Buffer Diagnostics & Cache Reset
  // ---------------------------------------------------------------------------

  appendDiagnosticLog(entry: {
    category: DiagnosticLogCategory;
    level: DiagnosticLogLevel;
    summary: string;
    detail?: string;
  }): DiagnosticLogEntry {
    const cleanEntry = this.createRedactedLogEntry(
      entry.category,
      entry.level,
      entry.summary,
      entry.detail
    );
    const nextLogs = [...this.snapshot.diagnosticLogs, cleanEntry].slice(
      -MAX_DIAGNOSTIC_LOG_ENTRIES
    );
    this.updateSnapshot({ diagnosticLogs: nextLogs }, false);
    return cleanEntry;
  }

  private createRedactedLogEntry(
    category: DiagnosticLogCategory,
    level: DiagnosticLogLevel,
    summary: string,
    detail?: string
  ): DiagnosticLogEntry {
    const cleanSummary = redactDiagnosticText(summary);
    const cleanDetail = detail ? redactDiagnosticText(detail) : undefined;
    return {
      id: generateShortId('log'),
      timestamp: this.nowFn(),
      category,
      level,
      summary: cleanSummary,
      ...(cleanDetail ? { detail: cleanDetail } : {})
    };
  }

  private recordLog(
    category: DiagnosticLogCategory,
    level: DiagnosticLogLevel,
    summary: string,
    detail?: string
  ): void {
    const cleanEntry = this.createRedactedLogEntry(category, level, summary, detail);
    this.snapshot = {
      ...this.snapshot,
      diagnosticLogs: [...this.snapshot.diagnosticLogs, cleanEntry].slice(
        -MAX_DIAGNOSTIC_LOG_ENTRIES
      )
    };
  }

  exportDiagnosticsReport(): string {
    const report = {
      app: 'Fugue Go',
      version: MOBILE_APP_VERSION,
      exportedAt: this.nowFn(),
      platform: this.snapshot.platform,
      deviceId: this.snapshot.deviceId,
      relayState: this.snapshot.relayState,
      e2eeUnlocked: this.snapshot.e2eeUnlocked,
      clockOffsetMs: this.snapshot.clockOffsetMs,
      syncCursorSeq: this.snapshot.syncCursorSeq,
      pendingOutboxCount: this.snapshot.pendingOutboxCount,
      onlineHostCount: this.snapshot.hostDevices.filter((d) => d.online).length,
      lanHostCount: this.snapshot.lanHosts.length,
      logs: this.snapshot.diagnosticLogs
    };
    return redactDiagnosticText(JSON.stringify(report, null, 2));
  }

  async resetLocalCache(): Promise<void> {
    const now = this.nowFn();
    const freshSession = createInitialStandaloneSession(now);
    this.outboxItems.clear();
    this.outboxEvents.length = 0;
    this.seenSyncEventIds.clear();
    this.syncedLocalMessageIds.clear();
    this.updateSnapshot({
      hostWorkspaces: {},
      standaloneSessions: [freshSession],
      activeStandaloneSessionId: freshSession.sessionId,
      queuedPromptsByTarget: {},
      draftsByTargetKey: {},
      unreadCountByTarget: {},
      remoteGeneratingBySessionId: {},
      diagnosticLogs: [],
      syncCursorSeq: 0,
      pendingOutboxCount: 0,
      lastUiError: undefined,
      lastBannerError: undefined
    });
  }

  // ---------------------------------------------------------------------------
  // Storage Hydration & Persistence
  // ---------------------------------------------------------------------------

  async hydrateFromStorage(): Promise<void> {
    try {
      const rawState =
        (await this.storage.getItem(STORAGE_STATE_KEY)) ??
        (await this.storage.getItem(LEGACY_STORAGE_STATE_KEY));
      const rawAuth =
        (await this.storage.getItem(STORAGE_AUTH_KEY)) ??
        (await this.storage.getItem(LEGACY_STORAGE_AUTH_KEY));
      const patch: Partial<MobileStoreSnapshot> = {};

      if (rawState) {
        const parsed = JSON.parse(rawState) as Partial<MobileStoreSnapshot> & {
          outboxItems?: PendingOutboxItemIntent[];
          outboxEvents?: PendingOutboxEventIntent[];
        };
        if (typeof parsed.onboardingDismissed === 'boolean') {
          patch.onboardingDismissed = parsed.onboardingDismissed;
        }
        if (parsed.themePreference) patch.themePreference = parsed.themePreference;
        if (parsed.themeTint) patch.themeTint = parsed.themeTint;
        if (parsed.fontScalePreset) patch.fontScalePreset = parsed.fontScalePreset;
        if (typeof parsed.compactMode === 'boolean') patch.compactMode = parsed.compactMode;
        if (parsed.localePreference) patch.localePreference = parsed.localePreference;
        if (typeof parsed.hapticsEnabled === 'boolean') patch.hapticsEnabled = parsed.hapticsEnabled;
        if (parsed.pushNotifications) patch.pushNotifications = parsed.pushNotifications;
        if (parsed.serverUrl) {
          patch.serverUrl = resolveHydratedCloudServerUrl(
            parsed.serverUrl,
            this.defaultServerUrl
          );
          this.cloudApi.setServerUrl(patch.serverUrl);
        }
        if (parsed.directCredentials) patch.directCredentials = parsed.directCredentials;
        if (Array.isArray(parsed.directModels) && parsed.directModels.length > 0) {
          patch.directModels = parsed.directModels;
        }
        if (Array.isArray(parsed.standaloneSessions) && parsed.standaloneSessions.length > 0) {
          patch.standaloneSessions = parsed.standaloneSessions;
          patch.activeStandaloneSessionId =
            parsed.activeStandaloneSessionId ?? parsed.standaloneSessions[0]!.sessionId;
        }
        if (Array.isArray(parsed.lanHosts)) {
          patch.lanHosts = parsed.lanHosts;
        }
        if (Array.isArray(parsed.globalSkills)) patch.globalSkills = parsed.globalSkills;
        if (typeof parsed.globalMemory === 'string') patch.globalMemory = parsed.globalMemory;
        if (typeof parsed.globalMemoryUpdatedAt === 'number') {
          patch.globalMemoryUpdatedAt = parsed.globalMemoryUpdatedAt;
        }
        if (parsed.draftsByTargetKey) patch.draftsByTargetKey = parsed.draftsByTargetKey;
        if (parsed.domainRevisions) patch.domainRevisions = parsed.domainRevisions;
        if (typeof parsed.clockOffsetMs === 'number' && Number.isFinite(parsed.clockOffsetMs)) {
          patch.clockOffsetMs = parsed.clockOffsetMs;
        }
        if (typeof parsed.syncCursorSeq === 'number' && Number.isFinite(parsed.syncCursorSeq)) {
          patch.syncCursorSeq = parsed.syncCursorSeq;
        }
        if (parsed.itemTimestamps && typeof parsed.itemTimestamps === 'object') {
          patch.itemTimestamps = parsed.itemTimestamps;
        }
        if (parsed.kdfSaltBase64) patch.kdfSaltBase64 = parsed.kdfSaltBase64;
        if (parsed.keyFingerprint) patch.keyFingerprint = parsed.keyFingerprint;
        if (parsed.lastSyncedAt) patch.lastSyncedAt = parsed.lastSyncedAt;

        if (Array.isArray(parsed.outboxItems)) {
          for (const item of parsed.outboxItems) {
            if (item?.itemKind && item?.itemKey) {
              this.outboxItems.set(`${item.itemKind}:${item.itemKey}`, item);
            }
          }
        }
        if (Array.isArray(parsed.outboxEvents)) {
          for (const ev of parsed.outboxEvents) {
            if (ev?.eventId && ev?.conversationId) {
              this.outboxEvents.push(ev);
            }
          }
        }
      }

      if (rawAuth) {
        const session = JSON.parse(rawAuth) as CloudAuthSession;
        if (session?.accessToken && session?.user?.userId) {
          const upgradedSessionServerUrl = resolveHydratedCloudServerUrl(
            session.serverUrl || patch.serverUrl || this.snapshot.serverUrl,
            this.defaultServerUrl
          );
          patch.authSession = {
            ...session,
            serverUrl: upgradedSessionServerUrl
          };
          patch.serverUrl = upgradedSessionServerUrl;
          this.cloudApi.setServerUrl(upgradedSessionServerUrl);
        }
      }

      if (patch.lanHosts) {
        patch.hostDevices = this.buildCombinedHostDevices(this.cloudRelayDevices, patch.lanHosts);
      }

      if (Object.keys(patch).length > 0) {
        this.updateSnapshot(patch, false);
      }

      if (this.snapshot.authSession) {
        this.relayClient.connect(this.snapshot.serverUrl, this.snapshot.authSession.accessToken);
      }
    } catch {
      // Keep clean default state if persisted JSON is unreadable.
    }
  }

  private async persistToStorage(): Promise<void> {
    try {
      const serializable = {
        onboardingDismissed: this.snapshot.onboardingDismissed,
        themePreference: this.snapshot.themePreference,
        themeTint: this.snapshot.themeTint,
        fontScalePreset: this.snapshot.fontScalePreset,
        compactMode: this.snapshot.compactMode,
        localePreference: this.snapshot.localePreference,
        hapticsEnabled: this.snapshot.hapticsEnabled,
        pushNotifications: this.snapshot.pushNotifications,
        serverUrl: this.snapshot.serverUrl,
        directCredentials: this.snapshot.directCredentials,
        directModels: this.snapshot.directModels,
        standaloneSessions: this.snapshot.standaloneSessions,
        activeStandaloneSessionId: this.snapshot.activeStandaloneSessionId,
        lanHosts: this.snapshot.lanHosts,
        globalSkills: this.snapshot.globalSkills,
        globalMemory: this.snapshot.globalMemory,
        globalMemoryUpdatedAt: this.snapshot.globalMemoryUpdatedAt,
        draftsByTargetKey: this.snapshot.draftsByTargetKey,
        domainRevisions: this.snapshot.domainRevisions,
        clockOffsetMs: this.snapshot.clockOffsetMs,
        syncCursorSeq: this.snapshot.syncCursorSeq,
        itemTimestamps: this.snapshot.itemTimestamps,
        outboxItems: Array.from(this.outboxItems.values()),
        outboxEvents: this.outboxEvents,
        kdfSaltBase64: this.snapshot.kdfSaltBase64,
        keyFingerprint: this.snapshot.keyFingerprint,
        lastSyncedAt: this.snapshot.lastSyncedAt
      };
      await this.storage.setItem(STORAGE_STATE_KEY, JSON.stringify(serializable));
      if (this.snapshot.authSession) {
        await this.storage.setItem(STORAGE_AUTH_KEY, JSON.stringify(this.snapshot.authSession));
      } else {
        await this.storage.removeItem(STORAGE_AUTH_KEY);
      }
    } catch {
      // Best-effort storage write.
    }
  }

  // ---------------------------------------------------------------------------
  // NTP Clock Calibration & Per-Item LWW Outbox Helpers
  // ---------------------------------------------------------------------------

  calibratedNowMs(): number {
    return Math.round(this.nowFn() + this.snapshot.clockOffsetMs);
  }

  private applyServerTimeSample(serverTimeMs: number, midpointLocalMs?: number): void {
    if (!Number.isFinite(serverTimeMs) || serverTimeMs <= 0) {
      return;
    }
    const localRef = midpointLocalMs ?? this.nowFn();
    const nextOffset = Math.round(serverTimeMs - localRef);
    if (nextOffset !== this.snapshot.clockOffsetMs) {
      this.updateSnapshot({ clockOffsetMs: nextOffset }, false);
    }
  }

  async calibrateClockWithServer(): Promise<{
    serverTimeMs: number;
    clockOffsetMs: number;
    rttMs: number;
  }> {
    const sample = await this.cloudApi.getServerTime(this.nowFn);
    const clockOffsetMs = Math.round(sample.serverTimeMs - sample.midpointLocalMs);
    this.updateSnapshot({ clockOffsetMs });
    this.recordLog(
      'sync',
      'info',
      `Calibrated server clock offset (${clockOffsetMs}ms, RTT ${sample.rttMs}ms)`
    );
    return {
      serverTimeMs: sample.serverTimeMs,
      clockOffsetMs,
      rttMs: sample.rttMs
    };
  }

  private recordLocalLwwAndEnqueue(params: {
    itemKind: CloudSyncItemKind;
    itemKey: string;
    payload: unknown;
    deleted?: boolean;
    calibratedTsMs?: number;
  }): LwwItemTimestampEntry {
    const ts = params.calibratedTsMs ?? this.calibratedNowMs();
    const deviceId = this.snapshot.deviceId;
    const compositeKey = `${params.itemKind}:${params.itemKey}`;
    const entry: LwwItemTimestampEntry = { ts, deviceId };

    this.outboxItems.set(compositeKey, {
      itemKind: params.itemKind,
      itemKey: params.itemKey,
      calibratedTsMs: ts,
      deviceId,
      ...(params.deleted ? { deleted: true } : {}),
      payload: params.payload
    });

    this.snapshot = {
      ...this.snapshot,
      itemTimestamps: {
        ...this.snapshot.itemTimestamps,
        [compositeKey]: entry
      },
      pendingOutboxCount: this.computeOutboxCount()
    };

    if (this.snapshot.authSession && this.e2eePassphrase) {
      void this.pushOutboxDeltas().catch(() => undefined);
    }

    return entry;
  }

  private enqueueConversationEvent(params: {
    eventId: string;
    conversationId: string;
    eventType: CloudSyncConversationEventType;
    payload: unknown;
    calibratedTsMs?: number;
  }): void {
    if (this.seenSyncEventIds.has(params.eventId)) {
      return;
    }
    this.seenSyncEventIds.add(params.eventId);
    const ts = params.calibratedTsMs ?? this.calibratedNowMs();
    this.outboxEvents.push({
      eventId: params.eventId,
      conversationId: params.conversationId,
      eventType: params.eventType,
      calibratedTsMs: ts,
      deviceId: this.snapshot.deviceId,
      payload: params.payload
    });
    this.snapshot = {
      ...this.snapshot,
      pendingOutboxCount: this.computeOutboxCount()
    };

    if (this.snapshot.authSession && this.e2eePassphrase) {
      void this.pushOutboxDeltas().catch(() => undefined);
    }
  }

  private buildConversationMetaPayload(
    session: StandaloneMobileSession,
    updatedAtMs: number
  ): SyncedConversationMetaPayload {
    const modelSpec = this.snapshot.directModels.find((m) => m.modelId === session.modelId);
    return {
      conversationId: session.sessionId,
      title: session.title,
      ...(modelSpec ? { providerId: modelSpec.slotId } : {}),
      modelId: session.modelId,
      reasoningEffort: session.reasoningEffort,
      createdAtMs: session.createdAt,
      updatedAtMs,
      ...(session.archivedAt !== undefined ? { archived: true } : {})
    };
  }

  // ---------------------------------------------------------------------------
  // Preferences & Server URL
  // ---------------------------------------------------------------------------

  setPreferences(patch: {
    themePreference?: 'system' | 'dark' | 'light';
    themeTint?: ThemeTint;
    fontScalePreset?: FontScalePreset;
    compactMode?: boolean;
    localePreference?: 'system' | 'zh-CN' | 'en';
    hapticsEnabled?: boolean;
    pushNotifications?: Partial<MobileNotificationPreferences>;
  }): void {
    const ts = this.calibratedNowMs();
    const nextPush = patch.pushNotifications
      ? {
          ...this.snapshot.pushNotifications,
          ...patch.pushNotifications
        }
      : undefined;

    if (patch.themePreference !== undefined) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'preference',
        itemKey: 'themePreference',
        payload: { key: 'themePreference', value: patch.themePreference, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
        calibratedTsMs: ts
      });
    }
    if (patch.themeTint !== undefined) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'preference',
        itemKey: 'themeTint',
        payload: { key: 'themeTint', value: patch.themeTint, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
        calibratedTsMs: ts
      });
    }
    if (patch.fontScalePreset !== undefined) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'preference',
        itemKey: 'fontScalePreset',
        payload: { key: 'fontScalePreset', value: patch.fontScalePreset, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
        calibratedTsMs: ts
      });
    }
    if (typeof patch.compactMode === 'boolean') {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'preference',
        itemKey: 'compactMode',
        payload: { key: 'compactMode', value: patch.compactMode, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
        calibratedTsMs: ts
      });
    }
    if (patch.localePreference !== undefined) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'preference',
        itemKey: 'localePreference',
        payload: { key: 'localePreference', value: patch.localePreference, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
        calibratedTsMs: ts
      });
    }
    if (typeof patch.hapticsEnabled === 'boolean') {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'preference',
        itemKey: 'hapticsEnabled',
        payload: { key: 'hapticsEnabled', value: patch.hapticsEnabled, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
        calibratedTsMs: ts
      });
    }
    if (nextPush) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'preference',
        itemKey: 'pushNotifications',
        payload: { key: 'pushNotifications', value: nextPush, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
        calibratedTsMs: ts
      });
    }

    this.updateSnapshot({
      ...(patch.themePreference ? { themePreference: patch.themePreference } : {}),
      ...(patch.themeTint ? { themeTint: patch.themeTint } : {}),
      ...(patch.fontScalePreset ? { fontScalePreset: patch.fontScalePreset } : {}),
      ...(typeof patch.compactMode === 'boolean' ? { compactMode: patch.compactMode } : {}),
      ...(patch.localePreference ? { localePreference: patch.localePreference } : {}),
      ...(typeof patch.hapticsEnabled === 'boolean'
        ? { hapticsEnabled: patch.hapticsEnabled }
        : {}),
      ...(nextPush ? { pushNotifications: nextPush } : {})
    });
  }

  setServerUrl(serverUrl: string): void {
    const normalized = normalizeCloudServerUrl(serverUrl);
    this.cloudApi.setServerUrl(normalized);
    this.updateSnapshot({ serverUrl: normalized });
  }

  // ---------------------------------------------------------------------------
  // Active Target & Offline Draft Protection
  // ---------------------------------------------------------------------------

  getActiveTargetKey(): string {
    if (this.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) {
      return `${POCKET_DIRECT_NODE_ID}:${this.snapshot.activeStandaloneSessionId}`;
    }
    const hostCache = this.snapshot.hostWorkspaces[this.snapshot.selectedNodeId];
    const projId = hostCache?.selectedProjectId ?? 'default';
    const agentId = hostCache?.selectedAgentId ?? 'default';
    return `host:${this.snapshot.selectedNodeId}:${projId}:${agentId}`;
  }

  getActiveDraft(): string {
    return this.snapshot.draftsByTargetKey[this.getActiveTargetKey()] ?? '';
  }

  setDraftForActiveTarget(draftText: string): void {
    const key = this.getActiveTargetKey();
    const nextDrafts = { ...this.snapshot.draftsByTargetKey };
    if (draftText.length === 0) {
      delete nextDrafts[key];
    } else {
      nextDrafts[key] = draftText;
    }
    this.updateSnapshot({ draftsByTargetKey: nextDrafts });
  }

  private clearUnreadForTargetKey(targetKey: string): Record<string, number> {
    if (!this.snapshot.unreadCountByTarget[targetKey]) {
      return this.snapshot.unreadCountByTarget;
    }
    const next = { ...this.snapshot.unreadCountByTarget };
    delete next[targetKey];
    return next;
  }

  // ---------------------------------------------------------------------------
  // Dual-Mode + LAN Zero-Account Node Selection & Unified Host RPC Routing
  // ---------------------------------------------------------------------------

  isLanNode(deviceId: string): boolean {
    return this.snapshot.lanHosts.some((h) => h.deviceId === deviceId);
  }

  private getLanEndpoint(deviceId: string): LanEndpointTarget | null {
    const lan = this.snapshot.lanHosts.find((h) => h.deviceId === deviceId);
    if (!lan) {
      return null;
    }
    return {
      host: lan.host,
      port: lan.port,
      token: lan.token
    };
  }

  private buildCombinedHostDevices(
    cloudDevices: readonly CloudDeviceSummary[],
    lanHosts: readonly LanHostRecord[]
  ): HostNodeSummary[] {
    const byId = new Map<string, HostNodeSummary>();

    for (const host of cloudDevices) {
      if (host.deviceId === this.snapshot.deviceId || !host.isHostNode) {
        continue;
      }
      byId.set(host.deviceId, {
        ...host,
        transport: 'cloud'
      });
    }

    for (const lan of lanHosts) {
      byId.set(lan.deviceId, {
        deviceId: lan.deviceId,
        name: lan.name,
        platform: lan.platform,
        isHostNode: true,
        online: lan.online,
        lastSeenAt: lan.lastSeenAt,
        activeRunCount: lan.activeRunCount,
        engines: lan.engines,
        transport: 'lan',
        ...(lan.latencyMs !== undefined ? { latencyMs: lan.latencyMs } : {})
      });
    }

    return Array.from(byId.values()).sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.online && b.online && a.transport !== b.transport) {
        return a.transport === 'lan' ? -1 : 1;
      }
      return b.lastSeenAt - a.lastSeenAt;
    });
  }

  private handlePresenceUpdate(devices: CloudDeviceSummary[]): void {
    this.cloudRelayDevices = devices;
    const sortedAccountDevices = sortDevicesOnlineFirst(devices);
    const combinedHosts = this.buildCombinedHostDevices(devices, this.snapshot.lanHosts);

    const nextWorkspaces = { ...this.snapshot.hostWorkspaces };
    for (const host of combinedHosts) {
      if (!nextWorkspaces[host.deviceId]) {
        nextWorkspaces[host.deviceId] = createEmptyHostCache(host.deviceId);
      }
    }

    this.updateSnapshot({
      accountDevices: sortedAccountDevices,
      hostDevices: combinedHosts,
      hostWorkspaces: nextWorkspaces
    });
  }

  async connectLanHost(input: {
    host: string;
    port: number;
    token: string;
    name?: string;
    deviceId?: string;
    selectImmediately?: boolean;
  }): Promise<LanHostRecord> {
    try {
      const { record, projects } = await this.lanClient.probeHost(input);
      const filtered = this.snapshot.lanHosts.filter((h) => h.deviceId !== record.deviceId);
      const nextLanHosts = [record, ...filtered];
      const nextHostDevices = this.buildCombinedHostDevices(
        this.cloudRelayDevices,
        nextLanHosts
      );
      const existingCache =
        this.snapshot.hostWorkspaces[record.deviceId] ?? createEmptyHostCache(record.deviceId);

      this.recordLog(
        'lan',
        'info',
        `Connected LAN host ${record.name} (${record.host}:${record.port}, ${record.latencyMs ?? 0}ms)`
      );

      this.updateSnapshot({
        onboardingDismissed: true,
        lanHosts: nextLanHosts,
        hostDevices: nextHostDevices,
        hostWorkspaces: {
          ...this.snapshot.hostWorkspaces,
          [record.deviceId]: {
            ...existingCache,
            projects: projects.length > 0 ? projects : existingCache.projects
          }
        },
        lastUiError: undefined,
        lastBannerError: undefined
      });

      if (input.selectImmediately !== false) {
        await this.selectNode(record.deviceId);
      }
      return record;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_LAN_UNREACHABLE');
      this.recordLog(
        'lan',
        'error',
        `Failed connecting LAN host ${input.host}:${input.port}`,
        err instanceof Error ? err.message : String(err)
      );
      const hostLabel = input.name?.trim() || `${input.host}:${input.port}`;
      this.raiseUiError(code, {
        host: hostLabel,
        deviceName: hostLabel,
        address: `${input.host}:${input.port}`
      });
      throw err;
    }
  }

  async reconnectLanHost(deviceId: string): Promise<LanHostRecord> {
    const existing = this.snapshot.lanHosts.find((h) => h.deviceId === deviceId);
    if (!existing) {
      this.raiseUiError('ERR_LAN_UNREACHABLE', this.buildHostErrorParams(deviceId));
      throw new Error(`Unknown LAN host: ${deviceId}`);
    }
    return this.connectLanHost({
      host: existing.host,
      port: existing.port,
      token: existing.token,
      name: existing.name,
      deviceId: existing.deviceId,
      selectImmediately: this.snapshot.selectedNodeId === deviceId
    });
  }

  removeLanHost(deviceId: string): void {
    this.closeLanSubscriptionsForDevice(deviceId);
    const nextLanHosts = this.snapshot.lanHosts.filter((h) => h.deviceId !== deviceId);
    const nextHostDevices = this.buildCombinedHostDevices(
      this.cloudRelayDevices,
      nextLanHosts
    );
    const nextSelected =
      this.snapshot.selectedNodeId === deviceId
        ? POCKET_DIRECT_NODE_ID
        : this.snapshot.selectedNodeId;

    this.updateSnapshot({
      lanHosts: nextLanHosts,
      hostDevices: nextHostDevices,
      selectedNodeId: nextSelected
    });
  }

  private closeLanSubscriptionsForDevice(deviceId: string): void {
    for (const [key, sub] of this.lanSubscriptions.entries()) {
      if (key.startsWith(`${deviceId}:`)) {
        sub.close();
        this.lanSubscriptions.delete(key);
      }
    }
  }

  private isHostReachable(deviceId: string): boolean {
    const lan = this.snapshot.lanHosts.find((h) => h.deviceId === deviceId);
    if (lan) {
      return lan.online;
    }
    const hostSummary = this.snapshot.hostDevices.find((d) => d.deviceId === deviceId);
    return this.snapshot.relayState === 'connected' && (!hostSummary || hostSummary.online);
  }

  private async hostListProjects(deviceId: string): Promise<ProjectWorkspace[]> {
    const lan = this.getLanEndpoint(deviceId);
    return lan ? this.lanClient.listProjects(lan) : this.relayClient.listProjects(deviceId);
  }

  private async hostListAgents(
    deviceId: string,
    projectId: string
  ): Promise<AgentInstanceSummary[]> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.listAgents(lan, projectId)
      : this.relayClient.listAgents(deviceId, projectId);
  }

  async listHostAcpAgents(deviceId: string): Promise<AcpAgentDescriptor[]> {
    const lan = this.getLanEndpoint(deviceId);
    return lan ? this.lanClient.listAcpAgents(lan) : this.relayClient.listAcpAgents(deviceId);
  }

  private async hostCreateAgent(
    deviceId: string,
    params: AgentCreateRpcParams
  ): Promise<AgentInstanceSummary> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.createAgent(lan, params)
      : this.relayClient.createAgent(deviceId, params);
  }

  private async hostGetSessionHistory(
    deviceId: string,
    params: SessionGetHistoryRpcParams
  ): Promise<SessionGetHistoryRpcResult> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.getSessionHistory(lan, params)
      : this.relayClient.getSessionHistory(deviceId, params);
  }

  private async hostSendPrompt(
    deviceId: string,
    params: SessionSendRpcParams
  ): Promise<SessionSendRpcResult> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.sendPrompt(lan, params)
      : this.relayClient.sendPrompt(deviceId, params);
  }

  private async hostAbortSession(
    deviceId: string,
    params: SessionAbortRpcParams
  ): Promise<SessionAbortRpcResult> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.abortSession(lan, params)
      : this.relayClient.abortSession(deviceId, params);
  }

  private async hostApproveTool(
    deviceId: string,
    params: SessionApproveToolRpcParams
  ): Promise<SessionApproveToolRpcResult> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.approveTool(lan, params)
      : this.relayClient.approveTool(deviceId, params);
  }

  private async hostAnswerChoice(
    deviceId: string,
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.answerChoice(lan, params)
      : this.relayClient.answerChoice(deviceId, params);
  }

  private async hostGetSwarmSession(
    deviceId: string,
    params: { projectId: string; agentId: string }
  ): Promise<SwarmSessionSnapshot | null> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.getSwarmSession(lan, params)
      : this.relayClient.getSwarmSession(deviceId, params);
  }

  async stopAllSwarmOnHost(
    deviceId?: string,
    params?: { projectId?: string; coordinatorAgentId?: string }
  ): Promise<SwarmSessionSnapshot | null> {
    const targetDevice = deviceId ?? this.snapshot.selectedNodeId;
    const cache = this.snapshot.hostWorkspaces[targetDevice];
    const projectId = params?.projectId ?? cache?.selectedProjectId;
    const coordinatorAgentId = params?.coordinatorAgentId ?? cache?.selectedAgentId;
    if (!projectId || !coordinatorAgentId) {
      return null;
    }
    const lan = this.getLanEndpoint(targetDevice);
    const swarm = lan
      ? await this.lanClient.stopAllSwarm(lan, { projectId, coordinatorAgentId })
      : await this.relayClient.stopAllSwarm(targetDevice, { projectId, coordinatorAgentId });

    const latestCache = this.snapshot.hostWorkspaces[targetDevice];
    if (latestCache) {
      this.updateSnapshot({
        hostWorkspaces: {
          ...this.snapshot.hostWorkspaces,
          [targetDevice]: {
            ...latestCache,
            activeSwarmByAgent: {
              ...latestCache.activeSwarmByAgent,
              [coordinatorAgentId]: swarm
            }
          }
        }
      });
    }
    return swarm;
  }

  async getHostWorkspaceGitDiff(
    deviceId?: string,
    params?: { projectId?: string; agentId?: string }
  ): Promise<WorkspaceGitDiffRpcResult> {
    const targetDevice = deviceId ?? this.snapshot.selectedNodeId;
    const cache = this.snapshot.hostWorkspaces[targetDevice];
    const projectId = params?.projectId ?? cache?.selectedProjectId;
    if (!projectId) {
      throw new Error('No active project selected on host');
    }
    const agentId = params?.agentId ?? cache?.selectedAgentId;
    const lan = this.getLanEndpoint(targetDevice);
    return lan
      ? this.lanClient.getWorkspaceGitDiff(lan, { projectId, ...(agentId ? { agentId } : {}) })
      : this.relayClient.getWorkspaceGitDiff(targetDevice, {
          projectId,
          ...(agentId ? { agentId } : {})
        });
  }

  private async hostCallGenericRpc<TResult = unknown>(
    deviceId: string,
    method: string,
    params?: unknown
  ): Promise<TResult> {
    const lan = this.getLanEndpoint(deviceId);
    return lan
      ? this.lanClient.callRpc<TResult>(lan, method, params)
      : this.relayClient.callRpc<TResult>(deviceId, method, params);
  }

  async selectNode(nodeId: string): Promise<void> {
    if (nodeId === POCKET_DIRECT_NODE_ID) {
      const targetKey = `${POCKET_DIRECT_NODE_ID}:${this.snapshot.activeStandaloneSessionId}`;
      this.updateSnapshot({
        selectedNodeId: POCKET_DIRECT_NODE_ID,
        unreadCountByTarget: this.clearUnreadForTargetKey(targetKey)
      });
      return;
    }

    const existingCache =
      this.snapshot.hostWorkspaces[nodeId] ?? createEmptyHostCache(nodeId);
    this.updateSnapshot({
      selectedNodeId: nodeId,
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [nodeId]: existingCache
      }
    });

    if (this.isHostReachable(nodeId)) {
      await this.refreshHostWorkspace(nodeId);
    }
  }

  async refreshHostWorkspace(deviceId: string): Promise<void> {
    try {
      const projects = await this.hostListProjects(deviceId);
      const currentCache =
        this.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
      const selectedProjectId =
        currentCache.selectedProjectId &&
        projects.some((p) => p.projectId === currentCache.selectedProjectId)
          ? currentCache.selectedProjectId
          : projects[0]?.projectId;

      const agentsByProject = { ...currentCache.agentsByProject };
      let selectedAgentId = currentCache.selectedAgentId;

      if (selectedProjectId) {
        const agents = await this.hostListAgents(deviceId, selectedProjectId);
        agentsByProject[selectedProjectId] = agents;
        const activeAgents = agents.filter((a) => !a.archivedAt);
        if (
          !selectedAgentId ||
          !activeAgents.some((a) => a.agentId === selectedAgentId)
        ) {
          selectedAgentId = activeAgents[0]?.agentId ?? agents[0]?.agentId;
        }
      }

      this.updateSnapshot({
        hostWorkspaces: {
          ...this.snapshot.hostWorkspaces,
          [deviceId]: {
            ...currentCache,
            projects,
            agentsByProject,
            selectedProjectId,
            selectedAgentId
          }
        }
      });

      if (selectedProjectId && selectedAgentId) {
        await this.selectRemoteAgent(deviceId, selectedProjectId, selectedAgentId);
      }
    } catch (err) {
      const code = this.classifyErrorCode(
        err,
        this.isLanNode(deviceId) ? 'ERR_LAN_UNREACHABLE' : 'ERR_RPC_FAILED'
      );
      this.raiseUiError(code, this.buildHostErrorParams(deviceId));
    }
  }

  async selectRemoteAgent(
    deviceId: string,
    projectId: string,
    agentId: string
  ): Promise<void> {
    const currentCache =
      this.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
    const targetKey = `host:${deviceId}:${projectId}:${agentId}`;

    this.updateSnapshot({
      selectedNodeId: deviceId,
      unreadCountByTarget: this.clearUnreadForTargetKey(targetKey),
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [deviceId]: {
          ...currentCache,
          selectedProjectId: projectId,
          selectedAgentId: agentId
        }
      }
    });

    if (!this.isHostReachable(deviceId)) {
      return;
    }

    try {
      const history = await this.hostGetSessionHistory(deviceId, {
        projectId,
        agentId,
        limit: 120
      });

      const pendingApprovals: PendingToolApproval[] = (history.pendingApprovals ?? []).map(
        (pa) => ({
          ...pa,
          scopedKey: buildInteractionScopedKey(pa.projectId, pa.agentId, pa.runId, pa.callId),
          status: 'pending'
        })
      );

      const artifacts: MobileArtifactItem[] = [];
      const diffs: MobileDiffEntry[] = [];
      for (const msg of history.messages ?? []) {
        if (msg.role === 'assistant' && msg.text) {
          artifacts.push(...extractArtifactsFromMarkdown(msg.text, msg.id, msg.createdAt));
        }
        for (const step of msg.toolSteps ?? []) {
          if (step.diffPreview && step.filePath) {
            const counts = summarizeDiffCounts(step.diffPreview);
            diffs.push({
              id: `diff-${step.callId}`,
              projectId,
              agentId,
              filePath: step.filePath,
              toolName: step.toolName,
              additions: counts.additions,
              deletions: counts.deletions,
              diffPreview: step.diffPreview,
              updatedAt: step.finishedAt ?? msg.createdAt
            });
          }
        }
      }

      const latestCache =
        this.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
      this.updateSnapshot({
        hostWorkspaces: {
          ...this.snapshot.hostWorkspaces,
          [deviceId]: {
            ...latestCache,
            selectedProjectId: projectId,
            selectedAgentId: agentId,
            messagesByAgent: {
              ...latestCache.messagesByAgent,
              [agentId]: (history.messages ?? []).map((m) => ({ ...m }))
            },
            pendingApprovalsByAgent: {
              ...latestCache.pendingApprovalsByAgent,
              [agentId]: pendingApprovals
            },
            pendingChoicesByAgent: {
              ...latestCache.pendingChoicesByAgent,
              [agentId]: [...(history.pendingChoices ?? [])]
            },
            activePlanByAgent: {
              ...latestCache.activePlanByAgent,
              [agentId]: history.activePlan
            },
            artifactsByAgent: {
              ...latestCache.artifactsByAgent,
              [agentId]: artifacts
            },
            diffsByAgent: {
              ...latestCache.diffsByAgent,
              [agentId]: diffs
            }
          }
        }
      });

      const lanEndpoint = this.getLanEndpoint(deviceId);
      if (lanEndpoint) {
        const subKey = `${deviceId}:${projectId}`;
        if (!this.lanSubscriptions.has(subKey)) {
          this.closeLanSubscriptionsForDevice(deviceId);
          const sub = this.lanClient.subscribeProjectEvents(
            lanEndpoint,
            {
              projectId,
              lastSeenSeq: history.latestSeq ?? 0,
              clientId: this.snapshot.deviceId
            },
            (envelope) => {
              this.ingestRemoteEvent(deviceId, envelope);
            }
          );
          this.lanSubscriptions.set(subKey, sub);
        }
      }

      void this.hostGetSwarmSession(deviceId, { projectId, agentId })
        .then((swarm) => {
          const c = this.snapshot.hostWorkspaces[deviceId];
          if (!c) return;
          this.updateSnapshot({
            hostWorkspaces: {
              ...this.snapshot.hostWorkspaces,
              [deviceId]: {
                ...c,
                activeSwarmByAgent: {
                  ...c.activeSwarmByAgent,
                  [agentId]: swarm
                }
              }
            }
          });
        })
        .catch(() => undefined);
    } catch (err) {
      const code = this.classifyErrorCode(
        err,
        this.isLanNode(deviceId) ? 'ERR_LAN_UNREACHABLE' : 'ERR_RPC_FAILED'
      );
      this.raiseUiError(code, this.buildHostErrorParams(deviceId));
    }
  }

  async createRemoteAgentOnHost(
    deviceId: string,
    params: AgentCreateRpcParams
  ): Promise<AgentInstanceSummary> {
    const created = await this.hostCreateAgent(deviceId, params);
    const cache = this.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
    const existingList = cache.agentsByProject[params.projectId] ?? [];
    this.updateSnapshot({
      selectedNodeId: deviceId,
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [deviceId]: {
          ...cache,
          selectedProjectId: params.projectId,
          selectedAgentId: created.agentId,
          agentsByProject: {
            ...cache.agentsByProject,
            [params.projectId]: [created, ...existingList]
          }
        }
      }
    });
    return created;
  }

  // ---------------------------------------------------------------------------
  // General Chat / Pocket Direct Configuration, Model Discovery & Skills/Memory
  // ---------------------------------------------------------------------------

  setDirectCredential(slotId: DirectVendorSlotId, apiKey: string, baseUrl?: string): void {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) {
      this.clearDirectCredential(slotId);
      return;
    }
    const provider: ProviderFamily =
      slotId === 'anthropic'
        ? 'anthropic'
        : slotId === 'gemini'
          ? 'gemini'
          : 'openai-compat';
    const dialect: ProviderDialect =
      slotId === 'anthropic'
        ? 'anthropic-messages'
        : slotId === 'gemini'
          ? 'gemini-native'
          : slotId === 'deepseek'
            ? 'deepseek-reasoning'
            : 'openai-standard';

    const ts = this.calibratedNowMs();
    const credential: MobileDirectCredential = {
      slotId,
      provider,
      dialect,
      apiKey: trimmedKey,
      baseUrl: baseUrl?.trim() || DEFAULT_VENDOR_BASE_URLS[slotId],
      updatedAt: ts
    };

    this.recordLocalLwwAndEnqueue({
      itemKind: 'provider',
      itemKey: slotId,
      payload: credential satisfies SyncedProviderItemPayload,
      calibratedTsMs: ts
    });

    this.updateSnapshot({
      onboardingDismissed: true,
      directCredentials: {
        ...this.snapshot.directCredentials,
        [slotId]: credential
      },
      lastUiError: undefined,
      lastBannerError: undefined
    });
  }

  clearDirectCredential(slotId: DirectVendorSlotId): void {
    const ts = this.calibratedNowMs();
    const next = { ...this.snapshot.directCredentials };
    delete next[slotId];

    this.recordLocalLwwAndEnqueue({
      itemKind: 'provider',
      itemKey: slotId,
      deleted: true,
      payload: { slotId, deleted: true, updatedAt: ts },
      calibratedTsMs: ts
    });

    this.updateSnapshot({ directCredentials: next });
  }

  upsertDirectModel(params: {
    modelId: string;
    slotId: DirectVendorSlotId;
    displayName?: string;
    baseUrl?: string;
    enabled?: boolean;
  }): MobileDirectModelSpec {
    const baseSpec = inferDirectModelSpec(params);
    const spec: MobileDirectModelSpec = {
      ...baseSpec,
      enabled: params.enabled ?? baseSpec.enabled
    };
    const ts = this.calibratedNowMs();
    this.recordLocalLwwAndEnqueue({
      itemKind: 'model',
      itemKey: spec.modelId,
      payload: spec,
      calibratedTsMs: ts
    });

    const filtered = this.snapshot.directModels.filter((m) => m.modelId !== spec.modelId);
    this.updateSnapshot({
      directModels: [spec, ...filtered]
    });
    return spec;
  }

  toggleDirectModelEnabled(modelId: string, enabled: boolean): void {
    const existing = this.snapshot.directModels.find((m) => m.modelId === modelId);
    if (!existing) {
      return;
    }
    const updated: MobileDirectModelSpec = {
      ...existing,
      enabled
    };
    const ts = this.calibratedNowMs();
    this.recordLocalLwwAndEnqueue({
      itemKind: 'model',
      itemKey: modelId,
      payload: updated,
      calibratedTsMs: ts
    });

    this.updateSnapshot({
      directModels: this.snapshot.directModels.map((m) =>
        m.modelId === modelId ? updated : m
      )
    });
  }

  async fetchModelsForProvider(slotId: DirectVendorSlotId): Promise<MobileDirectModelSpec[]> {
    const credential = this.snapshot.directCredentials[slotId];
    if (!credential || !credential.apiKey.trim()) {
      this.raiseUiError('ERR_MISSING_API_KEY', { provider: slotId });
      throw new Error(`API key not configured for ${slotId}`);
    }

    try {
      const fetched = await this.directClient.fetchModels(credential);
      const existingById = new Map<string, MobileDirectModelSpec>();
      for (const m of this.snapshot.directModels) {
        existingById.set(m.modelId, m);
      }

      const ts = this.calibratedNowMs();
      for (const spec of fetched) {
        const prior = existingById.get(spec.modelId);
        const merged: MobileDirectModelSpec = prior
          ? { ...spec, enabled: prior.enabled }
          : spec;
        existingById.set(spec.modelId, merged);
        this.recordLocalLwwAndEnqueue({
          itemKind: 'model',
          itemKey: merged.modelId,
          payload: merged,
          calibratedTsMs: ts
        });
      }

      this.recordLog(
        'provider',
        'info',
        `Fetched ${fetched.length} models for ${slotId}`
      );
      this.updateSnapshot({
        directModels: Array.from(existingById.values()),
        lastUiError: undefined,
        lastBannerError: undefined
      });
      return fetched;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_NETWORK');
      this.recordLog(
        'provider',
        'error',
        `Model fetch failed for ${slotId}`,
        err instanceof Error ? err.message : String(err)
      );
      this.raiseUiError(code, { provider: slotId });
      throw err;
    }
  }

  async testProviderConnection(
    slotId: DirectVendorSlotId
  ): Promise<{ ok: boolean; latencyMs: number; modelCount: number }> {
    const credential = this.snapshot.directCredentials[slotId];
    if (!credential || !credential.apiKey.trim()) {
      this.raiseUiError('ERR_MISSING_API_KEY', { provider: slotId });
      throw new Error(`API key not configured for ${slotId}`);
    }
    try {
      const res = await this.directClient.testConnectivity(credential, this.nowFn);
      this.recordLog(
        'provider',
        'info',
        `Connectivity OK for ${slotId} (${res.latencyMs}ms, ${res.modelCount} models)`
      );
      this.clearUiError();
      return res;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_NETWORK');
      this.recordLog(
        'provider',
        'error',
        `Connectivity check failed for ${slotId}`,
        err instanceof Error ? err.message : String(err)
      );
      this.raiseUiError(code, { provider: slotId });
      throw err;
    }
  }

  createStandaloneSession(options?: {
    title?: string;
    modelId?: string;
    reasoningEffort?: ReasoningEffortLevel;
  }): StandaloneMobileSession {
    const now = this.calibratedNowMs();
    const currentSession = this.getActiveStandaloneSession();
    const fallbackModel =
      options?.modelId ??
      currentSession?.modelId ??
      this.snapshot.directModels.find((m) => m.enabled)?.modelId ??
      this.snapshot.directModels[0]?.modelId ??
      'deepseek-reasoner';
    const session: StandaloneMobileSession = {
      sessionId: generateShortId('pocket'),
      title: options?.title?.trim() || 'New Conversation',
      modelId: fallbackModel,
      reasoningEffort: options?.reasoningEffort ?? currentSession?.reasoningEffort ?? 'medium',
      messages: [],
      artifacts: [],
      createdAt: now,
      updatedAt: now
    };
    this.updateSnapshot({
      selectedNodeId: POCKET_DIRECT_NODE_ID,
      standaloneSessions: [session, ...this.snapshot.standaloneSessions],
      activeStandaloneSessionId: session.sessionId
    });
    return session;
  }

  renameStandaloneSession(sessionId: string, rawTitle: string): void {
    const title = rawTitle.trim();
    if (!title) {
      return;
    }
    const target = this.snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
    if (!target) {
      return;
    }
    const ts = this.calibratedNowMs();
    const updated: StandaloneMobileSession = {
      ...target,
      title,
      updatedAt: ts
    };
    this.recordLocalLwwAndEnqueue({
      itemKind: 'conversation_meta',
      itemKey: sessionId,
      payload: this.buildConversationMetaPayload(updated, ts),
      calibratedTsMs: ts
    });
    this.updateStandaloneSession(sessionId, () => updated);
  }

  selectStandaloneSession(sessionId: string): void {
    if (!this.snapshot.standaloneSessions.some((s) => s.sessionId === sessionId)) {
      return;
    }
    const targetKey = `${POCKET_DIRECT_NODE_ID}:${sessionId}`;
    this.updateSnapshot({
      selectedNodeId: POCKET_DIRECT_NODE_ID,
      activeStandaloneSessionId: sessionId,
      unreadCountByTarget: this.clearUnreadForTargetKey(targetKey)
    });
  }

  deleteStandaloneSession(sessionId: string): void {
    const ts = this.calibratedNowMs();
    const existing = this.snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
    if (existing && existing.messages.length > 0) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'conversation_meta',
        itemKey: sessionId,
        deleted: true,
        payload: {
          conversationId: sessionId,
          title: existing.title,
          modelId: existing.modelId,
          createdAtMs: existing.createdAt,
          updatedAtMs: ts,
          archived: true
        } satisfies SyncedConversationMetaPayload,
        calibratedTsMs: ts
      });
      this.enqueueConversationEvent({
        eventId: generateShortId('evdel'),
        conversationId: sessionId,
        eventType: 'conversation.deleted',
        payload: {
          conversationId: sessionId,
          calibratedTsMs: ts,
          sourceDeviceId: this.snapshot.deviceId
        },
        calibratedTsMs: ts
      });
    }

    const nextRemoteGen = { ...this.snapshot.remoteGeneratingBySessionId };
    delete nextRemoteGen[sessionId];

    const remaining = this.snapshot.standaloneSessions.filter((s) => s.sessionId !== sessionId);
    if (remaining.length === 0) {
      const fresh = createInitialStandaloneSession(this.nowFn());
      this.updateSnapshot({
        standaloneSessions: [fresh],
        activeStandaloneSessionId: fresh.sessionId,
        remoteGeneratingBySessionId: nextRemoteGen
      });
      return;
    }
    const nextActive =
      this.snapshot.activeStandaloneSessionId === sessionId
        ? remaining[0]!.sessionId
        : this.snapshot.activeStandaloneSessionId;
    this.updateSnapshot({
      standaloneSessions: remaining,
      activeStandaloneSessionId: nextActive,
      remoteGeneratingBySessionId: nextRemoteGen
    });
  }

  getActiveStandaloneSession(): StandaloneMobileSession | undefined {
    return (
      this.snapshot.standaloneSessions.find(
        (s) => s.sessionId === this.snapshot.activeStandaloneSessionId
      ) ?? this.snapshot.standaloneSessions[0]
    );
  }

  isSessionGeneratingOnOtherDevice(sessionId?: string): boolean {
    const id = sessionId ?? this.snapshot.activeStandaloneSessionId;
    return Boolean(this.snapshot.remoteGeneratingBySessionId[id]);
  }

  setActiveDirectModel(modelId: string): void {
    const active = this.getActiveStandaloneSession();
    if (!active) return;
    const ts = this.calibratedNowMs();
    const updated: StandaloneMobileSession = {
      ...active,
      modelId,
      updatedAt: ts
    };
    if (updated.messages.length > 0) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'conversation_meta',
        itemKey: updated.sessionId,
        payload: this.buildConversationMetaPayload(updated, ts),
        calibratedTsMs: ts
      });
    }
    this.updateStandaloneSession(active.sessionId, () => updated);
  }

  setActiveReasoningEffort(effort: ReasoningEffortLevel): void {
    if (this.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) {
      const active = this.getActiveStandaloneSession();
      if (!active) return;
      this.updateStandaloneSession(active.sessionId, (s) => ({
        ...s,
        reasoningEffort: effort
      }));
      return;
    }
    const cache = this.snapshot.hostWorkspaces[this.snapshot.selectedNodeId];
    if (!cache?.selectedProjectId || !cache.selectedAgentId) return;
    const list = cache.agentsByProject[cache.selectedProjectId] ?? [];
    const updatedList = list.map((a) =>
      a.agentId === cache.selectedAgentId ? { ...a, reasoningEffort: effort } : a
    );
    this.updateSnapshot({
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [this.snapshot.selectedNodeId]: {
          ...cache,
          agentsByProject: {
            ...cache.agentsByProject,
            [cache.selectedProjectId]: updatedList
          }
        }
      }
    });
  }

  private updateStandaloneSession(
    sessionId: string,
    updater: (session: StandaloneMobileSession) => StandaloneMobileSession
  ): void {
    const nextSessions = this.snapshot.standaloneSessions.map((s) =>
      s.sessionId === sessionId ? updater(s) : s
    );
    this.updateSnapshot({ standaloneSessions: nextSessions });
  }

  upsertGlobalSkill(input: {
    id?: string;
    slug?: string;
    name: string;
    description?: string;
    enabled?: boolean;
    content: string;
  }): SyncedSkillEntry {
    const ts = this.calibratedNowMs();
    const slug =
      (input.slug ?? input.name)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || `skill-${ts}`;
    const id = input.id ?? `global:${slug}`;
    const entry: SyncedSkillEntry = {
      id,
      slug,
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      enabled: input.enabled ?? true,
      content: input.content,
      updatedAt: ts
    };
    this.recordLocalLwwAndEnqueue({
      itemKind: 'skill',
      itemKey: slug,
      payload: entry,
      calibratedTsMs: ts
    });
    const filtered = this.snapshot.globalSkills.filter((sk) => sk.slug !== slug && sk.id !== id);
    this.updateSnapshot({
      globalSkills: [entry, ...filtered]
    });
    return entry;
  }

  toggleGlobalSkill(idOrSlug: string, enabled: boolean): void {
    const ts = this.calibratedNowMs();
    let updatedSkill: SyncedSkillEntry | undefined;
    const nextSkills = this.snapshot.globalSkills.map((sk) => {
      if (sk.id === idOrSlug || sk.slug === idOrSlug) {
        updatedSkill = { ...sk, enabled, updatedAt: ts };
        return updatedSkill;
      }
      return sk;
    });
    if (updatedSkill) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'skill',
        itemKey: updatedSkill.slug,
        payload: updatedSkill,
        calibratedTsMs: ts
      });
    }
    this.updateSnapshot({ globalSkills: nextSkills });
  }

  updateGlobalMemory(content: string): void {
    const ts = this.calibratedNowMs();
    this.recordLocalLwwAndEnqueue({
      itemKind: 'memory',
      itemKey: 'global',
      payload: { content, updatedAt: ts } satisfies SyncedMemoryItemPayload,
      calibratedTsMs: ts
    });
    this.updateSnapshot({
      globalMemory: content,
      globalMemoryUpdatedAt: ts
    });
  }

  // ---------------------------------------------------------------------------
  // Mid-Run Queued Prompts (`QueuedPromptStrip`), Live Steering & Prompt Dispatch
  // ---------------------------------------------------------------------------

  isTargetRunning(targetKey?: string): boolean {
    const key = targetKey ?? this.getActiveTargetKey();
    if (key.startsWith(`${POCKET_DIRECT_NODE_ID}:`)) {
      const sessionId = key.slice(`${POCKET_DIRECT_NODE_ID}:`.length);
      return (
        this.snapshot.activeDirectStreaming &&
        this.snapshot.activeStandaloneSessionId === sessionId
      );
    }
    if (key.startsWith('host:')) {
      const parts = key.split(':');
      const deviceId = parts[1];
      const projectId = parts[2];
      const agentId = parts[3];
      if (!deviceId || !projectId || !agentId) {
        return false;
      }
      if (!this.isHostReachable(deviceId)) {
        return false;
      }
      const cache = this.snapshot.hostWorkspaces[deviceId];
      if (!cache) {
        return false;
      }
      const agent = (cache.agentsByProject[projectId] ?? []).find((a) => a.agentId === agentId);
      if (
        agent &&
        (agent.lifecycleState === 'WORKING' || agent.lifecycleState === 'AWAITING_APPROVAL')
      ) {
        return true;
      }
      const msgs = cache.messagesByAgent[agentId] ?? [];
      return msgs.some((m) => Boolean(m.streaming));
    }
    return false;
  }

  getActiveQueuedPrompts(): QueuedMobilePrompt[] {
    return this.snapshot.queuedPromptsByTarget[this.getActiveTargetKey()] ?? [];
  }

  enqueuePrompt(
    rawPrompt: string,
    options?: {
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      reasoningEffort?: ReasoningEffortLevel;
      swarmMode?: boolean;
    },
    targetKey?: string
  ): QueuedMobilePrompt {
    const key = targetKey ?? this.getActiveTargetKey();
    const item: QueuedMobilePrompt = {
      id: generateShortId('qmsg'),
      targetKey: key,
      prompt: rawPrompt.trim(),
      ...(options?.attachments && options.attachments.length > 0
        ? { attachments: [...options.attachments] }
        : {}),
      ...(options?.fileAttachments && options.fileAttachments.length > 0
        ? { fileAttachments: [...options.fileAttachments] }
        : {}),
      ...(options?.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      ...(options?.swarmMode ? { swarmMode: options.swarmMode } : {}),
      createdAt: this.nowFn()
    };

    const existing = this.snapshot.queuedPromptsByTarget[key] ?? [];
    this.updateSnapshot({
      queuedPromptsByTarget: {
        ...this.snapshot.queuedPromptsByTarget,
        [key]: [...existing, item]
      }
    });
    return item;
  }

  private removeQueuedPromptById(queueId: string): QueuedMobilePrompt | null {
    for (const [targetKey, list] of Object.entries(this.snapshot.queuedPromptsByTarget)) {
      const found = list.find((q) => q.id === queueId);
      if (found) {
        const remaining = list.filter((q) => q.id !== queueId);
        const nextMap = { ...this.snapshot.queuedPromptsByTarget };
        if (remaining.length > 0) {
          nextMap[targetKey] = remaining;
        } else {
          delete nextMap[targetKey];
        }
        this.updateSnapshot({ queuedPromptsByTarget: nextMap });
        return found;
      }
    }
    return null;
  }

  retractQueuedPrompt(queueId: string): QueuedMobilePrompt | null {
    const removed = this.removeQueuedPromptById(queueId);
    if (!removed) {
      return null;
    }
    const existingDraft = this.snapshot.draftsByTargetKey[removed.targetKey] ?? '';
    const mergedDraft = existingDraft
      ? `${removed.prompt}\n${existingDraft}`
      : removed.prompt;
    this.restoreDraft(removed.targetKey, mergedDraft);
    return removed;
  }

  async sendQueuedPromptNow(queueId: string): Promise<SendPromptResult | null> {
    const removed = this.removeQueuedPromptById(queueId);
    if (!removed) {
      return null;
    }
    this.stopActiveRun();
    return this.dispatchPromptToTargetKey(removed.targetKey, removed.prompt, {
      attachments: removed.attachments,
      fileAttachments: removed.fileAttachments,
      reasoningEffort: removed.reasoningEffort,
      swarmMode: removed.swarmMode,
      forceImmediate: true
    });
  }

  async convertQueuedToSteer(queueId: string): Promise<SendPromptResult | null> {
    const removed = this.removeQueuedPromptById(queueId);
    if (!removed) {
      return null;
    }
    return this.dispatchPromptToTargetKey(removed.targetKey, removed.prompt, {
      attachments: removed.attachments,
      fileAttachments: removed.fileAttachments,
      reasoningEffort: removed.reasoningEffort,
      swarmMode: removed.swarmMode,
      steerLive: true
    });
  }

  private tryAutoDequeueForTarget(targetKey: string): void {
    const list = this.snapshot.queuedPromptsByTarget[targetKey];
    const oldest = list?.[0];
    if (!oldest) {
      return;
    }
    const popped = this.removeQueuedPromptById(oldest.id);
    if (!popped) {
      return;
    }
    void this.dispatchPromptToTargetKey(popped.targetKey, popped.prompt, {
      attachments: popped.attachments,
      fileAttachments: popped.fileAttachments,
      reasoningEffort: popped.reasoningEffort,
      swarmMode: popped.swarmMode,
      forceImmediate: true
    }).catch(() => undefined);
  }

  private async dispatchPromptToTargetKey(
    targetKey: string,
    prompt: string,
    options: SendPromptOptions
  ): Promise<SendPromptResult> {
    if (targetKey.startsWith(`${POCKET_DIRECT_NODE_ID}:`)) {
      const sessionId = targetKey.slice(`${POCKET_DIRECT_NODE_ID}:`.length);
      if (this.snapshot.activeStandaloneSessionId !== sessionId) {
        this.selectStandaloneSession(sessionId);
      }
      await this.sendPocketDirectPrompt(prompt, options, targetKey);
      return { mode: 'pocket-direct' };
    }

    if (targetKey.startsWith('host:')) {
      const parts = targetKey.split(':');
      const deviceId = parts[1] ?? this.snapshot.selectedNodeId;
      const res = await this.sendHostRelayPrompt(deviceId, prompt, options, targetKey);
      return { mode: 'host-relay', queued: res.queued };
    }

    return this.sendPrompt(prompt, options);
  }

  async sendPrompt(
    rawPrompt: string,
    options?: SendPromptOptions
  ): Promise<SendPromptResult> {
    const prompt = rawPrompt.trim();
    const hasAttachments =
      (options?.attachments?.length ?? 0) > 0 || (options?.fileAttachments?.length ?? 0) > 0;
    if (!prompt && !hasAttachments) {
      throw new Error('Prompt cannot be empty');
    }

    const savedTargetKey = this.getActiveTargetKey();
    this.setDraftForActiveTarget('');
    this.clearUiError();

    const mode: 'host-relay' | 'pocket-direct' =
      this.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID ? 'pocket-direct' : 'host-relay';

    if (
      !options?.forceImmediate &&
      !options?.steerLive &&
      !prompt.startsWith('/compact') &&
      this.isTargetRunning(savedTargetKey)
    ) {
      const queued = this.enqueuePrompt(prompt, options, savedTargetKey);
      return {
        mode,
        enqueued: true,
        queueId: queued.id
      };
    }

    if (mode === 'pocket-direct') {
      await this.sendPocketDirectPrompt(prompt, options, savedTargetKey);
      return { mode: 'pocket-direct' };
    }

    const res = await this.sendHostRelayPrompt(
      this.snapshot.selectedNodeId,
      prompt,
      options,
      savedTargetKey
    );
    return { mode: 'host-relay', queued: res.queued };
  }

  private buildPocketSystemInstruction(extraDirective?: string): string {
    const parts: string[] = [
      'You are Fugue Go, a concise, high-precision mobile engineering & creative assistant.'
    ];
    if (this.snapshot.globalMemory.trim()) {
      parts.push(`<global_memory>\n${this.snapshot.globalMemory.trim()}\n</global_memory>`);
    }
    const enabledSkills = this.snapshot.globalSkills.filter((s) => s.enabled);
    if (enabledSkills.length > 0) {
      const skillBlock = enabledSkills
        .map((s) => `### ${s.name}\n${s.content.trim()}`)
        .join('\n\n');
      parts.push(`<enabled_skills>\n${skillBlock}\n</enabled_skills>`);
    }
    if (extraDirective) {
      parts.push(extraDirective);
    }
    return parts.join('\n\n');
  }

  private async sendPocketDirectPrompt(
    prompt: string,
    options: SendPromptOptions | undefined,
    savedTargetKey: string
  ): Promise<void> {
    const session = this.getActiveStandaloneSession();
    if (!session) {
      throw new Error('No active standalone session');
    }

    if (prompt.startsWith('/compact')) {
      const now = this.calibratedNowMs();
      const kept = session.messages.slice(-4);
      const isZh = this.resolveEffectiveLocale() === 'zh-CN';
      const compactSummary = isZh
        ? `上下文已压缩（保留最近 ${kept.length} 轮对话）`
        : `Context compacted (kept recent ${kept.length} turns).`;
      const summaryNote: MobileChatMessage = {
        id: generateShortId('sys'),
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: session.sessionId,
        runId: generateShortId('compact'),
        role: 'system',
        turn: kept.length + 1,
        text: compactSummary,
        createdAt: now,
        calibratedTsMs: now
      };
      this.updateStandaloneSession(session.sessionId, (s) => ({
        ...s,
        messages: [...kept, summaryNote],
        updatedAt: now
      }));
      return;
    }

    const modelSpec =
      this.snapshot.directModels.find((m) => m.modelId === session.modelId) ??
      BUILTIN_DIRECT_MODELS[0]!;
    const credential = this.snapshot.directCredentials[modelSpec.slotId];

    if (!credential || !credential.apiKey.trim()) {
      this.restoreDraft(savedTargetKey, prompt);
      this.raiseUiError(
        'ERR_MISSING_API_KEY',
        {
          provider: modelSpec.slotId,
          modelName: modelSpec.displayName
        },
        savedTargetKey
      );
      throw new Error(`Missing API key for ${modelSpec.displayName}`);
    }

    if (this.activeDirectAbortController) {
      this.activeDirectAbortController.abort();
      this.activeDirectAbortController = null;
    }

    const userTs = this.calibratedNowMs();
    const wallStart = this.nowFn();
    const runId = generateShortId('drun');
    const nextTurn = session.messages.length + 1;
    const isPlanSlash = /^\/plan(?:\s+|$)/i.test(prompt);
    const cleanedUserPrompt = isPlanSlash
      ? prompt.replace(/^\/plan\s*/i, '').trim() || prompt
      : prompt;

    const userMsg: MobileChatMessage = {
      id: generateShortId('umsg'),
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: session.sessionId,
      runId,
      role: 'user',
      turn: nextTurn,
      text: prompt,
      ...(options?.attachments ? { attachments: [...options.attachments] } : {}),
      ...(options?.fileAttachments ? { fileAttachments: [...options.fileAttachments] } : {}),
      modelId: modelSpec.modelId,
      createdAt: userTs,
      calibratedTsMs: userTs,
      sourceDeviceId: this.snapshot.deviceId
    };

    const assistantMsgId = generateShortId('amsg');
    const assistantPlaceholder: MobileChatMessage = {
      id: assistantMsgId,
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: session.sessionId,
      runId,
      role: 'assistant',
      turn: nextTurn,
      text: '',
      thinking: '',
      streaming: true,
      startedAt: wallStart,
      modelId: modelSpec.modelId,
      createdAt: userTs + 1,
      calibratedTsMs: userTs + 1,
      sourceDeviceId: this.snapshot.deviceId
    };

    const nextTitle =
      session.messages.length === 0 && cleanedUserPrompt
        ? cleanedUserPrompt.slice(0, 40)
        : session.title;

    const updatedSessionAfterUser: StandaloneMobileSession = {
      ...session,
      title: nextTitle,
      messages: [...session.messages, userMsg, assistantPlaceholder],
      updatedAt: userTs
    };

    this.updateStandaloneSession(session.sessionId, () => updatedSessionAfterUser);
    this.updateSnapshot({ activeDirectStreaming: true }, false);

    // Enqueue lock-free `conversation_meta` + `message.user` delta immediately so all 10..30+
    // peer devices render the user prompt and `正在其他设备生成回复…` in real time!
    this.syncedLocalMessageIds.add(userMsg.id);
    this.recordLocalLwwAndEnqueue({
      itemKind: 'conversation_meta',
      itemKey: session.sessionId,
      payload: this.buildConversationMetaPayload(updatedSessionAfterUser, userTs),
      calibratedTsMs: userTs
    });
    const attachmentsMeta = [
      ...(options?.attachments ?? []).map((img, i) => ({
        id: img.id ?? `img_${i}`,
        ...(img.fileName ? { fileName: img.fileName } : {}),
        mimeType: img.mimeType
      })),
      ...(options?.fileAttachments ?? []).map((f) => ({
        id: f.id,
        fileName: f.fileName,
        ...(f.mimeType ? { mimeType: f.mimeType } : {})
      }))
    ];
    this.enqueueConversationEvent({
      eventId: userMsg.id,
      conversationId: session.sessionId,
      eventType: 'message.user',
      calibratedTsMs: userTs,
      payload: {
        messageId: userMsg.id,
        conversationId: session.sessionId,
        role: 'user',
        text: prompt,
        modelId: modelSpec.modelId,
        calibratedTsMs: userTs,
        sourceDeviceId: this.snapshot.deviceId,
        ...(attachmentsMeta.length > 0 ? { attachmentsMeta } : {})
      } satisfies SyncedConversationMessagePayload
    });

    const abortController = new AbortController();
    this.activeDirectAbortController = abortController;

    const historyForLlm = [...session.messages, { ...userMsg, text: cleanedUserPrompt }].map(
      (m) => ({
        role: m.role,
        text: m.text,
        thinking: m.thinking,
        attachments: m.attachments,
        fileAttachments: m.fileAttachments
      })
    );

    const planDirective = isPlanSlash
      ? 'The user invoked /plan. First present a clear, structured step-by-step plan with concise trade-offs before implementation.'
      : undefined;

    let completedNaturally = false;

    try {
      let accText = '';
      let accThinking = '';
      let thinkingStartedAt: number | undefined;
      let thinkingEndedAt: number | undefined;
      let latestUsage: TokenUsage | undefined;

      for await (const chunk of this.directClient.streamChat({
        model: modelSpec,
        credential,
        messages: historyForLlm,
        systemInstruction: this.buildPocketSystemInstruction(planDirective),
        reasoningEffort: options?.reasoningEffort ?? session.reasoningEffort,
        signal: abortController.signal
      })) {
        if (abortController.signal.aborted) {
          break;
        }
        if (chunk.type === 'delta') {
          if (chunk.channel === 'thinking') {
            if (thinkingStartedAt === undefined) {
              thinkingStartedAt = this.nowFn();
            }
            accThinking += chunk.delta;
          } else {
            if (thinkingStartedAt !== undefined && thinkingEndedAt === undefined) {
              thinkingEndedAt = this.nowFn();
            }
            accText += chunk.delta;
          }
          const extracted = extractArtifactsFromMarkdown(accText, assistantMsgId, this.nowFn());
          this.updateStandaloneSession(session.sessionId, (s) => {
            const otherArtifacts = s.artifacts.filter((a) => a.messageId !== assistantMsgId);
            return {
              ...s,
              messages: s.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      text: accText,
                      ...(accThinking ? { thinking: accThinking } : {})
                    }
                  : m
              ),
              artifacts: [...otherArtifacts, ...extracted],
              updatedAt: this.nowFn()
            };
          });
        } else if (chunk.type === 'usage') {
          latestUsage = chunk.usage;
        }
      }

      if (!abortController.signal.aborted) {
        completedNaturally = true;
        const wallEnd = this.nowFn();
        const doneCalibratedTs = Math.max(userTs + 1, this.calibratedNowMs());
        const durationMs = Math.max(0, wallEnd - wallStart);
        const thinkingDurationMs =
          thinkingStartedAt !== undefined
            ? Math.max(0, (thinkingEndedAt ?? wallEnd) - thinkingStartedAt)
            : undefined;
        const finalArtifacts = extractArtifactsFromMarkdown(accText, assistantMsgId, wallEnd);

        this.updateStandaloneSession(session.sessionId, (s) => {
          const otherArtifacts = s.artifacts.filter((a) => a.messageId !== assistantMsgId);
          return {
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    streaming: false,
                    completedAt: wallEnd,
                    durationMs,
                    ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
                    ...(latestUsage ? { usage: latestUsage } : {}),
                    calibratedTsMs: doneCalibratedTs
                  }
                : m
            ),
            artifacts: [...otherArtifacts, ...finalArtifacts],
            updatedAt: doneCalibratedTs
          };
        });

        // v0.8 Stripped Assistant Result Sync: strictly strip `thinking` & `toolSteps`!
        this.syncedLocalMessageIds.add(assistantMsgId);
        const latestSession = this.getActiveStandaloneSession();
        if (latestSession) {
          this.recordLocalLwwAndEnqueue({
            itemKind: 'conversation_meta',
            itemKey: session.sessionId,
            payload: this.buildConversationMetaPayload(latestSession, doneCalibratedTs),
            calibratedTsMs: doneCalibratedTs
          });
        }
        this.enqueueConversationEvent({
          eventId: assistantMsgId,
          conversationId: session.sessionId,
          eventType: 'message.assistant_result',
          calibratedTsMs: doneCalibratedTs,
          payload: {
            messageId: assistantMsgId,
            conversationId: session.sessionId,
            role: 'assistant',
            text: accText,
            modelId: modelSpec.modelId,
            calibratedTsMs: doneCalibratedTs,
            sourceDeviceId: this.snapshot.deviceId
          } satisfies SyncedConversationMessagePayload
        });
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        return;
      }
      const rawDetail = err instanceof Error ? err.message : String(err);
      const errDetail = redactDiagnosticText(rawDetail);
      const code = this.classifyErrorCode(err, 'ERR_NETWORK');
      this.recordLog('provider', 'error', `Direct stream failed (${modelSpec.modelId})`, errDetail);
      this.updateStandaloneSession(session.sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                streaming: false,
                kind: 'error',
                errorDetail: errDetail,
                text: m.text
              }
            : m
        ),
        updatedAt: this.nowFn()
      }));
      this.raiseUiError(
        code,
        {
          provider: modelSpec.slotId,
          modelName: modelSpec.displayName,
          redactedDetail: errDetail
        },
        savedTargetKey
      );
    } finally {
      if (this.activeDirectAbortController === abortController) {
        this.activeDirectAbortController = null;
        this.updateSnapshot({ activeDirectStreaming: false }, false);
        if (completedNaturally) {
          this.tryAutoDequeueForTarget(savedTargetKey);
        }
      }
    }
  }

  private restoreDraft(targetKey: string, text: string): void {
    if (!text) return;
    this.updateSnapshot({
      draftsByTargetKey: {
        ...this.snapshot.draftsByTargetKey,
        [targetKey]: text
      }
    });
  }

  private async sendHostRelayPrompt(
    deviceId: string,
    prompt: string,
    options: SendPromptOptions | undefined,
    savedTargetKey: string
  ): Promise<{ queued?: boolean }> {
    const cache = this.snapshot.hostWorkspaces[deviceId];
    const projectId = cache?.selectedProjectId;
    const agentId = cache?.selectedAgentId;

    if (!projectId || !agentId) {
      this.restoreDraft(savedTargetKey, prompt);
      this.raiseUiError('ERR_RPC_FAILED', this.buildHostErrorParams(deviceId), savedTargetKey);
      throw new Error('Select a project and agent on the host computer first.');
    }

    if (/^\/compact(?:\s+|$)/i.test(prompt)) {
      const focus = prompt.replace(/^\/compact\s*/i, '').trim() || undefined;
      try {
        await this.hostCallGenericRpc(deviceId, 'session.compact', {
          projectId,
          agentId,
          ...(focus ? { focus } : {})
        });
        return {};
      } catch (err) {
        this.restoreDraft(savedTargetKey, prompt);
        const code = this.classifyErrorCode(err, 'ERR_RPC_FAILED');
        this.raiseUiError(code, this.buildHostErrorParams(deviceId), savedTargetKey);
        throw err;
      }
    }

    const clientMessageId = generateShortId('cmsg');
    const now = this.nowFn();
    const existingMessages = cache.messagesByAgent[agentId] ?? [];
    const optimisticUserMsg: MobileChatMessage = {
      id: clientMessageId,
      projectId,
      agentId,
      runId: 'pending',
      role: 'user',
      turn: existingMessages.length + 1,
      text: prompt,
      optimistic: true,
      ...(options?.attachments ? { attachments: [...options.attachments] } : {}),
      ...(options?.fileAttachments ? { fileAttachments: [...options.fileAttachments] } : {}),
      createdAt: now,
      calibratedTsMs: this.calibratedNowMs(),
      sourceDeviceId: this.snapshot.deviceId
    };

    this.updateSnapshot({
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [deviceId]: {
          ...cache,
          messagesByAgent: {
            ...cache.messagesByAgent,
            [agentId]: [...existingMessages, optimisticUserMsg]
          }
        }
      }
    });

    const isSwarm = options?.swarmMode || /^\/swarm(?:\s+|$)/i.test(prompt);

    try {
      const result = await this.hostSendPrompt(deviceId, {
        projectId,
        agentId,
        prompt,
        clientMessageId,
        ...(options?.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        ...(isSwarm ? { swarmMode: true } : {}),
        ...(options?.attachments ? { attachments: options.attachments } : {}),
        ...(options?.fileAttachments ? { fileAttachments: options.fileAttachments } : {})
      });
      return { queued: result.queued };
    } catch (err) {
      // Roll back optimistic bubble and protect user's draft offline!
      const latestCache = this.snapshot.hostWorkspaces[deviceId];
      if (latestCache) {
        this.updateSnapshot({
          hostWorkspaces: {
            ...this.snapshot.hostWorkspaces,
            [deviceId]: {
              ...latestCache,
              messagesByAgent: {
                ...latestCache.messagesByAgent,
                [agentId]: (latestCache.messagesByAgent[agentId] ?? []).filter(
                  (m) => m.id !== clientMessageId
                )
              }
            }
          }
        });
      }
      this.restoreDraft(savedTargetKey, prompt);
      const code = this.classifyErrorCode(
        err,
        this.isLanNode(deviceId) ? 'ERR_LAN_UNREACHABLE' : 'ERR_HOST_OFFLINE'
      );
      this.raiseUiError(code, this.buildHostErrorParams(deviceId), savedTargetKey);
      throw err;
    }
  }

  /**
   * Instant `<16ms` optimistic stop across Pocket Direct, Cloud Relay, and LAN Direct modes.
   */
  stopActiveRun(): void {
    if (this.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) {
      if (this.activeDirectAbortController) {
        this.activeDirectAbortController.abort();
        this.activeDirectAbortController = null;
      }
      const session = this.getActiveStandaloneSession();
      if (session) {
        const now = this.nowFn();
        this.updateStandaloneSession(session.sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.streaming
              ? {
                  ...m,
                  streaming: false,
                  kind: 'aborted',
                  completedAt: now,
                  ...(m.startedAt ? { durationMs: Math.max(0, now - m.startedAt) } : {})
                }
              : m
          ),
          updatedAt: now
        }));
      }
      this.updateSnapshot({ activeDirectStreaming: false }, false);
      return;
    }

    const deviceId = this.snapshot.selectedNodeId;
    const cache = this.snapshot.hostWorkspaces[deviceId];
    if (!cache?.selectedProjectId || !cache.selectedAgentId) {
      return;
    }
    const { selectedProjectId, selectedAgentId } = cache;
    const now = this.nowFn();

    const updatedAgents = (cache.agentsByProject[selectedProjectId] ?? []).map((a) =>
      a.agentId === selectedAgentId ? { ...a, lifecycleState: 'WAITING' as const } : a
    );
    const updatedMessages = (cache.messagesByAgent[selectedAgentId] ?? []).map((m) =>
      m.streaming
        ? {
            ...m,
            streaming: false,
            kind: 'aborted' as const,
            completedAt: now,
            ...(m.startedAt ? { durationMs: Math.max(0, now - m.startedAt) } : {})
          }
        : m
    );

    // Synchronous <16ms UI transition before network roundtrip completes.
    this.updateSnapshot({
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [deviceId]: {
          ...cache,
          agentsByProject: {
            ...cache.agentsByProject,
            [selectedProjectId]: updatedAgents
          },
          messagesByAgent: {
            ...cache.messagesByAgent,
            [selectedAgentId]: updatedMessages
          }
        }
      }
    });

    void this.hostAbortSession(deviceId, {
      projectId: selectedProjectId,
      agentId: selectedAgentId
    }).catch((err) => {
      const code = this.classifyErrorCode(err, 'ERR_RPC_FAILED');
      this.raiseUiError(code, this.buildHostErrorParams(deviceId));
    });
  }

  // ---------------------------------------------------------------------------
  // Remote Tool Approval & Multiple-Choice Submission
  // ---------------------------------------------------------------------------

  async respondToToolApproval(params: {
    deviceId?: string;
    approval: PendingToolApproval;
    approved: boolean;
    rememberForSession?: boolean;
    feedback?: string;
  }): Promise<void> {
    const deviceId = params.deviceId ?? this.snapshot.selectedNodeId;
    const { approval } = params;
    const cache = this.snapshot.hostWorkspaces[deviceId];
    if (!cache) {
      throw new Error('Target host workspace is unavailable');
    }

    const prevList = cache.pendingApprovalsByAgent[approval.agentId] ?? [];
    const targetScopedKey =
      approval.scopedKey ??
      buildInteractionScopedKey(
        approval.projectId,
        approval.agentId,
        approval.runId,
        approval.callId
      );

    // Optimistically remove from pending tray immediately.
    this.updateSnapshot({
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [deviceId]: {
          ...cache,
          pendingApprovalsByAgent: {
            ...cache.pendingApprovalsByAgent,
            [approval.agentId]: prevList.filter(
              (item) =>
                (item.scopedKey ??
                  buildInteractionScopedKey(
                    item.projectId,
                    item.agentId,
                    item.runId,
                    item.callId
                  )) !== targetScopedKey
            )
          }
        }
      }
    });

    try {
      await this.hostApproveTool(deviceId, {
        projectId: approval.projectId,
        agentId: approval.agentId,
        runId: approval.runId,
        callId: approval.callId,
        approved: params.approved,
        ...(params.rememberForSession !== undefined
          ? { rememberForSession: params.rememberForSession }
          : {}),
        ...(params.feedback ? { feedback: params.feedback } : {})
      });
    } catch (err) {
      // Roll back pending approval card on transport error so user can retry.
      const latest = this.snapshot.hostWorkspaces[deviceId];
      if (latest) {
        this.updateSnapshot({
          hostWorkspaces: {
            ...this.snapshot.hostWorkspaces,
            [deviceId]: {
              ...latest,
              pendingApprovalsByAgent: {
                ...latest.pendingApprovalsByAgent,
                [approval.agentId]: prevList
              }
            }
          }
        });
      }
      const code = this.classifyErrorCode(err, 'ERR_RPC_FAILED');
      this.raiseUiError(code, this.buildHostErrorParams(deviceId));
      throw err;
    }
  }

  async respondToUserChoice(params: {
    deviceId?: string;
    choice: UserChoiceRequest;
    selectedOptionIds: string[];
    customText?: string;
    cancelled?: boolean;
  }): Promise<void> {
    const deviceId = params.deviceId ?? this.snapshot.selectedNodeId;
    const { choice } = params;
    const cache = this.snapshot.hostWorkspaces[deviceId];
    if (!cache) {
      throw new Error('Target host workspace is unavailable');
    }

    const prevChoices = cache.pendingChoicesByAgent[choice.agentId] ?? [];
    this.updateSnapshot({
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [deviceId]: {
          ...cache,
          pendingChoicesByAgent: {
            ...cache.pendingChoicesByAgent,
            [choice.agentId]: prevChoices.filter((c) => c.callId !== choice.callId)
          }
        }
      }
    });

    try {
      await this.hostAnswerChoice(deviceId, {
        projectId: choice.projectId,
        agentId: choice.agentId,
        runId: choice.runId,
        callId: choice.callId,
        selectedOptionIds: params.selectedOptionIds,
        ...(params.customText ? { customText: params.customText } : {}),
        ...(params.cancelled !== undefined ? { cancelled: params.cancelled } : {})
      });
    } catch (err) {
      const latest = this.snapshot.hostWorkspaces[deviceId];
      if (latest) {
        this.updateSnapshot({
          hostWorkspaces: {
            ...this.snapshot.hostWorkspaces,
            [deviceId]: {
              ...latest,
              pendingChoicesByAgent: {
                ...latest.pendingChoicesByAgent,
                [choice.agentId]: prevChoices
              }
            }
          }
        });
      }
      const code = this.classifyErrorCode(err, 'ERR_RPC_FAILED');
      this.raiseUiError(code, this.buildHostErrorParams(deviceId));
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Live Host Event Stream Reducer (`EventEnvelope`)
  // ---------------------------------------------------------------------------

  ingestRemoteEvent(sourceDeviceId: string, envelope: EventEnvelope): void {
    const cache =
      this.snapshot.hostWorkspaces[sourceDeviceId] ?? createEmptyHostCache(sourceDeviceId);
    const { projectId, agentId, runId, payload, timestamp } = envelope;

    let messages = [...(cache.messagesByAgent[agentId] ?? [])];
    let approvals = [...(cache.pendingApprovalsByAgent[agentId] ?? [])];
    let choices = [...(cache.pendingChoicesByAgent[agentId] ?? [])];
    let activePlan = cache.activePlanByAgent[agentId];
    let activeSwarm = cache.activeSwarmByAgent[agentId];
    let diffs = [...(cache.diffsByAgent[agentId] ?? [])];
    let artifacts = [...(cache.artifactsByAgent[agentId] ?? [])];
    let agentsForProject = [...(cache.agentsByProject[projectId] ?? [])];

    const setLifecycle = (state: AgentInstanceSummary['lifecycleState']): void => {
      agentsForProject = agentsForProject.map((a) =>
        a.agentId === agentId ? { ...a, lifecycleState: state } : a
      );
    };

    const targetKey = `host:${sourceDeviceId}:${projectId}:${agentId}`;
    const isCurrentlyViewing = this.getActiveTargetKey() === targetKey;
    let shouldBumpUnread = false;
    let runFinishedNaturally = false;

    switch (payload.type) {
      case 'run.started': {
        setLifecycle('WORKING');
        break;
      }
      case 'run.paused': {
        setLifecycle(payload.reason === 'approval_pending' ? 'AWAITING_APPROVAL' : 'PAUSED');
        break;
      }
      case 'run.finished': {
        setLifecycle('WAITING');
        runFinishedNaturally = payload.status !== 'aborted';
        messages = messages.map((m) =>
          m.runId === runId && m.streaming
            ? {
                ...m,
                streaming: false,
                completedAt: timestamp,
                ...(m.durationMs === undefined && m.startedAt !== undefined
                  ? { durationMs: Math.max(0, timestamp - m.startedAt) }
                  : {}),
                usage: payload.totalUsage ?? m.usage,
                ...(payload.status === 'failed'
                  ? { kind: 'error', errorDetail: payload.error }
                  : payload.status === 'aborted'
                    ? { kind: 'aborted' }
                    : {})
              }
            : m
        );
        if (!isCurrentlyViewing) {
          shouldBumpUnread = true;
        }
        break;
      }
      case 'turn.llm_response': {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const prev = messages[i]!;
          if (prev.role === 'assistant' && prev.runId === runId) {
            messages[i] = {
              ...prev,
              usage: payload.usage,
              durationMs: (prev.durationMs ?? 0) + payload.totalLatencyMs
            };
            break;
          }
        }
        break;
      }
      case 'message.user': {
        const optimisticIdx = messages.findIndex(
          (m) =>
            m.id === payload.messageId ||
            (m.optimistic && m.role === 'user' && m.text === payload.text)
        );
        const canonicalUserMsg: MobileChatMessage = {
          id: payload.messageId,
          projectId,
          agentId,
          runId,
          role: 'user',
          turn: payload.turn,
          text: payload.text,
          ...(payload.attachments ? { attachments: [...payload.attachments] } : {}),
          ...(payload.fileAttachments ? { fileAttachments: [...payload.fileAttachments] } : {}),
          createdAt: timestamp
        };
        if (optimisticIdx >= 0) {
          messages[optimisticIdx] = canonicalUserMsg;
        } else {
          messages.push(canonicalUserMsg);
        }
        break;
      }
      case 'message.delta': {
        setLifecycle('WORKING');
        const streamId = `stream-${agentId}-${runId}-${payload.turn}`;
        const existingIdx = messages.findIndex((m) => m.id === streamId);
        if (existingIdx >= 0) {
          const prev = messages[existingIdx]!;
          const nextText =
            payload.channel === 'text' ? prev.text + payload.delta : prev.text;
          const nextThinking =
            payload.channel === 'thinking'
              ? (prev.thinking ?? '') + payload.delta
              : prev.thinking;
          const thinkingDurationMs =
            payload.channel === 'text' &&
            prev.thinking &&
            prev.thinkingDurationMs === undefined &&
            prev.startedAt !== undefined
              ? Math.max(0, timestamp - prev.startedAt)
              : prev.thinkingDurationMs;
          messages[existingIdx] = {
            ...prev,
            text: nextText,
            ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
            ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
            streaming: true
          };
          if (payload.channel === 'text') {
            const extracted = extractArtifactsFromMarkdown(nextText, streamId, timestamp);
            artifacts = [
              ...artifacts.filter((a) => a.messageId !== streamId),
              ...extracted
            ];
          }
        } else {
          const nextText = payload.channel === 'text' ? payload.delta : '';
          const nextThinking = payload.channel === 'thinking' ? payload.delta : undefined;
          messages.push({
            id: streamId,
            projectId,
            agentId,
            runId,
            role: 'assistant',
            turn: payload.turn,
            text: nextText,
            ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
            streaming: true,
            startedAt: timestamp,
            createdAt: timestamp
          });
          if (nextText) {
            const extracted = extractArtifactsFromMarkdown(nextText, streamId, timestamp);
            artifacts = [...artifacts, ...extracted];
          }
        }
        break;
      }
      case 'tool.started': {
        const step: PersistedToolStep = {
          callId: payload.callId,
          toolName: payload.toolName,
          args: payload.args,
          status: 'running',
          startedAt: timestamp
        };
        const lastAssistantIdx = this.findOrCreateStreamingAssistantMessage(
          messages,
          projectId,
          agentId,
          runId,
          timestamp
        );
        const target = messages[lastAssistantIdx]!;
        const prevSteps = target.toolSteps ?? [];
        messages[lastAssistantIdx] = {
          ...target,
          toolSteps: [
            ...prevSteps.filter((s) => s.callId !== payload.callId),
            step
          ]
        };
        break;
      }
      case 'tool.finished': {
        const lastAssistantIdx = this.findOrCreateStreamingAssistantMessage(
          messages,
          projectId,
          agentId,
          runId,
          timestamp
        );
        const target = messages[lastAssistantIdx]!;
        const prevSteps = target.toolSteps ?? [];
        const existingStep = prevSteps.find((s) => s.callId === payload.callId);
        const updatedStep: PersistedToolStep = {
          callId: payload.callId,
          toolName: payload.toolName,
          args: existingStep?.args ?? {},
          status: payload.ok ? 'completed' : 'failed',
          ok: payload.ok,
          outputPreview: payload.outputPreview,
          durationMs: payload.durationMs,
          ...(payload.filePath ? { filePath: payload.filePath } : {}),
          ...(payload.diffPreview ? { diffPreview: payload.diffPreview } : {}),
          startedAt: existingStep?.startedAt ?? timestamp - payload.durationMs,
          finishedAt: timestamp
        };

        let nextDiffIds = target.diffIds;
        if (payload.diffPreview && payload.filePath) {
          const counts = summarizeDiffCounts(payload.diffPreview);
          const diffId = `diff-${payload.callId}`;
          const diffItem: MobileDiffEntry = {
            id: diffId,
            projectId,
            agentId,
            filePath: payload.filePath,
            toolName: payload.toolName,
            additions: counts.additions,
            deletions: counts.deletions,
            diffPreview: payload.diffPreview,
            updatedAt: timestamp
          };
          diffs = [...diffs.filter((d) => d.id !== diffItem.id), diffItem];
          const prevIds = target.diffIds ?? [];
          nextDiffIds = prevIds.includes(diffId) ? prevIds : [...prevIds, diffId];
        }

        messages[lastAssistantIdx] = {
          ...target,
          ...(nextDiffIds ? { diffIds: nextDiffIds } : {}),
          toolSteps: existingStep
            ? prevSteps.map((s) => (s.callId === payload.callId ? updatedStep : s))
            : [...prevSteps, updatedStep]
        };
        break;
      }
      case 'tool.approval_required': {
        setLifecycle('AWAITING_APPROVAL');
        const scopedKey = buildInteractionScopedKey(projectId, agentId, runId, payload.callId);
        const approval: PendingToolApproval = {
          callId: payload.callId,
          scopedKey,
          projectId,
          agentId,
          runId,
          toolName: payload.toolName,
          args: payload.args,
          requestedAt: timestamp,
          status: 'pending'
        };
        approvals = [
          ...approvals.filter((a) => a.scopedKey !== scopedKey && a.callId !== payload.callId),
          approval
        ];
        if (!isCurrentlyViewing) {
          shouldBumpUnread = true;
        }
        break;
      }
      case 'tool.approval_resolved': {
        approvals = approvals.filter((a) => a.callId !== payload.callId);
        if (approvals.length === 0) {
          setLifecycle('WORKING');
        }
        break;
      }
      case 'interaction.choice_requested': {
        const req: UserChoiceRequest = {
          projectId,
          agentId,
          runId,
          callId: payload.callId,
          question: payload.question,
          options: payload.options,
          allowMultiple: payload.allowMultiple,
          allowCustomInput: payload.allowCustomInput
        };
        choices = [...choices.filter((c) => c.callId !== payload.callId), req];
        if (!isCurrentlyViewing) {
          shouldBumpUnread = true;
        }
        break;
      }
      case 'interaction.choice_resolved': {
        choices = choices.filter((c) => c.callId !== payload.callId);
        break;
      }
      case 'plan.updated': {
        activePlan = payload.plan;
        break;
      }
      case 'swarm.updated': {
        activeSwarm = payload.swarm;
        break;
      }
      default:
        break;
    }

    const nextUnread = { ...this.snapshot.unreadCountByTarget };
    if (shouldBumpUnread) {
      nextUnread[targetKey] = (nextUnread[targetKey] ?? 0) + 1;
    }

    this.updateSnapshot({
      unreadCountByTarget: nextUnread,
      hostWorkspaces: {
        ...this.snapshot.hostWorkspaces,
        [sourceDeviceId]: {
          ...cache,
          agentsByProject: {
            ...cache.agentsByProject,
            ...(agentsForProject.length > 0 ? { [projectId]: agentsForProject } : {})
          },
          messagesByAgent: {
            ...cache.messagesByAgent,
            [agentId]: messages
          },
          pendingApprovalsByAgent: {
            ...cache.pendingApprovalsByAgent,
            [agentId]: approvals
          },
          pendingChoicesByAgent: {
            ...cache.pendingChoicesByAgent,
            [agentId]: choices
          },
          activePlanByAgent: {
            ...cache.activePlanByAgent,
            [agentId]: activePlan
          },
          activeSwarmByAgent: {
            ...cache.activeSwarmByAgent,
            [agentId]: activeSwarm
          },
          diffsByAgent: {
            ...cache.diffsByAgent,
            [agentId]: diffs
          },
          artifactsByAgent: {
            ...cache.artifactsByAgent,
            [agentId]: artifacts
          }
        }
      }
    });

    if (runFinishedNaturally) {
      this.tryAutoDequeueForTarget(targetKey);
    }
  }

  private findOrCreateStreamingAssistantMessage(
    messages: MobileChatMessage[],
    projectId: string,
    agentId: string,
    runId: string,
    timestamp: number
  ): number {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]!;
      if (m.role === 'assistant' && m.runId === runId) {
        return i;
      }
    }
    const created: MobileChatMessage = {
      id: `stream-${agentId}-${runId}-1`,
      projectId,
      agentId,
      runId,
      role: 'assistant',
      turn: 1,
      text: '',
      streaming: true,
      startedAt: timestamp,
      createdAt: timestamp
    };
    messages.push(created);
    return messages.length - 1;
  }

  // ---------------------------------------------------------------------------
  // Cloud Account Login, Device Management, Android APK Update & QR Pairing
  // ---------------------------------------------------------------------------

  setAuthSession(session: CloudAuthSession): void {
    const normalizedServer = normalizeCloudServerUrl(session.serverUrl || this.snapshot.serverUrl);
    this.cloudApi.setServerUrl(normalizedServer);
    this.recordLog('auth', 'info', `Signed in as ${session.user.email}`);
    this.updateSnapshot({
      onboardingDismissed: true,
      serverUrl: normalizedServer,
      authSession: {
        ...session,
        serverUrl: normalizedServer
      },
      lastUiError: undefined,
      lastBannerError: undefined
    });
    this.relayClient.connect(normalizedServer, session.accessToken);
  }

  async loginWithEmail(params: {
    email: string;
    code?: string;
    password?: string;
    displayName?: string;
    serverUrl?: string;
  }): Promise<CloudAuthSession> {
    if (params.serverUrl) {
      this.setServerUrl(params.serverUrl);
    }
    try {
      const session = await this.cloudApi.verifyEmailLogin({
        email: params.email,
        code: params.code,
        password: params.password,
        displayName: params.displayName,
        deviceId: this.snapshot.deviceId,
        deviceName: this.snapshot.deviceName,
        platform: this.snapshot.platform
      });
      this.setAuthSession(session);
      return session;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_AUTH_FAILED');
      this.recordLog(
        'auth',
        'error',
        'Email login failed',
        err instanceof Error ? err.message : String(err)
      );
      this.raiseUiError(code);
      throw err;
    }
  }

  async loginWithOAuth(params: {
    provider: Exclude<CloudAuthProvider, 'email'>;
    code: string;
    state?: string;
    idToken?: string;
    displayName?: string;
    serverUrl?: string;
  }): Promise<CloudAuthSession> {
    if (params.serverUrl) {
      this.setServerUrl(params.serverUrl);
    }
    try {
      const session = await this.cloudApi.completeOAuth({
        ...params,
        deviceId: this.snapshot.deviceId,
        deviceName: this.snapshot.deviceName,
        platform: this.snapshot.platform
      });
      this.setAuthSession(session);
      return session;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_AUTH_FAILED');
      this.recordLog(
        'auth',
        'error',
        `OAuth (${params.provider}) login failed`,
        err instanceof Error ? err.message : String(err)
      );
      this.raiseUiError(code);
      throw err;
    }
  }

  async pairWithDesktopQr(rawQr: string): Promise<CloudAuthSession | null> {
    const trimmed = rawQr.trim();
    const isLanQr =
      trimmed.toLowerCase().startsWith('fugue://lan') ||
      (trimmed.startsWith('{') &&
        (trimmed.includes('"lanUrl"') || trimmed.includes('fugue://lan')));

    if (isLanQr) {
      const lanParsed = parseLanPairingUri(trimmed);
      await this.connectLanHost({
        host: lanParsed.host,
        port: lanParsed.port,
        token: lanParsed.token ?? '',
        name: lanParsed.name,
        deviceId: lanParsed.deviceId
      });
      return null;
    }

    const parsed = parseDesktopPairingQr(trimmed);
    this.setServerUrl(parsed.serverUrl);
    if (parsed.pairingToken) {
      const session = await this.cloudApi.redeemPairingToken(
        parsed.pairingToken,
        this.snapshot.deviceName
      );
      this.setAuthSession(session);
      if (parsed.targetDeviceId) {
        await this.selectNode(parsed.targetDeviceId);
      }
      return session;
    }
    return null;
  }

  async refreshAccountDevices(): Promise<CloudDeviceSummary[]> {
    const auth = this.snapshot.authSession;
    if (!auth) {
      return [];
    }
    try {
      const devices = await this.cloudApi.listDevices(auth.accessToken);
      this.cloudRelayDevices = devices;
      const sortedAccountDevices = sortDevicesOnlineFirst(devices);
      const combinedHosts = this.buildCombinedHostDevices(devices, this.snapshot.lanHosts);
      this.updateSnapshot({
        accountDevices: sortedAccountDevices,
        hostDevices: combinedHosts
      });
      return sortedAccountDevices;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_NETWORK');
      this.raiseUiError(code);
      throw err;
    }
  }

  async revokeAccountDevice(targetDeviceId: string): Promise<void> {
    const trimmedId = targetDeviceId.trim();
    if (!trimmedId || trimmedId === this.snapshot.deviceId) {
      throw new Error('Cannot revoke the current active mobile device');
    }
    const auth = this.snapshot.authSession;
    if (!auth) {
      this.raiseUiError('ERR_AUTH_FAILED');
      throw new Error('Sign in before managing account devices');
    }
    await this.cloudApi.revokeDevice(auth.accessToken, trimmedId);
    this.cloudRelayDevices = this.cloudRelayDevices.filter((d) => d.deviceId !== trimmedId);
    const nextAccountDevices = this.snapshot.accountDevices.filter(
      (d) => d.deviceId !== trimmedId
    );
    const nextHosts = this.buildCombinedHostDevices(
      this.cloudRelayDevices,
      this.snapshot.lanHosts
    );
    const nextSelected =
      this.snapshot.selectedNodeId === trimmedId
        ? POCKET_DIRECT_NODE_ID
        : this.snapshot.selectedNodeId;

    this.recordLog('auth', 'info', `Revoked logged-in device ${trimmedId}`);
    this.updateSnapshot({
      accountDevices: nextAccountDevices,
      hostDevices: nextHosts,
      selectedNodeId: nextSelected
    });
  }

  async checkAndroidAppUpdate(
    currentVersion: string = MOBILE_APP_VERSION
  ): Promise<AndroidReleaseUpdateInfo> {
    try {
      const info = await checkGitHubAndroidRelease(currentVersion, this.fetchImpl);
      this.recordLog(
        'sync',
        'info',
        info.hasUpdate
          ? `New Android release available: v${info.latestVersion}`
          : `Android app is up to date (v${info.currentVersion})`
      );
      this.updateSnapshot({ latestUpdateInfo: info }, false);
      return info;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_NETWORK');
      this.recordLog(
        'sync',
        'warn',
        'Android update check failed',
        err instanceof Error ? err.message : String(err)
      );
      this.raiseUiError(code);
      throw err;
    }
  }

  async logout(): Promise<void> {
    const existing = this.snapshot.authSession;
    if (existing) {
      await this.cloudApi.logout(existing.accessToken, this.snapshot.deviceId).catch(() => undefined);
    }
    this.relayClient.disconnect();
    this.e2eePassphrase = undefined;
    this.derivedKeyCache.clear();
    this.cloudRelayDevices = [];
    const nextHosts = this.buildCombinedHostDevices([], this.snapshot.lanHosts);
    const nextSelected = this.isLanNode(this.snapshot.selectedNodeId)
      ? this.snapshot.selectedNodeId
      : POCKET_DIRECT_NODE_ID;

    this.updateSnapshot({
      authSession: null,
      e2eeUnlocked: false,
      relayState: 'disconnected',
      accountDevices: [],
      hostDevices: nextHosts,
      selectedNodeId: nextSelected
    });
  }

  // ---------------------------------------------------------------------------
  // v0.8 Lock-Free Outbox, Per-Item LWW & Stripped Conversation Delta Sync
  // (with automatic legacy v0.7 `/v1/sync` fallback)
  // ---------------------------------------------------------------------------

  private async getOrDeriveKeyMaterial(
    passphrase: string,
    kdfSaltBase64?: string
  ): Promise<DerivedE2eeKeyMaterial> {
    if (kdfSaltBase64) {
      const cached = this.derivedKeyCache.get(kdfSaltBase64);
      if (cached) {
        return cached;
      }
    }
    const derived = await deriveE2eeKeyMaterial(passphrase, kdfSaltBase64);
    this.derivedKeyCache.set(derived.kdfSaltBase64, derived);
    return derived;
  }

  private shouldAcceptIncomingLww(record: {
    itemKind: CloudSyncItemKind;
    itemKey: string;
    calibratedTsMs: number;
    deviceId: string;
  }): boolean {
    const compositeKey = `${record.itemKind}:${record.itemKey}`;
    const local = this.snapshot.itemTimestamps[compositeKey];
    if (!local) {
      return true;
    }
    return (
      record.calibratedTsMs > local.ts ||
      (record.calibratedTsMs === local.ts && record.deviceId >= local.deviceId)
    );
  }

  private applyDecryptedLwwItem(
    record: {
      itemKind: CloudSyncItemKind;
      itemKey: string;
      calibratedTsMs: number;
      deviceId: string;
      deleted?: boolean;
    },
    rawPayload: unknown
  ): void {
    if (!this.shouldAcceptIncomingLww(record)) {
      this.recordLog(
        'sync',
        'info',
        `Ignored stale LWW packet ${record.itemKind}:${record.itemKey} (ts=${record.calibratedTsMs})`
      );
      return;
    }

    const compositeKey = `${record.itemKind}:${record.itemKey}`;
    const nextTimestamps: Record<string, LwwItemTimestampEntry> = {
      ...this.snapshot.itemTimestamps,
      [compositeKey]: {
        ts: record.calibratedTsMs,
        deviceId: record.deviceId
      }
    };

    if (record.itemKind === 'provider') {
      const nextCreds = { ...this.snapshot.directCredentials };
      const slotId = record.itemKey as DirectVendorSlotId;
      const payload = rawPayload as Partial<SyncedProviderItemPayload> | undefined;
      if (record.deleted || payload?.deleted || !payload?.apiKey) {
        delete nextCreds[slotId];
      } else {
        nextCreds[slotId] = {
          slotId,
          provider: payload.provider ?? 'openai-compat',
          dialect: payload.dialect ?? 'openai-standard',
          apiKey: payload.apiKey,
          baseUrl: payload.baseUrl || DEFAULT_VENDOR_BASE_URLS[slotId],
          updatedAt: record.calibratedTsMs
        };
      }
      this.updateSnapshot(
        {
          onboardingDismissed:
            this.snapshot.onboardingDismissed || Object.keys(nextCreds).length > 0,
          itemTimestamps: nextTimestamps,
          directCredentials: nextCreds
        },
        false
      );
      return;
    }

    if (record.itemKind === 'model') {
      const payload = rawPayload as MobileDirectModelSpec | undefined;
      let nextModels = [...this.snapshot.directModels];
      if (record.deleted) {
        nextModels = nextModels.filter((m) => m.modelId !== record.itemKey);
      } else if (payload?.modelId) {
        const idx = nextModels.findIndex((m) => m.modelId === payload.modelId);
        if (idx >= 0) {
          nextModels[idx] = payload;
        } else {
          nextModels.unshift(payload);
        }
      }
      this.updateSnapshot(
        {
          itemTimestamps: nextTimestamps,
          directModels: nextModels
        },
        false
      );
      return;
    }

    if (record.itemKind === 'skill') {
      const payload = rawPayload as SyncedSkillEntry | undefined;
      let nextSkills = [...this.snapshot.globalSkills];
      if (record.deleted) {
        nextSkills = nextSkills.filter(
          (sk) => sk.slug !== record.itemKey && sk.id !== record.itemKey
        );
      } else if (payload?.name && typeof payload.content === 'string') {
        const slug = payload.slug || record.itemKey;
        const entry: SyncedSkillEntry = {
          id: payload.id ?? `global:${slug}`,
          slug,
          name: payload.name,
          description: payload.description ?? '',
          enabled: payload.enabled ?? true,
          content: payload.content,
          updatedAt: record.calibratedTsMs
        };
        const idx = nextSkills.findIndex((sk) => sk.slug === slug || sk.id === entry.id);
        if (idx >= 0) {
          nextSkills[idx] = entry;
        } else {
          nextSkills.unshift(entry);
        }
      }
      this.updateSnapshot(
        {
          itemTimestamps: nextTimestamps,
          globalSkills: nextSkills
        },
        false
      );
      return;
    }

    if (record.itemKind === 'memory') {
      const payload = rawPayload as Partial<SyncedMemoryItemPayload> | undefined;
      const content = record.deleted ? '' : (payload?.content ?? '');
      this.updateSnapshot(
        {
          itemTimestamps: nextTimestamps,
          globalMemory: content,
          globalMemoryUpdatedAt: record.calibratedTsMs
        },
        false
      );
      return;
    }

    if (record.itemKind === 'preference') {
      const payload = rawPayload as Partial<SyncedPreferenceItemPayload> | undefined;
      const key = payload?.key ?? record.itemKey;
      const val = payload?.value;
      const prefPatch: Partial<MobileStoreSnapshot> = {
        itemTimestamps: nextTimestamps
      };
      if (
        (key === 'themePreference' || key === 'theme') &&
        (val === 'system' || val === 'dark' || val === 'light')
      ) {
        prefPatch.themePreference = val;
      } else if (
        key === 'themeTint' &&
        (val === 'graphite' || val === 'mist' || val === 'paper' || val === 'oled')
      ) {
        prefPatch.themeTint = val;
      } else if (key === 'fontScalePreset' && (val === 'normal' || val === 'large')) {
        prefPatch.fontScalePreset = val;
      } else if (key === 'compactMode' && typeof val === 'boolean') {
        prefPatch.compactMode = val;
      } else if (
        (key === 'localePreference' || key === 'locale') &&
        (val === 'system' || val === 'zh-CN' || val === 'en')
      ) {
        prefPatch.localePreference = val;
      } else if (key === 'hapticsEnabled' && typeof val === 'boolean') {
        prefPatch.hapticsEnabled = val;
      } else if (key === 'pushNotifications' && val && typeof val === 'object') {
        prefPatch.pushNotifications = {
          ...this.snapshot.pushNotifications,
          ...(val as Partial<MobileNotificationPreferences>)
        };
      }
      this.updateSnapshot(prefPatch, false);
      return;
    }

    if (record.itemKind === 'conversation_meta') {
      const meta = rawPayload as Partial<SyncedConversationMetaPayload> | undefined;
      const convId = meta?.conversationId ?? record.itemKey;
      const nextRemoteGen = { ...this.snapshot.remoteGeneratingBySessionId };

      if (record.deleted || meta?.archived) {
        delete nextRemoteGen[convId];
        const remaining = this.snapshot.standaloneSessions.filter((s) => s.sessionId !== convId);
        const sessions =
          remaining.length > 0 ? remaining : [createInitialStandaloneSession(this.nowFn())];
        const nextActive = sessions.some(
          (s) => s.sessionId === this.snapshot.activeStandaloneSessionId
        )
          ? this.snapshot.activeStandaloneSessionId
          : sessions[0]!.sessionId;
        this.updateSnapshot(
          {
            itemTimestamps: nextTimestamps,
            standaloneSessions: sessions,
            activeStandaloneSessionId: nextActive,
            remoteGeneratingBySessionId: nextRemoteGen
          },
          false
        );
        return;
      }

      const existingIdx = this.snapshot.standaloneSessions.findIndex(
        (s) => s.sessionId === convId
      );
      const nextSessions = [...this.snapshot.standaloneSessions];
      if (existingIdx >= 0) {
        const prev = nextSessions[existingIdx]!;
        nextSessions[existingIdx] = {
          ...prev,
          title: meta?.title || prev.title,
          modelId: meta?.modelId || prev.modelId,
          reasoningEffort:
            (meta?.reasoningEffort as ReasoningEffortLevel | undefined) ?? prev.reasoningEffort,
          updatedAt: Math.max(prev.updatedAt, meta?.updatedAtMs ?? record.calibratedTsMs)
        };
      } else {
        nextSessions.push({
          sessionId: convId,
          title: meta?.title || 'Synced Conversation',
          modelId: meta?.modelId || 'deepseek-reasoner',
          reasoningEffort:
            (meta?.reasoningEffort as ReasoningEffortLevel | undefined) ?? 'medium',
          messages: [],
          artifacts: [],
          createdAt: meta?.createdAtMs ?? record.calibratedTsMs,
          updatedAt: meta?.updatedAtMs ?? record.calibratedTsMs
        });
      }
      nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
      this.updateSnapshot(
        {
          itemTimestamps: nextTimestamps,
          standaloneSessions: nextSessions
        },
        false
      );
    }
  }

  private applyDecryptedConversationEvent(
    record: {
      eventId: string;
      conversationId: string;
      eventType: CloudSyncConversationEventType;
      calibratedTsMs: number;
      deviceId: string;
    },
    rawPayload: unknown
  ): void {
    if (this.seenSyncEventIds.has(record.eventId)) {
      return;
    }
    this.seenSyncEventIds.add(record.eventId);

    const convId = record.conversationId;
    const nextRemoteGen = { ...this.snapshot.remoteGeneratingBySessionId };

    if (record.eventType === 'conversation.deleted') {
      delete nextRemoteGen[convId];
      const remaining = this.snapshot.standaloneSessions.filter((s) => s.sessionId !== convId);
      const sessions =
        remaining.length > 0 ? remaining : [createInitialStandaloneSession(this.nowFn())];
      const nextActive = sessions.some(
        (s) => s.sessionId === this.snapshot.activeStandaloneSessionId
      )
        ? this.snapshot.activeStandaloneSessionId
        : sessions[0]!.sessionId;
      this.updateSnapshot(
        {
          standaloneSessions: sessions,
          activeStandaloneSessionId: nextActive,
          remoteGeneratingBySessionId: nextRemoteGen
        },
        false
      );
      return;
    }

    const payload = rawPayload as Partial<SyncedConversationMessagePayload> | undefined;
    if (!payload || typeof payload.text !== 'string') {
      return;
    }

    const msgId = payload.messageId || record.eventId;
    const ts = payload.calibratedTsMs ?? record.calibratedTsMs;
    const srcDevice = payload.sourceDeviceId || record.deviceId;
    const role: 'user' | 'assistant' =
      record.eventType === 'message.user' ? 'user' : 'assistant';

    if (role === 'user' && srcDevice !== this.snapshot.deviceId) {
      nextRemoteGen[convId] = {
        deviceId: srcDevice,
        sinceMs: ts
      };
    } else if (role === 'assistant') {
      delete nextRemoteGen[convId];
    }

    const nextSessions = [...this.snapshot.standaloneSessions];
    let sessionIdx = nextSessions.findIndex((s) => s.sessionId === convId);
    if (sessionIdx < 0) {
      const autoTitle =
        role === 'user' && payload.text.trim()
          ? payload.text.trim().slice(0, 40)
          : 'Synced Conversation';
      nextSessions.push({
        sessionId: convId,
        title: autoTitle,
        modelId: payload.modelId || 'deepseek-reasoner',
        reasoningEffort: 'medium',
        messages: [],
        artifacts: [],
        createdAt: ts,
        updatedAt: ts
      });
      sessionIdx = nextSessions.length - 1;
    }

    const targetSession = nextSessions[sessionIdx]!;
    if (!targetSession.messages.some((m) => m.id === msgId)) {
      const syncedMsg: MobileChatMessage = {
        id: msgId,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convId,
        runId: `sync_${record.eventId}`,
        role,
        turn: targetSession.messages.length + 1,
        text: payload.text,
        ...(payload.modelId ? { modelId: payload.modelId } : {}),
        createdAt: ts,
        calibratedTsMs: ts,
        sourceDeviceId: srcDevice
      };
      const sortedMessages = sortMessagesDeterministically([
        ...targetSession.messages,
        syncedMsg
      ]);
      const nextTitle =
        (targetSession.title === 'New Conversation' ||
          targetSession.title === 'Synced Conversation') &&
        role === 'user' &&
        payload.text.trim()
          ? payload.text.trim().slice(0, 40)
          : targetSession.title;

      nextSessions[sessionIdx] = {
        ...targetSession,
        title: nextTitle,
        messages: sortedMessages,
        artifacts: rebuildSessionArtifacts(sortedMessages),
        updatedAt: Math.max(targetSession.updatedAt, ts)
      };
    }

    nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
    this.updateSnapshot(
      {
        onboardingDismissed: true,
        standaloneSessions: nextSessions,
        remoteGeneratingBySessionId: nextRemoteGen
      },
      false
    );
  }

  private enqueuePreLoginStateIntoOutbox(): void {
    const ts = this.calibratedNowMs();

    for (const [slotId, cred] of Object.entries(this.snapshot.directCredentials)) {
      if (!cred?.apiKey) continue;
      const key = `provider:${slotId}`;
      if (!this.snapshot.itemTimestamps[key] && !this.outboxItems.has(key)) {
        this.recordLocalLwwAndEnqueue({
          itemKind: 'provider',
          itemKey: slotId,
          payload: cred,
          calibratedTsMs: cred.updatedAt || ts
        });
      }
    }

    for (const sk of this.snapshot.globalSkills) {
      const key = `skill:${sk.slug}`;
      if (!this.snapshot.itemTimestamps[key] && !this.outboxItems.has(key)) {
        this.recordLocalLwwAndEnqueue({
          itemKind: 'skill',
          itemKey: sk.slug,
          payload: sk,
          calibratedTsMs: sk.updatedAt || ts
        });
      }
    }

    if (
      this.snapshot.globalMemory.trim() &&
      !this.snapshot.itemTimestamps['memory:global'] &&
      !this.outboxItems.has('memory:global')
    ) {
      this.recordLocalLwwAndEnqueue({
        itemKind: 'memory',
        itemKey: 'global',
        payload: {
          content: this.snapshot.globalMemory,
          updatedAt: this.snapshot.globalMemoryUpdatedAt || ts
        } satisfies SyncedMemoryItemPayload,
        calibratedTsMs: this.snapshot.globalMemoryUpdatedAt || ts
      });
    }

    for (const session of this.snapshot.standaloneSessions) {
      if (session.messages.length === 0) continue;
      const metaKey = `conversation_meta:${session.sessionId}`;
      if (!this.snapshot.itemTimestamps[metaKey] && !this.outboxItems.has(metaKey)) {
        this.recordLocalLwwAndEnqueue({
          itemKind: 'conversation_meta',
          itemKey: session.sessionId,
          payload: this.buildConversationMetaPayload(session, session.updatedAt || ts),
          calibratedTsMs: session.updatedAt || ts
        });
      }
      for (const msg of session.messages) {
        if (msg.role !== 'user' && msg.role !== 'assistant') continue;
        if (msg.streaming || this.syncedLocalMessageIds.has(msg.id)) continue;
        this.syncedLocalMessageIds.add(msg.id);
        const msgTs = msg.calibratedTsMs ?? msg.createdAt;
        // Strip thinking & toolSteps from assistant messages per v0.8 noise-reduction spec!
        this.enqueueConversationEvent({
          eventId: msg.id,
          conversationId: session.sessionId,
          eventType: msg.role === 'user' ? 'message.user' : 'message.assistant_result',
          calibratedTsMs: msgTs,
          payload: {
            messageId: msg.id,
            conversationId: session.sessionId,
            role: msg.role,
            text: msg.text,
            ...(msg.modelId ? { modelId: msg.modelId } : {}),
            calibratedTsMs: msgTs,
            sourceDeviceId: msg.sourceDeviceId ?? this.snapshot.deviceId
          } satisfies SyncedConversationMessagePayload
        });
      }
    }
  }

  async pushOutboxDeltas(): Promise<void> {
    if (this.deltaPushInFlight) {
      return this.deltaPushInFlight;
    }
    const auth = this.snapshot.authSession;
    const passphrase = this.e2eePassphrase;
    if (!auth || !passphrase) {
      return;
    }
    if (this.outboxItems.size === 0 && this.outboxEvents.length === 0) {
      return;
    }

    this.deltaPushInFlight = (async () => {
      try {
        while (this.outboxItems.size > 0 || this.outboxEvents.length > 0) {
          const currentAuth = this.snapshot.authSession;
          const currentPass = this.e2eePassphrase;
          if (!currentAuth || !currentPass) {
            break;
          }
          const keyMaterial = await this.getOrDeriveKeyMaterial(
            currentPass,
            this.snapshot.kdfSaltBase64
          );
          const batchItems = Array.from(this.outboxItems.entries());
          const batchEvents = [...this.outboxEvents];

          const encryptedItems: CloudSyncItemPushInput[] = [];
          for (const [, intent] of batchItems) {
            const envelope = await encryptE2eeEnvelope(intent.payload, {
              passphrase: currentPass,
              deviceId: intent.deviceId,
              kdfSaltBase64: keyMaterial.kdfSaltBase64,
              cachedKey: keyMaterial,
              revision: 1,
              now: intent.calibratedTsMs
            });
            encryptedItems.push({
              itemKind: intent.itemKind,
              itemKey: intent.itemKey,
              calibratedTsMs: intent.calibratedTsMs,
              deviceId: intent.deviceId,
              ...(intent.deleted ? { deleted: true } : {}),
              envelope
            });
          }

          const encryptedEvents: CloudSyncEventPushInput[] = [];
          for (const ev of batchEvents) {
            const envelope = await encryptE2eeEnvelope(ev.payload, {
              passphrase: currentPass,
              deviceId: ev.deviceId,
              kdfSaltBase64: keyMaterial.kdfSaltBase64,
              cachedKey: keyMaterial,
              revision: 1,
              now: ev.calibratedTsMs
            });
            encryptedEvents.push({
              eventId: ev.eventId,
              conversationId: ev.conversationId,
              eventType: ev.eventType,
              calibratedTsMs: ev.calibratedTsMs,
              deviceId: ev.deviceId,
              envelope
            });
          }

          const res = await this.cloudApi.pushDelta(currentAuth.accessToken, {
            deviceId: this.snapshot.deviceId,
            clientSentAtMs: this.calibratedNowMs(),
            ...(encryptedItems.length > 0 ? { items: encryptedItems } : {}),
            ...(encryptedEvents.length > 0 ? { events: encryptedEvents } : {})
          });

          this.applyServerTimeSample(res.serverTimeMs);

          // Remove acknowledged items (unless mutated again while push was in flight) and pushed events.
          for (const [compositeKey, pushedIntent] of batchItems) {
            const current = this.outboxItems.get(compositeKey);
            if (current === pushedIntent) {
              this.outboxItems.delete(compositeKey);
            }
          }
          const pushedEventIds = new Set(batchEvents.map((e) => e.eventId));
          for (let i = this.outboxEvents.length - 1; i >= 0; i -= 1) {
            const ev = this.outboxEvents[i];
            if (ev && pushedEventIds.has(ev.eventId)) {
              this.outboxEvents.splice(i, 1);
            }
          }

          const nextSeq = Math.max(this.snapshot.syncCursorSeq, res.latestSeq);
          this.updateSnapshot({
            kdfSaltBase64: keyMaterial.kdfSaltBase64,
            keyFingerprint: keyMaterial.keyFingerprint,
            syncCursorSeq: nextSeq,
            pendingOutboxCount: this.computeOutboxCount(),
            lastSyncedAt: this.calibratedNowMs()
          });
        }
      } finally {
        this.deltaPushInFlight = null;
      }
    })();

    return this.deltaPushInFlight;
  }

  async pullRemoteDeltas(): Promise<{
    latestSeq: number;
    appliedItems: number;
    appliedEvents: number;
    canonicalSaltBase64?: string;
    canonicalFingerprint?: string;
  }> {
    const auth = this.snapshot.authSession;
    const passphrase = this.e2eePassphrase;
    if (!auth || !passphrase) {
      throw new Error('Cloud session and unlocked E2EE passphrase are required to pull deltas.');
    }

    let cursor = this.snapshot.syncCursorSeq;
    let totalItems = 0;
    let totalEvents = 0;
    let canonicalSaltBase64 = this.snapshot.kdfSaltBase64;
    let canonicalFingerprint = this.snapshot.keyFingerprint;

    while (true) {
      const page = await this.cloudApi.pullDelta(auth.accessToken, cursor, 200);
      this.applyServerTimeSample(page.serverTimeMs);

      // Phase 1: Decrypt & verify ALL envelopes in page before mutating local state!
      const decryptedItems: Array<{ record: CloudSyncItemRecord; payload: unknown }> = [];
      for (const item of page.items ?? []) {
        const keyMat = await this.getOrDeriveKeyMaterial(passphrase, item.envelope.kdfSaltBase64);
        const payload = await decryptE2eeEnvelope<unknown>(item.envelope, passphrase, {
          cachedKey: keyMat
        });
        if (!canonicalSaltBase64) {
          canonicalSaltBase64 = item.envelope.kdfSaltBase64;
          canonicalFingerprint = item.envelope.keyFingerprint;
        }
        decryptedItems.push({ record: item, payload });
      }

      const decryptedEvents: Array<{ record: CloudSyncEventRecord; payload: unknown }> = [];
      for (const ev of page.events ?? []) {
        const keyMat = await this.getOrDeriveKeyMaterial(passphrase, ev.envelope.kdfSaltBase64);
        const payload = await decryptE2eeEnvelope<unknown>(ev.envelope, passphrase, {
          cachedKey: keyMat
        });
        if (!canonicalSaltBase64) {
          canonicalSaltBase64 = ev.envelope.kdfSaltBase64;
          canonicalFingerprint = ev.envelope.keyFingerprint;
        }
        decryptedEvents.push({ record: ev, payload });
      }

      // Phase 2: Apply LWW items & lock-free conversation events
      for (const entry of decryptedItems) {
        this.applyDecryptedLwwItem(entry.record, entry.payload);
        totalItems += 1;
      }
      for (const entry of decryptedEvents) {
        this.applyDecryptedConversationEvent(entry.record, entry.payload);
        totalEvents += 1;
      }

      cursor = Math.max(cursor, page.latestSeq);
      this.updateSnapshot({ syncCursorSeq: cursor }, false);

      if (!page.hasMore || (page.items.length === 0 && page.events.length === 0)) {
        break;
      }
    }

    this.updateSnapshot({
      syncCursorSeq: cursor,
      ...(canonicalSaltBase64 ? { kdfSaltBase64: canonicalSaltBase64 } : {}),
      ...(canonicalFingerprint ? { keyFingerprint: canonicalFingerprint } : {}),
      lastSyncedAt: this.calibratedNowMs()
    });

    return {
      latestSeq: cursor,
      appliedItems: totalItems,
      appliedEvents: totalEvents,
      canonicalSaltBase64,
      canonicalFingerprint
    };
  }

  async ingestSyncDeltaFrame(
    frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>
  ): Promise<void> {
    this.applyServerTimeSample(frame.serverTimeMs);
    const passphrase = this.e2eePassphrase;
    if (!passphrase) {
      return;
    }

    for (const item of frame.items ?? []) {
      const keyMat = await this.getOrDeriveKeyMaterial(passphrase, item.envelope.kdfSaltBase64);
      const payload = await decryptE2eeEnvelope<unknown>(item.envelope, passphrase, {
        cachedKey: keyMat
      });
      this.applyDecryptedLwwItem(item, payload);
    }

    for (const ev of frame.events ?? []) {
      const keyMat = await this.getOrDeriveKeyMaterial(passphrase, ev.envelope.kdfSaltBase64);
      const payload = await decryptE2eeEnvelope<unknown>(ev.envelope, passphrase, {
        cachedKey: keyMat
      });
      this.applyDecryptedConversationEvent(ev, payload);
    }

    const nextSeq = Math.max(this.snapshot.syncCursorSeq, frame.latestSeq);
    this.updateSnapshot({
      syncCursorSeq: nextSeq,
      lastSyncedAt: this.calibratedNowMs()
    });
  }

  private async flushAndPullDeltasBestEffort(): Promise<void> {
    if (!this.snapshot.authSession || !this.e2eePassphrase) {
      return;
    }
    try {
      await this.pullRemoteDeltas();
      await this.pushOutboxDeltas();
    } catch {
      // Fallback to legacy domain sync if connected to a v0.7 server without /v1/delta/*
      await this.syncAllDomains().catch(() => undefined);
    }
  }

  /**
   * Unlocks zero-knowledge E2EE sync with the user's master passphrase.
   * Uses v0.8 lock-free `/v1/delta/pull` + `/v1/delta/push` as primary, falling back seamlessly
   * to legacy 4-domain `/v1/sync` when connected to a pre-v0.8 cloud server.
   */
  async unlockE2eeAndSync(passphrase: string): Promise<{
    keyFingerprint: string;
    syncedDomains: CloudSyncDomain[];
  }> {
    if (!this.snapshot.authSession) {
      this.raiseUiError('ERR_AUTH_FAILED');
      throw new Error('Sign in to your Fugue account before unlocking E2EE sync.');
    }

    this.derivedKeyCache.clear();
    const initialDerived = await this.getOrDeriveKeyMaterial(
      passphrase,
      this.snapshot.kdfSaltBase64
    );
    this.e2eePassphrase = passphrase;

    try {
      // Best-effort NTP clock calibration (non-fatal if /v1/time is omitted in lightweight mocks).
      await this.calibrateClockWithServer().catch(() => undefined);

      let usedDeltaPipeline = false;
      try {
        this.updateSnapshot({ syncInFlight: true }, false);
        const pulled = await this.pullRemoteDeltas();
        usedDeltaPipeline = true;

        const activeSalt = pulled.canonicalSaltBase64 ?? initialDerived.kdfSaltBase64;
        const activeKeyMat = await this.getOrDeriveKeyMaterial(passphrase, activeSalt);
        this.updateSnapshot(
          {
            kdfSaltBase64: activeKeyMat.kdfSaltBase64,
            keyFingerprint: activeKeyMat.keyFingerprint
          },
          false
        );

        this.enqueuePreLoginStateIntoOutbox();
        await this.pushOutboxDeltas();

        this.recordLog(
          'sync',
          'info',
          `Unlocked E2EE v0.8 delta sync (seq=${this.snapshot.syncCursorSeq})`
        );
        this.updateSnapshot({
          e2eeUnlocked: true,
          kdfSaltBase64: activeKeyMat.kdfSaltBase64,
          keyFingerprint: activeKeyMat.keyFingerprint,
          lastSyncedAt: this.calibratedNowMs(),
          syncInFlight: false,
          lastUiError: undefined,
          lastBannerError: undefined
        });

        return {
          keyFingerprint: activeKeyMat.keyFingerprint,
          syncedDomains: [...MOBILE_CLOUD_SYNC_DOMAINS]
        };
      } catch (deltaErr) {
        if (deltaErr instanceof E2eeCryptoError || usedDeltaPipeline) {
          throw deltaErr;
        }
        // Pre-v0.8 server without `/v1/delta/pull`: clear pending outbox and run 4-domain `/v1/sync`.
        this.outboxItems.clear();
        this.outboxEvents.length = 0;
        const syncedDomains = await this.syncAllDomains(
          initialDerived.kdfSaltBase64,
          initialDerived.keyFingerprint
        );
        return {
          keyFingerprint: this.snapshot.keyFingerprint ?? initialDerived.keyFingerprint,
          syncedDomains
        };
      }
    } catch (err) {
      this.e2eePassphrase = undefined;
      this.derivedKeyCache.clear();
      const code = this.classifyErrorCode(err, 'ERR_E2EE_PASSPHRASE');
      this.updateSnapshot({ e2eeUnlocked: false, syncInFlight: false });
      this.raiseUiError(code);
      throw err;
    }
  }

  async syncAllDomains(
    initialSaltBase64?: string,
    initialFingerprint?: string
  ): Promise<CloudSyncDomain[]> {
    const auth = this.snapshot.authSession;
    const passphrase = this.e2eePassphrase;
    if (!auth || !passphrase) {
      throw new Error('Cloud session and unlocked E2EE passphrase are required to sync.');
    }

    this.updateSnapshot({ syncInFlight: true }, false);

    try {
      const pulled = await this.cloudApi.pullSyncEnvelopes(auth.accessToken);
      const remoteItems = pulled?.items ?? {};

      let activeSaltBase64 = initialSaltBase64 ?? this.snapshot.kdfSaltBase64;
      let activeFingerprint = initialFingerprint ?? this.snapshot.keyFingerprint;

      // Phase 1: Decrypt and verify ALL existing remote envelopes before mutating local state.
      const decryptedRemote = new Map<
        CloudSyncDomain,
        { envelope: E2eeEncryptedEnvelope; payload: unknown }
      >();

      for (const domain of MOBILE_CLOUD_SYNC_DOMAINS) {
        const env = remoteItems[domain];
        if (!env) continue;
        const keyMat = await this.getOrDeriveKeyMaterial(passphrase, env.kdfSaltBase64);
        const payload = await decryptE2eeEnvelope<unknown>(env, passphrase, {
          cachedKey: keyMat
        });
        activeSaltBase64 = env.kdfSaltBase64;
        activeFingerprint = env.keyFingerprint;
        decryptedRemote.set(domain, { envelope: env, payload });
      }

      const activeKeyMat = await this.getOrDeriveKeyMaterial(passphrase, activeSaltBase64);
      activeSaltBase64 = activeKeyMat.kdfSaltBase64;
      activeFingerprint = activeKeyMat.keyFingerprint;

      // Phase 2: Non-destructively merge remote payloads with local pre-login/offline data!
      for (const [domain, entry] of decryptedRemote.entries()) {
        this.mergeIncomingDomainPayload(domain, entry.payload);
      }

      // Phase 3: Encrypt & push merged snapshots across all 4 domains.
      const nextRevisions: Partial<Record<CloudSyncDomain, number>> = {
        ...this.snapshot.domainRevisions
      };
      const syncedDomains: CloudSyncDomain[] = [];

      for (const domain of MOBILE_CLOUD_SYNC_DOMAINS) {
        const remoteRev = decryptedRemote.get(domain)?.envelope.revision ?? 0;
        const localRev = nextRevisions[domain] ?? 0;
        const baseRevision = Math.max(remoteRev, localRev);
        const outboundPayload = this.buildOutboundDomainPayload(domain);

        const envelope = await encryptE2eeEnvelope(outboundPayload, {
          passphrase,
          deviceId: this.snapshot.deviceId,
          kdfSaltBase64: activeSaltBase64,
          cachedKey: activeKeyMat,
          revision: baseRevision + 1,
          now: this.calibratedNowMs()
        });

        const pushRes = await this.cloudApi.pushSyncEnvelope(auth.accessToken, {
          domain,
          ...(baseRevision > 0 ? { expectedRevision: baseRevision } : {}),
          envelope
        });

        if (!pushRes.ok && pushRes.conflictEnvelope) {
          const conflictKeyMat = await this.getOrDeriveKeyMaterial(
            passphrase,
            pushRes.conflictEnvelope.kdfSaltBase64
          );
          const conflictPayload = await decryptE2eeEnvelope<unknown>(
            pushRes.conflictEnvelope,
            passphrase,
            { cachedKey: conflictKeyMat }
          );
          this.mergeIncomingDomainPayload(domain, conflictPayload);
          const mergedRetryPayload = this.buildOutboundDomainPayload(domain);
          const retryRev = pushRes.conflictEnvelope.revision + 1;
          const retryEnv = await encryptE2eeEnvelope(mergedRetryPayload, {
            passphrase,
            deviceId: this.snapshot.deviceId,
            kdfSaltBase64: pushRes.conflictEnvelope.kdfSaltBase64,
            cachedKey: conflictKeyMat,
            revision: retryRev,
            now: this.calibratedNowMs()
          });
          const retryRes = await this.cloudApi.pushSyncEnvelope(auth.accessToken, {
            domain,
            expectedRevision: pushRes.conflictEnvelope.revision,
            envelope: retryEnv
          });
          nextRevisions[domain] = retryRes.revision ?? retryRev;
        } else {
          nextRevisions[domain] = pushRes.revision ?? baseRevision + 1;
        }

        syncedDomains.push(domain);
      }

      this.updateSnapshot({
        e2eeUnlocked: true,
        kdfSaltBase64: activeSaltBase64,
        keyFingerprint: activeFingerprint,
        domainRevisions: nextRevisions,
        lastSyncedAt: this.calibratedNowMs(),
        syncInFlight: false,
        lastUiError: undefined,
        lastBannerError: undefined
      });

      return syncedDomains;
    } catch (err) {
      const code = this.classifyErrorCode(err, 'ERR_E2EE_PASSPHRASE');
      this.updateSnapshot({ syncInFlight: false });
      this.raiseUiError(code);
      throw err;
    }
  }

  async syncDomain(domain: CloudSyncDomain): Promise<void> {
    const auth = this.snapshot.authSession;
    const passphrase = this.e2eePassphrase;
    if (!auth || !passphrase) {
      return;
    }
    const baseRevision = this.snapshot.domainRevisions[domain] ?? 0;
    const keyMat = await this.getOrDeriveKeyMaterial(passphrase, this.snapshot.kdfSaltBase64);
    const payload = this.buildOutboundDomainPayload(domain);
    const envelope = await encryptE2eeEnvelope(payload, {
      passphrase,
      deviceId: this.snapshot.deviceId,
      kdfSaltBase64: keyMat.kdfSaltBase64,
      cachedKey: keyMat,
      revision: baseRevision + 1,
      now: this.calibratedNowMs()
    });
    const res = await this.cloudApi.pushSyncEnvelope(auth.accessToken, {
      domain,
      ...(baseRevision > 0 ? { expectedRevision: baseRevision } : {}),
      envelope
    });
    this.updateSnapshot({
      domainRevisions: {
        ...this.snapshot.domainRevisions,
        [domain]: res.revision ?? baseRevision + 1
      },
      lastSyncedAt: this.calibratedNowMs()
    });
  }

  private mergeIncomingDomainPayload(domain: CloudSyncDomain, rawPayload: unknown): void {
    if (!rawPayload || typeof rawPayload !== 'object') {
      return;
    }

    if (domain === 'providers_and_models') {
      const payload = rawPayload as SyncedProvidersAndModelsPayload;
      const mergedCreds = { ...this.snapshot.directCredentials };

      if (Array.isArray(payload.credentials)) {
        for (const cred of payload.credentials) {
          if (!cred?.slotId || !cred.apiKey) continue;
          const local = mergedCreds[cred.slotId];
          if (!local || (cred.updatedAt ?? 0) >= local.updatedAt) {
            mergedCreds[cred.slotId] = cred;
          }
        }
      } else if (
        payload.credentials &&
        typeof payload.credentials === 'object' &&
        payload.credentials.accounts
      ) {
        for (const [accountId, acc] of Object.entries(payload.credentials.accounts)) {
          if (!acc?.apiKey) continue;
          const inferred = inferVendorSlotFromKey(accountId, acc.provider, acc.baseUrl);
          if (!mergedCreds[inferred.slotId]) {
            mergedCreds[inferred.slotId] = {
              slotId: inferred.slotId,
              provider: acc.provider,
              dialect: acc.dialect ?? inferred.dialect,
              apiKey: acc.apiKey,
              baseUrl: acc.baseUrl || DEFAULT_VENDOR_BASE_URLS[inferred.slotId],
              updatedAt: this.nowFn()
            };
          }
        }
      }

      if (payload.providerKeys) {
        for (const [accountId, entry] of Object.entries(payload.providerKeys)) {
          if (!entry?.apiKey) continue;
          const inferred = inferVendorSlotFromKey(
            accountId,
            entry.provider ?? 'openai-compat',
            entry.baseUrl
          );
          const local = mergedCreds[inferred.slotId];
          if (!local || (entry.updatedAt ?? this.nowFn()) >= local.updatedAt) {
            mergedCreds[inferred.slotId] = {
              slotId: inferred.slotId,
              provider: entry.provider ?? 'openai-compat',
              dialect: entry.dialect ?? inferred.dialect,
              apiKey: entry.apiKey,
              baseUrl: entry.baseUrl || DEFAULT_VENDOR_BASE_URLS[inferred.slotId],
              updatedAt: entry.updatedAt ?? this.nowFn()
            };
          }
        }
      }

      const modelMap = new Map<string, MobileDirectModelSpec>();
      for (const m of this.snapshot.directModels) {
        modelMap.set(m.modelId, m);
      }
      if (Array.isArray(payload.models)) {
        for (const m of payload.models) {
          if (m?.modelId) {
            modelMap.set(m.modelId, m);
          }
        }
      }
      if (Array.isArray(payload.configuredModels)) {
        for (const cm of payload.configuredModels) {
          if (!cm?.modelId || cm.enabled === false) continue;
          const inferred = inferVendorSlotFromKey(
            cm.providerId ?? cm.provider,
            cm.provider,
            cm.baseUrl
          );
          modelMap.set(cm.modelId, {
            modelId: cm.modelId,
            displayName: cm.displayName || cm.modelId,
            slotId: inferred.slotId,
            provider: cm.provider,
            dialect: cm.dialect,
            baseUrl: cm.baseUrl || DEFAULT_VENDOR_BASE_URLS[inferred.slotId],
            supportsThinking: cm.thinkingSupport !== 'none' && cm.thinkingSupport !== undefined,
            supportsVision: true,
            enabled: cm.enabled
          });
        }
      }

      this.updateSnapshot(
        {
          onboardingDismissed:
            this.snapshot.onboardingDismissed || Object.keys(mergedCreds).length > 0,
          directCredentials: mergedCreds,
          directModels: Array.from(modelMap.values())
        },
        false
      );
      return;
    }

    if (domain === 'skills_and_memory') {
      const payload = rawPayload as Partial<SyncedSkillsAndMemoryPayload>;
      const skillMap = new Map<string, SyncedSkillEntry>();
      for (const sk of this.snapshot.globalSkills) {
        skillMap.set(sk.slug, sk);
      }
      if (Array.isArray(payload.skills)) {
        for (const sk of payload.skills) {
          if (!sk?.name || typeof sk.content !== 'string') continue;
          const slug =
            sk.slug ||
            sk.name
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, '-');
          const existing = skillMap.get(slug);
          if (!existing || (sk.updatedAt ?? this.nowFn()) >= existing.updatedAt) {
            skillMap.set(slug, {
              id: sk.id ?? `global:${slug}`,
              slug,
              name: sk.name,
              description: sk.description ?? '',
              enabled: sk.enabled ?? true,
              content: sk.content,
              updatedAt: sk.updatedAt ?? this.nowFn()
            });
          }
        }
      }

      const incomingMemory =
        typeof payload.globalMemory === 'string' ? payload.globalMemory : '';
      const incomingMemTs = payload.globalMemoryUpdatedAt ?? this.nowFn();
      const shouldAdoptMemory =
        incomingMemory.trim().length > 0 &&
        (!this.snapshot.globalMemory.trim() ||
          incomingMemTs >= this.snapshot.globalMemoryUpdatedAt);

      this.updateSnapshot(
        {
          globalSkills: Array.from(skillMap.values()),
          ...(shouldAdoptMemory
            ? {
                globalMemory: incomingMemory,
                globalMemoryUpdatedAt: incomingMemTs
              }
            : {})
        },
        false
      );
      return;
    }

    if (domain === 'preferences') {
      const payload = rawPayload as SyncedPreferencesPayload;
      this.updateSnapshot(
        {
          ...(payload.theme ? { themePreference: payload.theme } : {}),
          ...(payload.themeTint ? { themeTint: payload.themeTint } : {}),
          ...(payload.fontScalePreset ? { fontScalePreset: payload.fontScalePreset } : {}),
          ...(typeof payload.compactMode === 'boolean'
            ? { compactMode: payload.compactMode }
            : {}),
          ...(payload.locale ? { localePreference: payload.locale } : {}),
          ...(typeof payload.hapticsEnabled === 'boolean'
            ? { hapticsEnabled: payload.hapticsEnabled }
            : {}),
          ...(payload.pushNotifications
            ? { pushNotifications: payload.pushNotifications }
            : {})
        },
        false
      );
      return;
    }

    if (domain === 'standalone_sessions') {
      const payload = rawPayload as SyncedStandaloneSessionsPayload;
      const byId = new Map<string, StandaloneMobileSession>();

      for (const local of this.snapshot.standaloneSessions) {
        if (local.messages.length > 0 || this.snapshot.standaloneSessions.length === 1) {
          byId.set(local.sessionId, local);
        }
      }

      const incomingList: StandaloneMobileSession[] = [];
      if (Array.isArray(payload.mobileSessions)) {
        incomingList.push(...payload.mobileSessions);
      }
      if (Array.isArray(payload.sessions)) {
        for (const item of payload.sessions) {
          if ('agent' in item && item.agent && Array.isArray(item.messages)) {
            incomingList.push(desktopRecordToMobileSession(item));
          } else if ('sessionId' in item && typeof item.sessionId === 'string') {
            incomingList.push(item);
          }
        }
      }

      for (const remote of incomingList) {
        const local = byId.get(remote.sessionId);
        if (
          !local ||
          remote.messages.length > local.messages.length ||
          (remote.messages.length === local.messages.length && remote.updatedAt > local.updatedAt)
        ) {
          byId.set(remote.sessionId, remote);
        }
      }

      const mergedSessions = Array.from(byId.values()).sort(
        (a, b) => b.updatedAt - a.updatedAt
      );
      if (mergedSessions.length > 0) {
        const activeStillExists = mergedSessions.some(
          (s) => s.sessionId === this.snapshot.activeStandaloneSessionId
        );
        this.updateSnapshot(
          {
            standaloneSessions: mergedSessions,
            activeStandaloneSessionId: activeStillExists
              ? this.snapshot.activeStandaloneSessionId
              : mergedSessions[0]!.sessionId
          },
          false
        );
      }
    }
  }

  private buildOutboundDomainPayload(domain: CloudSyncDomain): unknown {
    if (domain === 'providers_and_models') {
      const accounts: Record<
        string,
        {
          provider: ProviderFamily;
          dialect: ProviderDialect;
          apiKey: string;
          baseUrl?: string;
        }
      > = {};
      for (const [slotId, cred] of Object.entries(this.snapshot.directCredentials)) {
        if (!cred?.apiKey) continue;
        accounts[slotId] = {
          provider: cred.provider,
          dialect: cred.dialect,
          apiKey: cred.apiKey,
          ...(cred.baseUrl ? { baseUrl: cred.baseUrl } : {})
        };
      }

      const configuredModels: ProviderModelConfigItem[] = this.snapshot.directModels.map((m) => ({
        modelId: m.modelId,
        displayName: m.displayName,
        provider: m.provider,
        providerId: m.slotId,
        dialect: m.dialect,
        enabled: m.enabled,
        maxContextWindow: 128_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 8_192,
        trustDomain: 'public_cloud',
        ...(m.baseUrl ? { baseUrl: m.baseUrl } : {})
      }));

      return {
        credentials: { accounts },
        models: this.snapshot.directModels,
        configuredModels,
        updatedAt: this.calibratedNowMs()
      };
    }

    if (domain === 'skills_and_memory') {
      return {
        skills: this.snapshot.globalSkills.map((sk) => ({
          id: sk.id,
          slug: sk.slug,
          name: sk.name,
          description: sk.description,
          enabled: sk.enabled,
          content: sk.content,
          updatedAt: sk.updatedAt
        })),
        globalMemory: this.snapshot.globalMemory,
        globalMemoryUpdatedAt: this.snapshot.globalMemoryUpdatedAt
      };
    }

    if (domain === 'preferences') {
      return {
        theme: this.snapshot.themePreference,
        themeTint: this.snapshot.themeTint,
        fontScalePreset: this.snapshot.fontScalePreset,
        compactMode: this.snapshot.compactMode,
        locale: this.snapshot.localePreference,
        hapticsEnabled: this.snapshot.hapticsEnabled,
        pushNotifications: this.snapshot.pushNotifications,
        updatedAt: this.calibratedNowMs()
      };
    }

    const nonEmptySessions = this.snapshot.standaloneSessions.filter(
      (s) => s.messages.length > 0
    );
    return {
      sessions: nonEmptySessions.map(mobileSessionToDesktopRecord),
      mobileSessions: nonEmptySessions.map((s) => ({
        ...s,
        // v0.8 noise-reduction: strip verbose intermediate thinking & toolSteps from synced envelopes
        messages: s.messages.map((m) => {
          const { thinking: _thinking, toolSteps: _toolSteps, ...cleanMsg } = m;
          return cleanMsg;
        })
      })),
      updatedAt: this.calibratedNowMs()
    };
  }
}
