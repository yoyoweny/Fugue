import type { EventEnvelope } from '@fugue/protocol';
import type {
  DaemonConnectionInfo,
  DaemonGatewayClient,
  EventStreamSubscription
} from '../../services/daemon-client';
import {
  createTauriUpdaterClient,
  openExternalUrl,
  type UpdaterClient
} from '../../services/updater-client';
import { buildDemoTurnCompletionPatch, runDemoStreamingTurn } from '../demo-simulator';
import { reconcileMessagesByAgent } from '../helpers/message-hydration';
import { ownRecordGet, setOwnRecordValue } from '../helpers/preferences-storage';
import { StreamDeltaBatcher } from '../stream-buffer';
import type { WorkbenchDataset } from '../workbench-types';
import { deriveAcpHealthMap } from './acp-slice';
import {
  bootstrap as runBootstrap,
  hydrateLiveSession as runHydrateLiveSession,
  rebindDaemonConnection as runRebindDaemonConnection,
  restartDaemon as runRestartDaemon,
  verifyOrRebindDaemonConnection as runVerifyOrRebindDaemonConnection
} from './bootstrap-slice';
import type { PendingDiffRefreshEntry, WorkbenchStoreContext } from './context';
import { clearPendingDiffRefresh } from './projects-workspace-ops';
import {
  clearUpdateCheckTimers,
  flushWorkspaceSnapshot,
  scheduleWorkspaceSnapshotPersist
} from './settings-updates-slice';
import { reportAsyncInstallError as applyAsyncInstallError } from './settings-updater';
import { createWorkbenchStoreContext } from './store-context-factory';
import {
  buildInitialWorkbenchState,
  defaultCleanupNativeResources
} from './store-initial-state';
import { applyStreamBatches, hydrateAgentHistory, ingestEnvelope } from './stream-events-slice';
import {
  INITIAL_UPDATE_CHECK_DELAY_MS,
  PERIODIC_UPDATE_CHECK_INTERVAL_MS,
  WORKSPACE_DIFF_DEBOUNCE_MS,
  type StoreListener,
  type SystemAlertItem,
  type WorkbenchState,
  type WorkbenchStoreOptions
} from './types';

const SYSTEM_ALERT_PRIORITY: Record<SystemAlertItem['kind'], number> = {
  'daemon-recovery': 0,
  'vault-recovery': 1,
  'history-error': 2
};

export class WorkbenchStoreBase {
  protected state: WorkbenchState;
  protected readonly listeners = new Set<StoreListener>();
  protected client: DaemonGatewayClient | undefined;
  protected activeSubscription: EventStreamSubscription | undefined;
  protected activeStreamProjectId: string | undefined;
  protected readonly batcher: StreamDeltaBatcher;
  protected readonly demoStreamTimers = new Set<ReturnType<typeof setTimeout>>();
  protected readonly hydratedAgents = new Set<string>();
  protected readonly promptByRunId = new Map<string, string>();
  protected readonly runStartedAtByRunId = new Map<string, number>();
  protected readonly latestSeqByProject = new Map<string, number>();
  protected readonly seenUiActionKeys = new Set<string>();
  protected readonly remoteAgentIdByTargetKey = new Map<string, string>();
  protected readonly pendingDiffRefreshByAgent = new Map<string, PendingDiffRefreshEntry>();
  protected liveSessionBootstrappedAt = 0;
  protected composerInsertNonce = 0;
  protected updateNoticeNonce = 0;
  protected acpMutationEpoch = 0;
  protected updateChannelEpoch = 0;
  protected updaterClient: UpdaterClient;
  protected initialUpdateCheckTimer: ReturnType<typeof setTimeout> | undefined;
  protected periodicUpdateCheckTimer: ReturnType<typeof setInterval> | undefined;
  protected snapshotSaveTimer: ReturnType<typeof setTimeout> | undefined;
  protected diffUndoTimer: ReturnType<typeof setTimeout> | undefined;
  protected disposed = false;
  protected readonly ctx: WorkbenchStoreContext;

  private readonly handleBeforeUnload = (): void => {
    flushWorkspaceSnapshot(this.ctx);
  };

