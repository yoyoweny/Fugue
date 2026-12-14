import { randomUUID } from 'node:crypto';
import type { BridgeDispatchParams, ExternalRuntimeBridge } from '@consumagent/bridges';
import {
  NativeRuntimeKernel,
  type AgentRunInput,
  type AgentRuntime,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type RuntimeKernelOptions
} from '@consumagent/core';
import { createKnowledgeTools, type TemporalKnowledgeEngine } from '@consumagent/knowledge';
import {
  resolveAllowedClearanceTiers,
  type AccessClearanceTier,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AnchoredStateCard,
  type CanonicalMessage,
  type EventEnvelope,
  type FileLeaseCoordinator,
  type InboxMessageDrainer,
  type ModelProfile,
  type ModelProviderAdapter,
  type PostToolVerificationHook,
  type ProjectWorkspace,
  type SandboxedTool,
  type SessionAbortRpcParams,
  type SessionAbortRpcResult,
  type SessionApproveToolRpcParams,
  type SessionApproveToolRpcResult,
  type SessionGoalAnchor,
  type SessionSendRpcParams,
  type SessionSendRpcResult,
  type Tier0AnchorStore,
  type TraceRecorder
} from '@consumagent/protocol';
import { createCollaborationTools } from './collab-tools.js';
import { InMemoryFileLeaseCoordinator } from './file-lease.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type AgentWakeupEvent,
  type LocalWorkspaceOrchestrator
} from './orchestrator.js';

export interface AgentRuntimeFactoryContext {
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  model: ModelProfile;
  allowedTiers: AccessClearanceTier[];
  tools: SandboxedTool[];
  approvalHandler: ApprovalHandler;
  fileLease: FileLeaseCoordinator;
  knowledge?: TemporalKnowledgeEngine;
  anchors: Tier0AnchorStore;
  trace: TraceRecorder;
}

export type AgentRuntimeFactory = (
  ctx: AgentRuntimeFactoryContext
) => AgentRuntime | Promise<AgentRuntime>;

export type ModelProfileResolver = (
  agent: AgentInstanceSummary
) => ModelProfile | Promise<ModelProfile>;

export type ProviderResolver = (
  agent: AgentInstanceSummary,
  model: ModelProfile
) => ModelProviderAdapter | Promise<ModelProviderAdapter>;

export type ToolSetFactory = (ctx: {
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  model: ModelProfile;
  allowedTiers: AccessClearanceTier[];
}) => SandboxedTool[] | Promise<SandboxedTool[]>;

export interface AgentRunSummary {
  projectId: string;
  agentId: string;
  runId: string;
  groupId?: string;
  events: EventEnvelope[];
  messages: CanonicalMessage[];
  finalLifecycleState: AgentLifecycleState;
}

export type BridgedAgentEngineType = Exclude<AgentEngineType, 'native'>;

export interface ModelProfileLookup {
  get(id: string): ModelProfile | undefined;
}

export interface AgentSessionHostOptions {
  orchestrator: LocalWorkspaceOrchestrator;
  /** Shared Layer-2 file lease coordinator; defaults to a fresh InMemoryFileLeaseCoordinator. */
  fileLease?: InMemoryFileLeaseCoordinator;
  /** Optional Layer-3 temporal knowledge engine for ACL-scoped KB tools and Tier-0 catalog maps. */
  knowledge?: TemporalKnowledgeEngine;
  /** Optional Tier-0 anchor store for persisting goal anchors, state cards, and collab snapshots. */
  anchors?: Tier0AnchorStore;
  /** Optional TraceRecorder forwarded to default NativeRuntimeKernel instances. */
  trace?: TraceRecorder;
  /** Default ModelProviderAdapter or per-agent resolver used to instantiate NativeRuntimeKernel. */
  provider?: ModelProviderAdapter | ProviderResolver;
  /** Optional pre-built shared AgentRuntime instance. */
  runtime?: AgentRuntime;
  /** Optional per-agent AgentRuntime factory (takes precedence over default NativeRuntimeKernel builder). */
  runtimeFactory?: AgentRuntimeFactory;
  /** Optional external runtime bridges (e.g. `bridge:opencode`, `bridge:codex`) for hybrid orchestration. */
  bridges?: Partial<Record<BridgedAgentEngineType, ExternalRuntimeBridge>>;
  /** Resolve ModelProfile dynamically per agent. */
  resolveModel?: ModelProfileResolver;
  /** ModelRegistry, map, or record of modelId -> ModelProfile used when resolveModel is omitted. */
  modelRegistry?:
    | ModelProfileLookup
    | ReadonlyMap<string, ModelProfile>
    | Record<string, ModelProfile>;
  /** Base sandboxed tools (e.g. createCoreToolSet()); Layer-2 collab & KB tools are merged automatically. */
  baseTools?: SandboxedTool[] | ToolSetFactory;
  /** Optional post-tool verification hooks forwarded to default NativeRuntimeKernel instances. */
  verificationHooks?: PostToolVerificationHook[];
  /** Optional extra NativeRuntimeKernel options (approvalHandler is always wired by AgentSessionHost). */
  kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  /** Optional project-level explicit KB clearance tier overrides. */
  projectClearanceOverrides?:
    | ReadonlyMap<string, readonly AccessClearanceTier[]>
    | Record<string, readonly AccessClearanceTier[]>;
  /** Optional agent-level explicit KB clearance tier overrides (highest precedence). */
  agentClearanceOverrides?:
    | ReadonlyMap<string, readonly AccessClearanceTier[]>
    | Record<string, readonly AccessClearanceTier[]>;
  /** Automatically launch a turn when an orchestrator wakeup arrives for a WAITING agent. Default: false. */
  autoStartOnWakeup?: boolean;
  /** Hook notified when a background run (sendPrompt or autoStartOnWakeup) rejects unexpectedly. */
  onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;
  /** Optional clock provider. */
  now?: () => number;
}

