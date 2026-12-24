import type {
  AcpAgentDescriptor,
  AcpSessionHandleState,
  AgentEngineType,
  AgentPlanSnapshot,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudConnectionStatus,
  EmbeddingProviderConfig,
  ExecutionMode,
  ExecutionPermissionMode,
  GeneralUserPreferences,
  KbEmbeddingActiveStatus,
  McpServerConfigItem,
  McpServerRuntimeStatus,
  ProjectInspectGitRpcResult,
  ProviderCredentialStatus,
  ProviderFamily,
  ProviderFetchedModelItem,
  ProviderVaultState,
  ReasoningEffortLevel,
  SkillSummary,
  SwarmSessionSnapshot,
  WorkspaceGitDiffRpcResult,
  WorkspaceIsolationMode,
  WorkspaceRevertDiffHunkInput,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { DaemonConnectionInfo, EventStreamStatus } from '../../services/daemon-client';
import type { AppUpdateState, UpdaterClient } from '../../services/updater-client';
import type {
  LocalePreference,
  SendShortcutPreference,
  ThemePreference
} from '../helpers/preferences-storage';
import type {
  PersistedEngineSelection,
  PersistedUnsentAttachments,
  StorageLike
} from '../snapshot/types';
import type {
  AgentHistoryPaginationState,
  ChatTurnMessage,
  PendingUserChoice,
  QueuedFollowupItem,
  ResolvedUserChoice,
  RightPanelTabId,
  SideChatTurn,
  TurnVersionGroup,
  WorkbenchDataset,
  WorkbenchPaneTab,
  WorkbenchTabId
} from '../workbench-types';
import type { ComposerChipState } from '../../components/chat/composer/composer-chips-types';

export const GENERAL_PROJECT_ID = '__general__';
export const GLOBAL_SSE_SCOPE = '__all__';
export const DEFAULT_STALE_UPDATE_CHECK_MS = 30 * 60 * 1_000;
export const LONG_RUN_NOTIFICATION_THRESHOLD_MS = 5_000;
export const INITIAL_UPDATE_CHECK_DELAY_MS = 8_000;
export const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1_000;
export const PERIODIC_UPDATE_CHECK_INTERVAL_MS = AUTO_CHECK_INTERVAL_MS;
export const WORKSPACE_DIFF_DEBOUNCE_MS = 350;
export const DIFF_UNDO_TOAST_DURATION_MS = 4_000;

export type StoreListener = () => void;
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
  providerId?: string;
  reasoningEffort: ReasoningEffortLevel;
  acpConfigOptions?: Record<string, string>;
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
  kind: 'up-to-date' | 'error' | 'manual-update';
  version?: string;
  message?: string;
  releaseUrl?: string;
  nonce: number;
}

export interface DiffUndoToastState {
  projectId: string;
  agentId?: string;
  filePath: string;
  undoToken?: string;
  undoText?: string;
  createdAt: number;
  expiresAt: number;
}

export type SystemAlertItem =
  | {
      id: 'vault-recovery';
      kind: 'vault-recovery';
      noticeKind: 'legacy_v2_migrated' | 'dpapi_decrypt_failed';
      backupFiles: string[];
      createdAt: number;
    }
  | {
      id: 'daemon-recovery';
      kind: 'daemon-recovery';
      detail: string;
      createdAt: number;
    }
  | {
      id: 'history-error';
      kind: 'history-error';
      projectId: string;
      agentId: string;
      detail: string;
      createdAt: number;
    };

export interface RevertDiffHunkInput {
  projectId?: string;
  agentId?: string;
  filePath: string;
  hunk: WorkspaceRevertDiffHunkInput;
}

export type AcpPresetHealthStatus =
  | 'available'
  | 'missing_binary'
  | 'auth_required'
  | 'disabled'
  | 'error';

export interface AcpPresetHealthView {
  id: string;
  presetId: AcpAgentDescriptor['presetId'];
  engineType: AcpAgentDescriptor['engineType'];
  displayName: string;
  command: string;
  status: AcpPresetHealthStatus;
  ready: boolean;
  detail: string;
  guidance?: string;
  quotaExhausted: boolean;
}

export interface AcpScanSummary {
  probedAt: number;
  readyCount: number;
  authRequiredAgents: Array<{ id: string; displayName: string; command: string }>;
  selectedEngineType?: AgentEngineType;
  selectedDisplayName?: string;
}

export interface SendPromptOptions {
  swarmMode?: boolean;
  executionMode?: ExecutionMode;
  attachments?: readonly ChatImageAttachment[];
  fileAttachments?: readonly ChatFileAttachment[];
  referencedPeerAgentIds?: readonly string[];
  agentId?: string;
  projectId?: string;
}

