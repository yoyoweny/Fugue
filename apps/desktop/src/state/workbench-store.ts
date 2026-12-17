import {
  computeTriggerThreshold,
  DEFAULT_EMBEDDING_PROVIDER_CONFIG,
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AgentEngineType,
  type AgentForkRpcParams,
  type AgentInspectDeleteSafetyRpcResult,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type AgentUpdateConfigRpcParams,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type CloudCompleteOAuthRpcParams,
  type CloudConnectionStatus,
  type CloudCreatePairTokenRpcResult,
  type CloudProxyRemoteRpcParams,
  type CloudProxyRemoteRpcResult,
  type CloudRequestEmailCodeRpcParams,
  type CloudRequestEmailCodeRpcResult,
  type CloudSetHostRelayRpcParams,
  type CloudStartOAuthRpcParams,
  type CloudStartOAuthRpcResult,
  type CloudSyncNowRpcResult,
  type CloudUnlockSyncRpcResult,
  type CloudVerifyEmailRpcParams,
  type EmbeddingProviderConfig,
  type EventEnvelope,
  type ExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type KbEmbeddingActiveStatus,
  type KbGetEmbeddingConfigRpcResult,
  type KbIngestFileRpcResult,
  type KbUpdateEmbeddingConfigRpcParams,
  type KbUpdateEmbeddingConfigRpcResult,
  type KnowledgeCollection,
  type KnowledgeDocumentMeta,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type McpTestServerRpcParams,
  type McpTestServerRpcResult,
  type McpUpsertServerRpcParams,
  type MemoryUpdateRpcParams,
  type MemoryUpdateRpcResult,
  type ModelProfile,
  type ModelUpdateConfigRpcParams,
  type PermissionsUpdatePolicyRpcParams,
  type PreferencesUpdateRpcParams,
  type ProjectInspectDeleteSafetyRpcResult,
  type ProjectInspectGitRpcResult,
  type ProjectWorkspace,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderFetchModelsRpcResult,
  type ProviderFetchedModelItem,
  type ProviderListCredentialsRpcResult,
  type ProviderModelConfigItem,
  type ProviderVaultState,
  type ReasoningEffortLevel,
  type SessionCompactRpcResult,
  type SessionExtractFileAttachmentRpcParams,
  type SessionExtractFileAttachmentRpcResult,
  type SessionRewindToMessageRpcResult,
  type SessionSearchHit,
  type SessionSearchMessagesRpcParams,
  type SideChatMessageItem,
  type SkillDetail,
  type SkillsDeleteRpcResult,
  type SkillsImportExternalRpcParams,
  type SkillsImportExternalRpcResult,
  type SkillsListRpcResult,
  type SkillsUpsertRpcParams,
  type SkillSummary,
  type SwarmSessionSnapshot,
  type UserChoiceAnswer,
  type WorkspaceGitCommitRpcResult,
  type WorkspaceGitDiffRpcResult,
  type WorkspaceGitDiscardRpcResult,
  type WorkspaceGitGenerateCommitMessageRpcResult,
  type WorkspaceIsolationMode,
  type WorkspaceReadFileRpcResult,
  type WorkspaceRunCommandRpcResult,
  type WorkspaceTreeEntry,
  type WorktreeDeleteAction,
  type PersistedToolStep
} from '@fugue/protocol';
import type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput
} from '../components/KnowledgeManagerView';
import {
  DaemonGatewayClient,
  resolveDaemonConnection,
  restartDaemonConnection,
  type DaemonConnectionInfo,
  type EventStreamStatus,
  type EventStreamSubscription
} from '../services/daemon-client';
import { isDesktopShell } from '../services/desktop-bridge';
import {
  browserCloseTabs,
  ptyKillPrefix,
  ptyKillSessions
} from '../services/native-workbench-client';
import {
  createTauriUpdaterClient,
  openExternalUrl,
  parseUpdaterError,
  type AppUpdateState,
  type UpdaterClient
} from '../services/updater-client';
import {
  createDemoWorkbenchSnapshot,
  createEmptyWorkbenchDataset,
  type ArtifactPreviewLanguage,
  type ChatTurnMessage,
  type InspectorCompactionRecord,
  type InspectorTurnTelemetry,
  type KnowledgeDocumentExcerpt,
  type MultiAgentDiffCard,
  type OpenWorkbenchTabSpec,
  type PendingToolApproval,
  type PendingUserChoice,
  type ResolvedUserChoice,
  type RightPanelTabId,
  type SideChatTurn,
  type WorkbenchDataset,
  type WorkbenchPaneTab,
  type WorkbenchPaneTabKind,
  type WorkbenchTabId
} from './demo-data';
import {
  buildDemoTurnCompletionPatch,
  runDemoStreamingTurn
} from './demo-simulator';
import {
  buildInteractionScopedKey,
  clampEffortForCapability,
  clampSweetSpot,
  classifyRunError,
  cloneAttachments,
  cloneFileAttachments,
  cloneGeneralPreferences,
  clonePermissionPolicy,
  coalesceAgentDiffCards,
  createDemoFetchedModels,
  defaultAcpAgentDescriptors,
  defaultCloudConnectionStatus,
  defaultDialectForProvider,
  defaultDisabledBridgeStatuses,
  defaultKbEmbeddingResult,
  defaultKbEmbeddingStatus,
  defaultProviderAccounts,
  defaultProviderCredentials,
  deriveAccountsFromFamilyCredentials,
  deriveAgentTitleFromPrompt,
  extractFolderBasename,
  generateClientId,
  groupMessagesByAgent,
  hasSwarmSlashPrefix,
  inferFormatFromFileName,
  inferTrustDomainFromBaseUrl,
  isAssistantChatBubble,
  isGenericAgentTitle,
  maskApiKey,
  matchesInteractionKey,
  mergeHydratedWithLiveMessages,
  mergeReasoningEffortsFromAgents,
  normalizeWorkspacePath,
  omitRecordKey,
  persistedApprovalToPending,
  persistedItemsToChatMessages,
  persistedTurnToTelemetry,
  readStoredBooleanPreference,
  readStoredPinnedAgentIds,
  readStoredPreference,
  readStoredReasoningMap,
  readStoredRightPanelWidth,
  reconcileMessagesByAgent,
  resolveActiveThinkingCapability,
  resolveChoiceLabels,
  resolveInteractionScopedKey,
  sanitizeStringList,
  sortAgentsWithPinnedFirst,
  sortInspectorTurnsDesc,
  STORAGE_KEYS,
  syncModelProfileFromConfig,
  userChoiceRequestToPending,
  VALID_LOCALES,
  VALID_SHORTCUTS,
  VALID_THEMES,
  writeStoredValue,
  type LocalePreference,
  type ResolvedThinkingCapability,
  type SendShortcutPreference,
  type ThemePreference
} from './store-helpers';
import { StreamDeltaBatcher, type StreamDeltaBatchFlush } from './stream-buffer';
import {
  clampRightPanelWidth,
  collectAgentNativeResources,
  deriveWorkbenchTabTitle,
  isRightPanelTabAllowedForStandalone,
  legacyRightPanelTabToPaneKind,
  paneKindToLegacyRightPanelTab,
  PROJECT_ONLY_WORKBENCH_TAB_KINDS,
  SINGLETON_WORKBENCH_TAB_KINDS
} from './workbench-tabs-state';
import {
  readWorkspaceSnapshot,
  resolveRestoredSessionTarget,
  writeWorkspaceSnapshot,
  type PersistedUnsentAttachments,
  type StorageLike,
  type WorkspaceSnapshotV1
} from './workspace-snapshot';

export {
  resolveActiveThinkingCapability,
  type LocalePreference,
  type PersistedUnsentAttachments,
  type ResolvedThinkingCapability,
  type SendShortcutPreference,
  type ThemePreference,
  type WorkspaceSnapshotV1
};

export const GENERAL_PROJECT_ID = '__general__';
const GLOBAL_SSE_SCOPE = '__all__';
const DEFAULT_STALE_UPDATE_CHECK_MS = 30 * 60 * 1_000;
const LONG_RUN_NOTIFICATION_THRESHOLD_MS = 5_000;

export type ActiveMainView = 'chat' | 'collab' | 'knowledge';

export interface ActiveCitationModal {
  docId: string;
  startLine: number;
  endLine: number;
}

export interface NewChatDraftState {
  projectId: string | null;
  baseBranch: string | null;
  isolationMode: WorkspaceIsolationMode;
  engineType: AgentEngineType;
  modelId: string;
  reasoningEffort: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  swarmMode?: boolean;
}

export interface AgentRunActivity {
  phase: 'connecting' | 'thinking' | 'responding' | 'tool';
  toolName?: string;
  startedAt: number;
}

export interface RemoteExecutionTarget {
  deviceId: string;
  deviceName: string;
  engineType: AgentEngineType;
  modelId: string;
  displayName: string;
}

export type UpdateCheckSource = 'menu' | 'settings' | 'auto';

export interface AppUpdateNotice {
  kind: 'up-to-date' | 'error';
  version?: string;
  message?: string;
  nonce: number;
}

export interface WorkbenchState extends WorkbenchDataset {
  connectionMode: 'connecting' | 'live' | 'demo' | 'error';
  connectionNote: string;
  daemonInfo?: DaemonConnectionInfo;
  streamStatus: EventStreamStatus;
  lastSeenSeqByProject: Record<string, number>;
  activeProjectId: string;
  activeAgentId: string;
  newChatDraft: NewChatDraftState | null;
  projectGitById: Record<string, ProjectInspectGitRpcResult>;
  projectGitLoadingById: Record<string, boolean>;
  activeMainView: ActiveMainView;
  activeTab: WorkbenchTabId;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  rightPanelTab: RightPanelTabId;
  rightPanelWidth: number;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  reasoningEffortByAgent: Record<string, ReasoningEffortLevel>;
  agentActivityById: Record<string, AgentRunActivity>;
  providerAccounts: ProviderCredentialStatus[];
  /** Current encrypted vault state (`'ready' | 'uninitialized' | 'locked' | 'corrupt'`). */
  vaultState: ProviderVaultState;
  /** Optional diagnostic detail when `vaultState` is `'locked'` or `'corrupt'`. */
  vaultError?: string;
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  fetchedModelsByAccount: Record<string, ProviderFetchedModelItem[]>;
  projectSettingsProjectId: string | null;
  selectedInspectorTurnId?: string;
  activeCitation: ActiveCitationModal | null;
  statusBanner?: string;
  updateState: AppUpdateState & { checkSource?: UpdateCheckSource };
  updateNotice: AppUpdateNotice | null;
  kbEmbeddingConfig: EmbeddingProviderConfig;
  kbEmbeddingStatus: KbEmbeddingActiveStatus;
  generalPreferences: GeneralUserPreferences;
  mcpServers: McpServerConfigItem[];
  mcpStatuses: McpServerRuntimeStatus[];
  workspaceGitDiffByAgent: Record<string, WorkspaceGitDiffRpcResult>;
  workspaceTreeByAgent: Record<string, WorkspaceTreeEntry[]>;
  sideChatByAgent: Record<string, SideChatTurn[]>;
  sideChatBusyByAgent: Record<string, boolean>;
  pendingComposerInsert: {
    agentId: string;
    text: string;
    nonce: number;
    mode?: 'append' | 'replace';
  } | null;
  draftsByKey: Record<string, string>;
  /** Unsent image & file attachments per composer key (`agent:<id>` / `draft:*`), persisted across restarts. */
  unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments>;
  /** Unsent composer drafts preserved when rewinding a conversation (`P1-09`), keyed by agentId. */
  previousDraftByAgent: Record<string, string>;
  composerFocusNonce: number;
  pinnedAgentIds: string[];
  pinnedProjectIds: string[];
  collapsedProjectIds: string[];
  unreadAgentIds: string[];
  scrollTopByAgent: Record<string, number>;
  activePlanByAgent: Record<string, AgentPlanSnapshot>;
  skills: SkillSummary[];
  globalMemory: string;
  globalMemoryPath?: string;
  projectMemoryByProjectId: Record<string, string>;
  projectMemoryPathByProjectId: Record<string, string>;
  pendingChoicesByAgent: Record<string, PendingUserChoice[]>;
  resolvedChoicesByCallId: Record<string, ResolvedUserChoice>;
  previewUrlByAgent: Record<string, string>;
  swarmSessionsByAgent: Record<string, SwarmSessionSnapshot>;
  swarmWorkerMessagesByAgent: Record<string, ChatTurnMessage[]>;
  swarmModeByAgent: Record<string, boolean>;
  workbenchTabsByAgent: Record<string, WorkbenchPaneTab[]>;
  activeWorkbenchTabIdByAgent: Record<string, string>;
  /** Universal ACP native CLI agents (Claude Code, Codex, Gemini CLI, DSH, OpenCode, Custom). */
  acpAgents: AcpAgentDescriptor[];
  /** Optional multi-device Cloud E2EE Sync & Host-Node Relay connection status. */
  cloudStatus: CloudConnectionStatus;
  /** Optional active remote Host-Node execution target keyed by composer key (`agent:<id>` or `draft:*`). */
  remoteTargetByKey: Record<string, RemoteExecutionTarget>;
  /**
   * Per-agent message buckets preserving strict array referential equality (`===`) for
   * untouched agents whenever another agent streams deltas or mutates messages.
   */
  messagesByAgent: Record<string, ChatTurnMessage[]>;
}

type StoreListener = () => void;

const INITIAL_UPDATE_CHECK_DELAY_MS = 8_000;
export const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1_000;
const PERIODIC_UPDATE_CHECK_INTERVAL_MS = AUTO_CHECK_INTERVAL_MS;
export const WORKSPACE_DIFF_DEBOUNCE_MS = 350;

export interface AgentContextProjectionStatus {
  agentId: string;
  targetModelId: string;
  estimatedInputTokens: number;
  effectiveContextLimit: number;
  triggerThreshold: number;
  usagePercent: number;
  exceedsModelThreshold: boolean;
  isModelSwitched: boolean;
}

