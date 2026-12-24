import type {
  AcpProcessPool,
  BridgeDispatchParams,
  BridgeFailureReason,
  ExternalRuntimeBridge
} from '@fugue/bridges';
import type {
  AgentRuntime,
  ApprovalHandler,
  RuntimeKernelOptions,
  SessionProjectionCache,
  UserChoiceHandler
} from '@fugue/core';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  AcpSessionModelInfo,
  AgentEngineType,
  AgentInstanceSummary,
  AgentLifecycleState,
  BridgeRuntimeCapabilities,
  CanonicalMessage,
  ChatFileAttachment,
  ChatImageAttachment,
  CrossEngineHandoffMode,
  EventEnvelope,
  ExecutionMode,
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  FileLeaseCoordinator,
  GeneralUserPreferences,
  ModelProfile,
  ModelProviderAdapter,
  PeerOriginMetadata,
  PostToolVerificationHook,
  ProjectWorkspace,
  ProviderDialect,
  ProviderFamily,
  ReasoningEffortLevel,
  ReferencedPeerSnapshot,
  SandboxedTool,
  SessionSendRpcParams,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import type { BrowserBridgeDriver } from '@fugue/tools';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import type { InMemoryFileLeaseCoordinator } from '../file-lease.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type { SkillsManager } from '../skills-manager.js';
import { AUTO_RESUME_PROMPT_PREFIX } from '../store.js';
import type { SwarmEngine, SwarmRunCompletionInfo } from '../swarm-engine.js';
import type { GitWorktreeManager } from '../worktree-manager.js';

