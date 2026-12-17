import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  buildCrossEngineHandoffPrompt,
  classifyBridgeFailureReason,
  type BridgeDispatchParams,
  type BridgeFailureReason,
  type ExternalRuntimeBridge
} from '@fugue/bridges';
import {
  DEFAULT_SYSTEM_PROMPT,
  DynamicTokenEstimator,
  GENERAL_CHAT_SYSTEM_PROMPT,
  NativeRuntimeKernel,
  readArtifactById,
  SessionProjectionCache,
  type AgentRunInput,
  type AgentRuntime,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type RuntimeKernelOptions,
  type UserChoiceHandler
} from '@fugue/core';
import { createKnowledgeTools, type TemporalKnowledgeEngine } from '@fugue/knowledge';
import {
  buildToolPermissionRuleKeys,
  createBrowserTools,
  createMemoryTools,
  createPlanTools,
  type BrowserBridgeDriver
} from '@fugue/tools';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  resolveAllowedClearanceTiers,
  resolveModelThinkingSupport,
  type AccessClearanceTier,
  type AgentEngineType,
  type AgentForkRpcParams,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AgentPlanSnapshot,
  type AnchoredStateCard,
  type BridgeRuntimeCapabilities,
  type BridgeStatusSummary,
  type CanonicalMessage,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ContentBlock,
  type CrossEngineContextHandoff,
  type EventEnvelope,
  type ExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type ExplicitReasoningEffort,
  type FileLeaseCoordinator,
  type GeneralUserPreferences,
  type InboxMessageDrainer,
  type ModelProfile,
  type ModelProviderAdapter,
  type PostToolVerificationHook,
  type ProjectWorkspace,
  type ProviderDialect,
  type ProviderFamily,
  type ReasoningEffortLevel,
  type SandboxedTool,
  type SessionAbortRpcParams,
  type SessionAbortRpcResult,
  type SessionAnswerChoiceRpcParams,
  type SessionAnswerChoiceRpcResult,
  type SessionApproveToolRpcParams,
  type SessionApproveToolRpcResult,
  type SessionCompactRpcParams,
  type SessionCompactRpcResult,
  type SessionGoalAnchor,
  type SessionRewindToMessageRpcParams,
  type SessionRewindToMessageRpcResult,
  type SessionSendRpcParams,
  type SessionSendRpcResult,
  type SessionSideChatRpcParams,
  type SessionSideChatRpcResult,
  type Tier0AnchorStore,
  type TokenUsage,
  type TraceRecorder,
  type UserChoiceRequest
} from '@fugue/protocol';
import type { WorkspaceCheckpointManager } from './checkpoint-manager.js';
import { createCollaborationTools } from './collab-tools.js';
import { InMemoryFileLeaseCoordinator } from './file-lease.js';
import { ForkRewindService } from './fork-rewind-service.js';
import { InteractionRegistry } from './interaction-registry.js';
import {
  createPeerTools,
  type CrossProjectPeerAccessRequest,
  type PeerMessageDeliveryParams,
  type PeerMessageDeliveryResult
} from './peer-tools.js';
import {
  CrossProjectIsolationError,
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type AgentWakeupEvent,
  type LocalWorkspaceOrchestrator
} from './orchestrator.js';
import { AdaptiveResourceGovernor } from './resource-governor.js';
import type { SkillsManager } from './skills-manager.js';
import {
  AUTO_RESUME_PROMPT_PREFIX,
  formatAttachedFileContentBlock,
  healInterruptedToolCalls,
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments,
  type InterruptedAgentClaim
} from './store.js';
import type {
  SwarmEngine,
  SwarmRunCompletionInfo,
  SwarmSessionHostBridge
} from './swarm-engine.js';
import type { GitWorktreeManager } from './worktree-manager.js';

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
  /** Base workspace tools (e.g. createCoreToolSet()); mounted for project agents only. */
  baseTools?: SandboxedTool[] | ToolSetFactory;
  /** General-purpose smart tools (e.g. createGeneralPurposeTools(): web_search, web_fetch, open_url, ask_user_choice); mounted on BOTH standalone and project agents. */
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
  /** Optional provider returning extra sandboxed tools (e.g. connected enabled MCP tools) for both standalone and project agents. */
  getExtraTools?: () => SandboxedTool[];
  /** Optional clock provider. */
  now?: () => number;
}

export const MAX_AUTO_RESUME_AGE_MS = 30 * 60 * 1000;

const AUTO_RESUME_CONTINUATION_PROMPT = `${AUTO_RESUME_PROMPT_PREFIX} Fugue restarted (for example, during an in-app update) while this task was actively running. If a tool call was interrupted, inspect current workspace or process state as needed and continue the user's task seamlessly without repeating already-completed work.`;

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

interface LaunchRunParams extends SessionSendRpcParams {
  userMessageSource?: 'user' | 'wakeup' | 'system';
  suppressUserMessageEvent?: boolean;
}

interface RunContext {
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  session: AgentSessionState;
  runId: string;
  controller: AbortController;
  params: SessionSendRpcParams;
  userMessageSource: 'user' | 'wakeup' | 'system';
  suppressUserMessageEvent: boolean;
  userMessageRecorded: boolean;
  priorCanonicalMessages: CanonicalMessage[];
  prePersistedUserMessageId?: string;
  swarmMode: boolean;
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
  permissionMode?: ExecutionPermissionMode;
  swarmCompletion?: SwarmRunCompletionInfo;
  promise: Promise<AgentRunSummary>;
}

interface PendingSteeringOptions {
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: SessionSendRpcParams['permissionMode'];
  swarmMode?: boolean;
  clientMessageId?: string;
}

interface AgentSessionState {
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
  /** Tracks the engineType that executed the most recent turn in this session for lossless cross-vendor handoffs (`v0.7.0`). */
  lastEngineType?: AgentEngineType;
  readonly projectionCache: SessionProjectionCache;
  pendingSwarmWakeup?: boolean;
  pendingSteeringFollowup?: boolean;
  pendingSteeringOptions?: PendingSteeringOptions;
  activeRun?: ActiveRunState;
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

  async clearGoalAnchor(projectId: string, sessionId: string): Promise<void> {
    this.goals.delete(`${projectId}\0${sessionId}`);
  }

  async clearStateCard(projectId: string, sessionId: string): Promise<void> {
    this.cards.delete(`${projectId}\0${sessionId}`);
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
  'opencode/default',
  'claude-code',
  'acp:claude-code',
  'acp:codex',
  'acp:gemini',
  'acp:dsh',
  'acp:opencode'
]);

type ExtendedBridgeDispatchParams = BridgeDispatchParams & {
  model?: string;
  reasoningEffort?: ReasoningEffortLevel;
};

function resolveBridgeDispatchModel(
  _engineType: BridgedAgentEngineType,
  modelId: string,
  configuredModel?: string
): string | undefined {
  const trimmed = modelId.trim();
  if (
    trimmed &&
    !GENERIC_BRIDGE_MODEL_ALIASES.has(trimmed.toLowerCase()) &&
    !trimmed.toLowerCase().startsWith('acp:custom:')
  ) {
    return trimmed;
  }
  const fallback = configuredModel?.trim();
  if (
    fallback &&
    !GENERIC_BRIDGE_MODEL_ALIASES.has(fallback.toLowerCase()) &&
    !fallback.toLowerCase().startsWith('acp:custom:')
  ) {
    return fallback;
  }
  return undefined;
}

function detectProviderAuthHttpStatus(errOrMessage: unknown): 401 | 403 | undefined {
  if (typeof errOrMessage === 'object' && errOrMessage !== null && 'status' in errOrMessage) {
    const status = (errOrMessage as { status?: unknown }).status;
    if (status === 401 || status === 403) {
      return status;
    }
  }
  const text =
    errOrMessage instanceof Error
      ? errOrMessage.message
      : typeof errOrMessage === 'string'
        ? errOrMessage
        : '';
  if (!text) {
    return undefined;
  }
  if (
    /\bHTTP\s*401\b|\b401\s+Unauthorized\b|\binvalid_api_key\b|\bauthentication_error\b|Incorrect API key/i.test(
      text
    )
  ) {
    return 401;
  }
  if (/\bHTTP\s*403\b|\b403\s+Forbidden\b/i.test(text)) {
    return 403;
  }
  return undefined;
}

const CLEARANCE_RANK: Readonly<Record<AccessClearanceTier, number>> = {
  public: 0,
  internal: 1,
  confidential: 2
};

function maxClearanceRank(tiers: readonly AccessClearanceTier[]): number {
  let maxRank = -1;
  for (const tier of tiers) {
    const rank = CLEARANCE_RANK[tier] ?? -1;
    if (rank > maxRank) {
      maxRank = rank;
    }
  }
  return maxRank;
}

function extractArtifactIdsFromText(text: string): string[] {
  const found: string[] = [];
  const regex = /artifact=([A-Za-z0-9_.-]+)/g;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    if (match[1]) {
      found.push(match[1]);
    }
    match = regex.exec(text);
  }
  return found;
}