interface ActiveRunState {
  readonly runId: string;
  readonly projectId: string;
  readonly controller: AbortController;
  promise: Promise<AgentRunSummary>;
}

interface AgentSessionState {
  messages: CanonicalMessage[];
  readonly fileHashTracker: Map<string, string>;
  readonly inbox: CanonicalMessage[];
  activeRun?: ActiveRunState;
}

interface PendingApprovalEntry {
  readonly key: string;
  readonly request: ApprovalRequest;
  readonly promise: Promise<ApprovalDecision>;
  readonly resolve: (decision: ApprovalDecision) => void;
  settled: boolean;
  cleanupAbort?: () => void;
}

class InMemoryTier0AnchorStore implements Tier0AnchorStore {
  private readonly goals = new Map<string, SessionGoalAnchor>();
  private readonly cards = new Map<string, AnchoredStateCard>();
  private readonly snapshots = new Map<string, string>();

  async loadGoalAnchor(
    projectId: string,
    sessionId: string
  ): Promise<SessionGoalAnchor | undefined> {
    return this.goals.get(`${projectId}\0${sessionId}`);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    this.goals.set(`${projectId}\0${anchor.sessionId}`, anchor);
  }

  async loadStateCard(
    projectId: string,
    sessionId: string
  ): Promise<AnchoredStateCard | undefined> {
    return this.cards.get(`${projectId}\0${sessionId}`);
  }

  async saveStateCard(
    projectId: string,
    sessionId: string,
    card: AnchoredStateCard
  ): Promise<void> {
    this.cards.set(`${projectId}\0${sessionId}`, card);
  }

  async loadCollabGroupSnapshot(
    projectId: string,
    agentId: string
  ): Promise<string | undefined> {
    return this.snapshots.get(`${projectId}\0${agentId}`);
  }

  async saveCollabGroupSnapshot(
    projectId: string,
    agentId: string,
    markdown: string
  ): Promise<void> {
    this.snapshots.set(`${projectId}\0${agentId}`, markdown);
  }

  async clearCollabGroupSnapshot(projectId: string, agentId: string): Promise<void> {
    this.snapshots.delete(`${projectId}\0${agentId}`);
  }
}

const NOOP_TRACE_RECORDER: TraceRecorder = {
  async appendEvent(): Promise<void> {
    // Authoritative event persistence is performed by LocalWorkspaceOrchestrator.recordEvent.
  }
};

function isModelProfileLookup(
  value: ModelProfileLookup | ReadonlyMap<string, ModelProfile> | Record<string, ModelProfile>
): value is ModelProfileLookup {
  return typeof (value as { get?: unknown }).get === 'function';
}

function makeApprovalKey(
  projectId: string,
  agentId: string,
  runId: string,
  callId: string
): string {
  return `${projectId}\0${agentId}\0${runId}\0${callId}`;
}

function dedupeTiers(tiers: readonly AccessClearanceTier[]): AccessClearanceTier[] {
  const seen = new Set<AccessClearanceTier>();
  const out: AccessClearanceTier[] = [];
  for (const tier of tiers) {
    if (!seen.has(tier)) {
      seen.add(tier);
      out.push(tier);
    }
  }
  return out;
}

function toTierOverrideMap(
  input?:
    | ReadonlyMap<string, readonly AccessClearanceTier[]>
    | Record<string, readonly AccessClearanceTier[]>
): Map<string, AccessClearanceTier[]> {
  const out = new Map<string, AccessClearanceTier[]>();
  if (!input) {
    return out;
  }
  if (input instanceof Map) {
    for (const [k, v] of input.entries()) {
      out.set(k, dedupeTiers(v));
    }
    return out;
  }
  for (const [k, v] of Object.entries(input)) {
    out.set(k, dedupeTiers(v));
  }
  return out;
}

function cloneCanonicalMessages(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  return messages.map((msg) => ({
    ...msg,
    blocks: msg.blocks.map((block) => ({ ...block }))
  }));
}

function mergeSandboxedTools(
  baseTools: readonly SandboxedTool[],
  layer2BoundTools: readonly SandboxedTool[]
): SandboxedTool[] {
  const byName = new Map<string, SandboxedTool>();
  for (const tool of baseTools) {
    byName.set(tool.definition.name, tool);
  }
  // Layer-2 ACL-bound collaboration and knowledge tools always take precedence.
  for (const tool of layer2BoundTools) {
    byName.set(tool.definition.name, tool);
  }
  return [...byName.values()];
}

