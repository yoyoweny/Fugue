import type { EventEnvelope } from '@fugue/protocol';
import type {
  DaemonGatewayClient,
  EventStreamSubscription
} from '../../services/daemon-client';
import type { UpdaterClient } from '../../services/updater-client';
import type { StorageLike } from '../snapshot/types';
import type { StreamDeltaBatcher } from '../stream-buffer';
import { verifyOrRebindDaemonConnection } from './bootstrap-slice';
import { dispatchPromptViaRemoteHost } from './cloud-remote-relay';
import type { PendingDiffRefreshEntry, WorkbenchStoreContext } from './context';
import { connectProjectStream, refreshLiveProject } from './live-sync-slice';
import { inspectProjectGit } from './projects-slice';
import {
  clearPendingDiffRefresh,
  loadWorkspaceTree,
  refreshWorkspaceDiff
} from './projects-workspace-ops';
import { refreshProjectKnowledge } from './providers-kb';
import { hasAnyActiveModel, refreshRuntimeSettings } from './providers-slice';
import { createAgent, createNewChat, createStandaloneChat, renameAgent } from './sessions-agents';
import { setDraftProject, startNewChatDraft } from './sessions-draft';
import { submitUserChoice } from './sessions-interactions';
import { sendPrompt } from './sessions-prompt';
import { abortActiveRun } from './sessions-slice';
import {
  flushWorkspaceSnapshot,
  initUpdaterOnBootstrap,
  notifyInBackground,
  scheduleWorkspaceSnapshotPersist
} from './settings-updates-slice';
import {
  getDefaultChatTitleFromState,
  preferChineseLocaleFromState,
  resolveDefaultAgentSpecFromState
} from './store-initial-state';
import { hydrateAgentHistory } from './stream-events-slice';
import { refreshSwarmSession } from './swarm-slice';
import type { NativeResourceCleanupPayload, SystemAlertItem, WorkbenchState } from './types';
import { openWorkbenchTab } from './workbench-tabs-slice';

export interface StoreRuntimeHost {
  getState: () => WorkbenchState;
  setState: (updater: (prev: WorkbenchState) => WorkbenchState) => void;
  setStateSilent: (next: WorkbenchState) => void;
  getClient: () => DaemonGatewayClient | undefined;
  setClient: (client: DaemonGatewayClient | undefined) => void;
  isDisposed: () => boolean;
  setDisposed: (disposed: boolean) => void;
  getLiveSessionBootstrappedAt: () => number;
  setLiveSessionBootstrappedAt: (ts: number) => void;
  nextComposerInsertNonce: () => number;
  nextUpdateNoticeNonce: () => number;
  getAcpMutationEpoch: () => number;
  bumpAcpMutationEpoch: () => number;
  getUpdateChannelEpoch: () => number;
  bumpUpdateChannelEpoch: () => number;
  isStaleHistoricalEnvelope: (envelope: EventEnvelope, prevSeq: number) => boolean;
  batcher: StreamDeltaBatcher;
  demoStreamTimers: Set<ReturnType<typeof setTimeout>>;
  hydratedAgents: Set<string>;
  promptByRunId: Map<string, string>;
  runStartedAtByRunId: Map<string, number>;
  latestSeqByProject: Map<string, number>;
  seenUiActionKeys: Set<string>;
  remoteAgentIdByTargetKey: Map<string, string>;
  pendingDiffRefreshByAgent: Map<string, PendingDiffRefreshEntry>;
  getActiveSubscription: () => EventStreamSubscription | undefined;
  setActiveSubscription: (sub: EventStreamSubscription | undefined) => void;
  getActiveStreamProjectId: () => string | undefined;
  setActiveStreamProjectId: (id: string | undefined) => void;
  getUpdaterClient: () => UpdaterClient;
  setUpdaterClientRef: (client: UpdaterClient) => void;
  getInitialUpdateCheckTimer: () => ReturnType<typeof setTimeout> | undefined;
  setInitialUpdateCheckTimer: (timer: ReturnType<typeof setTimeout> | undefined) => void;
  getPeriodicUpdateCheckTimer: () => ReturnType<typeof setInterval> | undefined;
  setPeriodicUpdateCheckTimer: (timer: ReturnType<typeof setInterval> | undefined) => void;
  getSnapshotSaveTimer: () => ReturnType<typeof setTimeout> | undefined;
  setSnapshotSaveTimer: (timer: ReturnType<typeof setTimeout> | undefined) => void;
  getDiffUndoTimer: () => ReturnType<typeof setTimeout> | undefined;
  setDiffUndoTimer: (timer: ReturnType<typeof setTimeout> | undefined) => void;
  openExternalUrlImpl: (url: string) => Promise<void>;
  cleanupNativeResourcesImpl: (payload: NativeResourceCleanupPayload) => Promise<void>;
  initialUpdateCheckDelayMs: number;
  periodicUpdateCheckIntervalMs: number;
  workspaceDiffDebounceMs: number;
  snapshotStorage: StorageLike | undefined;
  snapshotDebounceMs: number;
  getProjectCursors: () => Record<string, number>;
  simulateDemoStreamingTurn: (
    projectId: string,
    agentId: string,
    turn: number,
    prompt: string,
    runId: string
  ) => void;
  resetConnectionTransport: () => void;
  ingestEnvelope: (envelope: EventEnvelope) => void;
  upsertSystemAlert: (alert: SystemAlertItem) => void;
  dismissSystemAlert: (id: SystemAlertItem['id']) => void;
}