function detectExceedingClearanceTier(
  text: string,
  allowedTierSet: ReadonlySet<AccessClearanceTier>,
  docClearances: ReadonlyMap<string, AccessClearanceTier>,
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>
): AccessClearanceTier | undefined {
  if (!text) {
    return undefined;
  }
  for (const [docId, tier] of docClearances.entries()) {
    if (!allowedTierSet.has(tier) && docId.length > 0 && text.includes(docId)) {
      return tier;
    }
  }
  for (const [lineageId, tier] of lineageClearances.entries()) {
    if (!allowedTierSet.has(tier) && lineageId.length > 0 && text.includes(lineageId)) {
      return tier;
    }
  }
  if (
    !allowedTierSet.has('confidential') &&
    /(?:\btier\s*[:=]\s*["']?confidential\b|\baccessTier["']?\s*[:=]\s*["']?confidential["']?|\[clearance\s*[:=]\s*confidential\])/i.test(
      text
    )
  ) {
    return 'confidential';
  }
  if (
    !allowedTierSet.has('internal') &&
    /(?:\btier\s*[:=]\s*["']?internal\b|\baccessTier["']?\s*[:=]\s*["']?internal["']?|\[clearance\s*[:=]\s*internal\])/i.test(
      text
    )
  ) {
    return 'internal';
  }
  return undefined;
}

/**
 * P1-16: Produces a non-destructive clearance-redacted copy of historical `CanonicalMessage[]`
 * before each outbound LLM request or recall query so switching mid-conversation from a
 * high-clearance model (`private_local` / `enterprise_lan`) to a lower-clearance model
 * (`public_cloud` / `external_bridge`) never leaks confidential tool outputs, citations,
 * compaction summaries, or archived artifacts.
 */
function sanitizeMessagesForModelClearance(params: {
  messages: readonly CanonicalMessage[];
  allowedTiers: readonly AccessClearanceTier[];
  activeModelId: string;
  docClearances: ReadonlyMap<string, AccessClearanceTier>;
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
}): { messages: CanonicalMessage[]; blockedArtifactIds: Map<string, AccessClearanceTier> } {
  const allowedSet = new Set<AccessClearanceTier>(params.allowedTiers);
  const blockedArtifactIds = new Map<string, AccessClearanceTier>();

  if (
    allowedSet.has('public') &&
    allowedSet.has('internal') &&
    allowedSet.has('confidential')
  ) {
    return {
      messages: cloneCanonicalMessages(params.messages),
      blockedArtifactIds
    };
  }

  const allowedLabel = params.allowedTiers.length > 0 ? params.allowedTiers.join(', ') : 'none';
  const redactedRunTurnIndices = new Map<number, AccessClearanceTier>();

  // Pass 1: identify restricted tool results, citations, and turns
  for (const msg of params.messages) {
    for (const block of msg.blocks) {
      if (block.type === 'tool_result') {
        const tier = detectExceedingClearanceTier(
          block.content,
          allowedSet,
          params.docClearances,
          params.lineageClearances
        );
        if (tier) {
          redactedRunTurnIndices.set(msg.turnIndex, tier);
          for (const artId of extractArtifactIdsFromText(block.content)) {
            blockedArtifactIds.set(artId, tier);
          }
          if (block.archivedArtifactPath) {
            const base = path.basename(block.archivedArtifactPath).replace(/\.[^.]+$/, '');
            if (base) {
              blockedArtifactIds.set(base, tier);
            }
          }
        }
      } else if (block.type === 'text') {
        const tier = detectExceedingClearanceTier(
          block.text,
          allowedSet,
          params.docClearances,
          params.lineageClearances
        );
        if (tier) {
          redactedRunTurnIndices.set(msg.turnIndex, tier);
          for (const artId of extractArtifactIdsFromText(block.text)) {
            blockedArtifactIds.set(artId, tier);
          }
        }
      }
    }
  }

  // Pass 2: redact restricted blocks in a cloned array without mutating canonical messages
  let activeTaintedTier: AccessClearanceTier | undefined;
  const sanitized: CanonicalMessage[] = params.messages.map((msg) => {
    if (msg.role === 'user' && !msg.blocks.some((b) => b.type === 'text' && b.text.startsWith('[Session compacted'))) {
      activeTaintedTier = undefined;
    }

    const blocks: ContentBlock[] = msg.blocks.map((block) => {
      if (block.type === 'tool_result') {
        const exceeded =
          detectExceedingClearanceTier(
            block.content,
            allowedSet,
            params.docClearances,
            params.lineageClearances
          ) ??
          ((block.toolName.startsWith('kb_') || block.toolName === 'recall_session_history')
            ? redactedRunTurnIndices.get(msg.turnIndex)
            : undefined);
        if (exceeded) {
          activeTaintedTier = exceeded;
          return {
            type: 'tool_result',
            callId: block.callId,
            toolName: block.toolName,
            isError: block.isError,
            content: `[REDACTED: Historical ${block.toolName} output requires "${exceeded}" clearance, which exceeds active model "${params.activeModelId}" max data clearance (${allowedLabel}).]`
          };
        }
        return cloneCanonicalBlock(block);
      }

      if (block.type === 'text') {
        const directExceeded = detectExceedingClearanceTier(
          block.text,
          allowedSet,
          params.docClearances,
          params.lineageClearances
        );
        const turnExceeded =
          directExceeded ??
          (msg.role === 'assistant'
            ? (redactedRunTurnIndices.get(msg.turnIndex) ?? activeTaintedTier)
            : undefined);
        if (turnExceeded) {
          return {
            type: 'text',
            text: `[REDACTED: Historical content/citation referencing "${turnExceeded}" clearance data withheld for active model "${params.activeModelId}" (max clearance: ${allowedLabel}).]`
          };
        }
        return cloneCanonicalBlock(block);
      }

      if (block.type === 'thinking') {
        const directExceeded = detectExceedingClearanceTier(
          block.thinking,
          allowedSet,
          params.docClearances,
          params.lineageClearances
        );
        const turnExceeded =
          directExceeded ?? redactedRunTurnIndices.get(msg.turnIndex) ?? activeTaintedTier;
        if (turnExceeded) {
          return {
            type: 'thinking',
            thinking: `[REDACTED: Historical reasoning referencing "${turnExceeded}" clearance data withheld.]`
          };
        }
        return cloneCanonicalBlock(block);
      }

      return cloneCanonicalBlock(block);
    });

    return {
      ...msg,
      blocks
    };
  });

  return { messages: sanitized, blockedArtifactIds };
}

function buildUserContentBlocksForHost(
  prompt: string,
  attachments?: readonly ChatImageAttachment[],
  fileAttachments?: readonly ChatFileAttachment[]
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const hasImages = Boolean(attachments && attachments.length > 0);
  const hasFiles = Boolean(fileAttachments && fileAttachments.length > 0);
  if (prompt.length > 0 || (!hasImages && !hasFiles)) {
    blocks.push({ type: 'text', text: prompt });
  }
  if (fileAttachments && fileAttachments.length > 0) {
    for (const fileAtt of fileAttachments) {
      blocks.push({
        type: 'text',
        text: formatAttachedFileContentBlock(fileAtt)
      });
    }
  }
  if (attachments && attachments.length > 0) {
    for (const att of attachments) {
      blocks.push({
        type: 'image',
        mimeType: att.mimeType,
        dataBase64: att.dataBase64,
        ...(att.fileName !== undefined ? { fileName: att.fileName } : {}),
        ...(att.width !== undefined ? { width: att.width } : {}),
        ...(att.height !== undefined ? { height: att.height } : {})
      });
    }
  }
  return blocks;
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

const REASONING_EFFORT_RANK_ORDER: readonly Exclude<ExplicitReasoningEffort, 'none'>[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
];

/**
 * Reconciles a requested or agent-stored reasoning effort against the target model's
 * live thinking capabilities so switching mid-session from e.g. `xhigh` on an effort-tier
 * model to a `none` or `always_on` model never forwards an incompatible effort parameter.
 */
export function reconcileReasoningEffortForModel(
  effort: ReasoningEffortLevel | undefined,
  model: ModelProfile
): ReasoningEffortLevel | undefined {
  if (effort === undefined || effort === 'default') {
    return effort;
  }
  const support = resolveModelThinkingSupport(model.capabilities);
  if (support.mode === 'none' || support.mode === 'always_on') {
    return undefined;
  }
  if (support.efforts.includes(effort)) {
    return effort;
  }
  if (effort === 'none') {
    return undefined;
  }
  const targetRank = REASONING_EFFORT_RANK_ORDER.indexOf(effort);
  if (targetRank < 0) {
    return undefined;
  }
  let best: Exclude<ExplicitReasoningEffort, 'none'> | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < REASONING_EFFORT_RANK_ORDER.length; i += 1) {
    const candidate = REASONING_EFFORT_RANK_ORDER[i];
    if (!candidate || !support.efforts.includes(candidate)) {
      continue;
    }
    const dist = Math.abs(i - targetRank);
    if (dist <= bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function cloneCanonicalBlock(block: ContentBlock): ContentBlock {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        ...(block.originProvider !== undefined ? { originProvider: block.originProvider } : {}),
        ...(block.originModelId !== undefined ? { originModelId: block.originModelId } : {}),
        ...(block.providerOpaqueMeta !== undefined
          ? { providerOpaqueMeta: { ...block.providerOpaqueMeta } }
          : {})
      };
    case 'tool_call':
      return {
        type: 'tool_call',
        callId: block.callId,
        toolName: block.toolName,
        args: { ...block.args },
        ...(block.rawArgumentsJson !== undefined
          ? { rawArgumentsJson: block.rawArgumentsJson }
          : {})
      };
    case 'image':
      return {
        type: 'image',
        mimeType: block.mimeType,
        dataBase64: block.dataBase64,
        ...(block.fileName !== undefined ? { fileName: block.fileName } : {}),
        ...(block.width !== undefined ? { width: block.width } : {}),
        ...(block.height !== undefined ? { height: block.height } : {})
      };
    case 'tool_result':
      return {
        type: 'tool_result',
        callId: block.callId,
        toolName: block.toolName,
        content: block.content,
        isError: block.isError,
        ...(block.archivedArtifactPath !== undefined
          ? { archivedArtifactPath: block.archivedArtifactPath }
          : {})
      };
  }
}

function cloneCanonicalMessages(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  return messages.map((msg) => ({
    ...msg,
    blocks: msg.blocks.map(cloneCanonicalBlock)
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

function formatMessageForRecall(msg: CanonicalMessage, maxChars = 1_500): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push(block.text.trim());
    } else if (block.type === 'tool_call') {
      parts.push(`[tool_call ${block.toolName}(${JSON.stringify(block.args)})]`);
    } else if (block.type === 'tool_result') {
      parts.push(`[tool_result ${block.toolName}]: ${block.content.trim()}`);
    }
  }
  const combined = parts.join('\n').trim();
  const clipped =
    combined.length > maxChars ? `${combined.slice(0, Math.max(64, maxChars - 3))}...` : combined;
  const modelMeta = msg.originModelId ? ` | model=${msg.originModelId}` : '';
  return `[Turn ${msg.turnIndex} | ${msg.role}${modelMeta}]\n${clipped || '(empty)'}`;
}

export function createRecallSessionHistoryTool(deps: {
  getMessages: () => readonly CanonicalMessage[];
  getArtifactDirs: () => readonly string[];
  isArtifactBlocked?: (artifactId: string) => AccessClearanceTier | undefined;
}): SandboxedTool {
  return {
    definition: {
      name: 'recall_session_history',
      description:
        'Retrieve verbatim earlier conversation turns or archived tool outputs from this session ledger by keyword query, turn range, or artifactId. Use when earlier topics or tool clues were compressed out of the active model window.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Case-insensitive keyword or phrase to search across earlier turns.'
          },
          startTurn: {
            type: 'integer',
            minimum: 1,
            description: 'Inclusive starting turnIndex to inspect.'
          },
          endTurn: {
            type: 'integer',
            minimum: 1,
            description: 'Inclusive ending turnIndex to inspect.'
          },
          artifactId: {
            type: 'string',
            description:
              'Exact artifact ID from a [Tool Clue | ... | artifact=<id>] stub to retrieve raw tool output.'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: 'Maximum matching turns to return (default: 6, max: 20).'
          }
        },
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    async execute(args: Record<string, unknown>) {
      const rawArtifactId = typeof args['artifactId'] === 'string' ? args['artifactId'].trim() : '';
      if (rawArtifactId.length > 0) {
        const blockedTier = deps.isArtifactBlocked?.(rawArtifactId);
        if (blockedTier) {
          return {
            ok: false,
            output: `[REDACTED: Archived artifact "${rawArtifactId}" requires "${blockedTier}" clearance, exceeding the active model's data clearance.]`
          };
        }
        const artifact = readArtifactById(deps.getArtifactDirs(), rawArtifactId, 12_000);
        if (!artifact) {
          return {
            ok: false,
            output: `Archived artifact "${rawArtifactId}" was not found (it may have been evicted by the bounded LRU cache). Re-run the original read/search tool to inspect fresh content.`
          };
        }
        const suffix = artifact.truncated ? '\n... [artifact output truncated at 12,000 chars]' : '';
        return {
          ok: true,
          output: `[Artifact ${rawArtifactId} | path=${artifact.artifactPath}]\n${artifact.content}${suffix}`
        };
      }

      const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
      const startTurn =
        typeof args['startTurn'] === 'number' && Number.isInteger(args['startTurn'])
          ? args['startTurn']
          : undefined;
      const endTurn =
        typeof args['endTurn'] === 'number' && Number.isInteger(args['endTurn'])
          ? args['endTurn']
          : undefined;
      const limit =
        typeof args['limit'] === 'number' && Number.isInteger(args['limit'])
          ? Math.min(20, Math.max(1, args['limit']))
          : 6;

      let candidates = [...deps.getMessages()];
      if (startTurn !== undefined) {
        candidates = candidates.filter((msg) => msg.turnIndex >= startTurn);
      }
      if (endTurn !== undefined) {
        candidates = candidates.filter((msg) => msg.turnIndex <= endTurn);
      }

      if (candidates.length === 0) {
        return {
          ok: true,
          output: 'No matching turns found in the session ledger for the requested range.'
        };
      }

      let selected: CanonicalMessage[];
      if (query.length > 0) {
        const lowerQuery = query.toLowerCase();
        const keywords = lowerQuery.split(/\s+/).filter((token) => token.length > 0);
        const scored: Array<{ msg: CanonicalMessage; score: number }> = [];
        for (const msg of candidates) {
          const formatted = formatMessageForRecall(msg, 4_000).toLowerCase();
          let score = 0;
          if (formatted.includes(lowerQuery)) {
            score += 10;
          }
          for (const kw of keywords) {
            if (formatted.includes(kw)) {
              score += 2;
            }
          }
          if (score > 0) {
            scored.push({ msg, score });
          }
        }
        if (scored.length === 0) {
          return {
            ok: true,
            output: `No turns in the session ledger matched query "${query}".`
          };
        }
        scored.sort((a, b) => b.score - a.score || b.msg.turnIndex - a.msg.turnIndex);
        selected = scored
          .slice(0, limit)
          .map((item) => item.msg)
          .sort((a, b) => a.turnIndex - b.turnIndex || a.createdAt - b.createdAt);
      } else {
        selected = candidates.slice(0, limit);
      }

      const chunks: string[] = [];
      let totalChars = 0;
      const maxTotalChars = 12_000;
      for (const msg of selected) {
        const block = formatMessageForRecall(msg, 1_500);
        if (totalChars + block.length > maxTotalChars && chunks.length > 0) {
          break;
        }
        chunks.push(block);
        totalChars += block.length + 2;
      }

      return {
        ok: true,
        output: `Recalled ${chunks.length} turn(s) from canonical session ledger (${deps.getMessages().length} total messages):\n\n${chunks.join('\n\n---\n\n')}`
      };
    }
  };
}

/**
 * Layer 2 <-> Layer 3 runtime session host bridging `LocalWorkspaceOrchestrator`,
 * `InMemoryFileLeaseCoordinator`, `TemporalKnowledgeEngine` (ACL-enforced by
 * `ModelProfile.trustDomain`), `Tier0AnchorStore`, and Layer-3 `AgentRuntime`
 * instances (`NativeRuntimeKernel` or custom factories).
 */
export class AgentSessionHost implements SwarmSessionHostBridge {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly fileLease: InMemoryFileLeaseCoordinator;
  readonly resourceGovernor: AdaptiveResourceGovernor;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;

  private readonly provider?: ModelProviderAdapter | ProviderResolver;
  private readonly staticRuntime?: AgentRuntime;
  private readonly runtimeFactory?: AgentRuntimeFactory;
  private readonly bridges = new Map<BridgedAgentEngineType, SessionBridge>();
  private readonly bridgeMetadata = new Map<BridgedAgentEngineType, BridgeRegistrationMetadata>();
  private readonly lastKnownBridgeAvailability = new Map<BridgedAgentEngineType, boolean>();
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
  private readonly activePeerDepthByAgent = new Map<string, number>();
  private readonly baseToolsOption?: SandboxedTool[] | ToolSetFactory;
  private readonly generalToolsOption?: SandboxedTool[] | ToolSetFactory;
  private swarmEngine?: SwarmEngine;
  private worktreeManager?: GitWorktreeManager;
  private checkpointManager?: WorkspaceCheckpointManager;
  private skillsManager?: SkillsManager;
  private browserDriver?: BrowserBridgeDriver;
  private readonly verificationHooks?: PostToolVerificationHook[];
  private readonly kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  private readonly projectClearanceOverrides: Map<string, AccessClearanceTier[]>;
  private readonly agentClearanceOverrides: Map<string, AccessClearanceTier[]>;
  private readonly autoStartOnWakeup: boolean;
  private readonly onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;
  private readonly onProviderAuthError?: (context: ProviderAuthErrorContext) => void | Promise<void>;
  private readonly getPermissionPolicy?: () => ExecutionPermissionPolicy;
  private readonly getGeneralPreferences?: () => GeneralUserPreferences;
  private readonly getExtraTools?: () => SandboxedTool[];

  private readonly sessions = new Map<string, AgentSessionState>();
  private readonly tokenEstimatorsByModelId = new Map<string, DynamicTokenEstimator>();
  private readonly interactions: InteractionRegistry;
  private readonly forkRewind: ForkRewindService;
  private readonly peerDispatchQueues = new Map<string, Promise<unknown>>();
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
    this.resourceGovernor =
      options.resourceGovernor ??
      new AdaptiveResourceGovernor(options.now ? { now: options.now } : {});
    this.knowledge = options.knowledge;
    this.anchors = options.anchors ?? new InMemoryTier0AnchorStore();
    this.trace = options.trace ?? NOOP_TRACE_RECORDER;
    this.provider = options.provider;
    this.staticRuntime = options.runtime;
    this.runtimeFactory = options.runtimeFactory;
    this.resolveModelFn = options.resolveModel;
    this.baseToolsOption = options.baseTools;
    this.generalToolsOption = options.generalTools;
    this.swarmEngine = options.swarmEngine;
    this.worktreeManager = options.worktreeManager;
    this.checkpointManager = options.checkpointManager;
    this.skillsManager = options.skillsManager;
    this.browserDriver = options.browserDriver;
    this.verificationHooks = options.verificationHooks;
    this.kernelOptions = options.kernelOptions;
    this.projectClearanceOverrides = toTierOverrideMap(options.projectClearanceOverrides);
    this.agentClearanceOverrides = toTierOverrideMap(options.agentClearanceOverrides);
    this.autoStartOnWakeup = options.autoStartOnWakeup ?? false;
    this.onRunError = options.onRunError;
    this.onProviderAuthError = options.onProviderAuthError;
    this.getPermissionPolicy = options.getPermissionPolicy;
    this.getGeneralPreferences = options.getGeneralPreferences;
    this.getExtraTools = options.getExtraTools;

    this.interactions = new InteractionRegistry({
      orchestrator: this.orchestrator,
      trace: this.trace,
      now: this.nowFn
    });
    this.forkRewind = new ForkRewindService({
      orchestrator: this.orchestrator,
      anchors: this.anchors,
      trace: this.trace,
      now: this.nowFn,
      getWorktreeManager: () => this.worktreeManager,
      getCheckpointManager: () => this.checkpointManager,
      getOrCreateSession: (agentId) => this.getOrCreateSession(agentId),
      abortAgent: (abortParams) => this.abortAgent(abortParams),
      waitForAgentIdle: (agentId) => this.waitForAgentIdle(agentId),
      cloneMessages: (msgs) => cloneCanonicalMessages(msgs)
    });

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

    this.interactions.closeAll('Session host closed.');
  }

  attachSwarmEngine(engine: SwarmEngine): void {
    this.swarmEngine = engine;
  }

  attachWorktreeManager(manager: GitWorktreeManager): void {
    this.worktreeManager = manager;
  }

  attachCheckpointManager(manager: WorkspaceCheckpointManager): void {
    this.checkpointManager = manager;
  }

  attachSkillsManager(manager: SkillsManager): void {
    this.skillsManager = manager;
  }

  attachBrowserDriver(driver: BrowserBridgeDriver): void {
    this.browserDriver = driver;
  }

  isAgentRunning(agentId: string): boolean {
    return Boolean(this.sessions.get(agentId)?.activeRun);
  }

  clearAgentInbox(agentId: string): void {
    const session = this.sessions.get(agentId);
    if (!session) {
      return;
    }
    session.inbox.length = 0;
    session.pendingSwarmWakeup = false;
    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
  }

  hasPendingHumanInteraction(agentIds: readonly string[]): boolean {
    return this.interactions.hasPendingHumanInteraction(agentIds);
  }

  async deliverSwarmMessage(
    projectId: string,
    agentId: string,
    messageText: string
  ): Promise<{ launched: boolean; queued: boolean; runId?: string }> {
    if (this.closed) {
      return { launched: false, queued: false };
    }
    const text = messageText.trim();
    if (!text) {
      return { launched: false, queued: false };
    }
    const { project, agent } = this.assertAgentInProject(projectId, agentId);
    const session = this.getOrCreateSession(agent.agentId);

    if (session.activeRun) {
      const nextTurnBase = session.messages.reduce(
        (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
        0
      );
      session.inbox.push({
        id: `swarm_inbox_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        role: 'user',
        turnIndex: nextTurnBase + 1,
        blocks: [{ type: 'text', text }],
        createdAt: this.nowFn()
      });
      session.pendingSwarmWakeup = true;
      return { launched: false, queued: true };
    }

    const run = this.launchRun(project, agent, {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: text,
      userMessageSource: 'wakeup'
    });
    void run.promise.catch((err) => {
      this.onRunError?.(err, {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: run.runId
      });
    });
    return { launched: true, queued: false, runId: run.runId };
  }

  // ---------------------------------------------------------------------------
  // Configuration & Introspection Helpers
  // ---------------------------------------------------------------------------

  registerModelProfile(profile: ModelProfile): void {
    this.modelRegistry.set(profile.id, profile);
  }

  /**
   * Returns a model-scoped calibrated token estimator so switching providers/models
   * (DeepSeek <-> Gemini <-> Claude) never pollutes another tokenizer's EMA alpha.
   */
  getTokenEstimatorForModel(modelId: string): DynamicTokenEstimator {
    let estimator = this.tokenEstimatorsByModelId.get(modelId);
    if (!estimator) {
      estimator = new DynamicTokenEstimator();
      this.tokenEstimatorsByModelId.set(modelId, estimator);
    }
    return estimator;
  }

  registerBridge(bridge: SessionBridge, metadata?: BridgeRegistrationMetadata): void {
    const prevBridge = this.bridges.get(bridge.engineType);
    const prevMeta = this.bridgeMetadata.get(bridge.engineType);
    const prevEndpoint =
      prevBridge?.getResolvedBinaryPath?.() ??
      prevBridge?.getBaseUrl?.() ??
      prevMeta?.binaryOrEndpoint;
    const nextEndpoint =
      bridge.getResolvedBinaryPath?.() ??
      bridge.getBaseUrl?.() ??
      metadata?.binaryOrEndpoint;
    if (prevEndpoint !== nextEndpoint) {
      this.lastKnownBridgeAvailability.delete(bridge.engineType);
    }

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
    this.lastKnownBridgeAvailability.delete(engineType);
  }

  setFallbackModelId(modelId: string | undefined): void {
    const trimmed = modelId?.trim();
    this.fallbackModelId = trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  setBridgeFallbackModelId(
    engineType: BridgedAgentEngineType,
    modelId: string | null | undefined
  ): void {
    const existing = this.bridgeMetadata.get(engineType) ?? {};
    if (modelId === null || (typeof modelId === 'string' && modelId.trim().length === 0)) {
      this.bridgeMetadata.set(engineType, { ...existing, fallbackModelId: null });
      return;
    }
    if (typeof modelId === 'string') {
      this.bridgeMetadata.set(engineType, { ...existing, fallbackModelId: modelId.trim() });
      return;
    }
    const { fallbackModelId: _ignored, ...rest } = existing;
    this.bridgeMetadata.set(engineType, rest);
  }

  private resolveBridgeFallbackModelId(engineType: BridgedAgentEngineType): string | undefined {
    const meta = this.bridgeMetadata.get(engineType);
    if (meta && 'fallbackModelId' in meta) {
      const trimmed = typeof meta.fallbackModelId === 'string' ? meta.fallbackModelId.trim() : '';
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return this.fallbackModelId;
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
      const fallbackModelId = this.resolveBridgeFallbackModelId(engineType);

      const capabilities = bridge.capabilities ?? meta?.capabilities;

      if (binaryOrEndpoint !== undefined) status.binaryOrEndpoint = binaryOrEndpoint;
      if (model !== undefined) status.model = model;
      if (reasoningEffort !== undefined) status.reasoningEffort = reasoningEffort;
      if (fallbackModelId !== undefined) status.fallbackModelId = fallbackModelId;
      if (capabilities !== undefined) status.capabilities = { ...capabilities };

      status.quotaExhausted = this.quotaExhausted(engineType, bridge);
      if (probeNow) {
        const isAvailable = await bridge.isAvailable();
        this.lastKnownBridgeAvailability.set(engineType, isAvailable);
        status.available = isAvailable;
        if (status.quotaExhausted) status.detail = 'Bridge quota exhausted.';
        else if (!status.available) status.detail = 'Bridge unavailable.';
      } else {
        const cachedAvailability = this.lastKnownBridgeAvailability.get(engineType);
        status.available = cachedAvailability ?? false;
        if (status.quotaExhausted) status.detail = 'Bridge quota exhausted.';
        else if (cachedAvailability === false) status.detail = 'Bridge unavailable.';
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

  clearAgentModelProfile(agentId: string): void {
    this.agentModelOverrides.delete(agentId);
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
    const cached = this.agentReasoningEfforts.get(agentId);
    if (cached !== undefined) {
      return cached;
    }
    const stored = this.orchestrator.store.getAgent(agentId)?.reasoningEffort;
    const normalized = normalizeReasoningEffort(stored);
    if (normalized !== undefined) {
      this.agentReasoningEfforts.set(agentId, normalized);
    }
    return normalized;
  }

  private resolveEffectiveReasoningEffort(
    agent: AgentInstanceSummary,
    overrideEffort?: ReasoningEffortLevel
  ): ReasoningEffortLevel | undefined {
    const storedEffort =
      this.getAgentReasoningEffort(agent.agentId) ?? normalizeReasoningEffort(agent.reasoningEffort);
    const normalizedOverride = normalizeReasoningEffort(overrideEffort);
    // Treat `'default'` passed on `session.send` as deferring to any explicitly stored agent effort
    // rather than stomping it; users explicitly reset to `'default'` via `agent.updateConfig`.
    if (normalizedOverride !== undefined && normalizedOverride !== 'default') {
      return normalizedOverride;
    }
    if (storedEffort !== undefined) {
      return storedEffort;
    }
    return normalizedOverride;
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

    this.interactions.cancelForAgent(trimmed);

    this.swarmEngine?.cleanupAgent(trimmed);

    if (activeRun) {
      await activeRun.promise.catch(() => {});
    }

    session?.sessionAllowRules.clear();
    session?.peerAccessGrants.clear();
    this.sessions.delete(trimmed);
    this.peerDispatchQueues.delete(trimmed);
    this.agentModelOverrides.delete(trimmed);
    this.agentClearanceOverrides.delete(trimmed);
    this.agentReasoningEfforts.delete(trimmed);
    this.activePeerDepthByAgent.delete(trimmed);

    const projectId = agent?.projectId ?? activeRun?.projectId;
    if (projectId) {
      await this.anchors.clearCollabGroupSnapshot?.(projectId, trimmed).catch(() => {});
      const anchorExt = this.anchors as Tier0AnchorStore & {
        clearGoalAnchor?(projectId: string, sessionId: string): Promise<void>;
        clearStateCard?(projectId: string, sessionId: string): Promise<void>;
        getGoalAnchorPath?(projectId: string, sessionId: string): string;
        getStateCardPath?(projectId: string, sessionId: string): string;
      };
      if (anchorExt.clearGoalAnchor) {
        await anchorExt.clearGoalAnchor(projectId, trimmed).catch(() => {});
      } else if (anchorExt.getGoalAnchorPath) {
        await rm(anchorExt.getGoalAnchorPath(projectId, trimmed), { force: true }).catch(() => {});
      }
      if (anchorExt.clearStateCard) {
        await anchorExt.clearStateCard(projectId, trimmed).catch(() => {});
      } else if (anchorExt.getStateCardPath) {
        await rm(anchorExt.getStateCardPath(projectId, trimmed), { force: true }).catch(() => {});
      }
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
    if (session) {
      return cloneCanonicalMessages(session.messages);
    }
    return cloneCanonicalMessages(this.orchestrator.store.listAgentMessages(agentId));
  }

  /**
   * Refreshes an idle in-memory session cache from SQLite `session_messages` after
   * `CloudConnector` applies real-time `sync.delta` messages from another device (`v0.8.0`).
   */
  reloadAgentMessagesFromStore(agentId: string): void {
    const session = this.sessions.get(agentId);
    if (!session || session.activeRun) {
      return;
    }
    session.messages = cloneCanonicalMessages(this.orchestrator.store.listAgentMessages(agentId));
  }

  getAgentFileHashTracker(agentId: string): Map<string, string> {
    return this.getOrCreateSession(agentId).fileHashTracker;
  }

  getPendingInboxMessages(agentId: string): CanonicalMessage[] {
    const session = this.sessions.get(agentId);
    return session ? cloneCanonicalMessages(session.inbox) : [];
  }

  getAgentSessionAllowRules(agentId: string): string[] {
    const session = this.sessions.get(agentId);
    if (session) {
      return [...session.sessionAllowRules];
    }
    return this.orchestrator.store.getAgentSessionAllowRules(agentId);
  }

  private persistSessionAllowRules(agentId: string, session: AgentSessionState): void {
    try {
      this.orchestrator.store.saveAgentSessionAllowRules(agentId, session.sessionAllowRules);
    } catch {
      // Best-effort persistence if agent was concurrently deleted.
    }
  }

  listPendingApprovals(filter?: { projectId?: string; agentId?: string }): ApprovalRequest[] {
    return this.interactions.listPendingApprovals(filter);
  }

  listPendingChoices(filter?: { projectId?: string; agentId?: string }): UserChoiceRequest[] {
    return this.interactions.listPendingChoices(filter);
  }

  hasPendingApprovalsForGroup(groupId: string): boolean {
    const members = this.orchestrator.store.listCollabGroupMembers(groupId);
    if (members.length === 0) {
      return false;
    }
    return this.interactions.hasPendingHumanInteraction(members.map((m) => m.agentId));
  }

  async waitForRun(runId: string): Promise<AgentRunSummary | undefined> {
    const promise = this.runPromises.get(runId);
    if (!promise) {
      return undefined;
    }
    return promise;
  }

  /**
   * v0.5.2: Automatically resumes eligible agents that were actively running (`WORKING`, or
   * `AWAITING_APPROVAL` under `auto`/`full_auto`) shortly before an in-app update or daemon
   * restart, healing any interrupted tool calls and continuing without creating fake user bubbles.
   */
  async autoResumeInterruptedAgents(
    claims: readonly InterruptedAgentClaim[],
    options?: AutoResumeInterruptedAgentsOptions
  ): Promise<AutoResumeInterruptedAgentsResult> {
    const resumedAgentIds: string[] = [];
    const skippedAgentIds: string[] = [];
    const runIdsByAgentId: Record<string, string> = {};
    const maxAgeMs = options?.maxAgeMs ?? MAX_AUTO_RESUME_AGE_MS;

    for (const claim of claims) {
      const agentId = claim.agent.agentId;
      if (this.closed) {
        skippedAgentIds.push(agentId);
        continue;
      }

      const latestAgent = this.orchestrator.store.getAgent(agentId);
      const project = latestAgent
        ? this.orchestrator.store.getProject(latestAgent.projectId)
        : undefined;
      if (!latestAgent || !project) {
        skippedAgentIds.push(agentId);
        continue;
      }

      if (latestAgent.lifecycleState !== 'WAITING' || this.isAgentRunning(agentId)) {
        skippedAgentIds.push(agentId);
        continue;
      }

      const effectivePermMode = this.resolveCallerEffectivePermissionMode(agentId);
      const eligibleState =
        claim.previousLifecycleState === 'WORKING' ||
        (claim.previousLifecycleState === 'AWAITING_APPROVAL' &&
          (effectivePermMode === 'auto' || effectivePermMode === 'full_auto'));
      if (!eligibleState) {
        skippedAgentIds.push(agentId);
        continue;
      }

      const session = this.getOrCreateSession(agentId);
      if (session.messages.length > 0) {
        const healed = healInterruptedToolCalls(session.messages);
        if (healed.repairedCount > 0) {
          session.messages = healed.messages;
          try {
            this.orchestrator.store.replaceAgentMessages({
              projectId: project.projectId,
              agentId,
              messages: session.messages
            });
          } catch {
            // Best-effort persistence
          }
        }
      }

      if (session.messages.length === 0) {
        skippedAgentIds.push(agentId);
        continue;
      }

      const lastMsg = session.messages[session.messages.length - 1];
      const latestActivityAt = claim.latestMessageCreatedAt ?? lastMsg?.createdAt;
      if (latestActivityAt === undefined || this.nowFn() - latestActivityAt > maxAgeMs) {
        skippedAgentIds.push(agentId);
        continue;
      }

      if (options?.canRunModel && !options.canRunModel(latestAgent)) {
        skippedAgentIds.push(agentId);
        continue;
      }

      // Drop any dangling unanswered auto-resume system prompt from a rapid back-to-back restart
      while (session.messages.length > 0) {
        const tail = session.messages[session.messages.length - 1];
        if (
          tail &&
          tail.role === 'user' &&
          extractCanonicalMessageText(tail).startsWith(AUTO_RESUME_PROMPT_PREFIX)
        ) {
          session.messages.pop();
        } else {
          break;
        }
      }

      if (session.messages.length === 0) {
        skippedAgentIds.push(agentId);
        continue;
      }

      const tailMsg = session.messages[session.messages.length - 1];
      const tailText = tailMsg && tailMsg.role === 'user' ? extractCanonicalMessageText(tailMsg) : '';
      const hasUnansweredRealUserPrompt =
        Boolean(tailMsg && tailMsg.role === 'user') && !isInternalSystemUserPromptText(tailText);

      let activeRun: ActiveRunState;
      if (hasUnansweredRealUserPrompt && tailMsg) {
        const tailAttachments: ChatImageAttachment[] = tailMsg.blocks
          .filter((b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image')
          .map((b) => ({
            mimeType: b.mimeType as ChatImageAttachment['mimeType'],
            dataBase64: b.dataBase64,
            ...(b.fileName !== undefined ? { fileName: b.fileName } : {}),
            ...(b.width !== undefined ? { width: b.width } : {}),
            ...(b.height !== undefined ? { height: b.height } : {})
          }));
        const existingEvents = this.orchestrator.store.listAgentEvents(
          project.projectId,
          agentId,
          { excludeDeltas: true }
        );
        const alreadyRecordedUserEvent = existingEvents.some(
          (ev) => ev.payload.type === 'message.user' && ev.payload.messageId === tailMsg.id
        );
        activeRun = this.launchRun(project, latestAgent, {
          projectId: project.projectId,
          agentId,
          prompt: tailText,
          ...(tailAttachments.length > 0 ? { attachments: tailAttachments } : {}),
          clientMessageId: tailMsg.id,
          userMessageSource: 'user',
          suppressUserMessageEvent: alreadyRecordedUserEvent
        });
      } else {
        activeRun = this.launchRun(project, latestAgent, {
          projectId: project.projectId,
          agentId,
          prompt: AUTO_RESUME_CONTINUATION_PROMPT,
          userMessageSource: 'system',
          suppressUserMessageEvent: true
        });
      }

      void activeRun.promise.catch((err) => {
        this.onRunError?.(err, {
          projectId: project.projectId,
          agentId,
          runId: activeRun.runId
        });
      });

      resumedAgentIds.push(agentId);
      runIdsByAgentId[agentId] = activeRun.runId;
    }

    return {
      resumedAgentIds,
      skippedAgentIds,
      runIdsByAgentId
    };
  }

  getActivePeerDepth(agentId: string): number {
    return this.activePeerDepthByAgent.get(agentId) ?? 0;
  }

  /**
   * P0-04: Grants revocable cross-project peer access for an agent session.
   */
  grantPeerAccess(
    agentId: string,
    grant: { targetAgentId?: string; targetProjectId?: string }
  ): void {
    const session = this.getOrCreateSession(agentId);
    if (grant.targetAgentId) {
      session.peerAccessGrants.add(`agent:${grant.targetAgentId}`);
    }
    if (grant.targetProjectId) {
      session.peerAccessGrants.add(`project:${grant.targetProjectId}`);
    }
  }

  /**
   * P0-04: Revokes a specific cross-project peer grant (or all grants when `grant` is omitted).
   */
  revokePeerAccess(
    agentId: string,
    grant?: { targetAgentId?: string; targetProjectId?: string }
  ): void {
    const session = this.sessions.get(agentId);
    if (!session) {
      return;
    }
    if (!grant) {
      session.peerAccessGrants.clear();
      return;
    }
    if (grant.targetAgentId) {
      session.peerAccessGrants.delete(`agent:${grant.targetAgentId}`);
    }
    if (grant.targetProjectId) {
      session.peerAccessGrants.delete(`project:${grant.targetProjectId}`);
    }
  }

  hasPeerAccessGrant(
    agentId: string,
    grant: { targetAgentId?: string; targetProjectId?: string }
  ): boolean {
    const session = this.sessions.get(agentId);
    if (!session) {
      return false;
    }
    if (grant.targetProjectId && session.peerAccessGrants.has(`project:${grant.targetProjectId}`)) {
      return true;
    }
    if (grant.targetAgentId && session.peerAccessGrants.has(`agent:${grant.targetAgentId}`)) {
      return true;
    }
    return false;
  }

  listPeerAccessGrants(agentId: string): string[] {
    const session = this.sessions.get(agentId);
    return session ? [...session.peerAccessGrants].sort() : [];
  }

  private resolveCallerEffectivePermissionMode(agentId: string): ExecutionPermissionMode {
    const session = this.sessions.get(agentId);
    if (session?.activeRun?.permissionMode) {
      return session.activeRun.permissionMode;
    }
    const agent = this.orchestrator.store.getAgent(agentId);
    const agentMode = normalizeExecutionPermissionMode(agent?.permissionMode);
    if (agentMode) {
      return agentMode;
    }
    const globalPolicy = this.getPermissionPolicy?.();
    if (globalPolicy) {
      return globalPolicy.mode;
    }
    return DEFAULT_EXECUTION_PERMISSION_POLICY.mode;
  }

  /**
   * P0-04: Enforces interactive approval + revocable session-scoped `peerAccessGrants` for
   * any cross-project / standalone peer listing, context read, or message/wakeup in `auto`
   * or `ask` permission mode (allowing `full_auto` directly).
   */
  async ensureCrossProjectPeerAccess(
    req: CrossProjectPeerAccessRequest
  ): Promise<{ allowed: boolean; reason?: string }> {
    if (req.targetProjectId === req.callerProjectId) {
      return { allowed: true };
    }

    const effectiveMode = this.resolveCallerEffectivePermissionMode(req.callerAgentId);
    if (effectiveMode === 'full_auto') {
      return { allowed: true };
    }

    if (
      this.hasPeerAccessGrant(req.callerAgentId, {
        targetAgentId: req.targetAgentId,
        targetProjectId: req.targetProjectId
      })
    ) {
      return { allowed: true };
    }

    const prompt =
      req.targetAgentId && req.targetAgentName
        ? `允许本会话与项目「${req.targetProjectName}」的 Agent「${req.targetAgentName}」互通`
        : `允许本会话访问项目「${req.targetProjectName}」的 Agent 列表`;

    const session = this.getOrCreateSession(req.callerAgentId);
    const runSignal =
      req.signal ?? session.activeRun?.controller.signal ?? new AbortController().signal;
    const memberships = this.orchestrator.store.listActiveMembershipsForAgent(req.callerAgentId);
    const groupId = memberships[0]?.group.groupId;
    const callId = `peer_grant_${randomUUID().replace(/-/g, '').slice(0, 10)}`;

    const decision = await this.interactions.requestStandaloneToolApproval(
      {
        projectId: req.callerProjectId,
        agentId: req.callerAgentId,
        runId: req.runId,
        callId,
        toolName: req.toolName,
        args: {
          prompt,
          description: prompt,
          approvalPrompt: prompt,
          targetProjectId: req.targetProjectId,
          targetProjectName: req.targetProjectName,
          ...(req.targetAgentId !== undefined ? { targetAgentId: req.targetAgentId } : {}),
          ...(req.targetAgentName !== undefined ? { targetAgentName: req.targetAgentName } : {})
        }
      },
      runSignal,
      groupId
    );

    if (!decision.approved) {
      return {
        allowed: false,
        reason:
          decision.feedback ??
          `PermissionDenied: User declined cross-project peer access ("${prompt}").`
      };
    }

    if (decision.rememberForSession || effectiveMode === 'auto') {
      if (req.targetAgentId) {
        session.peerAccessGrants.add(`agent:${req.targetAgentId}`);
      } else {
        session.peerAccessGrants.add(`project:${req.targetProjectId}`);
      }
    }

    return { allowed: true };
  }

  async rewindToMessage(
    params: SessionRewindToMessageRpcParams
  ): Promise<SessionRewindToMessageRpcResult> {
    return this.forkRewind.rewindToMessage(params);
  }

  async forkAgent(params: AgentForkRpcParams): Promise<AgentInstanceSummary> {
    return this.forkRewind.forkAgent(params);
  }

  /**
   * Contracts L400: Delivers a peer-to-peer message correlated strictly to its own dedicated
   * `runId` / turn via a per-target FIFO dispatch queue so concurrent senders messaging the
   * same peer never mix replies or coalesce prompts.
   */
  async sendPeerMessage(params: PeerMessageDeliveryParams): Promise<PeerMessageDeliveryResult> {
    const targetAgent = this.orchestrator.store.getAgent(params.targetAgentId);
    if (!targetAgent) {
      throw new OrchestratorNotFoundError(`Target peer agent not found: ${params.targetAgentId}`);
    }
    const targetProject = this.orchestrator.store.getProject(targetAgent.projectId);
    if (!targetProject) {
      throw new OrchestratorNotFoundError(`Target peer project not found: ${targetAgent.projectId}`);
    }

    const formattedPrompt = `[来自协作 Agent「${params.senderName}」(${params.senderAgentId}) 的消息]\n\n${params.message}`;
    const peerMsgId = `peer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const correlatedRunId = `run_peer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

    const isTargetAwaitingHuman = (): boolean => {
      if (this.interactions.hasPendingHumanInteraction([targetAgent.agentId])) {
        return true;
      }
      const current = this.orchestrator.store.getAgent(targetAgent.agentId);
      return current?.lifecycleState === 'AWAITING_APPROVAL';
    };

    /**
     * Active-work countdown race: ticks down ONLY while `targetAgent` is actively working
     * (pausing automatically whenever `targetAgent` is in `AWAITING_APPROVAL` or has any
     * pending approval / `ask_user_choice` interaction), and NEVER aborts `targetAgent`.
     */
    const raceWithActiveWorkBudget = async <T>(
      work: () => Promise<T>,
      initialBudgetMs: number
    ): Promise<
      | { kind: 'done'; value: T; remainingMs: number }
      | { kind: 'timeout' | 'aborted'; remainingMs: number }
    > => {
      if (params.signal?.aborted) {
        return { kind: 'aborted', remainingMs: Math.max(0, initialBudgetMs) };
      }
      if (initialBudgetMs <= 0) {
        return { kind: 'timeout', remainingMs: 0 };
      }

      let remainingMs = initialBudgetMs;
      let lastSampleMs = performance.now();
      let pausedOnHuman = isTargetAwaitingHuman();
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      let unsubTargetEvents: (() => void) | undefined;

      const clearWatchers = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (unsubTargetEvents) {
          unsubTargetEvents();
          unsubTargetEvents = undefined;
        }
        if (params.signal && onAbort) {
          params.signal.removeEventListener('abort', onAbort);
          onAbort = undefined;
        }
      };

      const sampleElapsed = (): void => {
        const now = performance.now();
        const elapsed = Math.max(0, now - lastSampleMs);
        lastSampleMs = now;
        if (!pausedOnHuman) {
          remainingMs -= elapsed;
        }
        pausedOnHuman = isTargetAwaitingHuman();
      };

      const deadline = new Promise<{ kind: 'timeout' | 'aborted'; remainingMs: number }>(
        (resolve) => {
          const pollCapMs = initialBudgetMs < 1_000 ? 15 : 200;

          const syncAndArm = (): void => {
            if (settled) {
              return;
            }
            if (timer !== undefined) {
              clearTimeout(timer);
              timer = undefined;
            }
            sampleElapsed();
            if (!pausedOnHuman && remainingMs <= 0) {
              settled = true;
              clearWatchers();
              resolve({ kind: 'timeout', remainingMs: 0 });
              return;
            }
            const nextDelayMs = pausedOnHuman
              ? pollCapMs
              : Math.max(1, Math.min(Math.ceil(remainingMs), pollCapMs));
            timer = setTimeout(syncAndArm, nextDelayMs);
            timer.unref?.();
          };

          unsubTargetEvents = this.orchestrator.onEvent((env) => {
            if (env.agentId === targetAgent.agentId) {
              syncAndArm();
            }
          });

          if (params.signal) {
            onAbort = () => {
              if (settled) {
                return;
              }
              sampleElapsed();
              settled = true;
              clearWatchers();
              resolve({ kind: 'aborted', remainingMs: Math.max(0, remainingMs) });
            };
            params.signal.addEventListener('abort', onAbort, { once: true });
          }

          syncAndArm();
        }
      );

      try {
        return await Promise.race([
          work().then((value) => {
            sampleElapsed();
            settled = true;
            return { kind: 'done' as const, value, remainingMs: Math.max(0, remainingMs) };
          }),
          deadline
        ]);
      } finally {
        settled = true;
        clearWatchers();
      }
    };

    const prevQueue = this.peerDispatchQueues.get(targetAgent.agentId) ?? Promise.resolve();
    const targetSession = this.getOrCreateSession(targetAgent.agentId);
    const wasInitiallyBusy =
      Boolean(targetSession.activeRun) || this.peerDispatchQueues.has(targetAgent.agentId);

    if (!params.waitForReply) {
      const asyncTask = prevQueue
        .catch(() => {})
        .then(async () => {
          if (this.closed || params.signal?.aborted) {
            return;
          }
          await this.waitForAgentIdle(targetAgent.agentId);
          if (this.closed || params.signal?.aborted) {
            return;
          }
          const latestAgent = this.orchestrator.store.getAgent(targetAgent.agentId);
          if (!latestAgent) {
            return;
          }
          const prevDepth = this.activePeerDepthByAgent.get(targetAgent.agentId);
          this.activePeerDepthByAgent.set(targetAgent.agentId, params.nextDepth);
          try {
            const active = this.launchRun(targetProject, latestAgent, {
              projectId: targetProject.projectId,
              agentId: latestAgent.agentId,
              runId: correlatedRunId,
              prompt: formattedPrompt,
              clientMessageId: peerMsgId,
              userMessageSource: 'wakeup'
            });
            await active.promise.catch((err) => {
              this.onRunError?.(err, {
                projectId: targetProject.projectId,
                agentId: latestAgent.agentId,
                runId: active.runId
              });
            });
          } finally {
            if (prevDepth === undefined) {
              this.activePeerDepthByAgent.delete(targetAgent.agentId);
            } else {
              this.activePeerDepthByAgent.set(targetAgent.agentId, prevDepth);
            }
          }
        });

      const trackedAsync = asyncTask.finally(() => {
        if (this.peerDispatchQueues.get(targetAgent.agentId) === trackedAsync) {
          this.peerDispatchQueues.delete(targetAgent.agentId);
        }
      });
      this.peerDispatchQueues.set(targetAgent.agentId, trackedAsync);

      return {
        delivered: true,
        async: true,
        targetAgentId: targetAgent.agentId,
        targetName: targetAgent.displayName,
        runId: correlatedRunId,
        ...(wasInitiallyBusy ? { queued: true } : {})
      };
    }

    let slotReleased = false;
    let releaseTurnSlot!: () => void;
    const turnSlotDone = new Promise<void>((resolve) => {
      releaseTurnSlot = () => {
        if (!slotReleased) {
          slotReleased = true;
          resolve();
        }
      };
    });
    const nextQueueTail = prevQueue.catch(() => {}).then(() => turnSlotDone);
    const trackedTail = nextQueueTail.finally(() => {
      if (this.peerDispatchQueues.get(targetAgent.agentId) === trackedTail) {
        this.peerDispatchQueues.delete(targetAgent.agentId);
      }
    });
    this.peerDispatchQueues.set(targetAgent.agentId, trackedTail);

    let handedOffSlotToBackgroundRun = false;
    try {
      // 1. Wait for our turn on targetAgent's serialized peer queue + any in-flight active run
      const queueWaitOutcome = await raceWithActiveWorkBudget(
        async () => {
          await prevQueue.catch(() => {});
          await this.waitForAgentIdle(targetAgent.agentId);
        },
        params.timeoutMs
      );

      if (queueWaitOutcome.kind !== 'done') {
        return {
          delivered: false,
          targetAgentId: targetAgent.agentId,
          targetName: targetAgent.displayName,
          runId: correlatedRunId,
          reply: '',
          status: queueWaitOutcome.kind
        };
      }

      const latestAgent = this.orchestrator.store.getAgent(targetAgent.agentId);
      if (!latestAgent) {
        throw new OrchestratorNotFoundError(`Target peer agent deleted: ${targetAgent.agentId}`);
      }

      // 2. Launch a dedicated run correlated strictly to correlatedRunId & peerMsgId
      const prevDepth = this.activePeerDepthByAgent.get(targetAgent.agentId);
      this.activePeerDepthByAgent.set(targetAgent.agentId, params.nextDepth);

      let lastFinishStatus: 'completed' | 'aborted' | 'failed' = 'completed';
      let lastFinishError: string | undefined;
      const unsubscribe = this.orchestrator.onEvent((env) => {
        if (env.runId !== correlatedRunId || env.agentId !== targetAgent.agentId) {
          return;
        }
        if (env.payload.type === 'run.finished') {
          lastFinishStatus = env.payload.status;
          lastFinishError = env.payload.error;
        }
      });

      let activeRun: ReturnType<AgentSessionHost['launchRun']>;
      try {
        activeRun = this.launchRun(targetProject, latestAgent, {
          projectId: targetProject.projectId,
          agentId: latestAgent.agentId,
          runId: correlatedRunId,
          prompt: formattedPrompt,
          clientMessageId: peerMsgId,
          userMessageSource: 'wakeup'
        });
      } catch (launchErr) {
        unsubscribe();
        if (prevDepth === undefined) {
          this.activePeerDepthByAgent.delete(targetAgent.agentId);
        } else {
          this.activePeerDepthByAgent.set(targetAgent.agentId, prevDepth);
        }
        throw launchErr;
      }

      // Keep peerDispatchQueues & recursion-depth tracking chained onto activeRun.promise in the
      // background even if the sender detaches early on timeout or sender-abort!
      handedOffSlotToBackgroundRun = true;
      const settleBackgroundSlot = activeRun.promise
        .catch((err) => {
          this.onRunError?.(err, {
            projectId: targetProject.projectId,
            agentId: latestAgent.agentId,
            runId: activeRun.runId
          });
        })
        .finally(() => {
          unsubscribe();
          if (prevDepth === undefined) {
            this.activePeerDepthByAgent.delete(targetAgent.agentId);
          } else {
            this.activePeerDepthByAgent.set(targetAgent.agentId, prevDepth);
          }
          releaseTurnSlot();
        });

      const runOutcome = await raceWithActiveWorkBudget(
        () => activeRun.promise,
        Math.max(1, queueWaitOutcome.remainingMs)
      );

      // CRITICAL (v0.5.1): NEVER call this.abortAgent on targetAgent when the caller's wait
      // window expires or caller aborts! Target peer is an autonomous workspace agent executing
      // real user work (and may be awaiting human approval); detach cleanly with 'still_running'.
      if (runOutcome.kind !== 'done') {
        return {
          delivered: true,
          async: true,
          status: 'still_running',
          targetAgentId: targetAgent.agentId,
          targetName: targetAgent.displayName,
          runId: correlatedRunId,
          note:
            'Target peer agent received the message and is actively working on it in the background (or awaiting user approval). Do NOT resend duplicate tasks; inspect later with read_peer_context if needed.'
        };
      }

      await settleBackgroundSlot;
      const runMessages = runOutcome.value.messages;

      // Extract ONLY assistant replies belonging to THIS peerMsgId turn (stopping before any subsequent user turn)
      let startIdx = runMessages.findIndex((m) => m.id === peerMsgId);
      if (startIdx < 0) {
        for (let i = runMessages.length - 1; i >= 0; i -= 1) {
          const msg = runMessages[i];
          if (
            msg?.role === 'user' &&
            msg.blocks.some((b) => b.type === 'text' && b.text === formattedPrompt)
          ) {
            startIdx = i;
            break;
          }
        }
      }

      const replyParts: string[] = [];
      if (startIdx >= 0) {
        for (let i = startIdx + 1; i < runMessages.length; i += 1) {
          const msg = runMessages[i];
          if (!msg) continue;
          if (msg.role === 'user') {
            break;
          }
          if (msg.role !== 'assistant') {
            continue;
          }
          const text = msg.blocks
            .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text.trim())
            .filter((t) => t.length > 0)
            .join('\n');
          if (text.length > 0) {
            replyParts.push(text);
          }
        }
      }

      const rawReply = replyParts.join('\n\n').trim();
      const reply =
        rawReply.length > 8_000
          ? `${rawReply.slice(0, 7_999)}…`
          : rawReply.length > 0
            ? rawReply
            : lastFinishError
              ? `(Target agent error: ${lastFinishError})`
              : '';

      return {
        delivered: true,
        targetAgentId: targetAgent.agentId,
        targetName: targetAgent.displayName,
        runId: correlatedRunId,
        reply,
        status: lastFinishStatus
      };
    } finally {
      if (!handedOffSlotToBackgroundRun) {
        releaseTurnSlot();
      }
    }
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
    const hasAttachments = Boolean(params.attachments && params.attachments.length > 0);
    const hasFileAttachments = Boolean(params.fileAttachments && params.fileAttachments.length > 0);
    if (!prompt && !hasAttachments && !hasFileAttachments) {
      throw new OrchestratorValidationError('Session prompt must be non-empty.');
    }

    const session = this.getOrCreateSession(agent.agentId);
    if (session.activeRun) {
      const activeRunId = session.activeRun.runId;
      const nextTurnBase = session.messages.reduce(
        (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
        0
      );
      const userMessageId =
        params.clientMessageId?.trim() || `steer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const now = this.nowFn();

      session.inbox.push({
        id: userMessageId,
        role: 'user',
        turnIndex: nextTurnBase + 1,
        blocks: buildUserContentBlocksForHost(prompt, params.attachments, params.fileAttachments),
        createdAt: now
      });
      session.pendingSteeringFollowup = true;
      session.pendingSteeringOptions = {
        ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
        ...(params.permissionMode !== undefined ? { permissionMode: params.permissionMode } : {}),
        ...(params.swarmMode !== undefined ? { swarmMode: params.swarmMode } : {}),
        ...(session.inbox.length === 1 ? { clientMessageId: userMessageId } : {})
      };

      const memberships = this.orchestrator.store.listActiveMembershipsForAgent(agent.agentId);
      const groupId = memberships[0]?.group.groupId;
      const userEvent = this.orchestrator.recordEvent({
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: activeRunId,
        ...(groupId !== undefined ? { groupId } : {}),
        timestamp: now,
        payload: {
          type: 'message.user',
          messageId: userMessageId,
          turn: nextTurnBase + 1,
          text: prompt,
          source: 'user',
          ...(hasAttachments ? { attachments: params.attachments!.map((a) => ({ ...a })) } : {}),
          ...(hasFileAttachments
            ? { fileAttachments: params.fileAttachments!.map((f) => ({ ...f })) }
            : {})
        }
      });
      await this.trace.appendEvent(userEvent).catch(() => {});

      // v0.6.1 / v0.6.3: Live steering auto-cancels pending tool approvals and resolves waiting
      // user choices directly so the active run continues immediately without deadlock!
      await this.supersedePendingApprovalsForSteering({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt,
        activeRunId
      });
      await this.supersedePendingChoicesForSteering({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt,
        activeRunId
      });

      return {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: activeRunId,
        accepted: true,
        queued: true
      };
    }

    // v0.6.1 / v0.6.3: If the agent had an unresolved pre-restart approval or choice in SQLite
    // (with no active run), emit the corresponding resolved event cleanly before launching.
    await this.supersedePendingApprovalsForSteering({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt
    });
    await this.supersedePendingChoicesForSteering({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt
    });

    const run = this.launchRun(project, agent, {
      ...params,
      prompt,
      userMessageSource: 'user'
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
    const hasAttachments = Boolean(params.attachments && params.attachments.length > 0);
    const hasFileAttachments = Boolean(params.fileAttachments && params.fileAttachments.length > 0);
    if (!prompt && !hasAttachments && !hasFileAttachments) {
      throw new OrchestratorValidationError('Session prompt must be non-empty.');
    }

    const session = this.getOrCreateSession(agent.agentId);
    if (session.activeRun) {
      throw new OrchestratorValidationError(
        `Agent "${agent.agentId}" already has an active run (${session.activeRun.runId}).`
      );
    }

    await this.supersedePendingApprovalsForSteering({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt
    });
    await this.supersedePendingChoicesForSteering({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt
    });

    const run = this.launchRun(project, agent, {
      ...params,
      prompt,
      userMessageSource: 'user'
    });
    return run.promise;
  }

  /**
   * Executes a context-isolated companion Side-Chat turn against a native provider.
   * Reads a bounded snapshot of the parent agent's recent turns strictly read-only —
   * never mutates parent `session.messages`, `event_log`, or agent lifecycle state.
   */
  async runSideChat(params: SessionSideChatRpcParams): Promise<SessionSideChatRpcResult> {
    const prompt = params.prompt.trim();
    if (!prompt) {
      throw new OrchestratorValidationError('Side chat prompt must be non-empty.');
    }

    const { project, agent } = this.assertAgentInProject(params.projectId, params.parentAgentId);
    if (!this.provider) {
      throw new OrchestratorValidationError(
        'Side chat requires a configured native model provider.'
      );
    }

    const requestedModelId = params.modelId?.trim();
    let model: ModelProfile;
    if (requestedModelId && requestedModelId.length > 0 && requestedModelId !== agent.modelId) {
      const fromRegistry =
        this.modelRegistry.get(requestedModelId) ??
        this.externalModelRegistry?.get(requestedModelId);
      if (fromRegistry) {
        model = fromRegistry;
      } else if (this.resolveModelFn) {
        model = await this.resolveModelFn({ ...agent, modelId: requestedModelId });
      } else {
        model = await this.resolveModel(agent, this.fallbackModelId);
      }
    } else {
      model = await this.resolveModel(agent, this.fallbackModelId);
    }

    const provider =
      typeof this.provider === 'function'
        ? await this.provider(agent, model)
        : this.provider;

    // Strictly read-only snapshot of parent conversation, clearance-redacted for the side-chat model (P1-16).
    const existingSession = this.getOrCreateSession(agent.agentId);
    await this.refreshKnownDocClearances(project.projectId, existingSession);
    const sideAllowedTiers = this.resolveAllowedTiersForAgent(
      project.projectId,
      agent.agentId,
      model
    );
    const sanitizedParent = sanitizeMessagesForModelClearance({
      messages: existingSession.messages,
      allowedTiers: sideAllowedTiers,
      activeModelId: model.id,
      docClearances: existingSession.observedDocClearance,
      lineageClearances: existingSession.observedLineageClearance
    }).messages;
    const recentParentTurns = sanitizedParent.slice(-8);

    const snapshotLines: string[] = [];
    for (const msg of recentParentTurns) {
      const text = extractCanonicalMessageText(msg).trim();
      const toolNames = msg.blocks
        .filter((b): b is Extract<ContentBlock, { type: 'tool_call' }> => b.type === 'tool_call')
        .map((b) => b.toolName);
      if (text.length === 0 && toolNames.length === 0) {
        continue;
      }
      const roleLabel = msg.role === 'user' ? 'User' : 'Assistant';
      const clipped = text.length > 1_200 ? `${text.slice(0, 1_197)}...` : text;
      const toolSuffix = toolNames.length > 0 ? ` [tools: ${toolNames.join(', ')}]` : '';
      snapshotLines.push(`${roleLabel}: ${clipped}${toolSuffix}`);
    }

    const effectiveWorkspaceRoot =
      agent.isolationMode === 'git_worktree' && agent.worktreePath
        ? agent.worktreePath
        : project.workspaceRoot;
    const isProjectAgent = project.projectId !== GENERAL_WORKSPACE_PROJECT_ID;
    const customInstructions = this.getGeneralPreferences?.().customInstructions?.trim();

    const systemSections: string[] = [
      [
        'You are Fugue Side Chat, a context-isolated companion assistant running beside the main thread.',
        'You have a read-only snapshot of the main conversation for reference. Your replies do NOT modify the main thread or execute tools.',
        'Keep answers concise, concrete, and easy to copy or summarize back into the main conversation.',
        `Active Runtime Model: ${model.displayName} (${model.id})`
      ].join('\n')
    ];

    if (customInstructions && customInstructions.length > 0) {
      systemSections.push(`## User Instructions\n${customInstructions}`);
    }

    if (isProjectAgent) {
      systemSections.push(
        `## Parent Workspace Context (Read-Only)\nProject: ${project.name}\nWorkspace Root: ${effectiveWorkspaceRoot}\nParent Agent: ${agent.displayName}`
      );
    }

    if (snapshotLines.length > 0) {
      systemSections.push(
        `## Main Thread Snapshot (Last ${snapshotLines.length} Turns, Read-Only)\n${snapshotLines.join('\n\n')}`
      );
    }

    const now = this.nowFn();
    const canonicalMessages: CanonicalMessage[] = [];
    let turnIndex = 0;

    for (const item of params.history ?? []) {
      const text = item.text.trim();
      if (text.length === 0) {
        continue;
      }
      turnIndex += 1;
      canonicalMessages.push({
        id: `side_${turnIndex}`,
        role: item.role,
        turnIndex,
        blocks: [{ type: 'text', text }],
        createdAt: now
      });
    }

    turnIndex += 1;
    canonicalMessages.push({
      id: `side_${turnIndex}`,
      role: 'user',
      turnIndex,
      blocks: [{ type: 'text', text: prompt }],
      createdAt: now
    });

    const reasoningEffort = reconcileReasoningEffortForModel(
      normalizeReasoningEffort(params.reasoningEffort) ??
        this.resolveEffectiveReasoningEffort(agent),
      model
    );

    const textParts: string[] = [];
    const thinkingParts: string[] = [];
    let usage: TokenUsage | undefined;

    for await (const chunk of provider.streamInference({
      model,
      systemPrompt: systemSections.join('\n\n'),
      messages: canonicalMessages,
      tools: [],
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
    })) {
      if (chunk.type === 'text_delta') {
        textParts.push(chunk.delta);
      } else if (chunk.type === 'thinking_delta') {
        thinkingParts.push(chunk.delta);
      } else if (chunk.type === 'usage') {
        usage = chunk.usage;
      }
    }

    const thinking = thinkingParts.join('');
    return {
      text: textParts.join(''),
      ...(thinking.length > 0 ? { thinking } : {}),
      modelId: model.id,
      ...(usage !== undefined ? { usage } : {})
    };
  }

  private async supersedePendingApprovalsForSteering(params: {
    projectId: string;
    agentId: string;
    prompt: string;
    activeRunId?: string;
  }): Promise<void> {
    const summaryPrompt = params.prompt.length > 0 ? params.prompt : '[attachment]';
    const feedback = `Superseded by new user instruction: ${summaryPrompt}`;

    const livePending = this.interactions.listPendingApprovals({
      projectId: params.projectId,
      agentId: params.agentId
    });
    let liveSupersededCallIds = new Set<string>();
    if (livePending.length > 0) {
      const pendingIds = new Set(livePending.map((req) => req.callId));
      let checkDone!: () => void;
      const allRecordedPromise = new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          unsub();
          clearTimeout(timer);
          resolve();
        };
        const unsub = this.orchestrator.onEvent((ev) => {
          if (
            ev.projectId === params.projectId &&
            ev.agentId === params.agentId &&
            ev.payload.type === 'tool.approval_resolved' &&
            pendingIds.has(ev.payload.callId)
          ) {
            pendingIds.delete(ev.payload.callId);
            if (pendingIds.size === 0) {
              finish();
            }
          }
        });
        const timer = setTimeout(finish, 100);
        timer.unref?.();
        checkDone = () => {
          if (pendingIds.size === 0) {
            finish();
          }
        };
      });

      const superseded = await this.interactions.supersedePendingApprovalsForAgent(
        params.projectId,
        params.agentId,
        feedback
      );
      liveSupersededCallIds = new Set(superseded.map((req) => req.callId));
      if (superseded.length === 0) {
        checkDone();
      }
      await allRecordedPromise;
    }

    const unresolvedPersisted = this.orchestrator.store.listUnresolvedApprovalEvents(
      params.projectId,
      params.agentId
    );
    for (const item of unresolvedPersisted) {
      if (
        params.activeRunId !== undefined &&
        item.runId === params.activeRunId &&
        liveSupersededCallIds.has(item.callId)
      ) {
        const stillUnresolved = this.orchestrator.store.findUnresolvedApprovalEvent(
          params.projectId,
          params.agentId,
          item.callId,
          item.runId
        );
        if (!stillUnresolved) {
          continue;
        }
      }
      const resolvedEvent = this.orchestrator.recordEvent({
        projectId: params.projectId,
        agentId: params.agentId,
        runId: item.runId,
        ...(item.groupId !== undefined ? { groupId: item.groupId } : {}),
        timestamp: this.nowFn(),
        payload: {
          type: 'tool.approval_resolved',
          callId: item.callId,
          toolName: item.toolName,
          approved: false,
          feedback
        }
      });
      await this.trace.appendEvent(resolvedEvent).catch(() => {});
    }
  }

  private async supersedePendingChoicesForSteering(params: {
    projectId: string;
    agentId: string;
    prompt: string;
    activeRunId?: string;
  }): Promise<void> {
    const customText = params.prompt.length > 0 ? params.prompt : '[See attached user message]';

    const livePending = this.interactions.listPendingChoices({
      projectId: params.projectId,
      agentId: params.agentId
    });
    let liveSupersededCallIds = new Set<string>();
    if (livePending.length > 0) {
      const pendingIds = new Set(livePending.map((req) => req.callId));
      let checkDone!: () => void;
      const allRecordedPromise = new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          unsub();
          clearTimeout(timer);
          resolve();
        };
        const unsub = this.orchestrator.onEvent((ev) => {
          if (
            ev.projectId === params.projectId &&
            ev.agentId === params.agentId &&
            ev.payload.type === 'interaction.choice_resolved' &&
            pendingIds.has(ev.payload.callId)
          ) {
            pendingIds.delete(ev.payload.callId);
            if (pendingIds.size === 0) {
              finish();
            }
          }
        });
        const timer = setTimeout(finish, 100);
        timer.unref?.();
        checkDone = () => {
          if (pendingIds.size === 0) {
            finish();
          }
        };
      });

      const superseded = await this.interactions.supersedePendingChoicesForAgent(
        params.projectId,
        params.agentId,
        customText
      );
      liveSupersededCallIds = new Set(superseded.map((req) => req.callId));
      if (superseded.length === 0) {
        checkDone();
      }
      await allRecordedPromise;
    }

    const unresolvedPersisted = this.orchestrator.store.listUnresolvedChoiceEvents(
      params.projectId,
      params.agentId
    );
    for (const item of unresolvedPersisted) {
      if (
        params.activeRunId !== undefined &&
        item.runId === params.activeRunId &&
        liveSupersededCallIds.has(item.callId)
      ) {
        const stillUnresolved = this.orchestrator.store.findUnresolvedChoiceEvent(
          params.projectId,
          params.agentId,
          item.callId,
          item.runId
        );
        if (!stillUnresolved) {
          continue;
        }
      }
      const resolvedEvent = this.orchestrator.recordEvent({
        projectId: params.projectId,
        agentId: params.agentId,
        runId: item.runId,
        ...(item.groupId !== undefined ? { groupId: item.groupId } : {}),
        timestamp: this.nowFn(),
        payload: {
          type: 'interaction.choice_resolved',
          callId: item.callId,
          selectedOptionIds: [],
          customText
        }
      });
      await this.trace.appendEvent(resolvedEvent).catch(() => {});
    }
  }

  async resolveToolApproval(
    params: SessionApproveToolRpcParams
  ): Promise<SessionApproveToolRpcResult> {
    const { project, agent } = this.assertAgentInProject(params.projectId, params.agentId);
    const pendingLive = this.interactions
      .listPendingApprovals({ projectId: params.projectId, agentId: params.agentId })
      .find((item) => item.callId === params.callId && item.runId === params.runId);
    const liveRes = await this.interactions.resolveToolApproval(params);
    if (liveRes.ok) {
      if (params.approved && params.rememberForSession && pendingLive) {
        const session = this.getOrCreateSession(agent.agentId);
        for (const ruleKey of buildToolPermissionRuleKeys(pendingLive.toolName, pendingLive.args)) {
          session.sessionAllowRules.add(ruleKey);
        }
        this.persistSessionAllowRules(agent.agentId, session);
      }
      return liveRes;
    }

    // v0.6.0: Handle persisted pre-restart approval in SQLite when no in-memory waiter exists.
    const persisted =
      this.orchestrator.store.findUnresolvedApprovalEvent(
        params.projectId,
        params.agentId,
        params.callId,
        params.runId
      ) ??
      this.orchestrator.store.findUnresolvedApprovalEvent(
        params.projectId,
        params.agentId,
        params.callId
      );
    if (!persisted) {
      return liveRes;
    }

    const resolvedEvent = this.orchestrator.recordEvent({
      projectId: params.projectId,
      agentId: params.agentId,
      runId: persisted.runId,
      ...(persisted.groupId !== undefined ? { groupId: persisted.groupId } : {}),
      timestamp: this.nowFn(),
      payload: {
        type: 'tool.approval_resolved',
        callId: persisted.callId,
        toolName: persisted.toolName,
        approved: params.approved,
        ...(params.feedback !== undefined ? { feedback: params.feedback } : {})
      }
    });
    await this.trace.appendEvent(resolvedEvent).catch(() => {});

    const session = this.getOrCreateSession(agent.agentId);
    if (params.approved && params.rememberForSession) {
      for (const ruleKey of buildToolPermissionRuleKeys(persisted.toolName, persisted.args)) {
        session.sessionAllowRules.add(ruleKey);
      }
      this.persistSessionAllowRules(agent.agentId, session);
    }

    if (params.approved && !this.closed && !session.activeRun) {
      const argsPreview = JSON.stringify(persisted.args).slice(0, 600);
      const feedbackNote = params.feedback ? ` User note: "${params.feedback}".` : '';
      const continuationPrompt = `${AUTO_RESUME_PROMPT_PREFIX} The user approved your pre-restart pending tool call "${persisted.toolName}" (args: ${argsPreview}).${feedbackNote} Re-execute "${persisted.toolName}" if still needed and continue the task seamlessly.`;
      const run = this.launchRun(project, agent, {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: continuationPrompt,
        userMessageSource: 'system',
        suppressUserMessageEvent: true
      });
      void run.promise.catch((err) => {
        this.onRunError?.(err, {
          projectId: project.projectId,
          agentId: agent.agentId,
          runId: run.runId
        });
      });
    } else if (!params.approved && !session.activeRun) {
      await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch(() => {});
    }

    return {
      ok: true,
      callId: params.callId,
      approved: params.approved
    };
  }

  async answerUserChoice(
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    const { project, agent } = this.assertAgentInProject(params.projectId, params.agentId);
    const liveRes = await this.interactions.answerUserChoice(params);
    if (liveRes.ok) {
      return liveRes;
    }

    // v0.6.0: Handle persisted pre-restart user choice in SQLite when no in-memory waiter exists.
    const persisted =
      this.orchestrator.store.findUnresolvedChoiceEvent(
        params.projectId,
        params.agentId,
        params.callId,
        params.runId
      ) ??
      this.orchestrator.store.findUnresolvedChoiceEvent(
        params.projectId,
        params.agentId,
        params.callId
      );
    if (!persisted) {
      return liveRes;
    }

    const resolvedEvent = this.orchestrator.recordEvent({
      projectId: params.projectId,
      agentId: params.agentId,
      runId: persisted.runId,
      ...(persisted.groupId !== undefined ? { groupId: persisted.groupId } : {}),
      timestamp: this.nowFn(),
      payload: {
        type: 'interaction.choice_resolved',
        callId: persisted.callId,
        selectedOptionIds: [...params.selectedOptionIds],
        ...(params.customText !== undefined ? { customText: params.customText } : {}),
        ...(params.cancelled !== undefined ? { cancelled: params.cancelled } : {})
      }
    });
    await this.trace.appendEvent(resolvedEvent).catch(() => {});

    const session = this.getOrCreateSession(agent.agentId);
    if (!params.cancelled && !this.closed && !session.activeRun) {
      const selectedLabels = params.selectedOptionIds.map(
        (id) => persisted.options.find((opt) => opt.id === id)?.label ?? id
      );
      const choiceSummary = [
        ...(selectedLabels.length > 0 ? [selectedLabels.join(', ')] : []),
        ...(params.customText?.trim() ? [params.customText.trim()] : [])
      ].join(' — ');
      const continuationPrompt = `${AUTO_RESUME_PROMPT_PREFIX} The user answered your question "${persisted.question}" with: "${choiceSummary || 'Confirmed'}". Continue the task seamlessly using this decision.`;
      const run = this.launchRun(project, agent, {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: continuationPrompt,
        userMessageSource: 'system',
        suppressUserMessageEvent: true
      });
      void run.promise.catch((err) => {
        this.onRunError?.(err, {
          projectId: project.projectId,
          agentId: agent.agentId,
          runId: run.runId
        });
      });
    } else if (!session.activeRun) {
      await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch(() => {});
    }

    return {
      ok: true,
      callId: params.callId,
      ...(params.cancelled ? { cancelled: true } : {})
    };
  }

  /**
   * Explicitly compacts an idle agent session into a refreshed Tier-2 `AnchoredStateCard`
   * while keeping canonical `session_messages` intact (`session.compact`, `v0.6.0`).
   */
  async compactSession(params: SessionCompactRpcParams): Promise<SessionCompactRpcResult> {
    const { project, agent } = this.assertAgentInProject(params.projectId, params.agentId);
    const session = this.getOrCreateSession(agent.agentId);
    if (session.activeRun) {
      throw new OrchestratorValidationError(
        `Cannot compact session while agent "${agent.agentId}" has an active run.`
      );
    }
    if (!this.provider) {
      throw new OrchestratorValidationError(
        'Session compaction requires a configured native model provider.'
      );
    }

    const model = await this.resolveModel(agent, this.fallbackModelId);
    const provider =
      typeof this.provider === 'function' ? await this.provider(agent, model) : this.provider;
    const allowedTiers = this.resolveAllowedTiersForAgent(project.projectId, agent.agentId, model);
    const effectiveWorkspaceRoot =
      agent.isolationMode === 'git_worktree' && agent.worktreePath
        ? agent.worktreePath
        : project.workspaceRoot;

    const kernel = new NativeRuntimeKernel(
      {
        provider,
        tools: [],
        trace: this.trace,
        anchors: this.anchors,
        ...(this.knowledge !== undefined ? { knowledge: this.knowledge } : {})
      },
      this.kernelOptions
    );

    const compactRunId = `compact_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const customInstructions = this.getGeneralPreferences?.().customInstructions?.trim();
    const result = await kernel.compactSessionNow({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: compactRunId,
      sessionId: agent.agentId,
      workspaceRoot: effectiveWorkspaceRoot,
      model,
      messages: cloneCanonicalMessages(session.messages),
      ...(params.focus?.trim() ? { focusInstruction: params.focus.trim() } : {}),
      ...(customInstructions ? { customInstructions } : {}),
      ...(this.knowledge !== undefined ? { knowledgeAllowedTiers: allowedTiers } : {}),
      tokenEstimator: this.getTokenEstimatorForModel(model.id),
      projectionCache: session.projectionCache,
      seq: this.orchestrator.getLatestEventSeq(project.projectId)
    });

    if (result.compacted) {
      const recorded = this.orchestrator.recordEvent({
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: compactRunId,
        timestamp: this.nowFn(),
        payload: result.event.payload
      });
      await this.trace.appendEvent(recorded).catch(() => {});
    }

    return {
      ok: true,
      compacted: result.compacted,
      beforeTokens: result.beforeTokens,
      afterTokens: result.afterTokens
    };
  }

  /**
   * Generates a concise one-shot text completion (e.g. for `workspace.gitGenerateCommitMessage`)
   * without mutating any agent session history (`v0.6.0`).
   */
  async generateShortTextWithModel(
    prompt: string,
    options: { projectId: string; agentId?: string; modelId?: string }
  ): Promise<{ message: string; modelId: string } | null> {
    if (!this.provider) {
      return null;
    }
    let refAgent: AgentInstanceSummary | undefined;
    if (options.agentId) {
      refAgent = this.orchestrator.store.getAgent(options.agentId);
    }
    if (!refAgent) {
      refAgent = this.orchestrator.store.listProjectAgents(options.projectId)[0];
    }
    const syntheticAgent: AgentInstanceSummary = refAgent ?? {
      agentId: 'git-commit-helper',
      projectId: options.projectId,
      displayName: 'Git Helper',
      engineType: 'native',
      modelId: options.modelId?.trim() || this.fallbackModelId || 'gpt-4.1',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: this.nowFn()
    };
    const effectiveAgent =
      options.modelId && options.modelId.trim().length > 0
        ? { ...syntheticAgent, modelId: options.modelId.trim() }
        : syntheticAgent;

    const model = await this.resolveModel(effectiveAgent, this.fallbackModelId);
    const provider =
      typeof this.provider === 'function'
        ? await this.provider(effectiveAgent, model)
        : this.provider;

    const textParts: string[] = [];
    for await (const chunk of provider.streamInference({
      model,
      systemPrompt:
        'You write crisp, accurate single-line Conventional Commits messages. Output only the commit message line.',
      messages: [
        {
          id: 'commit_gen_1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: prompt }],
          createdAt: this.nowFn()
        }
      ],
      tools: [],
      maxOutputTokens: 120
    })) {
      if (chunk.type === 'text_delta') {
        textParts.push(chunk.delta);
      }
    }
    const message = textParts.join('').trim();
    return message.length > 0 ? { message, modelId: model.id } : null;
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

    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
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
    session: AgentSessionState,
    options?: {
      userMessageSource?: 'user' | 'wakeup';
      clientMessageId?: string;
      reasoningEffort?: ReasoningEffortLevel;
      permissionMode?: SessionSendRpcParams['permissionMode'];
      swarmMode?: boolean;
    }
  ): void {
    if (session.activeRun || session.inbox.length === 0 || this.closed) {
      return;
    }

    const drained = session.inbox.splice(0, session.inbox.length);
    const combinedPrompt = drained.map(extractCanonicalMessageText).join('\n\n---\n\n').trim();
    if (!combinedPrompt) {
      return;
    }

    const clientMessageId =
      options?.clientMessageId ?? (options?.userMessageSource === 'user' && drained.length === 1 ? drained[0]?.id : undefined);

    const run = this.launchRun(project, agent, {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: combinedPrompt,
      userMessageSource: options?.userMessageSource ?? 'wakeup',
      ...(clientMessageId !== undefined ? { clientMessageId } : {}),
      ...(options?.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
      ...(options?.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
      ...(options?.swarmMode !== undefined ? { swarmMode: options.swarmMode } : {})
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
    params: LaunchRunParams
  ): ActiveRunState {
    const session = this.getOrCreateSession(agent.agentId);
    const runId = params.runId?.trim() || `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const controller = new AbortController();
    const resolvedPermMode =
      normalizeExecutionPermissionMode(params.permissionMode) ??
      normalizeExecutionPermissionMode(agent.permissionMode) ??
      this.getPermissionPolicy?.().mode;

    // v0.5.2: Guarantee any orphan/interrupted `tool_call` blocks in `session.messages` are healed
    // and persisted before launching the next turn.
    if (session.messages.length > 0) {
      const healed = healInterruptedToolCalls(session.messages);
      if (healed.repairedCount > 0) {
        session.messages = healed.messages;
        try {
          this.orchestrator.store.replaceAgentMessages({
            projectId: project.projectId,
            agentId: agent.agentId,
            messages: session.messages
          });
        } catch {
          // Best-effort self-healing persistence
        }
      }
    }

    // P1-09: If the tail of session.messages is an unanswered user message from a previous
    // pre-flight model/adapter initialization failure, strip that dangling slot before
    // pre-persisting the new user prompt so retries stay clean while restarts always recover!
    if (session.danglingFailedUserMessageId) {
      const lastMsg = session.messages[session.messages.length - 1];
      if (lastMsg && lastMsg.id === session.danglingFailedUserMessageId && lastMsg.role === 'user') {
        session.messages.pop();
        try {
          this.orchestrator.store.truncateAgentMessagesAfter({
            agentId: agent.agentId,
            keepCount: session.messages.length
          });
        } catch {
          // Best-effort cleanup
        }
      }
      session.danglingFailedUserMessageId = undefined;
    }

    // v0.5.2: If pre-persisting a real user prompt and the tail ALREADY ends with one or more
    // unanswered user messages having identical trimmed text & attachments (e.g. a retry of "继续"
    // after an interrupted run), collapse and reuse that trailing user slot instead of piling duplicates.
    let reusedTrailingUserId: string | undefined;
    let collapsedTrailingUserCount = 0;
    if (
      (params.userMessageSource ?? 'user') === 'user' &&
      !isInternalSystemUserPromptText(params.prompt)
    ) {
      const incomingText = params.prompt.trim();
      const incomingImages = params.attachments ?? [];
      const incomingFiles = params.fileAttachments ?? [];
      while (session.messages.length > 0) {
        const tailMsg = session.messages[session.messages.length - 1];
        if (!tailMsg || tailMsg.role !== 'user') {
          break;
        }
        const { userText: rawTailUserText, parsedAttachments: tailFiles } =
          splitUserBlocksAndFileAttachments(tailMsg.blocks);
        const tailText = rawTailUserText.trim();
        if (isInternalSystemUserPromptText(tailText) || tailText !== incomingText) {
          break;
        }
        const tailImages = tailMsg.blocks.filter(
          (b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image'
        );
        const sameImages =
          tailImages.length === incomingImages.length &&
          tailImages.every((img, idx) => img.dataBase64 === incomingImages[idx]?.dataBase64);
        const sameFiles =
          tailFiles.length === incomingFiles.length &&
          tailFiles.every(
            (f, idx) =>
              f.fileName === incomingFiles[idx]?.fileName &&
              f.textContent === incomingFiles[idx]?.textContent
          );
        if (!sameImages || !sameFiles) {
          break;
        }
        session.messages.pop();
        reusedTrailingUserId = reusedTrailingUserId ?? tailMsg.id;
        collapsedTrailingUserCount += 1;
      }
    }

    const priorCanonicalMessages = cloneCanonicalMessages(session.messages);
    let prePersistedUserMessageId: string | undefined;

    // P1-09: Persist the user prompt into SQLite `session_messages` IMMEDIATELY BEFORE
    // model/adapter initialization so if init fails (even right after a rewind to 0 messages),
    // daemon restart still preserves the prompt + error for retry!
    if ((params.userMessageSource ?? 'user') === 'user') {
      const nextTurn =
        priorCanonicalMessages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
      prePersistedUserMessageId =
        params.clientMessageId?.trim() ||
        reusedTrailingUserId ||
        `${runId}_msg_user_${nextTurn}`;
      const prePersistedUserMsg: CanonicalMessage = {
        id: prePersistedUserMessageId,
        role: 'user',
        turnIndex: nextTurn,
        blocks: buildUserContentBlocksForHost(
          params.prompt,
          params.attachments,
          params.fileAttachments
        ),
        createdAt: this.nowFn()
      };
      try {
        this.orchestrator.store.appendOrUpdateAgentMessages({
          projectId: project.projectId,
          agentId: agent.agentId,
          startIndex: priorCanonicalMessages.length,
          messages: [prePersistedUserMsg],
          runId,
          modelId: agent.modelId
        });
        if (collapsedTrailingUserCount > 1) {
          this.orchestrator.store.truncateAgentMessagesAfter({
            agentId: agent.agentId,
            keepCount: priorCanonicalMessages.length + 1
          });
        }
      } catch {
        // Best-effort pre-flight persistence
      }
    }

    const activeState: ActiveRunState = {
      runId,
      projectId: project.projectId,
      controller,
      ...(resolvedPermMode !== undefined ? { permissionMode: resolvedPermMode } : {}),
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
    const releaseRunTrack = this.resourceGovernor.trackRunStart();

    const promise = this.executeRun(
      project,
      agent,
      session,
      runId,
      controller,
      params,
      priorCanonicalMessages,
      prePersistedUserMessageId
    ).finally(() => {
        this.persistSessionAllowRules(agent.agentId, session);
        releaseRunTrack();
        if (session.activeRun === activeState) {
          session.activeRun = undefined;
        }
        this.runPromises.delete(runId);

        // Drain any queued steering or wakeup messages that arrived right as the previous run exited cleanly.
        const wasSteering = Boolean(session.pendingSteeringFollowup);
        const steeringOpts = session.pendingSteeringOptions;
        const shouldDrainWakeup =
          !controller.signal.aborted &&
          (this.autoStartOnWakeup || Boolean(session.pendingSwarmWakeup) || wasSteering) &&
          !this.closed &&
          session.inbox.length > 0;
        if (controller.signal.aborted) {
          session.pendingSteeringFollowup = false;
          session.pendingSteeringOptions = undefined;
        }
        if (shouldDrainWakeup) {
          session.pendingSwarmWakeup = false;
          session.pendingSteeringFollowup = false;
          session.pendingSteeringOptions = undefined;
          const latestAgent = this.orchestrator.store.getAgent(agent.agentId);
          if (latestAgent && latestAgent.lifecycleState === 'WAITING') {
            this.triggerWakeupRun(
              project,
              latestAgent,
              session,
              wasSteering
                ? {
                    userMessageSource: 'user',
                    ...(steeringOpts ?? {})
                  }
                : undefined
            );
          }
        }

        // Notify SwarmEngine AFTER clearing activeRun (and after any immediate wakeup relaunch)
        // so isAgentRunning() accurately reflects post-completion state for watchdog scheduling.
        if (this.swarmEngine) {
          this.swarmEngine.onAgentRunCompleted(
            activeState.swarmCompletion ?? {
              projectId: project.projectId,
              agentId: agent.agentId,
              runId,
              status: controller.signal.aborted ? 'aborted' : 'failed',
              tokensDelta: 0,
              turnsDelta: 0
            }
          );
        }
    });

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
    params: LaunchRunParams,
    priorCanonicalMessages: CanonicalMessage[],
    prePersistedUserMessageId?: string
  ): Promise<AgentRunSummary> {
    let groupId: string | undefined;
    let terminalEventRecorded = false;
    let context: RunContext | undefined;
    try {
      // Sync Tier-0 collab-group-snapshot.md (undefined for standalone solo agents -> zero noise).
      const collabInfo = await this.syncAgentCollabSnapshot(project.projectId, agent.agentId);
      groupId = collabInfo.groupId;

      const effectiveWorkspaceRoot =
        agent.isolationMode === 'git_worktree' && agent.worktreePath
          ? agent.worktreePath
          : project.workspaceRoot;

      const swarmMode =
        params.swarmMode === true ||
        /^\/swarm(?:\s|$)/i.test(params.prompt) ||
        Boolean(this.swarmEngine?.hasSwarmForAgent(agent.agentId));

      const effectiveSource = params.userMessageSource ?? 'user';

      // v0.6.0: Capture pre-turn shadow-Git workspace checkpoint BEFORE any mutating tool runs.
      if (
        effectiveSource === 'user' &&
        prePersistedUserMessageId &&
        this.checkpointManager &&
        project.projectId !== GENERAL_WORKSPACE_PROJECT_ID
      ) {
        const captured = await this.checkpointManager
          .captureCheckpoint({
            projectId: project.projectId,
            agentId: agent.agentId,
            messageId: prePersistedUserMessageId,
            workspaceRoot: effectiveWorkspaceRoot,
            now: this.nowFn()
          })
          .catch(() => null);
        if (captured) {
          try {
            this.orchestrator.store.upsertMessageCheckpoint(captured);
          } catch {
            // Best-effort checkpoint metadata persistence
          }
        }
      }

      // v0.6.0: When user responds after a plan paused with `awaitingApproval: true` (e.g. clicking
      // `[同意执行方案]`), clear `awaitingApproval` and broadcast `plan.updated` immediately.
      if (effectiveSource === 'user' && !/^\/plan(?:\s|$)/i.test(params.prompt)) {
        const existingPlan = this.orchestrator.store.getAgentPlan(agent.agentId);
        if (existingPlan?.awaitingApproval) {
          const approvedPlan: AgentPlanSnapshot = {
            ...existingPlan,
            awaitingApproval: false,
            updatedAt: this.nowFn()
          };
          try {
            this.orchestrator.store.upsertAgentPlan(project.projectId, approvedPlan);
            const planEv = this.orchestrator.recordEvent({
              projectId: project.projectId,
              agentId: agent.agentId,
              runId,
              ...(groupId !== undefined ? { groupId } : {}),
              timestamp: approvedPlan.updatedAt,
              payload: {
                type: 'plan.updated',
                plan: approvedPlan
              }
            });
            await this.trace.appendEvent(planEv).catch(() => {});
          } catch {
            // Best-effort plan transition
          }
        }
      }

      context = {
        project,
        agent,
        session,
        runId,
        controller,
        params,
        userMessageSource: effectiveSource,
        suppressUserMessageEvent:
          params.suppressUserMessageEvent === true || effectiveSource === 'system',
        userMessageRecorded: false,
        priorCanonicalMessages,
        ...(prePersistedUserMessageId !== undefined ? { prePersistedUserMessageId } : {}),
        swarmMode,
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
          const suppressFailureUserEvent =
            context?.suppressUserMessageEvent === true ||
            params.suppressUserMessageEvent === true ||
            params.userMessageSource === 'system';
          if (!controller.signal.aborted && !context?.userMessageRecorded) {
            const turn =
              priorCanonicalMessages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
            const userMsgId =
              prePersistedUserMessageId ||
              params.clientMessageId?.trim() ||
              `${runId}_msg_user_${turn}`;
            if (prePersistedUserMessageId) {
              // Keep pre-persisted user prompt in SQLite session_messages for daemon restart recovery!
              const persistedMsg: CanonicalMessage = {
                id: userMsgId,
                role: 'user',
                turnIndex: turn,
                blocks: buildUserContentBlocksForHost(
                  params.prompt,
                  params.attachments,
                  params.fileAttachments
                ),
                createdAt: this.nowFn()
              };
              session.messages = [...priorCanonicalMessages, persistedMsg];
              session.danglingFailedUserMessageId = userMsgId;
            }
            if (!suppressFailureUserEvent) {
              const recordedSource: 'user' | 'wakeup' =
                params.userMessageSource === 'wakeup' ? 'wakeup' : 'user';
              const userEvent = this.orchestrator.recordEvent({
                projectId: project.projectId,
                agentId: agent.agentId,
                runId,
                ...(groupId !== undefined ? { groupId } : {}),
                timestamp: this.nowFn(),
                payload: {
                  type: 'message.user',
                  messageId: userMsgId,
                  turn,
                  text: params.prompt,
                  source: recordedSource,
                  ...(params.attachments && params.attachments.length > 0
                    ? { attachments: params.attachments.map((a) => ({ ...a })) }
                    : {}),
                  ...(params.fileAttachments && params.fileAttachments.length > 0
                    ? { fileAttachments: params.fileAttachments.map((f) => ({ ...f })) }
                    : {})
                }
              });
              await this.trace.appendEvent(userEvent).catch(() => {});
            }
          } else if (controller.signal.aborted && prePersistedUserMessageId) {
            // Aborted before user message recorded: roll back pre-persisted slot
            try {
              this.orchestrator.store.truncateAgentMessagesAfter({
                agentId: agent.agentId,
                keepCount: priorCanonicalMessages.length
              });
            } catch {
              // Best-effort rollback
            }
          }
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
    { project, agent, controller, swarmMode, params }: RunContext,
    fallbackModelId?: string
  ): Promise<NativeRun> {
    const model = await this.resolveModel(agent, fallbackModelId);
    const allowedTiers = this.resolveAllowedTiersForAgent(
      project.projectId,
      agent.agentId,
      model
    );

    const tools = await this.buildToolsForAgent(project, agent, model, allowedTiers, {
      swarmMode,
      initialGoal: params.prompt.replace(/^\/swarm\s*/i, '').trim()
    });
    const rawApprovalHandler = this.interactions.createApprovalHandler(controller.signal);
    const approvalHandler: ApprovalHandler = async (req) => {
      const decision = await rawApprovalHandler(req);
      if (decision.approved && decision.rememberForSession) {
        const activeSession = this.getOrCreateSession(req.agentId);
        for (const ruleKey of buildToolPermissionRuleKeys(req.toolName, req.args)) {
          activeSession.sessionAllowRules.add(ruleKey);
        }
        this.persistSessionAllowRules(req.agentId, activeSession);
      }
      return decision;
    };
    const userChoiceHandler = this.interactions.createUserChoiceHandler(controller.signal);
    const runtime = await this.resolveRuntime({
      project,
      agent,
      model,
      allowedTiers,
      tools,
      approvalHandler,
      userChoiceHandler,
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
      session.pendingSteeringFollowup = false;
      session.pendingSteeringOptions = undefined;
      return session.inbox.splice(0, session.inbox.length);
    };

    const effectiveReasoningEffort = reconcileReasoningEffortForModel(
      this.resolveEffectiveReasoningEffort(agent, params.reasoningEffort),
      model
    );
    const hasPermissionPolicy =
      this.getPermissionPolicy !== undefined ||
      params.permissionMode !== undefined ||
      agent.permissionMode !== undefined;
    const effectivePermissionPolicy: ExecutionPermissionPolicy | undefined = hasPermissionPolicy
      ? (() => {
          const basePolicy = this.getPermissionPolicy?.() ?? DEFAULT_EXECUTION_PERMISSION_POLICY;
          const resolvedMode =
            normalizeExecutionPermissionMode(params.permissionMode) ??
            normalizeExecutionPermissionMode(agent.permissionMode) ??
            basePolicy.mode;
          return {
            ...basePolicy,
            mode: resolvedMode,
            allowedCommandPrefixes: [...basePolicy.allowedCommandPrefixes],
            deniedCommandPatterns: [...basePolicy.deniedCommandPatterns]
          };
        })()
      : undefined;
    const runMode =
      project.projectId === GENERAL_WORKSPACE_PROJECT_ID ? 'general_chat' : 'workspace';
    const customInstructions = this.getGeneralPreferences?.().customInstructions?.trim();
    const skillsAndMemorySection = await this.skillsManager
      ?.buildSystemContextSection(project.projectId)
      .catch(() => undefined);
    const swarmAddendum = this.swarmEngine?.getSwarmSystemPromptAddendum(
      project.projectId,
      agent.agentId,
      context.swarmMode
    );
    const isPlanSlash = /^\/plan(?:\s|$)/i.test(params.prompt);
    const isLearnSlash = /^\/learn(?:\s|$)/i.test(params.prompt);
    const slashModeAddendum = isPlanSlash
      ? [
          '## Plan Mode (/plan)',
          'Inspect relevant context read-only first, then call `update_plan` with concrete ordered steps (`status: "pending"`) and `awaitingApproval: true`.',
          'Present a concise plan summary and wait for user approval before mutating files.'
        ].join('\n')
      : isLearnSlash
        ? [
            '## Rule Distillation Mode (/learn)',
            'Distill the permanent engineering lesson, convention, or user preference from this conversation and persist it with `record_learned_rule` (`scope: "project"` for repository rules or `scope: "global"` for cross-project preferences), then confirm concisely.'
          ].join('\n')
        : undefined;

    const extraSystemSections = [skillsAndMemorySection, swarmAddendum, slashModeAddendum].filter(
      (section): section is string => Boolean(section && section.trim().length > 0)
    );
    const baseSystemPrompt =
      this.kernelOptions?.baseSystemPrompt ??
      (runMode === 'general_chat' ? GENERAL_CHAT_SYSTEM_PROMPT : DEFAULT_SYSTEM_PROMPT);
    const systemPromptOverride =
      extraSystemSections.length > 0
        ? `${baseSystemPrompt}\n\n${extraSystemSections.join('\n\n')}`
        : undefined;

    await this.refreshKnownDocClearances(project.projectId, session);
    const priorCanonical = context.priorCanonicalMessages;
    const priorLen = priorCanonical.length;
    const outboundPriorMessages =
      priorLen > 0
        ? sanitizeMessagesForModelClearance({
            messages: priorCanonical,
            allowedTiers,
            activeModelId: model.id,
            docClearances: session.observedDocClearance,
            lineageClearances: session.observedLineageClearance
          }).messages
        : [];

    const effectiveUserMessageId =
      context.prePersistedUserMessageId ?? params.clientMessageId;

    let incrementalTailCursor = priorLen;
    let lastPersistedTotal = priorLen + (context.prePersistedUserMessageId ? 1 : 0);
    let prefixReplacedByCompaction = false;

    const runInput: AgentRunInput = {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      sessionId: agent.agentId,
      workspaceRoot: effectiveWorkspaceRoot,
      mode: runMode,
      model,
      userPrompt: params.prompt,
      ...(params.attachments && params.attachments.length > 0
        ? { attachments: params.attachments }
        : {}),
      ...(params.fileAttachments && params.fileAttachments.length > 0
        ? { fileAttachments: params.fileAttachments }
        : {}),
      userMessageSource: context.userMessageSource === 'system' ? 'wakeup' : context.userMessageSource,
      ...(systemPromptOverride !== undefined ? { systemPrompt: systemPromptOverride } : {}),
      ...(customInstructions && customInstructions.length > 0 ? { customInstructions } : {}),
      ...(effectiveUserMessageId !== undefined ? { userMessageId: effectiveUserMessageId } : {}),
      initialSeq: this.orchestrator.getLatestEventSeq(project.projectId),
      fileHashTracker: session.fileHashTracker,
      fileLease: this.fileLease,
      drainInboxMessages,
      onMessagesUpdated: (updatedMessages) => {
        // Detect Tier-2 history compaction (prefix replaced or shrunk below priorLen)
        if (
          prefixReplacedByCompaction ||
          updatedMessages.length < priorLen ||
          (priorLen > 0 && updatedMessages[0]?.id !== outboundPriorMessages[0]?.id)
        ) {
          prefixReplacedByCompaction = true;
          const fullClone = cloneCanonicalMessages(updatedMessages);
          session.messages = fullClone;
          try {
            this.orchestrator.store.replaceAgentMessages({
              projectId: project.projectId,
              agentId: agent.agentId,
              messages: fullClone,
              runId,
              modelId: model.id
            });
          } catch {
            // Best-effort persistence if agent/project was concurrently deleted.
          }
          incrementalTailCursor = Math.max(0, fullClone.length - 1);
          lastPersistedTotal = fullClone.length;
          return;
        }

        // P2-22 + P1-16: O(1) incremental tail persistence! Preserves canonical unredacted
        // prefix `priorCanonical[0..priorLen)` while serializing ONLY the dirty tail slots.
        const startIdx = Math.max(priorLen, incrementalTailCursor);
        const dirtyTail: CanonicalMessage[] = [];
        for (let i = startIdx; i < updatedMessages.length; i += 1) {
          const m = updatedMessages[i];
          if (m) {
            dirtyTail.push({
              ...m,
              blocks: m.blocks.map(cloneCanonicalBlock)
            });
          }
        }

        if (session.messages.length > startIdx) {
          session.messages.length = startIdx;
        } else if (session.messages.length < priorLen) {
          session.messages = cloneCanonicalMessages(priorCanonical);
        }
        for (const clonedTailMsg of dirtyTail) {
          session.messages.push(clonedTailMsg);
        }

        try {
          if (dirtyTail.length > 0) {
            this.orchestrator.store.appendOrUpdateAgentMessages({
              projectId: project.projectId,
              agentId: agent.agentId,
              startIndex: startIdx,
              messages: dirtyTail,
              runId,
              modelId: model.id
            });
          }
          if (updatedMessages.length < lastPersistedTotal) {
            this.orchestrator.store.truncateAgentMessagesAfter({
              agentId: agent.agentId,
              keepCount: updatedMessages.length
            });
          }
        } catch {
          // Best-effort persistence if agent/project was concurrently deleted.
        }

        incrementalTailCursor = Math.max(priorLen, updatedMessages.length - 1);
        lastPersistedTotal = updatedMessages.length;
      },
      signal: controller.signal,
      ...(groupId !== undefined ? { groupId } : {}),
      ...(collabGroupSnapshot !== undefined ? { collabGroupSnapshot } : {}),
      ...(this.knowledge !== undefined ? { knowledgeAllowedTiers: allowedTiers } : {}),
      ...(outboundPriorMessages.length > 0 ? { initialMessages: outboundPriorMessages } : {}),
      ...(params.hardConstraints !== undefined ? { hardConstraints: params.hardConstraints } : {}),
      ...(params.activeSubPath !== undefined ? { activeSubPath: params.activeSubPath } : {}),
      ...(params.compactFocus !== undefined ? { compactFocus: params.compactFocus } : {}),
      ...(effectiveReasoningEffort !== undefined
        ? { reasoningEffort: effectiveReasoningEffort }
        : {}),
      ...(effectivePermissionPolicy !== undefined
        ? { permissionPolicy: effectivePermissionPolicy }
        : {}),
      sessionAllowRules: session.sessionAllowRules,
      tokenEstimator: this.getTokenEstimatorForModel(model.id),
      projectionCache: session.projectionCache
    };

    await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');

    const recordedEvents: EventEnvelope[] = [];
    const emittedApprovalResolutions = new Set<string>();
    const emittedChoiceResolutions = new Set<string>();
    let finalState: AgentLifecycleState = 'WAITING';
    let endedPaused = false;
    let runFinalStatus: 'completed' | 'aborted' | 'failed' = 'completed';
    let runTokensDelta = 0;
    let runTurnsDelta = 0;

    try {
      for await (const env of runtime.runTurnLoop(runInput)) {
        // Pre-register deferred approval/choice BEFORE broadcasting so
        // fast RPC clients calling session.approveTool / session.answerChoice never hit a race.
        if (env.payload.type === 'message.user') {
          context.userMessageRecorded = true;
          if (context.suppressUserMessageEvent) {
            continue;
          }
        } else if (env.payload.type === 'tool.approval_required') {
          this.interactions.ensurePendingApprovalEntry(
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
        } else if (env.payload.type === 'tool.approval_resolved') {
          emittedApprovalResolutions.add(env.payload.callId);
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
        } else if (env.payload.type === 'interaction.choice_requested') {
          this.interactions.ensurePendingChoiceEntry(
            {
              projectId: env.projectId,
              agentId: env.agentId,
              runId: env.runId,
              callId: env.payload.callId,
              question: env.payload.question,
              options: env.payload.options,
              ...(env.payload.allowMultiple !== undefined
                ? { allowMultiple: env.payload.allowMultiple }
                : {}),
              ...(env.payload.allowCustomInput !== undefined
                ? { allowCustomInput: env.payload.allowCustomInput }
                : {})
            },
            controller.signal
          );
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
        } else if (env.payload.type === 'interaction.choice_resolved') {
          emittedChoiceResolutions.add(env.payload.callId);
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
        } else if (
          env.payload.type === 'tool.started' ||
          env.payload.type === 'turn.llm_request'
        ) {
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
        } else if (env.payload.type === 'turn.llm_response') {
          runTurnsDelta += 1;
        } else if (env.payload.type === 'run.paused') {
          endedPaused = true;
          finalState = 'PAUSED';
          await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'PAUSED');
        } else if (env.payload.type === 'run.finished') {
          runFinalStatus = env.payload.status;
          runTokensDelta =
            env.payload.totalUsage.inputTokens +
            env.payload.totalUsage.cacheReadTokens +
            env.payload.totalUsage.cacheWriteTokens +
            env.payload.totalUsage.outputTokens;
        }

        // Persist provider auth invalidation BEFORE broadcasting terminal run.finished over SSE so
        // clients refreshing credentials immediately on run.finished always observe the updated status.
        if (env.payload.type === 'run.finished' && env.payload.status === 'failed' && env.payload.error) {
          const authStatus = detectProviderAuthHttpStatus(env.payload.error);
          if (authStatus !== undefined && this.onProviderAuthError) {
            await Promise.resolve(
              this.onProviderAuthError({
                projectId: project.projectId,
                agentId: agent.agentId,
                runId,
                model,
                status: authStatus,
                errorMessage: env.payload.error
              })
            ).catch(() => {});
          }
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
    } catch (err) {
      runFinalStatus = controller.signal.aborted ? 'aborted' : 'failed';
      const authStatus = detectProviderAuthHttpStatus(err);
      if (authStatus !== undefined && this.onProviderAuthError) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        await Promise.resolve(
          this.onProviderAuthError({
            projectId: project.projectId,
            agentId: agent.agentId,
            runId,
            model,
            status: authStatus,
            errorMessage
          })
        ).catch(() => {});
      }
      throw err;
    } finally {
      await this.interactions.cleanupPendingApprovalsForRun(
        project.projectId,
        agent.agentId,
        runId,
        groupId,
        emittedApprovalResolutions
      );
      await this.interactions.cleanupPendingChoicesForRun(
        project.projectId,
        agent.agentId,
        runId,
        groupId,
        emittedChoiceResolutions
      );
      // P1-09: If the native run failed with zero assistant output and kernel rolled back its
      // in-run user message, preserve the user prompt in SQLite if this was after a rewind (0 messages)!
      if (
        runFinalStatus === 'failed' &&
        !controller.signal.aborted &&
        session.messages.length === priorLen &&
        context.prePersistedUserMessageId
      ) {
        const turn = priorCanonical.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
        const retainedUserMsg: CanonicalMessage = {
          id: context.prePersistedUserMessageId,
          role: 'user',
          turnIndex: turn,
          blocks: buildUserContentBlocksForHost(params.prompt, params.attachments),
          createdAt: this.nowFn()
        };
        session.messages = [...priorCanonical, retainedUserMsg];
        session.danglingFailedUserMessageId = retainedUserMsg.id;
        try {
          this.orchestrator.store.appendOrUpdateAgentMessages({
            projectId: project.projectId,
            agentId: agent.agentId,
            startIndex: priorLen,
            messages: [retainedUserMsg],
            runId,
            modelId: model.id
          });
        } catch {
          // Best-effort retention
        }
      }
      if (!endedPaused) {
        finalState = 'WAITING';
        await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch((err) => {
          if (!(err instanceof OrchestratorNotFoundError)) throw err;
        });
      }
      try {
        this.orchestrator.store.pruneOldDeltaEvents(project.projectId);
      } catch {
        // Best-effort incremental storage hygiene.
      }
      if (session.activeRun) {
        session.activeRun.swarmCompletion = {
          projectId: project.projectId,
          agentId: agent.agentId,
          runId,
          status: endedPaused ? 'paused' : runFinalStatus,
          tokensDelta: runTokensDelta,
          turnsDelta: runTurnsDelta
        };
      }
      if (runFinalStatus === 'completed') {
        session.lastEngineType = 'native';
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
      const available = await Promise.race([bridge.isAvailable(), aborted]);
      if (!signal.aborted) {
        this.lastKnownBridgeAvailability.set(engine, available);
      }
      if (available) return undefined;
    } catch {
      if (!signal.aborted) {
        this.lastKnownBridgeAvailability.set(engine, false);
      }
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
      const preferredFallback = this.resolveBridgeFallbackModelId(engine);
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
    let bridgeFinalStatus: 'completed' | 'aborted' | 'failed' = 'completed';
    let bridgeTokensDelta = 0;
    let assistantThinking = '';
    let assistantText = '';
    let retry: { native: NativeRun; failure: BridgeFailure } | undefined;
    const emittedBridgeApprovalResolutions = new Set<string>();
    const baseTurn =
      context.priorCanonicalMessages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
    const userMessageId =
      context.prePersistedUserMessageId ||
      params.clientMessageId?.trim() ||
      `${runId}_msg_user_${baseTurn}`;
    const userMessage: CanonicalMessage = {
      id: userMessageId,
      role: 'user',
      turnIndex: baseTurn,
      blocks: buildUserContentBlocksForHost(
        params.prompt,
        params.attachments,
        params.fileAttachments
      ),
      createdAt: this.nowFn()
    };

    const ensureUserMessageRecorded = async (): Promise<void> => {
      if (context.userMessageRecorded) {
        return;
      }
      context.userMessageRecorded = true;
      if (context.suppressUserMessageEvent) {
        return;
      }
      await record({
        type: 'message.user',
        messageId: userMessage.id,
        turn: baseTurn,
        text: params.prompt,
        source: context.userMessageSource === 'wakeup' ? 'wakeup' : 'user',
        ...(params.attachments && params.attachments.length > 0
          ? { attachments: params.attachments.map((a) => ({ ...a })) }
          : {}),
        ...(params.fileAttachments && params.fileAttachments.length > 0
          ? { fileAttachments: params.fileAttachments.map((f) => ({ ...f })) }
          : {})
      });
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
        const effectiveReasoningEffort = this.resolveEffectiveReasoningEffort(
          agent,
          params.reasoningEffort
        );
        const configuredBridgeModel =
          bridge.getConfiguredModel?.() ?? this.bridgeMetadata.get(engineType)?.model;
        const dispatchModel = resolveBridgeDispatchModel(
          engineType,
          agent.modelId,
          configuredBridgeModel
        );
        const resolvedBridgePermMode =
          normalizeExecutionPermissionMode(params.permissionMode) ??
          normalizeExecutionPermissionMode(agent.permissionMode) ??
          this.getPermissionPolicy?.().mode;

        const rawBridgeApprovalHandler = this.interactions.createApprovalHandler(controller.signal);
        const bridgeApprovalHandler: BridgeDispatchParams['approvalHandler'] = async (req) => {
          const decision = await rawBridgeApprovalHandler(req);
          if (decision.approved && decision.rememberForSession) {
            const activeSession = this.getOrCreateSession(req.agentId);
            for (const ruleKey of buildToolPermissionRuleKeys(req.toolName, req.args)) {
              activeSession.sessionAllowRules.add(ruleKey);
            }
            this.persistSessionAllowRules(req.agentId, activeSession);
          }
          return decision;
        };

        // v0.7.0: Synthesize CrossEngineContextHandoff whenever prior turns exist and either the
        // session switched engines mid-chat (`Claude Code -> Codex -> DeepSeek`) or the external
        // bridge spawns stateless per-turn sessions (`supportsSessionHistory !== true`).
        let contextHandoff: CrossEngineContextHandoff | undefined;
        if (
          context.priorCanonicalMessages.length > 0 &&
          (session.lastEngineType !== engineType ||
            bridge.capabilities?.supportsSessionHistory !== true)
        ) {
          const stateCard = await this.anchors
            .loadStateCard?.(project.projectId, agent.agentId)
            .catch(() => undefined);
          const built = buildCrossEngineHandoffPrompt(context.priorCanonicalMessages, engineType, {
            ...(session.lastEngineType !== undefined ? { fromEngine: session.lastEngineType } : {}),
            ...(stateCard !== undefined ? { stateCard } : {})
          });
          if (built.summaryMarkdown.length > 0) {
            contextHandoff = built;
          }
        }

        const bridgeParams: ExtendedBridgeDispatchParams = {
          ...scope,
          initialSeq: this.orchestrator.getLatestEventSeq(project.projectId),
          workspaceRoot: effectiveWorkspaceRoot,
          prompt: params.prompt,
          signal: controller.signal,
          ...(dispatchModel !== undefined ? { model: dispatchModel } : {}),
          ...(effectiveReasoningEffort !== undefined
            ? { reasoningEffort: effectiveReasoningEffort }
            : {}),
          ...(resolvedBridgePermMode !== undefined
            ? { permissionMode: resolvedBridgePermMode }
            : {}),
          approvalHandler: bridgeApprovalHandler,
          ...(contextHandoff !== undefined ? { contextHandoff } : {})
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
            const native = await this.prepareFallback(
              context,
              engineType,
              failure,
              !!(assistantText.trim() || assistantThinking.trim())
            );
            if (controller.signal.aborted) break;
            if (native) {
              // Suppress the failed terminal frame so subscribers see a single final outcome.
              retry = { native, failure };
              break;
            }
          }
          if ('error' in env) throw env.error;

          const payload = env.payload;
          if (payload.type !== 'run.started') {
            // Emit message.user right after run.started (once committed to this bridge without fallback)
            // so ordering matches NativeRuntimeKernel (`run.started -> message.user -> deltas -> run.finished`)
            // and mid-run native fallbacks never emit duplicate user prompt events.
            await ensureUserMessageRecorded();
          }

          if (payload.type === 'message.delta') {
            if (payload.channel === 'thinking') {
              assistantThinking += payload.delta;
            } else if (payload.channel === 'text') {
              assistantText += payload.delta;
            }
          } else if (payload.type === 'tool.approval_required') {
            this.interactions.ensurePendingApprovalEntry(
              {
                projectId: env.projectId,
                agentId: env.agentId,
                runId: env.runId,
                callId: payload.callId,
                toolName: payload.toolName,
                args: payload.args
              },
              controller.signal
            );
            await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
          } else if (payload.type === 'tool.approval_resolved') {
            emittedBridgeApprovalResolutions.add(payload.callId);
            await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
          } else if (payload.type === 'plan.updated') {
            try {
              this.orchestrator.store.upsertAgentPlan(project.projectId, payload.plan);
            } catch {
              // Best-effort ACP plan persistence
            }
          } else if (payload.type === 'tool.started' || payload.type === 'turn.llm_request') {
            await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
          } else if (payload.type === 'run.paused') {
            endedPaused = true;
            await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'PAUSED');
          }
          await record(payload, env.timestamp, env.groupId);
          if (payload.type === 'run.finished') {
            finished = true;
            bridgeFinalStatus = payload.status;
            bridgeTokensDelta =
              payload.totalUsage.inputTokens +
              payload.totalUsage.cacheReadTokens +
              payload.totalUsage.cacheWriteTokens +
              payload.totalUsage.outputTokens;
            break;
          }
        }
      }

      if (!finished && controller.signal.aborted) {
        retry = undefined;
        endedPaused = false;
        bridgeFinalStatus = 'aborted';
        if (recordedEvents.length > 0) {
          await ensureUserMessageRecorded();
        }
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
        const nativeContext: RunContext = { ...context, runId: nativeRunId };
        try {
          const result = await this.executeNativeRun(nativeContext, retry.native);
          nativeCompleted = true;
          return { ...result, runId, events: [...recordedEvents, ...result.events] };
        } finally {
          if (nativeContext.userMessageRecorded) {
            context.userMessageRecorded = true;
          }
        }
      }
    } finally {
      await this.interactions.cleanupPendingApprovalsForRun(
        project.projectId,
        agent.agentId,
        runId,
        groupId,
        emittedBridgeApprovalResolutions
      );
      if (!retry) {
        const blocks: ContentBlock[] = [];
        if (assistantThinking.length > 0) {
          blocks.push({ type: 'thinking', thinking: assistantThinking });
        }
        if (assistantText.length > 0) {
          blocks.push({ type: 'text', text: assistantText });
        }
        if (blocks.length > 0) {
          session.messages.push({
            id: `${runId}_msg_assistant_${baseTurn}`,
            role: 'assistant',
            turnIndex: baseTurn,
            blocks,
            createdAt: this.nowFn()
          });
        } else if (session.messages.at(-1) === userMessage) {
          // Roll back uncommitted user prompt on 0-output failure or abort so next run stays well-formed.
          session.messages.pop();
        }
        try {
          this.orchestrator.store.replaceAgentMessages({
            projectId: project.projectId,
            agentId: agent.agentId,
            messages: cloneCanonicalMessages(session.messages),
            runId,
            modelId: agent.modelId
          });
        } catch {
          // Best-effort persistence if agent/project was concurrently deleted.
        }
        if (finished && bridgeFinalStatus === 'completed') {
          session.lastEngineType = engineType;
        }
        if (session.activeRun && !nativeCompleted) {
          session.activeRun.swarmCompletion = {
            projectId: project.projectId,
            agentId: agent.agentId,
            runId,
            status: endedPaused
              ? 'paused'
              : finished
                ? bridgeFinalStatus
                : controller.signal.aborted
                  ? 'aborted'
                  : 'failed',
            tokensDelta: bridgeTokensDelta,
            turnsDelta: finished && bridgeFinalStatus === 'completed' ? 1 : 0
          };
        }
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
      let hydratedMessages = this.orchestrator.store.listAgentMessages(agentId);
      if (hydratedMessages.length > 0) {
        const repaired = healInterruptedToolCalls(hydratedMessages);
        if (repaired.repairedCount > 0) {
          hydratedMessages = repaired.messages;
          const existingAgent = this.orchestrator.store.getAgent(agentId);
          if (existingAgent) {
            try {
              this.orchestrator.store.replaceAgentMessages({
                projectId: existingAgent.projectId,
                agentId,
                messages: hydratedMessages
              });
            } catch {
              // Best-effort self-healing persistence during hydration
            }
          }
        }
      } else {
        // Legacy pre-v0.2.7 continuity: recover user-led canonical turns if present in event_log.
        const agent = this.orchestrator.store.getAgent(agentId);
        if (agent) {
          const history = this.orchestrator.store.getAgentHistory(agent.projectId, agentId);
          const chatOnly = history.messages.filter(
            (item) =>
              (item.kind ?? 'chat') === 'chat' &&
              (item.role === 'user' || item.role === 'assistant')
          );
          const firstUserIndex = chatOnly.findIndex((item) => item.role === 'user');
          if (firstUserIndex >= 0) {
            hydratedMessages = chatOnly.slice(firstUserIndex).flatMap((item): CanonicalMessage[] => {
              const blocks: ContentBlock[] = [];
              if (item.role === 'assistant' && item.thinking) {
                blocks.push({ type: 'thinking', thinking: item.thinking });
              }
              if (item.text.length > 0) {
                blocks.push({ type: 'text', text: item.text });
              }
              if (blocks.length === 0) {
                return [];
              }
              return [
                {
                  id: item.id,
                  role: item.role as 'user' | 'assistant',
                  turnIndex: item.turn,
                  blocks,
                  createdAt: item.createdAt
                }
              ];
            });
          }
        }
      }
      const savedAllowRules = this.orchestrator.store.getAgentSessionAllowRules(agentId);
      session = {
        messages: cloneCanonicalMessages(hydratedMessages),
        fileHashTracker: new Map<string, string>(),
        inbox: [],
        sessionAllowRules: new Set<string>(savedAllowRules),
        peerAccessGrants: new Set<string>(),
        observedDocClearance: new Map<string, AccessClearanceTier>(),
        observedLineageClearance: new Map<string, AccessClearanceTier>(),
        projectionCache: new SessionProjectionCache()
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
    if (explicit && explicit.id === agent.modelId) {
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
    if (explicit) {
      return explicit;
    }
    throw new OrchestratorNotFoundError(
      `No ModelProfile resolved for agent "${agent.agentId}" (modelId="${agent.modelId}").`
    );
  }

  private async buildToolsForAgent(
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    model: ModelProfile,
    allowedTiers: AccessClearanceTier[],
    swarmContext?: { swarmMode: boolean; initialGoal?: string }
  ): Promise<SandboxedTool[]> {
    const isGeneralChat = project.projectId === GENERAL_WORKSPACE_PROJECT_ID;

    const baseTools = isGeneralChat
      ? []
      : (typeof this.baseToolsOption === 'function'
          ? await this.baseToolsOption({ project, agent, model, allowedTiers })
          : [...(this.baseToolsOption ?? [])]
        ).map((tool) => this.wrapHeavyToolIfNeeded(tool));

    const generalTools =
      typeof this.generalToolsOption === 'function'
        ? await this.generalToolsOption({ project, agent, model, allowedTiers })
        : [...(this.generalToolsOption ?? [])];

    const collabTools = isGeneralChat
      ? []
      : createCollaborationTools(this.orchestrator, {
          projectId: project.projectId,
          agentId: agent.agentId
        });

    let includeKbTools = false;
    const session = this.getOrCreateSession(agent.agentId);
    if (this.knowledge) {
      if (this.knowledge.buildCatalogMap) {
        try {
          const catalogMap = await this.knowledge.buildCatalogMap(project.projectId, allowedTiers);
          includeKbTools = catalogMap.trim().length > 0;
        } catch {
          includeKbTools = false;
        }
      } else {
        includeKbTools = true;
      }
    }

    await this.refreshKnownDocClearances(project.projectId, session);
    const trackingKnowledge = this.knowledge
      ? this.createClearanceTrackingKnowledgeView(this.knowledge, session, allowedTiers)
      : undefined;

    const kbTools =
      trackingKnowledge && includeKbTools
        ? createKnowledgeTools(trackingKnowledge, {
            projectId: project.projectId,
            allowedTiers
          })
        : [];

    const effectiveWorkspaceRoot =
      agent.isolationMode === 'git_worktree' && agent.worktreePath
        ? agent.worktreePath
        : project.workspaceRoot;
    const includeRecallTool =
      !isGeneralChat ||
      session.messages.length >= 6 ||
      session.projectionCache.hasAny(agent.agentId);
    const recallTools: SandboxedTool[] = includeRecallTool
      ? [
          createRecallSessionHistoryTool({
            getMessages: () =>
              sanitizeMessagesForModelClearance({
                messages: session.messages,
                allowedTiers,
                activeModelId: model.id,
                docClearances: session.observedDocClearance,
                lineageClearances: session.observedLineageClearance
              }).messages,
            isArtifactBlocked: (artifactId) =>
              sanitizeMessagesForModelClearance({
                messages: session.messages,
                allowedTiers,
                activeModelId: model.id,
                docClearances: session.observedDocClearance,
                lineageClearances: session.observedLineageClearance
              }).blockedArtifactIds.get(artifactId),
            getArtifactDirs: () => {
              const dirs: string[] = [path.join(effectiveWorkspaceRoot, '.trace', 'artifacts')];
              if (this.kernelOptions?.artifactDir) {
                dirs.unshift(this.kernelOptions.artifactDir);
              }
              return dirs;
            }
          })
        ]
      : [];

    const peerTools = createPeerTools(this.orchestrator, this, {
      projectId: project.projectId,
      agentId: agent.agentId,
      displayName: agent.displayName
    });

    const swarmTools =
      this.swarmEngine?.buildSwarmToolsForAgent(project.projectId, agent.agentId, {
        isSwarmMode: Boolean(swarmContext?.swarmMode),
        ...(swarmContext?.initialGoal ? { initialGoal: swarmContext.initialGoal } : {})
      }) ?? [];

    const planTools = createPlanTools(
      async (plan, ctx) => {
        const normalizedPlan: AgentPlanSnapshot = {
          ...plan,
          agentId: agent.agentId,
          updatedAt: this.nowFn()
        };
        try {
          this.orchestrator.store.upsertAgentPlan(project.projectId, normalizedPlan);
          const planEv = this.orchestrator.recordEvent({
            projectId: project.projectId,
            agentId: agent.agentId,
            runId: ctx.runId,
            timestamp: normalizedPlan.updatedAt,
            payload: {
              type: 'plan.updated',
              plan: normalizedPlan
            }
          });
          await this.trace.appendEvent(planEv).catch(() => {});
        } catch {
          // Best-effort plan persistence & broadcast
        }
      },
      { now: this.nowFn }
    );

    const skillsManager = this.skillsManager;
    const memoryTools: SandboxedTool[] = skillsManager
      ? createMemoryTools(async (input) => {
          const effectiveScope =
            input.scope === 'project' && project.projectId === GENERAL_WORKSPACE_PROJECT_ID
              ? 'global'
              : input.scope;
          const formattedRule = input.category
            ? `[${input.category.trim()}] ${input.rule}`
            : input.rule;
          const updated = await skillsManager.updateMemory({
            scope: effectiveScope,
            ...(effectiveScope === 'project' ? { projectId: project.projectId } : {}),
            appendRule: formattedRule
          });
          return {
            ok: true,
            filePath: updated.filePath
          };
        })
      : [];

    const browserTools: SandboxedTool[] = this.browserDriver
      ? createBrowserTools(this.browserDriver)
      : [];

    const extraTools = this.getExtraTools?.() ?? [];
    const mergedCoreAndLayer2 = mergeSandboxedTools([...baseTools, ...generalTools], [
      ...peerTools,
      ...collabTools,
      ...kbTools,
      ...recallTools,
      ...swarmTools,
      ...planTools,
      ...memoryTools,
      ...browserTools
    ]);
    if (extraTools.length === 0) {
      return mergedCoreAndLayer2;
    }

    const existingNames = new Set(mergedCoreAndLayer2.map((tool) => tool.definition.name));
    const uniqueExtras: SandboxedTool[] = [];
    for (const tool of extraTools) {
      if (!existingNames.has(tool.definition.name)) {
        existingNames.add(tool.definition.name);
        uniqueExtras.push(tool);
      }
    }
    return [...mergedCoreAndLayer2, ...uniqueExtras];
  }

  private wrapHeavyToolIfNeeded(tool: SandboxedTool): SandboxedTool {
    if (tool.definition.name !== 'run_shell') {
      return tool;
    }
    return {
      definition: tool.definition,
      execute: (args, ctx) =>
        this.resourceGovernor.withHeavySlot(() => tool.execute(args, ctx), ctx.signal)
    };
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
        approvalHandler: ctx.approvalHandler,
        ...(ctx.userChoiceHandler !== undefined ? { userChoiceHandler: ctx.userChoiceHandler } : {})
      }
    );
  }

  private recordObservedDocClearance(
    session: AgentSessionState,
    docId: string,
    lineageId: string,
    tier: AccessClearanceTier
  ): void {
    const prevDoc = session.observedDocClearance.get(docId);
    if (!prevDoc || CLEARANCE_RANK[tier] > CLEARANCE_RANK[prevDoc]) {
      session.observedDocClearance.set(docId, tier);
    }
    const prevLin = session.observedLineageClearance.get(lineageId);
    if (!prevLin || CLEARANCE_RANK[tier] > CLEARANCE_RANK[prevLin]) {
      session.observedLineageClearance.set(lineageId, tier);
    }
  }

  private async refreshKnownDocClearances(
    projectId: string,
    session: AgentSessionState
  ): Promise<void> {
    if (!this.knowledge?.listCollections || !this.knowledge?.listDocuments) {
      return;
    }
    try {
      const collections = await this.knowledge.listCollections({ projectId });
      for (const col of collections) {
        const docs = await this.knowledge.listDocuments(col.collectionId);
        for (const doc of docs) {
          this.recordObservedDocClearance(session, doc.docId, doc.lineageId, doc.accessTier);
        }
      }
    } catch {
      // Best-effort KB catalog scan for clearance enforcement
    }
  }

  private createClearanceTrackingKnowledgeView(
    inner: TemporalKnowledgeEngine,
    session: AgentSessionState,
    allowedTiers: readonly AccessClearanceTier[]
  ): TemporalKnowledgeEngine {
    const highestSessionTier: AccessClearanceTier =
      maxClearanceRank(allowedTiers) >= CLEARANCE_RANK.confidential
        ? 'confidential'
        : maxClearanceRank(allowedTiers) >= CLEARANCE_RANK.internal
          ? 'internal'
          : 'public';

    return {
      search: async (queryParams) => {
        const hits = await inner.search(queryParams);
        for (const hit of hits) {
          const docId = hit.citation.docId;
          const lineageId = hit.citation.lineageId;
          if (!session.observedDocClearance.has(docId)) {
            let resolvedTier: AccessClearanceTier | undefined;
            try {
              const lineageDocs = await inner.getLineageHistory(
                lineageId,
                [...queryParams.allowedTiers],
                queryParams.projectId
              );
              resolvedTier = lineageDocs.find((d) => d.docId === docId)?.accessTier;
            } catch {
              resolvedTier = undefined;
            }
            this.recordObservedDocClearance(
              session,
              docId,
              lineageId,
              resolvedTier ?? highestSessionTier
            );
          }
        }
        return hits;
      },
      getLineageHistory: async (lineageId, tiers, projId) => {
        const docs = await inner.getLineageHistory(lineageId, tiers, projId);
        for (const doc of docs) {
          this.recordObservedDocClearance(session, doc.docId, doc.lineageId, doc.accessTier);
        }
        return docs;
      },
      ...(inner.readSection
        ? {
            readSection: async (docId, sectionId, opts) => {
              const sec = await inner.readSection!(docId, sectionId, opts);
              if (sec && !session.observedDocClearance.has(sec.docId)) {
                this.recordObservedDocClearance(
                  session,
                  sec.docId,
                  sec.lineageId,
                  highestSessionTier
                );
              }
              return sec;
            }
          }
        : {}),
      ...(inner.buildCatalogMap
        ? { buildCatalogMap: inner.buildCatalogMap.bind(inner) }
        : {}),
      ...(inner.compareVersions
        ? { compareVersions: inner.compareVersions.bind(inner) }
        : {}),
      ...(inner.listCollections
        ? { listCollections: inner.listCollections.bind(inner) }
        : {}),
      ...(inner.listDocuments
        ? { listDocuments: inner.listDocuments.bind(inner) }
        : {}),
      ...(inner.deleteDocument
        ? { deleteDocument: inner.deleteDocument.bind(inner) }
        : {}),
      ...(inner.deleteCollection
        ? { deleteCollection: inner.deleteCollection.bind(inner) }
        : {})
    };
  }
}
