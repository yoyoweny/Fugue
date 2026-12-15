import { randomUUID } from 'node:crypto';
import {
  classifyBridgeFailureReason,
  type BridgeDispatchParams,
  type BridgeFailureReason,
  type ExternalRuntimeBridge
} from '@fugue/bridges';
import {
  NativeRuntimeKernel,
  type AgentRunInput,
  type AgentRuntime,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type RuntimeKernelOptions
} from '@fugue/core';
import { createKnowledgeTools, type TemporalKnowledgeEngine } from '@fugue/knowledge';
import {
  normalizeReasoningEffort,
  resolveAllowedClearanceTiers,
  type AccessClearanceTier,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AnchoredStateCard,
  type BridgeStatusSummary,
  type CanonicalMessage,
  type EventEnvelope,
  type FileLeaseCoordinator,
  type InboxMessageDrainer,
  type ModelProfile,
  type ModelProviderAdapter,
  type PostToolVerificationHook,
  type ProjectWorkspace,
  type ReasoningEffortLevel,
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
} from '@fugue/protocol';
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

export interface SessionBridge extends ExternalRuntimeBridge {
  isQuotaExhausted?(): boolean;
  resetQuotaStatus?(): void;
  getResolvedBinaryPath?(): string;
  getBaseUrl?(): string;
  getConfiguredModel?(): string;
  getConfiguredReasoningEffort?(): string;
}

export interface BridgeRegistrationMetadata {
  binaryOrEndpoint?: string;
  model?: string;
  reasoningEffort?: string;
  fallbackModelId?: string;
}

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
  bridges?: Partial<Record<BridgedAgentEngineType, SessionBridge>>;
  /** Allow native recovery before any substantive assistant output. Default: true. */
  enableBridgeFallbackToNative?: boolean;
  /** Time before retrying a quota-exhausted bridge. Default: 15 minutes. */
  bridgeCooldownMs?: number;
  /** Native profile to use when a bridge-specific model ID has no registered profile. */
  fallbackModelId?: string;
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

interface RunContext {
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  session: AgentSessionState;
  runId: string;
  controller: AbortController;
  params: SessionSendRpcParams;
  effectiveWorkspaceRoot: string;
  groupId?: string;
  collabGroupSnapshot?: string;
}

interface NativeRun {
  model: ModelProfile;
  runtime: AgentRuntime;
  allowedTiers: AccessClearanceTier[];
}

interface BridgeFailure {
  reason: BridgeFailureReason;
  detail: string;
}

function bridgeFailure(detail: string): BridgeFailure {
  // Codex may have classified stderr that is absent from the public error message.
  for (const reason of ['quota_exhausted', 'rate_limited', 'unavailable'] as const) {
    if (detail.startsWith(`[BRIDGE_FALLBACK:${reason}]`)) return { reason, detail };
  }
  return { reason: classifyBridgeFailureReason(detail), detail };
}

// Limit classification to dispatch errors. Trace and event-store failures must never replay a prompt.
async function* bridgeStream(
  bridge: SessionBridge,
  params: BridgeDispatchParams
): AsyncIterable<EventEnvelope | { error: unknown }> {
  try {
    yield* bridge.dispatchPrompt(params);
  } catch (error) {
    yield { error };
  }
}