function formatWakeupMessageText(event: AgentWakeupEvent): string {
  const lines: string[] = [
    `[Collab Wakeup | reason=${event.reason} | group=${event.groupId}]`,
    event.summary
  ];
  if (event.triggeredByAgentId) {
    lines.push(`Triggered by: ${event.triggeredByAgentId}`);
  }
  if (event.message) {
    lines.push(
      `Board message #${event.message.msgSeq}: ${event.message.content}`
    );
  }
  if (event.task) {
    lines.push(
      `Task ${event.task.taskId} [${event.task.status}] "${event.task.title}": ${event.task.briefContext} (acceptance: ${event.task.acceptanceCriteria})`
    );
  }
  if (event.pendingTasks && event.pendingTasks.length > 0) {
    lines.push(
      `Incomplete tasks (${event.pendingTasks.length}): ${event.pendingTasks
        .map((t) => `${t.taskId}[${t.status}]: ${t.title}`)
        .join('; ')}`
    );
  }
  return lines.join('\n');
}

function extractCanonicalMessageText(msg: CanonicalMessage): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

/**
 * Layer 2 <-> Layer 3 runtime session host bridging `LocalWorkspaceOrchestrator`,
 * `InMemoryFileLeaseCoordinator`, `TemporalKnowledgeEngine` (ACL-enforced by
 * `ModelProfile.trustDomain`), `Tier0AnchorStore`, and Layer-3 `AgentRuntime`
 * instances (`NativeRuntimeKernel` or custom factories).
 */
export class AgentSessionHost {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly fileLease: InMemoryFileLeaseCoordinator;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;

  private readonly provider?: ModelProviderAdapter | ProviderResolver;
  private readonly staticRuntime?: AgentRuntime;
  private readonly runtimeFactory?: AgentRuntimeFactory;
  private readonly bridges = new Map<BridgedAgentEngineType, ExternalRuntimeBridge>();
  private readonly resolveModelFn?: ModelProfileResolver;
  private readonly externalModelRegistry?: ModelProfileLookup;
  private readonly modelRegistry = new Map<string, ModelProfile>();
  private readonly agentModelOverrides = new Map<string, ModelProfile>();
  private readonly baseToolsOption?: SandboxedTool[] | ToolSetFactory;
  private readonly verificationHooks?: PostToolVerificationHook[];
  private readonly kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  private readonly projectClearanceOverrides: Map<string, AccessClearanceTier[]>;
  private readonly agentClearanceOverrides: Map<string, AccessClearanceTier[]>;
  private readonly autoStartOnWakeup: boolean;
  private readonly onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;

  private readonly sessions = new Map<string, AgentSessionState>();
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly runPromises = new Map<string, Promise<AgentRunSummary>>();
  private readonly unsubscribeWakeup: () => void;
  private closed = false;

