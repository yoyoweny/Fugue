import type {
  AgentEventPayload,
  AgentInstanceSummary,
  AgentLifecycleState,
  AgentUpdateConfigRpcParams,
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember,
  EventEnvelope,
  PersistedPendingApproval,
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  SessionGetHistoryRpcResult,
  SessionSearchMessagesRpcParams,
  SessionSearchMessagesRpcResult,
  UserChoiceRequest,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  OrchestratorStore,
  type InterruptedAgentClaim,
  type OrchestratorStoreOptions
} from '../store.js';
import type { LiveAcpHandleOverlay } from '../store/history-builder.js';
import {
  claimInterruptedWorkspaceAgents,
  createWorkspaceAgent,
  deleteWorkspaceAgent,
  deleteWorkspaceProject,
  ensureGeneralWorkspaceProject,
  inspectWorkspaceProjectGit,
  listWorkspaceProjectAgents,
  listWorkspaceProjects,
  registerWorkspaceProject,
  renameWorkspaceProject,
  resetStaleWorkspaceAgents,
  updateWorkspaceAgentConfig,
  updateWorkspaceAgentLifecycleState,
  updateWorkspaceAgentWorktree
} from './agent-project-service.js';
import {
  emitGroupStallWatchdogPulse,
  listGroupBoardMessageHistory,
  postGroupBoardMessage,
  readGroupUnreadBoardMessages
} from './collab-board.js';
import {
  formOrUpdateCollabGroupRecord,
  listCollabGroupMemberRecords,
  listProjectCollabGroupRecords
} from './collab-service.js';
import {
  buildDynamicCollabSnapshotForAgent,
  buildGroupSnapshotForAgent,
  buildSplitCollabContextForAgent,
  buildStaticCollabTopologyForAgent
} from './collab-snapshot.js';
import {
  createBlackboardTask,
  listGroupBlackboardTasks,
  updateBlackboardTaskStatus
} from './collab-tasks.js';
import {
  getOrchestratorAgentHistory,
  getOrchestratorLatestEventSeq,
  listOrchestratorEventsSince,
  recordOrchestratorEvent,
  searchOrchestratorMessages
} from './history-service.js';
import { StallWatchdog } from './stall-watchdog.js';
import type {
  AgentWakeupEvent,
  AgentWakeupHandler,
  CreateAgentParams,
  CreateTaskParams,
  EventEnvelopeListener,
  FormOrUpdateCollabGroupParams,
  LocalWorkspaceOrchestratorOptions,
  OrchestratorServiceDeps,
  PostBoardMessageParams,
  PostBoardMessageResult,
  SplitCollabContext,
  StallWatchdogOptions,
  StallWatchdogPulse,
  UpdateTaskStatusParams,
  UpdateTaskStatusResult,
  WorkspaceOrchestrator
} from './types.js';

/**
 * Layer 2 workspace isolation & intent-driven multi-agent collaboration orchestrator.
 *
 * Design invariant: agents are independent solo instances by default. Only agents
 * explicitly enrolled in a dynamic CollabGroup receive group snapshots, blackboard
 * task DAG orchestration, and targeted @mention wakeups.
 */
export class LocalWorkspaceOrchestrator implements WorkspaceOrchestrator {
  readonly store: OrchestratorStore;
  private readonly ownsStore: boolean;
  private readonly nowFn: () => number;
  private readonly wakeupHandlers = new Set<AgentWakeupHandler>();
  private readonly eventListeners = new Set<EventEnvelopeListener>();
  private readonly workspaceChangedListeners = new Set<(agentId: string) => void | Promise<void>>();
  private readonly serviceDeps: OrchestratorServiceDeps;

  constructor(options: LocalWorkspaceOrchestratorOptions = {}) {
    if (options.store) {
      this.store = options.store;
      this.ownsStore = false;
    } else {
      const storeOpts: OrchestratorStoreOptions = { dbPath: options.dbPath ?? ':memory:' };
      this.store = new OrchestratorStore(storeOpts);
      this.ownsStore = true;
    }
    this.nowFn = options.now ?? (() => Date.now());
    if (options.onWakeup) {
      this.wakeupHandlers.add(options.onWakeup);
    }
    this.serviceDeps = {
      store: this.store,
      nowFn: this.nowFn,
      emitEvent: (envelope) => this.emitEvent(envelope),
      dispatchWakeups: (wakeups) => this.dispatchWakeups(wakeups)
    };
  }

  close(): void {
    if (this.ownsStore) this.store.close();
  }