interface ActiveRunState {
  nativeRunId?: string;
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

const ALL_BRIDGED_ENGINES: readonly BridgedAgentEngineType[] = ['bridge:codex', 'bridge:opencode'];

const GENERIC_BRIDGE_MODEL_ALIASES = new Set<string>([
  'codex-default',
  'codex-cli',
  'opencode-default',
  'opencode/default'
]);

type ExtendedBridgeDispatchParams = BridgeDispatchParams & {
  model?: string;
  reasoningEffort?: ReasoningEffortLevel;
};

function resolveBridgeDispatchModel(
  engineType: BridgedAgentEngineType,
  modelId: string
): string | undefined {
  const trimmed = modelId.trim();
  if (!trimmed || GENERIC_BRIDGE_MODEL_ALIASES.has(trimmed.toLowerCase())) {
    return undefined;
  }
  if (engineType === 'bridge:codex') {
    return trimmed;
  }
  return undefined;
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
  private readonly bridges = new Map<BridgedAgentEngineType, SessionBridge>();
  private readonly bridgeMetadata = new Map<BridgedAgentEngineType, BridgeRegistrationMetadata>();
  private readonly cooldownUntil = new Map<BridgedAgentEngineType, number>();
  private readonly nowFn: () => number;
  private readonly enableBridgeFallbackToNative: boolean;
  private readonly bridgeCooldownMs: number;
  private fallbackModelId?: string;
  private readonly resolveModelFn?: ModelProfileResolver;
  private readonly externalModelRegistry?: ModelProfileLookup;
  private readonly modelRegistry = new Map<string, ModelProfile>();
  private readonly agentModelOverrides = new Map<string, ModelProfile>();
  private readonly agentReasoningEfforts = new Map<string, ReasoningEffortLevel>();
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
    this.nowFn = options.now ?? Date.now;
    this.enableBridgeFallbackToNative = options.enableBridgeFallbackToNative ?? true;
    this.bridgeCooldownMs = options.bridgeCooldownMs ?? 15 * 60 * 1000;
    this.fallbackModelId = options.fallbackModelId;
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

  registerBridge(bridge: SessionBridge, metadata?: BridgeRegistrationMetadata): void {
    this.cooldownUntil.delete(bridge.engineType);
    this.bridges.set(bridge.engineType, bridge);
    if (metadata) {
      this.bridgeMetadata.set(bridge.engineType, { ...metadata });
    } else {
      this.bridgeMetadata.delete(bridge.engineType);
    }
  }

  unregisterBridge(engineType: BridgedAgentEngineType): void {
    this.cooldownUntil.delete(engineType);
    this.bridges.delete(engineType);
    this.bridgeMetadata.delete(engineType);
  }

  setFallbackModelId(modelId: string | undefined): void {
    const trimmed = modelId?.trim();
    this.fallbackModelId = trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  resetBridgeFallback(engineType?: BridgedAgentEngineType): void {
    for (const engine of engineType ? [engineType] : this.bridges.keys()) {
      this.cooldownUntil.delete(engine);
      this.bridges.get(engine)?.resetQuotaStatus?.();
    }
  }

  private quotaExhausted(engine: BridgedAgentEngineType, bridge: SessionBridge): boolean {
    const until = this.cooldownUntil.get(engine);
    if (until !== undefined) {
      if (this.nowFn() < until) return true;
      // Clear the bridge's sticky quota flag once, allowing a fresh attempt after expiry.
      this.resetBridgeFallback(engine);
    }
    return bridge.isQuotaExhausted?.() ?? false;
  }

  /**
   * Probes a single bridge's status. Strictly never calls `isAvailable()` when the
   * bridge is not registered (disabled) or when `probeNow === false`.
   */
  async probeBridgeStatus(
    engineType: BridgedAgentEngineType,
    probeNow = true
  ): Promise<BridgeStatusSummary> {
    const bridge = this.bridges.get(engineType);
    if (!bridge) {
      return {
        engineType,
        enabled: false,
        available: false
      };
    }

    const meta = this.bridgeMetadata.get(engineType);
    const status: BridgeStatusSummary = {
      engineType,
      enabled: true,
      available: false
    };

    try {
      const binaryOrEndpoint =
        bridge.getResolvedBinaryPath?.() ?? bridge.getBaseUrl?.() ?? meta?.binaryOrEndpoint;
      const model = bridge.getConfiguredModel?.() ?? meta?.model;
      const reasoningEffort = bridge.getConfiguredReasoningEffort?.() ?? meta?.reasoningEffort;
      const fallbackModelId = meta?.fallbackModelId ?? this.fallbackModelId;

      if (binaryOrEndpoint !== undefined) status.binaryOrEndpoint = binaryOrEndpoint;
      if (model !== undefined) status.model = model;
      if (reasoningEffort !== undefined) status.reasoningEffort = reasoningEffort;
      if (fallbackModelId !== undefined) status.fallbackModelId = fallbackModelId;

      status.quotaExhausted = this.quotaExhausted(engineType, bridge);
      if (probeNow) {
        status.available = await bridge.isAvailable();
        if (status.quotaExhausted) status.detail = 'Bridge quota exhausted.';
        else if (!status.available) status.detail = 'Bridge unavailable.';
      }
    } catch {
      status.detail = 'Bridge status probe failed.';
    }

    return status;
  }

  async listBridgeStatuses(): Promise<BridgeStatusSummary[]> {
    return Promise.all(
      ALL_BRIDGED_ENGINES.map((engineType) => this.probeBridgeStatus(engineType, true))
    );
  }

  setAgentModelProfile(agentId: string, profile: ModelProfile): void {
    this.agentModelOverrides.set(agentId, profile);
  }

  setAgentReasoningEffort(agentId: string, effort: ReasoningEffortLevel | undefined): void {
    if (effort === undefined) {
      this.agentReasoningEfforts.delete(agentId);
      return;
    }
    const normalized = normalizeReasoningEffort(effort);
    if (!normalized) {
      throw new OrchestratorValidationError(`Unsupported reasoningEffort: ${String(effort)}`);
    }
    this.agentReasoningEfforts.set(agentId, normalized);
  }

  getAgentReasoningEffort(agentId: string): ReasoningEffortLevel | undefined {
    return this.agentReasoningEfforts.get(agentId);
  }

  /**
   * Aborts any in-flight run, rejects pending tool approvals, and clears all
   * in-memory session state and disk collab snapshots for a deleted agent.
   */
  async cleanupAgentSession(agentId: string): Promise<void> {
    const trimmed = agentId.trim();
    if (!trimmed) {
      return;
    }

    const agent = this.orchestrator.store.getAgent(trimmed);
    const session = this.sessions.get(trimmed);
    const activeRun = session?.activeRun;

    if (activeRun) {
      activeRun.controller.abort(new Error('Agent session deleted'));
    }

    for (const [key, entry] of this.pendingApprovals.entries()) {
      if (entry.request.agentId !== trimmed) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ approved: false, feedback: 'Agent deleted.' });
      }
      this.pendingApprovals.delete(key);
    }