export interface RemoteHostDispatchInput {
  target: RemoteExecutionTarget;
  localProjectId: string;
  localAgentId: string;
  prompt: string;
  runId: string;
  nextTurn: number;
  clientMessageId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  executionMode?: ExecutionMode;
  permissionMode?: ExecutionPermissionMode;
  swarmMode?: boolean;
  attachments?: readonly ChatImageAttachment[];
  fileAttachments?: readonly ChatFileAttachment[];
  referencedPeerAgentIds?: readonly string[];
  /** Optional override for remote history poll interval in ms (defaults to 1000ms). */
  pollIntervalMs?: number;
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
  /** Plan -> Build execution mode per agent (defaults to `'build'` when omitted). */
  executionModeByAgent: Record<string, ExecutionMode>;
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
  /** High-priority actionable alerts (vault recovery, daemon recovery, history load failure). */
  systemAlerts: SystemAlertItem[];
  updateState: AppUpdateState & { checkSource?: UpdateCheckSource };
  updateNotice: AppUpdateNotice | null;
  /** Short-lived 4s Undo toast for block-level diff hunk reverts. */
  diffUndoToast: DiffUndoToastState | null;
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
    mode?: 'append' | 'replace' | 'chip';
    images?: ChatImageAttachment[];
    fileAttachments?: ChatFileAttachment[];
    referencedPeerAgentIds?: string[];
    peerAgentId?: string;
    workspaceFilePath?: string;
    quoteText?: string;
  } | null;
  draftsByKey: Record<string, string>;
  /** Unsent image & file attachments per composer key (`agent:<id>` / `draft:*`), persisted across restarts. */
  unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments>;
  /** Unsent structured composer chips (peers, files, quotes, large pastes) hoisted across view/thread switches. */
  unsentChipsByKey: Record<string, ComposerChipState>;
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
  /** Structured ACP preset health view derived deterministically from `acpAgents`. */
  acpHealthById: Record<string, AcpPresetHealthView>;
  /** Live ACP handle metadata (models, configOptions, warm state) keyed by agentId. */
  acpHandleStateByAgent: Record<string, AcpSessionHandleState>;
  /** True while user-initiated `一键扫描本机智能体` scan is in progress. */
  acpScanning: boolean;
  /** Latest non-blocking summary from user-initiated local CLI scan. */
  acpScanSummary: AcpScanSummary | null;
  /** Last user-selected engine & model persisted across desktop restarts. */
  lastSelectedEngine?: PersistedEngineSelection;
  /** Optional multi-device Cloud E2EE Sync & Host-Node Relay connection status. */
  cloudStatus: CloudConnectionStatus;
  /** Optional active remote Host-Node execution target keyed by composer key (`agent:<id>` or `draft:*`). */
  remoteTargetByKey: Record<string, RemoteExecutionTarget>;
  /**
   * Per-agent message buckets preserving strict array referential equality (`===`) for
   * untouched agents whenever another agent streams deltas or mutates messages.
   */
  messagesByAgent: Record<string, ChatTurnMessage[]>;
  /** Strictly synchronized (`===`) alias of `messagesByAgent` for fine-grained Phase 3A selectors. */
  messagesByAgentId: Record<string, ChatTurnMessage[]>;
  /** Cursor-based backward history pagination status per agent (`limit: 40`). */
  historyPaginationByAgent: Record<string, AgentHistoryPaginationState>;
  /** Mid-run queued follow-up messages waiting to send or steer per agent. */
  queuedFollowupsByAgent: Record<string, QueuedFollowupItem[]>;
  /** Per-turn alternative engine versions (`Retry with another engine`) keyed by `${agentId}:${turnKey}`. */
  turnVersionsByKey: Record<string, TurnVersionGroup>;
  /** Recent peer jump-back breadcrumb when navigating via a collaboration card. */
  lastPeerJumpBack: { fromAgentId: string; fromDisplayName: string; toAgentId: string } | null;
  /** Cross-device relay device IDs dismissed for the current active run. */
  dismissedRelayDeviceIds: string[];
}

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
  providerId?: string;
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
  providerId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface CreateNewChatOptions {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  providerId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
}

export interface UpdateAgentConfigPatch {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  providerId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  isolationMode?: WorkspaceIsolationMode;
  acpConfigOptions?: Record<string, string>;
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
  /** Optional explicit opt-in/out for interactive demo fixtures when `initialDataset` is omitted. */
  demoMode?: boolean;
}