  constructor(options: AgentSessionHostOptions) {
    this.orchestrator = options.orchestrator;
    this.fileLease =
      options.fileLease ??
      new InMemoryFileLeaseCoordinator(options.now ? { now: options.now } : {});
    this.knowledge = options.knowledge;
    this.anchors = options.anchors ?? new InMemoryTier0AnchorStore();
    this.trace = options.trace ?? NOOP_TRACE_RECORDER;
    this.provider = options.provider;
    this.staticRuntime = options.runtime;
    this.runtimeFactory = options.runtimeFactory;
    this.resolveModelFn = options.resolveModel;
    this.baseToolsOption = options.baseTools;
    this.verificationHooks = options.verificationHooks;
    this.kernelOptions = options.kernelOptions;
    this.projectClearanceOverrides = toTierOverrideMap(options.projectClearanceOverrides);
    this.agentClearanceOverrides = toTierOverrideMap(options.agentClearanceOverrides);
    this.autoStartOnWakeup = options.autoStartOnWakeup ?? false;
    this.onRunError = options.onRunError;

    if (options.bridges) {
      for (const [engineType, bridge] of Object.entries(options.bridges)) {
        if (bridge) {
          this.bridges.set(engineType as BridgedAgentEngineType, bridge);
        }
      }
    }

    if (options.modelRegistry) {
      if (options.modelRegistry instanceof Map) {
        for (const [id, profile] of options.modelRegistry.entries()) {
          this.modelRegistry.set(id, profile);
        }
      } else if (isModelProfileLookup(options.modelRegistry)) {
        this.externalModelRegistry = options.modelRegistry;
      } else {
        for (const [id, profile] of Object.entries(options.modelRegistry)) {
          this.modelRegistry.set(id, profile);
        }
      }
    }

    this.unsubscribeWakeup = this.orchestrator.onWakeup((event) => {
      this.handleWakeup(event);
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.unsubscribeWakeup();

    for (const session of this.sessions.values()) {
      if (session.activeRun) {
        session.activeRun.controller.abort(new Error('AgentSessionHost closed'));
      }
    }

    for (const entry of this.pendingApprovals.values()) {
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ approved: false, feedback: 'Session host closed.' });
      }
    }
    this.pendingApprovals.clear();
  }

  // ---------------------------------------------------------------------------
  // Configuration & Introspection Helpers
  // ---------------------------------------------------------------------------

  registerModelProfile(profile: ModelProfile): void {
    this.modelRegistry.set(profile.id, profile);
  }

  registerBridge(bridge: ExternalRuntimeBridge): void {
    this.bridges.set(bridge.engineType, bridge);
  }

  setAgentModelProfile(agentId: string, profile: ModelProfile): void {
    this.agentModelOverrides.set(agentId, profile);
  }

  setProjectClearanceOverride(
    projectId: string,
    tiers: readonly AccessClearanceTier[] | undefined
  ): void {
    if (tiers === undefined) {
      this.projectClearanceOverrides.delete(projectId);
    } else {
      this.projectClearanceOverrides.set(projectId, dedupeTiers(tiers));
    }
  }

  setAgentClearanceOverride(
    agentId: string,
    tiers: readonly AccessClearanceTier[] | undefined
  ): void {
    if (tiers === undefined) {
      this.agentClearanceOverrides.delete(agentId);
    } else {
      this.agentClearanceOverrides.set(agentId, dedupeTiers(tiers));
    }
  }

  /**
   * Resolves effective KB clearance tiers for an agent:
   * agent override > project override > ModelProfile.trustDomain (default 'public_cloud').
   */
  resolveAllowedTiersForAgent(
    projectId: string,
    agentId: string,
    model: ModelProfile
  ): AccessClearanceTier[] {
    const agentOverride = this.agentClearanceOverrides.get(agentId);
    if (agentOverride) {
      return [...agentOverride];
    }
    const projectOverride = this.projectClearanceOverrides.get(projectId);
    if (projectOverride) {
      return [...projectOverride];
    }
    return resolveAllowedClearanceTiers(model.trustDomain ?? 'public_cloud');
  }

  getAgentMessages(agentId: string): CanonicalMessage[] {
    const session = this.sessions.get(agentId);
    return session ? cloneCanonicalMessages(session.messages) : [];
  }

  getAgentFileHashTracker(agentId: string): Map<string, string> {
    return this.getOrCreateSession(agentId).fileHashTracker;
  }

  getPendingInboxMessages(agentId: string): CanonicalMessage[] {
    const session = this.sessions.get(agentId);
    return session ? cloneCanonicalMessages(session.inbox) : [];
  }

  listPendingApprovals(filter?: { projectId?: string; agentId?: string }): ApprovalRequest[] {
    const out: ApprovalRequest[] = [];
    for (const entry of this.pendingApprovals.values()) {
      if (entry.settled) {
        continue;
      }
      if (filter?.projectId !== undefined && entry.request.projectId !== filter.projectId) {
        continue;
      }
      if (filter?.agentId !== undefined && entry.request.agentId !== filter.agentId) {
        continue;
      }
      out.push(entry.request);
    }
    return out;
  }

  hasPendingApprovalsForGroup(groupId: string): boolean {
    const members = this.orchestrator.store.listCollabGroupMembers(groupId);
    if (members.length === 0) {
      return false;
    }
    const memberIds = new Set(members.map((m) => m.agentId));
    for (const entry of this.pendingApprovals.values()) {
      if (!entry.settled && memberIds.has(entry.request.agentId)) {
        return true;
      }
    }
    return false;
  }

  async waitForRun(runId: string): Promise<AgentRunSummary | undefined> {
    const promise = this.runPromises.get(runId);
    if (!promise) {
      return undefined;
    }
    return promise;
  }

  async waitForAgentIdle(agentId: string): Promise<void> {
    const session = this.sessions.get(agentId);
    if (!session) {
      return;
    }
    while (session.activeRun) {
      try {
        await session.activeRun.promise;
      } catch {
        // Error already reported via onRunError / caller.
      }
    }
  }

  /**
   * Synchronizes the agent's on-demand Tier-0 `collab-group-snapshot.md` with
   * the configured `Tier0AnchorStore`: writes the live snapshot for grouped
   * agents and clears any stale snapshot for standalone solo agents.
   */
  async syncAgentCollabSnapshot(
    projectId: string,
    agentId: string
  ): Promise<{ groupId?: string; snapshot?: string }> {
    const memberships = this.orchestrator.store.listActiveMembershipsForAgent(agentId);
    const snapshot = await this.orchestrator.buildGroupSnapshotForAgent(agentId);

    if (snapshot !== undefined) {
      await this.anchors.saveCollabGroupSnapshot?.(projectId, agentId, snapshot);
      const primaryGroupId = memberships[0]?.group.groupId;
      return {
        ...(primaryGroupId !== undefined ? { groupId: primaryGroupId } : {}),
        snapshot
      };
    }

    await this.anchors.clearCollabGroupSnapshot?.(projectId, agentId);
    return {};
  }

  // ---------------------------------------------------------------------------
  // Gateway Session Control Surface (`session.send`, `session.approveTool`, `session.abort`)
  // ---------------------------------------------------------------------------

  async sendPrompt(params: SessionSendRpcParams): Promise<SessionSendRpcResult> {
    const { project, agent } = this.assertAgentInProject(params.projectId, params.agentId);
    const prompt = params.prompt.trim();
    if (!prompt) {
      throw new OrchestratorValidationError('Session prompt must be non-empty.');
    }

    const session = this.getOrCreateSession(agent.agentId);
    if (session.activeRun) {
      return {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: session.activeRun.runId,
        accepted: false
      };
    }

    const run = this.launchRun(project, agent, {
      ...params,
      prompt
    });

    // Attach catch handler so non-awaited RPC calls never cause unhandled rejections.
    void run.promise.catch((err) => {
      this.onRunError?.(err, {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: run.runId
      });
    });

    return {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: run.runId,
      accepted: true
    };
  }

  /**
   * Launches a run and awaits full turn-loop completion.
   */
  async runAgent(params: SessionSendRpcParams): Promise<AgentRunSummary> {
    const { project, agent } = this.assertAgentInProject(params.projectId, params.agentId);
    const prompt = params.prompt.trim();
    if (!prompt) {
      throw new OrchestratorValidationError('Session prompt must be non-empty.');
    }

    const session = this.getOrCreateSession(agent.agentId);
    if (session.activeRun) {
      throw new OrchestratorValidationError(
        `Agent "${agent.agentId}" already has an active run (${session.activeRun.runId}).`
      );
    }

    const run = this.launchRun(project, agent, {
      ...params,
      prompt
    });
    return run.promise;
  }

  async resolveToolApproval(
    params: SessionApproveToolRpcParams
  ): Promise<SessionApproveToolRpcResult> {
    this.assertAgentInProject(params.projectId, params.agentId);
    const key = makeApprovalKey(params.projectId, params.agentId, params.runId, params.callId);
    const entry = this.pendingApprovals.get(key);
    if (!entry || entry.settled) {
      return {
        ok: false,
        callId: params.callId,
        approved: params.approved
      };
    }

    entry.settled = true;
    entry.cleanupAbort?.();
    this.pendingApprovals.delete(key);

    await this.orchestrator.updateAgentLifecycleState(params.agentId, 'WORKING');

    const decision: ApprovalDecision = {
      approved: params.approved,
      ...(params.feedback !== undefined ? { feedback: params.feedback } : {})
    };
    entry.resolve(decision);

    return {
      ok: true,
      callId: params.callId,
      approved: params.approved
    };
  }

  async abortAgent(params: SessionAbortRpcParams): Promise<SessionAbortRpcResult> {
    this.assertAgentInProject(params.projectId, params.agentId);
    const session = this.sessions.get(params.agentId);
    if (!session || !session.activeRun) {
      return { ok: true, aborted: false };
    }
    if (params.runId !== undefined && session.activeRun.runId !== params.runId) {
      return { ok: true, aborted: false };
    }

    session.activeRun.controller.abort(new Error('Run aborted via session.abort'));
    return { ok: true, aborted: true };
  }

  // ---------------------------------------------------------------------------
  // Reactive Wakeup Bridge (orchestrator.onWakeup -> inbox / auto-run)
  // ---------------------------------------------------------------------------

  private handleWakeup(event: AgentWakeupEvent): void {
    if (this.closed) {
      return;
    }

    const agent = this.orchestrator.store.getAgent(event.targetAgentId);
    if (!agent || agent.projectId !== event.projectId) {
      return;
    }

    const session = this.getOrCreateSession(agent.agentId);
    const nextTurnBase = session.messages.reduce(
      (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
      0
    );

    const inboxMessage: CanonicalMessage = {
      id: `inbox_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      role: 'user',
      turnIndex: nextTurnBase + 1,
      blocks: [{ type: 'text', text: formatWakeupMessageText(event) }],
      createdAt: event.timestamp
    };

    session.inbox.push(inboxMessage);

    if (!this.autoStartOnWakeup) {
      return;
    }

    // If the agent is currently running, its turn loop will drain session.inbox via drainInboxMessages.
    if (session.activeRun) {
      return;
    }

    // Only auto-start when the agent is idle in WAITING state (respecting PAUSED / AWAITING_APPROVAL).
    if (agent.lifecycleState !== 'WAITING') {
      return;
    }

    const project = this.orchestrator.store.getProject(agent.projectId);
    if (!project) {
      return;
    }

    this.triggerWakeupRun(project, agent, session);
  }

  private triggerWakeupRun(
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    session: AgentSessionState
  ): void {
    if (session.activeRun || session.inbox.length === 0 || this.closed) {
      return;
    }

    const drained = session.inbox.splice(0, session.inbox.length);
    const combinedPrompt = drained.map(extractCanonicalMessageText).join('\n\n---\n\n').trim();
    if (!combinedPrompt) {
      return;
    }

    const run = this.launchRun(project, agent, {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: combinedPrompt
    });

    void run.promise.catch((err) => {
      this.onRunError?.(err, {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: run.runId
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Core Turn-Loop Execution & Lifecycle Synchronization
  // ---------------------------------------------------------------------------

  private launchRun(
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    params: SessionSendRpcParams
  ): ActiveRunState {
    const session = this.getOrCreateSession(agent.agentId);
    const runId = params.runId?.trim() || `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const controller = new AbortController();

    const activeState: ActiveRunState = {
      runId,
      projectId: project.projectId,
      controller,
      promise: Promise.resolve({
        projectId: project.projectId,
        agentId: agent.agentId,
        runId,
        events: [],
        messages: [],
        finalLifecycleState: 'WAITING'
      })
    };

    // Set synchronously BEFORE any async step to prevent duplicate concurrent launches.
    session.activeRun = activeState;

    const promise = this.executeRun(project, agent, session, runId, controller, params).finally(
      () => {
        if (session.activeRun === activeState) {
          session.activeRun = undefined;
        }
        this.runPromises.delete(runId);

        // Drain any wakeup messages that arrived right as the previous run exited cleanly.
        if (this.autoStartOnWakeup && !this.closed && session.inbox.length > 0) {
          const latestAgent = this.orchestrator.store.getAgent(agent.agentId);
          if (latestAgent && latestAgent.lifecycleState === 'WAITING') {
            this.triggerWakeupRun(project, latestAgent, session);
          }
        }
      }
    );

    activeState.promise = promise;
    this.runPromises.set(runId, promise);
    return activeState;
  }

  private async executeRun(
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    session: AgentSessionState,
    runId: string,
    controller: AbortController,
    params: SessionSendRpcParams
  ): Promise<AgentRunSummary> {
    // Sync Tier-0 collab-group-snapshot.md (undefined for standalone solo agents -> zero noise).
    const { groupId, snapshot: collabGroupSnapshot } = await this.syncAgentCollabSnapshot(
      project.projectId,
      agent.agentId
    );

    const effectiveWorkspaceRoot =
      agent.isolationMode === 'git_worktree' && agent.worktreePath
        ? agent.worktreePath
        : project.workspaceRoot;

    // Route non-native agents (e.g. 'bridge:opencode' / 'bridge:codex') to ExternalRuntimeBridge.
    if (agent.engineType !== 'native') {
      return this.executeBridgeRun({
        project,
        agent,
        session,
        runId,
        controller,
        params,
        effectiveWorkspaceRoot,
        ...(groupId !== undefined ? { groupId } : {})
      });
    }

    const model = await this.resolveModel(agent);
    const allowedTiers = this.resolveAllowedTiersForAgent(
      project.projectId,
      agent.agentId,
      model
    );

    const tools = await this.buildToolsForAgent(project, agent, model, allowedTiers);
    const approvalHandler = this.createApprovalHandler(controller.signal);
    const runtime = await this.resolveRuntime({
      project,
      agent,
      model,
      allowedTiers,
      tools,
      approvalHandler,
      fileLease: this.fileLease,
      ...(this.knowledge !== undefined ? { knowledge: this.knowledge } : {}),
      anchors: this.anchors,
      trace: this.trace
    });

    const drainInboxMessages: InboxMessageDrainer = async () => {
      if (session.inbox.length === 0) {
        return [];
      }
      return session.inbox.splice(0, session.inbox.length);
    };

    const runInput: AgentRunInput = {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      sessionId: agent.agentId,
      workspaceRoot: effectiveWorkspaceRoot,
      model,
      userPrompt: params.prompt,
      initialSeq: this.orchestrator.getLatestEventSeq(project.projectId),
      fileHashTracker: session.fileHashTracker,
      fileLease: this.fileLease,
      drainInboxMessages,
      onMessagesUpdated: (updatedMessages) => {
        session.messages = cloneCanonicalMessages(updatedMessages);
      },
      signal: controller.signal,
      ...(groupId !== undefined ? { groupId } : {}),
      ...(collabGroupSnapshot !== undefined ? { collabGroupSnapshot } : {}),
      ...(this.knowledge !== undefined ? { knowledgeAllowedTiers: allowedTiers } : {}),
      ...(session.messages.length > 0
        ? { initialMessages: cloneCanonicalMessages(session.messages) }
        : {}),
      ...(params.hardConstraints !== undefined ? { hardConstraints: params.hardConstraints } : {}),
      ...(params.activeSubPath !== undefined ? { activeSubPath: params.activeSubPath } : {}),
      ...(params.compactFocus !== undefined ? { compactFocus: params.compactFocus } : {})
    };

    await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');

    const recordedEvents: EventEnvelope[] = [];
    let finalState: AgentLifecycleState = 'WAITING';
    let endedPaused = false;

    try {
      for await (const env of runtime.runTurnLoop(runInput)) {
        // Pre-register deferred approval BEFORE broadcasting tool.approval_required so
        // fast RPC clients calling session.approveTool immediately never hit a race.
        if (env.payload.type === 'tool.approval_required') {
          this.ensurePendingApprovalEntry(
            {
              projectId: env.projectId,
              agentId: env.agentId,
              runId: env.runId,
              callId: env.payload.callId,
              toolName: env.payload.toolName,
              args: env.payload.args
            },
            controller.signal
          );
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
        } else if (
          env.payload.type === 'tool.started' ||
          env.payload.type === 'turn.llm_request'
        ) {
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
        } else if (env.payload.type === 'run.paused') {
          endedPaused = true;
          finalState = 'PAUSED';
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'PAUSED');
        }

        const recorded = this.orchestrator.recordEvent({
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          payload: env.payload,
          timestamp: env.timestamp,
          ...(env.groupId !== undefined
            ? { groupId: env.groupId }
            : groupId !== undefined
              ? { groupId }
              : {})
        });
        recordedEvents.push(recorded);
      }
    } finally {
      this.cleanupPendingApprovalsForRun(project.projectId, agent.agentId, runId);
      if (!endedPaused) {
        finalState = 'WAITING';
        await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING');
      }
    }

    return {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      ...(groupId !== undefined ? { groupId } : {}),
      events: recordedEvents,
      messages: cloneCanonicalMessages(session.messages),
      finalLifecycleState: finalState
    };
  }

  private async executeBridgeRun(input: {
    project: ProjectWorkspace;
    agent: AgentInstanceSummary;
    session: AgentSessionState;
    runId: string;
    controller: AbortController;
    params: SessionSendRpcParams;
    effectiveWorkspaceRoot: string;
    groupId?: string;
  }): Promise<AgentRunSummary> {
    const {
      project,
      agent,
      session,
      runId,
      controller,
      params,
      effectiveWorkspaceRoot,
      groupId
    } = input;

    const engineType = agent.engineType as BridgedAgentEngineType;
    const bridge = this.bridges.get(engineType);
    if (!bridge) {
      throw new OrchestratorValidationError(
        `No ExternalRuntimeBridge registered for engineType "${engineType}" (agent "${agent.agentId}").`
      );
    }

    const baseTurn =
      session.messages.reduce(
        (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
        0
      ) + 1;

    session.messages.push({
      id: `${runId}_msg_user_${baseTurn}`,
      role: 'user',
      turnIndex: baseTurn,
      blocks: [{ type: 'text', text: params.prompt }],
      createdAt: Date.now()
    });

    const bridgeParams: BridgeDispatchParams = {
      projectId: project.projectId,
      agentId: agent.agentId,
      ...(groupId !== undefined ? { groupId } : {}),
      runId,
      initialSeq: this.orchestrator.getLatestEventSeq(project.projectId),
      workspaceRoot: effectiveWorkspaceRoot,
      prompt: params.prompt,
      signal: controller.signal
    };

    await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');

    const recordedEvents: EventEnvelope[] = [];
    let finalState: AgentLifecycleState = 'WAITING';
    let endedPaused = false;
    let sawTerminalFinish = false;
    let accumulatedAssistantText = '';

    try {
      for await (const env of bridge.dispatchPrompt(bridgeParams)) {
        if (env.payload.type === 'message.delta' && env.payload.channel === 'text') {
          accumulatedAssistantText += env.payload.delta;
        } else if (env.payload.type === 'tool.approval_required') {
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
        } else if (
          env.payload.type === 'tool.started' ||
          env.payload.type === 'turn.llm_request'
        ) {
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
        } else if (env.payload.type === 'run.paused') {
          endedPaused = true;
          finalState = 'PAUSED';
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'PAUSED');
        } else if (env.payload.type === 'run.finished') {
          sawTerminalFinish = true;
        }

        const recorded = this.orchestrator.recordEvent({
          projectId: project.projectId,
          agentId: agent.agentId,
          runId,
          payload: env.payload,
          timestamp: env.timestamp,
          ...(env.groupId !== undefined
            ? { groupId: env.groupId }
            : groupId !== undefined
              ? { groupId }
              : {})
        });
        await this.trace.appendEvent(recorded);
        recordedEvents.push(recorded);

        if (controller.signal.aborted && sawTerminalFinish) {
          break;
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        if (!sawTerminalFinish) {
          const abortedEnv = this.orchestrator.recordEvent({
            projectId: project.projectId,
            agentId: agent.agentId,
            runId,
            payload: {
              type: 'run.finished',
              status: 'aborted',
              totalUsage: {
                inputTokens: 0,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 0
              }
            },
            ...(groupId !== undefined ? { groupId } : {})
          });
          await this.trace.appendEvent(abortedEnv);
          recordedEvents.push(abortedEnv);
        }
      } else {
        throw err;
      }
    } finally {
      if (accumulatedAssistantText.length > 0) {
        session.messages.push({
          id: `${runId}_msg_assistant_${baseTurn}`,
          role: 'assistant',
          turnIndex: baseTurn,
          blocks: [{ type: 'text', text: accumulatedAssistantText }],
          createdAt: Date.now()
        });
      }
      if (!endedPaused) {
        finalState = 'WAITING';
        await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING');
      }
    }

    return {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      ...(groupId !== undefined ? { groupId } : {}),
      events: recordedEvents,
      messages: cloneCanonicalMessages(session.messages),
      finalLifecycleState: finalState
    };
  }

  // ---------------------------------------------------------------------------
  // Internal Builders & Guards
  // ---------------------------------------------------------------------------

  private getOrCreateSession(agentId: string): AgentSessionState {
    let session = this.sessions.get(agentId);
    if (!session) {
      session = {
        messages: [],
        fileHashTracker: new Map<string, string>(),
        inbox: []
      };
      this.sessions.set(agentId, session);
    }
    return session;
  }

  private assertAgentInProject(
    projectId: string,
    agentId: string
  ): { project: ProjectWorkspace; agent: AgentInstanceSummary } {
    const project = this.orchestrator.store.getProject(projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
    }
    const agent = this.orchestrator.store.getAgent(agentId);
    if (!agent) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }
    if (agent.projectId !== project.projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", not "${project.projectId}".`
      );
    }
    return { project, agent };
  }

  private async resolveModel(agent: AgentInstanceSummary): Promise<ModelProfile> {
    const explicit = this.agentModelOverrides.get(agent.agentId);
    if (explicit) {
      return explicit;
    }
    if (this.resolveModelFn) {
      return this.resolveModelFn(agent);
    }
    const fromLocalRegistry = this.modelRegistry.get(agent.modelId);
    if (fromLocalRegistry) {
      return fromLocalRegistry;
    }
    const fromExternalRegistry = this.externalModelRegistry?.get(agent.modelId);
    if (fromExternalRegistry) {
      return fromExternalRegistry;
    }
    throw new OrchestratorNotFoundError(
      `No ModelProfile resolved for agent "${agent.agentId}" (modelId="${agent.modelId}").`
    );
  }

  private async buildToolsForAgent(
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    model: ModelProfile,
    allowedTiers: AccessClearanceTier[]
  ): Promise<SandboxedTool[]> {
    const baseTools =
      typeof this.baseToolsOption === 'function'
        ? await this.baseToolsOption({ project, agent, model, allowedTiers })
        : [...(this.baseToolsOption ?? [])];

    const collabTools = createCollaborationTools(this.orchestrator, {
      projectId: project.projectId,
      agentId: agent.agentId
    });

    const kbTools = this.knowledge
      ? createKnowledgeTools(this.knowledge, {
          projectId: project.projectId,
          allowedTiers
        })
      : [];

    return mergeSandboxedTools(baseTools, [...collabTools, ...kbTools]);
  }

  private async resolveRuntime(ctx: AgentRuntimeFactoryContext): Promise<AgentRuntime> {
    if (this.runtimeFactory) {
      return this.runtimeFactory(ctx);
    }
    if (this.staticRuntime) {
      return this.staticRuntime;
    }
    if (!this.provider) {
      throw new OrchestratorValidationError(
        'AgentSessionHost requires either `runtimeFactory`, `runtime`, or `provider` to execute agents.'
      );
    }

    const provider =
      typeof this.provider === 'function'
        ? await this.provider(ctx.agent, ctx.model)
        : this.provider;

    return new NativeRuntimeKernel(
      {
        provider,
        tools: ctx.tools,
        trace: ctx.trace,
        anchors: ctx.anchors,
        ...(ctx.knowledge !== undefined ? { knowledge: ctx.knowledge } : {}),
        ...(this.verificationHooks !== undefined
          ? { verificationHooks: this.verificationHooks }
          : {})
      },
      {
        ...(this.kernelOptions ?? {}),
        approvalHandler: ctx.approvalHandler
      }
    );
  }

  private ensurePendingApprovalEntry(
    req: ApprovalRequest,
    runSignal: AbortSignal
  ): PendingApprovalEntry {
    const key = makeApprovalKey(req.projectId, req.agentId, req.runId, req.callId);
    const existing = this.pendingApprovals.get(key);
    if (existing) {
      return existing;
    }

    let resolveFn!: (decision: ApprovalDecision) => void;
    const promise = new Promise<ApprovalDecision>((resolve) => {
      resolveFn = resolve;
    });

    const entry: PendingApprovalEntry = {
      key,
      request: req,
      promise,
      resolve: resolveFn,
      settled: false
    };

    const onAbort = (): void => {
      if (entry.settled) {
        return;
      }
      entry.settled = true;
      entry.cleanupAbort?.();
      this.pendingApprovals.delete(key);
      entry.resolve({ approved: false, feedback: 'Run aborted while awaiting tool approval.' });
    };

    if (runSignal.aborted) {
      onAbort();
      return entry;
    }

    runSignal.addEventListener('abort', onAbort, { once: true });
    entry.cleanupAbort = () => {
      runSignal.removeEventListener('abort', onAbort);
    };

    this.pendingApprovals.set(key, entry);
    return entry;
  }

  private createApprovalHandler(runSignal: AbortSignal): ApprovalHandler {
    return async (req: ApprovalRequest): Promise<ApprovalDecision> => {
      const entry = this.ensurePendingApprovalEntry(req, runSignal);
      if (!entry.settled) {
        await this.orchestrator.updateAgentLifecycleState(req.agentId, 'AWAITING_APPROVAL');
      }
      return entry.promise;
    };
  }

  private cleanupPendingApprovalsForRun(
    projectId: string,
    agentId: string,
    runId: string
  ): void {
    const prefix = `${projectId}\0${agentId}\0${runId}\0`;
    for (const [key, entry] of this.pendingApprovals.entries()) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ approved: false, feedback: 'Run ended before tool approval completed.' });
      }
      this.pendingApprovals.delete(key);
    }
  }
}