    if (activeRun) {
      await activeRun.promise.catch(() => {});
    }

    this.sessions.delete(trimmed);
    this.agentModelOverrides.delete(trimmed);
    this.agentClearanceOverrides.delete(trimmed);
    this.agentReasoningEfforts.delete(trimmed);

    const projectId = agent?.projectId ?? activeRun?.projectId;
    if (projectId) {
      await this.anchors.clearCollabGroupSnapshot?.(projectId, trimmed).catch(() => {});
    }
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
    if (
      params.runId !== undefined &&
      session.activeRun.runId !== params.runId &&
      session.activeRun.nativeRunId !== params.runId
    ) {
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
    let groupId: string | undefined;
    let terminalEventRecorded = false;
    try {
      // Sync Tier-0 collab-group-snapshot.md (undefined for standalone solo agents -> zero noise).
      const collabInfo = await this.syncAgentCollabSnapshot(project.projectId, agent.agentId);
      groupId = collabInfo.groupId;

      const effectiveWorkspaceRoot =
        agent.isolationMode === 'git_worktree' && agent.worktreePath
          ? agent.worktreePath
          : project.workspaceRoot;

      const context: RunContext = {
        project,
        agent,
        session,
        runId,
        controller,
        params,
        effectiveWorkspaceRoot,
        groupId,
        collabGroupSnapshot: collabInfo.snapshot
      };
      const summary =
        agent.engineType !== 'native'
          ? await this.executeBridgeRun(context, agent.engineType)
          : await this.executeNativeRun(context, await this.prepareNativeRun(context));
      terminalEventRecorded = summary.events.some(
        (ev) => ev.payload.type === 'run.finished' || ev.payload.type === 'run.paused'
      );
      return summary;
    } catch (err) {
      // Guarantee pre-flight or uncaught run errors ALWAYS emit a terminal `run.finished` failure
      // envelope over SSE/event_log and restore WAITING state so desktop clients never hang silently.
      if (!terminalEventRecorded) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        try {
          const failureEvent = this.orchestrator.recordEvent({
            projectId: project.projectId,
            agentId: agent.agentId,
            runId,
            ...(groupId !== undefined ? { groupId } : {}),
            timestamp: this.nowFn(),
            payload: {
              type: 'run.finished',
              status: controller.signal.aborted ? 'aborted' : 'failed',
              totalUsage: {
                inputTokens: 0,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 0
              },
              ...(controller.signal.aborted ? {} : { error: errorMessage })
            }
          });
          await this.trace.appendEvent(failureEvent).catch(() => {});
        } catch {
          // Best-effort failure broadcast when project/agent was already deleted.
        }
        await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch((stateErr) => {
          if (!(stateErr instanceof OrchestratorNotFoundError)) {
            throw stateErr;
          }
        });
      }
      throw err;
    }
  }

  private async prepareNativeRun(
    { project, agent, controller }: RunContext,
    fallbackModelId?: string
  ): Promise<NativeRun> {
    const model = await this.resolveModel(agent, fallbackModelId);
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

    return { runtime, model, allowedTiers };
  }

  private async executeNativeRun(
    context: RunContext,
    { runtime, model, allowedTiers }: NativeRun
  ): Promise<AgentRunSummary> {
    const {
      project, agent, session, runId, controller, params, effectiveWorkspaceRoot, groupId, collabGroupSnapshot
    } = context;
    const drainInboxMessages: InboxMessageDrainer = async () => {
      if (session.inbox.length === 0) {
        return [];
      }
      return session.inbox.splice(0, session.inbox.length);
    };

    const effectiveReasoningEffort =
      normalizeReasoningEffort(params.reasoningEffort) ??
      this.agentReasoningEfforts.get(agent.agentId);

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
      ...(params.compactFocus !== undefined ? { compactFocus: params.compactFocus } : {}),
      ...(effectiveReasoningEffort !== undefined
        ? { reasoningEffort: effectiveReasoningEffort }
        : {})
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
        await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch((err) => {
          if (!(err instanceof OrchestratorNotFoundError)) throw err;
        });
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

  private async bridgePreflight(
    engine: BridgedAgentEngineType,
    bridge: SessionBridge | undefined,
    signal: AbortSignal
  ): Promise<BridgeFailure | undefined> {
    if (!bridge) return { reason: 'unavailable', detail: 'Bridge is not registered.' };
    if (this.quotaExhausted(engine, bridge)) {
      return { reason: 'quota_exhausted', detail: 'Bridge quota exhausted or cooling down.' };
    }
    // isAvailable has no signal parameter. Let session.abort release the agent immediately.
    let onAbort!: () => void;
    const aborted = new Promise<boolean>((resolve) => {
      onAbort = () => resolve(false);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      if (await Promise.race([bridge.isAvailable(), aborted])) return undefined;
    } catch {
      // A failed health check is treated like an unavailable bridge.
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    return { reason: 'unavailable', detail: 'Bridge availability check failed.' };
  }

  private async prepareFallback(
    context: RunContext,
    engine: BridgedAgentEngineType,
    failure: BridgeFailure,
    hasAssistantText: boolean
  ): Promise<NativeRun | undefined> {
    if (context.controller.signal.aborted || failure.reason === 'error') return undefined;
    if (failure.reason === 'quota_exhausted' && !this.cooldownUntil.has(engine)) {
      this.cooldownUntil.set(engine, this.nowFn() + this.bridgeCooldownMs);
    }
    if (!this.enableBridgeFallbackToNative || hasAssistantText) return undefined;
    try {
      const preferredFallback =
        this.bridgeMetadata.get(engine)?.fallbackModelId ?? this.fallbackModelId;
      return await this.prepareNativeRun(context, preferredFallback);
    } catch {
      // No usable native model/provider. Preserve the original bridge result or error.
      return undefined;
    }
  }

  private async executeBridgeRun(
    context: RunContext,
    engineType: BridgedAgentEngineType
  ): Promise<AgentRunSummary> {
    const { project, agent, session, runId, controller, params, effectiveWorkspaceRoot, groupId } = context;
    const bridge = this.bridges.get(engineType);
    const scope = { projectId: project.projectId, agentId: agent.agentId, runId, groupId };
    const recordedEvents: EventEnvelope[] = [];
    const record = async (payload: EventEnvelope['payload'], timestamp?: number, eventGroup = groupId) => {
      const event = this.orchestrator.recordEvent({ ...scope, groupId: eventGroup, payload, timestamp });
      recordedEvents.push(event);
      await this.trace.appendEvent(event);
    };

    let endedPaused = false;
    let nativeCompleted = false;
    let finished = false;
    let assistantText = '';
    let retry: { native: NativeRun; failure: BridgeFailure } | undefined;
    const baseTurn = session.messages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
    const userMessage: CanonicalMessage = {
      id: `${runId}_msg_user_${baseTurn}`,
      role: 'user',
      turnIndex: baseTurn,
      blocks: [{ type: 'text', text: params.prompt }],
      createdAt: this.nowFn()
    };

    await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
    try {
      if (this.enableBridgeFallbackToNative && !controller.signal.aborted) {
        const failure = await this.bridgePreflight(engineType, bridge, controller.signal);
        if (failure) {
          const native = await this.prepareFallback(context, engineType, failure, false);
          if (native) retry = { native, failure };
        }
      }

      if (!retry && !controller.signal.aborted) {
        if (!bridge) {
          throw new OrchestratorValidationError(
            `No ExternalRuntimeBridge registered for engineType "${engineType}" (agent "${agent.agentId}").`
          );
        }
        session.messages.push(userMessage);
        const effectiveReasoningEffort =
          normalizeReasoningEffort(params.reasoningEffort) ??
          this.agentReasoningEfforts.get(agent.agentId);
        const dispatchModel = resolveBridgeDispatchModel(engineType, agent.modelId);
        const bridgeParams: ExtendedBridgeDispatchParams = {
          ...scope,
          initialSeq: this.orchestrator.getLatestEventSeq(project.projectId),
          workspaceRoot: effectiveWorkspaceRoot,
          prompt: params.prompt,
          signal: controller.signal,
          ...(dispatchModel !== undefined ? { model: dispatchModel } : {}),
          ...(effectiveReasoningEffort !== undefined
            ? { reasoningEffort: effectiveReasoningEffort }
            : {})
        };

        for await (const env of bridgeStream(bridge, bridgeParams)) {
          const abortedFrame = !('error' in env) &&
            env.payload.type === 'run.finished' && env.payload.status === 'aborted';
          if (controller.signal.aborted && !abortedFrame) break;
          const failure = 'error' in env
            ? bridgeFailure(env.error instanceof Error ? env.error.message : String(env.error))
            : env.payload.type === 'run.finished' && env.payload.status === 'failed'
              ? bridgeFailure(env.payload.error ?? '')
              : undefined;
          if (failure) {
            const native = await this.prepareFallback(context, engineType, failure, !!assistantText.trim());
            if (controller.signal.aborted) break;
            if (native) {
              // Suppress the failed terminal frame so subscribers see a single final outcome.
              retry = { native, failure };
              break;
            }
          }
          if ('error' in env) throw env.error;

          const payload = env.payload;
          if (payload.type === 'message.delta' && payload.channel === 'text') {
            assistantText += payload.delta;
          } else if (payload.type === 'tool.approval_required') {
            await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
          } else if (payload.type === 'tool.started' || payload.type === 'turn.llm_request') {
            await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
          } else if (payload.type === 'run.paused') {
            endedPaused = true;
            await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'PAUSED');
          }
          await record(payload, env.timestamp, env.groupId);
          if (payload.type === 'run.finished') {
            finished = true;
            break;
          }
        }
      }

      if (!finished && controller.signal.aborted) {
        retry = undefined;
        endedPaused = false;
        await record({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
        });
      }
      if (retry) {
        const nativeRunId = recordedEvents.length ? `${runId}_fallback` : runId;
        if (session.activeRun) session.activeRun.nativeRunId = nativeRunId;
        await record({
          type: 'bridge.fallback',
          fromEngine: engineType,
          toModelId: retry.native.model.id,
          ...retry.failure
        });
        // NativeRuntimeKernel appends the prompt itself. Retain only prior turns.
        if (session.messages.at(-1) === userMessage) session.messages.pop();
        const result = await this.executeNativeRun({ ...context, runId: nativeRunId }, retry.native);
        nativeCompleted = true;
        return { ...result, runId, events: [...recordedEvents, ...result.events] };
      }
    } finally {
      if (!retry && assistantText.length > 0) {
        session.messages.push({
          id: `${runId}_msg_assistant_${baseTurn}`,
          role: 'assistant',
          turnIndex: baseTurn,
          blocks: [{ type: 'text', text: assistantText }],
          createdAt: this.nowFn()
        });
      }
      if (!endedPaused && !nativeCompleted) {
        await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch((err) => {
          if (!(err instanceof OrchestratorNotFoundError)) throw err;
        });
      }
    }

    return {
      ...scope,
      events: recordedEvents,
      messages: cloneCanonicalMessages(session.messages),
      finalLifecycleState: endedPaused ? 'PAUSED' : 'WAITING'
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

  private async resolveModel(agent: AgentInstanceSummary, fallbackModelId?: string): Promise<ModelProfile> {
    const explicit = this.agentModelOverrides.get(agent.agentId);
    if (explicit) {
      return explicit;
    }
    if (this.resolveModelFn) {
      return this.resolveModelFn(agent);
    }
    for (const id of [agent.modelId, fallbackModelId]) {
      if (!id) continue;
      const profile = this.modelRegistry.get(id) ?? this.externalModelRegistry?.get(id);
      if (profile) return profile;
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