  onWakeup(handler: AgentWakeupHandler): () => void {
    this.wakeupHandlers.add(handler);
    return () => { this.wakeupHandlers.delete(handler); };
  }

  onEvent(listener: EventEnvelopeListener): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  onAgentWorkspaceChanged(listener: (agentId: string) => void | Promise<void>): () => void {
    this.workspaceChangedListeners.add(listener);
    return () => { this.workspaceChangedListeners.delete(listener); };
  }

  private notifyAgentWorkspaceChanged(agentId: string): Promise<void> {
    if (this.workspaceChangedListeners.size === 0) return Promise.resolve();
    return Promise.all(
      [...this.workspaceChangedListeners].map((fn) => Promise.resolve(fn(agentId)).catch(() => undefined))
    ).then(() => undefined);
  }

  private emitEvent(envelope: EventEnvelope): void {
    for (const listener of this.eventListeners) listener(envelope);
  }

  private async dispatchWakeups(wakeups: readonly AgentWakeupEvent[]): Promise<void> {
    if (wakeups.length === 0 || this.wakeupHandlers.size === 0) return;
    for (const event of wakeups) {
      for (const handler of this.wakeupHandlers) await handler(event);
    }
  }

  async registerProject(name: string, workspaceRoot: string): Promise<ProjectWorkspace> {
    return registerWorkspaceProject(this.serviceDeps, name, workspaceRoot);
  }
  async ensureGeneralWorkspace(workspaceRoot: string): Promise<ProjectWorkspace> {
    return ensureGeneralWorkspaceProject(this.serviceDeps, workspaceRoot);
  }
  async getProject(projectId: string): Promise<ProjectWorkspace | undefined> {
    return this.store.getProject(projectId);
  }
  async listProjects(options?: { includeGeneral?: boolean }): Promise<ProjectWorkspace[]> {
    return listWorkspaceProjects(this.serviceDeps, options);
  }
  renameProject(projectId: string, name: string): ProjectWorkspace {
    return renameWorkspaceProject(this.serviceDeps, projectId, name);
  }
  deleteProject(projectId: string): boolean {
    const projectAgents = this.store.listProjectAgents(projectId.trim());
    const deleted = deleteWorkspaceProject(this.serviceDeps, projectId);
    if (deleted) {
      for (const agent of projectAgents) {
        void this.notifyAgentWorkspaceChanged(agent.agentId);
      }
    }
    return deleted;
  }
  async inspectProjectGit(projectId: string): Promise<ProjectInspectGitRpcResult> {
    return inspectWorkspaceProjectGit(this.serviceDeps, projectId);
  }

  async createAgent(params: CreateAgentParams): Promise<AgentInstanceSummary> {
    return createWorkspaceAgent(this.serviceDeps, params);
  }
  async getAgent(agentId: string): Promise<AgentInstanceSummary | undefined> {
    return this.store.getAgent(agentId);
  }
  async listProjectAgents(projectId: string): Promise<AgentInstanceSummary[]> {
    return listWorkspaceProjectAgents(this.serviceDeps, projectId);
  }
  async updateAgentLifecycleState(
    agentId: string,
    lifecycleState: AgentLifecycleState
  ): Promise<AgentInstanceSummary> {
    return updateWorkspaceAgentLifecycleState(this.serviceDeps, agentId, lifecycleState);
  }
  async updateAgentWorktree(
    agentId: string,
    params: {
      isolationMode: WorkspaceIsolationMode;
      worktreePath?: string | null;
      worktreeBranch?: string | null;
    }
  ): Promise<AgentInstanceSummary> {
    const updated = updateWorkspaceAgentWorktree(this.serviceDeps, agentId, params);
    await this.notifyAgentWorkspaceChanged(updated.agentId);
    return updated;
  }
  updateAgentConfig(params: AgentUpdateConfigRpcParams): AgentInstanceSummary {
    const prev = this.store.getAgent(params.agentId.trim());
    const updated = updateWorkspaceAgentConfig(this.serviceDeps, params);
    if (
      prev &&
      (prev.isolationMode !== updated.isolationMode || prev.worktreePath !== updated.worktreePath)
    ) {
      void this.notifyAgentWorkspaceChanged(updated.agentId);
    }
    return updated;
  }
  resetStaleAgentStates(): number { return resetStaleWorkspaceAgents(this.serviceDeps); }
  claimInterruptedAgents(): InterruptedAgentClaim[] { return claimInterruptedWorkspaceAgents(this.serviceDeps); }
  deleteAgent(agentId: string): boolean {
    const deleted = deleteWorkspaceAgent(this.serviceDeps, agentId);
    if (deleted) void this.notifyAgentWorkspaceChanged(agentId.trim());
    return deleted;
  }

