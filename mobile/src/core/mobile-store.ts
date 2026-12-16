import {
  BUILTIN_DIRECT_MODELS,
  DEFAULT_VENDOR_BASE_URLS,
  DirectProviderClient,
  inferDirectModelSpec
} from './direct-provider-client';
import {
  decryptE2eeEnvelope,
  deriveE2eeKeyMaterial,
  encryptE2eeEnvelope
} from './e2ee-crypto';
import {
  buildInteractionScopedKey,
  DEFAULT_CLOUD_SERVER_URL,
  extractArtifactsFromMarkdown,
  GENERAL_WORKSPACE_PROJECT_ID,
  MOBILE_CLOUD_SYNC_DOMAINS,
  POCKET_DIRECT_NODE_ID,
  summarizeDiffCounts,
  type AgentCreateRpcParams,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type CanonicalMessage,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type CloudAuthProvider,
  type CloudAuthSession,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudSyncDomain,
  type DesktopStandaloneSyncedRecord,
  type DirectVendorSlotId,
  type E2eeEncryptedEnvelope,
  type EventEnvelope,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileDiffEntry,
  type MobileDirectCredential,
  type MobileDirectModelSpec,
  type PendingToolApproval,
  type PersistedToolStep,
  type ProjectWorkspace,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type StandaloneMobileSession,
  type SwarmSessionSnapshot,
  type SyncedPreferencesPayload,
  type SyncedProvidersAndModelsPayload,
  type SyncedSkillEntry,
  type SyncedSkillsAndMemoryPayload,
  type SyncedStandaloneSessionsPayload,
  type UserChoiceRequest
} from './protocol-contracts';
import {
  CloudApiClient,
  HostRelayClient,
  normalizeCloudServerUrl,
  parseDesktopPairingQr,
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

export interface MobileStoreSnapshot {
  deviceId: string;
  deviceName: string;
  platform: Extract<CloudDevicePlatform, 'ios' | 'android'>;
  themePreference: 'system' | 'dark' | 'light';
  localePreference: 'system' | 'zh-CN' | 'en';
  hapticsEnabled: boolean;
  pushNotifications: MobileNotificationPreferences;

  // Cloud account & E2EE state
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

  // Dual-mode node selection
  selectedNodeId: string;
  hostDevices: CloudDeviceSummary[];
  hostWorkspaces: Record<string, HostNodeWorkspaceCache>;

  // Pocket Direct (local-first, no login required)
  directCredentials: Partial<Record<DirectVendorSlotId, MobileDirectCredential>>;
  directModels: MobileDirectModelSpec[];
  standaloneSessions: StandaloneMobileSession[];
  activeStandaloneSessionId: string;
  activeDirectStreaming: boolean;

  // Global synced skills & persistent memory
  globalSkills: SyncedSkillEntry[];
  globalMemory: string;
  globalMemoryUpdatedAt: number;

  // Per-target draft protection & background task badges
  draftsByTargetKey: Record<string, string>;
  unreadCountByTarget: Record<string, number>;
  totalUnreadCount: number;
  lastBannerError?: string;
}

export interface MobileStoreOptions {
  deviceId?: string;
  deviceName?: string;
  platform?: Extract<CloudDevicePlatform, 'ios' | 'android'>;
  serverUrl?: string;
  storage?: MobileStorageAdapter;
  fetchImpl?: MobileFetchLike;
  webSocketFactory?: WebSocketFactory;
  encryptRelayRpc?: boolean;
  autoReconnectRelay?: boolean;
  now?: () => number;
}

const STORAGE_STATE_KEY = 'fugue.mobile.state.v070';
const STORAGE_AUTH_KEY = 'fugue.mobile.session.v070';

function generateShortId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function createInitialStandaloneSession(now: number, modelId = 'deepseek-reasoner'): StandaloneMobileSession {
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

function mobileSessionToDesktopRecord(session: StandaloneMobileSession): DesktopStandaloneSyncedRecord {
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
      if (m.thinking) {
        blocks.push({ type: 'thinking', thinking: m.thinking });
      }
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
      blocks.push({ type: 'text', text: m.text });
      return {
        id: m.id,
        role: m.role,
        turnIndex: m.turn ?? idx + 1,
        blocks,
        createdAt: m.createdAt
      };
    });

  return { agent, messages };
}

