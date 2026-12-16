import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import {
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
  type AnchoredStateCard,
  type BridgeStatusSummary,
  type CanonicalMessage,
  type ContentBlock,
  type EventEnvelope,
  type ExecutionPermissionPolicy,
  type ExplicitReasoningEffort,
  type FileLeaseCoordinator,
  type GeneralUserPreferences,
  type InboxMessageDrainer,
  type ModelProfile,
  type ModelProviderAdapter,
  type PostToolVerificationHook,
  type ProjectWorkspace,
  type ReasoningEffortLevel,
  type SandboxedTool,
  type SessionAbortRpcParams,
  type SessionAbortRpcResult,
  type SessionAnswerChoiceRpcParams,
  type SessionAnswerChoiceRpcResult,
  type SessionApproveToolRpcParams,
  type SessionApproveToolRpcResult,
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
  type UserChoiceAnswer,
  type UserChoiceRequest
} from '@fugue/protocol';
import { createCollaborationTools } from './collab-tools.js';
import { InMemoryFileLeaseCoordinator } from './file-lease.js';
import {
  createPeerTools,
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
import type {
  SwarmEngine,
  SwarmRunCompletionInfo,
  SwarmSessionHostBridge
} from './swarm-engine.js';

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
  fallbackModelId?: string | null;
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

interface LaunchRunParams extends SessionSendRpcParams {
  userMessageSource?: 'user' | 'wakeup';
}

interface RunContext {
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  session: AgentSessionState;
  runId: string;
  controller: AbortController;
  params: SessionSendRpcParams;
  userMessageSource: 'user' | 'wakeup';
  userMessageRecorded: boolean;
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
  readonly projectionCache: SessionProjectionCache;
  pendingSwarmWakeup?: boolean;
  pendingSteeringFollowup?: boolean;
  pendingSteeringOptions?: PendingSteeringOptions;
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

interface PendingChoiceEntry {
  readonly key: string;
  readonly request: UserChoiceRequest;
  readonly promise: Promise<UserChoiceAnswer>;
  readonly resolve: (answer: UserChoiceAnswer) => void;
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
  'opencode/default'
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
  if (trimmed && !GENERIC_BRIDGE_MODEL_ALIASES.has(trimmed.toLowerCase())) {
    return trimmed;
  }
  const fallback = configuredModel?.trim();
  if (fallback && !GENERIC_BRIDGE_MODEL_ALIASES.has(fallback.toLowerCase())) {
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
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly pendingChoices = new Map<string, PendingChoiceEntry>();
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

    for (const entry of this.pendingChoices.values()) {
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
      }
    }
    this.pendingChoices.clear();
  }

  attachSwarmEngine(engine: SwarmEngine): void {
    this.swarmEngine = engine;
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
    if (agentIds.length === 0) {
      return false;
    }
    const idSet = new Set(agentIds);
    for (const entry of this.pendingApprovals.values()) {
      if (!entry.settled && idSet.has(entry.request.agentId)) {
        return true;
      }
    }
    for (const entry of this.pendingChoices.values()) {
      if (!entry.settled && idSet.has(entry.request.agentId)) {
        return true;
      }
    }
    return false;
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

      if (binaryOrEndpoint !== undefined) status.binaryOrEndpoint = binaryOrEndpoint;
      if (model !== undefined) status.model = model;
      if (reasoningEffort !== undefined) status.reasoningEffort = reasoningEffort;
      if (fallbackModelId !== undefined) status.fallbackModelId = fallbackModelId;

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

    for (const [key, entry] of this.pendingChoices.entries()) {
      if (entry.request.agentId !== trimmed) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
      }
      this.pendingChoices.delete(key);
    }

    this.swarmEngine?.cleanupAgent(trimmed);

    if (activeRun) {
      await activeRun.promise.catch(() => {});
    }

    session?.sessionAllowRules.clear();
    this.sessions.delete(trimmed);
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

  listPendingChoices(filter?: { projectId?: string; agentId?: string }): UserChoiceRequest[] {
    const out: UserChoiceRequest[] = [];
    for (const entry of this.pendingChoices.values()) {
      if (entry.settled) {
        continue;
      }
      if (filter?.projectId !== undefined && entry.request.projectId !== filter.projectId) {
        continue;
      }
      if (filter?.agentId !== undefined && entry.request.agentId !== filter.agentId) {
        continue;
      }
      out.push({
        ...entry.request,
        options: entry.request.options.map((opt) => ({ ...opt }))
      });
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
    for (const entry of this.pendingChoices.values()) {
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

  getActivePeerDepth(agentId: string): number {
    return this.activePeerDepthByAgent.get(agentId) ?? 0;
  }

  /**
   * Rewinds an agent's session strictly before `messageId` (which must reference a `user`
   * message), aborting any active run, truncating persisted & in-memory messages, clearing
   * stale post-rewind compaction/anchor state, and emitting `session.rewound`.
   */
  async rewindToMessage(
    params: SessionRewindToMessageRpcParams
  ): Promise<SessionRewindToMessageRpcResult> {
    const targetAgentId = params.agentId.trim();
    const targetMessageId = params.messageId.trim();
    if (!targetAgentId || !targetMessageId) {
      throw new OrchestratorValidationError('rewindToMessage requires non-empty agentId and messageId.');
    }

    const agent = this.orchestrator.store.getAgent(targetAgentId);
    if (!agent) {
      throw new OrchestratorNotFoundError(`Agent not found: ${targetAgentId}`);
    }
    if (params.projectId !== undefined && params.projectId !== agent.projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${targetAgentId}" belongs to project "${agent.projectId}", not "${params.projectId}".`
      );
    }
    const project = this.orchestrator.store.getProject(agent.projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${agent.projectId}`);
    }

    // 1. Abort any active run cleanly and drop queued follow-ups before truncating
    const session = this.getOrCreateSession(agent.agentId);
    session.inbox.length = 0;
    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
    if (session.activeRun) {
      await this.abortAgent({ projectId: agent.projectId, agentId: agent.agentId });
      await this.waitForAgentIdle(agent.agentId);
    }

    // 2. Locate targetMessageId in canonical SQLite session_messages (or rolled-back tail event_log)
    const stored = this.orchestrator.store.listAgentMessagesWithMeta(agent.agentId);
    const targetIdx = stored.findIndex((entry) => entry.message.id === targetMessageId);
    let rewoundText: string;
    let removedCount: number;
    let remainingCanonical: CanonicalMessage[];

    if (targetIdx >= 0) {
      const targetEntry = stored[targetIdx]!;
      if (targetEntry.message.role !== 'user') {
        throw new OrchestratorValidationError(
          `Message "${targetMessageId}" is not a user message (role="${targetEntry.message.role}"); rewind requires a user message.`
        );
      }
      rewoundText = targetEntry.message.blocks
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      remainingCanonical = stored.slice(0, targetIdx).map((e) => e.message);
      removedCount = stored.length - targetIdx;
    } else {
      // Fallback: user message from a failed/aborted latest run rolled back out of session_messages
      const events = this.orchestrator.store.listAgentEvents(agent.projectId, agent.agentId, {
        excludeDeltas: true
      });
      let matchedUserText: string | undefined;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i];
        if (ev?.payload.type === 'message.user' && ev.payload.messageId === targetMessageId) {
          matchedUserText = ev.payload.text;
          break;
        }
      }
      if (matchedUserText === undefined) {
        throw new OrchestratorNotFoundError(
          `Message "${targetMessageId}" not found for agent "${targetAgentId}".`
        );
      }
      rewoundText = matchedUserText;
      remainingCanonical = stored.map((e) => e.message);
      removedCount = 1;
    }

    // 3. Persist truncated canonical ledger & reset in-memory runtime/compaction caches
    this.orchestrator.store.replaceAgentMessages({
      projectId: agent.projectId,
      agentId: agent.agentId,
      messages: remainingCanonical
    });
    session.messages = cloneCanonicalMessages(remainingCanonical);
    session.inbox.length = 0;
    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
    session.projectionCache.clearSession(agent.agentId);

    const anchorExt = this.anchors as Tier0AnchorStore & {
      clearGoalAnchor?(projectId: string, sessionId: string): Promise<void>;
      clearStateCard?(projectId: string, sessionId: string): Promise<void>;
      getGoalAnchorPath?(projectId: string, sessionId: string): string;
      getStateCardPath?(projectId: string, sessionId: string): string;
    };
    if (anchorExt.clearStateCard) {
      await anchorExt.clearStateCard(agent.projectId, agent.agentId).catch(() => {});
    } else if (anchorExt.getStateCardPath) {
      await rm(anchorExt.getStateCardPath(agent.projectId, agent.agentId), { force: true }).catch(
        () => {}
      );
    }
    if (remainingCanonical.length === 0) {
      if (anchorExt.clearGoalAnchor) {
        await anchorExt.clearGoalAnchor(agent.projectId, agent.agentId).catch(() => {});
      } else if (anchorExt.getGoalAnchorPath) {
        await rm(anchorExt.getGoalAnchorPath(agent.projectId, agent.agentId), {
          force: true
        }).catch(() => {});
      }
    }

    await this.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING');

    const rewindEvent = this.orchestrator.recordEvent({
      projectId: agent.projectId,
      agentId: agent.agentId,
      runId: `rewind_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      timestamp: this.nowFn(),
      payload: {
        type: 'session.rewound',
        targetMessageId,
        removedCount,
        remainingCount: remainingCanonical.length
      }
    });
    await this.trace.appendEvent(rewindEvent).catch(() => {});

    const refreshedHistory = this.orchestrator.getAgentHistory(agent.projectId, agent.agentId);
    return {
      agentId: agent.agentId,
      projectId: agent.projectId,
      removedCount,
      rewoundText,
      remainingMessages: refreshedHistory.messages
    };
  }

  /**
   * Clones an existing agent into a new sibling agent in the same project, deep-cloning
   * canonical `session_messages` up to and including `upToMessageId` (or full history when omitted).
   */
  async forkAgent(params: AgentForkRpcParams): Promise<AgentInstanceSummary> {
    const sourceAgentId = params.agentId.trim();
    if (!sourceAgentId) {
      throw new OrchestratorValidationError('agent.fork requires a non-empty agentId.');
    }
    const source = this.orchestrator.store.getAgent(sourceAgentId);
    if (!source) {
      throw new OrchestratorNotFoundError(`Agent not found: ${sourceAgentId}`);
    }

    const stored = this.orchestrator.store.listAgentMessagesWithMeta(source.agentId);
    let sliceEnd = stored.length;
    const rawUpTo = params.upToMessageId?.trim();

    if (rawUpTo && rawUpTo.length > 0) {
      let matchedIdx = stored.findIndex((entry) => entry.message.id === rawUpTo);

      // Also resolve live-streamed UI IDs (`stream-<agentId>-<runId>-<turn|tools|thinking>`)
      if (matchedIdx < 0 && rawUpTo.startsWith(`stream-${source.agentId}-`)) {
        const remainder = rawUpTo.slice(`stream-${source.agentId}-`.length);
        const lastDash = remainder.lastIndexOf('-');
        if (lastDash > 0) {
          const parsedRunId = remainder.slice(0, lastDash);
          const parsedTail = remainder.slice(lastDash + 1);
          const runIndices: number[] = [];
          for (let i = 0; i < stored.length; i += 1) {
            const entry = stored[i];
            if (!entry) continue;
            const entryRunId =
              entry.runId ??
              (/^(.+?)_msg_(?:user|assistant|tool)_/.exec(entry.message.id)?.[1] ?? undefined);
            if (entryRunId === parsedRunId) {
              runIndices.push(i);
            }
          }
          if (runIndices.length > 0) {
            if (/^\d+$/.test(parsedTail)) {
              const targetTurn = Number.parseInt(parsedTail, 10);
              const exactTurnIdx = [...runIndices]
                .reverse()
                .find((idx) => {
                  const m = stored[idx]?.message;
                  return m?.role === 'assistant' && m.turnIndex === targetTurn;
                });
              if (exactTurnIdx !== undefined) {
                matchedIdx = exactTurnIdx;
              } else {
                const assistantIndices = runIndices.filter(
                  (idx) => stored[idx]?.message.role === 'assistant'
                );
                matchedIdx =
                  assistantIndices[targetTurn - 1] ??
                  assistantIndices[assistantIndices.length - 1] ??
                  runIndices[runIndices.length - 1]!;
              }
            } else {
              matchedIdx = runIndices[runIndices.length - 1]!;
            }
          }
        }
      }

      if (matchedIdx < 0) {
        throw new OrchestratorNotFoundError(
          `Message "${rawUpTo}" not found for agent "${sourceAgentId}".`
        );
      }

      sliceEnd = matchedIdx + 1;

      // Preserve tool_call -> tool_result pairing if forking right on a tool-calling assistant turn
      const boundaryMsg = stored[matchedIdx]?.message;
      if (boundaryMsg?.role === 'assistant') {
        const callIds = new Set<string>();
        for (const b of boundaryMsg.blocks) {
          if (b.type === 'tool_call') {
            callIds.add(b.callId);
          }
        }
        while (callIds.size > 0 && sliceEnd < stored.length) {
          const nextMsg = stored[sliceEnd]?.message;
          if (!nextMsg || nextMsg.role !== 'tool') {
            break;
          }
          const matchesBoundary = nextMsg.blocks.some(
            (b) => b.type === 'tool_result' && callIds.has(b.callId)
          );
          if (!matchesBoundary) {
            break;
          }
          sliceEnd += 1;
        }
      }
    }

    const customName = params.displayName?.trim();
    const cleanedBase = source.displayName
      .replace(/\s*\((?:分支|Fork)\)\s*$/u, '')
      .trim() || source.displayName;
    const defaultSuffix = /[\u4e00-\u9fff]/.test(cleanedBase) ? '(分支)' : '(Fork)';
    const displayName =
      customName && customName.length > 0 ? customName : `${cleanedBase} ${defaultSuffix}`;

    const forked = await this.orchestrator.createAgent({
      projectId: source.projectId,
      displayName,
      engineType: source.engineType,
      modelId: source.modelId,
      isolationMode: 'shared_tree',
      ...(source.baseBranch !== undefined ? { baseBranch: source.baseBranch } : {}),
      ...(source.reasoningEffort !== undefined ? { reasoningEffort: source.reasoningEffort } : {}),
      ...(source.permissionMode !== undefined ? { permissionMode: source.permissionMode } : {})
    });

    const forkTag = randomUUID().replace(/-/g, '').slice(0, 10);
    const clonedMessages: CanonicalMessage[] = stored.slice(0, sliceEnd).map((entry, idx) => ({
      ...structuredClone(entry.message),
      id: `fork_${forkTag}_${idx}_${entry.message.role}`
    }));

    if (clonedMessages.length > 0) {
      this.orchestrator.store.replaceAgentMessages({
        projectId: forked.projectId,
        agentId: forked.agentId,
        messages: clonedMessages,
        runId: `fork_${forkTag}`,
        modelId: forked.modelId
      });
    }

    return forked;
  }

  /**
   * Delivers a peer-to-peer message from one agent to another (waking idle peers or
   * queuing into active peers) and optionally waits for the target's resulting assistant reply.
   */
  async sendPeerMessage(params: PeerMessageDeliveryParams): Promise<PeerMessageDeliveryResult> {
    const targetAgent = this.orchestrator.store.getAgent(params.targetAgentId);
    if (!targetAgent) {
      throw new OrchestratorNotFoundError(`Target peer agent not found: ${params.targetAgentId}`);
    }

    const formattedPrompt = `[来自协作 Agent「${params.senderName}」(${params.senderAgentId}) 的消息]\n\n${params.message}`;
    const peerMsgId = `peer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const prevDepth = this.activePeerDepthByAgent.get(targetAgent.agentId);
    const restoreDepth = (): void => {
      if (prevDepth === undefined) {
        this.activePeerDepthByAgent.delete(targetAgent.agentId);
      } else {
        this.activePeerDepthByAgent.set(targetAgent.agentId, prevDepth);
      }
    };
    this.activePeerDepthByAgent.set(targetAgent.agentId, params.nextDepth);

    let lastFinishStatus: 'completed' | 'aborted' | 'failed' = 'completed';
    let lastFinishError: string | undefined;
    let deferredDepthCleanup = false;
    const unsubscribe = params.waitForReply
      ? this.orchestrator.onEvent((env) => {
          if (env.agentId !== targetAgent.agentId || env.projectId !== targetAgent.projectId) {
            return;
          }
          if (env.payload.type === 'run.finished') {
            lastFinishStatus = env.payload.status;
            lastFinishError = env.payload.error;
          }
        })
      : undefined;

    try {
      const sendRes = await this.sendPrompt({
        projectId: targetAgent.projectId,
        agentId: targetAgent.agentId,
        prompt: formattedPrompt,
        clientMessageId: peerMsgId
      });

      if (!params.waitForReply) {
        deferredDepthCleanup = true;
        void this.waitForAgentIdle(targetAgent.agentId).finally(restoreDepth);
        return {
          delivered: true,
          async: true,
          targetAgentId: targetAgent.agentId,
          targetName: targetAgent.displayName,
          runId: sendRes.runId,
          ...(sendRes.queued ? { queued: true } : {})
        };
      }

      const waitStatus = await this.waitForTargetPeerIdle(
        targetAgent.agentId,
        params.timeoutMs,
        params.signal
      );

      // Extract assistant text produced after peerMsgId
      const targetMessages = this.getAgentMessages(targetAgent.agentId);
      let startIdx = targetMessages.findIndex((m) => m.id === peerMsgId);
      if (startIdx < 0) {
        for (let i = targetMessages.length - 1; i >= 0; i -= 1) {
          const msg = targetMessages[i];
          if (
            msg?.role === 'user' &&
            msg.blocks.some((b) => b.type === 'text' && b.text.includes(params.message))
          ) {
            startIdx = i;
            break;
          }
        }
      }

      const replyParts: string[] = [];
      if (startIdx >= 0) {
        for (let i = startIdx + 1; i < targetMessages.length; i += 1) {
          const msg = targetMessages[i];
          if (msg?.role !== 'assistant') {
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

      const status: PeerMessageDeliveryResult['status'] =
        waitStatus === 'timeout'
          ? 'timeout'
          : waitStatus === 'aborted'
            ? 'aborted'
            : lastFinishStatus;

      return {
        delivered: true,
        targetAgentId: targetAgent.agentId,
        targetName: targetAgent.displayName,
        runId: sendRes.runId,
        reply,
        status
      };
    } finally {
      unsubscribe?.();
      if (!deferredDepthCleanup) {
        restoreDepth();
      }
    }
  }

  private async waitForTargetPeerIdle(
    agentId: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<'idle' | 'timeout' | 'aborted'> {
    if (signal?.aborted) {
      return 'aborted';
    }
    const session = this.sessions.get(agentId);
    if (!session || (!session.activeRun && !session.pendingSteeringFollowup)) {
      return 'idle';
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const deadlinePromise = new Promise<'timeout' | 'aborted'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
      if (signal) {
        onAbort = () => resolve('aborted');
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    const idlePromise = (async (): Promise<'idle'> => {
      while (session.activeRun || session.pendingSteeringFollowup) {
        const active = session.activeRun;
        if (active) {
          await active.promise.catch(() => {});
        } else {
          await new Promise((r) => setTimeout(r, 10));
        }
      }
      return 'idle';
    })();

    try {
      return await Promise.race([idlePromise, deadlinePromise]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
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
    if (!prompt) {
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
        blocks: [{ type: 'text', text: prompt }],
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
          source: 'user'
        }
      });
      await this.trace.appendEvent(userEvent).catch(() => {});

      return {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: activeRunId,
        accepted: true,
        queued: true
      };
    }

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

    // Strictly read-only snapshot of parent conversation (never mutates session or event_log).
    const existingSession = this.sessions.get(agent.agentId);
    const parentMessages = existingSession
      ? existingSession.messages
      : this.orchestrator.store.listAgentMessages(agent.agentId);
    const recentParentTurns = parentMessages.slice(-8);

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
      ...(params.feedback !== undefined ? { feedback: params.feedback } : {}),
      ...(params.rememberForSession ? { rememberForSession: true } : {})
    };
    entry.resolve(decision);

    return {
      ok: true,
      callId: params.callId,
      approved: params.approved
    };
  }

  async answerUserChoice(
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    this.assertAgentInProject(params.projectId, params.agentId);
    const key = makeApprovalKey(params.projectId, params.agentId, params.runId, params.callId);
    const entry = this.pendingChoices.get(key);
    if (!entry || entry.settled) {
      return {
        ok: false,
        callId: params.callId,
        ...(params.cancelled ? { cancelled: true } : {})
      };
    }

    entry.settled = true;
    entry.cleanupAbort?.();
    this.pendingChoices.delete(key);

    await this.orchestrator.updateAgentLifecycleState(params.agentId, 'WORKING');

    const answer: UserChoiceAnswer = {
      selectedOptionIds: [...params.selectedOptionIds],
      ...(params.customText !== undefined ? { customText: params.customText } : {}),
      ...(params.cancelled !== undefined ? { cancelled: params.cancelled } : {})
    };
    entry.resolve(answer);

    return {
      ok: true,
      callId: params.callId,
      ...(params.cancelled ? { cancelled: true } : {})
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
    const releaseRunTrack = this.resourceGovernor.trackRunStart();

    const promise = this.executeRun(project, agent, session, runId, controller, params).finally(
      () => {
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
    params: LaunchRunParams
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

      context = {
        project,
        agent,
        session,
        runId,
        controller,
        params,
        userMessageSource: params.userMessageSource ?? 'user',
        userMessageRecorded: false,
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
          if (!controller.signal.aborted && !context?.userMessageRecorded) {
            const turn =
              session.messages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
            const userMsgId =
              params.clientMessageId?.trim() || `${runId}_msg_user_${turn}`;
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
                source: params.userMessageSource ?? 'user'
              }
            });
            await this.trace.appendEvent(userEvent).catch(() => {});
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
    const approvalHandler = this.createApprovalHandler(controller.signal);
    const userChoiceHandler = this.createUserChoiceHandler(controller.signal);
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
    const swarmAddendum = this.swarmEngine?.getSwarmSystemPromptAddendum(
      project.projectId,
      agent.agentId,
      context.swarmMode
    );
    const systemPromptOverride = swarmAddendum
      ? `${this.kernelOptions?.baseSystemPrompt ?? (runMode === 'general_chat' ? GENERAL_CHAT_SYSTEM_PROMPT : DEFAULT_SYSTEM_PROMPT)}\n\n${swarmAddendum}`
      : undefined;

    const runInput: AgentRunInput = {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      sessionId: agent.agentId,
      workspaceRoot: effectiveWorkspaceRoot,
      mode: runMode,
      model,
      userPrompt: params.prompt,
      userMessageSource: context.userMessageSource,
      ...(systemPromptOverride !== undefined ? { systemPrompt: systemPromptOverride } : {}),
      ...(customInstructions && customInstructions.length > 0 ? { customInstructions } : {}),
      ...(params.clientMessageId !== undefined ? { userMessageId: params.clientMessageId } : {}),
      initialSeq: this.orchestrator.getLatestEventSeq(project.projectId),
      fileHashTracker: session.fileHashTracker,
      fileLease: this.fileLease,
      drainInboxMessages,
      onMessagesUpdated: (updatedMessages) => {
        const cloned = cloneCanonicalMessages(updatedMessages);
        session.messages = cloned;
        try {
          this.orchestrator.store.replaceAgentMessages({
            projectId: project.projectId,
            agentId: agent.agentId,
            messages: cloned,
            runId,
            modelId: model.id
          });
        } catch {
          // Best-effort persistence if agent/project was concurrently deleted.
        }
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
        } else if (env.payload.type === 'tool.approval_required') {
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
        } else if (env.payload.type === 'tool.approval_resolved') {
          emittedApprovalResolutions.add(env.payload.callId);
        } else if (env.payload.type === 'interaction.choice_requested') {
          this.ensurePendingChoiceEntry(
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
      await this.cleanupPendingApprovalsForRun(
        project.projectId,
        agent.agentId,
        runId,
        groupId,
        emittedApprovalResolutions
      );
      await this.cleanupPendingChoicesForRun(
        project.projectId,
        agent.agentId,
        runId,
        groupId,
        emittedChoiceResolutions
      );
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
    let assistantThinking = '';
    let assistantText = '';
    let retry: { native: NativeRun; failure: BridgeFailure } | undefined;
    const baseTurn = session.messages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
    const userMessageId = params.clientMessageId?.trim() || `${runId}_msg_user_${baseTurn}`;
    const userMessage: CanonicalMessage = {
      id: userMessageId,
      role: 'user',
      turnIndex: baseTurn,
      blocks: [{ type: 'text', text: params.prompt }],
      createdAt: this.nowFn()
    };

    const ensureUserMessageRecorded = async (): Promise<void> => {
      if (context.userMessageRecorded) {
        return;
      }
      context.userMessageRecorded = true;
      await record({
        type: 'message.user',
        messageId: userMessage.id,
        turn: baseTurn,
        text: params.prompt,
        source: context.userMessageSource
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
      if (hydratedMessages.length === 0) {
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
      session = {
        messages: cloneCanonicalMessages(hydratedMessages),
        fileHashTracker: new Map<string, string>(),
        inbox: [],
        sessionAllowRules: new Set<string>(),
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

    const kbTools =
      this.knowledge && includeKbTools
        ? createKnowledgeTools(this.knowledge, {
            projectId: project.projectId,
            allowedTiers
          })
        : [];

    const session = this.getOrCreateSession(agent.agentId);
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
            getMessages: () => session.messages,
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

    const extraTools = this.getExtraTools?.() ?? [];
    const mergedCoreAndLayer2 = mergeSandboxedTools([...baseTools, ...generalTools], [
      ...peerTools,
      ...collabTools,
      ...kbTools,
      ...recallTools,
      ...swarmTools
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

  private async cleanupPendingApprovalsForRun(
    projectId: string,
    agentId: string,
    runId: string,
    groupId?: string,
    alreadyEmittedCallIds?: ReadonlySet<string>
  ): Promise<void> {
    const prefix = `${projectId}\0${agentId}\0${runId}\0`;
    for (const [key, entry] of this.pendingApprovals.entries()) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        const feedback = 'Run ended before tool approval completed.';
        entry.resolve({ approved: false, feedback });
        if (!alreadyEmittedCallIds?.has(entry.request.callId)) {
          try {
            const resolvedEvent = this.orchestrator.recordEvent({
              projectId,
              agentId,
              runId,
              ...(groupId !== undefined ? { groupId } : {}),
              timestamp: this.nowFn(),
              payload: {
                type: 'tool.approval_resolved',
                callId: entry.request.callId,
                toolName: entry.request.toolName,
                approved: false,
                feedback
              }
            });
            await this.trace.appendEvent(resolvedEvent).catch(() => {});
          } catch {
            // Best-effort broadcast if project/agent was concurrently deleted.
          }
        }
      }
      this.pendingApprovals.delete(key);
    }
  }

  private ensurePendingChoiceEntry(
    req: UserChoiceRequest,
    runSignal: AbortSignal
  ): PendingChoiceEntry {
    const key = makeApprovalKey(req.projectId, req.agentId, req.runId, req.callId);
    const existing = this.pendingChoices.get(key);
    if (existing) {
      return existing;
    }

    let resolveFn!: (answer: UserChoiceAnswer) => void;
    const promise = new Promise<UserChoiceAnswer>((resolve) => {
      resolveFn = resolve;
    });

    const entry: PendingChoiceEntry = {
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
      this.pendingChoices.delete(key);
      entry.resolve({ selectedOptionIds: [], cancelled: true });
    };

    if (runSignal.aborted) {
      onAbort();
      return entry;
    }

    runSignal.addEventListener('abort', onAbort, { once: true });
    entry.cleanupAbort = () => {
      runSignal.removeEventListener('abort', onAbort);
    };

    this.pendingChoices.set(key, entry);
    return entry;
  }

  private createUserChoiceHandler(runSignal: AbortSignal): UserChoiceHandler {
    return async (req: UserChoiceRequest): Promise<UserChoiceAnswer> => {
      const entry = this.ensurePendingChoiceEntry(req, runSignal);
      if (!entry.settled) {
        await this.orchestrator.updateAgentLifecycleState(req.agentId, 'AWAITING_APPROVAL');
      }
      return entry.promise;
    };
  }

  private async cleanupPendingChoicesForRun(
    projectId: string,
    agentId: string,
    runId: string,
    groupId?: string,
    alreadyEmittedCallIds?: ReadonlySet<string>
  ): Promise<void> {
    const prefix = `${projectId}\0${agentId}\0${runId}\0`;
    for (const [key, entry] of this.pendingChoices.entries()) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
        if (!alreadyEmittedCallIds?.has(entry.request.callId)) {
          try {
            const resolvedEvent = this.orchestrator.recordEvent({
              projectId,
              agentId,
              runId,
              ...(groupId !== undefined ? { groupId } : {}),
              timestamp: this.nowFn(),
              payload: {
                type: 'interaction.choice_resolved',
                callId: entry.request.callId,
                selectedOptionIds: [],
                cancelled: true
              }
            });
            await this.trace.appendEvent(resolvedEvent).catch(() => {});
          } catch {
            // Best-effort broadcast if project/agent was concurrently deleted.
          }
        }
      }
      this.pendingChoices.delete(key);
    }
  }
}