  async formOrUpdateCollabGroup(params: FormOrUpdateCollabGroupParams): Promise<CollabGroup> {
    return formOrUpdateCollabGroupRecord(this.serviceDeps, params);
  }
  async getCollabGroup(groupId: string): Promise<CollabGroup | undefined> {
    return this.store.getCollabGroup(groupId);
  }
  async listProjectCollabGroups(
    projectId: string,
    status?: 'active' | 'archived'
  ): Promise<CollabGroup[]> {
    return listProjectCollabGroupRecords(this.store, projectId, status);
  }
  async listCollabGroupMembers(groupId: string): Promise<CollabGroupMember[]> {
    return listCollabGroupMemberRecords(this.store, groupId);
  }

  async buildStaticCollabTopologyForAgent(agentId: string): Promise<string | undefined> {
    return buildStaticCollabTopologyForAgent(this.store, agentId);
  }
  async buildDynamicCollabSnapshotForAgent(agentId: string): Promise<string | undefined> {
    return buildDynamicCollabSnapshotForAgent(this.store, agentId);
  }
  async buildSplitCollabContextForAgent(agentId: string): Promise<SplitCollabContext> {
    return buildSplitCollabContextForAgent(this.store, agentId);
  }
  async buildGroupSnapshotForAgent(agentId: string): Promise<string | undefined> {
    return buildGroupSnapshotForAgent(this.store, agentId);
  }

  async createTask(params: CreateTaskParams): Promise<BlackboardTask> {
    return createBlackboardTask(this.serviceDeps, params);
  }
  async listGroupTasks(groupId: string): Promise<BlackboardTask[]> {
    return listGroupBlackboardTasks(this.serviceDeps, groupId);
  }
  async updateTaskStatus(params: UpdateTaskStatusParams): Promise<UpdateTaskStatusResult> {
    return updateBlackboardTaskStatus(this.serviceDeps, params);
  }

  async postBoardMessage(params: PostBoardMessageParams): Promise<PostBoardMessageResult> {
    return postGroupBoardMessage(this.serviceDeps, params);
  }
  async readUnreadBoardMessages(
    groupId: string,
    agentId: string,
    advanceCursor = true
  ): Promise<BoardMessage[]> {
    return readGroupUnreadBoardMessages(this.serviceDeps, groupId, agentId, advanceCursor);
  }
  listGroupBoardMessages(
    groupId: string,
    options?: { afterSeq?: number; limit?: number }
  ): BoardMessage[] {
    return listGroupBoardMessageHistory(this.serviceDeps, groupId, options);
  }
  async listBoardMessages(
    groupId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): Promise<BoardMessage[]> {
    return this.listGroupBoardMessages(groupId, opts);
  }

  recordEvent<T extends AgentEventPayload>(params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }): EventEnvelope<T> {
    return recordOrchestratorEvent(this.serviceDeps, params);
  }
  getAgentHistory(
    projectId: string,
    agentId: string,
    options?: {
      limit?: number;
      beforeMessageId?: string;
      livePendingApprovals?: readonly PersistedPendingApproval[];
      livePendingChoices?: readonly UserChoiceRequest[];
      liveAcpHandle?: LiveAcpHandleOverlay;
    }
  ): SessionGetHistoryRpcResult {
    return getOrchestratorAgentHistory(this.serviceDeps, projectId, agentId, options);
  }
  searchMessages(params: SessionSearchMessagesRpcParams): SessionSearchMessagesRpcResult {
    return searchOrchestratorMessages(this.serviceDeps, params);
  }
  listEventsSince(projectId: string, lastSeenSeq: number, limit?: number): EventEnvelope[] {
    return listOrchestratorEventsSince(this.serviceDeps, projectId, lastSeenSeq, limit);
  }
  getLatestEventSeq(projectId: string): number {
    return getOrchestratorLatestEventSeq(this.serviceDeps, projectId);
  }

  /** @internal Emits a stall watchdog pulse directly to the lead agent without waking peers. */
  async emitStallWatchdogPulse(params: {
    group: CollabGroup;
    leadMember: CollabGroupMember;
    incompleteTasks: BlackboardTask[];
    content: string;
    timestamp: number;
  }): Promise<StallWatchdogPulse> {
    return emitGroupStallWatchdogPulse(this.serviceDeps, params);
  }

  createStallWatchdog(options?: StallWatchdogOptions): StallWatchdog {
    return new StallWatchdog(this, options);
  }
}