export function createWorkbenchStoreContext(host: StoreRuntimeHost): WorkbenchStoreContext {
  const ctx: WorkbenchStoreContext = {
    ...host,
    preferChineseLocale: () => preferChineseLocaleFromState(host.getState()),
    getDefaultChatTitle: () => getDefaultChatTitleFromState(host.getState()),
    resolveDefaultAgentSpec: () => resolveDefaultAgentSpecFromState(host.getState()),
    hasAnyActiveModel: () => hasAnyActiveModel(ctx),
    hydrateAgentHistory: (projectId, agentId) => hydrateAgentHistory(ctx, projectId, agentId),
    connectProjectStream: (projectId) => connectProjectStream(ctx, projectId),
    refreshLiveProject: (projectId) => refreshLiveProject(ctx, projectId),
    refreshWorkspaceDiff: (agentId, opts) => refreshWorkspaceDiff(ctx, agentId, opts),
    clearPendingDiffRefresh: (agentId) => clearPendingDiffRefresh(ctx, agentId),
    loadWorkspaceTree: (agentId, subPath, depth) => loadWorkspaceTree(ctx, agentId, subPath, depth),
    refreshSwarmSession: (agentId) => refreshSwarmSession(ctx, agentId),
    refreshRuntimeSettings: () => refreshRuntimeSettings(ctx),
    refreshProjectKnowledge: (projectId) => refreshProjectKnowledge(ctx, projectId),
    openWorkbenchTab: (agentId, spec) => openWorkbenchTab(ctx, agentId, spec),
    startNewChatDraft: (projectId) => startNewChatDraft(ctx, projectId),
    setDraftProject: (projectId) => setDraftProject(ctx, projectId),
    inspectProjectGit: (projectId, force) => inspectProjectGit(ctx, projectId, force),
    createStandaloneChat: (opts) => createStandaloneChat(ctx, opts),
    createAgent: (input) => createAgent(ctx, input),
    createNewChat: (projectId, opts) => createNewChat(ctx, projectId, opts),
    renameAgent: (agentId, displayName) => renameAgent(ctx, agentId, displayName),
    abortActiveRun: (agentId) => abortActiveRun(ctx, agentId),
    sendPrompt: (text, opts) => sendPrompt(ctx, text, opts),
    submitUserChoice: (agentId, key, answer) => submitUserChoice(ctx, agentId, key, answer),
    dispatchPromptViaRemoteHost: (input) => dispatchPromptViaRemoteHost(ctx, input),
    notifyInBackground: (title, body) => notifyInBackground(ctx, title, body),
    scheduleWorkspaceSnapshotPersist: () => scheduleWorkspaceSnapshotPersist(ctx),
    flushWorkspaceSnapshot: () => flushWorkspaceSnapshot(ctx),
    initUpdaterOnBootstrap: () => initUpdaterOnBootstrap(ctx),
    verifyOrRebindDaemonConnection: () => verifyOrRebindDaemonConnection(ctx)
  };
  return ctx;
}
