import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  AgentEventPayload,
  AnchoredStateCard,
  CanonicalMessage,
  ChatFileAttachment,
  ChatImageAttachment,
  EventEnvelope,
  ExecutionMode,
  ExecutionPermissionPolicy,
  FileLeaseCoordinator,
  InboxMessageDrainer,
  ModelProfile,
  ModelProviderAdapter,
  PostToolVerificationHook,
  ProviderStopReason,
  ReasoningEffortLevel,
  ReferencedPeerSnapshot,
  SandboxedTool,
  SystemPromptSegment,
  Tier0AnchorStore,
  TokenUsage,
  TraceRecorder
} from '@fugue/protocol';
import type { SessionProjectionCache } from '../context/projection-cache.js';
import type {
  AnchoredStateCardMerger,
  ReadFileHeaderFn,
  RehydratedFileHeader
} from '../context/state-card-merger.js';
import type { DoomLoopDetectorOptions } from '../doom-loop.js';
import type { DynamicTokenEstimator } from '../token-estimator.js';
import type { ApprovalHandler, UserChoiceHandler } from '../tool-scheduler.js';

export const DEFAULT_SYSTEM_PROMPT = [
  'You are Fugue, an autonomous, high-precision AI engineering assistant.',
  'Inspect context directly, execute with registered tools, diagnose errors from root causes before retrying, and honor workspace rules and user constraints.',
  'Use list_dir, find_files, read_file, and search_files for read-only exploration; use run_shell when builds, tests, git, or CLI execution are needed.',
  'Write mathematical notation in standard LaTeX ($...$ inline, $$...$$ display).',
  'Use web_search, web_fetch, or open_url when live information or opening a page helps; use ask_user_choice only when a genuine multi-option product decision requires user input.',
  'When swarm_* tools are available, spawn only the specialists genuinely needed on demand with clean self-contained briefs and disjoint file ownership, coordinate concisely via #seq board references, and synthesize the verified result.'
].join('\n');

export const GENERAL_CHAT_SYSTEM_PROMPT = [
  'You are Fugue, a sharp, direct, and capable AI assistant.',
  "Reply naturally in the user's language. Answer Q&A, reasoning, writing, and math directly without unnecessary tool calls; format equations in standard LaTeX ($...$ inline, $$...$$ display).",
  'Use web_search, web_fetch, or open_url whenever live facts, documentation, or opening a page are useful.',
  'Use ask_user_choice only when genuine multi-option ambiguity calls for a quick user choice.',
  'When Swarm mode is active and swarm_* tools are available, spawn only the specialists needed on demand, coordinate concisely via the shared board, and deliver a clear synthesized answer.'
].join('\n');

export const GENERAL_WORKSPACE_PROJECT_ID = '__general__';
export const MAX_OVERFLOW_HEAL_ATTEMPTS = 3;

export type EmitEventFn = <T extends AgentEventPayload>(payload: T) => Promise<EventEnvelope<T>>;

export interface RuntimeKernelDependencies {
  provider: ModelProviderAdapter;
  tools: SandboxedTool[];
  trace: TraceRecorder;
  anchors: Tier0AnchorStore;
  knowledge?: TemporalKnowledgeEngine;
  /** Optional deterministic post-tool verification hooks (e.g. typecheck/lint after edit_file). */
  verificationHooks?: PostToolVerificationHook[];
  /** Optional read-only knowledge catalog summary embedded in Tier-0 Segment 2. */
  knowledgeCatalogSummary?: string;
}