export interface AgentRuntimeFactoryContext {
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  model: ModelProfile;
  allowedTiers: AccessClearanceTier[];
  tools: SandboxedTool[];
  approvalHandler: ApprovalHandler;
  userChoiceHandler?: UserChoiceHandler;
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

export interface SessionBridge extends Omit<ExternalRuntimeBridge, 'capabilities'> {
  readonly capabilities?: BridgeRuntimeCapabilities;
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
  fallbackModelId?: string | null;
  capabilities?: BridgeRuntimeCapabilities;
}

export interface ProviderAuthErrorContext {
  projectId: string;
  agentId: string;
  runId: string;
  model: ModelProfile;
  status: 401 | 403;
  errorMessage: string;
}

export interface ModelProfileLookup {
  get(id: string): ModelProfile | undefined;
  getScoped?(lookup: {
    modelId: string;
    accountId?: string;
    providerId?: string;
    provider?: ProviderFamily;
    dialect?: ProviderDialect;
    baseUrl?: string;
  }): ModelProfile | undefined;
  listById?(modelId: string): ModelProfile[];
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
  /** Optional shared Phase U2 bounded LRU ACP process pool across all `acp:*` bridges. */
  acpProcessPool?: AcpProcessPool;
  /** Optional explicit JS/MJS daemon script path backing `--mcp-memory-bridge` stdio fallback. */
  mcpMemoryBridgeScriptPath?: string;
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
  /** Base workspace tools (e.g. createCoreToolSet()); mounted for project agents only. */
  baseTools?: SandboxedTool[] | ToolSetFactory;
  /** General-purpose smart tools mounted on BOTH standalone and project agents. */
  generalTools?: SandboxedTool[] | ToolSetFactory;
  /** Optional Native SwarmEngine for autonomous multi-agent swarm coordination. */
  swarmEngine?: SwarmEngine;
  /** Optional GitWorktreeManager used when forking `git_worktree` agents (`P1-08`). */
  worktreeManager?: GitWorktreeManager;
  /** Optional shadow-Git workspace checkpoint manager for file-restoring rewinds (`v0.6.0`). */
  checkpointManager?: WorkspaceCheckpointManager;
  /** Optional Skills & persistent MEMORY.md manager (`v0.6.0`). */
  skillsManager?: SkillsManager;
  /** Optional embedded browser IPC bridge driver powering `browser_*` agent tools (`v0.6.0`). */
  browserDriver?: BrowserBridgeDriver;
  /** Optional hardware-adaptive resource governor throttling heavy shell/build tools cleanly. */
  resourceGovernor?: AdaptiveResourceGovernor;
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
  /** Hook notified when a native run fails due to HTTP 401/403 provider authentication rejection. */
  onProviderAuthError?: (context: ProviderAuthErrorContext) => void | Promise<void>;
  /** Optional provider for the live global execution permission policy. */
  getPermissionPolicy?: () => ExecutionPermissionPolicy;
  /** Optional provider for the live user general preferences (e.g. customInstructions). */
  getGeneralPreferences?: () => GeneralUserPreferences;
  /** Optional provider returning extra sandboxed tools (e.g. connected enabled MCP tools). */
  getExtraTools?: () => SandboxedTool[];
  /** Optional clock provider. */
  now?: () => number;
}

export const MAX_AUTO_RESUME_AGE_MS = 30 * 60 * 1000;

export const AUTO_RESUME_CONTINUATION_PROMPT = `${AUTO_RESUME_PROMPT_PREFIX} Fugue restarted (for example, during an in-app update) while this task was actively running. If a tool call was interrupted, inspect current workspace or process state as needed and continue the user's task seamlessly without repeating already-completed work.`;

export interface AutoResumeInterruptedAgentsOptions {
  /** Maximum age (ms) since latest persisted message/event eligible for automatic resumption (default: 30 minutes). */
  maxAgeMs?: number;
  /** Optional readiness predicate (e.g. checking unlocked vault / configured provider credentials). */
  canRunModel?: (agent: AgentInstanceSummary) => boolean;
}

export interface AutoResumeInterruptedAgentsResult {
  resumedAgentIds: string[];
  skippedAgentIds: string[];
  runIdsByAgentId: Record<string, string>;
}

export interface LaunchRunParams extends SessionSendRpcParams {
  userMessageSource?: 'user' | 'wakeup' | 'system';
  suppressUserMessageEvent?: boolean;
  peerOrigin?: PeerOriginMetadata;
  referencedPeers?: ReferencedPeerSnapshot[];
}

export interface RunContext {
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  session: AgentSessionState;
  runId: string;
  controller: AbortController;
  params: SessionSendRpcParams;
  executionMode?: ExecutionMode;
  userMessageSource: 'user' | 'wakeup' | 'system';
  suppressUserMessageEvent: boolean;
  peerOrigin?: PeerOriginMetadata;
  referencedPeers?: ReferencedPeerSnapshot[];
  userMessageRecorded: boolean;
  priorCanonicalMessages: CanonicalMessage[];
  prePersistedUserMessageId?: string;
  swarmMode: boolean;
  effectiveWorkspaceRoot: string;
  groupId?: string;
  collabStaticTopology?: string;
  collabGroupSnapshot?: string;
}

export interface NativeRun {
  model: ModelProfile;
  runtime: AgentRuntime;
  allowedTiers: AccessClearanceTier[];
}

export interface BridgeFailure {
  reason: BridgeFailureReason;
  detail: string;
}

export type ExtendedBridgeDispatchParams = BridgeDispatchParams & {
  model?: string;
  reasoningEffort?: ReasoningEffortLevel;
  executionMode?: ExecutionMode;
};

export interface ActiveRunState {
  nativeRunId?: string;
  readonly runId: string;
  readonly projectId: string;
  readonly controller: AbortController;
  permissionMode?: ExecutionPermissionMode;
  /** Run-scoped peer agent IDs explicitly dragged/attached by the user on this turn (auto-grants read_peer_context only). */
  readonly explicitReadPeerIds?: ReadonlySet<string>;
  /** Unconfirmed pre-persisted user turn ID excluded from fallback remote-sync staging (`P2-4`). */
  prePersistedUserMessageId?: string;
  swarmCompletion?: SwarmRunCompletionInfo;
  promise: Promise<AgentRunSummary>;
}

export interface PendingSteeringOptions {
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: SessionSendRpcParams['permissionMode'];
  executionMode?: ExecutionMode;
  swarmMode?: boolean;
  clientMessageId?: string;
  attachments?: ChatImageAttachment[];
  fileAttachments?: ChatFileAttachment[];
  referencedPeerAgentIds?: string[];
  suppressUserMessageEvent?: boolean;
}

export interface AgentSessionState {
  messages: CanonicalMessage[];
  readonly fileHashTracker: Map<string, string>;
  readonly inbox: CanonicalMessage[];
  readonly sessionAllowRules: Set<string>;
  /** Revocable cross-project peer access grants (`agent:<agentId>` or `project:<projectId>`) (`P0-04`). */
  readonly peerAccessGrants: Set<string>;
  /** Observed KB document clearance tiers for mid-session model downgrade redaction (`P1-16`). */
  readonly observedDocClearance: Map<string, AccessClearanceTier>;
  /** Observed KB lineage clearance tiers for mid-session model downgrade redaction (`P1-16`). */
  readonly observedLineageClearance: Map<string, AccessClearanceTier>;
  /** Tracks whether a pending pre-persisted user message came from an unanswered failed init (`P1-09`). */
  danglingFailedUserMessageId?: string;
  /** Tracks the engineType that executed the most recent turn in this session (`v0.7.0`). */
  lastEngineType?: AgentEngineType;
  /** Live Phase U2 ACP session metadata cache per engine (`availableModels`, `lastHandoffMode`). */
  readonly liveAcpMetaByEngine: Map<
    BridgedAgentEngineType,
    { availableModels?: AcpSessionModelInfo[]; lastHandoffMode?: CrossEngineHandoffMode }
  >;
  readonly projectionCache: SessionProjectionCache;
  /** Isolated single-engine Tier-2 projection cache used when `shareCrossEngineMemory` is false (`QA-P1-05`). */
  isolatedProjectionCache?: SessionProjectionCache;
  /** Concurrent remote `sync.delta` messages staged while `activeRun` is streaming (`QA-P0-04`). */
  pendingRemoteSyncMessages?: CanonicalMessage[];
  pendingSwarmWakeup?: boolean;
  pendingSteeringFollowup?: boolean;
  pendingSteeringOptions?: PendingSteeringOptions;
  activeRun?: ActiveRunState;
}

export interface SessionSyncCollabResult {
  groupId?: string;
  snapshot?: string;
  staticTopology?: string;
  dynamicSnapshot?: string;
}