  constructor(initialDataset?: WorkbenchDataset, options?: WorkbenchStoreOptions) {
    this.updaterClient = options?.updaterClient ?? createTauriUpdaterClient();
    const snapshotStorage = options?.snapshotStorage;

    this.state = buildInitialWorkbenchState(
      initialDataset,
      options,
      this.updaterClient,
      snapshotStorage
    );

    this.batcher = new StreamDeltaBatcher({
      onFlush: (batches) => applyStreamBatches(this.ctx, batches),
      flushIntervalMs: 24,
      backgroundFlushIntervalMs: 96,
      isForegroundAgent: (agentId) => agentId === this.state.activeAgentId
    });

    this.ctx = createWorkbenchStoreContext({
      getState: () => this.state,
      setState: (updater) => this.setState(updater),
      setStateSilent: (next) => {
        if (this.disposed) return;
        this.state = next;
      },
      getClient: () => this.client,
      setClient: (client) => {
        this.client = client;
      },
      isDisposed: () => this.disposed,
      setDisposed: (disposed) => {
        this.disposed = disposed;
      },
      getLiveSessionBootstrappedAt: () => this.liveSessionBootstrappedAt,
      setLiveSessionBootstrappedAt: (ts) => {
        this.liveSessionBootstrappedAt = ts;
      },
      nextComposerInsertNonce: () => ++this.composerInsertNonce,
      nextUpdateNoticeNonce: () => ++this.updateNoticeNonce,
      getAcpMutationEpoch: () => this.acpMutationEpoch,
      bumpAcpMutationEpoch: () => ++this.acpMutationEpoch,
      getUpdateChannelEpoch: () => this.updateChannelEpoch,
      bumpUpdateChannelEpoch: () => ++this.updateChannelEpoch,
      isStaleHistoricalEnvelope: (envelope, prevSeq) =>
        this.isStaleHistoricalEnvelope(envelope, prevSeq),
      batcher: this.batcher,
      demoStreamTimers: this.demoStreamTimers,
      hydratedAgents: this.hydratedAgents,
      promptByRunId: this.promptByRunId,
      runStartedAtByRunId: this.runStartedAtByRunId,
      latestSeqByProject: this.latestSeqByProject,
      seenUiActionKeys: this.seenUiActionKeys,
      remoteAgentIdByTargetKey: this.remoteAgentIdByTargetKey,
      pendingDiffRefreshByAgent: this.pendingDiffRefreshByAgent,
      getActiveSubscription: () => this.activeSubscription,
      setActiveSubscription: (sub) => {
        this.activeSubscription = sub;
      },
      getActiveStreamProjectId: () => this.activeStreamProjectId,
      setActiveStreamProjectId: (id) => {
        this.activeStreamProjectId = id;
      },
      getUpdaterClient: () => this.updaterClient,
      setUpdaterClientRef: (client) => {
        this.updaterClient = client;
      },
      getInitialUpdateCheckTimer: () => this.initialUpdateCheckTimer,
      setInitialUpdateCheckTimer: (timer) => {
        this.initialUpdateCheckTimer = timer;
      },
      getPeriodicUpdateCheckTimer: () => this.periodicUpdateCheckTimer,
      setPeriodicUpdateCheckTimer: (timer) => {
        this.periodicUpdateCheckTimer = timer;
      },
      getSnapshotSaveTimer: () => this.snapshotSaveTimer,
      setSnapshotSaveTimer: (timer) => {
        this.snapshotSaveTimer = timer;
      },
      getDiffUndoTimer: () => this.diffUndoTimer,
      setDiffUndoTimer: (timer) => {
        this.diffUndoTimer = timer;
      },
      openExternalUrlImpl: options?.openExternalUrl ?? ((url) => openExternalUrl(url)),
      cleanupNativeResourcesImpl: options?.cleanupNativeResources ?? defaultCleanupNativeResources,
      initialUpdateCheckDelayMs:
        options?.initialUpdateCheckDelayMs ?? INITIAL_UPDATE_CHECK_DELAY_MS,
      periodicUpdateCheckIntervalMs:
        options?.periodicUpdateCheckIntervalMs ?? PERIODIC_UPDATE_CHECK_INTERVAL_MS,
      workspaceDiffDebounceMs: Math.max(
        0,
        options?.workspaceDiffDebounceMs ?? WORKSPACE_DIFF_DEBOUNCE_MS
      ),
      snapshotStorage,
      snapshotDebounceMs: Math.max(0, options?.snapshotDebounceMs ?? 250),
      getProjectCursors: () => this.getProjectCursors(),
      simulateDemoStreamingTurn: (projectId, agentId, turn, prompt, runId) =>
        this.simulateDemoStreamingTurn(projectId, agentId, turn, prompt, runId),
      resetConnectionTransport: () => this.resetConnectionTransport(),
      ingestEnvelope: (envelope) => this.ingestEnvelope(envelope),
      upsertSystemAlert: (alert) => this.upsertSystemAlert(alert),
      dismissSystemAlert: (id) => this.dismissSystemAlert(id)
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
    return runBootstrap(this.ctx);
  }

  async restartDaemon(): Promise<void> {
    return runRestartDaemon(this.ctx);
  }

  async rebindDaemonConnection(connection: DaemonConnectionInfo): Promise<void> {
    return runRebindDaemonConnection(this.ctx, connection);
  }

  async verifyOrRebindDaemonConnection(): Promise<void> {
    return runVerifyOrRebindDaemonConnection(this.ctx);
  }

  async retryLoadAgentHistory(projectId: string, agentId: string): Promise<void> {
    return hydrateAgentHistory(this.ctx, projectId, agentId);
  }

  reportAsyncInstallError(message: string): void {
    applyAsyncInstallError(this.ctx, message);
  }

  upsertSystemAlert(alert: SystemAlertItem): void {
    this.setState((prev) => {
      const next = [...prev.systemAlerts.filter((item) => item.id !== alert.id), alert].sort(
        (a, b) => SYSTEM_ALERT_PRIORITY[a.kind] - SYSTEM_ALERT_PRIORITY[b.kind]
      );
      return { ...prev, systemAlerts: next };
    });
  }

  dismissSystemAlert(id: SystemAlertItem['id']): void {
    if (!this.state.systemAlerts.some((item) => item.id === id)) return;
    this.setState((prev) => ({
      ...prev,
      systemAlerts: prev.systemAlerts.filter((item) => item.id !== id)
    }));
  }

  protected async hydrateLiveSession(
    client: DaemonGatewayClient,
    connection: DaemonConnectionInfo,
    source: 'desktop-ipc' | 'env'
  ): Promise<void> {
    return runHydrateLiveSession(this.ctx, client, connection, source);
  }

  applyEnvelope(envelope: EventEnvelope): void {
    this.ingestEnvelope(envelope);
  }

  ingestEnvelope(envelope: EventEnvelope): void {
    ingestEnvelope(this.ctx, envelope);
  }

  flushStreamDeltas(): void {
    this.batcher.flushNow();
  }

  getProjectCursors(): Record<string, number> {
    const merged: Record<string, number> = { ...this.state.lastSeenSeqByProject };
    for (const [projId, seq] of this.latestSeqByProject.entries()) {
      setOwnRecordValue(merged, projId, Math.max(ownRecordGet(merged, projId) ?? 0, seq));
    }
    return merged;
  }

  dispose(): void {
    if (this.snapshotSaveTimer !== undefined) {
      flushWorkspaceSnapshot(this.ctx);
    }
    this.disposed = true;
    this.acpMutationEpoch += 1;
    this.client = undefined;
    this.listeners.clear();
    if (this.snapshotSaveTimer !== undefined) {
      clearTimeout(this.snapshotSaveTimer);
      this.snapshotSaveTimer = undefined;
    }
    if (this.diffUndoTimer !== undefined) {
      clearTimeout(this.diffUndoTimer);
      this.diffUndoTimer = undefined;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('beforeunload', this.handleBeforeUnload);
    }
    clearUpdateCheckTimers(this.ctx);
    clearPendingDiffRefresh(this.ctx);
    this.activeSubscription?.close();
    this.activeSubscription = undefined;
    this.activeStreamProjectId = undefined;
    this.batcher.dispose();
    for (const timer of this.demoStreamTimers) {
      clearTimeout(timer);
    }
    this.demoStreamTimers.clear();
  }

  protected resetConnectionTransport(): void {
    this.acpMutationEpoch += 1;
    this.client = undefined;
    clearPendingDiffRefresh(this.ctx);
    this.batcher.reset();
    this.activeSubscription?.close();
    this.activeSubscription = undefined;
    this.activeStreamProjectId = undefined;
    this.hydratedAgents.clear();
    this.promptByRunId.clear();
    this.runStartedAtByRunId.clear();
    this.latestSeqByProject.clear();
    for (const timer of this.demoStreamTimers) {
      clearTimeout(timer);
    }
    this.demoStreamTimers.clear();
  }

  protected isStaleHistoricalEnvelope(envelope: EventEnvelope, prevLastSeenSeq: number): boolean {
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

  protected simulateDemoStreamingTurn(
    projectId: string,
    agentId: string,
    turn: number,
    prompt: string,
    runId: string
  ): void {
    if (this.disposed) {
      return;
    }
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

  protected setState(updater: (prev: WorkbenchState) => WorkbenchState): void {
    if (this.disposed) {
      return;
    }
    const prev = this.state;
    let next = updater(prev);
    if (next === prev) {
      return;
    }
    if (next.messages !== prev.messages && next.messagesByAgent === prev.messagesByAgent) {
      const reconciled = reconcileMessagesByAgent(prev.messagesByAgent, next.messages);
      if (reconciled !== prev.messagesByAgent) {
        next = { ...next, messagesByAgent: reconciled, messagesByAgentId: reconciled };
      }
    } else if (next.messagesByAgent !== next.messagesByAgentId) {
      const synced =
        next.messagesByAgent !== prev.messagesByAgent
          ? next.messagesByAgent
          : next.messagesByAgentId;
      next = { ...next, messagesByAgent: synced, messagesByAgentId: synced };
    }
    if (next.acpAgents !== prev.acpAgents) {
      next = { ...next, acpHealthById: deriveAcpHealthMap(next.acpAgents) };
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
      scheduleWorkspaceSnapshotPersist(this.ctx);
    }
    for (const listener of this.listeners) {
      listener();
    }
  }
}