export interface AgentRunInput {
  projectId: string;
  agentId: string;
  runId: string;
  workspaceRoot: string;
  model: ModelProfile;
  userPrompt: string;
  /** Optional multimodal image attachments included on this user turn. */
  attachments?: readonly ChatImageAttachment[];
  /** Optional extracted text/code/document attachments included on this user turn. */
  fileAttachments?: readonly ChatFileAttachment[];
  /** Optional peer agents explicitly attached or mentioned on this user turn (projected into user turn wire content, never into system msg[0]). */
  referencedPeers?: readonly ReferencedPeerSnapshot[];
  /** When false, informs the model inside user-turn peer projection that peer collaboration is disabled in Settings. */
  allowPeerCollaboration?: boolean;
  groupId?: string;
  sessionId?: string;
  /** Optional explicit runtime mode: `'general_chat'` avoids workspace/engineering prompt noise and greeting goal-anchor pinning. */
  mode?: 'general_chat' | 'workspace';
  /** Optional explicit Plan -> Build execution mode (`'plan'` enforces read-only planning; `'build'` default allows mutations). */
  executionMode?: ExecutionMode;
  /** Optional caller-generated user message ID forwarded into `message.user` for deterministic UI deduplication. */
  userMessageId?: string;
  /** Optional provenance tag for `message.user` (default `'user'`). */
  userMessageSource?: 'user' | 'wakeup';
  /** Verbatim hard constraints appended to Tier-0 SessionGoalAnchor (never rewritten by summaries). */
  hardConstraints?: string[];
  /** Active subdirectory relative path for hierarchical AGENTS.md rule resolution. */
  activeSubPath?: string;
  systemPrompt?: string;
  /** Optional user-defined global instructions appended deterministically to Segment 1. */
  customInstructions?: string;
  initialMessages?: CanonicalMessage[];
  /** Optional focus directive forwarded to Tier-2 compaction (e.g. CLI --compact-focus). */
  compactFocus?: string;
  /** Optional static collaboration role topology / member charter placed in cacheable Segment 2 (`tier0_anchors`). */
  collabStaticTopology?: string;
  /** Optional volatile high-frequency CollabGroup snapshot placed strictly in non-cacheable Segment 4 (`dynamic_tail`). */
  collabGroupSnapshot?: string;
  /** Allowed KB clearance tiers used to auto-mount a deterministic Tier-0 catalog map when knowledge engine is present. */
  knowledgeAllowedTiers?: AccessClearanceTier[];
  /** Starting event sequence offset for cross-run continuity (first emitted event uses initialSeq + 1). */
  initialSeq?: number;
  /** Optional external OCC read-hash tracker shared across runs. */
  fileHashTracker?: Map<string, string>;
  /** Optional Layer-2 shared-tree write lease coordinator forwarded into ToolExecutionContext. */
  fileLease?: FileLeaseCoordinator;
  /** Optional zero-polling mailbox drainer invoked before each turn's context preparation. */
  drainInboxMessages?: InboxMessageDrainer;
  /** Optional message persistence callback invoked whenever conversation messages evolve and before run exit. */
  onMessagesUpdated?: (messages: readonly CanonicalMessage[]) => void | Promise<void>;
  temperature?: number;
  maxOutputTokens?: number;
  /** Optional explicit reasoning effort override forwarded to native provider adapters. */
  reasoningEffort?: ReasoningEffortLevel;
  /** Optional execution permission policy evaluated before invoking mutating or shell tools. */
  permissionPolicy?: ExecutionPermissionPolicy;
  /** Optional mutable session-scoped rule set updated when user approves with `rememberForSession: true`. */
  sessionAllowRules?: Set<string>;
  /** Optional persistence callback invoked whenever `rememberForSession: true` adds new session allow rules. */
  onSessionAllowRulesChanged?: (rules: readonly string[]) => void | Promise<void>;
  /** Optional per-model calibrated token estimator (prevents cross-tokenizer alpha pollution). */
  tokenEstimator?: DynamicTokenEstimator;
  /** Optional per-session window-scoped projection cache for lossless multi-model switching. */
  projectionCache?: SessionProjectionCache;
  /** Optional isolated single-engine projection cache used when `disableSharedStateCard` is true. */
  isolatedProjectionCache?: SessionProjectionCache;
  /** When true (`shareCrossEngineMemory: false`), skips loading the shared cross-engine AnchoredStateCard and GoalAnchor. */
  disableSharedStateCard?: boolean;
  /** Optional global turn floor (`max(turnIndex)` across persisted history) preventing turnIndex collisions when prior foreign turns are filtered. */
  turnIndexBase?: number;
  /** Optional hook invoked when Tier-2 projection compaction is active during this run. */
  onContextCompacted?: (coveredThroughTurn?: number) => void;
  signal?: AbortSignal;
}

export interface CompactSessionInput {
  projectId: string;
  agentId: string;
  runId: string;
  workspaceRoot: string;
  model: ModelProfile;
  messages: CanonicalMessage[];
  sessionId?: string;
  groupId?: string;
  /** Optional user focus directive from `/compact [focus]`. */
  focusInstruction?: string;
  /** Alias for `focusInstruction` matching `AgentRunInput.compactFocus`. */
  compactFocus?: string;
  activeSubPath?: string;
  systemPrompt?: string;
  /** Optional user-defined global instructions appended deterministically to Segment 1. */
  customInstructions?: string;
  /** Optional static collaboration role topology placed in cacheable Segment 2 (`tier0_anchors`). */
  collabStaticTopology?: string;
  /** Optional volatile CollabGroup snapshot placed in non-cacheable Segment 4 (`dynamic_tail`). */
  collabGroupSnapshot?: string;
  knowledgeAllowedTiers?: AccessClearanceTier[];
  previousCard?: AnchoredStateCard;
  tokenEstimator?: DynamicTokenEstimator;
  /** Optional per-session projection cache updated when manual compaction succeeds. */
  projectionCache?: SessionProjectionCache;
  /** Optional isolated single-engine projection cache used when `disableSharedStateCard` is true. */
  isolatedProjectionCache?: SessionProjectionCache;
  /** When true (`shareCrossEngineMemory: false`), skips loading/writing shared cross-engine anchors & shared projection cache. */
  disableSharedStateCard?: boolean;
  seq?: number;
  signal?: AbortSignal;
}

