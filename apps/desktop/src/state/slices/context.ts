import type {
  AgentEngineType,
  AgentInstanceSummary,
  EventEnvelope,
  ProjectInspectGitRpcResult,
  SwarmSessionSnapshot,
  UserChoiceAnswer,
  WorkspaceGitDiffRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type {
  DaemonGatewayClient,
  EventStreamSubscription
} from '../../services/daemon-client';
import type { UpdaterClient } from '../../services/updater-client';
import type { StorageLike } from '../snapshot/types';
import type { StreamDeltaBatcher } from '../stream-buffer';
import type { OpenWorkbenchTabSpec, WorkbenchPaneTab } from '../workbench-types';
import type {
  CreateNewChatOptions,
  CreateStandaloneChatOptions,
  CreateWorkbenchAgentInput,
  NativeResourceCleanupPayload,
  RemoteHostDispatchInput,
  SendPromptOptions,
  SystemAlertItem,
  WorkbenchState
} from './types';

export interface PendingDiffRefreshEntry {
  timer: ReturnType<typeof setTimeout>;
  resolvers: Array<(result: WorkspaceGitDiffRpcResult | null) => void>;
}

/**
 * Shared internal context passed into every domain slice so slices stay strictly
 * decoupled (zero circular slice-to-slice imports) while operating on the single
 * reactive `WorkbenchStore` instance.
 */
export interface WorkbenchStoreContext {
  getState(): WorkbenchState;
  setState(updater: (prev: WorkbenchState) => WorkbenchState): void;
  setStateSilent(next: WorkbenchState): void;
  getClient(): DaemonGatewayClient | undefined;
  setClient(client: DaemonGatewayClient | undefined): void;
  isDisposed(): boolean;
  setDisposed(disposed: boolean): void;
  getLiveSessionBootstrappedAt(): number;
  setLiveSessionBootstrappedAt(ts: number): void;
  nextComposerInsertNonce(): number;
  nextUpdateNoticeNonce(): number;
  getAcpMutationEpoch(): number;
  bumpAcpMutationEpoch(): number;
  getUpdateChannelEpoch(): number;
  bumpUpdateChannelEpoch(): number;
  preferChineseLocale(): boolean;
  getDefaultChatTitle(): string;
  resolveDefaultAgentSpec(): { engineType: AgentEngineType; modelId: string };
  hasAnyActiveModel(): boolean;
  isStaleHistoricalEnvelope(envelope: EventEnvelope, prevLastSeenSeq: number): boolean;

  readonly batcher: StreamDeltaBatcher;
  readonly demoStreamTimers: Set<ReturnType<typeof setTimeout>>;
  readonly hydratedAgents: Set<string>;
  readonly promptByRunId: Map<string, string>;
  readonly runStartedAtByRunId: Map<string, number>;
  readonly latestSeqByProject: Map<string, number>;
  readonly seenUiActionKeys: Set<string>;
  readonly remoteAgentIdByTargetKey: Map<string, string>;
  readonly pendingDiffRefreshByAgent: Map<string, PendingDiffRefreshEntry>;

  getActiveSubscription(): EventStreamSubscription | undefined;
  setActiveSubscription(sub: EventStreamSubscription | undefined): void;
  getActiveStreamProjectId(): string | undefined;
  setActiveStreamProjectId(id: string | undefined): void;
  getUpdaterClient(): UpdaterClient;
  setUpdaterClientRef(client: UpdaterClient): void;
  getInitialUpdateCheckTimer(): ReturnType<typeof setTimeout> | undefined;
  setInitialUpdateCheckTimer(timer: ReturnType<typeof setTimeout> | undefined): void;
  getPeriodicUpdateCheckTimer(): ReturnType<typeof setInterval> | undefined;
  setPeriodicUpdateCheckTimer(timer: ReturnType<typeof setInterval> | undefined): void;
  getSnapshotSaveTimer(): ReturnType<typeof setTimeout> | undefined;
  setSnapshotSaveTimer(timer: ReturnType<typeof setTimeout> | undefined): void;
  getDiffUndoTimer(): ReturnType<typeof setTimeout> | undefined;
  setDiffUndoTimer(timer: ReturnType<typeof setTimeout> | undefined): void;

  readonly openExternalUrlImpl: (url: string) => Promise<void>;
  readonly cleanupNativeResourcesImpl: (payload: NativeResourceCleanupPayload) => Promise<void>;
  readonly initialUpdateCheckDelayMs: number;
  readonly periodicUpdateCheckIntervalMs: number;
  readonly workspaceDiffDebounceMs: number;
  readonly snapshotStorage: StorageLike | undefined;
  readonly snapshotDebounceMs: number;

  // Cross-slice orchestrator delegates bound on the facade
  upsertSystemAlert(alert: SystemAlertItem): void;
  dismissSystemAlert(id: SystemAlertItem['id']): void;
  verifyOrRebindDaemonConnection(): Promise<void>;
  getProjectCursors(): Record<string, number>;
  hydrateAgentHistory(projectId: string, agentId: string): Promise<void>;
  connectProjectStream(projectId: string): void;
  refreshLiveProject(projectId: string): Promise<void>;
  refreshWorkspaceDiff(
    agentId: string,
    options?: { immediate?: boolean }
  ): Promise<WorkspaceGitDiffRpcResult | null>;
  clearPendingDiffRefresh(agentId?: string): void;
  loadWorkspaceTree(agentId: string, subPath?: string, depth?: number): Promise<WorkspaceTreeEntry[]>;
  refreshSwarmSession(agentId?: string): Promise<SwarmSessionSnapshot | null>;
  refreshRuntimeSettings(): Promise<void>;
  refreshProjectKnowledge(projectId: string): Promise<void>;
  openWorkbenchTab(agentId: string, spec: OpenWorkbenchTabSpec): WorkbenchPaneTab;
  startNewChatDraft(projectId?: string | null): void;
  setDraftProject(projectId: string | null): void;
  inspectProjectGit(
    projectId: string,
    force?: boolean
  ): Promise<ProjectInspectGitRpcResult | undefined>;
  createStandaloneChat(options?: CreateStandaloneChatOptions): Promise<void>;
  createAgent(input: CreateWorkbenchAgentInput): Promise<AgentInstanceSummary>;
  createNewChat(projectId?: string, options?: CreateNewChatOptions): Promise<void>;
  renameAgent(agentId: string, displayName: string): Promise<void>;
  abortActiveRun(agentId: string): Promise<void>;
  sendPrompt(text: string, options?: SendPromptOptions): Promise<void>;
  submitUserChoice(
    agentId: string,
    callIdOrScopedKey: string,
    answer: UserChoiceAnswer
  ): Promise<void>;
  dispatchPromptViaRemoteHost(input: RemoteHostDispatchInput): Promise<void>;
  simulateDemoStreamingTurn(
    projectId: string,
    agentId: string,
    turn: number,
    prompt: string,
    runId: string
  ): void;
  notifyInBackground(title: string, body: string): void;
  scheduleWorkspaceSnapshotPersist(): void;
  flushWorkspaceSnapshot(): boolean;
  initUpdaterOnBootstrap(): Promise<void>;
  resetConnectionTransport(): void;
  ingestEnvelope(envelope: EventEnvelope): void;
}