function desktopRecordToMobileSession(record: DesktopStandaloneSyncedRecord): StandaloneMobileSession {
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
        createdAt: m.createdAt || record.agent.createdAt
      };
    });

  const artifacts: MobileArtifactItem[] = [];
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.text) {
      artifacts.push(...extractArtifactsFromMarkdown(msg.text, msg.id, msg.createdAt));
    }
  }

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

export class MobileStore {
  private snapshot: MobileStoreSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly storage: MobileStorageAdapter;
  private readonly cloudApi: CloudApiClient;
  private readonly relayClient: HostRelayClient;
  private readonly directClient: DirectProviderClient;
  private readonly nowFn: () => number;

  private e2eePassphrase: string | undefined;
  private activeDirectAbortController: AbortController | null = null;

  constructor(options?: MobileStoreOptions) {
    this.nowFn = options?.now ?? Date.now;
    const now = this.nowFn();
    const deviceId = options?.deviceId ?? generateShortId('mob');
    const platform = options?.platform ?? 'ios';
    const deviceName =
      options?.deviceName ?? (platform === 'ios' ? 'Fugue Go iPhone' : 'Fugue Go Android');
    const serverUrl = normalizeCloudServerUrl(options?.serverUrl ?? DEFAULT_CLOUD_SERVER_URL);

    this.storage = options?.storage ?? new InMemoryMobileStorage();
    this.cloudApi = new CloudApiClient({
      serverUrl,
      fetchImpl: options?.fetchImpl
    });
    this.directClient = new DirectProviderClient({
      fetchImpl: options?.fetchImpl
    });

    const initialSession = createInitialStandaloneSession(now);

    this.snapshot = {
      deviceId,
      deviceName,
      platform,
      themePreference: 'system',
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
      selectedNodeId: POCKET_DIRECT_NODE_ID,
      hostDevices: [],
      hostWorkspaces: {},
      directCredentials: {},
      directModels: [...BUILTIN_DIRECT_MODELS],
      standaloneSessions: [initialSession],
      activeStandaloneSessionId: initialSession.sessionId,
      activeDirectStreaming: false,
      globalSkills: [],
      globalMemory: '',
      globalMemoryUpdatedAt: 0,
      draftsByTargetKey: {},
      unreadCountByTarget: {},
      totalUnreadCount: 0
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
      },
      onPresenceUpdate: (devices) => {
        this.handlePresenceUpdate(devices);
      },
      onRemoteEvent: (sourceDeviceId, envelope) => {
        this.ingestRemoteEvent(sourceDeviceId, envelope);
      },
      onSyncUpdated: () => {
        if (this.snapshot.authSession && this.e2eePassphrase && !this.snapshot.syncInFlight) {
          void this.syncAllDomains().catch(() => undefined);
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

  getCloudApiClient(): CloudApiClient {
    return this.cloudApi;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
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
      totalUnreadCount: totalUnread
    };
    this.emit();
    if (persist) {
      void this.persistToStorage();
    }
  }

  async hydrateFromStorage(): Promise<void> {
    try {
      const rawState = await this.storage.getItem(STORAGE_STATE_KEY);
      const rawAuth = await this.storage.getItem(STORAGE_AUTH_KEY);
      const patch: Partial<MobileStoreSnapshot> = {};

      if (rawState) {
        const parsed = JSON.parse(rawState) as Partial<MobileStoreSnapshot>;
        if (parsed.themePreference) patch.themePreference = parsed.themePreference;
        if (parsed.localePreference) patch.localePreference = parsed.localePreference;
        if (typeof parsed.hapticsEnabled === 'boolean') patch.hapticsEnabled = parsed.hapticsEnabled;
        if (parsed.pushNotifications) patch.pushNotifications = parsed.pushNotifications;
        if (parsed.serverUrl) {
          patch.serverUrl = normalizeCloudServerUrl(parsed.serverUrl);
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
        if (Array.isArray(parsed.globalSkills)) patch.globalSkills = parsed.globalSkills;
        if (typeof parsed.globalMemory === 'string') patch.globalMemory = parsed.globalMemory;
        if (typeof parsed.globalMemoryUpdatedAt === 'number') {
          patch.globalMemoryUpdatedAt = parsed.globalMemoryUpdatedAt;
        }
        if (parsed.draftsByTargetKey) patch.draftsByTargetKey = parsed.draftsByTargetKey;
        if (parsed.domainRevisions) patch.domainRevisions = parsed.domainRevisions;
        if (parsed.kdfSaltBase64) patch.kdfSaltBase64 = parsed.kdfSaltBase64;
        if (parsed.keyFingerprint) patch.keyFingerprint = parsed.keyFingerprint;
        if (parsed.lastSyncedAt) patch.lastSyncedAt = parsed.lastSyncedAt;
      }

      if (rawAuth) {
        const session = JSON.parse(rawAuth) as CloudAuthSession;
        if (session?.accessToken && session?.user?.userId) {
          patch.authSession = session;
          patch.serverUrl = normalizeCloudServerUrl(session.serverUrl || this.snapshot.serverUrl);
          this.cloudApi.setServerUrl(patch.serverUrl);
        }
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
        themePreference: this.snapshot.themePreference,
        localePreference: this.snapshot.localePreference,
        hapticsEnabled: this.snapshot.hapticsEnabled,
        pushNotifications: this.snapshot.pushNotifications,
        serverUrl: this.snapshot.serverUrl,
        directCredentials: this.snapshot.directCredentials,
        directModels: this.snapshot.directModels,
        standaloneSessions: this.snapshot.standaloneSessions,
        activeStandaloneSessionId: this.snapshot.activeStandaloneSessionId,
        globalSkills: this.snapshot.globalSkills,
        globalMemory: this.snapshot.globalMemory,
        globalMemoryUpdatedAt: this.snapshot.globalMemoryUpdatedAt,
        draftsByTargetKey: this.snapshot.draftsByTargetKey,
        domainRevisions: this.snapshot.domainRevisions,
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

  clearBannerError(): void {
    if (this.snapshot.lastBannerError !== undefined) {
      this.updateSnapshot({ lastBannerError: undefined }, false);
    }
  }

  setPreferences(patch: {
    themePreference?: 'system' | 'dark' | 'light';
    localePreference?: 'system' | 'zh-CN' | 'en';
    hapticsEnabled?: boolean;
    pushNotifications?: Partial<MobileNotificationPreferences>;
  }): void {
    this.updateSnapshot({
      ...(patch.themePreference ? { themePreference: patch.themePreference } : {}),
      ...(patch.localePreference ? { localePreference: patch.localePreference } : {}),
      ...(typeof patch.hapticsEnabled === 'boolean' ? { hapticsEnabled: patch.hapticsEnabled } : {}),
      ...(patch.pushNotifications
        ? {
            pushNotifications: {
              ...this.snapshot.pushNotifications,
              ...patch.pushNotifications
            }
          }
        : {})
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
  // Dual-Mode Node Selection (Host-Node Relay vs Pocket Direct)
  // ---------------------------------------------------------------------------

  private handlePresenceUpdate(devices: CloudDeviceSummary[]): void {
    const hostNodes = devices
      .filter((d) => d.deviceId !== this.snapshot.deviceId && d.isHostNode)
      .sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        return b.lastSeenAt - a.lastSeenAt;
      });

    const nextWorkspaces = { ...this.snapshot.hostWorkspaces };
    for (const host of hostNodes) {
      if (!nextWorkspaces[host.deviceId]) {
        nextWorkspaces[host.deviceId] = createEmptyHostCache(host.deviceId);
      }
    }

    this.updateSnapshot({
      hostDevices: hostNodes,
      hostWorkspaces: nextWorkspaces
    });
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

    const hostSummary = this.snapshot.hostDevices.find((d) => d.deviceId === nodeId);
    if (this.snapshot.relayState === 'connected' && (!hostSummary || hostSummary.online)) {
      await this.refreshHostWorkspace(nodeId);
    }
  }

  async refreshHostWorkspace(deviceId: string): Promise<void> {
    try {
      const projects = await this.relayClient.listProjects(deviceId);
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
        const agents = await this.relayClient.listAgents(deviceId, selectedProjectId);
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
      this.updateSnapshot({
        lastBannerError: err instanceof Error ? err.message : String(err)
      });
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

    if (this.snapshot.relayState !== 'connected') {
      return;
    }

    try {
      const history = await this.relayClient.getSessionHistory(deviceId, {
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

      void this.relayClient
        .getSwarmSession(deviceId, { projectId, agentId })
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
      this.updateSnapshot({
        lastBannerError: err instanceof Error ? err.message : String(err)
      });
    }
  }

  async createRemoteAgentOnHost(
    deviceId: string,
    params: AgentCreateRpcParams
  ): Promise<AgentInstanceSummary> {
    const created = await this.relayClient.createAgent(deviceId, params);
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
  // Pocket Direct Configuration, Standalone Sessions & Skills/Memory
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

    const credential: MobileDirectCredential = {
      slotId,
      provider,
      dialect,
      apiKey: trimmedKey,
      baseUrl: baseUrl?.trim() || DEFAULT_VENDOR_BASE_URLS[slotId],
      updatedAt: this.nowFn()
    };

    this.updateSnapshot({
      directCredentials: {
        ...this.snapshot.directCredentials,
        [slotId]: credential
      },
      lastBannerError: undefined
    });
  }

  clearDirectCredential(slotId: DirectVendorSlotId): void {
    const next = { ...this.snapshot.directCredentials };
    delete next[slotId];
    this.updateSnapshot({ directCredentials: next });
  }

  upsertDirectModel(params: {
    modelId: string;
    slotId: DirectVendorSlotId;
    displayName?: string;
    baseUrl?: string;
  }): MobileDirectModelSpec {
    const spec = inferDirectModelSpec(params);
    const filtered = this.snapshot.directModels.filter((m) => m.modelId !== spec.modelId);
    this.updateSnapshot({
      directModels: [spec, ...filtered]
    });
    return spec;
  }

  createStandaloneSession(options?: {
    title?: string;
    modelId?: string;
    reasoningEffort?: ReasoningEffortLevel;
  }): StandaloneMobileSession {
    const now = this.nowFn();
    const currentSession = this.getActiveStandaloneSession();
    const fallbackModel =
      options?.modelId ??
      currentSession?.modelId ??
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
    const remaining = this.snapshot.standaloneSessions.filter((s) => s.sessionId !== sessionId);
    if (remaining.length === 0) {
      const fresh = createInitialStandaloneSession(this.nowFn());
      this.updateSnapshot({
        standaloneSessions: [fresh],
        activeStandaloneSessionId: fresh.sessionId
      });
      return;
    }
    const nextActive =
      this.snapshot.activeStandaloneSessionId === sessionId
        ? remaining[0]!.sessionId
        : this.snapshot.activeStandaloneSessionId;
    this.updateSnapshot({
      standaloneSessions: remaining,
      activeStandaloneSessionId: nextActive
    });
  }

  getActiveStandaloneSession(): StandaloneMobileSession | undefined {
    return (
      this.snapshot.standaloneSessions.find(
        (s) => s.sessionId === this.snapshot.activeStandaloneSessionId
      ) ?? this.snapshot.standaloneSessions[0]
    );
  }

  setActiveDirectModel(modelId: string): void {
    const active = this.getActiveStandaloneSession();
    if (!active) return;
    this.updateStandaloneSession(active.sessionId, (s) => ({
      ...s,
      modelId
    }));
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
    const now = this.nowFn();
    const slug =
      (input.slug ?? input.name)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || `skill-${now}`;
    const id = input.id ?? `global:${slug}`;
    const entry: SyncedSkillEntry = {
      id,
      slug,
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      enabled: input.enabled ?? true,
      content: input.content,
      updatedAt: now
    };
    const filtered = this.snapshot.globalSkills.filter((sk) => sk.slug !== slug && sk.id !== id);
    this.updateSnapshot({
      globalSkills: [entry, ...filtered]
    });
    return entry;
  }

  toggleGlobalSkill(idOrSlug: string, enabled: boolean): void {
    const now = this.nowFn();
    this.updateSnapshot({
      globalSkills: this.snapshot.globalSkills.map((sk) =>
        sk.id === idOrSlug || sk.slug === idOrSlug ? { ...sk, enabled, updatedAt: now } : sk
      )
    });
  }

  updateGlobalMemory(content: string): void {
    this.updateSnapshot({
      globalMemory: content,
      globalMemoryUpdatedAt: this.nowFn()
    });
  }

  // ---------------------------------------------------------------------------
  // Unified Prompt Dispatch, Mid-Run Steering & <16ms Optimistic Stop
  // ---------------------------------------------------------------------------

  async sendPrompt(
    rawPrompt: string,
    options?: {
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      reasoningEffort?: ReasoningEffortLevel;
      swarmMode?: boolean;
    }
  ): Promise<{ mode: 'host-relay' | 'pocket-direct'; queued?: boolean }> {
    const prompt = rawPrompt.trim();
    const hasAttachments =
      (options?.attachments?.length ?? 0) > 0 || (options?.fileAttachments?.length ?? 0) > 0;
    if (!prompt && !hasAttachments) {
      throw new Error('Prompt cannot be empty');
    }

    const savedTargetKey = this.getActiveTargetKey();
    this.setDraftForActiveTarget('');
    this.clearBannerError();

    if (this.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) {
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
    options:
      | {
          attachments?: readonly ChatImageAttachment[];
          fileAttachments?: readonly ChatFileAttachment[];
          reasoningEffort?: ReasoningEffortLevel;
        }
      | undefined,
    savedTargetKey: string
  ): Promise<void> {
    const session = this.getActiveStandaloneSession();
    if (!session) {
      throw new Error('No active standalone session');
    }

    if (prompt.startsWith('/compact')) {
      const now = this.nowFn();
      const kept = session.messages.slice(-4);
      const summaryNote: MobileChatMessage = {
        id: generateShortId('sys'),
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: session.sessionId,
        runId: generateShortId('compact'),
        role: 'system',
        turn: kept.length + 1,
        text: `Context compacted (${session.messages.length} -> ${kept.length} recent turns preserved).`,
        createdAt: now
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
      const errMsg = `Configure an API key for ${modelSpec.displayName} (or unlock E2EE sync) to chat in Pocket Direct mode.`;
      this.updateSnapshot({ lastBannerError: errMsg });
      throw new Error(errMsg);
    }

    if (this.activeDirectAbortController) {
      this.activeDirectAbortController.abort();
      this.activeDirectAbortController = null;
    }

    const now = this.nowFn();
    const runId = generateShortId('drun');
    const nextTurn = session.messages.length + 1;
    const isPlanSlash = /^\/plan(?:\s+|$)/i.test(prompt);
    const cleanedUserPrompt = isPlanSlash ? prompt.replace(/^\/plan\s*/i, '').trim() || prompt : prompt;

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
      createdAt: now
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
      modelId: modelSpec.modelId,
      createdAt: now + 1
    };

    const nextTitle =
      session.messages.length === 0 && cleanedUserPrompt
        ? cleanedUserPrompt.slice(0, 40)
        : session.title;

    this.updateStandaloneSession(session.sessionId, (s) => ({
      ...s,
      title: nextTitle,
      messages: [...s.messages, userMsg, assistantPlaceholder],
      updatedAt: now
    }));
    this.updateSnapshot({ activeDirectStreaming: true }, false);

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

    try {
      let accText = '';
      let accThinking = '';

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
            accThinking += chunk.delta;
          } else {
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
        }
      }

      if (!abortController.signal.aborted) {
        const finalArtifacts = extractArtifactsFromMarkdown(accText, assistantMsgId, this.nowFn());
        this.updateStandaloneSession(session.sessionId, (s) => {
          const otherArtifacts = s.artifacts.filter((a) => a.messageId !== assistantMsgId);
          return {
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, streaming: false } : m
            ),
            artifacts: [...otherArtifacts, ...finalArtifacts],
            updatedAt: this.nowFn()
          };
        });
      }

      if (this.snapshot.authSession && this.e2eePassphrase) {
        void this.syncDomain('standalone_sessions').catch(() => undefined);
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        return;
      }
      const errDetail = err instanceof Error ? err.message : String(err);
      this.updateStandaloneSession(session.sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                streaming: false,
                kind: 'error',
                errorDetail: errDetail,
                text: m.text || `Request failed: ${errDetail}`
              }
            : m
        ),
        updatedAt: this.nowFn()
      }));
      this.updateSnapshot({ lastBannerError: errDetail });
    } finally {
      if (this.activeDirectAbortController === abortController) {
        this.activeDirectAbortController = null;
        this.updateSnapshot({ activeDirectStreaming: false }, false);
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
    options:
      | {
          attachments?: readonly ChatImageAttachment[];
          fileAttachments?: readonly ChatFileAttachment[];
          reasoningEffort?: ReasoningEffortLevel;
          swarmMode?: boolean;
        }
      | undefined,
    savedTargetKey: string
  ): Promise<{ queued?: boolean }> {
    const cache = this.snapshot.hostWorkspaces[deviceId];
    const projectId = cache?.selectedProjectId;
    const agentId = cache?.selectedAgentId;

    if (!projectId || !agentId) {
      this.restoreDraft(savedTargetKey, prompt);
      const errMsg = 'Select a project and agent on the host computer first.';
      this.updateSnapshot({ lastBannerError: errMsg });
      throw new Error(errMsg);
    }

    if (/^\/compact(?:\s+|$)/i.test(prompt)) {
      const focus = prompt.replace(/^\/compact\s*/i, '').trim() || undefined;
      try {
        await this.relayClient.callRpc(deviceId, 'session.compact', {
          projectId,
          agentId,
          ...(focus ? { focus } : {})
        });
        return {};
      } catch (err) {
        this.restoreDraft(savedTargetKey, prompt);
        const msg = err instanceof Error ? err.message : String(err);
        this.updateSnapshot({ lastBannerError: msg });
        throw err;
      }
    }

    // If there is an active user choice that accepts custom text and no slash command was typed,
    // keep normal chat steering seamless while also supporting explicit choice responses via `answerChoice`.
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
      createdAt: now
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
      const result = await this.relayClient.sendPrompt(deviceId, {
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
      const errMsg = err instanceof Error ? err.message : String(err);
      this.updateSnapshot({ lastBannerError: errMsg });
      throw err;
    }
  }

  /**
   * Instant `<16ms` optimistic stop across both Pocket Direct and Host-Node Relay modes.
   */
  stopActiveRun(): void {
    if (this.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID) {
      if (this.activeDirectAbortController) {
        this.activeDirectAbortController.abort();
        this.activeDirectAbortController = null;
      }
      const session = this.getActiveStandaloneSession();
      if (session) {
        this.updateStandaloneSession(session.sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.streaming ? { ...m, streaming: false, kind: 'aborted' } : m
          ),
          updatedAt: this.nowFn()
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

    const updatedAgents = (cache.agentsByProject[selectedProjectId] ?? []).map((a) =>
      a.agentId === selectedAgentId ? { ...a, lifecycleState: 'WAITING' as const } : a
    );
    const updatedMessages = (cache.messagesByAgent[selectedAgentId] ?? []).map((m) =>
      m.streaming ? { ...m, streaming: false, kind: 'aborted' as const } : m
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

    void this.relayClient
      .abortSession(deviceId, {
        projectId: selectedProjectId,
        agentId: selectedAgentId
      })
      .catch((err) => {
        this.updateSnapshot({
          lastBannerError: err instanceof Error ? err.message : String(err)
        });
      });
  }

  // ---------------------------------------------------------------------------
  // Remote Tool Approval & Multiple-Choice Submission ("Swipe/Tap to Approve")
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
      await this.relayClient.approveTool(deviceId, {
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
          },
          lastBannerError: err instanceof Error ? err.message : String(err)
        });
      }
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
      await this.relayClient.answerChoice(deviceId, {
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
          },
          lastBannerError: err instanceof Error ? err.message : String(err)
        });
      }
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
        messages = messages.map((m) =>
          m.runId === runId && m.streaming
            ? {
                ...m,
                streaming: false,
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
          messages[existingIdx] = {
            ...prev,
            text: nextText,
            ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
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
        messages[lastAssistantIdx] = {
          ...target,
          toolSteps: existingStep
            ? prevSteps.map((s) => (s.callId === payload.callId ? updatedStep : s))
            : [...prevSteps, updatedStep]
        };

        if (payload.diffPreview && payload.filePath) {
          const counts = summarizeDiffCounts(payload.diffPreview);
          const diffItem: MobileDiffEntry = {
            id: `diff-${payload.callId}`,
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
        }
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
      createdAt: timestamp
    };
    messages.push(created);
    return messages.length - 1;
  }

  // ---------------------------------------------------------------------------
  // Optional Cloud Account Login & 4-Domain Zero-Knowledge E2EE Merge Sync
  // ---------------------------------------------------------------------------

  setAuthSession(session: CloudAuthSession): void {
    const normalizedServer = normalizeCloudServerUrl(session.serverUrl || this.snapshot.serverUrl);
    this.cloudApi.setServerUrl(normalizedServer);
    this.updateSnapshot({
      serverUrl: normalizedServer,
      authSession: {
        ...session,
        serverUrl: normalizedServer
      },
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
    const session = await this.cloudApi.completeOAuth({
      ...params,
      deviceId: this.snapshot.deviceId,
      deviceName: this.snapshot.deviceName,
      platform: this.snapshot.platform
    });
    this.setAuthSession(session);
    return session;
  }

  async pairWithDesktopQr(rawQr: string): Promise<CloudAuthSession | null> {
    const parsed = parseDesktopPairingQr(rawQr);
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

  async logout(): Promise<void> {
    const existing = this.snapshot.authSession;
    if (existing) {
      await this.cloudApi.logout(existing.accessToken, this.snapshot.deviceId).catch(() => undefined);
    }
    this.relayClient.disconnect();
    this.e2eePassphrase = undefined;
    this.updateSnapshot({
      authSession: null,
      e2eeUnlocked: false,
      relayState: 'disconnected',
      hostDevices: [],
      selectedNodeId: POCKET_DIRECT_NODE_ID
    });
  }

  /**
   * Unlocks zero-knowledge E2EE sync with the user's master passphrase and non-destructively
   * merges local pre-login standalone sessions, credentials, models, skills, and `MEMORY.md`
   * with all 4 cloud sync domains (`providers_and_models`, `skills_and_memory`, `preferences`, `standalone_sessions`).
   */
  async unlockE2eeAndSync(passphrase: string): Promise<{
    keyFingerprint: string;
    syncedDomains: CloudSyncDomain[];
  }> {
    if (!this.snapshot.authSession) {
      throw new Error('Sign in to your Fugue account before unlocking E2EE sync.');
    }
    const derived = await deriveE2eeKeyMaterial(passphrase, this.snapshot.kdfSaltBase64);
    this.e2eePassphrase = passphrase;
    try {
      const syncedDomains = await this.syncAllDomains(derived.kdfSaltBase64, derived.keyFingerprint);
      return {
        keyFingerprint: this.snapshot.keyFingerprint ?? derived.keyFingerprint,
        syncedDomains
      };
    } catch (err) {
      this.e2eePassphrase = undefined;
      this.updateSnapshot({ e2eeUnlocked: false });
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
        const payload = await decryptE2eeEnvelope<unknown>(env, passphrase);
        activeSaltBase64 = env.kdfSaltBase64;
        activeFingerprint = env.keyFingerprint;
        decryptedRemote.set(domain, { envelope: env, payload });
      }

      if (!activeSaltBase64 || !activeFingerprint) {
        const derived = await deriveE2eeKeyMaterial(passphrase);
        activeSaltBase64 = derived.kdfSaltBase64;
        activeFingerprint = derived.keyFingerprint;
      }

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
          revision: baseRevision + 1,
          now: this.nowFn()
        });

        const pushRes = await this.cloudApi.pushSyncEnvelope(auth.accessToken, {
          domain,
          ...(baseRevision > 0 ? { expectedRevision: baseRevision } : {}),
          envelope
        });

        if (!pushRes.ok && pushRes.conflictEnvelope) {
          const conflictPayload = await decryptE2eeEnvelope<unknown>(
            pushRes.conflictEnvelope,
            passphrase
          );
          this.mergeIncomingDomainPayload(domain, conflictPayload);
          const mergedRetryPayload = this.buildOutboundDomainPayload(domain);
          const retryRev = pushRes.conflictEnvelope.revision + 1;
          const retryEnv = await encryptE2eeEnvelope(mergedRetryPayload, {
            passphrase,
            deviceId: this.snapshot.deviceId,
            kdfSaltBase64: pushRes.conflictEnvelope.kdfSaltBase64,
            revision: retryRev,
            now: this.nowFn()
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
        lastSyncedAt: this.nowFn(),
        syncInFlight: false,
        lastBannerError: undefined
      });

      return syncedDomains;
    } catch (err) {
      this.updateSnapshot({
        syncInFlight: false,
        lastBannerError: err instanceof Error ? err.message : String(err)
      });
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
    const payload = this.buildOutboundDomainPayload(domain);
    const envelope = await encryptE2eeEnvelope(payload, {
      passphrase,
      deviceId: this.snapshot.deviceId,
      kdfSaltBase64: this.snapshot.kdfSaltBase64,
      revision: baseRevision + 1,
      now: this.nowFn()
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
      lastSyncedAt: this.nowFn()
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
      } else if (payload.credentials && typeof payload.credentials === 'object' && payload.credentials.accounts) {
        // Desktop `LocalProviderVault.exportSyncCredentials()` format!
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

      // Preserve every non-empty local pre-login standalone session!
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
        updatedAt: this.nowFn()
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
        locale: this.snapshot.localePreference,
        hapticsEnabled: this.snapshot.hapticsEnabled,
        pushNotifications: this.snapshot.pushNotifications,
        updatedAt: this.nowFn()
      };
    }

    // `standalone_sessions` exported in desktop-native `DesktopStandaloneSyncedRecord` shape
    // so conversations started offline on Fugue Go immediately appear in desktop General Workspace!
    const nonEmptySessions = this.snapshot.standaloneSessions.filter(
      (s) => s.messages.length > 0
    );
    return {
      sessions: nonEmptySessions.map(mobileSessionToDesktopRecord),
      mobileSessions: nonEmptySessions,
      updatedAt: this.nowFn()
    };
  }
}