export interface CompactSessionResult {
  /** True when at least one message group was compacted into a refreshed AnchoredStateCard. */
  compacted: boolean;
  stateCard: AnchoredStateCard;
  retainedMessages: CanonicalMessage[];
  deltaMessages: CanonicalMessage[];
  systemSegments: SystemPromptSegment[];
  rehydratedFiles: RehydratedFileHeader[];
  beforeTokens: number;
  afterTokens: number;
  usedFallback: boolean;
  event: EventEnvelope;
}

export interface AgentRuntime {
  runTurnLoop(input: AgentRunInput): AsyncIterable<EventEnvelope>;
}

export type RunDirResolver = (
  input: Pick<AgentRunInput, 'projectId' | 'agentId' | 'runId' | 'workspaceRoot'>
) => string;

export interface RuntimeKernelOptions {
  /** Optional interactive approval handler for tools requiring user approval. */
  approvalHandler?: ApprovalHandler;
  /** Optional interactive user-choice handler for tools invoking `ToolExecutionContext.askUserChoice`. */
  userChoiceHandler?: UserChoiceHandler;
  /** Optional default execution mode (`'plan' | 'build'`, default `'build'`; overridable per run). */
  executionMode?: ExecutionMode;
  /** Optional default static collaboration role topology (placed in cacheable Segment 2; overridable per run). */
  collabStaticTopology?: string;
  /** Optional default execution permission policy (overridable per run via `AgentRunInput.permissionPolicy`). */
  permissionPolicy?: ExecutionPermissionPolicy;
  /** Optional default session-scoped allow rules set (overridable per run via `AgentRunInput.sessionAllowRules`). */
  sessionAllowRules?: Set<string>;
  /** Optional default callback invoked when `rememberForSession: true` mutates session allow rules. */
  onSessionAllowRulesChanged?: (rules: readonly string[]) => void | Promise<void>;
  /** Custom derivation strategy for per-run artifact directory. */
  resolveArtifactDir?: RunDirResolver;
  /** Custom derivation strategy for per-run copy-on-write snapshot directory. */
  resolveSnapshotDir?: RunDirResolver;
  /** Explicit static artifact directory override (used when resolveArtifactDir is not set). */
  artifactDir?: string;
  /** Explicit static snapshot directory override (used when resolveSnapshotDir is not set). */
  snapshotDir?: string;
  /** Static Segment-1 system prompt prefix override. */
  baseSystemPrompt?: string;
  /** Optional pre-configured DynamicTokenEstimator instance. */
  tokenEstimator?: DynamicTokenEstimator;
  /** Optional shared per-session projection cache for lossless multi-model context projection. */
  projectionCache?: SessionProjectionCache;
  /** Bounded disk byte cap for content-addressed artifactDir (default: 50 MB). */
  artifactMaxBytes?: number;
  /** Bounded file count cap for content-addressed artifactDir (default: 500 files). */
  artifactMaxFiles?: number;
  /** Optional DoomLoopDetector configuration overrides. */
  doomLoopOptions?: DoomLoopDetectorOptions;
  /** Optional custom Tier-2 AnchoredStateCardMerger instance. */
  stateCardMerger?: AnchoredStateCardMerger;
  /** Optional custom file header reader for post-compaction workspace re-hydration. */
  readFileHeader?: ReadFileHeaderFn;
  /** Fraction of effectiveContextLimit reserved for verbatim tail in Tier-2 splits (default: 0.25). */
  tier2TailBudgetRatio?: number;
  /** Maximum characters included in tool.finished.outputPreview (default: 400). */
  outputPreviewChars?: number;
  /** Maximum characters included in tool.finished.diffPreview for edit_file/write_file (default: 1500). */
  diffPreviewChars?: number;
  /** Number of recent turns kept hot during Tier-1 archival (default: 6). */
  tier1HotTurns?: number;
  /** Character threshold above which cold tool outputs are stubbed in Tier-1 (default: 3000). */
  tier1ArchiveCharThreshold?: number;
}

export function createEmptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0
  };
}

export function addUsage(target: TokenUsage, delta: TokenUsage): void {
  target.inputTokens += delta.inputTokens;
  target.cacheReadTokens += delta.cacheReadTokens;
  target.cacheWriteTokens += delta.cacheWriteTokens;
  target.outputTokens += delta.outputTokens;
  if (delta.reasoningTokens !== undefined) {
    target.reasoningTokens = (target.reasoningTokens ?? 0) + delta.reasoningTokens;
  }
}

export function isAbnormalProviderStopReason(stopReason: ProviderStopReason): boolean {
  return (
    stopReason === 'error' ||
    stopReason === 'interrupted' ||
    stopReason === 'protocol_error'
  );
}