export interface CreateWorkbenchAgentInput {
  displayName: string;
  engineType: AgentEngineType;
  modelId: string;
  projectId?: string;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface CreateStandaloneChatOptions {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface CreateNewChatOptions {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
}

export interface UpdateAgentConfigPatch {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  isolationMode?: WorkspaceIsolationMode;
  archived?: boolean;
}

export interface NativeResourceCleanupPayload {
  browserTabIds: string[];
  ptySessionIds: string[];
  ptyPrefixes?: string[];
}

export interface WorkbenchStoreOptions {
  /** Optional injectable updater client for deterministic tests. */
  updaterClient?: UpdaterClient;
  /** Optional injectable external URL opener for deterministic tests. */
  openExternalUrl?: (url: string) => Promise<void>;
  /** Optional injectable native browser/PTY cleanup hook for deterministic tests (`ARCH-02`). */
  cleanupNativeResources?: (payload: NativeResourceCleanupPayload) => Promise<void>;
  /** Optional initial silent update check delay override in ms (defaults to 8_000). */
  initialUpdateCheckDelayMs?: number;
  /** Optional periodic silent update check interval override in ms (defaults to 1 hour). */
  periodicUpdateCheckIntervalMs?: number;
  /** Optional trailing debounce delay in ms for workspace.gitDiff refreshes (defaults to 350). */
  workspaceDiffDebounceMs?: number;
  /** Optional injectable storage backend for 4-layer workspace snapshot persistence in tests. */
  snapshotStorage?: StorageLike;
  /** Optional debounce delay in ms for workspace snapshot persistence (defaults to 250). */
  snapshotDebounceMs?: number;
}

/**
 * Reactive Desktop Workbench state engine supporting both:
 * - Live authenticated daemon mode (JSON-RPC 2.0 + gapless SSE + 60fps rAF stream coalescing)
 * - Interactive Demo Mode (rich 2-project, 10-agent squad + standalone simulation)
 */
export class WorkbenchStore {
  private state: WorkbenchState;
  private readonly listeners = new Set<StoreListener>();
  private client: DaemonGatewayClient | undefined;
  private activeSubscription: EventStreamSubscription | undefined;
  private activeStreamProjectId: string | undefined;
  private readonly batcher: StreamDeltaBatcher;
  private demoStreamTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly hydratedAgents = new Set<string>();
  private readonly promptByRunId = new Map<string, string>();
  private readonly runStartedAtByRunId = new Map<string, number>();
  private readonly latestSeqByProject = new Map<string, number>();
  private readonly seenUiActionKeys = new Set<string>();
  private liveSessionBootstrappedAt = 0;
  private readonly openExternalUrlImpl: (url: string) => Promise<void>;
  private readonly cleanupNativeResourcesImpl: (
    payload: NativeResourceCleanupPayload
  ) => Promise<void>;
  private composerInsertNonce = 0;
  private updateNoticeNonce = 0;
  private updaterClient: UpdaterClient;
  private readonly initialUpdateCheckDelayMs: number;
  private readonly periodicUpdateCheckIntervalMs: number;
  private initialUpdateCheckTimer: ReturnType<typeof setTimeout> | undefined;
  private periodicUpdateCheckTimer: ReturnType<typeof setInterval> | undefined;
  private readonly workspaceDiffDebounceMs: number;
  private readonly snapshotStorage: StorageLike | undefined;
  private readonly snapshotDebounceMs: number;
  private snapshotSaveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly handleBeforeUnload = (): void => {
    this.flushWorkspaceSnapshot();
  };
  private readonly pendingDiffRefreshByAgent = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>;
      resolvers: Array<(result: WorkspaceGitDiffRpcResult | null) => void>;
    }
  >();
  private readonly remoteAgentIdByTargetKey = new Map<string, string>();
  private disposed = false;

  constructor(initialDataset?: WorkbenchDataset, options?: WorkbenchStoreOptions) {
    const inDesktop = isDesktopShell();
    this.updaterClient = options?.updaterClient ?? createTauriUpdaterClient();
    this.openExternalUrlImpl = options?.openExternalUrl ?? ((url) => openExternalUrl(url));
    this.cleanupNativeResourcesImpl =
      options?.cleanupNativeResources ??
      (async ({ browserTabIds, ptySessionIds, ptyPrefixes }) => {
        const tasks: Array<Promise<void>> = [];
        if (browserTabIds.length > 0) {
          tasks.push(browserCloseTabs(browserTabIds));
        }
        if (ptySessionIds.length > 0) {
          tasks.push(ptyKillSessions(ptySessionIds));
        }
        for (const prefix of ptyPrefixes ?? []) {
          tasks.push(ptyKillPrefix(prefix));
        }
        if (tasks.length > 0) {
          await Promise.allSettled(tasks);
        }
      });
    this.initialUpdateCheckDelayMs =
      options?.initialUpdateCheckDelayMs ?? INITIAL_UPDATE_CHECK_DELAY_MS;
    this.periodicUpdateCheckIntervalMs =
      options?.periodicUpdateCheckIntervalMs ?? PERIODIC_UPDATE_CHECK_INTERVAL_MS;
    this.workspaceDiffDebounceMs = Math.max(
      0,
      options?.workspaceDiffDebounceMs ?? WORKSPACE_DIFF_DEBOUNCE_MS
    );
    this.snapshotStorage = options?.snapshotStorage;
    this.snapshotDebounceMs = Math.max(0, options?.snapshotDebounceMs ?? 250);
    const initialSnapshot = readWorkspaceSnapshot(this.snapshotStorage);
    const dataset =
      initialDataset ?? (inDesktop ? createEmptyWorkbenchDataset() : createDemoWorkbenchSnapshot());
    const initialConnectionMode: WorkbenchState['connectionMode'] =
      !initialDataset && inDesktop ? 'connecting' : 'demo';

    const visibleProjects = dataset.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID);
    const firstProject = visibleProjects[0];
    const firstAgent =
      dataset.agents.find((a) => a.projectId === firstProject?.projectId) ?? dataset.agents[0];
    const latestTurn = sortInspectorTurnsDesc(
      dataset.inspectorTurns.filter((t) => t.agentId === firstAgent?.agentId)
    )[0];

    this.state = {
      ...dataset,
      projects: visibleProjects,
      bridgeStatuses:
        dataset.bridgeStatuses.length > 0
          ? dataset.bridgeStatuses
          : defaultDisabledBridgeStatuses(),
      permissionPolicy: clonePermissionPolicy(dataset.permissionPolicy),
      configuredModels: dataset.configuredModels ?? [],
      connectionMode: initialConnectionMode,
      connectionNote: 'Initializing Fugue Workbench...',
      streamStatus: 'closed',
      lastSeenSeqByProject: {},
      activeProjectId:
        firstAgent?.projectId === GENERAL_PROJECT_ID
          ? ''
          : (firstProject?.projectId ?? ''),
      activeAgentId: firstAgent?.agentId ?? '',
      newChatDraft: null,
      projectGitById: {},
      projectGitLoadingById: {},
      activeMainView: 'chat',
      activeTab: 'chat',
      sidebarOpen: initialSnapshot?.sidebarOpen ?? true,
      inspectorOpen: false,
      rightPanelTab: firstAgent?.projectId === GENERAL_PROJECT_ID ? 'inspector' : 'diff',
      rightPanelWidth: readStoredRightPanelWidth(),
      themePreference: readStoredPreference<ThemePreference>(
        STORAGE_KEYS.theme,
        VALID_THEMES,
        'system'
      ),
      localePreference: readStoredPreference<LocalePreference>(
        STORAGE_KEYS.locale,
        VALID_LOCALES,
        'system'
      ),
      sendShortcut: readStoredPreference<SendShortcutPreference>(
        STORAGE_KEYS.sendShortcut,
        VALID_SHORTCUTS,
        'enter'
      ),
      reasoningEffortByAgent: mergeReasoningEffortsFromAgents(
        readStoredReasoningMap(),
        dataset.agents
      ),
      agentActivityById: {},
      providerAccounts: deriveAccountsFromFamilyCredentials(dataset.providerCredentials),
      vaultState: 'ready',
      fetchedModelsByProvider: {},
      fetchedModelsByAccount: {},
      projectSettingsProjectId: null,
      selectedInspectorTurnId: latestTurn?.id,
      activeCitation: null,
      updateState: {
        supported: this.updaterClient.supported,
        currentVersion: '',
        status: 'idle',
        autoDownload: readStoredBooleanPreference(STORAGE_KEYS.autoDownloadUpdates, true)
      },
      updateNotice: null,
      kbEmbeddingConfig: { ...DEFAULT_EMBEDDING_PROVIDER_CONFIG },
      kbEmbeddingStatus: defaultKbEmbeddingStatus(),
      generalPreferences: cloneGeneralPreferences(),
      mcpServers: [],
      mcpStatuses: [],
      acpAgents: defaultAcpAgentDescriptors(),
      cloudStatus: defaultCloudConnectionStatus(),
      remoteTargetByKey: {},
      workspaceGitDiffByAgent: {},
      workspaceTreeByAgent: {},
      sideChatByAgent: {},
      sideChatBusyByAgent: {},
      pendingComposerInsert: null,
      draftsByKey: initialSnapshot?.draftsByKey ?? {},
      unsentAttachmentsByKey: initialSnapshot?.unsentAttachmentsByKey ?? {},
      previousDraftByAgent: {},
      composerFocusNonce: 0,
      pinnedAgentIds: readStoredPinnedAgentIds(),
      pinnedProjectIds: initialSnapshot?.pinnedProjectIds ?? [],
      collapsedProjectIds: initialSnapshot?.collapsedProjects ?? [],
      unreadAgentIds: initialSnapshot?.unreadAgentIds ?? [],
      scrollTopByAgent: initialSnapshot?.scrollTopByAgent ?? {},
      activePlanByAgent: {},
      skills: [],
      globalMemory: '',
      projectMemoryByProjectId: {},
      projectMemoryPathByProjectId: {},
      pendingChoicesByAgent: {},
      resolvedChoicesByCallId: {},
      previewUrlByAgent: {},
      swarmSessionsByAgent: {},
      swarmWorkerMessagesByAgent: {},
      swarmModeByAgent: {},
      workbenchTabsByAgent: initialSnapshot?.workbenchTabsByAgent ?? {},
      activeWorkbenchTabIdByAgent: initialSnapshot?.activeWorkbenchTabIdByAgent ?? {},
      messagesByAgent: groupMessagesByAgent(dataset.messages)
    };

    this.batcher = new StreamDeltaBatcher({
      onFlush: (batches) => this.applyStreamBatches(batches),
      flushIntervalMs: 24,
      backgroundFlushIntervalMs: 96,
      isForegroundAgent: (agentId) => agentId === this.state.activeAgentId
    });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('beforeunload', this.handleBeforeUnload);
    }
  }

  subscribe = (listener: StoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): WorkbenchState => this.state;

  async bootstrap(): Promise<void> {
    this.disposed = false;
    this.resetConnectionTransport();
    this.setState((prev) => ({
      ...prev,
      connectionMode: 'connecting',
      connectionNote: 'Checking local Fugue daemon IPC handshake...'
    }));

    const updaterInitPromise = this.initUpdaterOnBootstrap();

    const resolved = await resolveDaemonConnection();
    if (resolved.mode === 'demo') {
      await updaterInitPromise;
      this.setState((prev) => ({
        ...prev,
        connectionMode: 'demo',
        connectionNote: resolved.reason,
        streamStatus: 'closed'
      }));
      return;
    }

    if (resolved.mode === 'error') {
      await updaterInitPromise;
      this.setState((prev) => ({
        ...prev,
        connectionMode: 'error',
        connectionNote: resolved.reason,
        streamStatus: 'error'
      }));
      return;
    }

    const client = new DaemonGatewayClient({
      baseUrl: resolved.connection.baseUrl,
      daemonToken: resolved.connection.daemonToken
    });
    await Promise.all([
      updaterInitPromise,
      this.hydrateLiveSession(client, resolved.connection, resolved.source)
    ]);
  }

  async restartDaemon(): Promise<void> {
    this.resetConnectionTransport();
    this.setState((prev) => ({
      ...prev,
      connectionMode: 'connecting',
      connectionNote: 'Restarting local Fugue daemon...'
    }));

    const resolved = await restartDaemonConnection();
    if (resolved.mode === 'demo') {
      this.setState((prev) => ({
        ...prev,
        connectionMode: 'demo',
        connectionNote: resolved.reason,
        streamStatus: 'closed'
      }));
      return;
    }

    if (resolved.mode === 'error') {
      this.setState((prev) => ({
        ...prev,
        connectionMode: 'error',
        connectionNote: resolved.reason,
        streamStatus: 'error'
      }));
      return;
    }

    const client = new DaemonGatewayClient({
      baseUrl: resolved.connection.baseUrl,
      daemonToken: resolved.connection.daemonToken
    });
    await this.hydrateLiveSession(client, resolved.connection, resolved.source);
  }

  private resetConnectionTransport(): void {
    this.clearPendingDiffRefresh();
    this.batcher.reset();
    this.activeSubscription?.close();
    this.activeSubscription = undefined;
    this.activeStreamProjectId = undefined;
    this.hydratedAgents.clear();
    this.promptByRunId.clear();
    this.runStartedAtByRunId.clear();
    this.latestSeqByProject.clear();
  }

  private clearPendingDiffRefresh(agentId?: string): void {
    if (agentId !== undefined) {
      const pending = this.pendingDiffRefreshByAgent.get(agentId);
      if (!pending) {
        return;
      }
      clearTimeout(pending.timer);
      this.pendingDiffRefreshByAgent.delete(agentId);
      for (const resolve of pending.resolvers) {
        resolve(null);
      }
      return;
    }

    for (const pending of this.pendingDiffRefreshByAgent.values()) {
      clearTimeout(pending.timer);
      for (const resolve of pending.resolvers) {
        resolve(null);
      }
    }
    this.pendingDiffRefreshByAgent.clear();
  }

  private async hydrateLiveSession(
    client: DaemonGatewayClient,
    connection: DaemonConnectionInfo,
    source: 'desktop-ipc' | 'env'
  ): Promise<void> {
    this.client = client;
    this.liveSessionBootstrappedAt = Date.now();

    try {
      await client.ping();
      const [
        rawProjects,
        standaloneAgents,
        modelRes,
        configuredModelsRes,
        credRes,
        bridgeRes,
        acpAgentsRes,
        cloudStatusRes,
        globalKbCollections,
        permissionRes,
        generalPrefsRes,
        mcpServersRes,
        kbEmbeddingRes
      ] = await Promise.all([
        client.listProjects(),
        client.listAgents(GENERAL_PROJECT_ID).catch(() => []),
        client.listModelProfiles().catch(() => ({ models: this.state.models })),
        client.listConfiguredModels().catch(() => ({ models: [] })),
        client
          .listProviderCredentials()
          .catch((): ProviderListCredentialsRpcResult => ({
            credentials: defaultProviderCredentials(),
            accounts: defaultProviderAccounts()
          })),
        client.listBridgeStatus().catch(() => ({ bridges: defaultDisabledBridgeStatuses() })),
        client.listAcpAgents().catch(() => ({ agents: defaultAcpAgentDescriptors() })),
        client.getCloudStatus().catch(() => ({ status: defaultCloudConnectionStatus() })),
        client.listKbCollections({ scope: 'global' }).catch(() => []),
        client
          .getPermissionPolicy()
          .catch(() => ({ policy: clonePermissionPolicy(this.state.permissionPolicy) })),
        client
          .getGeneralPreferences()
          .catch(() => ({ preferences: cloneGeneralPreferences(this.state.generalPreferences) })),
        client.listMcpServers().catch(() => ({ servers: [], statuses: [] })),
        client.getKbEmbeddingConfig().catch(() => defaultKbEmbeddingResult())
      ]);

      const projects = rawProjects.filter((p) => p.projectId !== GENERAL_PROJECT_ID);
      const seededProjectCursors: Record<string, number> = {};
      for (const project of rawProjects) {
        const seq = project.lastEventSeq;
        if (typeof seq === 'number' && Number.isFinite(seq) && seq > 0) {
          const cleanSeq = Math.floor(seq);
          seededProjectCursors[project.projectId] = cleanSeq;
          const prevSeq = this.latestSeqByProject.get(project.projectId) ?? 0;
          if (cleanSeq > prevSeq) {
            this.latestSeqByProject.set(project.projectId, cleanSeq);
          }
        }
      }
      const bridgeStatuses =
        bridgeRes.bridges.length > 0 ? bridgeRes.bridges : defaultDisabledBridgeStatuses();
      const acpAgents =
        Array.isArray(acpAgentsRes?.agents) && acpAgentsRes.agents.length > 0
          ? acpAgentsRes.agents
          : defaultAcpAgentDescriptors();
      const cloudStatus =
        cloudStatusRes?.status && typeof cloudStatusRes.status === 'object'
          ? {
              ...defaultCloudConnectionStatus(),
              ...cloudStatusRes.status,
              devices: Array.isArray(cloudStatusRes.status.devices)
                ? cloudStatusRes.status.devices
                : [],
              availableOAuthProviders: Array.isArray(cloudStatusRes.status.availableOAuthProviders)
                ? cloudStatusRes.status.availableOAuthProviders
                : defaultCloudConnectionStatus().availableOAuthProviders
            }
          : defaultCloudConnectionStatus();
      const permissionPolicy = clonePermissionPolicy(permissionRes.policy);
      const generalPreferences = cloneGeneralPreferences(generalPrefsRes.preferences);
      const mcpServers = mcpServersRes.servers;
      const mcpStatuses = mcpServersRes.statuses;
      const kbEmbedding =
        kbEmbeddingRes &&
        typeof kbEmbeddingRes === 'object' &&
        kbEmbeddingRes.config &&
        kbEmbeddingRes.status
          ? kbEmbeddingRes
          : defaultKbEmbeddingResult();
      const providerCredentials =
        credRes.credentials.length > 0 ? credRes.credentials : defaultProviderCredentials();
      const providerAccounts =
        credRes.accounts && credRes.accounts.length > 0
          ? credRes.accounts
          : deriveAccountsFromFamilyCredentials(providerCredentials);
      const resolvedVaultState: ProviderVaultState =
        credRes.vaultState ??
        providerAccounts.find((a) => a.vaultState)?.vaultState ??
        providerCredentials.find((c) => c.vaultState)?.vaultState ??
        'ready';
      const resolvedVaultError = credRes.vaultError;

      if (projects.length === 0) {
        const globalKbDocLists = await Promise.all(
          globalKbCollections.map((c) =>
            client.listKbDocuments({ collectionId: c.collectionId }).catch(() => [])
          )
        );
        const restored = resolveRestoredSessionTarget(
          readWorkspaceSnapshot(this.snapshotStorage),
          [],
          standaloneAgents,
          GENERAL_PROJECT_ID
        );
        const restoredAgent = restored.activeAgentId
          ? standaloneAgents.find((a) => a.agentId === restored.activeAgentId)
          : undefined;
        this.setState((prev) => ({
          ...prev,
          connectionMode: 'live',
          daemonInfo: connection,
          connectionNote: `Connected to local daemon on 127.0.0.1:${connection.port}`,
          lastSeenSeqByProject: {
            ...prev.lastSeenSeqByProject,
            ...seededProjectCursors
          },
          projects: [],
          agents: standaloneAgents,
          collabGroups: [],
          collabMembers: [],
          tasks: [],
          boardMessages: [],
          messages: [],
          diffs: [],
          approvals: [],
          inspectorTurns: [],
          compactions: [],
          agentActivityById: {},
          pendingChoicesByAgent: {},
          resolvedChoicesByCallId: {},
          previewUrlByAgent: {},
          swarmSessionsByAgent: {},
          swarmWorkerMessagesByAgent: {},
          activePlanByAgent: {},
          workbenchTabsByAgent: restored.workbenchTabsByAgent,
          activeWorkbenchTabIdByAgent: restored.activeWorkbenchTabIdByAgent,
          draftsByKey: restored.draftsByKey,
          unsentAttachmentsByKey: restored.unsentAttachmentsByKey,
          scrollTopByAgent: restored.scrollTopByAgent,
          sidebarOpen: restored.sidebarOpen,
          collapsedProjectIds: restored.collapsedProjects,
          pinnedProjectIds: restored.pinnedProjectIds,
          unreadAgentIds: restored.unreadAgentIds,
          models: modelRes.models.length > 0 ? modelRes.models : prev.models,
          configuredModels: configuredModelsRes.models,
          fetchedModelsByProvider: {},
          fetchedModelsByAccount: {},
          providerCredentials,
          providerAccounts,
          vaultState: resolvedVaultState,
          vaultError: resolvedVaultError,
          bridgeStatuses,
          acpAgents,
          cloudStatus,
          permissionPolicy,
          generalPreferences,
          mcpServers,
          mcpStatuses,
          kbEmbeddingConfig: kbEmbedding.config,
          kbEmbeddingStatus: kbEmbedding.status,
          kbCollections: globalKbCollections,
          kbDocuments: globalKbDocLists.flat(),
          kbExcerpts: {},
          reasoningEffortByAgent: mergeReasoningEffortsFromAgents(
            prev.reasoningEffortByAgent,
            standaloneAgents
          ),
          activeProjectId: restored.activeProjectId,
          activeAgentId: restored.activeAgentId,
          activeMainView: restored.activeMainView,
          activeTab: restored.activeMainView,
          newChatDraft: restored.newChatDraft,
          inspectorOpen: restored.inspectorOpen,
          rightPanelTab: restored.rightPanelTab,
          projectSettingsProjectId: null,
          selectedInspectorTurnId: undefined
        }));
        if (restoredAgent) {
          await this.hydrateAgentHistory(GENERAL_PROJECT_ID, restoredAgent.agentId);
          void this.refreshSwarmSession(restoredAgent.agentId).catch(() => undefined);
        }
        this.connectProjectStream(GENERAL_PROJECT_ID);
        return;
      }

      const projectAgentsLists = await Promise.all(
        projects.map((p) => client.listAgents(p.projectId).catch(() => []))
      );
      const allAgents = [...standaloneAgents, ...projectAgentsLists.flat()];
      const restored = resolveRestoredSessionTarget(
        readWorkspaceSnapshot(this.snapshotStorage),
        projects,
        allAgents,
        GENERAL_PROJECT_ID
      );
      const restoredAgent = restored.activeAgentId
        ? allAgents.find((a) => a.agentId === restored.activeAgentId)
        : undefined;
      const targetProjectForAux =
        projects.find((p) => p.projectId === restored.activeProjectId) ?? projects[0];
      if (!targetProjectForAux) {
        return;
      }

      const [collabGroups, projectKbCollections] = await Promise.all([
        client.listCollabGroups(targetProjectForAux.projectId).catch(() => []),
        client.listKbCollections({ projectId: targetProjectForAux.projectId }).catch(() => [])
      ]);

      const mergedKbCollectionsMap = new Map<string, KnowledgeCollection>();
      for (const col of [...globalKbCollections, ...projectKbCollections]) {
        mergedKbCollectionsMap.set(col.collectionId, col);
      }
      const kbCollections = Array.from(mergedKbCollectionsMap.values());

      const [groupMembersLists, groupTaskLists, groupBoardLists, kbDocLists] = await Promise.all([
        Promise.all(collabGroups.map((g) => client.listCollabMembers(g.groupId).catch(() => []))),
        Promise.all(collabGroups.map((g) => client.listGroupTasks(g.groupId).catch(() => []))),
        Promise.all(
          collabGroups.map((g) =>
            client.listBoardMessages({ groupId: g.groupId, limit: 100 }).catch(() => [])
          )
        ),
        Promise.all(
          kbCollections.map((c) =>
            client.listKbDocuments({ collectionId: c.collectionId }).catch(() => [])
          )
        )
      ]);

      const initialStreamProjectId =
        restoredAgent?.projectId ?? targetProjectForAux.projectId ?? GENERAL_PROJECT_ID;

      this.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        daemonInfo: connection,
        connectionNote: `Live daemon authenticated on 127.0.0.1:${connection.port}`,
        lastSeenSeqByProject: {
          ...prev.lastSeenSeqByProject,
          ...seededProjectCursors
        },
        projects,
        agents: allAgents,
        collabGroups,
        collabMembers: groupMembersLists.flat(),
        tasks: groupTaskLists.flat(),
        boardMessages: groupBoardLists.flat(),
        models: modelRes.models.length > 0 ? modelRes.models : prev.models,
        configuredModels: configuredModelsRes.models,
        fetchedModelsByProvider: {},
        fetchedModelsByAccount: {},
        providerCredentials,
        providerAccounts,
        vaultState: resolvedVaultState,
        vaultError: resolvedVaultError,
        bridgeStatuses,
        acpAgents,
        cloudStatus,
        permissionPolicy,
        generalPreferences,
        mcpServers,
        mcpStatuses,
        kbEmbeddingConfig: kbEmbedding.config,
        kbEmbeddingStatus: kbEmbedding.status,
        kbCollections,
        kbDocuments: kbDocLists.flat(),
        kbExcerpts: {},
        reasoningEffortByAgent: mergeReasoningEffortsFromAgents(
          prev.reasoningEffortByAgent,
          allAgents
        ),
        messages: [],
        diffs: [],
        approvals: [],
        inspectorTurns: [],
        compactions: [],
        agentActivityById: {},
        pendingChoicesByAgent: {},
        resolvedChoicesByCallId: {},
        previewUrlByAgent: {},
        swarmSessionsByAgent: {},
        swarmWorkerMessagesByAgent: {},
        activePlanByAgent: {},
        workbenchTabsByAgent: restored.workbenchTabsByAgent,
        activeWorkbenchTabIdByAgent: restored.activeWorkbenchTabIdByAgent,
        draftsByKey: restored.draftsByKey,
        unsentAttachmentsByKey: restored.unsentAttachmentsByKey,
        scrollTopByAgent: restored.scrollTopByAgent,
        sidebarOpen: restored.sidebarOpen,
        collapsedProjectIds: restored.collapsedProjects,
        pinnedProjectIds: restored.pinnedProjectIds,
        unreadAgentIds: restored.unreadAgentIds,
        activeProjectId: restored.activeProjectId,
        activeAgentId: restored.activeAgentId,
        activeMainView: restored.activeMainView,
        activeTab: restored.activeMainView,
        newChatDraft: restored.newChatDraft,
        inspectorOpen: restored.inspectorOpen,
        rightPanelTab: restored.rightPanelTab,
        projectSettingsProjectId: null,
        selectedInspectorTurnId: undefined
      }));

      if (restoredAgent) {
        await this.hydrateAgentHistory(restoredAgent.projectId, restoredAgent.agentId);
        void this.refreshSwarmSession(restoredAgent.agentId).catch(() => undefined);
        if (restoredAgent.projectId !== GENERAL_PROJECT_ID) {
          void this.refreshWorkspaceDiff(restoredAgent.agentId);
        }
      }
      this.connectProjectStream(initialStreamProjectId);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.client = undefined;
      if (source === 'desktop-ipc' || isDesktopShell()) {
        this.setState((prev) => ({
          ...prev,
          connectionMode: 'error',
          connectionNote: detail || 'Failed to connect to local Fugue daemon.',
          streamStatus: 'error'
        }));
      } else {
        this.setState((prev) => ({
          ...prev,
          connectionMode: 'demo',
          connectionNote: `Live daemon connection failed (${detail}); switched to Interactive Demo Mode.`
        }));
      }
    }
  }

  private async hydrateAgentHistory(projectId: string, agentId: string): Promise<void> {
    const client = this.client;
    if (!client || this.state.connectionMode !== 'live' || !agentId) {
      return;
    }

    try {
      const history = await client.getSessionHistory({ projectId, agentId });
      const hydratedMessages = persistedItemsToChatMessages(history.messages);
      const hydratedTurns = history.inspectorTurns.map(persistedTurnToTelemetry);
      const hydratedApprovals = history.pendingApprovals.map(persistedApprovalToPending);
      const hydratedChoices = (history.pendingChoices ?? []).map((req) =>
        userChoiceRequestToPending(req)
      );

      this.setState((prev) => {
        const isAgentBusyOrStreaming =
          prev.messages.some((m) => m.agentId === agentId && m.streaming) ||
          Boolean(prev.agentActivityById[agentId]) ||
          prev.agents.some((a) => a.agentId === agentId && a.lifecycleState === 'WORKING');
        let mergedMessages: ChatTurnMessage[];
        if (isAgentBusyOrStreaming) {
          const existingForAgent = prev.messages.filter((m) => m.agentId === agentId);
          mergedMessages = [
            ...prev.messages.filter((m) => m.agentId !== agentId),
            ...mergeHydratedWithLiveMessages(hydratedMessages, existingForAgent)
          ];
        } else {
          mergedMessages = [
            ...prev.messages.filter((m) => m.agentId !== agentId),
            ...hydratedMessages
          ];
        }

        const otherTurns = prev.inspectorTurns.filter((t) => t.agentId !== agentId);
        const turnById = new Map<string, InspectorTurnTelemetry>();
        for (const t of hydratedTurns) {
          turnById.set(t.id, t);
        }
        if (isAgentBusyOrStreaming) {
          for (const t of prev.inspectorTurns.filter((item) => item.agentId === agentId)) {
            turnById.set(t.id, t);
          }
        }
        const mergedAgentTurns = Array.from(turnById.values());
        const mergedTurns = [...otherTurns, ...mergedAgentTurns];

        const otherApprovals = prev.approvals.filter((a) => a.agentId !== agentId);
        const approvalByKey = new Map<string, PendingToolApproval>();
        for (const a of hydratedApprovals) {
          approvalByKey.set(resolveInteractionScopedKey(a), a);
        }
        const mergedApprovals = [...otherApprovals, ...Array.from(approvalByKey.values())];

        const filteredChoices = hydratedChoices.filter((choice) => {
          const scoped = resolveInteractionScopedKey(choice);
          return !prev.resolvedChoicesByCallId[scoped] && !prev.resolvedChoicesByCallId[choice.callId];
        });
        const nextPendingChoicesByAgent =
          filteredChoices.length > 0
            ? {
                ...prev.pendingChoicesByAgent,
                [agentId]: filteredChoices
              }
            : omitRecordKey(prev.pendingChoicesByAgent, agentId);

        const latestTurn = sortInspectorTurnsDesc(mergedAgentTurns)[0];
        const nextSelectedTurnId =
          prev.activeAgentId === agentId
            ? (mergedAgentTurns.some((t) => t.id === prev.selectedInspectorTurnId)
                ? prev.selectedInspectorTurnId
                : latestTurn?.id)
            : prev.selectedInspectorTurnId;

        return {
          ...prev,
          lastSeenSeqByProject: {
            ...prev.lastSeenSeqByProject,
            [projectId]: Math.max(prev.lastSeenSeqByProject[projectId] ?? 0, history.latestSeq)
          },
          messages: mergedMessages,
          inspectorTurns: mergedTurns,
          approvals: mergedApprovals,
          pendingChoicesByAgent: nextPendingChoicesByAgent,
          ...(history.activePlan
            ? {
                activePlanByAgent: {
                  ...prev.activePlanByAgent,
                  [agentId]: history.activePlan
                }
              }
            : {}),
          selectedInspectorTurnId: nextSelectedTurnId
        };
      });
      this.hydratedAgents.add(agentId);
    } catch {
      // Best-effort history hydration; SSE catch-up still proceeds safely.
    }
  }

  selectProject(projectId: string): void {
    const projectAgents = this.state.agents.filter((a) => a.projectId === projectId);
    const nextAgentId = projectAgents[0]?.agentId ?? '';

    if (projectAgents.length === 0 && this.hasAnyActiveModel()) {
      this.startNewChatDraft(projectId);
    } else {
      const latestTurn = sortInspectorTurnsDesc(
        this.state.inspectorTurns.filter((t) => t.projectId === projectId && t.agentId === nextAgentId)
      )[0];

      this.setState((prev) => ({
        ...prev,
        activeProjectId: projectId,
        activeAgentId: nextAgentId,
        newChatDraft: null,
        ...(nextAgentId ? {} : { inspectorOpen: false }),
        selectedInspectorTurnId: latestTurn?.id
      }));
      if (nextAgentId) {
        void this.refreshWorkspaceDiff(nextAgentId);
      }
    }

    if (this.client && this.state.connectionMode === 'live') {
      void (async () => {
        await this.refreshLiveProject(projectId);
        const targetAgentId =
          this.state.activeProjectId === projectId ? this.state.activeAgentId : nextAgentId;
        if (targetAgentId) {
          await this.hydrateAgentHistory(projectId, targetAgentId);
        }
        const currentAgent = this.state.agents.find((a) => a.agentId === this.state.activeAgentId);
        const desiredProjectId =
          currentAgent?.projectId ?? (this.state.activeProjectId || GENERAL_PROJECT_ID);
        if (desiredProjectId === projectId) {
          this.connectProjectStream(projectId);
        }
      })();
    }
  }

  selectAgent(agentId: string): void {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent) {
      return;
    }
    const prevProjectId = this.state.activeProjectId;
    const latestTurn = sortInspectorTurnsDesc(
      this.state.inspectorTurns.filter((t) => t.agentId === agentId)
    )[0];
    const nextProjectId = agent.projectId === GENERAL_PROJECT_ID ? '' : agent.projectId;
    const isStandalone = agent.projectId === GENERAL_PROJECT_ID;

    this.setState((prev) => {
      const existingTabs = prev.workbenchTabsByAgent[agentId] ?? [];
      const activeDynamicTabId = prev.activeWorkbenchTabIdByAgent[agentId];
      const activeDynamicTab = existingTabs.find((t) => t.id === activeDynamicTabId) ?? existingTabs[0];

      let nextRightTab = activeDynamicTab
        ? paneKindToLegacyRightPanelTab(activeDynamicTab.kind, prev.rightPanelTab)
        : prev.rightPanelTab;
      if (
        isStandalone &&
        !isRightPanelTabAllowedForStandalone(nextRightTab, agentId, prev.previewUrlByAgent)
      ) {
        nextRightTab = 'side-chat';
      } else if (nextRightTab === 'swarm' && !prev.swarmSessionsByAgent[agentId]) {
        nextRightTab = isStandalone ? 'inspector' : 'diff';
      }
      return {
        ...prev,
        activeProjectId: nextProjectId,
        activeAgentId: agentId,
        newChatDraft: null,
        unreadAgentIds: prev.unreadAgentIds.filter((id) => id !== agentId),
        rightPanelTab: nextRightTab,
        selectedInspectorTurnId: latestTurn?.id
      };
    });

    if (!isStandalone) {
      void this.refreshWorkspaceDiff(agentId);
    }

    if (this.client && this.state.connectionMode === 'live') {
      void (async () => {
        if (agent.projectId !== GENERAL_PROJECT_ID && agent.projectId !== prevProjectId) {
          await this.refreshLiveProject(agent.projectId);
        }
        await this.hydrateAgentHistory(agent.projectId, agentId);
        void this.refreshSwarmSession(agentId).catch(() => undefined);
        if (this.state.activeAgentId === agentId) {
          this.connectProjectStream(agent.projectId);
        }
      })();
    }
  }

  openProjectSettings(projectId: string | null): void {
    this.setState((prev) => ({ ...prev, projectSettingsProjectId: projectId }));
    if (
      projectId &&
      projectId !== GENERAL_PROJECT_ID &&
      this.client &&
      this.state.connectionMode === 'live'
    ) {
      void this.refreshProjectKnowledge(projectId);
    }
  }

  listEnabledModels(): ProviderModelConfigItem[] {
    return this.state.configuredModels.filter((model) => model.enabled);
  }

  hasAnyActiveModel(): boolean {
    const hasOnlineRemoteHost =
      this.state.cloudStatus.loggedIn &&
      this.state.cloudStatus.devices.some(
        (d) =>
          d.online &&
          d.isHostNode &&
          d.deviceId !== this.state.cloudStatus.deviceId
      );
    return (
      this.state.configuredModels.some((model) => model.enabled) ||
      this.state.acpAgents.some((agent) => agent.enabled && agent.available) ||
      this.state.bridgeStatuses.some((bridge) => bridge.enabled && bridge.available) ||
      hasOnlineRemoteHost
    );
  }

  async updatePermissionPolicy(patch: PermissionsUpdatePolicyRpcParams): Promise<void> {
    const current = this.state.permissionPolicy;
    const optimistic: ExecutionPermissionPolicy = {
      mode:
        patch.mode !== undefined
          ? (normalizeExecutionPermissionMode(patch.mode) ?? current.mode)
          : current.mode,
      workspaceWritePolicy:
        patch.workspaceWritePolicy !== undefined
          ? patch.workspaceWritePolicy === 'ask'
            ? 'ask'
            : 'auto'
          : current.workspaceWritePolicy,
      allowSafeReadOnlyShell:
        patch.allowSafeReadOnlyShell !== undefined
          ? Boolean(patch.allowSafeReadOnlyShell)
          : current.allowSafeReadOnlyShell,
      allowedCommandPrefixes:
        patch.allowedCommandPrefixes !== undefined
          ? sanitizeStringList(patch.allowedCommandPrefixes)
          : [...current.allowedCommandPrefixes],
      deniedCommandPatterns:
        patch.deniedCommandPatterns !== undefined
          ? sanitizeStringList(patch.deniedCommandPatterns)
          : [...current.deniedCommandPatterns]
    };

    this.setState((prev) => ({
      ...prev,
      permissionPolicy: optimistic
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.updatePermissionPolicy(patch);
      this.setState((prev) => ({
        ...prev,
        permissionPolicy: clonePermissionPolicy(res.policy)
      }));
    }
  }

  setUpdaterClient(client: UpdaterClient): void {
    this.updaterClient = client;
    this.setState((prev) => ({
      ...prev,
      updateState: {
        ...prev.updateState,
        supported: client.supported
      }
    }));
  }

  setAutoDownloadUpdates(enabled: boolean): void {
    writeStoredValue(STORAGE_KEYS.autoDownloadUpdates, enabled ? 'true' : 'false');
    this.setState((prev) => ({
      ...prev,
      updateState: {
        ...prev.updateState,
        autoDownload: enabled
      }
    }));
  }

  dismissUpdateNotice(): void {
    if (!this.state.updateNotice) {
      return;
    }
    this.setState((prev) => ({
      ...prev,
      updateNotice: null
    }));
  }

  async checkForUpdate(options?: {
    silent?: boolean;
    source?: UpdateCheckSource;
  }): Promise<void> {
    const source: UpdateCheckSource =
      options?.source ?? (options?.silent === true ? 'auto' : 'settings');
    const silent = options?.silent ?? source === 'auto';
    if (!this.updaterClient.supported) {
      if (this.state.updateState.supported || (!silent && source === 'menu')) {
        this.setState((prev) => ({
          ...prev,
          updateState: {
            ...prev.updateState,
            supported: false,
            checkSource: source
          },
          ...(!silent && source === 'menu'
            ? {
                updateNotice: {
                  kind: 'error',
                  message: this.preferChineseLocale()
                    ? '当前运行环境不支持应用内自动更新。'
                    : 'In-app auto-updates are only available in packaged desktop builds.',
                  nonce: ++this.updateNoticeNonce
                }
              }
            : {})
        }));
      }
      return;
    }

    const currentStatus = this.state.updateState.status;
    if (
      currentStatus === 'checking' ||
      currentStatus === 'downloading' ||
      currentStatus === 'ready'
    ) {
      return;
    }

    const previousState = this.state.updateState;
    this.setState((prev) => ({
      ...prev,
      ...(source === 'menu' ? { updateNotice: null } : {}),
      updateState: {
        ...prev.updateState,
        supported: true,
        status: 'checking',
        checkSource: source,
        ...(silent ? {} : { error: undefined, isReadOnlyVolume: false })
      }
    }));

    try {
      const info = await this.updaterClient.checkForUpdate();
      if (this.disposed) {
        return;
      }

      const checkedAt = Date.now();
      if (!info) {
        const resolvedVersion =
          this.state.updateState.currentVersion ||
          (await this.updaterClient.getAppVersion().catch(() => ''));
        if (this.disposed) {
          return;
        }
        const effectiveVersion = resolvedVersion || this.state.updateState.currentVersion;
        this.setState((prev) => ({
          ...prev,
          updateState: {
            ...prev.updateState,
            supported: true,
            currentVersion: resolvedVersion || prev.updateState.currentVersion,
            status: 'up-to-date',
            checkSource: source,
            latestVersion: undefined,
            releaseNotes: undefined,
            pubDate: undefined,
            downloadProgress: undefined,
            error: undefined,
            isReadOnlyVolume: false,
            lastCheckedAt: checkedAt
          },
          ...(!silent && source === 'menu'
            ? {
                updateNotice: {
                  kind: 'up-to-date',
                  ...(effectiveVersion ? { version: effectiveVersion } : {}),
                  nonce: ++this.updateNoticeNonce
                }
              }
            : {})
        }));
        return;
      }

      this.setState((prev) => ({
        ...prev,
        updateNotice: null,
        updateState: {
          ...prev.updateState,
          supported: true,
          currentVersion: info.currentVersion || prev.updateState.currentVersion,
          status: 'available',
          checkSource: source,
          latestVersion: info.version,
          releaseNotes: info.body,
          pubDate: info.date,
          downloadProgress: undefined,
          error: undefined,
          isReadOnlyVolume: false,
          lastCheckedAt: checkedAt
        }
      }));

      if (this.state.updateState.autoDownload || source === 'menu') {
        await this.downloadUpdate({ silent });
      }
    } catch (err) {
      if (this.disposed) {
        return;
      }
      if (silent) {
        this.setState((prev) => ({
          ...prev,
          updateState: {
            ...prev.updateState,
            status: previousState.status === 'checking' ? 'idle' : previousState.status
          }
        }));
        return;
      }
      const parsed = parseUpdaterError(err);
      this.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: true,
          status: 'error',
          checkSource: source,
          error: parsed.message,
          isReadOnlyVolume: parsed.isReadOnlyVolume,
          lastCheckedAt: Date.now()
        },
        ...(source === 'menu'
          ? {
              updateNotice: {
                kind: 'error',
                message: parsed.message,
                nonce: ++this.updateNoticeNonce
              }
            }
          : {})
      }));
    }
  }

  async downloadUpdate(options?: { silent?: boolean }): Promise<void> {
    const silent = options?.silent === true;
    if (!this.updaterClient.supported) {
      return;
    }

    const currentStatus = this.state.updateState.status;
    if (currentStatus === 'downloading' || currentStatus === 'ready') {
      return;
    }

    const previousStatus = currentStatus;
    this.setState((prev) => ({
      ...prev,
      updateState: {
        ...prev.updateState,
        supported: true,
        status: 'downloading',
        downloadProgress: { downloaded: 0 },
        error: undefined,
        isReadOnlyVolume: false
      }
    }));

    try {
      await this.updaterClient.downloadUpdate((progress) => {
        if (this.disposed) {
          return;
        }
        this.setState((prev) => {
          if (prev.updateState.status !== 'downloading') {
            return prev;
          }
          return {
            ...prev,
            updateState: {
              ...prev.updateState,
              downloadProgress: progress
            }
          };
        });
      });

      if (this.disposed) {
        return;
      }

      this.setState((prev) => {
        const lastProgress = prev.updateState.downloadProgress;
        return {
          ...prev,
          updateState: {
            ...prev.updateState,
            supported: true,
            status: 'ready',
            downloadProgress:
              lastProgress?.total !== undefined
                ? {
                    downloaded: lastProgress.total,
                    total: lastProgress.total,
                    percent: 100
                  }
                : {
                    downloaded: lastProgress?.downloaded ?? 0,
                    percent: 100
                  },
            error: undefined,
            isReadOnlyVolume: false
          }
        };
      });
    } catch (err) {
      if (this.disposed) {
        return;
      }
      if (silent) {
        this.setState((prev) => ({
          ...prev,
          updateState: {
            ...prev.updateState,
            status: prev.updateState.latestVersion ? 'available' : previousStatus,
            downloadProgress: undefined
          }
        }));
        return;
      }
      const parsed = parseUpdaterError(err);
      this.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: true,
          status: 'error',
          downloadProgress: undefined,
          error: parsed.message,
          isReadOnlyVolume: parsed.isReadOnlyVolume
        }
      }));
    }
  }

  async installAndRestartUpdate(): Promise<void> {
    if (!this.updaterClient.supported) {
      return;
    }

    const currentStatus = this.state.updateState.status;
    if (currentStatus !== 'ready' && !this.state.updateState.isReadOnlyVolume) {
      return;
    }

    try {
      await this.updaterClient.installAndRestart();
    } catch (err) {
      if (this.disposed) {
        return;
      }
      const parsed = parseUpdaterError(err);
      this.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: true,
          status: 'error',
          error: parsed.message,
          isReadOnlyVolume: parsed.isReadOnlyVolume
        }
      }));
    }
  }

  async checkForUpdateIfStale(minIntervalMs = DEFAULT_STALE_UPDATE_CHECK_MS): Promise<void> {
    if (!this.updaterClient.supported || this.disposed) {
      return;
    }
    const lastCheckedAt = this.state.updateState.lastCheckedAt;
    if (lastCheckedAt !== undefined && Date.now() - lastCheckedAt < minIntervalMs) {
      return;
    }
    await this.checkForUpdate({ silent: true });
  }

  async updateGeneralPreferences(patch: PreferencesUpdateRpcParams): Promise<void> {
    const optimistic = cloneGeneralPreferences({
      ...this.state.generalPreferences,
      ...patch
    });
    this.setState((prev) => ({
      ...prev,
      generalPreferences: optimistic
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.updateGeneralPreferences(patch);
      this.setState((prev) => ({
        ...prev,
        generalPreferences: cloneGeneralPreferences(res.preferences)
      }));
    }
  }

  async upsertMcpServer(server: McpUpsertServerRpcParams): Promise<McpServerConfigItem> {
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.upsertMcpServer(server);
      const saved = res.server;
      this.setState((prev) => {
        const exists = prev.mcpServers.some((item) => item.id === saved.id);
        const nextServers = exists
          ? prev.mcpServers.map((item) => (item.id === saved.id ? saved : item))
          : [...prev.mcpServers, saved];
        const nextStatuses = res.status
          ? [
              ...prev.mcpStatuses.filter((st) => st.id !== res.status!.id),
              res.status
            ]
          : prev.mcpStatuses;
        return {
          ...prev,
          mcpServers: nextServers,
          mcpStatuses: nextStatuses
        };
      });
      return saved;
    }

    const id = server.id?.trim() || generateClientId('mcp');
    const saved: McpServerConfigItem = {
      id,
      name: server.name.trim() || id,
      transport: server.transport,
      enabled: server.enabled ?? true,
      ...(server.command !== undefined ? { command: server.command.trim() } : {}),
      ...(server.args !== undefined ? { args: [...server.args] } : {}),
      ...(server.url !== undefined ? { url: server.url.trim() } : {}),
      ...(server.headers !== undefined ? { headers: { ...server.headers } } : {})
    };
    this.setState((prev) => {
      const exists = prev.mcpServers.some((item) => item.id === saved.id);
      return {
        ...prev,
        mcpServers: exists
          ? prev.mcpServers.map((item) => (item.id === saved.id ? saved : item))
          : [...prev.mcpServers, saved]
      };
    });
    return saved;
  }

  async removeMcpServer(id: string): Promise<void> {
    const cleanId = id.trim();
    if (!cleanId) {
      return;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.removeMcpServer({ id: cleanId });
    }
    this.setState((prev) => ({
      ...prev,
      mcpServers: prev.mcpServers.filter((item) => item.id !== cleanId),
      mcpStatuses: prev.mcpStatuses.filter((st) => st.id !== cleanId)
    }));
  }

  async testMcpServer(
    idOrParams: string | McpTestServerRpcParams
  ): Promise<McpTestServerRpcResult> {
    const params: McpTestServerRpcParams =
      typeof idOrParams === 'string' ? { id: idOrParams } : idOrParams;

    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.testMcpServer(params);
      this.setState((prev) => ({
        ...prev,
        mcpStatuses: [
          ...prev.mcpStatuses.filter((st) => st.id !== res.status.id),
          res.status
        ]
      }));
      return res;
    }

    const targetId = params.id ?? params.server?.id ?? 'demo-mcp';
    const demoStatus: McpServerRuntimeStatus = {
      id: targetId,
      connected: true,
      toolCount: 2,
      toolNames: ['demo_search', 'demo_fetch']
    };
    this.setState((prev) => ({
      ...prev,
      mcpStatuses: [
        ...prev.mcpStatuses.filter((st) => st.id !== demoStatus.id),
        demoStatus
      ]
    }));
    return { ok: true, status: demoStatus };
  }

  async refreshWorkspaceDiff(
    agentId: string,
    options?: { immediate?: boolean }
  ): Promise<WorkspaceGitDiffRpcResult | null> {
    if (this.disposed) {
      return null;
    }
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
      this.clearPendingDiffRefresh(agentId);
      return null;
    }

    if (options?.immediate || this.workspaceDiffDebounceMs <= 0) {
      const pending = this.pendingDiffRefreshByAgent.get(agentId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingDiffRefreshByAgent.delete(agentId);
      }
      const result = await this.executeRefreshWorkspaceDiff(agentId);
      if (pending) {
        for (const resolve of pending.resolvers) {
          resolve(result);
        }
      }
      return result;
    }

    return new Promise<WorkspaceGitDiffRpcResult | null>((resolve) => {
      const existing = this.pendingDiffRefreshByAgent.get(agentId);
      if (existing) {
        clearTimeout(existing.timer);
        existing.resolvers.push(resolve);
        existing.timer = setTimeout(() => {
          this.flushPendingDiffRefresh(agentId);
        }, this.workspaceDiffDebounceMs);
        return;
      }

      const timer = setTimeout(() => {
        this.flushPendingDiffRefresh(agentId);
      }, this.workspaceDiffDebounceMs);
      this.pendingDiffRefreshByAgent.set(agentId, {
        timer,
        resolvers: [resolve]
      });
    });
  }

  private flushPendingDiffRefresh(agentId: string): void {
    const pending = this.pendingDiffRefreshByAgent.get(agentId);
    if (!pending) {
      return;
    }
    this.pendingDiffRefreshByAgent.delete(agentId);

    if (this.disposed) {
      for (const resolve of pending.resolvers) {
        resolve(null);
      }
      return;
    }

    void this.executeRefreshWorkspaceDiff(agentId).then((result) => {
      for (const resolve of pending.resolvers) {
        resolve(result);
      }
    });
  }

  private async executeRefreshWorkspaceDiff(
    agentId: string
  ): Promise<WorkspaceGitDiffRpcResult | null> {
    if (this.disposed) {
      return null;
    }
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
      return null;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      try {
        const result = await this.client.getWorkspaceGitDiff({
          projectId: agent.projectId,
          agentId: agent.agentId
        });
        if (this.disposed || !this.state.agents.some((a) => a.agentId === agentId)) {
          return null;
        }
        this.setState((prev) => ({
          ...prev,
          workspaceGitDiffByAgent: {
            ...prev.workspaceGitDiffByAgent,
            [agentId]: result
          }
        }));
        return result;
      } catch {
        return null;
      }
    }

    const demoFiles = this.state.diffs
      .filter((d) => d.projectId === agent.projectId)
      .map((d) => ({
        path: d.filePath,
        status: 'modified' as const,
        staged: false,
        additions: d.additions,
        deletions: d.deletions,
        diff: d.diffPreview
      }));
    const demoResult: WorkspaceGitDiffRpcResult = {
      isGitRepo: true,
      branch: agent.worktreeBranch ?? 'main',
      files: demoFiles
    };
    this.setState((prev) => ({
      ...prev,
      workspaceGitDiffByAgent: {
        ...prev.workspaceGitDiffByAgent,
        [agentId]: demoResult
      }
    }));
    return demoResult;
  }

  async loadWorkspaceTree(
    agentId: string,
    subPath?: string,
    depth?: number
  ): Promise<WorkspaceTreeEntry[]> {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
      return [];
    }

    const cleanSubPath = subPath?.trim();
    const isRootQuery = !cleanSubPath || cleanSubPath === '.';

    if (this.state.connectionMode === 'live' && this.client) {
      const result = await this.client.listWorkspaceTree({
        projectId: agent.projectId,
        agentId: agent.agentId,
        ...(cleanSubPath ? { subPath: cleanSubPath } : {}),
        ...(depth !== undefined ? { depth } : {})
      });
      if (isRootQuery) {
        this.setState((prev) => ({
          ...prev,
          workspaceTreeByAgent: {
            ...prev.workspaceTreeByAgent,
            [agentId]: result.entries
          }
        }));
      }
      return result.entries;
    }

    const demoEntries: WorkspaceTreeEntry[] = [
      {
        name: 'src',
        path: 'src',
        type: 'directory',
        children: [
          { name: 'index.ts', path: 'src/index.ts', type: 'file', size: 1_240 },
          { name: 'runtime.ts', path: 'src/runtime.ts', type: 'file', size: 3_480 }
        ]
      },
      { name: 'README.md', path: 'README.md', type: 'file', size: 860 },
      { name: 'package.json', path: 'package.json', type: 'file', size: 520 }
    ];
    if (isRootQuery) {
      this.setState((prev) => ({
        ...prev,
        workspaceTreeByAgent: {
          ...prev.workspaceTreeByAgent,
          [agentId]: demoEntries
        }
      }));
    }
    return demoEntries;
  }

  async readWorkspaceFile(
    agentId: string,
    filePath: string,
    maxBytes?: number
  ): Promise<WorkspaceReadFileRpcResult> {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
      throw new Error('Workspace files are only available for project agents.');
    }

    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.readWorkspaceFile({
        projectId: agent.projectId,
        agentId: agent.agentId,
        path: filePath,
        ...(maxBytes !== undefined ? { maxBytes } : {})
      });
    }

    const demoContent = `// Demo preview for ${filePath}\nexport const project = '${agent.projectId}';\n`;
    return {
      path: filePath,
      content: demoContent,
      lineCount: 2,
      truncated: false,
      binary: false
    };
  }

  async runWorkspaceCommand(
    agentId: string,
    command: string,
    timeoutMs?: number
  ): Promise<WorkspaceRunCommandRpcResult> {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
      throw new Error('Workspace terminal is only available for project agents.');
    }

    if (this.state.connectionMode === 'live' && this.client) {
      const result = await this.client.runWorkspaceCommand({
        projectId: agent.projectId,
        agentId: agent.agentId,
        command,
        ...(timeoutMs !== undefined ? { timeoutMs } : {})
      });
      void this.refreshWorkspaceDiff(agentId);
      return result;
    }

    const project = this.state.projects.find((p) => p.projectId === agent.projectId);
    return {
      cwd: agent.worktreePath ?? project?.workspaceRoot ?? '/workspace/demo',
      exitCode: 0,
      stdout: `[Demo Mode] $ ${command}\nCommand executed in demo sandbox.\n`,
      stderr: '',
      durationMs: 12,
      timedOut: false
    };
  }

  async sendSideChatPrompt(agentId: string, prompt: string): Promise<void> {
    const trimmed = prompt.trim();
    if (!trimmed || this.state.sideChatBusyByAgent[agentId]) {
      return;
    }
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent) {
      return;
    }

    const priorTurns = this.state.sideChatByAgent[agentId] ?? [];
    const history: SideChatMessageItem[] = priorTurns.map((turn) => ({
      role: turn.role,
      text: turn.text
    }));
    const userTurn: SideChatTurn = {
      id: generateClientId('side-u'),
      role: 'user',
      text: trimmed,
      createdAt: Date.now()
    };

    this.setState((prev) => ({
      ...prev,
      sideChatByAgent: {
        ...prev.sideChatByAgent,
        [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), userTurn]
      },
      sideChatBusyByAgent: {
        ...prev.sideChatBusyByAgent,
        [agentId]: true
      }
    }));

    try {
      if (this.state.connectionMode === 'live' && this.client) {
        const effort = this.state.reasoningEffortByAgent[agentId] ?? agent.reasoningEffort;
        const res = await this.client.runSideChat({
          projectId: agent.projectId,
          parentAgentId: agent.agentId,
          prompt: trimmed,
          history,
          modelId: agent.modelId,
          ...(effort !== undefined ? { reasoningEffort: effort } : {})
        });
        const assistantTurn: SideChatTurn = {
          id: generateClientId('side-a'),
          role: 'assistant',
          text: res.text,
          ...(res.thinking ? { thinking: res.thinking } : {}),
          modelId: res.modelId,
          createdAt: Date.now()
        };
        this.setState((prev) => ({
          ...prev,
          sideChatByAgent: {
            ...prev.sideChatByAgent,
            [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), assistantTurn]
          }
        }));
      } else {
        const assistantTurn: SideChatTurn = {
          id: generateClientId('side-a'),
          role: 'assistant',
          text: `Side-chat summary for "${trimmed}": context stays isolated from the main thread. Click "Insert summary to main chat" whenever you want to bring findings back.`,
          modelId: agent.modelId,
          createdAt: Date.now()
        };
        this.setState((prev) => ({
          ...prev,
          sideChatByAgent: {
            ...prev.sideChatByAgent,
            [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), assistantTurn]
          }
        }));
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const errorTurn: SideChatTurn = {
        id: generateClientId('side-err'),
        role: 'assistant',
        text: `Side chat error: ${detail}`,
        createdAt: Date.now()
      };
      this.setState((prev) => ({
        ...prev,
        sideChatByAgent: {
          ...prev.sideChatByAgent,
          [agentId]: [...(prev.sideChatByAgent[agentId] ?? []), errorTurn]
        }
      }));
    } finally {
      this.setState((prev) => ({
        ...prev,
        sideChatBusyByAgent: {
          ...prev.sideChatBusyByAgent,
          [agentId]: false
        }
      }));
    }
  }

  clearSideChat(agentId: string): void {
    this.setState((prev) => ({
      ...prev,
      sideChatByAgent: omitRecordKey(prev.sideChatByAgent, agentId)
    }));
  }

  insertIntoComposer(agentId: string, text: string, mode: 'append' | 'replace' = 'append'): void {
    const trimmed = mode === 'replace' ? text : text.trim();
    if (!agentId || (!trimmed && mode !== 'replace')) {
      return;
    }
    this.composerInsertNonce += 1;
    this.setState((prev) => ({
      ...prev,
      ...(mode === 'replace'
        ? {
            draftsByKey: {
              ...prev.draftsByKey,
              [`agent:${agentId}`]: trimmed
            },
            composerFocusNonce: prev.composerFocusNonce + 1
          }
        : {}),
      pendingComposerInsert: {
        agentId,
        text: trimmed,
        nonce: this.composerInsertNonce,
        mode
      }
    }));
  }

  setComposerDraft(key: string, text: string): void {
    if (!key) {
      return;
    }
    this.setState((prev) => {
      const current = prev.draftsByKey[key] ?? '';
      if (current === text) {
        return prev;
      }
      if (text.length === 0) {
        if (!(key in prev.draftsByKey)) {
          return prev;
        }
        const nextDrafts = { ...prev.draftsByKey };
        delete nextDrafts[key];
        return { ...prev, draftsByKey: nextDrafts };
      }
      return {
        ...prev,
        draftsByKey: {
          ...prev.draftsByKey,
          [key]: text
        }
      };
    });
  }

  clearPendingComposerInsert(): void {
    if (this.state.pendingComposerInsert === null) {
      return;
    }
    this.setState((prev) => ({
      ...prev,
      pendingComposerInsert: null
    }));
  }

  private notifyInBackground(title: string, body: string): void {
    if (!this.state.generalPreferences.desktopNotifications) {
      return;
    }
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      return;
    }
    const NotificationCtor = (globalThis as { Notification?: typeof Notification }).Notification;
    if (!NotificationCtor || NotificationCtor.permission !== 'granted') {
      return;
    }
    try {
      new NotificationCtor(title, { body });
    } catch {
      // Ignore notification construction errors in restricted WebViews.
    }
  }

  private clearUpdateCheckTimers(): void {
    if (this.initialUpdateCheckTimer !== undefined) {
      clearTimeout(this.initialUpdateCheckTimer);
      this.initialUpdateCheckTimer = undefined;
    }
    if (this.periodicUpdateCheckTimer !== undefined) {
      clearInterval(this.periodicUpdateCheckTimer);
      this.periodicUpdateCheckTimer = undefined;
    }
  }

  private scheduleUpdateChecks(): void {
    this.clearUpdateCheckTimers();
    if (!this.updaterClient.supported || this.disposed) {
      return;
    }
    const initialTimer = setTimeout(() => {
      this.initialUpdateCheckTimer = undefined;
      if (!this.disposed) {
        void this.checkForUpdate({ silent: true });
      }
    }, this.initialUpdateCheckDelayMs);
    (initialTimer as { unref?: () => void }).unref?.();
    this.initialUpdateCheckTimer = initialTimer;

    const periodicTimer = setInterval(() => {
      if (!this.disposed) {
        void this.checkForUpdate({ silent: true });
      }
    }, this.periodicUpdateCheckIntervalMs);
    (periodicTimer as { unref?: () => void }).unref?.();
    this.periodicUpdateCheckTimer = periodicTimer;
  }

  private async initUpdaterOnBootstrap(): Promise<void> {
    if (!this.updaterClient.supported || this.disposed) {
      return;
    }
    this.scheduleUpdateChecks();
    try {
      const version = await this.updaterClient.getAppVersion();
      if (!this.disposed && version.trim().length > 0) {
        this.setState((prev) => ({
          ...prev,
          updateState: {
            ...prev.updateState,
            supported: this.updaterClient.supported,
            currentVersion: version.trim()
          }
        }));
      }
    } catch {
      // Ignore startup version lookup failures (e.g. non-updater mocks).
    }
  }

  isAgentPinned(agentId: string): boolean {
    return this.state.pinnedAgentIds.includes(agentId);
  }

  togglePinAgent(agentId: string): boolean {
    const cleanId = agentId.trim();
    if (!cleanId) {
      return false;
    }
    const currentlyPinned = this.state.pinnedAgentIds.includes(cleanId);
    const nextPinned = currentlyPinned
      ? this.state.pinnedAgentIds.filter((id) => id !== cleanId)
      : [cleanId, ...this.state.pinnedAgentIds];
    writeStoredValue(STORAGE_KEYS.pinnedAgentIds, JSON.stringify(nextPinned));
    this.setState((prev) => ({
      ...prev,
      pinnedAgentIds: nextPinned
    }));
    return !currentlyPinned;
  }

  getStandaloneChats(): AgentInstanceSummary[] {
    return sortAgentsWithPinnedFirst(
      this.state.agents.filter((agent) => agent.projectId === GENERAL_PROJECT_ID),
      this.state.pinnedAgentIds
    );
  }

  getProjectAgents(projectId: string): AgentInstanceSummary[] {
    return sortAgentsWithPinnedFirst(
      this.state.agents.filter((agent) => agent.projectId === projectId),
      this.state.pinnedAgentIds
    );
  }

  setActiveTab(tab: WorkbenchTabId): void {
    this.setState((prev) => ({
      ...prev,
      activeTab: tab,
      activeMainView:
        tab === 'chat' || tab === 'collab' || tab === 'knowledge' ? tab : prev.activeMainView
    }));
  }

  setActiveMainView(view: ActiveMainView): void {
    this.setState((prev) => ({
      ...prev,
      activeMainView: view,
      activeTab: view
    }));
  }

  setSidebarOpen(open: boolean): void {
    this.setState((prev) => ({ ...prev, sidebarOpen: open }));
  }

  toggleSidebar(): void {
    this.setState((prev) => ({ ...prev, sidebarOpen: !prev.sidebarOpen }));
  }

  toggleProjectCollapsed(projectId: string): void {
    const cleanId = projectId.trim();
    if (!cleanId) {
      return;
    }
    this.setState((prev) => {
      const exists = prev.collapsedProjectIds.includes(cleanId);
      return {
        ...prev,
        collapsedProjectIds: exists
          ? prev.collapsedProjectIds.filter((id) => id !== cleanId)
          : [...prev.collapsedProjectIds, cleanId]
      };
    });
  }

  togglePinProject(projectId: string): boolean {
    const cleanId = projectId.trim();
    if (!cleanId) {
      return false;
    }
    const currentlyPinned = this.state.pinnedProjectIds.includes(cleanId);
    this.setState((prev) => ({
      ...prev,
      pinnedProjectIds: currentlyPinned
        ? prev.pinnedProjectIds.filter((id) => id !== cleanId)
        : [cleanId, ...prev.pinnedProjectIds]
    }));
    return !currentlyPinned;
  }

  markAgentUnread(agentId: string): void {
    const cleanId = agentId.trim();
    if (!cleanId || this.state.unreadAgentIds.includes(cleanId)) {
      return;
    }
    this.setState((prev) => ({
      ...prev,
      unreadAgentIds: prev.unreadAgentIds.includes(cleanId)
        ? prev.unreadAgentIds
        : [...prev.unreadAgentIds, cleanId]
    }));
  }

  markAgentRead(agentId: string): void {
    const cleanId = agentId.trim();
    if (!cleanId || !this.state.unreadAgentIds.includes(cleanId)) {
      return;
    }
    this.setState((prev) => ({
      ...prev,
      unreadAgentIds: prev.unreadAgentIds.filter((id) => id !== cleanId)
    }));
  }

  toggleAgentUnread(agentId: string): boolean {
    const cleanId = agentId.trim();
    if (!cleanId) {
      return false;
    }
    const isUnread = this.state.unreadAgentIds.includes(cleanId);
    if (isUnread) {
      this.markAgentRead(cleanId);
      return false;
    }
    this.markAgentUnread(cleanId);
    return true;
  }

  setComposerAttachments(composerKey: string, next: PersistedUnsentAttachments): void {
    const key = composerKey.trim();
    if (!key) {
      return;
    }
    const hasImages = Boolean(next.images && next.images.length > 0);
    const hasFiles = Boolean(next.files && next.files.length > 0);
    this.setState((prev) => ({
      ...prev,
      unsentAttachmentsByKey:
        !hasImages && !hasFiles
          ? omitRecordKey(prev.unsentAttachmentsByKey, key)
          : {
              ...prev.unsentAttachmentsByKey,
              [key]: {
                ...(hasImages ? { images: next.images } : {}),
                ...(hasFiles ? { files: next.files } : {})
              }
            }
    }));
  }

  /**
   * Records per-agent chat scroll offset silently (zero React re-renders during continuous scroll)
   * while scheduling debounced workspace snapshot persistence.
   */
  setAgentScrollTop(agentId: string, scrollTop: number): void {
    const cleanId = agentId.trim();
    if (!cleanId || !Number.isFinite(scrollTop)) {
      return;
    }
    const clamped = Math.max(0, Math.round(scrollTop));
    if (this.state.scrollTopByAgent[cleanId] === clamped) {
      return;
    }
    this.state = {
      ...this.state,
      scrollTopByAgent: {
        ...this.state.scrollTopByAgent,
        [cleanId]: clamped
      }
    };
    this.scheduleWorkspaceSnapshotPersist();
  }

  flushWorkspaceSnapshot(): boolean {
    if (this.snapshotSaveTimer !== undefined) {
      clearTimeout(this.snapshotSaveTimer);
      this.snapshotSaveTimer = undefined;
    }
    const s = this.state;
    const snapshot: WorkspaceSnapshotV1 = {
      version: 1,
      savedAt: Date.now(),
      activeProjectId: s.activeProjectId,
      activeAgentId: s.activeAgentId,
      activeMainView: s.activeMainView,
      newChatDraft: s.newChatDraft,
      sidebarOpen: s.sidebarOpen,
      collapsedProjects: s.collapsedProjectIds,
      pinnedProjectIds: s.pinnedProjectIds,
      unreadAgentIds: s.unreadAgentIds,
      inspectorOpen: s.inspectorOpen,
      rightPanelTab: s.rightPanelTab,
      workbenchTabsByAgent: s.workbenchTabsByAgent,
      activeWorkbenchTabIdByAgent: s.activeWorkbenchTabIdByAgent,
      draftsByKey: s.draftsByKey,
      unsentAttachmentsByKey: s.unsentAttachmentsByKey,
      scrollTopByAgent: s.scrollTopByAgent
    };
    return writeWorkspaceSnapshot(snapshot, this.snapshotStorage);
  }

  private scheduleWorkspaceSnapshotPersist(): void {
    if (this.disposed) {
      return;
    }
    if (this.snapshotDebounceMs === 0) {
      this.flushWorkspaceSnapshot();
      return;
    }
    if (this.snapshotSaveTimer !== undefined) {
      clearTimeout(this.snapshotSaveTimer);
    }
    this.snapshotSaveTimer = setTimeout(() => {
      this.snapshotSaveTimer = undefined;
      if (!this.disposed) {
        this.flushWorkspaceSnapshot();
      }
    }, this.snapshotDebounceMs);
  }

  private preferChineseLocale(): boolean {
    if (this.state.localePreference === 'zh-CN') {
      return true;
    }
    if (this.state.localePreference === 'en') {
      return false;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
      return navigator.language.toLowerCase().startsWith('zh');
    }
    return false;
  }

  private triggerLazyLoadForTabKind(agentId: string, kind: WorkbenchPaneTabKind): void {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent) {
      return;
    }
    const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
    if (!isStandalone) {
      if (kind === 'diff') {
        void this.refreshWorkspaceDiff(agentId);
      } else if (kind === 'files' && !this.state.workspaceTreeByAgent[agentId]) {
        void this.loadWorkspaceTree(agentId);
      }
    }
    if (kind === 'swarm' && this.state.connectionMode === 'live' && this.client) {
      void this.refreshSwarmSession(agentId).catch(() => undefined);
    }
  }

  openWorkbenchTab(agentId: string, spec: OpenWorkbenchTabSpec): WorkbenchPaneTab {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    const isStandalone = agent?.projectId === GENERAL_PROJECT_ID;
    const requestedKind: WorkbenchPaneTabKind =
      isStandalone && PROJECT_ONLY_WORKBENCH_TAB_KINDS.has(spec.kind) ? 'new-tab' : spec.kind;
    const cleanFilePath = spec.filePath?.trim() || undefined;
    const cleanUrl = spec.url?.trim() || undefined;
    const preferZh = this.preferChineseLocale();

    const existingTabs = this.state.workbenchTabsByAgent[agentId] ?? [];
    let matchedTab: WorkbenchPaneTab | undefined;

    if (spec.id) {
      matchedTab = existingTabs.find((t) => t.id === spec.id);
    } else if (SINGLETON_WORKBENCH_TAB_KINDS.has(requestedKind) && spec.reuseSingleton !== false) {
      matchedTab = existingTabs.find((t) => t.kind === requestedKind);
    } else if (requestedKind === 'files') {
      if (cleanFilePath) {
        matchedTab = existingTabs.find(
          (t) => t.kind === 'files' && t.filePath === cleanFilePath
        );
      } else if (spec.reuseSingleton === true) {
        matchedTab = existingTabs.find((t) => t.kind === 'files');
      }
    } else if (requestedKind === 'browser') {
      if (cleanUrl && spec.reuseSingleton !== false) {
        matchedTab = existingTabs.find((t) => t.kind === 'browser' && t.url === cleanUrl);
      }
      if (!matchedTab && spec.reuseSingleton === true) {
        matchedTab = existingTabs.find((t) => t.kind === 'browser');
      }
    } else if (requestedKind === 'terminal' && spec.reuseSingleton === true) {
      matchedTab = existingTabs.find((t) => t.kind === 'terminal');
    }

    let targetTab: WorkbenchPaneTab;
    if (matchedTab) {
      const updatedTitle =
        spec.title?.trim() ||
        (cleanUrl && cleanUrl !== matchedTab.url
          ? deriveWorkbenchTabTitle({ kind: requestedKind, url: cleanUrl }, preferZh)
          : cleanFilePath && cleanFilePath !== matchedTab.filePath
            ? deriveWorkbenchTabTitle({ kind: requestedKind, filePath: cleanFilePath }, preferZh)
            : matchedTab.title);
      targetTab = {
        ...matchedTab,
        title: updatedTitle,
        ...(cleanFilePath !== undefined ? { filePath: cleanFilePath } : {}),
        ...(spec.scrollLine !== undefined ? { scrollLine: spec.scrollLine } : {}),
        ...(cleanUrl !== undefined ? { url: cleanUrl } : {}),
        ...(spec.artifactLang !== undefined ? { artifactLang: spec.artifactLang } : {}),
        ...(spec.artifactCode !== undefined ? { artifactCode: spec.artifactCode } : {})
      };
    } else {
      const tabId = spec.id?.trim() || generateClientId(`tab-${requestedKind}`);
      targetTab = {
        id: tabId,
        kind: requestedKind,
        title: deriveWorkbenchTabTitle(
          { kind: requestedKind, title: spec.title, filePath: cleanFilePath, url: cleanUrl },
          preferZh
        ),
        ...(cleanFilePath !== undefined ? { filePath: cleanFilePath } : {}),
        ...(spec.scrollLine !== undefined ? { scrollLine: spec.scrollLine } : {}),
        ...(cleanUrl !== undefined ? { url: cleanUrl } : {}),
        ...(spec.artifactLang !== undefined ? { artifactLang: spec.artifactLang } : {}),
        ...(spec.artifactCode !== undefined ? { artifactCode: spec.artifactCode } : {}),
        ...(requestedKind === 'terminal'
          ? { ptySessionId: spec.ptySessionId?.trim() || tabId }
          : {}),
        createdAt: Date.now()
      };
    }

    this.setState((prev) => {
      const prevTabs = prev.workbenchTabsByAgent[agentId] ?? [];
      const nextTabs = matchedTab
        ? prevTabs.map((t) => (t.id === targetTab.id ? targetTab : t))
        : [...prevTabs, targetTab];

      const isActiveAgent = prev.activeAgentId === agentId && prev.newChatDraft === null;
      return {
        ...prev,
        workbenchTabsByAgent: {
          ...prev.workbenchTabsByAgent,
          [agentId]: nextTabs
        },
        activeWorkbenchTabIdByAgent: {
          ...prev.activeWorkbenchTabIdByAgent,
          [agentId]: targetTab.id
        },
        ...(cleanUrl && requestedKind === 'browser'
          ? {
              previewUrlByAgent: {
                ...prev.previewUrlByAgent,
                [agentId]: cleanUrl
              }
            }
          : {}),
        ...(isActiveAgent
          ? {
              inspectorOpen: true,
              rightPanelTab: paneKindToLegacyRightPanelTab(targetTab.kind, prev.rightPanelTab)
            }
          : {})
      };
    });

    this.triggerLazyLoadForTabKind(agentId, targetTab.kind);
    return targetTab;
  }

  selectWorkbenchTab(agentId: string, tabId: string): void {
    const existingTabs = this.state.workbenchTabsByAgent[agentId] ?? [];
    const target = existingTabs.find((t) => t.id === tabId);
    if (!target) {
      return;
    }

    this.setState((prev) => {
      const isActiveAgent = prev.activeAgentId === agentId && prev.newChatDraft === null;
      return {
        ...prev,
        activeWorkbenchTabIdByAgent: {
          ...prev.activeWorkbenchTabIdByAgent,
          [agentId]: target.id
        },
        ...(isActiveAgent
          ? {
              inspectorOpen: true,
              rightPanelTab: paneKindToLegacyRightPanelTab(target.kind, prev.rightPanelTab)
            }
          : {})
      };
    });

    this.triggerLazyLoadForTabKind(agentId, target.kind);
  }

  closeWorkbenchTab(agentId: string, tabId: string): void {
    const existingTabs = this.state.workbenchTabsByAgent[agentId] ?? [];
    const closedIdx = existingTabs.findIndex((t) => t.id === tabId);
    if (closedIdx === -1) {
      return;
    }

    let nextActiveKind: WorkbenchPaneTabKind | undefined;
    this.setState((prev) => {
      const currentTabs = prev.workbenchTabsByAgent[agentId] ?? [];
      const idx = currentTabs.findIndex((t) => t.id === tabId);
      if (idx === -1) {
        return prev;
      }
      const remaining = currentTabs.filter((t) => t.id !== tabId);
      const isActiveAgent = prev.activeAgentId === agentId;

      if (remaining.length === 0) {
        return {
          ...prev,
          workbenchTabsByAgent: omitRecordKey(prev.workbenchTabsByAgent, agentId),
          activeWorkbenchTabIdByAgent: omitRecordKey(prev.activeWorkbenchTabIdByAgent, agentId),
          ...(isActiveAgent ? { inspectorOpen: false } : {})
        };
      }

      const prevActiveId = prev.activeWorkbenchTabIdByAgent[agentId];
      const nextActiveTab =
        prevActiveId === tabId
          ? remaining[Math.min(idx, remaining.length - 1)]!
          : (remaining.find((t) => t.id === prevActiveId) ?? remaining[remaining.length - 1]!);
      nextActiveKind = nextActiveTab.kind;

      return {
        ...prev,
        workbenchTabsByAgent: {
          ...prev.workbenchTabsByAgent,
          [agentId]: remaining
        },
        activeWorkbenchTabIdByAgent: {
          ...prev.activeWorkbenchTabIdByAgent,
          [agentId]: nextActiveTab.id
        },
        ...(isActiveAgent
          ? {
              rightPanelTab: paneKindToLegacyRightPanelTab(nextActiveTab.kind, prev.rightPanelTab)
            }
          : {})
      };
    });

    if (nextActiveKind) {
      this.triggerLazyLoadForTabKind(agentId, nextActiveKind);
    }
  }

  updateWorkbenchTab(
    agentId: string,
    tabId: string,
    patch: Partial<
      Pick<
        WorkbenchPaneTab,
        'kind' | 'title' | 'filePath' | 'scrollLine' | 'url' | 'ptySessionId' | 'artifactLang' | 'artifactCode'
      >
    >
  ): void {
    const existingTabs = this.state.workbenchTabsByAgent[agentId] ?? [];
    const current = existingTabs.find((t) => t.id === tabId);
    if (!current) {
      return;
    }

    const agent = this.state.agents.find((a) => a.agentId === agentId);
    const isStandalone = agent?.projectId === GENERAL_PROJECT_ID;
    const nextKind: WorkbenchPaneTabKind =
      patch.kind !== undefined
        ? isStandalone && PROJECT_ONLY_WORKBENCH_TAB_KINDS.has(patch.kind)
          ? 'new-tab'
          : patch.kind
        : current.kind;
    const nextFilePath =
      patch.filePath !== undefined ? patch.filePath.trim() || undefined : current.filePath;
    const nextScrollLine =
      patch.scrollLine !== undefined
        ? Number.isFinite(patch.scrollLine) && patch.scrollLine >= 1
          ? Math.trunc(patch.scrollLine)
          : undefined
        : current.scrollLine;
    const nextUrl = patch.url !== undefined ? patch.url.trim() || undefined : current.url;
    const nextArtifactLang =
      patch.artifactLang !== undefined ? patch.artifactLang : current.artifactLang;
    const nextArtifactCode =
      patch.artifactCode !== undefined ? patch.artifactCode : current.artifactCode;
    const preferZh = this.preferChineseLocale();

    const kindOrTargetChanged =
      patch.kind !== undefined || patch.filePath !== undefined || patch.url !== undefined;
    const nextTitle =
      patch.title?.trim() ||
      (kindOrTargetChanged
        ? deriveWorkbenchTabTitle(
            { kind: nextKind, filePath: nextFilePath, url: nextUrl },
            preferZh
          )
        : current.title);

    const nextPtySessionId =
      nextKind === 'terminal'
        ? (patch.ptySessionId?.trim() || current.ptySessionId || current.id)
        : patch.ptySessionId !== undefined
          ? patch.ptySessionId.trim() || undefined
          : current.ptySessionId;

    const updated: WorkbenchPaneTab = {
      ...current,
      kind: nextKind,
      title: nextTitle,
      ...(nextFilePath !== undefined ? { filePath: nextFilePath } : { filePath: undefined }),
      ...(nextScrollLine !== undefined ? { scrollLine: nextScrollLine } : { scrollLine: undefined }),
      ...(nextUrl !== undefined ? { url: nextUrl } : { url: undefined }),
      ...(nextArtifactLang !== undefined ? { artifactLang: nextArtifactLang } : {}),
      ...(nextArtifactCode !== undefined ? { artifactCode: nextArtifactCode } : {}),
      ...(nextPtySessionId !== undefined
        ? { ptySessionId: nextPtySessionId }
        : { ptySessionId: undefined })
    };

    this.setState((prev) => {
      const prevTabs = prev.workbenchTabsByAgent[agentId] ?? [];
      const nextTabs = prevTabs.map((t) => (t.id === tabId ? updated : t));
      const isActiveTab =
        prev.activeAgentId === agentId && prev.activeWorkbenchTabIdByAgent[agentId] === tabId;

      return {
        ...prev,
        workbenchTabsByAgent: {
          ...prev.workbenchTabsByAgent,
          [agentId]: nextTabs
        },
        ...(nextKind === 'browser' && nextUrl
          ? {
              previewUrlByAgent: {
                ...prev.previewUrlByAgent,
                [agentId]: nextUrl
              }
            }
          : {}),
        ...(isActiveTab
          ? {
              rightPanelTab: paneKindToLegacyRightPanelTab(updated.kind, prev.rightPanelTab)
            }
          : {})
      };
    });

    if (patch.kind !== undefined && patch.kind !== current.kind) {
      this.triggerLazyLoadForTabKind(agentId, nextKind);
    }
  }

  openArtifactPreview(
    agentId: string,
    spec: { lang: ArtifactPreviewLanguage; code: string; title?: string }
  ): WorkbenchPaneTab {
    const fallbackTitle =
      spec.title?.trim() ||
      (spec.lang === 'svg'
        ? 'SVG Preview'
        : spec.lang === 'mermaid'
          ? 'Mermaid Diagram'
          : 'HTML Preview');
    return this.openWorkbenchTab(agentId, {
      kind: 'artifact',
      title: fallbackTitle,
      artifactLang: spec.lang,
      artifactCode: spec.code,
      reuseSingleton: false
    });
  }

  openRightPanel(tab: RightPanelTabId): void {
    const activeAgentId = this.state.activeAgentId;
    if (!activeAgentId || this.state.newChatDraft !== null) {
      return;
    }
    const agent = this.state.agents.find((a) => a.agentId === activeAgentId);
    if (!agent) {
      return;
    }
    const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
    const resolvedTab: RightPanelTabId =
      isStandalone &&
      !isRightPanelTabAllowedForStandalone(tab, activeAgentId, this.state.previewUrlByAgent)
        ? 'side-chat'
        : tab;

    const mappedKind = legacyRightPanelTabToPaneKind(resolvedTab);
    this.openWorkbenchTab(activeAgentId, {
      kind: mappedKind,
      ...(mappedKind === 'browser' && this.state.previewUrlByAgent[activeAgentId]
        ? { url: this.state.previewUrlByAgent[activeAgentId] }
        : {}),
      reuseSingleton: true
    });

    this.setState((prev) => ({
      ...prev,
      inspectorOpen: true,
      rightPanelTab: resolvedTab
    }));
  }

  toggleRightPanelTab(tab: RightPanelTabId): void {
    const activeAgentId = this.state.activeAgentId;
    if (!activeAgentId || this.state.newChatDraft !== null) {
      return;
    }
    const agent = this.state.agents.find((a) => a.agentId === activeAgentId);
    if (!agent) {
      return;
    }
    const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
    const resolvedTab: RightPanelTabId =
      isStandalone &&
      !isRightPanelTabAllowedForStandalone(tab, activeAgentId, this.state.previewUrlByAgent)
        ? 'side-chat'
        : tab;

    if (this.state.inspectorOpen && this.state.rightPanelTab === resolvedTab) {
      this.setState((prev) => ({ ...prev, inspectorOpen: false }));
      return;
    }
    this.openRightPanel(resolvedTab);
  }

  setRightPanelWidth(width: number): void {
    const clamped = clampRightPanelWidth(width);
    writeStoredValue(STORAGE_KEYS.rightPanelWidth, String(clamped));
    this.setState((prev) => ({ ...prev, rightPanelWidth: clamped }));
  }

  toggleInspector(open?: boolean): void {
    const nextOpen = open !== undefined ? open : !this.state.inspectorOpen;
    if (!nextOpen) {
      this.setState((prev) => ({ ...prev, inspectorOpen: false }));
      return;
    }

    const activeAgentId = this.state.activeAgentId;
    if (!activeAgentId || this.state.newChatDraft !== null) {
      this.setState((prev) => ({ ...prev, inspectorOpen: false }));
      return;
    }
    const agent = this.state.agents.find((a) => a.agentId === activeAgentId);
    if (!agent) {
      this.setState((prev) => ({ ...prev, inspectorOpen: false }));
      return;
    }

    const existingTabs = this.state.workbenchTabsByAgent[activeAgentId] ?? [];
    if (existingTabs.length > 0) {
      const activeId = this.state.activeWorkbenchTabIdByAgent[activeAgentId] ?? existingTabs[0]!.id;
      this.selectWorkbenchTab(activeAgentId, activeId);
      return;
    }

    const isStandalone = agent.projectId === GENERAL_PROJECT_ID;
    const defaultTab: RightPanelTabId = isStandalone
      ? 'inspector'
      : (this.state.workspaceGitDiffByAgent[activeAgentId]?.files.length ?? 0) > 0
        ? 'diff'
        : 'files';

    this.openRightPanel(defaultTab);
  }

  setThemePreference(pref: ThemePreference): void {
    writeStoredValue(STORAGE_KEYS.theme, pref);
    this.setState((prev) => ({ ...prev, themePreference: pref }));
  }

  setLocalePreference(pref: LocalePreference): void {
    writeStoredValue(STORAGE_KEYS.locale, pref);
    this.setState((prev) => ({ ...prev, localePreference: pref }));
  }

  setSendShortcut(pref: SendShortcutPreference): void {
    writeStoredValue(STORAGE_KEYS.sendShortcut, pref);
    this.setState((prev) => ({ ...prev, sendShortcut: pref }));
  }

  selectInspectorTurn(turnId: string): void {
    this.setState((prev) => ({ ...prev, selectedInspectorTurnId: turnId }));
  }

  /**
   * Computes live context utilization against the agent's currently selected model
   * so switching Big -> Small immediately recalculates % and exposes whether the
   * next turn will project a lossless compacted view while keeping full canonical history.
   */
  getAgentContextProjectionStatus(agentId?: string): AgentContextProjectionStatus | null {
    const targetAgentId = agentId ?? this.state.activeAgentId;
    if (!targetAgentId) {
      return null;
    }
    const agent = this.state.agents.find((a) => a.agentId === targetAgentId);
    if (!agent) {
      return null;
    }
    const latestTurn = sortInspectorTurnsDesc(
      this.state.inspectorTurns.filter((t) => t.agentId === targetAgentId)
    )[0];
    if (!latestTurn) {
      return null;
    }

    const configuredModel = this.state.configuredModels.find((m) => m.modelId === agent.modelId);
    const modelProfile = this.state.models.find((m) => m.id === agent.modelId);
    const isModelSwitched = agent.modelId !== latestTurn.modelId;

    const effectiveContextLimit =
      configuredModel?.effectiveContextLimit ??
      modelProfile?.effectiveContextLimit ??
      latestTurn.effectiveContextLimit;
    const maxContextWindow =
      configuredModel?.maxContextWindow ??
      modelProfile?.maxContextWindow ??
      Math.max(effectiveContextLimit, latestTurn.effectiveContextLimit);
    const maxOutputTokens =
      configuredModel?.maxOutputTokens ?? modelProfile?.maxOutputTokens ?? 16_384;
    const triggerThreshold = isModelSwitched
      ? computeTriggerThreshold({
          maxContextWindow,
          effectiveContextLimit,
          maxOutputTokens
        })
      : latestTurn.triggerThreshold;
    const usagePercent =
      effectiveContextLimit > 0
        ? Math.round((latestTurn.estimatedInputTokens / effectiveContextLimit) * 100)
        : 0;

    return {
      agentId: targetAgentId,
      targetModelId: agent.modelId,
      estimatedInputTokens: latestTurn.estimatedInputTokens,
      effectiveContextLimit,
      triggerThreshold,
      usagePercent,
      exceedsModelThreshold: latestTurn.estimatedInputTokens >= triggerThreshold,
      isModelSwitched
    };
  }

  openCitation(docId: string, startLine: number, endLine: number): void {
    this.setState((prev) => ({
      ...prev,
      activeCitation: { docId, startLine, endLine }
    }));
  }

  closeCitation(): void {
    this.setState((prev) => ({ ...prev, activeCitation: null }));
  }

  async sendPrompt(
    text: string,
    options?: {
      swarmMode?: boolean;
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      agentId?: string;
      projectId?: string;
    }
  ): Promise<void> {
    const prompt = text.trim();
    const clonedAttachments = cloneAttachments(options?.attachments);
    const clonedFileAttachments = cloneFileAttachments(options?.fileAttachments);
    if (
      !prompt &&
      (!clonedAttachments || clonedAttachments.length === 0) &&
      (!clonedFileAttachments || clonedFileAttachments.length === 0)
    ) {
      return;
    }

    let targetAgentId = options?.agentId?.trim() || this.state.activeAgentId;
    if (!targetAgentId) {
      await this.createStandaloneChat();
      targetAgentId = this.state.activeAgentId;
    }

    const { connectionMode } = this.state;
    if (!targetAgentId) {
      return;
    }

    const activeAgent = this.state.agents.find((a) => a.agentId === targetAgentId);
    const activeChoices = this.state.pendingChoicesByAgent[targetAgentId] ?? [];
    const hasAnyAttachments =
      (clonedAttachments && clonedAttachments.length > 0) ||
      (clonedFileAttachments && clonedFileAttachments.length > 0);
    if (activeChoices.length > 0 && prompt.length > 0 && !hasAnyAttachments) {
      await this.submitUserChoice(targetAgentId, resolveInteractionScopedKey(activeChoices[0]!), {
        selectedOptionIds: [],
        customText: prompt
      });
      this.setState((prev) => ({
        ...prev,
        draftsByKey: omitRecordKey(prev.draftsByKey, `agent:${targetAgentId}`),
        previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, targetAgentId)
      }));
      return;
    }

    const isAwaitingApprovalSteer =
      activeAgent?.lifecycleState === 'AWAITING_APPROVAL' ||
      this.state.approvals.some((a) => a.agentId === targetAgentId && a.status === 'pending');
    const isMidRunSteer = activeAgent?.lifecycleState === 'WORKING' || isAwaitingApprovalSteer;

    const targetProjectId =
      options?.projectId?.trim() ||
      activeAgent?.projectId ||
      this.state.activeProjectId ||
      GENERAL_PROJECT_ID;
    const swarmMode =
      options?.swarmMode === true ||
      hasSwarmSlashPrefix(prompt) ||
      Boolean(this.state.swarmModeByAgent[targetAgentId]);

    if (activeAgent && isGenericAgentTitle(activeAgent.displayName)) {
      const autoTitle = deriveAgentTitleFromPrompt(
        prompt ||
          (clonedAttachments?.length
            ? clonedAttachments[0]?.fileName ?? 'Image'
            : clonedFileAttachments?.length
              ? clonedFileAttachments[0]?.fileName ?? 'File'
              : ''),
        24
      );
      if (autoTitle.length > 0) {
        // Optimistic title updates synchronously; persist asynchronously without blocking session.send.
        void this.renameAgent(targetAgentId, autoTitle).catch(() => undefined);
      }
    }

    const agentMessages = this.state.messages.filter((m) => m.agentId === targetAgentId);
    const nextTurn =
      agentMessages.reduce((max, item) => Math.max(max, item.turn), 0) + 1;
    const rawEffort: ReasoningEffortLevel =
      normalizeReasoningEffort(
        this.state.reasoningEffortByAgent[targetAgentId] ?? activeAgent?.reasoningEffort
      ) ?? 'default';
    const reasoningEffort = activeAgent
      ? clampEffortForCapability(
          activeAgent.engineType,
          activeAgent.modelId,
          rawEffort,
          this.state.models,
          this.state.configuredModels
        )
      : rawEffort;

    const runId = generateClientId('run');
    const clientMessageId = generateClientId('user');
    if (!isMidRunSteer) {
      this.promptByRunId.set(runId, prompt);
    }

    const startedAt = Date.now();
    const userMsg: ChatTurnMessage = {
      id: clientMessageId,
      projectId: targetProjectId,
      agentId: targetAgentId,
      runId,
      role: 'user',
      kind: 'chat',
      turn: nextTurn,
      text: prompt,
      ...(clonedAttachments && clonedAttachments.length > 0
        ? { attachments: clonedAttachments }
        : {}),
      ...(clonedFileAttachments && clonedFileAttachments.length > 0
        ? { fileAttachments: clonedFileAttachments }
        : {}),
      createdAt: startedAt
    };

    this.setState((prev) => ({
      ...prev,
      messages: [...prev.messages, userMsg],
      draftsByKey: omitRecordKey(prev.draftsByKey, `agent:${targetAgentId}`),
      unsentAttachmentsByKey: omitRecordKey(prev.unsentAttachmentsByKey, `agent:${targetAgentId}`),
      previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, targetAgentId),
      agents: prev.agents.map((a) =>
        a.agentId === targetAgentId ? { ...a, lifecycleState: 'WORKING' } : a
      ),
      ...(isAwaitingApprovalSteer
        ? {
            approvals: prev.approvals.map((a) =>
              a.agentId === targetAgentId && a.status === 'pending'
                ? {
                    ...a,
                    status: 'rejected',
                    feedback: `Superseded by new user instruction: ${prompt}`
                  }
                : a
            )
          }
        : {}),
      agentActivityById: isMidRunSteer
        ? {
            ...prev.agentActivityById,
            [targetAgentId]: prev.agentActivityById[targetAgentId] ?? {
              phase: 'connecting',
              startedAt
            }
          }
        : {
            ...prev.agentActivityById,
            [targetAgentId]: { phase: 'connecting', startedAt }
          }
    }));

    if (connectionMode === 'live' && this.client) {
      const activeRemoteTarget = this.state.remoteTargetByKey[`agent:${targetAgentId}`];
      if (activeRemoteTarget) {
        await this.dispatchPromptViaRemoteHost({
          target: activeRemoteTarget,
          localProjectId: targetProjectId,
          localAgentId: targetAgentId,
          prompt,
          runId,
          nextTurn
        });
        return;
      }
      this.connectProjectStream(targetProjectId);
      try {
        const sendResult = await this.client.sendSessionPrompt({
          projectId: targetProjectId,
          agentId: targetAgentId,
          prompt,
          runId,
          clientMessageId,
          reasoningEffort,
          ...(activeAgent?.permissionMode !== undefined
            ? { permissionMode: activeAgent.permissionMode }
            : {}),
          ...(swarmMode ? { swarmMode: true } : {}),
          ...(clonedAttachments && clonedAttachments.length > 0
            ? { attachments: clonedAttachments }
            : {}),
          ...(clonedFileAttachments && clonedFileAttachments.length > 0
            ? { fileAttachments: clonedFileAttachments }
            : {})
        });
        if (sendResult && !sendResult.accepted) {
          this.promptByRunId.delete(runId);
          const detail = 'A previous turn is still running for this conversation.';
          // Remove the rejected optimistic bubble WITHOUT flipping the running agent to WAITING.
          this.setState((prev) => ({
            ...prev,
            messages: prev.messages.filter((m) => m.id !== clientMessageId),
            statusBanner: detail
          }));
        } else if (sendResult?.accepted && sendResult.runId && sendResult.runId !== runId) {
          // Mid-run steering reuses the active run's runId on the daemon; align optimistic bubble runId.
          const serverRunId = sendResult.runId;
          this.setState((prev) => ({
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === clientMessageId ? { ...m, runId: serverRunId } : m
            )
          }));
        }
      } catch (err) {
        this.promptByRunId.delete(runId);
        const detail = err instanceof Error ? err.message : String(err);
        const classified = classifyRunError(detail);
        if (isMidRunSteer) {
          // Keep the underlying active run intact if a steering RPC fails transiently.
          this.setState((prev) => ({
            ...prev,
            messages: prev.messages.filter((m) => m.id !== clientMessageId),
            statusBanner: `Failed to steer active run: ${detail}`
          }));
        } else {
          this.setState((prev) => ({
            ...prev,
            agents: prev.agents.map((a) =>
              a.agentId === targetAgentId ? { ...a, lifecycleState: 'WAITING' } : a
            ),
            agentActivityById: omitRecordKey(prev.agentActivityById, targetAgentId),
            messages: [
              ...prev.messages,
              {
                id: generateClientId('err'),
                projectId: targetProjectId,
                agentId: targetAgentId,
                runId,
                role: 'system',
                kind: 'error',
                turn: nextTurn,
                text: detail,
                errorDetail: detail,
                isCredentialError: classified.isCredentialError,
                errorCode: classified.errorCode,
                failedPrompt: prompt,
                createdAt: Date.now()
              }
            ],
            statusBanner: `Failed to send prompt: ${detail}`
          }));
          if (classified.errorCode === 'auth_rejected') {
            void this.refreshRuntimeSettings();
          }
        }
      }
      return;
    }

    if (!isMidRunSteer) {
      this.simulateDemoStreamingTurn(targetProjectId, targetAgentId, nextTurn, prompt, runId);
    }
  }

  async retryFailedMessage(errorMessageId: string, prompt: string): Promise<void> {
    const trimmed = prompt.trim();
    if (!trimmed) {
      return;
    }

    const activeAgent = this.state.agents.find((a) => a.agentId === this.state.activeAgentId);
    if (
      activeAgent &&
      (activeAgent.lifecycleState === 'WORKING' || activeAgent.lifecycleState === 'AWAITING_APPROVAL')
    ) {
      return;
    }

    this.setState((prev) => {
      const errorMsg = prev.messages.find((m) => m.id === errorMessageId);
      if (!errorMsg) {
        return prev;
      }
      const failedRunId = errorMsg.runId;
      const runHasAssistant =
        failedRunId !== undefined &&
        prev.messages.some(
          (m) => m.agentId === errorMsg.agentId && m.runId === failedRunId && m.role === 'assistant'
        );

      // Remove the stale error card and (if uncommitted with no assistant reply) its dangling failed user bubble.
      const nextMessages = prev.messages.filter((m) => {
        if (m.id === errorMessageId) {
          return false;
        }
        if (
          failedRunId !== undefined &&
          !runHasAssistant &&
          m.agentId === errorMsg.agentId &&
          m.runId === failedRunId &&
          m.role === 'user' &&
          m.text === trimmed
        ) {
          return false;
        }
        return true;
      });
      return { ...prev, messages: nextMessages };
    });

    await this.sendPrompt(trimmed);
  }

  async abortActiveRun(agentId: string): Promise<void> {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent) {
      return;
    }

    // Clear any local demo stream timers and flush buffered deltas before transitioning state.
    for (const timer of this.demoStreamTimers) {
      clearTimeout(timer);
    }
    this.demoStreamTimers.clear();
    this.batcher.flushNow();

    // Instant optimistic stop (<16ms): restore UI responsiveness IMMEDIATELY before awaiting RPC
    // so clicking Stop never freezes behind a congested or slow daemon socket.
    this.setState((prev) => {
      const pendingForAgent = prev.pendingChoicesByAgent[agentId] ?? [];
      const nextResolved = { ...prev.resolvedChoicesByCallId };
      const now = Date.now();
      for (const pending of pendingForAgent) {
        const scopedKey = resolveInteractionScopedKey(pending);
        if (!nextResolved[scopedKey]) {
          nextResolved[scopedKey] = {
            callId: pending.callId,
            scopedKey,
            runId: pending.runId,
            projectId: pending.projectId,
            agentId: pending.agentId,
            question: pending.question,
            options: pending.options,
            selectedOptionIds: [],
            selectedLabels: [],
            cancelled: true,
            resolvedAt: now
          };
        }
      }
      return {
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === agentId ? { ...a, lifecycleState: 'WAITING' } : a
        ),
        agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
        pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, agentId),
        resolvedChoicesByCallId: nextResolved,
        approvals: prev.approvals.map((a) =>
          a.agentId === agentId && a.status === 'pending'
            ? { ...a, status: 'rejected', feedback: 'Aborted by user.' }
            : a
        ),
        messages: prev.messages.map((m) =>
          m.agentId === agentId && (m.streaming || m.toolSteps?.some((s) => s.status === 'running'))
            ? {
                ...m,
                streaming: false,
                ...(m.toolSteps
                  ? {
                      toolSteps: m.toolSteps.map((step) =>
                        step.status === 'running'
                          ? { ...step, status: 'failed' as const, ok: false, finishedAt: now }
                          : step
                      )
                    }
                  : {})
              }
            : m
        )
      };
    });

    if (this.state.connectionMode === 'live' && this.client) {
      try {
        await this.client.abortSession({
          projectId: agent.projectId,
          agentId
        });
      } catch {
        // Optimistic stop already restored UI responsiveness cleanly.
      }
      void this.hydrateAgentHistory(agent.projectId, agentId).catch(() => undefined);
    }
  }

  async sendChatMessage(
    promptText: string,
    options?: {
      swarmMode?: boolean;
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
    }
  ): Promise<void> {
    return this.sendPrompt(promptText, options);
  }

  async resolveToolApproval(
    callIdOrScopedKey: string,
    approved: boolean,
    feedback?: string,
    rememberForSession?: boolean
  ): Promise<void> {
    const approval = this.state.approvals.find(
      (a) => a.status === 'pending' && matchesInteractionKey(a, callIdOrScopedKey)
    );
    if (!approval || approval.status !== 'pending') {
      return;
    }
    const targetScopedKey = resolveInteractionScopedKey(approval);

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.approveTool({
        projectId: approval.projectId,
        agentId: approval.agentId,
        runId: approval.runId,
        callId: approval.callId,
        approved,
        ...(feedback?.trim() ? { feedback: feedback.trim() } : {}),
        ...(rememberForSession ? { rememberForSession: true } : {})
      });
    }

    const trimmedFeedback = feedback?.trim();
    this.setState((prev) => ({
      ...prev,
      approvals: prev.approvals.map((a) =>
        resolveInteractionScopedKey(a) === targetScopedKey
          ? {
              ...a,
              status: approved ? 'approved' : 'rejected',
              ...(trimmedFeedback ? { feedback: trimmedFeedback } : {})
            }
          : a
      ),
      // Keep WORKING on both approval and rejection because NativeRuntimeKernel feeds the
      // decision + steering feedback back to the LLM and continues the turn loop.
      agents: prev.agents.map((ag) =>
        ag.agentId === approval.agentId ? { ...ag, lifecycleState: 'WORKING' } : ag
      ),
      agentActivityById: {
        ...prev.agentActivityById,
        [approval.agentId]: {
          phase: 'connecting',
          startedAt: prev.agentActivityById[approval.agentId]?.startedAt ?? Date.now()
        }
      },
      tasks: prev.tasks.map((task) =>
        task.assigneeAgentId === approval.agentId && task.status === 'blocked'
          ? {
              ...task,
              status: approved ? 'in_progress' : 'blocked',
              deliverableSummary: approved
                ? 'Tool approval granted — running verification tests.'
                : `Rejected with steering feedback: ${trimmedFeedback || 'revise command'}`
            }
          : task
      ),
      statusBanner: approved
        ? `Approved ${approval.toolName} (${approval.callId}).`
        : `Rejected ${approval.toolName} with steering feedback.`
    }));
  }

  async submitUserChoice(
    agentId: string,
    callIdOrScopedKey: string,
    answer: UserChoiceAnswer
  ): Promise<void> {
    const pendingList = this.state.pendingChoicesByAgent[agentId] ?? [];
    const choice = pendingList.find((item) =>
      matchesInteractionKey(item, callIdOrScopedKey, { agentId })
    );
    if (!choice) {
      return;
    }
    const scopedKey = resolveInteractionScopedKey(choice);

    const selectedOptionIds = Array.isArray(answer.selectedOptionIds)
      ? answer.selectedOptionIds.filter((id): id is string => typeof id === 'string')
      : [];
    const customText =
      typeof answer.customText === 'string' && answer.customText.trim().length > 0
        ? answer.customText.trim()
        : undefined;
    const cancelled = Boolean(answer.cancelled);

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.answerUserChoice({
        projectId: choice.projectId,
        agentId: choice.agentId,
        runId: choice.runId,
        callId: choice.callId,
        selectedOptionIds,
        ...(customText !== undefined ? { customText } : {}),
        ...(cancelled ? { cancelled: true } : {})
      });
    }

    const resolved: ResolvedUserChoice = {
      callId: choice.callId,
      scopedKey,
      runId: choice.runId,
      projectId: choice.projectId,
      agentId: choice.agentId,
      question: choice.question,
      options: choice.options,
      selectedOptionIds,
      selectedLabels: resolveChoiceLabels(choice.options, selectedOptionIds),
      ...(customText !== undefined ? { customText } : {}),
      ...(cancelled ? { cancelled: true } : {}),
      resolvedAt: Date.now()
    };

    this.setState((prev) => {
      const remaining = (prev.pendingChoicesByAgent[agentId] ?? []).filter(
        (item) => resolveInteractionScopedKey(item) !== scopedKey
      );
      const nextPendingByAgent =
        remaining.length > 0
          ? { ...prev.pendingChoicesByAgent, [agentId]: remaining }
          : omitRecordKey(prev.pendingChoicesByAgent, agentId);

      return {
        ...prev,
        pendingChoicesByAgent: nextPendingByAgent,
        resolvedChoicesByCallId: {
          ...prev.resolvedChoicesByCallId,
          [scopedKey]: resolved
        },
        agents: prev.agents.map((ag) =>
          ag.agentId === agentId && ag.lifecycleState === 'AWAITING_APPROVAL'
            ? { ...ag, lifecycleState: 'WORKING' }
            : ag
        ),
        agentActivityById: {
          ...prev.agentActivityById,
          [agentId]: {
            phase: 'connecting',
            startedAt: prev.agentActivityById[agentId]?.startedAt ?? Date.now()
          }
        }
      };
    });
  }

  setPreviewUrl(agentId: string, url: string | null): void {
    const cleanAgentId = agentId.trim();
    if (!cleanAgentId) {
      return;
    }
    const cleanUrl = url?.trim() ?? '';
    this.setState((prev) => ({
      ...prev,
      previewUrlByAgent: cleanUrl
        ? { ...prev.previewUrlByAgent, [cleanAgentId]: cleanUrl }
        : omitRecordKey(prev.previewUrlByAgent, cleanAgentId)
    }));
  }

  toggleSwarmMode(agentId?: string, enabled?: boolean): void {
    if (!agentId && this.state.newChatDraft !== null) {
      this.setState((prev) => {
        if (!prev.newChatDraft) {
          return prev;
        }
        const nextEnabled =
          enabled !== undefined ? enabled : !Boolean(prev.newChatDraft.swarmMode);
        return {
          ...prev,
          newChatDraft: {
            ...prev.newChatDraft,
            swarmMode: nextEnabled
          }
        };
      });
      return;
    }

    const targetAgentId = agentId ?? this.state.activeAgentId;
    if (!targetAgentId) {
      return;
    }
    const nextEnabled =
      enabled !== undefined ? enabled : !Boolean(this.state.swarmModeByAgent[targetAgentId]);
    this.setState((prev) => ({
      ...prev,
      swarmModeByAgent: {
        ...prev.swarmModeByAgent,
        [targetAgentId]: nextEnabled
      }
    }));
  }

  async refreshSwarmSession(agentId?: string): Promise<SwarmSessionSnapshot | null> {
    const targetAgentId = agentId ?? this.state.activeAgentId;
    if (!targetAgentId) {
      return null;
    }
    const agent = this.state.agents.find((a) => a.agentId === targetAgentId);
    if (!agent) {
      return this.state.swarmSessionsByAgent[targetAgentId] ?? null;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      try {
        const res = await this.client.getSwarmSession({
          projectId: agent.projectId,
          agentId: agent.agentId
        });
        this.setState((prev) => ({
          ...prev,
          swarmSessionsByAgent: res.swarm
            ? { ...prev.swarmSessionsByAgent, [agent.agentId]: res.swarm }
            : omitRecordKey(prev.swarmSessionsByAgent, agent.agentId)
        }));
        return res.swarm;
      } catch {
        return this.state.swarmSessionsByAgent[targetAgentId] ?? null;
      }
    }

    return this.state.swarmSessionsByAgent[targetAgentId] ?? null;
  }

  async stopSwarm(agentId?: string): Promise<void> {
    const targetAgentId = agentId ?? this.state.activeAgentId;
    if (!targetAgentId) {
      return;
    }
    const existing = this.state.swarmSessionsByAgent[targetAgentId];
    const agent = this.state.agents.find((a) => a.agentId === targetAgentId);
    const projectId = existing?.projectId ?? agent?.projectId;
    if (!projectId) {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.stopSwarm({
        projectId,
        coordinatorAgentId: targetAgentId
      });
      this.setState((prev) => {
        const current = prev.swarmSessionsByAgent[targetAgentId];
        const nextSwarm =
          res.swarm ??
          (current
            ? {
                ...current,
                status: 'stopped' as const,
                workers: current.workers.map((w) =>
                  w.state === 'working' || w.state === 'waiting'
                    ? { ...w, state: 'stopped' as const }
                    : w
                ),
                updatedAt: Date.now()
              }
            : undefined);
        return {
          ...prev,
          swarmSessionsByAgent: nextSwarm
            ? { ...prev.swarmSessionsByAgent, [targetAgentId]: nextSwarm }
            : prev.swarmSessionsByAgent
        };
      });
      return;
    }

    if (existing) {
      this.setState((prev) => {
        const current = prev.swarmSessionsByAgent[targetAgentId];
        if (!current) {
          return prev;
        }
        return {
          ...prev,
          swarmSessionsByAgent: {
            ...prev.swarmSessionsByAgent,
            [targetAgentId]: {
              ...current,
              status: 'stopped',
              workers: current.workers.map((w) =>
                w.state === 'working' || w.state === 'waiting'
                  ? { ...w, state: 'stopped' as const }
                  : w
              ),
              updatedAt: Date.now()
            }
          }
        };
      });
    }
  }

  async loadSwarmWorkerMessages(
    workerAgentId: string,
    projectId?: string
  ): Promise<ChatTurnMessage[]> {
    const cleanWorkerId = workerAgentId.trim();
    if (!cleanWorkerId) {
      return [];
    }

    let resolvedProjectId = projectId?.trim();
    if (!resolvedProjectId) {
      const owningSwarm = Object.values(this.state.swarmSessionsByAgent).find((swarm) =>
        swarm.workers.some((w) => w.agentId === cleanWorkerId)
      );
      resolvedProjectId = owningSwarm?.projectId;
    }
    if (!resolvedProjectId) {
      const activeAgent = this.state.agents.find((a) => a.agentId === this.state.activeAgentId);
      resolvedProjectId = activeAgent?.projectId || this.state.activeProjectId || GENERAL_PROJECT_ID;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.getSwarmWorkerMessages({
        projectId: resolvedProjectId,
        workerAgentId: cleanWorkerId
      });
      const mapped = persistedItemsToChatMessages(res.messages);
      this.setState((prev) => ({
        ...prev,
        swarmWorkerMessagesByAgent: {
          ...prev.swarmWorkerMessagesByAgent,
          [cleanWorkerId]: mapped
        }
      }));
      return mapped;
    }

    return this.state.swarmWorkerMessagesByAgent[cleanWorkerId] ?? [];
  }

  async updateModelSweetSpot(modelId: string, requestedLimit: number): Promise<void> {
    const model = this.state.models.find((m) => m.id === modelId);
    if (!model) {
      return;
    }
    const clamped = clampSweetSpot(requestedLimit, model.maxContextWindow, model.maxOutputTokens);

    this.setState((prev) => ({
      ...prev,
      models: prev.models.map((m) =>
        m.id === modelId ? { ...m, effectiveContextLimit: clamped } : m
      ),
      configuredModels: prev.configuredModels.map((cm) =>
        cm.modelId === modelId ? { ...cm, effectiveContextLimit: clamped } : cm
      )
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      try {
        const updated = await this.client.updateModelSweetSpot({
          modelId,
          effectiveContextLimit: clamped
        });
        this.setState((prev) => ({
          ...prev,
          models: prev.models.map((m) => (m.id === modelId ? updated : m))
        }));
      } catch (err) {
        this.setState((prev) => ({
          ...prev,
          statusBanner: `Sweet-spot update rejected: ${err instanceof Error ? err.message : String(err)}`
        }));
      }
    }
  }

  async postHumanBoardMessage(groupId: string, content: string, mentions: string[]): Promise<void> {
    const trimmed = content.trim();
    if (!trimmed) {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.postBoardMessage({
        groupId,
        mentions,
        content: trimmed
      });
      this.setState((prev) => ({
        ...prev,
        boardMessages: [
          ...prev.boardMessages.filter(
            (m) => !(m.groupId === res.message.groupId && m.msgSeq === res.message.msgSeq)
          ),
          res.message
        ].sort((a, b) => a.msgSeq - b.msgSeq)
      }));
      return;
    }

    const nextSeq =
      this.state.boardMessages.reduce((max, item) => Math.max(max, item.msgSeq), 0) + 1;
    const msg = {
      msgSeq: nextSeq,
      groupId,
      mentions,
      content: trimmed,
      createdAt: Date.now()
    };

    this.setState((prev) => ({
      ...prev,
      boardMessages: [...prev.boardMessages, msg]
    }));
  }

  async registerProject(name: string, workspaceRoot: string): Promise<ProjectWorkspace> {
    const cleanName = name.trim();
    const cleanRoot = workspaceRoot.trim();
    if (!cleanName || !cleanRoot) {
      throw new Error('Project name and workspace folder path are required.');
    }

    let created: ProjectWorkspace;
    if (this.state.connectionMode === 'live' && this.client) {
      created = await this.client.registerProject(cleanName, cleanRoot);
    } else {
      created = {
        projectId: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        workspaceRoot: cleanRoot,
        createdAt: Date.now()
      };
    }

    const existingProjectAgent = this.state.agents.find((a) => a.projectId === created.projectId);
    this.setState((prev) => ({
      ...prev,
      projects: [
        ...prev.projects.filter((p) => p.projectId !== created.projectId),
        created
      ],
      activeProjectId: created.projectId,
      activeAgentId: existingProjectAgent?.agentId ?? '',
      selectedInspectorTurnId: undefined,
      statusBanner: `Registered workspace "${created.name}" (${created.workspaceRoot}).`
    }));

    if (!existingProjectAgent && this.hasAnyActiveModel()) {
      this.startNewChatDraft(created.projectId);
    }

    if (this.state.connectionMode === 'live' && this.client) {
      await this.refreshLiveProject(created.projectId);
      this.connectProjectStream(created.projectId);
    }

    return created;
  }

  async createAgent(input: CreateWorkbenchAgentInput): Promise<AgentInstanceSummary> {
    const projectId = input.projectId ?? this.state.activeProjectId;
    const cleanName = input.displayName.trim();
    const cleanModelId = input.modelId.trim();
    if (!projectId) {
      throw new Error('Register or select a Project Workspace before creating an agent.');
    }
    if (!cleanName || !cleanModelId) {
      throw new Error('Agent display name and model ID are required.');
    }

    let created: AgentInstanceSummary;
    if (this.state.connectionMode === 'live' && this.client) {
      created = await this.client.createAgent({
        projectId,
        displayName: cleanName,
        engineType: input.engineType,
        modelId: cleanModelId,
        ...(input.isolationMode ? { isolationMode: input.isolationMode } : {}),
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
      });
    } else {
      const slug = cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 18) || 'agent';
      created = {
        agentId: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId,
        displayName: cleanName,
        engineType: input.engineType,
        modelId: cleanModelId,
        isolationMode: input.isolationMode ?? 'shared_tree',
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
        ...(input.isolationMode === 'git_worktree'
          ? { worktreeBranch: `ca/${projectId.replace(/^proj[-_]?/, '').slice(0, 10)}/${slug}` }
          : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
        lifecycleState: 'WAITING',
        createdAt: Date.now()
      };
    }

    this.setState((prev) => ({
      ...prev,
      agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
      activeProjectId: created.projectId,
      activeAgentId: created.agentId,
      newChatDraft: null,
      activeMainView: 'chat',
      activeTab: 'chat',
      statusBanner: `Created ${created.displayName} (${created.engineType} · ${created.modelId}).`
    }));

    return created;
  }

  async addProjectWorkspace(
    workspaceRoot: string,
    name?: string,
    options?: { bindToDraft?: boolean }
  ): Promise<ProjectWorkspace | undefined> {
    const trimmedRoot = workspaceRoot.trim();
    if (!trimmedRoot) {
      return undefined;
    }

    const normalizedTarget = normalizeWorkspacePath(trimmedRoot);
    const existing = this.state.projects.find(
      (project) => normalizeWorkspacePath(project.workspaceRoot) === normalizedTarget
    );
    if (existing) {
      if (options?.bindToDraft) {
        this.setDraftProject(existing.projectId);
      } else {
        this.selectProject(existing.projectId);
      }
      return existing;
    }

    const derivedName = name?.trim() || extractFolderBasename(trimmedRoot);
    const previousDraft = options?.bindToDraft ? this.state.newChatDraft : null;
    const registered = await this.registerProject(derivedName, trimmedRoot);
    if (options?.bindToDraft && previousDraft) {
      this.setState((prev) => ({
        ...prev,
        activeAgentId: '',
        newChatDraft: {
          ...previousDraft,
          projectId: registered.projectId
        }
      }));
      this.setDraftProject(registered.projectId);
    }
    return registered;
  }

  async renameProject(projectId: string, name: string): Promise<ProjectWorkspace | undefined> {
    const cleanProjectId = projectId.trim();
    const cleanName = name.trim();
    if (!cleanProjectId || !cleanName) {
      throw new Error('Project ID and name are required.');
    }
    const existing = this.state.projects.find((p) => p.projectId === cleanProjectId);
    if (!existing) {
      return undefined;
    }

    let updated: ProjectWorkspace;
    if (this.state.connectionMode === 'live' && this.client) {
      updated = await this.client.renameProject({ projectId: cleanProjectId, name: cleanName });
    } else {
      updated = { ...existing, name: cleanName };
    }

    this.setState((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.projectId === cleanProjectId ? updated : p)),
      statusBanner: `Renamed project to "${updated.name}".`
    }));
    return updated;
  }

  async inspectDeleteProjectSafety(
    projectId: string
  ): Promise<ProjectInspectDeleteSafetyRpcResult | null> {
    const cleanProjectId = projectId.trim();
    if (!cleanProjectId) {
      return null;
    }
    const target = this.state.projects.find((p) => p.projectId === cleanProjectId);
    if (!target) {
      return null;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.inspectDeleteProjectSafety(cleanProjectId);
    }
    return {
      projectId: cleanProjectId,
      safeToDelete: true,
      unsafeAgents: []
    };
  }

  async deleteProject(
    projectId: string,
    worktreeAction?: WorktreeDeleteAction
  ): Promise<void> {
    const cleanProjectId = projectId.trim();
    const target = this.state.projects.find((p) => p.projectId === cleanProjectId);
    if (!target) {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.deleteProject({
        projectId: cleanProjectId,
        ...(worktreeAction !== undefined ? { worktreeAction } : {})
      });
    }

    const removedAgentIds = new Set(
      this.state.agents.filter((a) => a.projectId === cleanProjectId).map((a) => a.agentId)
    );
    const nativeResources = collectAgentNativeResources(
      this.state.workbenchTabsByAgent,
      removedAgentIds
    );
    const ptyPrefixes = Array.from(removedAgentIds).map((id) => `pty-${id}-`);
    if (
      nativeResources.browserTabIds.length > 0 ||
      nativeResources.ptySessionIds.length > 0 ||
      ptyPrefixes.length > 0
    ) {
      void this.cleanupNativeResourcesImpl({
        ...nativeResources,
        ptyPrefixes
      }).catch(() => undefined);
    }
    const removedGroupIds = new Set(
      this.state.collabGroups.filter((g) => g.projectId === cleanProjectId).map((g) => g.groupId)
    );
    const removedCollectionIds = new Set(
      this.state.kbCollections
        .filter((c) => c.scope === 'project' && c.projectId === cleanProjectId)
        .map((c) => c.collectionId)
    );
    const removedDocIds = new Set(
      this.state.kbDocuments
        .filter((d) => removedCollectionIds.has(d.collectionId))
        .map((d) => d.docId)
    );

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent
    };
    for (const agentId of removedAgentIds) {
      delete nextEffortMap[agentId];
      this.hydratedAgents.delete(agentId);
      this.clearPendingDiffRefresh(agentId);
    }
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));
    const nextPinned = this.state.pinnedAgentIds.filter((id) => !removedAgentIds.has(id));
    if (nextPinned.length !== this.state.pinnedAgentIds.length) {
      writeStoredValue(STORAGE_KEYS.pinnedAgentIds, JSON.stringify(nextPinned));
    }

    let nextFocusAgent: AgentInstanceSummary | undefined;
    let nextStreamProjectId = GENERAL_PROJECT_ID;

    this.setState((prev) => {
      const remainingProjects = prev.projects.filter((p) => p.projectId !== cleanProjectId);
      const remainingAgents = prev.agents.filter((a) => a.projectId !== cleanProjectId);
      const activeWasRemoved =
        prev.activeProjectId === cleanProjectId || removedAgentIds.has(prev.activeAgentId);

      const fallbackAgent = activeWasRemoved
        ? (remainingAgents.find((a) => a.projectId === remainingProjects[0]?.projectId) ??
          remainingAgents[0])
        : remainingAgents.find((a) => a.agentId === prev.activeAgentId);

      nextFocusAgent = fallbackAgent;
      const nextActiveAgentId = fallbackAgent?.agentId ?? '';
      const nextActiveProjectId = activeWasRemoved
        ? fallbackAgent?.projectId === GENERAL_PROJECT_ID
          ? ''
          : (fallbackAgent?.projectId ?? remainingProjects[0]?.projectId ?? '')
        : prev.activeProjectId;

      nextStreamProjectId =
        fallbackAgent?.projectId ?? (nextActiveProjectId || GENERAL_PROJECT_ID);

      const nextActivity = { ...prev.agentActivityById };
      const nextPendingChoices = { ...prev.pendingChoicesByAgent };
      const nextPreviewUrls = { ...prev.previewUrlByAgent };
      const nextSwarmSessions = { ...prev.swarmSessionsByAgent };
      const nextSwarmModes = { ...prev.swarmModeByAgent };
      const nextWorkspaceDiffs = { ...prev.workspaceGitDiffByAgent };
      const nextWorkspaceTrees = { ...prev.workspaceTreeByAgent };
      const nextSideChats = { ...prev.sideChatByAgent };
      const nextSideChatBusy = { ...prev.sideChatBusyByAgent };
      const nextWorkbenchTabs = { ...prev.workbenchTabsByAgent };
      const nextActiveWorkbenchTabs = { ...prev.activeWorkbenchTabIdByAgent };
      const nextDrafts = { ...prev.draftsByKey };
      const nextPreviousDrafts = { ...prev.previousDraftByAgent };
      for (const agentId of removedAgentIds) {
        delete nextActivity[agentId];
        delete nextPendingChoices[agentId];
        delete nextPreviewUrls[agentId];
        delete nextSwarmSessions[agentId];
        delete nextSwarmModes[agentId];
        delete nextWorkspaceDiffs[agentId];
        delete nextWorkspaceTrees[agentId];
        delete nextSideChats[agentId];
        delete nextSideChatBusy[agentId];
        delete nextWorkbenchTabs[agentId];
        delete nextActiveWorkbenchTabs[agentId];
        delete nextDrafts[`agent:${agentId}`];
        delete nextPreviousDrafts[agentId];
      }
      const nextResolvedChoices: Record<string, ResolvedUserChoice> = {};
      for (const [k, v] of Object.entries(prev.resolvedChoicesByCallId)) {
        if (v.projectId !== cleanProjectId && !removedAgentIds.has(v.agentId)) {
          nextResolvedChoices[k] = v;
        }
      }

      const nextExcerpts = { ...prev.kbExcerpts };
      for (const docId of removedDocIds) {
        delete nextExcerpts[docId];
      }

      const remainingTurns = prev.inspectorTurns.filter((t) => t.projectId !== cleanProjectId);
      const latestTurn = sortInspectorTurnsDesc(
        remainingTurns.filter((t) => t.agentId === nextActiveAgentId)
      )[0];

      return {
        ...prev,
        projects: remainingProjects,
        agents: remainingAgents,
        collabGroups: prev.collabGroups.filter((g) => g.projectId !== cleanProjectId),
        collabMembers: prev.collabMembers.filter((m) => !removedGroupIds.has(m.groupId)),
        tasks: prev.tasks.filter((t) => !removedGroupIds.has(t.groupId)),
        boardMessages: prev.boardMessages.filter((b) => !removedGroupIds.has(b.groupId)),
        messages: prev.messages.filter((m) => m.projectId !== cleanProjectId),
        diffs: prev.diffs.filter((d) => d.projectId !== cleanProjectId),
        approvals: prev.approvals.filter((a) => a.projectId !== cleanProjectId),
        inspectorTurns: remainingTurns,
        compactions: prev.compactions.filter((c) => c.projectId !== cleanProjectId),
        kbCollections: prev.kbCollections.filter((c) => !removedCollectionIds.has(c.collectionId)),
        kbDocuments: prev.kbDocuments.filter((d) => !removedCollectionIds.has(d.collectionId)),
        kbExcerpts: nextExcerpts,
        projectGitById: omitRecordKey(prev.projectGitById, cleanProjectId),
        projectGitLoadingById: omitRecordKey(prev.projectGitLoadingById, cleanProjectId),
        lastSeenSeqByProject: omitRecordKey(prev.lastSeenSeqByProject, cleanProjectId),
        reasoningEffortByAgent: nextEffortMap,
        agentActivityById: nextActivity,
        pendingChoicesByAgent: nextPendingChoices,
        resolvedChoicesByCallId: nextResolvedChoices,
        previewUrlByAgent: nextPreviewUrls,
        swarmSessionsByAgent: nextSwarmSessions,
        swarmModeByAgent: nextSwarmModes,
        workspaceGitDiffByAgent: nextWorkspaceDiffs,
        workspaceTreeByAgent: nextWorkspaceTrees,
        sideChatByAgent: nextSideChats,
        sideChatBusyByAgent: nextSideChatBusy,
        workbenchTabsByAgent: nextWorkbenchTabs,
        activeWorkbenchTabIdByAgent: nextActiveWorkbenchTabs,
        draftsByKey: nextDrafts,
        previousDraftByAgent: nextPreviousDrafts,
        pinnedAgentIds: nextPinned,
        newChatDraft:
          prev.newChatDraft?.projectId === cleanProjectId
            ? { ...prev.newChatDraft, projectId: null, baseBranch: null, isolationMode: 'shared_tree' }
            : prev.newChatDraft,
        projectSettingsProjectId:
          prev.projectSettingsProjectId === cleanProjectId ? null : prev.projectSettingsProjectId,
        activeProjectId: nextActiveProjectId,
        activeAgentId: nextActiveAgentId,
        selectedInspectorTurnId: latestTurn?.id,
        statusBanner: `Removed project "${target.name}" from workspace.`
      };
    });

    if (this.client && this.state.connectionMode === 'live') {
      if (nextFocusAgent && !this.hydratedAgents.has(nextFocusAgent.agentId)) {
        await this.hydrateAgentHistory(nextFocusAgent.projectId, nextFocusAgent.agentId);
      }
      this.connectProjectStream(nextStreamProjectId);
    }
  }

  async createStandaloneChat(options?: CreateStandaloneChatOptions): Promise<void> {
    const defaults = this.resolveDefaultAgentSpec();
    const displayName = options?.displayName?.trim() || this.getDefaultChatTitle();
    const engineType = options?.engineType ?? defaults.engineType;
    const modelId = options?.modelId?.trim() || defaults.modelId;
    const reasoningEffort: ReasoningEffortLevel =
      normalizeReasoningEffort(options?.reasoningEffort) ?? 'default';
    const permissionMode = normalizeExecutionPermissionMode(options?.permissionMode);

    let created: AgentInstanceSummary;
    if (this.state.connectionMode === 'live' && this.client) {
      created = await this.client.createStandaloneChat({
        displayName,
        engineType,
        modelId,
        reasoningEffort,
        ...(permissionMode !== undefined ? { permissionMode } : {})
      });
    } else {
      created = {
        agentId: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId: GENERAL_PROJECT_ID,
        displayName,
        engineType,
        modelId,
        isolationMode: 'shared_tree',
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        lifecycleState: 'WAITING',
        createdAt: Date.now()
      };
    }

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent,
      [created.agentId]: reasoningEffort
    };
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => ({
      ...prev,
      agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
      projects: prev.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID),
      reasoningEffortByAgent: nextEffortMap,
      activeProjectId: '',
      activeAgentId: created.agentId,
      newChatDraft: null,
      activeMainView: 'chat',
      activeTab: 'chat',
      selectedInspectorTurnId: undefined
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      this.connectProjectStream(GENERAL_PROJECT_ID);
    }
  }

  async createProjectAgent(projectId: string, options?: CreateNewChatOptions): Promise<void> {
    const cleanProjectId = projectId.trim();
    if (!cleanProjectId || cleanProjectId === GENERAL_PROJECT_ID) {
      throw new Error('A valid local Project Workspace ID is required to create a project agent.');
    }
    await this.createNewChat(cleanProjectId, options);
  }

  async openProjectWithDefaultAgent(workspaceRoot: string, name?: string): Promise<void> {
    const trimmedRoot = workspaceRoot.trim();
    if (!trimmedRoot) {
      throw new Error('Workspace folder path is required.');
    }

    const normalizedTarget = normalizeWorkspacePath(trimmedRoot);
    const existingProject = this.state.projects.find(
      (project) => normalizeWorkspacePath(project.workspaceRoot) === normalizedTarget
    );

    let projectId: string;
    if (existingProject) {
      projectId = existingProject.projectId;
      this.selectProject(projectId);
      if (this.client && this.state.connectionMode === 'live') {
        await this.refreshLiveProject(projectId);
      }
    } else {
      const derivedName = name?.trim() || extractFolderBasename(trimmedRoot);
      const registered = await this.registerProject(derivedName, trimmedRoot);
      projectId = registered.projectId;
    }

    const projectAgents = this.state.agents.filter((agent) => agent.projectId === projectId);
    if (projectAgents.length === 0) {
      await this.createNewChat(projectId);
    }

    this.setActiveMainView('chat');
  }

  async createNewChat(projectId?: string, options?: CreateNewChatOptions): Promise<void> {
    const targetProjectId = projectId ?? this.state.activeProjectId;
    if (!targetProjectId || targetProjectId === GENERAL_PROJECT_ID) {
      await this.createStandaloneChat({
        displayName: options?.displayName,
        engineType: options?.engineType,
        modelId: options?.modelId,
        reasoningEffort: options?.reasoningEffort,
        permissionMode: options?.permissionMode
      });
      return;
    }

    const defaults = this.resolveDefaultAgentSpec();
    const displayName = options?.displayName?.trim() || this.getDefaultChatTitle();
    const engineType = options?.engineType ?? defaults.engineType;
    const modelId = options?.modelId?.trim() || defaults.modelId;
    const reasoningEffort: ReasoningEffortLevel =
      normalizeReasoningEffort(options?.reasoningEffort) ?? 'default';

    const created = await this.createAgent({
      projectId: targetProjectId,
      displayName,
      engineType,
      modelId,
      ...(options?.isolationMode ? { isolationMode: options.isolationMode } : {}),
      ...(options?.baseBranch ? { baseBranch: options.baseBranch } : {}),
      reasoningEffort,
      ...(options?.permissionMode ? { permissionMode: options.permissionMode } : {})
    });

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent,
      [created.agentId]: reasoningEffort
    };
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => ({
      ...prev,
      reasoningEffortByAgent: nextEffortMap,
      newChatDraft: null,
      activeMainView: 'chat',
      activeTab: 'chat'
    }));
  }

  async inspectProjectGit(
    projectId: string,
    force = false
  ): Promise<ProjectInspectGitRpcResult | undefined> {
    const cleanProjectId = projectId.trim();
    if (!cleanProjectId || cleanProjectId === GENERAL_PROJECT_ID) {
      return undefined;
    }
    if (!force && this.state.projectGitById[cleanProjectId]) {
      return this.state.projectGitById[cleanProjectId];
    }

    this.setState((prev) => ({
      ...prev,
      projectGitLoadingById: {
        ...prev.projectGitLoadingById,
        [cleanProjectId]: true
      }
    }));

    let result: ProjectInspectGitRpcResult;
    try {
      if (this.state.connectionMode === 'live' && this.client) {
        result = await this.client.inspectProjectGit(cleanProjectId);
      } else {
        const project = this.state.projects.find((p) => p.projectId === cleanProjectId);
        const rootLower = (project?.workspaceRoot ?? '').toLowerCase();
        if (cleanProjectId === 'proj-checkout-core') {
          result = {
            projectId: cleanProjectId,
            isGitRepo: true,
            currentBranch: 'main',
            branches: ['main', 'feat/checkout-v3', 'fix/idempotency-ttl'],
            hasChanges: true
          };
        } else if (cleanProjectId === 'proj-telemetry-sdk') {
          result = {
            projectId: cleanProjectId,
            isGitRepo: true,
            currentBranch: 'main',
            branches: ['main', 'perf/ring-buffer'],
            hasChanges: false
          };
        } else if (
          rootLower.includes('notes') ||
          rootLower.includes('plain') ||
          rootLower.includes('docs-only')
        ) {
          result = {
            projectId: cleanProjectId,
            isGitRepo: false,
            branches: []
          };
        } else {
          result = {
            projectId: cleanProjectId,
            isGitRepo: true,
            currentBranch: 'main',
            branches: ['main'],
            hasChanges: false
          };
        }
      }
    } catch {
      result = {
        projectId: cleanProjectId,
        isGitRepo: false,
        branches: []
      };
    }

    this.setState((prev) => {
      const nextLoading = { ...prev.projectGitLoadingById };
      delete nextLoading[cleanProjectId];

      let nextDraft = prev.newChatDraft;
      if (nextDraft && nextDraft.projectId === cleanProjectId) {
        if (result.isGitRepo) {
          const validBranch =
            nextDraft.baseBranch && result.branches.includes(nextDraft.baseBranch)
              ? nextDraft.baseBranch
              : (result.currentBranch ?? result.branches[0] ?? null);
          nextDraft = {
            ...nextDraft,
            baseBranch: validBranch
          };
        } else {
          nextDraft = {
            ...nextDraft,
            baseBranch: null,
            isolationMode: 'shared_tree'
          };
        }
      }

      return {
        ...prev,
        projectGitById: {
          ...prev.projectGitById,
          [cleanProjectId]: result
        },
        projectGitLoadingById: nextLoading,
        newChatDraft: nextDraft
      };
    });

    return result;
  }

  startNewChatDraft(projectId?: string | null): void {
    const defaults = this.resolveDefaultAgentSpec();
    const targetProjectId =
      projectId && projectId.trim().length > 0 && projectId !== GENERAL_PROJECT_ID
        ? projectId.trim()
        : null;
    const cachedGit = targetProjectId ? this.state.projectGitById[targetProjectId] : undefined;

    this.setState((prev) => ({
      ...prev,
      activeAgentId: '',
      activeProjectId: targetProjectId ?? '',
      activeMainView: 'chat',
      activeTab: 'chat',
      inspectorOpen: false,
      newChatDraft: {
        projectId: targetProjectId,
        baseBranch: cachedGit?.isGitRepo
          ? (cachedGit.currentBranch ?? cachedGit.branches[0] ?? null)
          : null,
        isolationMode: 'shared_tree',
        engineType: defaults.engineType,
        modelId: defaults.modelId,
        reasoningEffort: 'default'
      }
    }));

    if (targetProjectId) {
      void this.inspectProjectGit(targetProjectId, true);
    }
  }

  setDraftProject(projectId: string | null): void {
    const targetProjectId =
      projectId && projectId.trim().length > 0 && projectId !== GENERAL_PROJECT_ID
        ? projectId.trim()
        : null;
    const cachedGit = targetProjectId ? this.state.projectGitById[targetProjectId] : undefined;

    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        activeAgentId: '',
        activeProjectId: targetProjectId ?? '',
        activeMainView: 'chat',
        activeTab: 'chat',
        inspectorOpen: false,
        newChatDraft: {
          ...prev.newChatDraft,
          projectId: targetProjectId,
          baseBranch: cachedGit?.isGitRepo
            ? (cachedGit.currentBranch ?? cachedGit.branches[0] ?? null)
            : null,
          isolationMode: targetProjectId ? prev.newChatDraft.isolationMode : 'shared_tree'
        }
      };
    });

    if (targetProjectId) {
      void this.inspectProjectGit(targetProjectId, true);
    }
  }

  setDraftBranch(branch: string | null): void {
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          baseBranch: branch && branch.trim().length > 0 ? branch.trim() : null
        }
      };
    });
  }

  setDraftIsolationMode(isolationMode: WorkspaceIsolationMode): void {
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          isolationMode
        }
      };
    });
  }

  setDraftModel(engineType: AgentEngineType, modelId: string): void {
    const cleanModelId = modelId.trim();
    if (!cleanModelId) {
      return;
    }
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      const cap = resolveActiveThinkingCapability(
        engineType,
        cleanModelId,
        prev.models,
        prev.configuredModels
      );
      const currentEffort = prev.newChatDraft.reasoningEffort;
      const nextEffort: ReasoningEffortLevel =
        cap.mode === 'effort_levels' &&
        (currentEffort === 'default' || cap.efforts.includes(currentEffort))
          ? currentEffort
          : 'default';
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          engineType,
          modelId: cleanModelId,
          reasoningEffort: nextEffort
        }
      };
    });
  }

  setDraftReasoningEffort(effort: ReasoningEffortLevel): void {
    const normalized = normalizeReasoningEffort(effort) ?? 'default';
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          reasoningEffort: normalized
        }
      };
    });
  }

  setDraftPermissionMode(mode?: ExecutionPermissionMode): void {
    const normalized = mode !== undefined ? normalizeExecutionPermissionMode(mode) : undefined;
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          ...(normalized !== undefined ? { permissionMode: normalized } : { permissionMode: undefined })
        }
      };
    });
  }

  cancelNewChatDraft(): void {
    this.setState((prev) => ({
      ...prev,
      newChatDraft: null
    }));
  }

  async submitDraftPrompt(
    text: string,
    options?: {
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
    }
  ): Promise<void> {
    const prompt = text.trim();
    const clonedAttachments = cloneAttachments(options?.attachments);
    const clonedFileAttachments = cloneFileAttachments(options?.fileAttachments);
    if (
      !prompt &&
      (!clonedAttachments || clonedAttachments.length === 0) &&
      (!clonedFileAttachments || clonedFileAttachments.length === 0)
    ) {
      return;
    }
    const draft = this.state.newChatDraft;
    if (!draft) {
      await this.sendPrompt(prompt, {
        ...(clonedAttachments ? { attachments: clonedAttachments } : {}),
        ...(clonedFileAttachments ? { fileAttachments: clonedFileAttachments } : {})
      });
      return;
    }

    // P1-07: Atomically snapshot the submitted draft parameters BEFORE any async `await`
    // so switching projects/chats mid-flight NEVER hijacks the target project or drops
    // the user's newly selected draft.
    const draftIdentity = draft;
    const draftSnapshot = {
      projectId: draft.projectId,
      baseBranch: draft.baseBranch,
      isolationMode: draft.isolationMode,
      engineType: draft.engineType,
      modelId: draft.modelId,
      reasoningEffort: normalizeReasoningEffort(draft.reasoningEffort) ?? 'default',
      permissionMode: normalizeExecutionPermissionMode(draft.permissionMode),
      swarmMode: Boolean(draft.swarmMode)
    };

    let gitInfo = draftSnapshot.projectId
      ? this.state.projectGitById[draftSnapshot.projectId]
      : undefined;
    if (draftSnapshot.projectId && !gitInfo) {
      gitInfo = await this.inspectProjectGit(draftSnapshot.projectId);
    }

    const title =
      deriveAgentTitleFromPrompt(
        prompt ||
          (clonedAttachments?.length
            ? clonedAttachments[0]?.fileName ?? 'Image'
            : clonedFileAttachments?.length
              ? clonedFileAttachments[0]?.fileName ?? 'File'
              : ''),
        24
      ) || this.getDefaultChatTitle();
    const isGitRepo = Boolean(gitInfo?.isGitRepo);
    const canUseWorktree = isGitRepo && gitInfo?.worktreeSupported !== false;
    const resolvedBaseBranch =
      isGitRepo
        ? (draftSnapshot.baseBranch &&
          gitInfo?.branches.includes(draftSnapshot.baseBranch)
            ? draftSnapshot.baseBranch
            : (draftSnapshot.baseBranch ?? gitInfo?.currentBranch ?? gitInfo?.branches[0] ?? undefined))
        : undefined;

    let created: AgentInstanceSummary;
    if (!draftSnapshot.projectId) {
      const defaults = this.resolveDefaultAgentSpec();
      const engineType = draftSnapshot.engineType ?? defaults.engineType;
      const modelId = draftSnapshot.modelId.trim() || defaults.modelId;
      if (this.state.connectionMode === 'live' && this.client) {
        created = await this.client.createStandaloneChat({
          displayName: title,
          engineType,
          modelId,
          reasoningEffort: draftSnapshot.reasoningEffort,
          ...(draftSnapshot.permissionMode !== undefined
            ? { permissionMode: draftSnapshot.permissionMode }
            : {})
        });
      } else {
        created = {
          agentId: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          projectId: GENERAL_PROJECT_ID,
          displayName: title,
          engineType,
          modelId,
          isolationMode: 'shared_tree',
          ...(draftSnapshot.permissionMode !== undefined
            ? { permissionMode: draftSnapshot.permissionMode }
            : {}),
          lifecycleState: 'WAITING',
          createdAt: Date.now()
        };
      }
    } else {
      const targetProjectId = draftSnapshot.projectId;
      const defaults = this.resolveDefaultAgentSpec();
      const engineType = draftSnapshot.engineType ?? defaults.engineType;
      const modelId = draftSnapshot.modelId.trim() || defaults.modelId;
      const effectiveIsolation: WorkspaceIsolationMode = canUseWorktree
        ? draftSnapshot.isolationMode
        : 'shared_tree';
      if (this.state.connectionMode === 'live' && this.client) {
        created = await this.client.createAgent({
          projectId: targetProjectId,
          displayName: title,
          engineType,
          modelId,
          isolationMode: effectiveIsolation,
          ...(resolvedBaseBranch ? { baseBranch: resolvedBaseBranch } : {}),
          reasoningEffort: draftSnapshot.reasoningEffort,
          ...(draftSnapshot.permissionMode !== undefined
            ? { permissionMode: draftSnapshot.permissionMode }
            : {})
        });
      } else {
        const slug =
          title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 18) || 'agent';
        created = {
          agentId: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          projectId: targetProjectId,
          displayName: title,
          engineType,
          modelId,
          isolationMode: effectiveIsolation,
          ...(resolvedBaseBranch ? { baseBranch: resolvedBaseBranch } : {}),
          ...(effectiveIsolation === 'git_worktree'
            ? { worktreeBranch: `ca/${targetProjectId.replace(/^proj[-_]?/, '').slice(0, 10)}/${slug}` }
            : {}),
          reasoningEffort: draftSnapshot.reasoningEffort,
          ...(draftSnapshot.permissionMode !== undefined
            ? { permissionMode: draftSnapshot.permissionMode }
            : {}),
          lifecycleState: 'WAITING',
          createdAt: Date.now()
        };
      }
    }

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent,
      [created.agentId]: draftSnapshot.reasoningEffort
    };
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => {
      // Only activate the newly created agent and clear `newChatDraft` if the user did NOT
      // navigate away to another project/draft/agent while creation was in-flight.
      const stillOnSubmittedDraft =
        prev.newChatDraft === draftIdentity ||
        (prev.newChatDraft !== null &&
          prev.newChatDraft.projectId === draftSnapshot.projectId &&
          prev.activeAgentId === '');
      return {
        ...prev,
        agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
        projects: prev.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID),
        reasoningEffortByAgent: nextEffortMap,
        ...(draftSnapshot.swarmMode
          ? {
              swarmModeByAgent: {
                ...prev.swarmModeByAgent,
                [created.agentId]: true
              }
            }
          : {}),
        ...(stillOnSubmittedDraft
          ? {
              activeProjectId:
                created.projectId === GENERAL_PROJECT_ID ? '' : created.projectId,
              activeAgentId: created.agentId,
              newChatDraft: null,
              activeMainView: 'chat' as ActiveMainView,
              activeTab: 'chat' as WorkbenchTabId,
              selectedInspectorTurnId: undefined
            }
          : {})
      };
    });

    if (this.state.connectionMode === 'live' && this.client) {
      this.connectProjectStream(created.projectId);
    }

    const draftComposerKey = draftSnapshot.projectId
      ? `draft:project:${draftSnapshot.projectId}`
      : 'draft:standalone';
    const inheritedRemoteTarget = this.state.remoteTargetByKey[draftComposerKey];
    this.setState((prev) => ({
      ...prev,
      draftsByKey: omitRecordKey(prev.draftsByKey, draftComposerKey),
      unsentAttachmentsByKey: omitRecordKey(prev.unsentAttachmentsByKey, draftComposerKey),
      remoteTargetByKey: inheritedRemoteTarget
        ? {
            ...omitRecordKey(prev.remoteTargetByKey, draftComposerKey),
            [`agent:${created.agentId}`]: inheritedRemoteTarget
          }
        : omitRecordKey(prev.remoteTargetByKey, draftComposerKey)
    }));

    await this.sendPrompt(prompt, {
      agentId: created.agentId,
      projectId: created.projectId,
      swarmMode: draftSnapshot.swarmMode,
      ...(clonedAttachments ? { attachments: clonedAttachments } : {}),
      ...(clonedFileAttachments ? { fileAttachments: clonedFileAttachments } : {})
    });
  }

  async renameAgent(agentId: string, displayName: string): Promise<void> {
    const cleanName = displayName.trim();
    if (!cleanName) {
      return;
    }
    await this.updateAgentConfig(agentId, { displayName: cleanName });
  }

  async updateAgentConfig(agentId: string, patch: UpdateAgentConfigPatch): Promise<void> {
    const existing = this.state.agents.find((agent) => agent.agentId === agentId);
    if (!existing) {
      return;
    }

    const cleanName = patch.displayName?.trim();
    const cleanModelId = patch.modelId?.trim();
    const nextEffortMap: Record<string, ReasoningEffortLevel> =
      patch.reasoningEffort !== undefined
        ? { ...this.state.reasoningEffortByAgent, [agentId]: patch.reasoningEffort }
        : this.state.reasoningEffortByAgent;

    if (patch.reasoningEffort !== undefined) {
      writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));
    }

    const optimistic: AgentInstanceSummary = {
      ...existing,
      ...(cleanName ? { displayName: cleanName } : {}),
      ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
      ...(cleanModelId ? { modelId: cleanModelId } : {}),
      ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
      ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
      ...(patch.archived !== undefined
        ? { archivedAt: patch.archived ? (existing.archivedAt ?? Date.now()) : undefined }
        : {})
    };

    this.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((agent) => (agent.agentId === agentId ? optimistic : agent)),
      reasoningEffortByAgent: nextEffortMap
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      const rpcParams: AgentUpdateConfigRpcParams = {
        agentId,
        ...(cleanName ? { displayName: cleanName } : {}),
        ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
        ...(cleanModelId ? { modelId: cleanModelId } : {}),
        ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
        ...(patch.reasoningEffort !== undefined ? { reasoningEffort: patch.reasoningEffort } : {}),
        ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {})
      };
      const updated = await this.client.updateAgentConfig(rpcParams);
      this.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((agent) => (agent.agentId === agentId ? updated : agent))
      }));
    }
  }

  async archiveAgent(agentId: string, archived: boolean): Promise<void> {
    const cleanId = agentId.trim();
    if (!cleanId) {
      return;
    }
    await this.updateAgentConfig(cleanId, { archived });
    if (archived) {
      this.setState((prev) => {
        const nextUnread = prev.unreadAgentIds.filter((id) => id !== cleanId);
        if (prev.activeAgentId !== cleanId) {
          return nextUnread.length === prev.unreadAgentIds.length
            ? prev
            : { ...prev, unreadAgentIds: nextUnread };
        }
        const replacement = prev.agents.find(
          (a) => a.agentId !== cleanId && a.archivedAt === undefined
        );
        return {
          ...prev,
          unreadAgentIds: nextUnread,
          activeAgentId: replacement?.agentId ?? '',
          activeProjectId:
            replacement && replacement.projectId !== GENERAL_PROJECT_ID
              ? replacement.projectId
              : '',
          inspectorOpen: false
        };
      });
    }
  }

  async inspectDeleteAgentSafety(
    agentId: string
  ): Promise<AgentInspectDeleteSafetyRpcResult | null> {
    const cleanAgentId = agentId.trim();
    if (!cleanAgentId) {
      return null;
    }
    const target = this.state.agents.find((agent) => agent.agentId === cleanAgentId);
    if (!target) {
      return null;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.inspectDeleteAgentSafety({
        agentId: cleanAgentId,
        projectId: target.projectId
      });
    }
    return {
      agentId: cleanAgentId,
      hasWorktree: target.isolationMode === 'git_worktree',
      safeToDelete: true,
      dirtyFiles: [],
      untrackedFiles: [],
      unmergedCommitCount: 0,
      ...(target.worktreePath ? { worktreePath: target.worktreePath } : {}),
      ...(target.worktreeBranch ? { branchName: target.worktreeBranch } : {})
    };
  }

  async deleteAgent(
    agentId: string,
    worktreeAction?: WorktreeDeleteAction
  ): Promise<void> {
    const target = this.state.agents.find((agent) => agent.agentId === agentId);
    if (!target) {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.deleteAgent(agentId, worktreeAction);
    }

    const nativeResources = collectAgentNativeResources(this.state.workbenchTabsByAgent, [agentId]);
    const ptyPrefixes = [`pty-${agentId}-`];
    void this.cleanupNativeResourcesImpl({
      ...nativeResources,
      ptyPrefixes
    }).catch(() => undefined);

    this.hydratedAgents.delete(agentId);
    this.clearPendingDiffRefresh(agentId);

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent
    };
    delete nextEffortMap[agentId];
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    const nextPinned = this.state.pinnedAgentIds.filter((id) => id !== agentId);
    if (nextPinned.length !== this.state.pinnedAgentIds.length) {
      writeStoredValue(STORAGE_KEYS.pinnedAgentIds, JSON.stringify(nextPinned));
    }

    let nextFocusedAgent: AgentInstanceSummary | undefined;
    let nextStreamProjectId = GENERAL_PROJECT_ID;

    this.setState((prev) => {
      const remainingAgents = prev.agents.filter((agent) => agent.agentId !== agentId);
      const preferredBucketProjectId =
        target.projectId === GENERAL_PROJECT_ID ? GENERAL_PROJECT_ID : prev.activeProjectId;
      const sameBucketAgents = remainingAgents.filter(
        (agent) => agent.projectId === preferredBucketProjectId
      );
      const nextAgent =
        prev.activeAgentId === agentId
          ? (sameBucketAgents[0] ?? remainingAgents[0])
          : remainingAgents.find((a) => a.agentId === prev.activeAgentId);
      nextFocusedAgent = nextAgent;
      const nextActiveAgentId = nextAgent?.agentId ?? '';
      const nextActiveProjectId =
        nextAgent?.projectId === GENERAL_PROJECT_ID
          ? ''
          : (nextAgent?.projectId ?? prev.activeProjectId);
      nextStreamProjectId =
        nextAgent?.projectId ?? (nextActiveProjectId || GENERAL_PROJECT_ID);

      const remainingTurns = prev.inspectorTurns.filter((t) => t.agentId !== agentId);
      const latestTurn = sortInspectorTurnsDesc(
        remainingTurns.filter((t) => t.agentId === nextActiveAgentId)
      )[0];

      const nextResolvedChoices: Record<string, ResolvedUserChoice> = {};
      for (const [k, v] of Object.entries(prev.resolvedChoicesByCallId)) {
        if (v.agentId !== agentId) {
          nextResolvedChoices[k] = v;
        }
      }

      return {
        ...prev,
        agents: remainingAgents,
        collabMembers: prev.collabMembers.filter((member) => member.agentId !== agentId),
        messages: prev.messages.filter((m) => m.agentId !== agentId),
        diffs: prev.diffs.filter((d) => d.agentId !== agentId),
        approvals: prev.approvals.filter((a) => a.agentId !== agentId),
        inspectorTurns: remainingTurns,
        compactions: prev.compactions.filter((c) => c.agentId !== agentId),
        agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
        pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, agentId),
        resolvedChoicesByCallId: nextResolvedChoices,
        previewUrlByAgent: omitRecordKey(prev.previewUrlByAgent, agentId),
        swarmSessionsByAgent: omitRecordKey(prev.swarmSessionsByAgent, agentId),
        swarmModeByAgent: omitRecordKey(prev.swarmModeByAgent, agentId),
        workspaceGitDiffByAgent: omitRecordKey(prev.workspaceGitDiffByAgent, agentId),
        workspaceTreeByAgent: omitRecordKey(prev.workspaceTreeByAgent, agentId),
        sideChatByAgent: omitRecordKey(prev.sideChatByAgent, agentId),
        sideChatBusyByAgent: omitRecordKey(prev.sideChatBusyByAgent, agentId),
        workbenchTabsByAgent: omitRecordKey(prev.workbenchTabsByAgent, agentId),
        activeWorkbenchTabIdByAgent: omitRecordKey(prev.activeWorkbenchTabIdByAgent, agentId),
        draftsByKey: omitRecordKey(prev.draftsByKey, `agent:${agentId}`),
        previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, agentId),
        pinnedAgentIds: nextPinned,
        reasoningEffortByAgent: nextEffortMap,
        activeProjectId: nextActiveProjectId,
        activeAgentId: nextActiveAgentId,
        selectedInspectorTurnId: latestTurn?.id,
        statusBanner: `Deleted agent "${target.displayName}".`
      };
    });

    if (this.client && this.state.connectionMode === 'live') {
      if (nextFocusedAgent && !this.hydratedAgents.has(nextFocusedAgent.agentId)) {
        await this.hydrateAgentHistory(nextFocusedAgent.projectId, nextFocusedAgent.agentId);
      }
      if (this.activeStreamProjectId !== nextStreamProjectId) {
        this.connectProjectStream(nextStreamProjectId);
      }
    }
  }

  restorePreviousDraft(agentId: string): void {
    const cleanAgentId = agentId.trim();
    if (!cleanAgentId) {
      return;
    }
    const savedDraft = this.state.previousDraftByAgent[cleanAgentId];
    if (savedDraft === undefined) {
      return;
    }
    this.composerInsertNonce += 1;
    const insertNonce = this.composerInsertNonce;
    const draftKey = `agent:${cleanAgentId}`;
    this.setState((prev) => ({
      ...prev,
      previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, cleanAgentId),
      draftsByKey: {
        ...prev.draftsByKey,
        [draftKey]: savedDraft
      },
      composerFocusNonce: prev.composerFocusNonce + 1,
      pendingComposerInsert: {
        agentId: cleanAgentId,
        text: savedDraft,
        nonce: insertNonce,
        mode: 'replace'
      }
    }));
  }

  dismissPreviousDraft(agentId: string): void {
    const cleanAgentId = agentId.trim();
    if (!cleanAgentId) {
      return;
    }
    this.setState((prev) => {
      if (!(cleanAgentId in prev.previousDraftByAgent)) {
        return prev;
      }
      return {
        ...prev,
        previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, cleanAgentId)
      };
    });
  }

  async rewindToMessage(
    agentId: string,
    messageId: string,
    currentUnsentDraft?: string,
    options?: { restoreFiles?: boolean }
  ): Promise<SessionRewindToMessageRpcResult | null> {
    const cleanAgentId = agentId.trim();
    const cleanMessageId = messageId.trim();
    if (!cleanAgentId || !cleanMessageId) {
      return null;
    }

    const agent = this.state.agents.find((a) => a.agentId === cleanAgentId);
    if (!agent) {
      return null;
    }

    if (agent.lifecycleState === 'WORKING' || this.state.agentActivityById[cleanAgentId]) {
      await this.abortActiveRun(cleanAgentId);
    }

    this.batcher.flushNow();

    let result: SessionRewindToMessageRpcResult;
    let rewoundMessages: ChatTurnMessage[];

    if (this.state.connectionMode === 'live' && this.client) {
      result = await this.client.rewindToMessage({
        agentId: cleanAgentId,
        messageId: cleanMessageId,
        projectId: agent.projectId,
        ...(options?.restoreFiles ? { restoreFiles: true } : {})
      });
      rewoundMessages = persistedItemsToChatMessages(result.remainingMessages);
    } else {
      const currentAgentMessages =
        this.state.messagesByAgent[cleanAgentId] ??
        this.state.messages.filter((m) => m.agentId === cleanAgentId);
      const targetIdx = currentAgentMessages.findIndex(
        (m) => m.id === cleanMessageId && m.role === 'user'
      );
      if (targetIdx === -1) {
        throw new Error(`User message "${cleanMessageId}" not found for rewind.`);
      }
      const targetMsg = currentAgentMessages[targetIdx]!;
      rewoundMessages = currentAgentMessages.slice(0, targetIdx);
      result = {
        agentId: cleanAgentId,
        projectId: agent.projectId,
        removedCount: currentAgentMessages.length - targetIdx,
        rewoundText: targetMsg.text,
        ...(options?.restoreFiles && targetMsg.hasCheckpoint
          ? { filesRestored: true, restoredFileCount: 1 }
          : {}),
        remainingMessages: rewoundMessages.map((msg) => ({
          id: msg.id,
          projectId: msg.projectId,
          agentId: msg.agentId,
          runId: msg.runId ?? 'demo-run',
          ...(msg.modelId ? { modelId: msg.modelId } : {}),
          role: msg.role,
          ...(msg.kind ? { kind: msg.kind } : {}),
          turn: msg.turn,
          ...(msg.thinking ? { thinking: msg.thinking } : {}),
          text: msg.text,
          ...(msg.attachments ? { attachments: msg.attachments } : {}),
          ...(msg.fileAttachments ? { fileAttachments: msg.fileAttachments } : {}),
          ...(msg.hasCheckpoint ? { hasCheckpoint: true } : {}),
          ...(msg.toolSteps ? { toolSteps: msg.toolSteps } : {}),
          createdAt: msg.createdAt
        }))
      };
    }

    if (result.filesRestored && agent.projectId !== GENERAL_PROJECT_ID) {
      void this.refreshWorkspaceDiff(cleanAgentId);
    }

    this.composerInsertNonce += 1;
    const insertNonce = this.composerInsertNonce;
    const draftKey = `agent:${cleanAgentId}`;

    this.setState((prev) => {
      // P1-09: Preserve any non-empty unsent draft before replacing the composer with rewoundText.
      const priorUnsentDraft =
        currentUnsentDraft !== undefined ? currentUnsentDraft : (prev.draftsByKey[draftKey] ?? '');
      const shouldPreservePriorDraft =
        priorUnsentDraft.trim().length > 0 &&
        priorUnsentDraft.trim() !== result.rewoundText.trim();

      return {
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === cleanAgentId ? { ...a, lifecycleState: 'WAITING' } : a
        ),
        messages: [
          ...prev.messages.filter((m) => m.agentId !== cleanAgentId),
          ...rewoundMessages
        ],
        agentActivityById: omitRecordKey(prev.agentActivityById, cleanAgentId),
        pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, cleanAgentId),
        draftsByKey: {
          ...prev.draftsByKey,
          [draftKey]: result.rewoundText
        },
        ...(shouldPreservePriorDraft
          ? {
              previousDraftByAgent: {
                ...prev.previousDraftByAgent,
                [cleanAgentId]: priorUnsentDraft
              }
            }
          : {}),
        composerFocusNonce: prev.composerFocusNonce + 1,
        pendingComposerInsert: {
          agentId: cleanAgentId,
          text: result.rewoundText,
          nonce: insertNonce,
          mode: 'replace'
        },
        statusBanner: this.preferChineseLocale()
          ? '已撤回至该消息，可重新编辑发送。'
          : 'Rewound conversation to this message for editing.'
      };
    });

    return result;
  }

  async compactSession(
    agentId: string,
    focus?: string
  ): Promise<SessionCompactRpcResult | null> {
    const cleanAgentId = agentId.trim();
    const agent = this.state.agents.find((a) => a.agentId === cleanAgentId);
    if (!agent) {
      return null;
    }
    const cleanFocus = focus?.trim() || undefined;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.compactSession({
        projectId: agent.projectId,
        agentId: cleanAgentId,
        ...(cleanFocus ? { focus: cleanFocus } : {})
      });
      this.setState((prev) => ({
        ...prev,
        statusBanner: res.compacted
          ? this.preferChineseLocale()
            ? `上下文已压缩（${res.beforeTokens} → ${res.afterTokens} tokens）`
            : `Context compacted (${res.beforeTokens} → ${res.afterTokens} tokens)`
          : res.detail ||
            (this.preferChineseLocale() ? '当前上下文足够精简，无需压缩。' : 'Context is already compact.')
      }));
      return res;
    }
    return {
      ok: true,
      compacted: true,
      beforeTokens: 24_000,
      afterTokens: 6_400
    };
  }

  async searchSessionMessages(
    params: SessionSearchMessagesRpcParams
  ): Promise<SessionSearchHit[]> {
    const cleanQuery = params.query.trim();
    if (!cleanQuery) {
      return [];
    }
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.searchSessionMessages({
        ...params,
        query: cleanQuery
      });
      return res.hits ?? [];
    }
    // In-memory fallback for Demo Mode / offline unit tests
    const lower = cleanQuery.toLowerCase();
    const projectMap = new Map(this.state.projects.map((p) => [p.projectId, p.name]));
    const agentMap = new Map(this.state.agents.map((a) => [a.agentId, a]));
    const hits: SessionSearchHit[] = [];
    const limit = params.limit ?? 20;
    for (let i = this.state.messages.length - 1; i >= 0 && hits.length < limit; i -= 1) {
      const msg = this.state.messages[i];
      if (!msg || !msg.text) {
        continue;
      }
      if (params.projectId && msg.projectId !== params.projectId) {
        continue;
      }
      const agent = agentMap.get(msg.agentId);
      if (!params.includeArchived && agent?.archivedAt !== undefined) {
        continue;
      }
      const idx = msg.text.toLowerCase().indexOf(lower);
      if (idx === -1) {
        continue;
      }
      const start = Math.max(0, idx - 48);
      const end = Math.min(msg.text.length, idx + cleanQuery.length + 72);
      const snippet = `${start > 0 ? '…' : ''}${msg.text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < msg.text.length ? '…' : ''}`;
      hits.push({
        messageId: msg.id,
        projectId: msg.projectId,
        projectName:
          msg.projectId === GENERAL_PROJECT_ID
            ? this.preferChineseLocale()
              ? '独立对话'
              : 'Standalone'
            : (projectMap.get(msg.projectId) ?? msg.projectId),
        agentId: msg.agentId,
        agentName: agent?.displayName ?? msg.agentId,
        role: msg.role,
        snippet,
        createdAt: msg.createdAt
      });
    }
    return hits;
  }

  async extractFileAttachment(
    params: SessionExtractFileAttachmentRpcParams
  ): Promise<SessionExtractFileAttachmentRpcResult | null> {
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.extractFileAttachment(params);
    }
    const format = inferFormatFromFileName(params.fileName);
    const textContent =
      params.contentText ??
      `[${params.fileName}] (${format.toUpperCase()} preview unavailable in Demo Mode)`;
    return {
      attachment: {
        id: generateClientId('file'),
        fileName: params.fileName,
        ...(params.mimeType ? { mimeType: params.mimeType } : {}),
        format,
        textContent
      }
    };
  }

  async gitDiscardWorkspace(
    agentId: string,
    paths?: string[],
    filePath?: string
  ): Promise<WorkspaceGitDiscardRpcResult | null> {
    const cleanAgentId = agentId.trim();
    const agent = this.state.agents.find((a) => a.agentId === cleanAgentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
      return null;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.gitDiscardWorkspace({
        projectId: agent.projectId,
        agentId: cleanAgentId,
        ...(paths && paths.length > 0 ? { paths } : {}),
        ...(filePath ? { filePath } : {})
      });
      await this.refreshWorkspaceDiff(cleanAgentId, { immediate: true });
      return res;
    }
    const discarded = filePath ? [filePath] : (paths ?? []);
    return { ok: true, discardedPaths: discarded };
  }

  async gitCommitWorkspace(
    agentId: string,
    message: string,
    paths?: string[]
  ): Promise<WorkspaceGitCommitRpcResult | null> {
    const cleanAgentId = agentId.trim();
    const cleanMessage = message.trim();
    const agent = this.state.agents.find((a) => a.agentId === cleanAgentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID || !cleanMessage) {
      return null;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.gitCommitWorkspace({
        projectId: agent.projectId,
        agentId: cleanAgentId,
        message: cleanMessage,
        ...(paths && paths.length > 0 ? { paths } : {})
      });
      await this.refreshWorkspaceDiff(cleanAgentId, { immediate: true });
      return res;
    }
    return { ok: true, commitHash: 'demo000', summary: cleanMessage };
  }

  async gitGenerateCommitMessage(
    agentId: string,
    paths?: string[]
  ): Promise<WorkspaceGitGenerateCommitMessageRpcResult | null> {
    const cleanAgentId = agentId.trim();
    const agent = this.state.agents.find((a) => a.agentId === cleanAgentId);
    if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
      return null;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.gitGenerateCommitMessage({
        projectId: agent.projectId,
        agentId: cleanAgentId,
        ...(paths && paths.length > 0 ? { paths } : {})
      });
    }
    return {
      message: 'chore: update workspace changes',
      source: 'heuristic'
    };
  }

  async loadSkills(projectId?: string): Promise<SkillsListRpcResult | null> {
    const cleanProjectId =
      projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.listSkills(
        cleanProjectId ? { projectId: cleanProjectId } : {}
      );
      this.setState((prev) => ({
        ...prev,
        skills: res.skills,
        globalMemory: res.globalMemory,
        ...(res.globalMemoryPath ? { globalMemoryPath: res.globalMemoryPath } : {}),
        ...(cleanProjectId && res.projectMemory !== undefined
          ? {
              projectMemoryByProjectId: {
                ...prev.projectMemoryByProjectId,
                [cleanProjectId]: res.projectMemory
              }
            }
          : {}),
        ...(cleanProjectId && res.projectMemoryPath
          ? {
              projectMemoryPathByProjectId: {
                ...prev.projectMemoryPathByProjectId,
                [cleanProjectId]: res.projectMemoryPath
              }
            }
          : {})
      }));
      return res;
    }
    return {
      skills: this.state.skills,
      globalMemory: this.state.globalMemory,
      ...(cleanProjectId
        ? { projectMemory: this.state.projectMemoryByProjectId[cleanProjectId] ?? '' }
        : {})
    };
  }

  async getSkill(id: string, projectId?: string): Promise<SkillDetail | null> {
    const cleanProjectId =
      projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.getSkill({
        id,
        ...(cleanProjectId ? { projectId: cleanProjectId } : {})
      });
      return res.skill;
    }
    const found = this.state.skills.find((s) => s.id === id);
    return found ? { ...found, content: `# ${found.name}\n\n${found.description}` } : null;
  }

  async upsertSkill(params: SkillsUpsertRpcParams): Promise<SkillDetail | null> {
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.upsertSkill(params);
      const summary: SkillSummary = {
        id: res.skill.id,
        slug: res.skill.slug,
        name: res.skill.name,
        description: res.skill.description,
        scope: res.skill.scope,
        ...(res.skill.projectId ? { projectId: res.skill.projectId } : {}),
        enabled: res.skill.enabled,
        ...(res.skill.source ? { source: res.skill.source } : {}),
        filePath: res.skill.filePath,
        updatedAt: res.skill.updatedAt
      };
      this.setState((prev) => ({
        ...prev,
        skills: [summary, ...prev.skills.filter((s) => s.id !== summary.id)]
      }));
      return res.skill;
    }
    const slug =
      params.slug?.trim() ||
      params.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') ||
      'skill';
    const id =
      params.id ??
      (params.scope === 'project' && params.projectId
        ? `project:${params.projectId}:${slug}`
        : `global:${slug}`);
    const detail: SkillDetail = {
      id,
      slug,
      name: params.name,
      description: params.description ?? '',
      scope: params.scope,
      ...(params.projectId ? { projectId: params.projectId } : {}),
      enabled: params.enabled !== false,
      source: 'native',
      filePath: `${slug}/SKILL.md`,
      updatedAt: Date.now(),
      content: params.content
    };
    this.setState((prev) => ({
      ...prev,
      skills: [detail, ...prev.skills.filter((s) => s.id !== detail.id)]
    }));
    return detail;
  }

  async toggleSkill(id: string, enabled: boolean, projectId?: string): Promise<SkillSummary | null> {
    const cleanProjectId =
      projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
    this.setState((prev) => ({
      ...prev,
      skills: prev.skills.map((s) => (s.id === id ? { ...s, enabled } : s))
    }));
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.toggleSkill({
        id,
        enabled,
        ...(cleanProjectId ? { projectId: cleanProjectId } : {})
      });
      this.setState((prev) => ({
        ...prev,
        skills: prev.skills.map((s) => (s.id === id ? res.skill : s))
      }));
      return res.skill;
    }
    return this.state.skills.find((s) => s.id === id) ?? null;
  }

  async deleteSkill(id: string, projectId?: string): Promise<SkillsDeleteRpcResult> {
    const cleanProjectId =
      projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.deleteSkill({
        id,
        ...(cleanProjectId ? { projectId: cleanProjectId } : {})
      });
      if (res.ok) {
        this.setState((prev) => ({
          ...prev,
          skills: prev.skills.filter((s) => s.id !== id)
        }));
      }
      return res;
    }
    this.setState((prev) => ({
      ...prev,
      skills: prev.skills.filter((s) => s.id !== id)
    }));
    return { ok: true, id };
  }

  async importExternalSkills(
    params: SkillsImportExternalRpcParams = {}
  ): Promise<SkillsImportExternalRpcResult | null> {
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.importExternalSkills(params);
      await this.loadSkills(params.projectId);
      if (res.importedMcpServers > 0) {
        const mcpRes = await this.client.listMcpServers().catch(() => null);
        if (mcpRes) {
          this.setState((prev) => ({
            ...prev,
            mcpServers: mcpRes.servers,
            mcpStatuses: mcpRes.statuses
          }));
        }
      }
      return res;
    }
    return {
      ok: true,
      importedSkills: 0,
      importedRules: 0,
      importedMcpServers: 0,
      skippedCount: 0,
      items: []
    };
  }

  async updateMemory(params: MemoryUpdateRpcParams): Promise<MemoryUpdateRpcResult | null> {
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.updateMemory(params);
      this.setState((prev) =>
        res.scope === 'global'
          ? {
              ...prev,
              globalMemory: res.content,
              globalMemoryPath: res.filePath
            }
          : params.projectId
            ? {
                ...prev,
                projectMemoryByProjectId: {
                  ...prev.projectMemoryByProjectId,
                  [params.projectId]: res.content
                },
                projectMemoryPathByProjectId: {
                  ...prev.projectMemoryPathByProjectId,
                  [params.projectId]: res.filePath
                }
              }
            : prev
      );
      return res;
    }
    const nextContent =
      params.content !== undefined
        ? params.content
        : params.appendRule
          ? `${(params.scope === 'global' ? this.state.globalMemory : (this.state.projectMemoryByProjectId[params.projectId ?? ''] ?? '')).trim()}\n- ${params.appendRule.trim()}`.trim()
          : '';
    this.setState((prev) =>
      params.scope === 'global'
        ? { ...prev, globalMemory: nextContent }
        : params.projectId
          ? {
              ...prev,
              projectMemoryByProjectId: {
                ...prev.projectMemoryByProjectId,
                [params.projectId]: nextContent
              }
            }
          : prev
    );
    return {
      ok: true,
      scope: params.scope,
      ...(params.projectId ? { projectId: params.projectId } : {}),
      content: nextContent,
      filePath: 'MEMORY.md'
    };
  }

  async approveAgentPlan(agentId: string): Promise<void> {
    const cleanId = agentId.trim();
    if (!cleanId) {
      return;
    }
    this.setState((prev) => {
      const plan = prev.activePlanByAgent[cleanId];
      if (!plan) {
        return prev;
      }
      return {
        ...prev,
        activePlanByAgent: {
          ...prev.activePlanByAgent,
          [cleanId]: { ...plan, awaitingApproval: false }
        }
      };
    });
    const approvalPrompt = this.preferChineseLocale()
      ? '同意上述执行方案，请按计划开始逐步实施。'
      : 'Approved the plan. Please proceed with executing the steps.';
    await this.sendPrompt(approvalPrompt, { agentId: cleanId });
  }

  dismissAgentPlan(agentId: string): void {
    const cleanId = agentId.trim();
    if (!cleanId) {
      return;
    }
    this.setState((prev) => ({
      ...prev,
      activePlanByAgent: omitRecordKey(prev.activePlanByAgent, cleanId)
    }));
  }

  async forkAgent(
    agentId: string,
    options?:
      | string
      | {
          upToMessageId?: string;
          lastMessageId?: string;
          runId?: string;
          isolationMode?: WorkspaceIsolationMode;
          displayName?: string;
        }
  ): Promise<AgentInstanceSummary | null> {
    const cleanAgentId = agentId.trim();
    if (!cleanAgentId) {
      return null;
    }
    const source = this.state.agents.find((a) => a.agentId === cleanAgentId);
    if (!source) {
      return null;
    }

    const rawUpToMessageId =
      typeof options === 'string'
        ? options.trim() || undefined
        : options?.upToMessageId?.trim() || undefined;
    const explicitLastMessageId =
      typeof options === 'object' ? options?.lastMessageId?.trim() || undefined : undefined;
    const explicitRunId =
      typeof options === 'object' ? options?.runId?.trim() || undefined : undefined;
    const isolationMode =
      typeof options === 'object' ? options?.isolationMode : undefined;
    const displayName =
      typeof options === 'object' && options?.displayName
        ? options.displayName.trim() || undefined
        : undefined;

    // P1-08: When forking a merged multi-turn assistant bubble, always advance the cutoff
    // to `lastMessageId` so tool-using final answers are never truncated.
    const sourceMessages =
      this.state.messagesByAgent[cleanAgentId] ??
      this.state.messages.filter((m) => m.agentId === cleanAgentId);
    const matchedBubble = rawUpToMessageId
      ? sourceMessages.find(
          (m) => m.id === rawUpToMessageId || m.lastMessageId === rawUpToMessageId
        )
      : undefined;
    const resolvedLastMessageId = explicitLastMessageId ?? matchedBubble?.lastMessageId;
    const resolvedRunId = explicitRunId ?? matchedBubble?.runId;
    const effectiveUpToMessageId = resolvedLastMessageId ?? rawUpToMessageId;

    if (this.state.connectionMode === 'live' && this.client) {
      const rpcParams: AgentForkRpcParams = {
        agentId: cleanAgentId,
        ...(effectiveUpToMessageId ? { upToMessageId: effectiveUpToMessageId } : {}),
        ...(resolvedLastMessageId ? { lastMessageId: resolvedLastMessageId } : {}),
        ...(resolvedRunId ? { runId: resolvedRunId } : {}),
        ...(isolationMode ? { isolationMode } : {}),
        ...(displayName ? { displayName } : {})
      };
      const forked = await this.client.forkAgent(rpcParams);
      const nextEffortMap = mergeReasoningEffortsFromAgents(
        this.state.reasoningEffortByAgent,
        [forked]
      );
      writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

      this.setState((prev) => ({
        ...prev,
        agents: [...prev.agents.filter((a) => a.agentId !== forked.agentId), forked],
        reasoningEffortByAgent: nextEffortMap,
        newChatDraft: null,
        activeMainView: 'chat',
        activeTab: 'chat',
        activeProjectId: forked.projectId === GENERAL_PROJECT_ID ? '' : forked.projectId,
        activeAgentId: forked.agentId,
        statusBanner: this.preferChineseLocale()
          ? `已分叉新对话「${forked.displayName}」。`
          : `Forked conversation "${forked.displayName}".`
      }));

      await this.hydrateAgentHistory(forked.projectId, forked.agentId);
      if (this.activeStreamProjectId !== forked.projectId) {
        this.connectProjectStream(forked.projectId);
      }
      return forked;
    }

    // Demo mode fallback: clone source agent and messages up to `effectiveUpToMessageId`
    const forkedId = generateClientId('agent');
    const forkSuffix = this.preferChineseLocale() ? ' (分支)' : ' (Fork)';
    const forked: AgentInstanceSummary = {
      ...source,
      agentId: forkedId,
      displayName: displayName || `${source.displayName}${forkSuffix}`,
      isolationMode: isolationMode ?? 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: Date.now()
    };

    let sliceEnd = sourceMessages.length;
    if (effectiveUpToMessageId) {
      const matchIdx = sourceMessages.findIndex(
        (m) =>
          m.id === effectiveUpToMessageId ||
          m.lastMessageId === effectiveUpToMessageId ||
          (rawUpToMessageId !== undefined && m.id === rawUpToMessageId)
      );
      if (matchIdx !== -1) {
        sliceEnd = matchIdx + 1;
      }
    }
    const clonedMessages: ChatTurnMessage[] = sourceMessages.slice(0, sliceEnd).map((msg, idx) => ({
      ...msg,
      id: `${forkedId}-msg-${idx + 1}`,
      agentId: forkedId,
      streaming: false
    }));

    const nextEffortMap = mergeReasoningEffortsFromAgents(
      this.state.reasoningEffortByAgent,
      [forked]
    );
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => ({
      ...prev,
      agents: [...prev.agents, forked],
      messages: [...prev.messages, ...clonedMessages],
      reasoningEffortByAgent: nextEffortMap,
      newChatDraft: null,
      activeMainView: 'chat',
      activeTab: 'chat',
      activeProjectId: forked.projectId === GENERAL_PROJECT_ID ? '' : forked.projectId,
      activeAgentId: forked.agentId,
      statusBanner: this.preferChineseLocale()
        ? `已分叉新对话「${forked.displayName}」。`
        : `Forked conversation "${forked.displayName}".`
    }));

    return forked;
  }

  async fetchProviderModels(
    provider: ProviderFamily,
    apiKey?: string,
    baseUrl?: string,
    providerId?: string
  ): Promise<ProviderFetchModelsRpcResult> {
    const cleanKey = apiKey?.trim() || undefined;
    const cleanBaseUrl = baseUrl?.trim() || undefined;
    const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
    const accountId =
      cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

    let refreshedCredentials: ProviderCredentialStatus[] | undefined;
    let refreshedAccounts: ProviderCredentialStatus[] | undefined;
    let refreshedVaultState: ProviderVaultState | undefined;
    let refreshedVaultError: string | undefined;
    let hasRefreshedCredList = false;
    let liveConfiguredModels: ProviderModelConfigItem[] | undefined;
    let liveModels: ModelProfile[] | undefined;
    let result: ProviderFetchModelsRpcResult;
    if (this.state.connectionMode === 'live' && this.client) {
      result = await this.client.fetchProviderModels({
        provider,
        ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
        ...(cleanKey ? { apiKey: cleanKey } : {}),
        ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
      });
      const [configuredRes, profileRes, credList] = await Promise.all([
        this.client.listConfiguredModels().catch(() => undefined),
        this.client.listModelProfiles().catch(() => undefined),
        cleanKey || result.source === 'remote'
          ? this.client.listProviderCredentials().catch(() => undefined)
          : Promise.resolve(undefined)
      ]);
      liveConfiguredModels = configuredRes?.models;
      liveModels = profileRes?.models;
      if (credList) {
        hasRefreshedCredList = true;
        refreshedCredentials = credList.credentials;
        refreshedAccounts = credList.accounts;
        refreshedVaultState =
          credList.vaultState ??
          credList.accounts?.find((a) => a.vaultState)?.vaultState ??
          credList.credentials.find((c) => c.vaultState)?.vaultState ??
          'ready';
        refreshedVaultError = credList.vaultError;
      }
    } else {
      result = {
        provider,
        providerId: accountId,
        models: createDemoFetchedModels(provider, accountId),
        source: 'catalog'
      };
    }

    const resolvedAccountId = result.providerId?.trim().toLowerCase() || accountId;
    const taggedFetchedModels: ProviderFetchedModelItem[] = result.models.map((item) => ({
      ...item,
      providerId:
        item.providerId?.trim().toLowerCase() ||
        resolvedAccountId ||
        inferProviderAccountId({
          provider: item.provider,
          dialect: item.dialect,
          baseUrl: cleanBaseUrl,
          modelId: item.id
        })
    }));

    this.setState((prev) => {
      let nextConfiguredModels = liveConfiguredModels ?? prev.configuredModels;
      let nextModels = liveModels && liveModels.length > 0 ? liveModels : prev.models;

      if (!liveConfiguredModels) {
        // In demo/offline mode, refresh metadata ONLY on already-configured models without
        // injecting unconfigured/disabled models into `configuredModels`.
        const fetchedById = new Map(taggedFetchedModels.map((item) => [item.id, item]));
        nextConfiguredModels = prev.configuredModels.map((existing) => {
          const fetched = fetchedById.get(existing.modelId);
          if (!fetched) {
            return existing;
          }
          const itemProviderId =
            fetched.providerId ??
            resolvedAccountId ??
            inferProviderAccountId({
              provider: fetched.provider,
              dialect: fetched.dialect,
              baseUrl: cleanBaseUrl,
              modelId: fetched.id
            });
          const existingAccountId = inferProviderAccountId({
            provider: existing.provider,
            providerId: existing.providerId,
            dialect: existing.dialect,
            baseUrl: existing.baseUrl,
            modelId: existing.modelId
          });
          if (existing.provider !== fetched.provider || existingAccountId !== itemProviderId) {
            return existing;
          }
          const nextThinkingSupport = fetched.thinkingSupport ?? existing.thinkingSupport;
          const nextSupportedEfforts =
            nextThinkingSupport === 'effort_levels'
              ? (fetched.supportedReasoningEfforts ?? existing.supportedReasoningEfforts)
              : undefined;
          const nextDefaultEffort =
            nextThinkingSupport === 'effort_levels'
              ? (fetched.defaultReasoningEffort ?? existing.defaultReasoningEffort)
              : undefined;
          const refreshed: ProviderModelConfigItem = {
            ...existing,
            providerId: existing.providerId ?? itemProviderId,
            displayName: fetched.displayName || existing.displayName,
            dialect: fetched.dialect,
            maxContextWindow: fetched.maxContextWindow,
            effectiveContextLimit: Math.min(existing.effectiveContextLimit, fetched.maxContextWindow),
            maxOutputTokens: fetched.maxOutputTokens,
            ...(existing.baseUrl
              ? { baseUrl: existing.baseUrl }
              : cleanBaseUrl
                ? { baseUrl: cleanBaseUrl }
                : {}),
            ...(nextThinkingSupport !== undefined ? { thinkingSupport: nextThinkingSupport } : {}),
            ...(nextSupportedEfforts !== undefined
              ? { supportedReasoningEfforts: [...nextSupportedEfforts] }
              : { supportedReasoningEfforts: undefined }),
            ...(nextDefaultEffort !== undefined
              ? { defaultReasoningEffort: nextDefaultEffort }
              : { defaultReasoningEffort: undefined })
          };
          nextModels = syncModelProfileFromConfig(nextModels, refreshed);
          return refreshed;
        });
      }

      const nextProviderCredentials = refreshedCredentials ?? prev.providerCredentials;
      const nextProviderAccounts =
        refreshedAccounts && refreshedAccounts.length > 0
          ? refreshedAccounts
          : refreshedCredentials
            ? deriveAccountsFromFamilyCredentials(nextProviderCredentials)
            : prev.providerAccounts;

      return {
        ...prev,
        providerCredentials: nextProviderCredentials,
        providerAccounts: nextProviderAccounts,
        ...(hasRefreshedCredList
          ? {
              vaultState: refreshedVaultState ?? prev.vaultState,
              vaultError: refreshedVaultError
            }
          : {}),
        fetchedModelsByProvider: {
          ...prev.fetchedModelsByProvider,
          [provider]: taggedFetchedModels
        },
        fetchedModelsByAccount: {
          ...prev.fetchedModelsByAccount,
          [resolvedAccountId]: taggedFetchedModels
        },
        configuredModels: nextConfiguredModels,
        models: nextModels
      };
    });

    return {
      ...result,
      providerId: resolvedAccountId,
      models: taggedFetchedModels
    };
  }

  async updateModelConfig(params: ModelUpdateConfigRpcParams): Promise<void> {
    let saved: ProviderModelConfigItem;

    if (this.state.connectionMode === 'live' && this.client) {
      const rpcSaved = await this.client.updateModelConfig(params);
      const resolvedProviderId = inferProviderAccountId({
        provider: rpcSaved.provider,
        providerId: rpcSaved.providerId ?? params.providerId,
        dialect: rpcSaved.dialect,
        baseUrl: rpcSaved.baseUrl,
        modelId: rpcSaved.modelId
      });
      saved = { ...rpcSaved, providerId: resolvedProviderId };
    } else {
      const existing = this.state.configuredModels.find((m) => m.modelId === params.modelId);
      const profileFallback = this.state.models.find((m) => m.id === params.modelId);
      const normalizedParamAccount = params.providerId?.trim().toLowerCase();
      const fetchedFallback =
        (normalizedParamAccount
          ? this.state.fetchedModelsByAccount[normalizedParamAccount]?.find(
              (item) => item.id === params.modelId
            )
          : undefined) ??
        Object.values(this.state.fetchedModelsByAccount)
          .flat()
          .find((item) => item.id === params.modelId) ??
        Object.values(this.state.fetchedModelsByProvider)
          .flatMap((list) => list ?? [])
          .find((item) => item.id === params.modelId);

      const provider =
        params.provider ??
        existing?.provider ??
        fetchedFallback?.provider ??
        profileFallback?.provider ??
        'openai-compat';
      const maxContextWindow = Math.max(
        4_096,
        Math.round(
          params.maxContextWindow ??
            existing?.maxContextWindow ??
            fetchedFallback?.maxContextWindow ??
            profileFallback?.maxContextWindow ??
            128_000
        )
      );
      const maxOutputTokens = Math.max(
        1_024,
        Math.round(
          params.maxOutputTokens ??
            existing?.maxOutputTokens ??
            fetchedFallback?.maxOutputTokens ??
            profileFallback?.maxOutputTokens ??
            16_384
        )
      );
      const rawEffective =
        params.effectiveContextLimit ??
        existing?.effectiveContextLimit ??
        fetchedFallback?.effectiveContextLimit ??
        profileFallback?.effectiveContextLimit ??
        Math.min(maxContextWindow, 128_000);
      const effectiveContextLimit = clampSweetSpot(
        rawEffective,
        maxContextWindow,
        maxOutputTokens
      );

      const resolvedBaseUrl =
        params.baseUrl !== undefined
          ? params.baseUrl.trim() || undefined
          : existing?.baseUrl ?? profileFallback?.baseUrl;

      const resolvedDialect =
        params.dialect ??
        existing?.dialect ??
        fetchedFallback?.dialect ??
        profileFallback?.dialect ??
        defaultDialectForProvider(provider);

      const resolvedProviderId = inferProviderAccountId({
        provider,
        providerId:
          params.providerId ??
          existing?.providerId ??
          fetchedFallback?.providerId ??
          profileFallback?.providerId,
        dialect: resolvedDialect,
        baseUrl: resolvedBaseUrl,
        modelId: params.modelId
      });

      const resolvedThinkingSupport =
        params.thinkingSupport ??
        existing?.thinkingSupport ??
        fetchedFallback?.thinkingSupport ??
        profileFallback?.capabilities.thinkingSupport;
      const resolvedSupportedEfforts =
        resolvedThinkingSupport === 'effort_levels'
          ? params.supportedReasoningEfforts && params.supportedReasoningEfforts.length > 0
            ? [...params.supportedReasoningEfforts]
            : existing?.supportedReasoningEfforts && existing.supportedReasoningEfforts.length > 0
              ? [...existing.supportedReasoningEfforts]
              : fetchedFallback?.supportedReasoningEfforts &&
                  fetchedFallback.supportedReasoningEfforts.length > 0
                ? [...fetchedFallback.supportedReasoningEfforts]
                : profileFallback?.capabilities.supportedReasoningEfforts &&
                    profileFallback.capabilities.supportedReasoningEfforts.length > 0
                  ? [...profileFallback.capabilities.supportedReasoningEfforts]
                  : [...DEFAULT_REASONING_EFFORTS]
          : undefined;

      const resolvedDefaultEffort =
        resolvedThinkingSupport === 'effort_levels'
          ? params.defaultReasoningEffort === null
            ? undefined
            : (params.defaultReasoningEffort ??
              existing?.defaultReasoningEffort ??
              fetchedFallback?.defaultReasoningEffort ??
              profileFallback?.capabilities.defaultReasoningEffort)
          : undefined;

      saved = {
        modelId: params.modelId,
        displayName:
          params.displayName?.trim() ||
          existing?.displayName ||
          fetchedFallback?.displayName ||
          profileFallback?.displayName ||
          params.modelId,
        provider,
        providerId: resolvedProviderId,
        dialect: resolvedDialect,
        enabled: params.enabled ?? existing?.enabled ?? false,
        maxContextWindow,
        effectiveContextLimit,
        maxOutputTokens,
        trustDomain:
          params.trustDomain ??
          existing?.trustDomain ??
          profileFallback?.trustDomain ??
          inferTrustDomainFromBaseUrl(resolvedBaseUrl),
        ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
        ...(resolvedThinkingSupport !== undefined ? { thinkingSupport: resolvedThinkingSupport } : {}),
        ...(resolvedSupportedEfforts !== undefined
          ? { supportedReasoningEfforts: resolvedSupportedEfforts }
          : {}),
        ...(resolvedDefaultEffort !== undefined
          ? { defaultReasoningEffort: resolvedDefaultEffort }
          : {}),
        ...(params.thinkingMetadataSource !== undefined
          ? { thinkingMetadataSource: params.thinkingMetadataSource }
          : existing?.thinkingMetadataSource !== undefined
            ? { thinkingMetadataSource: existing.thinkingMetadataSource }
            : fetchedFallback?.thinkingMetadataSource !== undefined
              ? { thinkingMetadataSource: fetchedFallback.thinkingMetadataSource }
              : {})
      };
    }

    this.setState((prev) => {
      const exists = prev.configuredModels.some((item) => item.modelId === saved.modelId);
      const nextConfigured = exists
        ? prev.configuredModels.map((item) => (item.modelId === saved.modelId ? saved : item))
        : [...prev.configuredModels, saved];
      const nextModels = syncModelProfileFromConfig(prev.models, saved);

      return {
        ...prev,
        configuredModels: nextConfigured,
        models: nextModels
      };
    });
  }

  async removeModelConfig(modelId: string): Promise<void> {
    const cleanModelId = modelId.trim();
    if (!cleanModelId) {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.removeModelConfig({ modelId: cleanModelId });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        configuredModels: prev.configuredModels.filter((item) => item.modelId !== cleanModelId),
        statusBanner: `Removed model configuration "${cleanModelId}".`
      }));
      return;
    }

    this.setState((prev) => ({
      ...prev,
      configuredModels: prev.configuredModels.filter((item) => item.modelId !== cleanModelId),
      statusBanner: `Removed model configuration "${cleanModelId}".`
    }));
  }

  async configureBridge(params: BridgeConfigureRpcParams): Promise<BridgeStatusSummary> {
    let updated: BridgeStatusSummary;

    if (this.state.connectionMode === 'live' && this.client) {
      updated = await this.client.configureBridge(params);
    } else {
      const prev = this.state.bridgeStatuses.find((b) => b.engineType === params.engineType);
      const model =
        params.model === null || params.model === ''
          ? undefined
          : (params.model?.trim() ||
            prev?.model ||
            (params.engineType === 'bridge:codex' ? 'gpt-6.3-astra' : 'gpt-4.1'));
      const reasoningEffort =
        normalizeReasoningEffort(params.reasoningEffort) ??
        normalizeReasoningEffort(prev?.reasoningEffort) ??
        'default';
      const fallbackModelId =
        params.fallbackModelId === null || params.fallbackModelId === ''
          ? undefined
          : (params.fallbackModelId?.trim() || prev?.fallbackModelId);
      const binaryOrEndpoint =
        params.binaryPath?.trim() ||
        params.endpointUrl?.trim() ||
        prev?.binaryOrEndpoint ||
        (params.engineType === 'bridge:codex'
          ? '/opt/homebrew/bin/codex'
          : 'http://127.0.0.1:4096');

      if (!params.enabled) {
        updated = {
          engineType: params.engineType,
          enabled: false,
          available: false,
          ...(model ? { model } : {}),
          reasoningEffort,
          ...(fallbackModelId ? { fallbackModelId } : {}),
          quotaExhausted: false,
          detail: 'Disabled by user (strict opt-in).'
        };
      } else {
        const probeNow = params.probeNow !== false;
        updated = {
          engineType: params.engineType,
          enabled: true,
          available: probeNow ? true : Boolean(prev?.available),
          binaryOrEndpoint,
          ...(model ? { model } : {}),
          reasoningEffort,
          ...(fallbackModelId ? { fallbackModelId } : {}),
          quotaExhausted: false,
          detail: probeNow
            ? `Opt-in ${params.engineType} enabled and verified.`
            : `Opt-in ${params.engineType} enabled (probe skipped).`
        };
      }
    }

    this.setState((prev) => {
      const exists = prev.bridgeStatuses.some((b) => b.engineType === updated.engineType);
      const nextBridges = exists
        ? prev.bridgeStatuses.map((b) => (b.engineType === updated.engineType ? updated : b))
        : [...prev.bridgeStatuses, updated];
      return {
        ...prev,
        bridgeStatuses: nextBridges,
        statusBanner: updated.enabled
          ? `Enabled ${updated.engineType} (${updated.available ? 'available' : 'unavailable'}).`
          : `Disabled ${updated.engineType}.`
      };
    });

    return updated;
  }

  setRemoteExecutionTarget(composerKey: string, target: RemoteExecutionTarget | null): void {
    const cleanKey = composerKey.trim();
    if (!cleanKey) {
      return;
    }
    this.setState((prev) => {
      if (!target) {
        if (!(cleanKey in prev.remoteTargetByKey)) {
          return prev;
        }
        return {
          ...prev,
          remoteTargetByKey: omitRecordKey(prev.remoteTargetByKey, cleanKey)
        };
      }
      return {
        ...prev,
        remoteTargetByKey: {
          ...prev.remoteTargetByKey,
          [cleanKey]: target
        }
      };
    });
  }

  private async dispatchPromptViaRemoteHost(input: {
    target: RemoteExecutionTarget;
    localProjectId: string;
    localAgentId: string;
    prompt: string;
    runId: string;
    nextTurn: number;
  }): Promise<void> {
    if (!this.client) {
      return;
    }
    const { target, localProjectId, localAgentId, prompt, runId, nextTurn } = input;
    const cacheKey = `${localAgentId}::${target.deviceId}::${target.engineType}::${target.modelId}`;
    try {
      let remoteAgentId = this.remoteAgentIdByTargetKey.get(cacheKey);
      if (!remoteAgentId) {
        const createdRes = await this.client.proxyRemoteRpc({
          targetDeviceId: target.deviceId,
          method: 'agent.createStandaloneChat',
          params: {
            displayName: deriveAgentTitleFromPrompt(prompt, 24) || target.displayName,
            engineType: target.engineType,
            modelId: target.modelId
          }
        });
        const rec = createdRes.result as { agentId?: string } | undefined;
        if (rec && typeof rec.agentId === 'string' && rec.agentId.trim().length > 0) {
          remoteAgentId = rec.agentId.trim();
          this.remoteAgentIdByTargetKey.set(cacheKey, remoteAgentId);
        }
      }

      if (!remoteAgentId) {
        throw new Error(`Remote device "${target.deviceName}" did not return an agent session ID.`);
      }

      await this.client.proxyRemoteRpc({
        targetDeviceId: target.deviceId,
        method: 'session.send',
        params: {
          projectId: GENERAL_PROJECT_ID,
          agentId: remoteAgentId,
          prompt
        }
      });

      this.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === localAgentId ? { ...a, lifecycleState: 'WAITING' } : a
        ),
        agentActivityById: omitRecordKey(prev.agentActivityById, localAgentId),
        messages: [
          ...prev.messages,
          {
            id: generateClientId('remote'),
            projectId: localProjectId,
            agentId: localAgentId,
            runId,
            role: 'assistant',
            kind: 'chat',
            turn: nextTurn,
            modelId: target.modelId,
            text: `Dispatched over E2EE Relay to **${target.deviceName} · ${target.displayName}** (\`${remoteAgentId}\`).`,
            streaming: false,
            createdAt: Date.now()
          }
        ],
        statusBanner: `Dispatched prompt to ${target.deviceName} · ${target.displayName}.`
      }));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === localAgentId ? { ...a, lifecycleState: 'WAITING' } : a
        ),
        agentActivityById: omitRecordKey(prev.agentActivityById, localAgentId),
        messages: [
          ...prev.messages,
          {
            id: generateClientId('err'),
            projectId: localProjectId,
            agentId: localAgentId,
            runId,
            role: 'system',
            kind: 'error',
            turn: nextTurn,
            text: detail,
            errorDetail: detail,
            failedPrompt: prompt,
            createdAt: Date.now()
          }
        ],
        statusBanner: `Remote host relay failed (${target.deviceName}): ${detail}`
      }));
    }
  }

  async refreshAcpAgents(): Promise<AcpAgentDescriptor[]> {
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.listAcpAgents();
      const next =
        Array.isArray(res?.agents) && res.agents.length > 0
          ? res.agents
          : defaultAcpAgentDescriptors();
      this.setState((prev) => ({
        ...prev,
        acpAgents: next
      }));
      return next;
    }
    return this.state.acpAgents;
  }

  async configureAcpAgent(params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor> {
    let updated: AcpAgentDescriptor;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.configureAcpAgent(params);
      updated = res.agent;
    } else {
      const existing = this.state.acpAgents.find((a) => a.id === params.id);
      const presetId = params.presetId ?? existing?.presetId ?? 'custom';
      const engineType =
        existing?.engineType ??
        (presetId === 'custom'
          ? (`acp:custom:${params.id}` as Exclude<AgentEngineType, 'native'>)
          : (`acp:${presetId}` as Exclude<AgentEngineType, 'native'>));
      const probeNow = params.probeNow !== false;
      updated = {
        engineType,
        presetId,
        id: params.id,
        displayName: params.displayName?.trim() || existing?.displayName || params.id,
        ...(params.description !== undefined
          ? { description: params.description }
          : existing?.description !== undefined
            ? { description: existing.description }
            : {}),
        enabled: params.enabled,
        available: params.enabled ? (probeNow ? true : Boolean(existing?.available)) : false,
        command: params.command?.trim() || existing?.command || params.id,
        args: params.args ? [...params.args] : [...(existing?.args ?? [])],
        ...(params.env !== undefined
          ? { env: { ...params.env } }
          : existing?.env !== undefined
            ? { env: { ...existing.env } }
            : {}),
        ...(params.defaultModel === null || params.defaultModel === ''
          ? {}
          : params.defaultModel !== undefined
            ? { defaultModel: params.defaultModel.trim() }
            : existing?.defaultModel !== undefined
              ? { defaultModel: existing.defaultModel }
              : {}),
        ...(params.fallbackModelId === null || params.fallbackModelId === ''
          ? {}
          : params.fallbackModelId !== undefined
            ? { fallbackModelId: params.fallbackModelId.trim() }
            : existing?.fallbackModelId !== undefined
              ? { fallbackModelId: existing.fallbackModelId }
              : {}),
        quotaExhausted: false,
        detail: params.enabled
          ? probeNow
            ? `${params.displayName?.trim() || existing?.displayName || params.id} detected and ready.`
            : 'Enabled (probe skipped).'
          : 'Disabled by user.',
        capabilities: existing?.capabilities ?? {
          supportsInteractiveApproval: true,
          supportsSessionHistory: true,
          supportsMidRunModelSwitch: true,
          supportsTokenUsage: true
        }
      };
    }

    this.setState((prev) => {
      const exists = prev.acpAgents.some((a) => a.id === updated.id);
      const nextAcpAgents = exists
        ? prev.acpAgents.map((a) => (a.id === updated.id ? updated : a))
        : [...prev.acpAgents, updated];
      return {
        ...prev,
        acpAgents: nextAcpAgents,
        statusBanner: updated.enabled
          ? `Enabled ${updated.displayName} (${updated.available ? 'ready' : 'unavailable'}).`
          : `Disabled ${updated.displayName}.`
      };
    });

    return updated;
  }

  async removeCustomAcpAgent(id: string): Promise<boolean> {
    const cleanId = id.trim();
    if (!cleanId) {
      return false;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.removeCustomAcpAgent({ id: cleanId });
      if (!res.ok) {
        return false;
      }
    }
    this.setState((prev) => ({
      ...prev,
      acpAgents: prev.acpAgents.filter((a) => a.id !== cleanId || a.presetId !== 'custom')
    }));
    return true;
  }

  async refreshCloudStatus(): Promise<CloudConnectionStatus> {
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.getCloudStatus();
      this.setState((prev) => ({
        ...prev,
        cloudStatus: res.status
      }));
      return res.status;
    }
    return this.state.cloudStatus;
  }

  async requestCloudEmailCode(
    params: CloudRequestEmailCodeRpcParams
  ): Promise<CloudRequestEmailCodeRpcResult> {
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.requestCloudEmailCode(params);
    }
    return {
      ok: true,
      expiresInSec: 300,
      devCodeHint: '000000'
    };
  }

  async verifyCloudEmail(params: CloudVerifyEmailRpcParams): Promise<CloudConnectionStatus> {
    let status: CloudConnectionStatus;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.verifyCloudEmail(params);
      status = res.status;
    } else {
      const email = params.email.trim();
      status = {
        ...this.state.cloudStatus,
        loggedIn: true,
        serverUrl: params.serverUrl?.trim() || this.state.cloudStatus.serverUrl,
        user: {
          userId: 'demo-user',
          email,
          displayName: params.displayName?.trim() || email.split('@')[0] || 'Fugue User',
          providers: ['email'],
          createdAt: Date.now()
        },
        relayConnected: true,
        error: undefined
      };
    }
    this.setState((prev) => ({
      ...prev,
      cloudStatus: status
    }));
    return status;
  }

  async startCloudOAuth(params: CloudStartOAuthRpcParams): Promise<CloudStartOAuthRpcResult> {
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.startCloudOAuth(params);
    }
    const baseUrl = (params.serverUrl?.trim() || this.state.cloudStatus.serverUrl).replace(/\/+$/, '');
    const state = generateClientId('oauth');
    return {
      authorizeUrl: `${baseUrl}/v1/auth/oauth/${params.provider}/start?state=${encodeURIComponent(state)}`,
      state
    };
  }

  async completeCloudOAuth(params: CloudCompleteOAuthRpcParams): Promise<CloudConnectionStatus> {
    let status: CloudConnectionStatus;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.completeCloudOAuth(params);
      status = res.status;
    } else {
      status = {
        ...this.state.cloudStatus,
        loggedIn: true,
        serverUrl: params.serverUrl?.trim() || this.state.cloudStatus.serverUrl,
        user: {
          userId: `demo-${params.provider}`,
          email: `${params.provider}@example.invalid`,
          displayName: `${params.provider} User`,
          providers: [params.provider],
          createdAt: Date.now()
        },
        relayConnected: true,
        error: undefined
      };
    }
    this.setState((prev) => ({
      ...prev,
      cloudStatus: status
    }));
    return status;
  }

  async logoutCloud(): Promise<CloudConnectionStatus> {
    let status: CloudConnectionStatus;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.logoutCloud();
      status = res.status;
    } else {
      status = {
        ...defaultCloudConnectionStatus(),
        serverUrl: this.state.cloudStatus.serverUrl,
        deviceId: this.state.cloudStatus.deviceId,
        deviceName: this.state.cloudStatus.deviceName
      };
    }
    this.remoteAgentIdByTargetKey.clear();
    this.setState((prev) => ({
      ...prev,
      cloudStatus: status,
      remoteTargetByKey: {}
    }));
    return status;
  }

  async unlockCloudSync(passphrase: string): Promise<CloudUnlockSyncRpcResult> {
    let result: CloudUnlockSyncRpcResult;
    if (this.state.connectionMode === 'live' && this.client) {
      result = await this.client.unlockCloudSync({ passphrase });
    } else {
      result = {
        status: {
          ...this.state.cloudStatus,
          e2eeUnlocked: true,
          keyFingerprint: 'demo-e2ee-fp01',
          lastSyncedAt: Date.now(),
          error: undefined
        },
        syncedDomains: ['providers_and_models', 'skills_and_memory', 'preferences', 'standalone_sessions']
      };
    }
    this.setState((prev) => ({
      ...prev,
      cloudStatus: result.status
    }));
    if (this.state.connectionMode === 'live' && this.client) {
      void this.refreshRuntimeSettings().catch(() => undefined);
    }
    return result;
  }

  async syncCloudNow(): Promise<CloudSyncNowRpcResult> {
    let result: CloudSyncNowRpcResult;
    if (this.state.connectionMode === 'live' && this.client) {
      result = await this.client.syncCloudNow();
    } else {
      result = {
        status: {
          ...this.state.cloudStatus,
          lastSyncedAt: Date.now(),
          error: undefined
        },
        syncedDomains: ['providers_and_models', 'skills_and_memory', 'preferences', 'standalone_sessions']
      };
    }
    this.setState((prev) => ({
      ...prev,
      cloudStatus: result.status
    }));
    if (this.state.connectionMode === 'live' && this.client) {
      void this.refreshRuntimeSettings().catch(() => undefined);
    }
    return result;
  }

  async setCloudHostRelay(params: CloudSetHostRelayRpcParams): Promise<CloudConnectionStatus> {
    let status: CloudConnectionStatus;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.setCloudHostRelay(params);
      status = res.status;
    } else {
      status = {
        ...this.state.cloudStatus,
        hostRelayEnabled: params.enabled,
        ...(params.deviceName?.trim() ? { deviceName: params.deviceName.trim() } : {})
      };
    }
    this.setState((prev) => ({
      ...prev,
      cloudStatus: status
    }));
    return status;
  }

  async revokeCloudDevice(targetDeviceId: string): Promise<CloudConnectionStatus> {
    const cleanId = targetDeviceId.trim();
    if (!cleanId) {
      return this.state.cloudStatus;
    }
    let status: CloudConnectionStatus;
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.revokeCloudDevice({ targetDeviceId: cleanId });
      status = res.status;
    } else {
      status = {
        ...this.state.cloudStatus,
        devices: this.state.cloudStatus.devices.filter((device) => device.deviceId !== cleanId)
      };
    }
    this.setState((prev) => {
      const nextRemoteTargets = { ...prev.remoteTargetByKey };
      let remoteChanged = false;
      for (const [key, target] of Object.entries(nextRemoteTargets)) {
        if (target?.deviceId === cleanId) {
          delete nextRemoteTargets[key];
          remoteChanged = true;
        }
      }
      return {
        ...prev,
        cloudStatus: status,
        ...(remoteChanged ? { remoteTargetByKey: nextRemoteTargets } : {})
      };
    });
    return status;
  }

  async createCloudPairToken(): Promise<CloudCreatePairTokenRpcResult> {
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.createCloudPairToken();
    }
    const server = (this.state.cloudStatus.serverUrl || 'https://cloud.fugue.app').replace(/\/+$/, '');
    const token = generateClientId('pair');
    const deviceId = this.state.cloudStatus.deviceId;
    return {
      token,
      qrPayload: `fugue://pair?server=${encodeURIComponent(server)}&token=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(deviceId)}`,
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString()
    };
  }

  async proxyRemoteRpc(params: CloudProxyRemoteRpcParams): Promise<CloudProxyRemoteRpcResult> {
    if (this.state.connectionMode === 'live' && this.client) {
      return this.client.proxyRemoteRpc(params);
    }
    return {
      result: {
        ok: true,
        targetDeviceId: params.targetDeviceId,
        method: params.method
      }
    };
  }

  async setProviderCredential(
    provider: ProviderFamily,
    apiKey: string,
    baseUrl?: string,
    providerId?: string
  ): Promise<void> {
    const cleanKey = apiKey.trim();
    const cleanBaseUrl = baseUrl?.trim() || undefined;
    const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
    if (!cleanKey) {
      throw new Error('API key must be non-empty.');
    }
    const accountId =
      cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.setProviderCredential({
        provider,
        ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
        apiKey: cleanKey,
        ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
      });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Saved ${accountId} API credential to local 0o600 vault.`
      }));
      return;
    }

    const maskedHint = maskApiKey(cleanKey);
    const updatedFamilyStatus: ProviderCredentialStatus = {
      provider,
      configured: true,
      source: 'vault',
      maskedHint,
      ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
    };
    const updatedAccountStatus: ProviderCredentialStatus = {
      ...updatedFamilyStatus,
      providerId: accountId
    };

    this.setState((prev) => {
      const shouldUpdateFamily = provider !== 'openai-compat' || !cleanProviderId;
      const nextCreds = shouldUpdateFamily
        ? prev.providerCredentials.some((c) => c.provider === provider)
          ? prev.providerCredentials.map((c) => (c.provider === provider ? updatedFamilyStatus : c))
          : [...prev.providerCredentials, updatedFamilyStatus]
        : prev.providerCredentials;

      const accountExists = prev.providerAccounts.some((a) => a.providerId === accountId);
      const nextAccounts = accountExists
        ? prev.providerAccounts.map((a) =>
            a.providerId === accountId ? updatedAccountStatus : a
          )
        : [...prev.providerAccounts, updatedAccountStatus];

      return {
        ...prev,
        providerCredentials: nextCreds,
        providerAccounts: nextAccounts,
        statusBanner: `Updated ${accountId} credential (${maskedHint}) in demo state.`
      };
    });
  }

  async updateProviderBaseUrl(
    provider: ProviderFamily,
    baseUrl: string | undefined,
    providerId?: string
  ): Promise<void> {
    const cleanBaseUrl = baseUrl?.trim();
    const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
    const accountId =
      cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.setProviderCredential({
        provider,
        ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
        baseUrl: cleanBaseUrl ?? ''
      });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Updated ${accountId} API base URL.`
      }));
      return;
    }

    this.setState((prev) => ({
      ...prev,
      providerAccounts: prev.providerAccounts.map((a) =>
        a.providerId === accountId
          ? {
              ...a,
              ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : { baseUrl: undefined })
            }
          : a
      ),
      providerCredentials:
        provider !== 'openai-compat' || !cleanProviderId
          ? prev.providerCredentials.map((c) =>
              c.provider === provider
                ? {
                    ...c,
                    ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : { baseUrl: undefined })
                  }
                : c
            )
          : prev.providerCredentials,
      statusBanner: `Updated ${accountId} API base URL.`
    }));
  }

  async createKbCollection(input: CreateKbCollectionInput): Promise<KnowledgeCollection> {
    const cleanName = input.name.trim();
    if (!cleanName) {
      throw new Error('Collection name is required.');
    }
    let created: KnowledgeCollection;
    if (this.state.connectionMode === 'live' && this.client) {
      created = await this.client.createKbCollection({
        name: cleanName,
        scope: input.scope,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        defaultTier: input.defaultTier
      });
    } else {
      created = {
        collectionId: generateClientId('col'),
        name: cleanName,
        scope: input.scope,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        defaultTier: input.defaultTier,
        embeddingModel: 'local-default',
        embeddingDim: 384,
        createdAt: Date.now()
      };
    }

    this.setState((prev) => ({
      ...prev,
      kbCollections: [
        ...prev.kbCollections.filter((c) => c.collectionId !== created.collectionId),
        created
      ],
      statusBanner: `Created knowledge collection "${created.name}".`
    }));
    return created;
  }

  async ingestKbDocument(input: IngestKbDocumentInput): Promise<KnowledgeDocumentMeta> {
    let resolvedCollectionId = input.collectionId.trim();
    if (!resolvedCollectionId) {
      const scope = input.scope ?? (input.projectId ? 'project' : 'global');
      const targetProjectId = scope === 'project' ? input.projectId?.trim() || undefined : undefined;
      const existingMatch = this.state.kbCollections.find((col) =>
        scope === 'global'
          ? col.scope === 'global'
          : col.scope === 'project' && Boolean(targetProjectId) && col.projectId === targetProjectId
      );
      if (existingMatch) {
        resolvedCollectionId = existingMatch.collectionId;
      } else {
        const project = targetProjectId
          ? this.state.projects.find((p) => p.projectId === targetProjectId)
          : undefined;
        const preferZh = this.preferChineseLocale();
        const defaultName =
          project?.name
            ? preferZh
              ? `${project.name} 知识库`
              : `${project.name} Knowledge`
            : input.defaultCollectionName?.trim() ||
              (scope === 'project'
                ? preferZh
                  ? '项目知识库'
                  : 'Project Knowledge'
                : preferZh
                  ? '全局知识库'
                  : 'Global Knowledge');
        const createdCollection = await this.createKbCollection({
          name: defaultName,
          scope,
          ...(targetProjectId ? { projectId: targetProjectId } : {}),
          defaultTier: input.accessTier
        });
        resolvedCollectionId = createdCollection.collectionId;
      }
    }

    let ingested: KnowledgeDocumentMeta;
    let refreshedCollectionDocs: KnowledgeDocumentMeta[] | undefined;

    if (this.state.connectionMode === 'live' && this.client) {
      ingested = await this.client.ingestKbDocument({
        collectionId: resolvedCollectionId,
        lineageId: input.lineageId,
        title: input.title,
        version: input.version,
        effectiveFrom: input.effectiveFrom,
        accessTier: input.accessTier,
        sourceUri: input.sourceUri,
        content: input.content,
        ...(input.changeSummary ? { changeSummary: input.changeSummary } : {})
      });
      refreshedCollectionDocs = await this.client
        .listKbDocuments({ collectionId: resolvedCollectionId })
        .catch(() => undefined);
    } else {
      ingested = {
        docId: generateClientId('doc'),
        collectionId: resolvedCollectionId,
        lineageId: input.lineageId,
        title: input.title,
        version: input.version,
        status: 'active',
        effectiveFrom: input.effectiveFrom,
        accessTier: input.accessTier,
        sourceUri: input.sourceUri,
        fileSha256: generateClientId('sha'),
        indexedAt: Date.now()
      };
    }

    const rawLines = input.content.replace(/\r\n/g, '\n').split('\n');
    const cachedExcerpt: KnowledgeDocumentExcerpt = {
      docId: ingested.docId,
      sectionId: 'full',
      sectionPath: ingested.title,
      lines: rawLines.map((content, idx) => ({ lineNumber: idx + 1, content }))
    };

    this.setState((prev) => {
      const nextDocs = refreshedCollectionDocs
        ? [
            ...prev.kbDocuments.filter((d) => d.collectionId !== resolvedCollectionId),
            ...refreshedCollectionDocs
          ]
        : [...prev.kbDocuments.filter((d) => d.docId !== ingested.docId), ingested];
      return {
        ...prev,
        kbDocuments: nextDocs,
        kbExcerpts: {
          ...prev.kbExcerpts,
          [ingested.docId]: cachedExcerpt
        },
        statusBanner: `Ingested "${ingested.title}" (${ingested.version}).`
      };
    });

    return ingested;
  }

  async ingestKbFile(input: IngestKbFileInput): Promise<KbIngestFileRpcResult> {
    let resolvedCollectionId = input.collectionId.trim();
    if (!resolvedCollectionId) {
      const scope = input.scope ?? (input.projectId ? 'project' : 'global');
      const targetProjectId = scope === 'project' ? input.projectId?.trim() || undefined : undefined;
      const existingMatch = this.state.kbCollections.find((col) =>
        scope === 'global'
          ? col.scope === 'global'
          : col.scope === 'project' && Boolean(targetProjectId) && col.projectId === targetProjectId
      );
      if (existingMatch) {
        resolvedCollectionId = existingMatch.collectionId;
      } else {
        const project = targetProjectId
          ? this.state.projects.find((p) => p.projectId === targetProjectId)
          : undefined;
        const preferZh = this.preferChineseLocale();
        const defaultName =
          project?.name
            ? preferZh
              ? `${project.name} 知识库`
              : `${project.name} Knowledge`
            : input.defaultCollectionName?.trim() ||
              (scope === 'project'
                ? preferZh
                  ? '项目知识库'
                  : 'Project Knowledge'
                : preferZh
                  ? '全局知识库'
                  : 'Global Knowledge');
        const createdCollection = await this.createKbCollection({
          name: defaultName,
          scope,
          ...(targetProjectId ? { projectId: targetProjectId } : {}),
          defaultTier: input.accessTier
        });
        resolvedCollectionId = createdCollection.collectionId;
      }
    }

    let result: KbIngestFileRpcResult;
    let refreshedCollectionDocs: KnowledgeDocumentMeta[] | undefined;

    if (this.state.connectionMode === 'live' && this.client) {
      result = await this.client.ingestKbFile({
        collectionId: resolvedCollectionId,
        ...(input.filePath ? { filePath: input.filePath } : {}),
        fileName: input.fileName,
        ...(input.contentBase64 ? { contentBase64: input.contentBase64 } : {}),
        ...(input.contentText !== undefined ? { contentText: input.contentText } : {}),
        title: input.title,
        version: input.version,
        accessTier: input.accessTier,
        effectiveFrom: input.effectiveFrom,
        lineageId: input.lineageId,
        ...(input.changeSummary ? { changeSummary: input.changeSummary } : {})
      });
      refreshedCollectionDocs = await this.client
        .listKbDocuments({ collectionId: resolvedCollectionId })
        .catch(() => undefined);
    } else {
      const demoDoc: KnowledgeDocumentMeta = {
        docId: generateClientId('doc'),
        collectionId: resolvedCollectionId,
        lineageId: input.lineageId,
        title: input.title,
        version: input.version,
        status: 'active',
        effectiveFrom: input.effectiveFrom,
        accessTier: input.accessTier,
        sourceUri: input.filePath || input.fileName,
        fileSha256: generateClientId('sha'),
        indexedAt: Date.now()
      };
      const textLen = input.contentText?.length ?? input.contentBase64?.length ?? 0;
      result = {
        status: 'ingested',
        doc: demoDoc,
        chunkCount: Math.max(1, Math.ceil(textLen / 1200)),
        sectionCount: 1,
        format: inferFormatFromFileName(input.fileName),
        extractedChars: textLen
      };
    }

    const ingested = result.doc;
    const maybeExcerpt: KnowledgeDocumentExcerpt | undefined =
      input.contentText !== undefined
        ? {
            docId: ingested.docId,
            sectionId: 'full',
            sectionPath: ingested.title,
            lines: input.contentText
              .replace(/\r\n/g, '\n')
              .split('\n')
              .map((content, idx) => ({ lineNumber: idx + 1, content }))
          }
        : undefined;

    this.setState((prev) => {
      const nextDocs = refreshedCollectionDocs
        ? [
            ...prev.kbDocuments.filter((d) => d.collectionId !== resolvedCollectionId),
            ...refreshedCollectionDocs
          ]
        : [...prev.kbDocuments.filter((d) => d.docId !== ingested.docId), ingested];
      return {
        ...prev,
        kbDocuments: nextDocs,
        ...(maybeExcerpt
          ? {
              kbExcerpts: {
                ...prev.kbExcerpts,
                [ingested.docId]: maybeExcerpt
              }
            }
          : {}),
        statusBanner: `Ingested "${ingested.title}" (${ingested.version}).`
      };
    });

    return result;
  }

  async refreshKbEmbeddingConfig(): Promise<KbGetEmbeddingConfigRpcResult> {
    if (this.state.connectionMode === 'live' && this.client) {
      const raw = await this.client.getKbEmbeddingConfig();
      const res =
        raw && typeof raw === 'object' && raw.config && raw.status
          ? raw
          : defaultKbEmbeddingResult();
      this.setState((prev) => ({
        ...prev,
        kbEmbeddingConfig: res.config,
        kbEmbeddingStatus: res.status
      }));
      return res;
    }
    return {
      config: this.state.kbEmbeddingConfig,
      status: this.state.kbEmbeddingStatus
    };
  }

  async updateKbEmbeddingConfig(
    params: KbUpdateEmbeddingConfigRpcParams
  ): Promise<KbUpdateEmbeddingConfigRpcResult> {
    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.updateKbEmbeddingConfig(params);
      this.setState((prev) => ({
        ...prev,
        kbEmbeddingConfig: res.config,
        kbEmbeddingStatus: res.status,
        statusBanner: `Updated knowledge embedding engine (${res.status.activeMode}).`
      }));
      return res;
    }

    const nextConfig: EmbeddingProviderConfig = {
      mode: params.mode,
      ...(params.baseUrl ? { baseUrl: params.baseUrl } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.credentialProviderId
        ? { credentialProviderId: params.credentialProviderId }
        : {}),
      ...(typeof params.dimensions === 'number' && params.dimensions > 0
        ? { dimensions: params.dimensions }
        : {})
    };
    const activeMode: KbEmbeddingActiveStatus['activeMode'] =
      params.mode === 'openai-compat'
        ? 'openai-compat'
        : params.mode === 'gemini'
          ? 'gemini'
          : 'hash';
    const nextStatus: KbEmbeddingActiveStatus = {
      activeMode,
      modelId:
        nextConfig.model ??
        (activeMode === 'openai-compat'
          ? 'text-embedding-3-small'
          : activeMode === 'gemini'
            ? 'text-embedding-004'
            : 'local-hash-256'),
      dimensions:
        nextConfig.dimensions ??
        (activeMode === 'openai-compat' ? 1536 : activeMode === 'gemini' ? 768 : 256),
      configured: activeMode !== 'hash',
      ...(nextConfig.baseUrl ? { baseUrl: nextConfig.baseUrl } : {}),
      ...(nextConfig.credentialProviderId
        ? { credentialProviderId: nextConfig.credentialProviderId }
        : {})
    };
    this.setState((prev) => ({
      ...prev,
      kbEmbeddingConfig: nextConfig,
      kbEmbeddingStatus: nextStatus,
      statusBanner: `Updated knowledge embedding engine (${nextStatus.activeMode}).`
    }));
    return { config: nextConfig, status: nextStatus };
  }

  async deleteKbDocument(docId: string): Promise<void> {
    const cleanDocId = docId.trim();
    if (!cleanDocId) {
      return;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.deleteKbDocument({ docId: cleanDocId });
    }
    this.setState((prev) => ({
      ...prev,
      kbDocuments: prev.kbDocuments.filter((d) => d.docId !== cleanDocId),
      kbExcerpts: omitRecordKey(prev.kbExcerpts, cleanDocId),
      statusBanner: 'Deleted knowledge document.'
    }));
  }

  async loadCitationExcerpt(
    docId: string,
    startLine: number,
    endLine: number
  ): Promise<KnowledgeDocumentExcerpt | undefined> {
    const cached = this.state.kbExcerpts[docId];
    if (cached && cached.lines.length > 0) {
      return cached;
    }
    if (this.state.connectionMode !== 'live' || !this.client) {
      return undefined;
    }

    const client = this.client;
    const doc = this.state.kbDocuments.find((d) => d.docId === docId);
    const projectId = this.state.activeProjectId || GENERAL_PROJECT_ID;

    const searchHits = await client
      .searchKb({
        projectId,
        query: doc?.title?.trim() || docId,
        ...(doc?.lineageId ? { lineageId: doc.lineageId } : {}),
        topK: 12
      })
      .catch(() => []);

    const docHits = searchHits.filter((hit) => hit.citation.docId === docId);
    const overlappingHit =
      docHits.find(
        (hit) => hit.citation.startLine <= endLine && hit.citation.endLine >= startLine
      ) ?? docHits[0];

    const candidateSectionIds = Array.from(
      new Set(
        [overlappingHit?.citation.sectionId, 'sec_0', 'sec_1', 'section-0', 'section-1', 'root'].filter(
          (id): id is string => Boolean(id && id.trim().length > 0)
        )
      )
    );

    let excerpt: KnowledgeDocumentExcerpt | undefined;
    for (const sectionId of candidateSectionIds) {
      const section = await client
        .readKbSection({ docId, sectionId, projectId })
        .catch(() => null);
      if (section && section.content) {
        const rawLines = section.content.replace(/\r\n/g, '\n').split('\n');
        const maybeStartLine = (section as { startLine?: number }).startLine;
        const firstLineNumber =
          typeof maybeStartLine === 'number' && maybeStartLine >= 1
            ? maybeStartLine
            : Math.max(1, startLine);
        excerpt = {
          docId: section.docId,
          sectionId: section.sectionId,
          sectionPath: section.sectionPath || doc?.title || docId,
          lines: rawLines.map((content, idx) => ({
            lineNumber: firstLineNumber + idx,
            content
          }))
        };
        break;
      }
    }

    if (!excerpt && overlappingHit && overlappingHit.content) {
      const rawLines = overlappingHit.content.replace(/\r\n/g, '\n').split('\n');
      const firstLineNumber = Math.max(1, overlappingHit.citation.startLine || startLine);
      excerpt = {
        docId,
        sectionId: overlappingHit.citation.sectionId,
        sectionPath: overlappingHit.citation.sectionPath || doc?.title || docId,
        lines: rawLines.map((content, idx) => ({
          lineNumber: firstLineNumber + idx,
          content
        }))
      };
    }

    if (excerpt) {
      const resolvedExcerpt = excerpt;
      this.setState((prev) => ({
        ...prev,
        kbExcerpts: {
          ...prev.kbExcerpts,
          [docId]: resolvedExcerpt
        }
      }));
    }

    return excerpt;
  }

  private async refreshProjectKnowledge(projectId: string): Promise<void> {
    const client = this.client;
    if (!client || this.state.connectionMode !== 'live') {
      return;
    }
    try {
      const [globalCols, projectCols] = await Promise.all([
        client.listKbCollections({ scope: 'global' }).catch(() => []),
        client.listKbCollections({ projectId }).catch(() => [])
      ]);
      const incomingColsMap = new Map<string, KnowledgeCollection>();
      for (const col of [...globalCols, ...projectCols]) {
        incomingColsMap.set(col.collectionId, col);
      }
      const incomingCols = Array.from(incomingColsMap.values());
      const docLists = await Promise.all(
        incomingCols.map((c) =>
          client.listKbDocuments({ collectionId: c.collectionId }).catch(() => [])
        )
      );
      const incomingDocs = docLists.flat();

      this.setState((prev) => {
        const preservedOtherCols = prev.kbCollections.filter(
          (c) => c.scope === 'project' && c.projectId !== projectId
        );
        const mergedColsMap = new Map<string, KnowledgeCollection>();
        for (const col of [...preservedOtherCols, ...incomingCols]) {
          mergedColsMap.set(col.collectionId, col);
        }
        const refreshedColIds = new Set(incomingCols.map((c) => c.collectionId));
        const preservedOtherDocs = prev.kbDocuments.filter(
          (d) => !refreshedColIds.has(d.collectionId)
        );
        const mergedDocsMap = new Map<string, KnowledgeDocumentMeta>();
        for (const doc of [...preservedOtherDocs, ...incomingDocs]) {
          mergedDocsMap.set(doc.docId, doc);
        }
        return {
          ...prev,
          kbCollections: Array.from(mergedColsMap.values()),
          kbDocuments: Array.from(mergedDocsMap.values())
        };
      });
    } catch {
      // Non-fatal background sync.
    }
  }

  async clearProviderCredential(provider: ProviderFamily, providerId?: string): Promise<void> {
    const cleanProviderId = providerId?.trim().toLowerCase() || undefined;

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.clearProviderCredential({
        provider,
        ...(cleanProviderId ? { providerId: cleanProviderId } : {})
      });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Cleared ${cleanProviderId ?? provider} credential from local vault.`
      }));
      return;
    }

    this.setState((prev) => {
      const legacyFamilyCred = prev.providerCredentials.find((c) => c.provider === provider);
      const inferredLegacyAccount =
        legacyFamilyCred?.configured
          ? inferProviderAccountId({
              provider: legacyFamilyCred.provider,
              providerId: legacyFamilyCred.providerId,
              baseUrl: legacyFamilyCred.baseUrl
            })
          : undefined;

      const targetAccountId =
        cleanProviderId ??
        (provider !== 'openai-compat' ? provider : inferredLegacyAccount);

      const shouldClearFamily =
        !cleanProviderId ||
        provider !== 'openai-compat' ||
        inferredLegacyAccount === cleanProviderId;

      const nextCreds = shouldClearFamily
        ? prev.providerCredentials.map((c) =>
            c.provider === provider ? { provider, configured: false, source: 'none' as const } : c
          )
        : prev.providerCredentials;

      const nextAccounts = targetAccountId
        ? prev.providerAccounts.map((a) =>
            a.providerId === targetAccountId
              ? { provider, providerId: targetAccountId, configured: false, source: 'none' as const }
              : a
          )
        : prev.providerAccounts;

      return {
        ...prev,
        providerCredentials: nextCreds,
        providerAccounts: nextAccounts,
        statusBanner: `Cleared ${cleanProviderId ?? provider} credential in demo state.`
      };
    });
  }

  async refreshRuntimeSettings(): Promise<void> {
    if (this.state.connectionMode !== 'live' || !this.client) {
      return;
    }
    const client = this.client;
    const [
      credRes,
      bridgeRes,
      acpRes,
      cloudRes,
      modelRes,
      configuredRes,
      permissionRes,
      generalPrefsRes,
      mcpServersRes
    ] = await Promise.all([
      client.listProviderCredentials().catch(() => undefined),
      client.listBridgeStatus().catch(() => undefined),
      client.listAcpAgents().catch(() => undefined),
      client.getCloudStatus().catch(() => undefined),
      client.listModelProfiles().catch(() => undefined),
      client.listConfiguredModels().catch(() => undefined),
      client.getPermissionPolicy().catch(() => undefined),
      client.getGeneralPreferences().catch(() => undefined),
      client.listMcpServers().catch(() => undefined)
    ]);

    this.setState((prev) => {
      const providerCredentials = credRes?.credentials ?? prev.providerCredentials;
      const providerAccounts = credRes
        ? credRes.accounts && credRes.accounts.length > 0
          ? credRes.accounts
          : deriveAccountsFromFamilyCredentials(providerCredentials)
        : prev.providerAccounts;
      const vaultState: ProviderVaultState = credRes
        ? (credRes.vaultState ??
          providerAccounts.find((a) => a.vaultState)?.vaultState ??
          providerCredentials.find((c) => c.vaultState)?.vaultState ??
          'ready')
        : prev.vaultState;
      const vaultError = credRes ? credRes.vaultError : prev.vaultError;
      return {
        ...prev,
        providerCredentials,
        providerAccounts,
        vaultState,
        vaultError,
        bridgeStatuses:
          bridgeRes && bridgeRes.bridges.length > 0 ? bridgeRes.bridges : prev.bridgeStatuses,
        acpAgents:
          Array.isArray(acpRes?.agents) && acpRes.agents.length > 0
            ? acpRes.agents
            : prev.acpAgents,
        cloudStatus:
          cloudRes?.status && typeof cloudRes.status === 'object'
            ? {
                ...defaultCloudConnectionStatus(),
                ...cloudRes.status,
                devices: Array.isArray(cloudRes.status.devices) ? cloudRes.status.devices : [],
                availableOAuthProviders: Array.isArray(cloudRes.status.availableOAuthProviders)
                  ? cloudRes.status.availableOAuthProviders
                  : defaultCloudConnectionStatus().availableOAuthProviders
              }
            : prev.cloudStatus,
        models: modelRes && modelRes.models.length > 0 ? modelRes.models : prev.models,
        configuredModels: configuredRes?.models ?? prev.configuredModels,
        permissionPolicy: permissionRes
          ? clonePermissionPolicy(permissionRes.policy)
          : prev.permissionPolicy,
        generalPreferences: generalPrefsRes
          ? cloneGeneralPreferences(generalPrefsRes.preferences)
          : prev.generalPreferences,
        mcpServers: mcpServersRes ? mcpServersRes.servers : prev.mcpServers,
        mcpStatuses: mcpServersRes ? mcpServersRes.statuses : prev.mcpStatuses
      };
    });
  }

  applyEnvelope(envelope: EventEnvelope): void {
    this.ingestEnvelope(envelope);
  }

  ingestEnvelope(envelope: EventEnvelope): void {
    const prevLastSeenSeq = Math.max(
      this.state.lastSeenSeqByProject[envelope.projectId] ?? 0,
      this.latestSeqByProject.get(envelope.projectId) ?? 0
    );
    const nextProjectSeq = Math.max(prevLastSeenSeq, envelope.seq);
    this.latestSeqByProject.set(envelope.projectId, nextProjectSeq);

    // Anti-lag high-concurrency streaming: buffer `message.delta` tokens without firing a
    // synchronous per-token React state notification; `applyStreamBatches` commits both deltas
    // and `lastSeenSeqByProject` atomically on the coalesced flush window.
    if (this.batcher.pushEnvelope(envelope)) {
      return;
    }

    this.setState((prev) => {
      const currentSeq = prev.lastSeenSeqByProject[envelope.projectId] ?? 0;
      if (currentSeq >= nextProjectSeq) {
        return prev;
      }
      return {
        ...prev,
        lastSeenSeqByProject: {
          ...prev.lastSeenSeqByProject,
          [envelope.projectId]: nextProjectSeq
        }
      };
    });

    const { payload } = envelope;

    switch (payload.type) {
      case 'run.started': {
        this.runStartedAtByRunId.set(envelope.runId, envelope.timestamp);
        this.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WORKING' } : a
          ),
          agentActivityById: {
            ...prev.agentActivityById,
            [envelope.agentId]: prev.agentActivityById[envelope.agentId] ?? {
              phase: 'connecting',
              startedAt: envelope.timestamp
            }
          }
        }));
        break;
      }
      case 'message.user': {
        this.promptByRunId.set(envelope.runId, payload.text);
        const incomingAttachments = cloneAttachments(payload.attachments);
        const incomingFileAttachments = cloneFileAttachments(payload.fileAttachments);
        this.setState((prev) => {
          const byIdIdx = prev.messages.findIndex((m) => m.id === payload.messageId);
          if (byIdIdx !== -1) {
            const existing = prev.messages[byIdIdx];
            if (!existing) {
              return prev;
            }
            const nextMessages = [...prev.messages];
            nextMessages[byIdIdx] = {
              ...existing,
              runId: envelope.runId,
              turn: payload.turn,
              ...(incomingAttachments ? { attachments: incomingAttachments } : {}),
              ...(incomingFileAttachments ? { fileAttachments: incomingFileAttachments } : {})
            };
            return { ...prev, messages: nextMessages };
          }

          // Reconcile optimistic user bubble from the same run if IDs differed.
          const sameRunIdx = prev.messages.findIndex(
            (m) =>
              m.role === 'user' &&
              m.agentId === envelope.agentId &&
              m.runId === envelope.runId &&
              m.text === payload.text
          );
          if (sameRunIdx !== -1) {
            const existing = prev.messages[sameRunIdx];
            if (!existing) {
              return prev;
            }
            const nextMessages = [...prev.messages];
            nextMessages[sameRunIdx] = {
              ...existing,
              id: payload.messageId,
              turn: payload.turn,
              ...(incomingAttachments ? { attachments: incomingAttachments } : {}),
              ...(incomingFileAttachments ? { fileAttachments: incomingFileAttachments } : {})
            };
            return { ...prev, messages: nextMessages };
          }

          const userMsg: ChatTurnMessage = {
            id: payload.messageId,
            projectId: envelope.projectId,
            agentId: envelope.agentId,
            runId: envelope.runId,
            role: 'user',
            kind: 'chat',
            turn: payload.turn,
            text: payload.text,
            ...(incomingAttachments ? { attachments: incomingAttachments } : {}),
            ...(incomingFileAttachments ? { fileAttachments: incomingFileAttachments } : {}),
            createdAt: envelope.timestamp
          };
          return {
            ...prev,
            messages: [...prev.messages, userMsg]
          };
        });
        break;
      }
      case 'run.paused': {
        this.batcher.flushNow();
        this.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId
              ? {
                  ...a,
                  lifecycleState:
                    payload.reason === 'approval_pending' ? 'AWAITING_APPROVAL' : 'PAUSED'
                }
              : a
          ),
          agentActivityById: omitRecordKey(prev.agentActivityById, envelope.agentId)
        }));
        break;
      }
      case 'run.finished': {
        this.batcher.flushNow();
        const trackedPrompt = this.promptByRunId.get(envelope.runId);
        this.promptByRunId.delete(envelope.runId);
        const runStartedAt = this.runStartedAtByRunId.get(envelope.runId);
        this.runStartedAtByRunId.delete(envelope.runId);
        const runDurationMs =
          runStartedAt !== undefined ? Math.max(0, envelope.timestamp - runStartedAt) : 0;

        let shouldRefreshAuth = false;
        this.setState((prev) => {
          const updatedMessages = prev.messages.map((m) =>
            m.agentId === envelope.agentId &&
            (m.streaming ||
              (m.runId === envelope.runId && m.toolSteps?.some((s) => s.status === 'running')))
              ? {
                  ...m,
                  streaming: false,
                  ...(m.toolSteps
                    ? {
                        toolSteps: m.toolSteps.map((step) =>
                          step.status === 'running'
                            ? {
                                ...step,
                                status: 'failed' as const,
                                ok: false,
                                finishedAt: envelope.timestamp
                              }
                            : step
                        )
                      }
                    : {})
                }
              : m
          );
          const agentMsgs = updatedMessages.filter(
            (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
          );
          const lastMsg = agentMsgs[agentMsgs.length - 1];
          const currentTurn = lastMsg?.turn ?? 1;

          let nextMessages = updatedMessages;
          let nextBanner = prev.statusBanner;

          if (payload.status === 'failed') {
            const detail =
              payload.error?.trim() || 'Model request failed with an unknown error.';
            const classified = classifyRunError(detail);
            if (classified.errorCode === 'auth_rejected') {
              shouldRefreshAuth = true;
            }
            const failedPrompt =
              trackedPrompt ??
              [...agentMsgs]
                .reverse()
                .find((m) => m.role === 'user' && m.runId === envelope.runId)?.text ??
              [...agentMsgs].reverse().find((m) => m.role === 'user')?.text;
            const errId = `run-err-${envelope.runId}-${envelope.seq}`;
            if (!updatedMessages.some((m) => m.id === errId)) {
              nextMessages = [
                ...updatedMessages,
                {
                  id: errId,
                  projectId: envelope.projectId,
                  agentId: envelope.agentId,
                  runId: envelope.runId,
                  role: 'system',
                  kind: 'error',
                  turn: currentTurn,
                  text: detail,
                  errorDetail: detail,
                  isCredentialError: classified.isCredentialError,
                  errorCode: classified.errorCode,
                  ...(failedPrompt !== undefined ? { failedPrompt } : {}),
                  createdAt: envelope.timestamp
                }
              ];
            }
            nextBanner = detail;
          } else if (payload.status === 'aborted') {
            const runAssistantMsg = [...agentMsgs]
              .reverse()
              .find((m) => m.role === 'assistant' && m.runId === envelope.runId);
            const hasAssistantOutput = Boolean(
              runAssistantMsg &&
                (runAssistantMsg.text.trim().length > 0 ||
                  Boolean(runAssistantMsg.thinking?.trim()))
            );
            const abortId = `run-abort-${envelope.runId}-${envelope.seq}`;
            if (!hasAssistantOutput && !updatedMessages.some((m) => m.id === abortId)) {
              nextMessages = [
                ...updatedMessages,
                {
                  id: abortId,
                  projectId: envelope.projectId,
                  agentId: envelope.agentId,
                  runId: envelope.runId,
                  role: 'system',
                  kind: 'aborted',
                  turn: currentTurn,
                  text: 'Generation stopped.',
                  createdAt: envelope.timestamp
                }
              ];
            }
          }

          const pendingForAgent = prev.pendingChoicesByAgent[envelope.agentId] ?? [];
          const remainingChoices = pendingForAgent.filter((c) => c.runId !== envelope.runId);
          const nextResolvedChoices = { ...prev.resolvedChoicesByCallId };
          for (const dangling of pendingForAgent) {
            const scopedKey = resolveInteractionScopedKey(dangling);
            if (dangling.runId === envelope.runId && !nextResolvedChoices[scopedKey]) {
              nextResolvedChoices[scopedKey] = {
                callId: dangling.callId,
                scopedKey,
                runId: dangling.runId,
                projectId: dangling.projectId,
                agentId: dangling.agentId,
                question: dangling.question,
                options: dangling.options,
                selectedOptionIds: [],
                selectedLabels: [],
                cancelled: true,
                resolvedAt: envelope.timestamp
              };
            }
          }
          const nextPendingChoicesByAgent =
            remainingChoices.length > 0
              ? { ...prev.pendingChoicesByAgent, [envelope.agentId]: remainingChoices }
              : omitRecordKey(prev.pendingChoicesByAgent, envelope.agentId);

          const isStaleHistorical = this.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
          const isUnfocusedAgent =
            prev.activeAgentId !== envelope.agentId ||
            prev.newChatDraft !== null ||
            prev.activeMainView !== 'chat';
          const nextUnreadAgentIds =
            !isStaleHistorical &&
            isUnfocusedAgent &&
            (payload.status === 'completed' || payload.status === 'failed') &&
            !prev.unreadAgentIds.includes(envelope.agentId)
              ? [...prev.unreadAgentIds, envelope.agentId]
              : prev.unreadAgentIds;

          return {
            ...prev,
            agents: prev.agents.map((a) =>
              a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WAITING' } : a
            ),
            unreadAgentIds: nextUnreadAgentIds,
            approvals: prev.approvals.map((a) =>
              a.agentId === envelope.agentId &&
              a.runId === envelope.runId &&
              a.status === 'pending'
                ? { ...a, status: 'rejected', feedback: 'Run ended.' }
                : a
            ),
            pendingChoicesByAgent: nextPendingChoicesByAgent,
            resolvedChoicesByCallId: nextResolvedChoices,
            agentActivityById: omitRecordKey(prev.agentActivityById, envelope.agentId),
            messages: nextMessages,
            statusBanner: nextBanner
          };
        });

        if (shouldRefreshAuth) {
          void this.refreshRuntimeSettings();
        }
        if (envelope.projectId !== GENERAL_PROJECT_ID) {
          void this.refreshWorkspaceDiff(envelope.agentId);
        }
        if (
          !this.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq) &&
          runDurationMs > LONG_RUN_NOTIFICATION_THRESHOLD_MS &&
          (payload.status === 'completed' || payload.status === 'failed')
        ) {
          const agent = this.state.agents.find((a) => a.agentId === envelope.agentId);
          const agentName = agent?.displayName ?? 'Fugue';
          this.notifyInBackground(
            payload.status === 'failed'
              ? `${agentName} · Run failed`
              : `${agentName} · Response ready`,
            payload.status === 'failed'
              ? payload.error?.trim().slice(0, 140) || 'Model request failed.'
              : 'Your task finished running in the background.'
          );
        }
        break;
      }
      case 'turn.llm_request': {
        const agent = this.state.agents.find((a) => a.agentId === envelope.agentId);
        const model = this.state.models.find((m) => m.id === (payload.modelId ?? agent?.modelId));
        const effectiveContextLimit =
          payload.effectiveContextLimit ?? model?.effectiveContextLimit ?? 180_000;
        const triggerThreshold =
          payload.triggerThreshold ??
          (model ? computeTriggerThreshold(model) : Math.max(1, effectiveContextLimit - 16_384));

        const telemetry: InspectorTurnTelemetry = {
          id: `${envelope.runId}-turn-${payload.turn}`,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          runId: envelope.runId,
          turn: payload.turn,
          modelId: payload.modelId ?? agent?.modelId ?? 'unknown',
          estimatedInputTokens: payload.estimatedInputTokens,
          calibrationFactor: payload.calibrationFactor,
          effectiveContextLimit,
          triggerThreshold,
          cacheBreakpoints: payload.cacheBreakpoints,
          requestSnapshot: payload.requestSnapshot,
          ...(payload.projection !== undefined ? { projection: payload.projection } : {}),
          timestamp: envelope.timestamp
        };

        this.setState((prev) => ({
          ...prev,
          inspectorTurns: [
            ...prev.inspectorTurns.filter((t) => t.id !== telemetry.id),
            telemetry
          ],
          selectedInspectorTurnId:
            prev.activeAgentId === envelope.agentId ? telemetry.id : prev.selectedInspectorTurnId
        }));
        break;
      }
      case 'turn.llm_response': {
        this.setState((prev) => {
          const turns = [...prev.inspectorTurns];
          for (let i = turns.length - 1; i >= 0; i -= 1) {
            const candidate = turns[i];
            if (
              candidate &&
              candidate.projectId === envelope.projectId &&
              candidate.agentId === envelope.agentId &&
              candidate.turn === payload.turn &&
              (candidate.runId === undefined || candidate.runId === envelope.runId)
            ) {
              turns[i] = {
                ...candidate,
                usage: payload.usage,
                stopReason: payload.stopReason,
                ttftMs: payload.ttftMs,
                totalLatencyMs: payload.totalLatencyMs
              };
              break;
            }
          }
          return { ...prev, inspectorTurns: turns };
        });
        break;
      }
      case 'tool.approval_required': {
        this.batcher.flushNow();
        const scopedKey = buildInteractionScopedKey(
          envelope.projectId,
          envelope.agentId,
          envelope.runId,
          payload.callId
        );
        const approval: PendingToolApproval = {
          callId: payload.callId,
          scopedKey,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          runId: envelope.runId,
          toolName: payload.toolName,
          args: payload.args,
          requestedAt: envelope.timestamp,
          status: 'pending'
        };
        const isStaleHistorical = this.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
        this.setState((prev) => {
          const isUnfocused =
            prev.activeAgentId !== envelope.agentId ||
            prev.newChatDraft !== null ||
            prev.activeMainView !== 'chat';
          return {
            ...prev,
            agents: prev.agents.map((a) =>
              a.agentId === envelope.agentId ? { ...a, lifecycleState: 'AWAITING_APPROVAL' } : a
            ),
            unreadAgentIds:
              !isStaleHistorical && isUnfocused && !prev.unreadAgentIds.includes(envelope.agentId)
                ? [...prev.unreadAgentIds, envelope.agentId]
                : prev.unreadAgentIds,
            approvals: [
              ...prev.approvals.filter((a) => resolveInteractionScopedKey(a) !== scopedKey),
              approval
            ]
          };
        });
        if (!isStaleHistorical) {
          const agent = this.state.agents.find((a) => a.agentId === envelope.agentId);
          this.notifyInBackground(
            `${agent?.displayName ?? 'Fugue'} · Approval required`,
            `Tool "${payload.toolName}" is waiting for your confirmation.`
          );
        }
        break;
      }
      case 'tool.approval_resolved': {
        const scopedKey = buildInteractionScopedKey(
          envelope.projectId,
          envelope.agentId,
          envelope.runId,
          payload.callId
        );
        this.setState((prev) => ({
          ...prev,
          approvals: prev.approvals.map((a) =>
            resolveInteractionScopedKey(a) === scopedKey
              ? {
                  ...a,
                  status: payload.approved ? 'approved' : 'rejected',
                  ...(payload.feedback !== undefined ? { feedback: payload.feedback } : {})
                }
              : a
          ),
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId && a.lifecycleState === 'AWAITING_APPROVAL'
              ? { ...a, lifecycleState: 'WORKING' }
              : a
          )
        }));
        break;
      }
      case 'tool.started': {
        this.batcher.flushNow();
        const newStep: PersistedToolStep = {
          callId: payload.callId,
          toolName: payload.toolName,
          args: { ...payload.args },
          status: 'running',
          startedAt: envelope.timestamp
        };
        this.setState((prev) => {
          const nextMessages = [...prev.messages];
          // Strict monotonic tail check: never scan backwards past an intervening user
          // steering message or attach new tool steps above already-emitted visible text.
          let lastAgentMsgIdx = -1;
          for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
            const candidate = nextMessages[i];
            if (
              candidate &&
              candidate.projectId === envelope.projectId &&
              candidate.agentId === envelope.agentId
            ) {
              lastAgentMsgIdx = i;
              break;
            }
          }

          const tail = lastAgentMsgIdx !== -1 ? nextMessages[lastAgentMsgIdx] : undefined;
          const canAttachToTail = Boolean(
            tail &&
              isAssistantChatBubble(tail) &&
              tail.runId === envelope.runId &&
              (tail.text.trim().length === 0 ||
                Boolean(tail.toolSteps?.some((s) => s.callId === newStep.callId)))
          );

          if (canAttachToTail && tail) {
            const existingSteps = tail.toolSteps ?? [];
            const hasStep = existingSteps.some((s) => s.callId === newStep.callId);
            const nextSteps = hasStep
              ? existingSteps.map((s) => (s.callId === newStep.callId ? newStep : s))
              : [...existingSteps, newStep];
            nextMessages[lastAgentMsgIdx] = {
              ...tail,
              toolSteps: nextSteps,
              streaming: true
            };
          } else {
            if (tail && tail.role === 'assistant' && tail.streaming) {
              nextMessages[lastAgentMsgIdx] = { ...tail, streaming: false };
            }
            const activeAgent = prev.agents.find((a) => a.agentId === envelope.agentId);
            const maxAgentTurn = prev.messages
              .filter(
                (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
              )
              .reduce((max, item) => Math.max(max, item.turn), 0);
            const nextTurn =
              tail && tail.role === 'assistant' && tail.runId === envelope.runId && tail.text.trim().length > 0
                ? Math.max(maxAgentTurn, tail.turn) + 1
                : maxAgentTurn || 1;
            nextMessages.push({
              id: `stream-${envelope.agentId}-${envelope.runId}-${nextTurn}-tools-${payload.callId}`,
              projectId: envelope.projectId,
              agentId: envelope.agentId,
              runId: envelope.runId,
              ...(activeAgent?.modelId ? { modelId: activeAgent.modelId } : {}),
              role: 'assistant',
              kind: 'chat',
              turn: nextTurn,
              text: '',
              toolSteps: [newStep],
              streaming: true,
              createdAt: envelope.timestamp
            });
          }

          const startedScopedKey = buildInteractionScopedKey(
            envelope.projectId,
            envelope.agentId,
            envelope.runId,
            payload.callId
          );
          return {
            ...prev,
            messages: nextMessages,
            approvals: prev.approvals.map((a) =>
              resolveInteractionScopedKey(a) === startedScopedKey && a.status === 'pending'
                ? { ...a, status: 'approved' }
                : a
            ),
            agents: prev.agents.map((a) =>
              a.agentId === envelope.agentId && a.lifecycleState === 'AWAITING_APPROVAL'
                ? { ...a, lifecycleState: 'WORKING' }
                : a
            ),
            agentActivityById: {
              ...prev.agentActivityById,
              [envelope.agentId]: {
                phase: 'tool',
                toolName: payload.toolName,
                startedAt: prev.agentActivityById[envelope.agentId]?.startedAt ?? envelope.timestamp
              }
            }
          };
        });
        break;
      }
      case 'tool.finished': {
        this.batcher.flushNow();
        const finishedScopedKey = buildInteractionScopedKey(
          envelope.projectId,
          envelope.agentId,
          envelope.runId,
          payload.callId
        );
        this.setState((prev) => {
          const nextMessages = prev.messages.map((m) => {
            if (
              m.agentId !== envelope.agentId ||
              (m.runId !== undefined && m.runId !== envelope.runId) ||
              !m.toolSteps ||
              !m.toolSteps.some((s) => s.callId === payload.callId)
            ) {
              return m;
            }
            return {
              ...m,
              toolSteps: m.toolSteps.map((s) =>
                s.callId === payload.callId
                  ? {
                      ...s,
                      status: payload.ok ? ('completed' as const) : ('failed' as const),
                      ok: payload.ok,
                      outputPreview: payload.outputPreview,
                      ...(payload.diffPreview !== undefined
                        ? { diffPreview: payload.diffPreview }
                        : {}),
                      ...(payload.filePath !== undefined ? { filePath: payload.filePath } : {}),
                      durationMs: payload.durationMs,
                      finishedAt: envelope.timestamp
                    }
                  : s
              )
            };
          });

          return {
            ...prev,
            messages: nextMessages,
            approvals: prev.approvals.map((a) =>
              resolveInteractionScopedKey(a) === finishedScopedKey && a.status === 'pending'
                ? { ...a, status: !payload.ok ? 'rejected' : 'approved' }
                : a
            ),
            agentActivityById: {
              ...prev.agentActivityById,
              [envelope.agentId]: {
                phase: 'responding',
                startedAt: prev.agentActivityById[envelope.agentId]?.startedAt ?? envelope.timestamp
              }
            }
          };
        });
        if (payload.diffPreview && payload.filePath) {
          const agent = this.state.agents.find((a) => a.agentId === envelope.agentId);
          const lines = payload.diffPreview.split('\n');
          const additions = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
          const deletions = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
          const diffCard: MultiAgentDiffCard = {
            id: `diff-${payload.callId}`,
            projectId: envelope.projectId,
            agentId: envelope.agentId,
            agentLabel: agent?.displayName ?? envelope.agentId,
            branchName: agent?.worktreeBranch,
            filePath: payload.filePath,
            toolName: payload.toolName,
            summary: payload.outputPreview.slice(0, 140),
            diffPreview: payload.diffPreview,
            additions,
            deletions,
            timestamp: envelope.timestamp
          };
          this.setState((prev) => ({
            ...prev,
            diffs: coalesceAgentDiffCards(prev.diffs, diffCard)
          }));
        }
        if (
          envelope.projectId !== GENERAL_PROJECT_ID &&
          payload.ok &&
          (Boolean(payload.filePath) ||
            Boolean(payload.diffPreview) ||
            payload.toolName === 'write_file' ||
            payload.toolName === 'edit_file' ||
            payload.toolName === 'run_shell')
        ) {
          void this.refreshWorkspaceDiff(envelope.agentId);
        }
        break;
      }
      case 'context.compacted': {
        const record: InspectorCompactionRecord = {
          id: `cmp-${envelope.runId}-${envelope.seq}`,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          beforeTokens: payload.beforeTokens,
          afterTokens: payload.afterTokens,
          previousStateCard: payload.previousStateCard,
          stateCard: payload.stateCard,
          timestamp: envelope.timestamp
        };
        this.setState((prev) => ({
          ...prev,
          compactions: [record, ...prev.compactions.filter((c) => c.id !== record.id)]
        }));
        break;
      }
      case 'collab.board_posted': {
        this.setState((prev) => ({
          ...prev,
          boardMessages: [
            ...prev.boardMessages.filter(
              (m) =>
                !(m.groupId === payload.message.groupId && m.msgSeq === payload.message.msgSeq)
            ),
            payload.message
          ].sort((a, b) => a.msgSeq - b.msgSeq)
        }));
        break;
      }
      case 'collab.task_updated': {
        this.setState((prev) => ({
          ...prev,
          tasks: [
            ...prev.tasks.filter((t) => t.taskId !== payload.task.taskId),
            payload.task
          ]
        }));
        break;
      }
      case 'bridge.fallback': {
        this.batcher.flushNow();
        const agentMessages = this.state.messages.filter(
          (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
        );
        const currentTurn = agentMessages[agentMessages.length - 1]?.turn ?? 1;
        const noticeMsg: ChatTurnMessage = {
          id: `fallback-${envelope.runId}-${envelope.seq}`,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          runId: envelope.runId,
          role: 'system',
          kind: 'bridge_fallback',
          turn: currentTurn,
          text: `Automatic fallback from ${payload.fromEngine} to native model ${payload.toModelId} (${payload.reason}): ${payload.detail}`,
          fallbackNotice: {
            fromEngine: payload.fromEngine,
            toModelId: payload.toModelId,
            reason: payload.reason,
            detail: payload.detail
          },
          createdAt: envelope.timestamp
        };

        this.setState((prev) => ({
          ...prev,
          messages: prev.messages.some((m) => m.id === noticeMsg.id)
            ? prev.messages
            : [...prev.messages, noticeMsg],
          bridgeStatuses: prev.bridgeStatuses.map((b) =>
            b.engineType === payload.fromEngine
              ? {
                  ...b,
                  quotaExhausted:
                    payload.reason === 'quota_exhausted' ? true : b.quotaExhausted,
                  detail: payload.detail
                }
              : b
          ),
          acpAgents: prev.acpAgents.map((a) =>
            a.engineType === payload.fromEngine
              ? {
                  ...a,
                  quotaExhausted:
                    payload.reason === 'quota_exhausted' ? true : a.quotaExhausted,
                  detail: payload.detail
                }
              : a
          ),
          statusBanner: `Bridge fallback (${payload.fromEngine} → ${payload.toModelId}, ${payload.reason}): ${payload.detail}`
        }));
        break;
      }
      case 'interaction.choice_requested': {
        this.batcher.flushNow();
        const scopedKey = buildInteractionScopedKey(
          envelope.projectId,
          envelope.agentId,
          envelope.runId,
          payload.callId
        );
        const choice: PendingUserChoice = {
          callId: payload.callId,
          scopedKey,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          runId: envelope.runId,
          question: payload.question,
          options: payload.options.map((opt) => ({ ...opt })),
          allowMultiple: payload.allowMultiple === true,
          allowCustomInput: payload.allowCustomInput !== false,
          requestedAt: envelope.timestamp
        };
        const isStaleHistoricalChoice = this.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
        this.setState((prev) => {
          if (prev.resolvedChoicesByCallId[scopedKey]) {
            return prev;
          }
          const existing = prev.pendingChoicesByAgent[envelope.agentId] ?? [];
          const nextList = [
            ...existing.filter((item) => resolveInteractionScopedKey(item) !== scopedKey),
            choice
          ];
          const isUnfocused =
            prev.activeAgentId !== envelope.agentId ||
            prev.newChatDraft !== null ||
            prev.activeMainView !== 'chat';
          return {
            ...prev,
            unreadAgentIds:
              !isStaleHistoricalChoice &&
              isUnfocused &&
              !prev.unreadAgentIds.includes(envelope.agentId)
                ? [...prev.unreadAgentIds, envelope.agentId]
                : prev.unreadAgentIds,
            pendingChoicesByAgent: {
              ...prev.pendingChoicesByAgent,
              [envelope.agentId]: nextList
            }
          };
        });
        if (!isStaleHistoricalChoice) {
          const agent = this.state.agents.find((a) => a.agentId === envelope.agentId);
          this.notifyInBackground(
            `${agent?.displayName ?? 'Fugue'} · Question`,
            payload.question.slice(0, 140)
          );
        }
        break;
      }
      case 'interaction.choice_resolved': {
        const scopedKey = buildInteractionScopedKey(
          envelope.projectId,
          envelope.agentId,
          envelope.runId,
          payload.callId
        );
        this.setState((prev) => {
          const existingList = prev.pendingChoicesByAgent[envelope.agentId] ?? [];
          const pending = existingList.find(
            (item) => resolveInteractionScopedKey(item) === scopedKey
          );
          const remaining = existingList.filter(
            (item) => resolveInteractionScopedKey(item) !== scopedKey
          );
          const priorResolved = prev.resolvedChoicesByCallId[scopedKey];
          const options = pending?.options ?? priorResolved?.options ?? [];
          const question = pending?.question ?? priorResolved?.question ?? '';
          const customText =
            typeof payload.customText === 'string' && payload.customText.trim().length > 0
              ? payload.customText.trim()
              : undefined;
          const resolved: ResolvedUserChoice = {
            callId: payload.callId,
            scopedKey,
            runId: envelope.runId,
            projectId: envelope.projectId,
            agentId: envelope.agentId,
            question,
            options,
            selectedOptionIds: [...payload.selectedOptionIds],
            selectedLabels: resolveChoiceLabels(options, payload.selectedOptionIds),
            ...(customText !== undefined ? { customText } : {}),
            ...(payload.cancelled ? { cancelled: true } : {}),
            resolvedAt: envelope.timestamp
          };
          return {
            ...prev,
            pendingChoicesByAgent:
              remaining.length > 0
                ? { ...prev.pendingChoicesByAgent, [envelope.agentId]: remaining }
                : omitRecordKey(prev.pendingChoicesByAgent, envelope.agentId),
            resolvedChoicesByCallId: {
              ...prev.resolvedChoicesByCallId,
              [scopedKey]: resolved
            }
          };
        });
        break;
      }
      case 'ui.open_url': {
        const eventKey =
          envelope.seq > 0
            ? `${envelope.projectId}:${envelope.seq}`
            : `${envelope.projectId}:${envelope.agentId}:${envelope.runId}:${envelope.timestamp}:${payload.target}:${payload.url}`;
        const isHistoricalReplay = this.isStaleHistoricalEnvelope(envelope, prevLastSeenSeq);
        if (this.seenUiActionKeys.has(eventKey) || isHistoricalReplay) {
          break;
        }
        this.seenUiActionKeys.add(eventKey);

        if (payload.target === 'external_browser') {
          void this.openExternalUrlImpl(payload.url).catch((err) => {
            const detail = err instanceof Error ? err.message : String(err);
            this.setState((prev) => ({
              ...prev,
              statusBanner: `Failed to open external URL: ${detail}`
            }));
          });
        } else if (payload.target === 'preview_panel') {
          this.openWorkbenchTab(envelope.agentId, {
            kind: 'browser',
            url: payload.url,
            ...(payload.title ? { title: payload.title } : {}),
            reuseSingleton: false
          });
          this.setState((prev) => ({
            ...prev,
            previewUrlByAgent: {
              ...prev.previewUrlByAgent,
              [envelope.agentId]: payload.url
            },
            ...(prev.activeAgentId === envelope.agentId
              ? {
                  inspectorOpen: true,
                  rightPanelTab: 'preview' as RightPanelTabId
                }
              : {})
          }));
        }
        break;
      }
      case 'swarm.updated': {
        const incomingSwarm = payload.swarm;
        const coordinatorId = incomingSwarm.coordinatorAgentId || envelope.agentId;
        const prevStatus = this.state.swarmSessionsByAgent[coordinatorId]?.status;
        const shouldAutoExposeSwarmTab =
          incomingSwarm.status === 'active' &&
          prevStatus !== 'active' &&
          this.state.activeAgentId === coordinatorId;
        this.setState((prev) => ({
          ...prev,
          swarmSessionsByAgent: {
            ...prev.swarmSessionsByAgent,
            [coordinatorId]: incomingSwarm
          }
        }));
        if (shouldAutoExposeSwarmTab) {
          this.openWorkbenchTab(coordinatorId, {
            kind: 'swarm',
            reuseSingleton: true
          });
        }
        break;
      }
      case 'session.rewound': {
        this.batcher.flushNow();
        const existingAgentMsgs =
          this.state.messagesByAgent[envelope.agentId] ??
          this.state.messages.filter((m) => m.agentId === envelope.agentId);
        const targetIdx = existingAgentMsgs.findIndex((m) => m.id === payload.targetMessageId);
        if (targetIdx !== -1) {
          const kept = existingAgentMsgs.slice(0, targetIdx);
          this.setState((prev) => ({
            ...prev,
            agents: prev.agents.map((a) =>
              a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WAITING' } : a
            ),
            messages: [
              ...prev.messages.filter((m) => m.agentId !== envelope.agentId),
              ...kept
            ],
            agentActivityById: omitRecordKey(prev.agentActivityById, envelope.agentId),
            pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, envelope.agentId)
          }));
        } else if (
          this.state.connectionMode === 'live' &&
          this.client &&
          existingAgentMsgs.length !== payload.remainingCount
        ) {
          void this.hydrateAgentHistory(envelope.projectId, envelope.agentId).catch(() => undefined);
        }
        break;
      }
      case 'plan.updated': {
        this.setState((prev) => ({
          ...prev,
          activePlanByAgent: {
            ...prev.activePlanByAgent,
            [envelope.agentId]: payload.plan
          }
        }));
        break;
      }
      default:
        break;
    }
  }

  dispose(): void {
    if (this.snapshotSaveTimer !== undefined) {
      this.flushWorkspaceSnapshot();
    }
    this.disposed = true;
    if (this.snapshotSaveTimer !== undefined) {
      clearTimeout(this.snapshotSaveTimer);
      this.snapshotSaveTimer = undefined;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('beforeunload', this.handleBeforeUnload);
    }
    this.clearUpdateCheckTimers();
    this.clearPendingDiffRefresh();
    this.activeSubscription?.close();
    this.activeSubscription = undefined;
    this.activeStreamProjectId = undefined;
    this.batcher.dispose();
    for (const timer of this.demoStreamTimers) {
      clearTimeout(timer);
    }
    this.demoStreamTimers.clear();
  }

  private applyStreamBatches(batches: StreamDeltaBatchFlush[]): void {
    if (batches.length === 0) {
      return;
    }

    this.setState((prev) => {
      const nextMessages = [...prev.messages];
      const nextMessagesByAgent: Record<string, ChatTurnMessage[]> = { ...prev.messagesByAgent };
      const clonedAgentBuckets = new Set<string>();
      const ensureAgentBucket = (agentId: string): ChatTurnMessage[] => {
        if (!clonedAgentBuckets.has(agentId)) {
          nextMessagesByAgent[agentId] = [...(prev.messagesByAgent[agentId] ?? [])];
          clonedAgentBuckets.add(agentId);
        }
        return nextMessagesByAgent[agentId]!;
      };
      const nextActivity = { ...prev.agentActivityById };
      let nextSeqMap: Record<string, number> | undefined;

      for (const batch of batches) {
        if (batch.lastSeq !== undefined) {
          const currentSeq = (nextSeqMap ?? prev.lastSeenSeqByProject)[batch.projectId] ?? 0;
          if (batch.lastSeq > currentSeq) {
            if (!nextSeqMap) {
              nextSeqMap = { ...prev.lastSeenSeqByProject };
            }
            nextSeqMap[batch.projectId] = batch.lastSeq;
          }
        }
        const batchTs = batch.timestamp ?? Date.now();
        nextActivity[batch.agentId] = {
          phase: batch.channel === 'thinking' ? 'thinking' : 'responding',
          startedAt: nextActivity[batch.agentId]?.startedAt ?? batchTs
        };
        // Strict monotonic tail check: never jump backwards past an intervening user
        // steering message or newer bubble. Only append/merge into the chronological tail
        // when it is a same-run assistant chat bubble matching this turn OR a streaming
        // zero-text assistant bubble (preserving P1-08 multi-turn tool-call merges).
        let lastAgentMsgIdx = -1;
        for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
          const candidate = nextMessages[i];
          if (
            candidate &&
            candidate.projectId === batch.projectId &&
            candidate.agentId === batch.agentId
          ) {
            lastAgentMsgIdx = i;
            break;
          }
        }

        const tail = lastAgentMsgIdx !== -1 ? nextMessages[lastAgentMsgIdx] : undefined;
        const tailRunMatches =
          tail !== undefined &&
          (batch.runId === undefined ? tail.runId === undefined : tail.runId === batch.runId);
        const canMergeIntoTail = Boolean(
          tail &&
            isAssistantChatBubble(tail) &&
            tailRunMatches &&
            (tail.turn === batch.turn || (tail.streaming && tail.text.trim().length === 0))
        );
        const idx = canMergeIntoTail ? lastAgentMsgIdx : -1;

        if (idx === -1) {
          if (tail && tail.role === 'assistant' && tail.streaming) {
            const finalizedTail: ChatTurnMessage = { ...tail, streaming: false };
            nextMessages[lastAgentMsgIdx] = finalizedTail;
            const bucket = ensureAgentBucket(batch.agentId);
            const bucketIdx = bucket.lastIndexOf(tail);
            if (bucketIdx !== -1) {
              bucket[bucketIdx] = finalizedTail;
            }
          }
          const activeAgent = prev.agents.find((a) => a.agentId === batch.agentId);
          const baseStreamId = batch.runId
            ? `stream-${batch.agentId}-${batch.runId}-${batch.turn}`
            : `stream-${batch.agentId}-${batch.turn}`;
          const createdId = nextMessages.some((m) => m.id === baseStreamId)
            ? `${baseStreamId}-${nextMessages.length}`
            : baseStreamId;
          const createdMsg: ChatTurnMessage = {
            id: createdId,
            projectId: batch.projectId,
            agentId: batch.agentId,
            ...(batch.runId !== undefined ? { runId: batch.runId } : {}),
            ...(activeAgent?.modelId ? { modelId: activeAgent.modelId } : {}),
            role: 'assistant',
            kind: 'chat',
            turn: batch.turn,
            thinking: batch.channel === 'thinking' ? batch.delta : undefined,
            text: batch.channel === 'text' ? batch.delta : '',
            streaming: true,
            createdAt: batchTs
          };
          nextMessages.push(createdMsg);
          ensureAgentBucket(batch.agentId).push(createdMsg);
        } else {
          const current = nextMessages[idx];
          if (!current) {
            continue;
          }
          const isTurnTransition = current.turn !== batch.turn;
          const incomingTurnStreamId = batch.runId
            ? `stream-${batch.agentId}-${batch.runId}-${batch.turn}`
            : `stream-${batch.agentId}-${batch.turn}`;
          const shouldRecordLastMessageId =
            isTurnTransition || current.id !== incomingTurnStreamId;
          const nextThinking =
            batch.channel === 'thinking'
              ? current.thinking && current.thinking.length > 0 && isTurnTransition
                ? `${current.thinking}\n\n${batch.delta}`
                : `${current.thinking ?? ''}${batch.delta}`
              : current.thinking;
          const nextText =
            batch.channel === 'text'
              ? isTurnTransition && current.text.trim().length === 0
                ? batch.delta
                : `${current.text}${batch.delta}`
              : current.text;
          const updatedMsg: ChatTurnMessage = {
            ...current,
            ...(shouldRecordLastMessageId ? { lastMessageId: incomingTurnStreamId } : {}),
            turn: batch.turn,
            thinking: nextThinking,
            text: nextText,
            streaming: true
          };
          nextMessages[idx] = updatedMsg;
          const bucket = ensureAgentBucket(batch.agentId);
          let bucketIdx = bucket.lastIndexOf(current);
          if (bucketIdx === -1) {
            bucketIdx = bucket.findIndex((m) => m.id === current.id);
          }
          if (bucketIdx !== -1) {
            bucket[bucketIdx] = updatedMsg;
          } else {
            bucket.push(updatedMsg);
          }
        }
      }

      return {
        ...prev,
        ...(nextSeqMap ? { lastSeenSeqByProject: nextSeqMap } : {}),
        messages: nextMessages,
        messagesByAgent: nextMessagesByAgent,
        agentActivityById: nextActivity
      };
    });
  }

  private simulateDemoStreamingTurn(
    projectId: string,
    agentId: string,
    turn: number,
    prompt: string,
    runId: string
  ): void {
    runDemoStreamingTurn(
      {
        getAgents: () => this.state.agents,
        getModels: () => this.state.models,
        getInspectorTurns: () => this.state.inspectorTurns,
        batcher: this.batcher,
        registerTimer: (timer) => {
          this.demoStreamTimers.add(timer);
        },
        deleteTimer: (timer) => {
          this.demoStreamTimers.delete(timer);
        },
        clearPromptRunId: (id) => {
          this.promptByRunId.delete(id);
        },
        appendTelemetry: (telemetry) => {
          this.setState((prev) => ({
            ...prev,
            inspectorTurns: [...prev.inspectorTurns, telemetry],
            selectedInspectorTurnId: telemetry.id
          }));
        },
        finishDemoTurn: (params) => {
          this.setState((prev) => ({
            ...prev,
            ...buildDemoTurnCompletionPatch(prev, params)
          }));
        }
      },
      { projectId, agentId, turn, prompt, runId }
    );
  }

  private async refreshLiveProject(projectId: string): Promise<void> {
    const client = this.client;
    if (!client) {
      return;
    }
    try {
      const [agents, collabGroups, globalKbCollections, projectKbCollections] = await Promise.all([
        client.listAgents(projectId),
        client.listCollabGroups(projectId),
        client.listKbCollections({ scope: 'global' }).catch(() => []),
        client.listKbCollections({ projectId }).catch(() => [])
      ]);

      const incomingKbMap = new Map<string, KnowledgeCollection>();
      for (const col of [...globalKbCollections, ...projectKbCollections]) {
        incomingKbMap.set(col.collectionId, col);
      }
      const incomingKbCollections = Array.from(incomingKbMap.values());

      const [members, tasks, boardMessages, docs] = await Promise.all([
        Promise.all(collabGroups.map((g) => client.listCollabMembers(g.groupId).catch(() => []))),
        Promise.all(collabGroups.map((g) => client.listGroupTasks(g.groupId).catch(() => []))),
        Promise.all(
          collabGroups.map((g) =>
            client.listBoardMessages({ groupId: g.groupId, limit: 100 }).catch(() => [])
          )
        ),
        Promise.all(
          incomingKbCollections.map((c) =>
            client.listKbDocuments({ collectionId: c.collectionId }).catch(() => [])
          )
        )
      ]);

      const incomingMembers = members.flat();
      const incomingTasks = tasks.flat();
      const incomingBoard = boardMessages.flat();
      const incomingDocs = docs.flat();

      this.setState((prev) => {
        const preservedOtherAgents = prev.agents.filter((a) => a.projectId !== projectId);
        const mergedAgents = [...preservedOtherAgents, ...agents];

        const previousProjectGroupIds = new Set(
          prev.collabGroups.filter((g) => g.projectId === projectId).map((g) => g.groupId)
        );
        const refreshedGroupIds = new Set([
          ...previousProjectGroupIds,
          ...collabGroups.map((g) => g.groupId)
        ]);

        const mergedCollabGroups = [
          ...prev.collabGroups.filter((g) => g.projectId !== projectId),
          ...collabGroups
        ];
        const mergedCollabMembers = [
          ...prev.collabMembers.filter((m) => !refreshedGroupIds.has(m.groupId)),
          ...incomingMembers
        ];
        const mergedTasks = [
          ...prev.tasks.filter((t) => !refreshedGroupIds.has(t.groupId)),
          ...incomingTasks
        ];
        const mergedBoardMap = new Map<string, (typeof prev.boardMessages)[number]>();
        for (const msg of prev.boardMessages) {
          if (!refreshedGroupIds.has(msg.groupId)) {
            mergedBoardMap.set(`${msg.groupId}:${msg.msgSeq}`, msg);
          }
        }
        for (const msg of incomingBoard) {
          mergedBoardMap.set(`${msg.groupId}:${msg.msgSeq}`, msg);
        }
        const mergedBoardMessages = Array.from(mergedBoardMap.values()).sort(
          (a, b) => a.msgSeq - b.msgSeq
        );

        const preservedOtherKbCols = prev.kbCollections.filter(
          (c) => c.scope === 'project' && c.projectId !== projectId
        );
        const mergedKbColsMap = new Map<string, KnowledgeCollection>();
        for (const col of [...preservedOtherKbCols, ...incomingKbCollections]) {
          mergedKbColsMap.set(col.collectionId, col);
        }
        const refreshedColIds = new Set(incomingKbCollections.map((c) => c.collectionId));
        const mergedKbDocsMap = new Map<string, KnowledgeDocumentMeta>();
        for (const doc of prev.kbDocuments) {
          if (!refreshedColIds.has(doc.collectionId)) {
            mergedKbDocsMap.set(doc.docId, doc);
          }
        }
        for (const doc of incomingDocs) {
          mergedKbDocsMap.set(doc.docId, doc);
        }

        return {
          ...prev,
          agents: mergedAgents,
          reasoningEffortByAgent: mergeReasoningEffortsFromAgents(
            prev.reasoningEffortByAgent,
            agents
          ),
          collabGroups: mergedCollabGroups,
          collabMembers: mergedCollabMembers,
          tasks: mergedTasks,
          boardMessages: mergedBoardMessages,
          kbCollections: Array.from(mergedKbColsMap.values()),
          kbDocuments: Array.from(mergedKbDocsMap.values()),
          activeAgentId:
            prev.activeProjectId === projectId && !prev.newChatDraft
              ? (agents.find((a) => a.agentId === prev.activeAgentId)?.agentId ??
                agents[0]?.agentId ??
                '')
              : prev.activeAgentId
        };
      });
    } catch (err) {
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Failed to sync project ${projectId}: ${err instanceof Error ? err.message : String(err)}`
      }));
    }
  }

  getProjectCursors(): Record<string, number> {
    const merged: Record<string, number> = {
      ...this.state.lastSeenSeqByProject
    };
    for (const [projId, seq] of this.latestSeqByProject.entries()) {
      merged[projId] = Math.max(merged[projId] ?? 0, seq);
    }
    return merged;
  }

  private async reconcileAfterReconnect(): Promise<void> {
    if (this.disposed || this.state.connectionMode !== 'live' || !this.client) {
      return;
    }
    const activeAgent = this.state.agents.find((a) => a.agentId === this.state.activeAgentId);
    if (!activeAgent) {
      return;
    }
    await this.hydrateAgentHistory(activeAgent.projectId, activeAgent.agentId).catch(
      () => undefined
    );
    void this.refreshSwarmSession(activeAgent.agentId).catch(() => undefined);
    if (activeAgent.projectId !== GENERAL_PROJECT_ID) {
      void this.refreshWorkspaceDiff(activeAgent.agentId);
    }
  }

  private connectProjectStream(projectId: string): void {
    if (!this.client) {
      return;
    }
    // Single multiplexed global SSE connection: switching projects NEVER tears down or opens
    // extra connections, and every connect/reconnect forwards `X-Fugue-Project-Cursors`
    // for zero-gap offline event replay (`ARCH-01` / `P1-13`).
    if (this.activeSubscription && this.activeStreamProjectId === GLOBAL_SSE_SCOPE) {
      return;
    }
    this.activeSubscription?.close();
    this.activeStreamProjectId = GLOBAL_SSE_SCOPE;

    this.activeSubscription = this.client.subscribeAllEvents({
      fallbackProjectId: projectId || GENERAL_PROJECT_ID,
      lastSeenSeqByProject: this.getProjectCursors(),
      getProjectCursors: () => this.getProjectCursors(),
      maxReconnectAttempts: Number.POSITIVE_INFINITY,
      onEnvelope: (envelope) => this.ingestEnvelope(envelope),
      onReconnect: () => {
        void this.reconcileAfterReconnect();
      },
      onStatusChange: (streamStatus) => {
        this.setState((prev) => ({ ...prev, streamStatus }));
      },
      onError: (err) => {
        this.setState((prev) => ({
          ...prev,
          statusBanner: `Daemon event stream warning: ${err.message}`
        }));
      }
    });
  }

  private getDefaultChatTitle(): string {
    if (this.state.localePreference === 'zh-CN') {
      return '新对话';
    }
    if (this.state.localePreference === 'en') {
      return 'New Chat';
    }
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
      if (navigator.language.toLowerCase().startsWith('zh')) {
        return '新对话';
      }
    }
    return 'New Chat';
  }

  private resolveDefaultAgentSpec(): { engineType: AgentEngineType; modelId: string } {
    // Strictly opt-in: NEVER pick an external ACP agent or bridge unless the user explicitly enabled it.
    const activeAcp = this.state.acpAgents.find(
      (agent) => agent.enabled && agent.available && !agent.quotaExhausted
    );
    if (activeAcp) {
      return {
        engineType: activeAcp.engineType,
        modelId: activeAcp.defaultModel?.trim() || activeAcp.id
      };
    }

    const codexBridge = this.state.bridgeStatuses.find(
      (bridge) =>
        bridge.engineType === 'bridge:codex' &&
        bridge.enabled &&
        bridge.available &&
        !bridge.quotaExhausted
    );
    if (codexBridge) {
      return {
        engineType: 'bridge:codex',
        modelId: codexBridge.model?.trim() || 'gpt-6.3-astra'
      };
    }

    const enabledModel = this.state.configuredModels.find((model) => model.enabled);
    if (enabledModel) {
      return {
        engineType: 'native',
        modelId: enabledModel.modelId
      };
    }

    const configuredAccountIds = new Set(
      this.state.providerAccounts
        .filter((acct) => acct.configured && acct.providerId)
        .map((acct) => acct.providerId as string)
    );
    const configuredAccountModel = this.state.models.find((model) =>
      configuredAccountIds.has(
        inferProviderAccountId({
          provider: model.provider,
          providerId: model.providerId,
          dialect: model.dialect,
          baseUrl: model.baseUrl,
          modelId: model.id
        })
      )
    );
    if (configuredAccountModel) {
      return {
        engineType: 'native',
        modelId: configuredAccountModel.id
      };
    }

    const configuredProviders = new Set(
      this.state.providerCredentials
        .filter((cred) => cred.configured)
        .map((cred) => cred.provider)
    );
    const configuredNativeModel = this.state.models.find((model) =>
      configuredProviders.has(model.provider)
    );
    if (configuredNativeModel) {
      return {
        engineType: 'native',
        modelId: configuredNativeModel.id
      };
    }

    const fallbackModel =
      this.state.models.find((model) => model.id === 'gpt-4.1') ?? this.state.models[0];
    return {
      engineType: 'native',
      modelId: fallbackModel?.id ?? 'gpt-4.1'
    };
  }

  private isStaleHistoricalEnvelope(envelope: EventEnvelope, prevLastSeenSeq: number): boolean {
    if (envelope.seq > 0 && prevLastSeenSeq > 0 && envelope.seq <= prevLastSeenSeq) {
      return true;
    }
    if (
      this.state.connectionMode === 'live' &&
      this.liveSessionBootstrappedAt > 0 &&
      envelope.timestamp > 0 &&
      envelope.timestamp < this.liveSessionBootstrappedAt - 5_000
    ) {
      return true;
    }
    return false;
  }

  private setState(updater: (prev: WorkbenchState) => WorkbenchState): void {
    const prev = this.state;
    let next = updater(prev);
    if (next === prev) {
      return;
    }
    if (next.messages !== prev.messages && next.messagesByAgent === prev.messagesByAgent) {
      const reconciled = reconcileMessagesByAgent(prev.messagesByAgent, next.messages);
      if (reconciled !== prev.messagesByAgent) {
        next = {
          ...next,
          messagesByAgent: reconciled
        };
      }
    }
    this.state = next;
    const snapshotRelevantChanged =
      next.activeProjectId !== prev.activeProjectId ||
      next.activeAgentId !== prev.activeAgentId ||
      next.activeMainView !== prev.activeMainView ||
      next.newChatDraft !== prev.newChatDraft ||
      next.sidebarOpen !== prev.sidebarOpen ||
      next.collapsedProjectIds !== prev.collapsedProjectIds ||
      next.pinnedProjectIds !== prev.pinnedProjectIds ||
      next.unreadAgentIds !== prev.unreadAgentIds ||
      next.inspectorOpen !== prev.inspectorOpen ||
      next.rightPanelTab !== prev.rightPanelTab ||
      next.workbenchTabsByAgent !== prev.workbenchTabsByAgent ||
      next.activeWorkbenchTabIdByAgent !== prev.activeWorkbenchTabIdByAgent ||
      next.draftsByKey !== prev.draftsByKey ||
      next.unsentAttachmentsByKey !== prev.unsentAttachmentsByKey ||
      next.scrollTopByAgent !== prev.scrollTopByAgent;
    if (snapshotRelevantChanged) {
      this.scheduleWorkspaceSnapshotPersist();
    }
    for (const listener of this.listeners) {
      listener();
    }
  }
}
