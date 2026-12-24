import type { AcpBridgeDiscoveredMetadata, AcpProcessPool } from '@fugue/bridges';
import type { ApprovalRequest, DynamicTokenEstimator } from '@fugue/core';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import {
  normalizeReasoningEffort, type AccessClearanceTier, type AgentForkRpcParams,
  type AgentInstanceSummary, type BridgeStatusSummary, type CanonicalMessage, type ModelProfile,
  type ReasoningEffortLevel, type SessionAbortRpcParams, type SessionAbortRpcResult,
  type SessionAnswerChoiceRpcParams, type SessionAnswerChoiceRpcResult,
  type SessionApproveToolRpcParams, type SessionApproveToolRpcResult,
  type SessionCompactRpcParams, type SessionCompactRpcResult,
  type SessionRewindToMessageRpcParams, type SessionRewindToMessageRpcResult,
  type SessionSendRpcParams, type SessionSendRpcResult, type SessionSideChatRpcParams,
  type SessionSideChatRpcResult, type Tier0AnchorStore, type TraceRecorder, type UserChoiceRequest
} from '@fugue/protocol';
import type { BrowserBridgeDriver } from '@fugue/tools';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import type { InMemoryFileLeaseCoordinator } from '../file-lease.js';
import type { ForkRewindService } from '../fork-rewind-service.js';
import {
  createMcpMemoryHostContext, revokeAndEvictForModel, revokeAndEvictForProject,
  revokeAndEvictForShareMemoryDisabled, revokeAndEvictOnAgentModelChange,
  type McpMemoryEndpointConfig, type McpMemoryHttpHandlerDeps, type McpMemoryTokenRegistry
} from '../mcp-memory/index.js';
import { OrchestratorValidationError, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type {
  CrossProjectPeerAccessRequest,
  PeerMessageDeliveryParams,
  PeerMessageDeliveryResult
} from '../peer-tools.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type { SkillsManager } from '../skills-manager.js';
import type { InterruptedAgentClaim, LiveAcpHandleOverlay } from '../store.js';
import type { SwarmEngine, SwarmSessionHostBridge } from '../swarm-engine.js';
import type { GitWorktreeManager } from '../worktree-manager.js';
import { runAutoResumeInterruptedAgents } from './auto-resume.js';
import { dedupeTiers } from './clearance-guard.js';
import {
  compactAgentSession,
  generateShortTextCompletion,
  runAgentSideChat
} from './compaction-service.js';
import { createWiredForkRewindService } from './fork-rewind-wiring.js';
import { createSessionHostCoordinator, type SessionHostCoordinator } from './host-deps.js';
import { createSessionHostState, type SessionHostState } from './host-state.js';
import {
  deliverSwarmInboxMessage,
  handleOrchestratorWakeup,
  runSessionAgent,
  sendSessionPrompt
} from './inbox-steerer.js';
import { answerSessionUserChoice, resolveSessionToolApproval } from './interaction-bridge.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import { stageRemoteSyncMessagesDuringActiveRun } from './message-merge.js';
import {
  ensureCrossProjectPeerAccessForAgent,
  grantPeerAccessForAgent,
  hasPeerAccessGrantForAgent,
  listPeerAccessGrantsForAgent,
  revokePeerAccessForAgent
} from './peer-access.js';
import { deliverPeerMessage } from './peer-messenger.js';
import { syncAgentCollabSnapshotForHost } from './run-lifecycle.js';
import {
  assertAgentInProject,
  cleanupAgentSessionState,
  resolveLiveAcpHandleOverlay
} from './session-state.js';
import type {
  AgentRunSummary,
  AgentSessionHostOptions,
  AutoResumeInterruptedAgentsOptions,
  AutoResumeInterruptedAgentsResult,
  BridgeRegistrationMetadata,
  BridgedAgentEngineType,
  SessionBridge,
  SessionSyncCollabResult
} from './types.js';

/**
 * Layer 2 <-> Layer 3 runtime session host bridging `LocalWorkspaceOrchestrator`,
 * `InMemoryFileLeaseCoordinator`, `TemporalKnowledgeEngine`, `Tier0AnchorStore`,
 * and Layer-3 `AgentRuntime` instances (`NativeRuntimeKernel` or custom factories).
 */
export class AgentSessionHost implements SwarmSessionHostBridge {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly fileLease: InMemoryFileLeaseCoordinator;
  readonly resourceGovernor: AdaptiveResourceGovernor;
  readonly acpProcessPool: AcpProcessPool;
  readonly mcpMemoryTokens: McpMemoryTokenRegistry;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;

  private readonly state: SessionHostState;
  private readonly coord: SessionHostCoordinator;
  private readonly forkRewind: ForkRewindService;
  private readonly unsubscribeWakeup: () => void;
  private readonly unsubscribeWorkspaceChanged: () => void;

  constructor(options: AgentSessionHostOptions) {
    this.state = createSessionHostState(options);
    this.orchestrator = this.state.orchestrator;
    this.fileLease = this.state.fileLease;
    this.resourceGovernor = this.state.resourceGovernor;
    this.acpProcessPool = this.state.acpProcessPool;
    this.mcpMemoryTokens = this.state.mcpMemoryTokens;
    this.knowledge = this.state.knowledge;
    this.anchors = this.state.anchors;
    this.trace = this.state.trace;

    this.coord = createSessionHostCoordinator(this.state, this);
    this.forkRewind = createWiredForkRewindService({
      orchestrator: this.state.orchestrator,
      anchors: this.state.anchors,
      trace: this.state.trace,
      nowFn: this.state.nowFn,
      getWorktreeManager: () => this.state.worktreeManager,
      getCheckpointManager: () => this.state.checkpointManager,
      getOrCreateSession: (agentId) => this.coord.getOrCreateSession(agentId),
      abortAgent: (abortParams) => this.abortAgent(abortParams),
      waitForAgentIdle: (agentId) => this.waitForAgentIdle(agentId),
      evictBridgeSessions: (agentId) => this.evictBridgeSessions(agentId)
    });

    this.unsubscribeWakeup = this.orchestrator.onWakeup((event) => {
      handleOrchestratorWakeup(this.coord.inboxDeps(), event);
    });
    this.unsubscribeWorkspaceChanged = this.orchestrator.onAgentWorkspaceChanged((agentId) =>
      this.evictBridgeSessions(agentId)
    );
  }

  close(): void {
    if (this.state.closed) return;
    this.state.closed = true;
    this.unsubscribeWakeup();
    this.unsubscribeWorkspaceChanged();
    this.state.unsubscribePoolEntryRemoved();
    this.state.mcpMemoryTokens.revokeAll();
    for (const session of this.state.sessions.values()) {
      session.activeRun?.controller.abort(new Error('AgentSessionHost closed'));
    }
    this.state.pendingDirectoryScopes.clear();
    this.state.interactions.closeAll('Session host closed.');
    void this.disposeBridgePool();
  }

  async disposeBridgePool(): Promise<void> {
    this.state.mcpMemoryTokens.revokeAll();
    await Promise.all([
      this.state.acpProcessPool.dispose().catch(() => undefined),
      this.state.bridgeRegistry.disposeAll().catch(() => undefined)
    ]);
  }

  async evictBridgeSessions(agentId: string, engineType?: BridgedAgentEngineType): Promise<void> {
    this.state.mcpMemoryTokens.revokeForAgent(agentId, engineType);
    await Promise.all([
      this.state.acpProcessPool.evict(agentId, engineType).catch(() => undefined),
      this.state.bridgeRegistry.evictAgentSessions(agentId, engineType).catch(() => undefined)
    ]);
  }

  async evictBridgeEngine(engineType: BridgedAgentEngineType, replacedBridge?: SessionBridge): Promise<void> {
    this.state.mcpMemoryTokens.revokeForEngine(engineType);
    const targetBridge = replacedBridge ?? this.state.bridgeRegistry.get(engineType);
    await Promise.all([
      this.state.acpProcessPool.evictEngine(engineType).catch(() => undefined),
      targetBridge?.dispose?.().catch(() => undefined)
    ]);
  }

  attachMcpMemoryEndpoint(endpoint: McpMemoryEndpointConfig | undefined): void { this.state.mcpMemoryEndpoint = endpoint; }
  getMcpMemoryHostContext(serverVersion?: string): McpMemoryHttpHandlerDeps { return createMcpMemoryHostContext(this.state, serverVersion, this); }
  async invalidateShareCrossEngineMemory(): Promise<void> { await revokeAndEvictForShareMemoryDisabled(this.state); }
  async invalidateModelClearance(modelId: string): Promise<void> { await revokeAndEvictForModel(this.state, modelId); }
  async onAgentModelChanged(agentId: string, prevModelId: string, nextModelId: string): Promise<void> { await revokeAndEvictOnAgentModelChange(this.state, agentId, prevModelId, nextModelId); }

  getLiveAcpHandleOverlay(agentId: string): LiveAcpHandleOverlay | undefined {
    return resolveLiveAcpHandleOverlay({
      orchestrator: this.orchestrator, sessions: this.state.sessions,
      bridgeRegistry: this.state.bridgeRegistry, acpProcessPool: this.state.acpProcessPool, agentId
    });
  }

  getBridgeDiscoveredMetadata(engineType: BridgedAgentEngineType): AcpBridgeDiscoveredMetadata | undefined {
    return this.state.bridgeRegistry.getDiscoveredMetadata(engineType);
  }
  probeBridgeMetadata(engineType: BridgedAgentEngineType, options?: { cwd?: string; timeoutMs?: number }): Promise<AcpBridgeDiscoveredMetadata | undefined> {
    return this.state.bridgeRegistry.probeBridgeMetadata(engineType, options);
  }

  attachSwarmEngine(engine: SwarmEngine): void { this.state.swarmEngine = engine; }
  attachWorktreeManager(manager: GitWorktreeManager): void { this.state.worktreeManager = manager; }
  attachCheckpointManager(manager: WorkspaceCheckpointManager): void { this.state.checkpointManager = manager; }
  attachSkillsManager(manager: SkillsManager): void { this.state.skillsManager = manager; }
  attachBrowserDriver(driver: BrowserBridgeDriver): void { this.state.browserDriver = driver; }
  isAgentRunning(agentId: string): boolean { return Boolean(this.state.sessions.get(agentId)?.activeRun); }

  clearAgentInbox(agentId: string): void {
    const session = this.state.sessions.get(agentId);
    if (!session) return;
    session.inbox.length = 0;
    session.pendingSwarmWakeup = false;
    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
  }

  hasPendingHumanInteraction(agentIds: readonly string[]): boolean { return this.state.interactions.hasPendingHumanInteraction(agentIds); }
  async deliverSwarmMessage(projectId: string, agentId: string, messageText: string): Promise<{ launched: boolean; queued: boolean; runId?: string }> {
    return deliverSwarmInboxMessage(this.coord.inboxDeps(), projectId, agentId, messageText);
  }
  registerModelProfile(profile: ModelProfile): void { this.state.modelRegistry.set(profile.id, profile); void revokeAndEvictForModel(this.state, profile.id); }
  getTokenEstimatorForModel(modelId: string): DynamicTokenEstimator { return this.coord.getTokenEstimatorForModel(modelId); }
  registerBridge(bridge: SessionBridge, metadata?: BridgeRegistrationMetadata): void {
    const prev = this.state.bridgeRegistry.registerBridge(bridge, metadata);
    if (prev) void this.evictBridgeEngine(bridge.engineType, prev);
  }
  async unregisterBridge(engineType: BridgedAgentEngineType): Promise<void> {
    const prev = this.state.bridgeRegistry.unregisterBridge(engineType);
    await this.evictBridgeEngine(engineType, prev);
  }
  setFallbackModelId(modelId: string | undefined): void { this.state.bridgeRegistry.setFallbackModelId(modelId); }
  setBridgeFallbackModelId(engineType: BridgedAgentEngineType, modelId: string | null | undefined): void { this.state.bridgeRegistry.setBridgeFallbackModelId(engineType, modelId); }
  resetBridgeFallback(engineType?: BridgedAgentEngineType): void { this.state.bridgeRegistry.resetBridgeFallback(engineType); }
  setBridgeKnownAvailability(engineType: BridgedAgentEngineType, available: boolean): void { this.state.bridgeRegistry.setBridgeKnownAvailability(engineType, available); }
  async probeBridgeStatus(engineType: BridgedAgentEngineType, probeNow = true): Promise<BridgeStatusSummary> { return this.state.bridgeRegistry.probeBridgeStatus(engineType, probeNow); }
  async listBridgeStatuses(): Promise<BridgeStatusSummary[]> { return this.state.bridgeRegistry.listBridgeStatuses(); }
  private invalidateAgentHandles(agentId: string): void { try { this.orchestrator.store.invalidateEngineHandlesAfterTurn(agentId, 0, this.state.nowFn()); } catch { /* deleted */ } }
  setAgentModelProfile(agentId: string, profile: ModelProfile): void { this.state.agentModelOverrides.set(agentId, profile); this.invalidateAgentHandles(agentId); void this.evictBridgeSessions(agentId); }
  clearAgentModelProfile(agentId: string): Promise<void> { if (!this.state.agentModelOverrides.delete(agentId)) return Promise.resolve(); this.invalidateAgentHandles(agentId); return this.evictBridgeSessions(agentId); }

  setAgentReasoningEffort(agentId: string, effort: ReasoningEffortLevel | undefined): void {
    if (effort === undefined) {
      this.state.agentReasoningEfforts.delete(agentId);
      return;
    }
    const normalized = normalizeReasoningEffort(effort);
    if (!normalized) {
      throw new OrchestratorValidationError(`Unsupported reasoningEffort: ${String(effort)}`);
    }
    this.state.agentReasoningEfforts.set(agentId, normalized);
  }

  getAgentReasoningEffort(agentId: string): ReasoningEffortLevel | undefined {
    return this.coord.getAgentReasoningEffort(agentId);
  }

  async cleanupAgentSession(agentId: string): Promise<void> {
    this.state.activePeerAncestorsByAgent.delete(agentId);
    return cleanupAgentSessionState({
      agentId,
      orchestrator: this.orchestrator,
      sessions: this.state.sessions,
      interactions: this.state.interactions,
      pendingDirectoryScopes: this.state.pendingDirectoryScopes,
      swarmEngine: this.state.swarmEngine,
      peerDispatchQueues: this.state.peerDispatchQueues,
      agentModelOverrides: this.state.agentModelOverrides,
      agentClearanceOverrides: this.state.agentClearanceOverrides,
      agentReasoningEfforts: this.state.agentReasoningEfforts,
      activePeerDepthByAgent: this.state.activePeerDepthByAgent,
      anchors: this.anchors,
      revokeMcpMemoryTokens: (id) => { this.state.mcpMemoryTokens.revokeForAgent(id); },
      evictBridgeSessions: (id, engine) => this.evictBridgeSessions(id, engine)
    });
  }

  setProjectClearanceOverride(projectId: string, tiers: readonly AccessClearanceTier[] | undefined): void {
    if (tiers === undefined) this.state.projectClearanceOverrides.delete(projectId);
    else this.state.projectClearanceOverrides.set(projectId, dedupeTiers(tiers));
    void revokeAndEvictForProject(this.state, projectId);
  }

  setAgentClearanceOverride(agentId: string, tiers: readonly AccessClearanceTier[] | undefined): void {
    if (tiers === undefined) this.state.agentClearanceOverrides.delete(agentId);
    else this.state.agentClearanceOverrides.set(agentId, dedupeTiers(tiers));
    this.invalidateAgentHandles(agentId);
    void this.evictBridgeSessions(agentId);
  }

  resolveAllowedTiersForAgent(projectId: string, agentId: string, model: ModelProfile): AccessClearanceTier[] {
    return this.coord.resolveAllowedTiers(projectId, agentId, model);
  }

  getAgentMessages(agentId: string): CanonicalMessage[] {
    const session = this.state.sessions.get(agentId);
    if (session) return cloneCanonicalMessages(session.messages);
    return cloneCanonicalMessages(this.orchestrator.store.listAgentMessages(agentId));
  }

  reloadAgentMessagesFromStore(
    agentId: string,
    newlySyncedRemoteMessages?: readonly CanonicalMessage[]
  ): void {
    const session = this.state.sessions.get(agentId);
    if (!session) return;
    if (session.activeRun) {
      const prePersistedId = session.activeRun.prePersistedUserMessageId;
      const candidates =
        newlySyncedRemoteMessages && newlySyncedRemoteMessages.length > 0
          ? newlySyncedRemoteMessages
          : this.orchestrator.store
              .listAgentMessages(agentId)
              .filter((msg) => !prePersistedId || msg.id !== prePersistedId);
      stageRemoteSyncMessagesDuringActiveRun(session, candidates);
      return;
    }
    session.messages = cloneCanonicalMessages(this.orchestrator.store.listAgentMessages(agentId));
    if (session.pendingRemoteSyncMessages) session.pendingRemoteSyncMessages.length = 0;
  }

  getAgentFileHashTracker(agentId: string): Map<string, string> {
    return this.coord.getOrCreateSession(agentId).fileHashTracker;
  }

  getPendingInboxMessages(agentId: string): CanonicalMessage[] {
    const session = this.state.sessions.get(agentId);
    return session ? cloneCanonicalMessages(session.inbox) : [];
  }

  getAgentSessionAllowRules(agentId: string): string[] {
    const session = this.state.sessions.get(agentId);
    if (session) return [...session.sessionAllowRules];
    return this.orchestrator.store.getAgentSessionAllowRules(agentId);
  }

  listPendingApprovals(filter?: { projectId?: string; agentId?: string }): ApprovalRequest[] {
    return this.state.interactions.listPendingApprovals(filter);
  }

  listPendingChoices(filter?: { projectId?: string; agentId?: string }): UserChoiceRequest[] {
    return this.state.interactions.listPendingChoices(filter);
  }

  hasPendingApprovalsForGroup(groupId: string): boolean {
    const members = this.orchestrator.store.listCollabGroupMembers(groupId);
    if (members.length === 0) return false;
    return this.state.interactions.hasPendingHumanInteraction(members.map((m) => m.agentId));
  }

  async waitForRun(runId: string): Promise<AgentRunSummary | undefined> {
    return this.state.runPromises.get(runId);
  }

  async autoResumeInterruptedAgents(
    claims: readonly InterruptedAgentClaim[],
    options?: AutoResumeInterruptedAgentsOptions
  ): Promise<AutoResumeInterruptedAgentsResult> {
    return runAutoResumeInterruptedAgents(
      this.coord.autoResumeDeps((id) => this.isAgentRunning(id)),
      claims,
      options
    );
  }

  getActivePeerDepth(agentId: string): number { return this.state.activePeerDepthByAgent.get(agentId) ?? 0; }
  grantPeerAccess(agentId: string, grant: { targetAgentId?: string; targetProjectId?: string }): void {
    grantPeerAccessForAgent((id) => this.coord.getOrCreateSession(id), agentId, grant);
  }
  revokePeerAccess(agentId: string, grant?: { targetAgentId?: string; targetProjectId?: string }): void {
    revokePeerAccessForAgent(this.state.sessions, agentId, grant);
  }
  hasPeerAccessGrant(agentId: string, grant: { targetAgentId?: string; targetProjectId?: string }): boolean {
    return hasPeerAccessGrantForAgent(this.state.sessions, agentId, grant);
  }
  listPeerAccessGrants(agentId: string): string[] { return listPeerAccessGrantsForAgent(this.state.sessions, agentId); }

  async ensureCrossProjectPeerAccess(
    req: CrossProjectPeerAccessRequest
  ): Promise<{ allowed: boolean; reason?: string }> {
    return ensureCrossProjectPeerAccessForAgent(this.coord.peerAccessDeps(), req);
  }

  async rewindToMessage(params: SessionRewindToMessageRpcParams): Promise<SessionRewindToMessageRpcResult> { return this.forkRewind.rewindToMessage(params); }
  async forkAgent(params: AgentForkRpcParams): Promise<AgentInstanceSummary> { return this.forkRewind.forkAgent(params); }
  async sendPeerMessage(params: PeerMessageDeliveryParams): Promise<PeerMessageDeliveryResult> { return deliverPeerMessage(this.coord.peerMessengerDeps((id) => this.waitForAgentIdle(id)), params); }

  async waitForAgentIdle(agentId: string): Promise<void> {
    const session = this.state.sessions.get(agentId);
    if (!session) return;
    while (session.activeRun) {
      try { await session.activeRun.promise; } catch { /* Error already reported via onRunError / caller. */ }
    }
  }

  async syncAgentCollabSnapshot(projectId: string, agentId: string): Promise<SessionSyncCollabResult> { return syncAgentCollabSnapshotForHost(this.orchestrator, this.anchors, projectId, agentId); }
  async sendPrompt(params: SessionSendRpcParams): Promise<SessionSendRpcResult> { return sendSessionPrompt(this.coord.inboxDeps(), params); }
  async runAgent(params: SessionSendRpcParams): Promise<AgentRunSummary> { return runSessionAgent(this.coord.inboxDeps(), params); }
  async runSideChat(params: SessionSideChatRpcParams): Promise<SessionSideChatRpcResult> { return runAgentSideChat(this.coord.compactionDeps(), params); }
  async resolveToolApproval(params: SessionApproveToolRpcParams): Promise<SessionApproveToolRpcResult> { return resolveSessionToolApproval(this.coord.interactionBridgeDeps(), params); }
  async approveTool(params: SessionApproveToolRpcParams): Promise<SessionApproveToolRpcResult> { return this.resolveToolApproval(params); }
  async answerUserChoice(params: SessionAnswerChoiceRpcParams): Promise<SessionAnswerChoiceRpcResult> { return answerSessionUserChoice(this.coord.interactionBridgeDeps(), params); }
  async compactSession(params: SessionCompactRpcParams): Promise<SessionCompactRpcResult> { return compactAgentSession(this.coord.compactionDeps(), params); }
  async generateShortTextWithModel(
    prompt: string,
    options: { projectId: string; agentId?: string; modelId?: string }
  ): Promise<{ message: string; modelId: string } | null> { return generateShortTextCompletion(this.coord.compactionDeps(), prompt, options); }

  async abortAgent(params: SessionAbortRpcParams): Promise<SessionAbortRpcResult> {
    assertAgentInProject(this.orchestrator, params.projectId, params.agentId);
    const session = this.state.sessions.get(params.agentId);
    if (!session || !session.activeRun) return { ok: true, aborted: false };
    if (
      params.runId !== undefined &&
      session.activeRun.runId !== params.runId &&
      session.activeRun.nativeRunId !== params.runId
    ) {
      return { ok: true, aborted: false };
    }
    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
    session.activeRun.controller.abort(new Error('Run aborted via session.abort'));
    return { ok: true, aborted: true };
  }
}
