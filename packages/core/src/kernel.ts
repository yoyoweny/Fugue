import path from 'node:path';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import {
  computeTriggerThreshold,
  ContextOverflowError,
  createEventEnvelope,
  validateSweetSpotConfig,
  type AccessClearanceTier,
  type AgentEventPayload,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ContentBlock,
  type ContextProjectionTelemetry,
  type EventEnvelope,
  type ExecutionPermissionPolicy,
  type FileLeaseCoordinator,
  type InboxMessageDrainer,
  type InferenceRequest,
  type ModelProfile,
  type ModelProviderAdapter,
  type PostToolVerificationHook,
  type ProviderStopReason,
  type ReasoningEffortLevel,
  type RedactedRequestSnapshot,
  type SandboxedTool,
  type SessionGoalAnchor,
  type SystemPromptSegment,
  type ThinkingContentBlock,
  type Tier0AnchorStore,
  type TokenUsage,
  type ToolCallContentBlock,
  type ToolExecutionContext,
  type ToolResultContentBlock,
  type TraceRecorder
} from '@fugue/protocol';
import {
  DEFAULT_ARTIFACT_MAX_BYTES,
  DEFAULT_ARTIFACT_MAX_FILES
} from './context/artifact-store.js';
import {
  assembleContextSegments,
  computeSegmentCacheBreakpoints,
  flattenContextSegments
} from './context/prefix-assembler.js';
import { SessionProjectionCache } from './context/projection-cache.js';
import {
  AnchoredStateCardMerger,
  createWorkspaceFileHeaderReader,
  DEFAULT_TIER2_TAIL_BUDGET_RATIO,
  findSafeCompactionSplit,
  formatRehydratedFilesSection,
  shouldTriggerTier2Compaction,
  type ReadFileHeaderFn,
  type RehydratedFileHeader
} from './context/state-card-merger.js';
import {
  archiveColdToolOutputs,
  buildGlobalStaticPrompt,
  buildUserContentBlocks,
  cloneAnchoredStateCard,
  cloneContentBlock,
  cloneMessagesSnapshot,
  cloneSegmentsSnapshot,
  dedupeConstraints,
  DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD,
  DEFAULT_TIER1_HOT_TURNS,
  emergencyArchiveToolOutputs,
  ensureLeadingUserAfterCompaction,
  evictOldestMessageGroup,
  isOnlySyntheticResumeMessage,
  projectMultimodalMessagesForModel,
  repairOrphanToolCalls,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type AssembledSystemContext,
  type RepairOrphanToolCallsResult
} from './context-projector.js';
import { DoomLoopDetector, type DoomLoopDetectorOptions } from './doom-loop.js';
import { DynamicTokenEstimator } from './token-estimator.js';
import {
  buildToolDiffMetadata,
  DEFAULT_DIFF_PREVIEW_CHARS,
  DEFAULT_OUTPUT_PREVIEW_CHARS,
  formatRuntimeErrorMessage,
  parseAccumulatedToolCall,
  scheduleToolCalls,
  sortToolDefinitionsDeterministically,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type ParsedToolCall,
  type PendingToolCallAccumulator,
  type UserChoiceHandler
} from './tool-scheduler.js';

export {
  buildToolDiffMetadata,
  DEFAULT_DIFF_PREVIEW_CHARS,
  repairOrphanToolCalls,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type RepairOrphanToolCallsResult,
  type UserChoiceHandler
};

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

const GENERAL_WORKSPACE_PROJECT_ID = '__general__';
const MAX_OVERFLOW_HEAL_ATTEMPTS = 3;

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
  groupId?: string;
  sessionId?: string;
  /** Optional explicit runtime mode: `'general_chat'` avoids workspace/engineering prompt noise and greeting goal-anchor pinning. */
  mode?: 'general_chat' | 'workspace';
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
  /** Optional on-demand Tier-0 CollabGroup snapshot (omitted for standalone agents). */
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
  collabGroupSnapshot?: string;
  knowledgeAllowedTiers?: AccessClearanceTier[];
  previousCard?: AnchoredStateCard;
  tokenEstimator?: DynamicTokenEstimator;
  /** Optional per-session projection cache updated when manual compaction succeeds. */
  projectionCache?: SessionProjectionCache;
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

function createEmptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0
  };
}

function addUsage(target: TokenUsage, delta: TokenUsage): void {
  target.inputTokens += delta.inputTokens;
  target.cacheReadTokens += delta.cacheReadTokens;
  target.cacheWriteTokens += delta.cacheWriteTokens;
  target.outputTokens += delta.outputTokens;
  if (delta.reasoningTokens !== undefined) {
    target.reasoningTokens = (target.reasoningTokens ?? 0) + delta.reasoningTokens;
  }
}

function isAbnormalProviderStopReason(stopReason: ProviderStopReason): boolean {
  return (
    stopReason === 'error' ||
    stopReason === 'interrupted' ||
    stopReason === 'protocol_error'
  );
}

/**
 * Layer 3 Native Agent Runtime Kernel.
 *
 * Implements an unbounded streaming turn loop strictly against `@fugue/protocol`
 * contracts, delegating context projection (`context-projector.ts`) and tool
 * execution scheduling (`tool-scheduler.ts`) cleanly while preserving lossless
 * multi-vendor reasoning, multimodal image blocks, verified Tier-1 cold archival,
 * and abnormal stream termination safety.
 */
export class NativeRuntimeKernel implements AgentRuntime {
  private readonly deps: RuntimeKernelDependencies;
  private readonly options: RuntimeKernelOptions;

  constructor(deps: RuntimeKernelDependencies, options: RuntimeKernelOptions = {}) {
    this.deps = deps;
    this.options = options;
  }

  /**
   * Manually triggers Tier-2 incremental state-card compaction (for `/compact [focus]`),
   * persisting the resulting card via `anchors.saveStateCard` and recording `context.compacted`.
   */
  async compactSession(input: CompactSessionInput): Promise<CompactSessionResult> {
    validateSweetSpotConfig(input.model);

    const sessionId = input.sessionId ?? input.runId;
    const tokenEstimator =
      input.tokenEstimator ?? this.options.tokenEstimator ?? new DynamicTokenEstimator();
    const sortedToolDefinitions = sortToolDefinitionsDeterministically(this.deps.tools);
    const merger = this.options.stateCardMerger ?? new AnchoredStateCardMerger(this.deps.provider);
    const readFileHeader = this.options.readFileHeader ?? createWorkspaceFileHeaderReader();
    const rawGlobalStaticPrompt =
      input.systemPrompt ??
      this.options.baseSystemPrompt ??
      (input.projectId === GENERAL_WORKSPACE_PROJECT_ID
        ? GENERAL_CHAT_SYSTEM_PROMPT
        : DEFAULT_SYSTEM_PROMPT);
    const globalStaticPrompt = buildGlobalStaticPrompt(
      rawGlobalStaticPrompt,
      input.model,
      input.customInstructions
    );

    const goalAnchor = await this.deps.anchors.loadGoalAnchor(input.projectId, sessionId);
    const projectRules = await this.loadProjectRulesChain(input.workspaceRoot, input.activeSubPath);
    const collabGroupSnapshot = await this.resolveCollabGroupSnapshot(
      input.projectId,
      input.agentId,
      input.groupId,
      input.collabGroupSnapshot
    );
    const knowledgeCatalogSummary = await this.resolveKnowledgeCatalogSummary(
      input.projectId,
      input.knowledgeAllowedTiers
    );
    const previousCard =
      input.previousCard ?? (await this.deps.anchors.loadStateCard?.(input.projectId, sessionId));
    const priorCardSnapshot =
      previousCard !== undefined ? cloneAnchoredStateCard(previousCard) : undefined;

    const beforeSegments = assembleContextSegments({
      globalStaticPrompt,
      projectRules,
      goalAnchor,
      knowledgeCatalogSummary,
      collabGroupSnapshot,
      stateCard: previousCard
    });
    const repairedInputMessages = repairOrphanToolCalls(input.messages).messages;
    const beforeTokens = tokenEstimator.estimateMessages(
      repairedInputMessages,
      flattenContextSegments(beforeSegments),
      sortedToolDefinitions
    );

    const focusInstruction =
      input.focusInstruction?.trim() || input.compactFocus?.trim() || undefined;
    const projectionCache = input.projectionCache ?? this.options.projectionCache;

    if (repairedInputMessages.length === 0) {
      const unchangedCard: AnchoredStateCard = priorCardSnapshot ?? {
        compactionGeneration: 0,
        slot1_goalAndHardConstraintsRef: goalAnchor
          ? [goalAnchor.initialObjectiveVerbatim, ...goalAnchor.hardConstraintsVerbatim]
          : [],
        slot2_architecturalConsensus: [],
        slot3_modifiedFilesLedger: [],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: [],
        slot6_currentActiveFocus: focusInstruction ?? '',
        slot7_pendingNextSteps: []
      };
      const event = createEventEnvelope({
        projectId: input.projectId,
        agentId: input.agentId,
        groupId: input.groupId,
        runId: input.runId,
        seq: input.seq ?? 1,
        payload: {
          type: 'context.compacted',
          beforeTokens,
          afterTokens: beforeTokens,
          stateCard: cloneAnchoredStateCard(unchangedCard),
          ...(priorCardSnapshot !== undefined ? { previousStateCard: priorCardSnapshot } : {})
        }
      });
      return {
        compacted: false,
        stateCard: unchangedCard,
        retainedMessages: [],
        deltaMessages: [],
        systemSegments: beforeSegments,
        rehydratedFiles: [],
        beforeTokens,
        afterTokens: beforeTokens,
        usedFallback: false,
        event
      };
    }

    const split = findSafeCompactionSplit(repairedInputMessages, {
      model: input.model,
      tokenEstimator,
      tailBudgetRatio: this.options.tier2TailBudgetRatio ?? DEFAULT_TIER2_TAIL_BUDGET_RATIO,
      forceCompact: true
    });

    const mergeResult = await merger.merge({
      model: input.model,
      previousCard,
      goalAnchor,
      deltaMessages: split.deltaMessages,
      retainedMessages: split.retainedMessages,
      workspaceRoot: input.workspaceRoot,
      focusInstruction,
      readFileHeader,
      signal: input.signal
    });

    const maxDeltaTurn = split.deltaMessages.reduce(
      (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
      previousCard?.coveredThroughTurn ?? 0
    );
    const nextStateCard: AnchoredStateCard =
      split.deltaMessages.length > 0
        ? {
            ...mergeResult.stateCard,
            coveredThroughTurn: Math.max(
              mergeResult.stateCard.coveredThroughTurn ?? 0,
              maxDeltaTurn
            )
          }
        : mergeResult.stateCard;

    await this.deps.anchors.saveStateCard?.(input.projectId, sessionId, nextStateCard);

    if (projectionCache !== undefined && split.deltaMessages.length > 0) {
      const lastCoveredMsg = split.deltaMessages[split.deltaMessages.length - 1];
      if (lastCoveredMsg !== undefined) {
        projectionCache.set({
          sessionId,
          effectiveContextLimit: input.model.effectiveContextLimit,
          coveredPrefixLen: split.deltaMessages.length,
          lastCoveredMessageId: lastCoveredMsg.id,
          coveredThroughTurn: nextStateCard.coveredThroughTurn ?? maxDeltaTurn,
          stateCard: cloneAnchoredStateCard(nextStateCard),
          rehydratedFiles: mergeResult.rehydratedFiles
        });
      }
    }

    const rehydratedSection = formatRehydratedFilesSection(mergeResult.rehydratedFiles);
    const retainedMessages = repairOrphanToolCalls(
      ensureLeadingUserAfterCompaction(
        split.retainedMessages,
        input.runId,
        nextStateCard.compactionGeneration,
        repairedInputMessages[repairedInputMessages.length - 1]?.turnIndex ?? 0
      )
    ).messages;

    const systemSegments = assembleContextSegments({
      globalStaticPrompt,
      projectRules,
      goalAnchor,
      knowledgeCatalogSummary,
      collabGroupSnapshot,
      stateCard: nextStateCard,
      dynamicTailSections: rehydratedSection !== undefined ? [rehydratedSection] : []
    });

    const afterTokens = tokenEstimator.estimateMessages(
      retainedMessages,
      flattenContextSegments(systemSegments),
      sortedToolDefinitions
    );

    const event = createEventEnvelope({
      projectId: input.projectId,
      agentId: input.agentId,
      groupId: input.groupId,
      runId: input.runId,
      seq: input.seq ?? 1,
      payload: {
        type: 'context.compacted',
        beforeTokens,
        afterTokens,
        stateCard: cloneAnchoredStateCard(nextStateCard),
        ...(priorCardSnapshot !== undefined ? { previousStateCard: priorCardSnapshot } : {})
      }
    });
    await this.deps.trace.appendEvent(event);

    return {
      compacted: split.deltaMessages.length > 0,
      stateCard: nextStateCard,
      retainedMessages,
      deltaMessages: split.deltaMessages,
      systemSegments,
      rehydratedFiles: mergeResult.rehydratedFiles,
      beforeTokens,
      afterTokens,
      usedFallback: mergeResult.usedFallback,
      event
    };
  }

  /**
   * Explicit manual on-demand compaction helper (`session.compact` / `/compact [focus]`).
   * Summarizes and refreshes the session's `AnchoredStateCard` without mutating canonical history.
   */
  async compactSessionNow(input: CompactSessionInput): Promise<CompactSessionResult> {
    return this.compactSession(input);
  }

  async *runTurnLoop(input: AgentRunInput): AsyncIterable<EventEnvelope> {
    validateSweetSpotConfig(input.model);

    let seq = input.initialSeq ?? 0;
    const emit = async <T extends AgentEventPayload>(payload: T): Promise<EventEnvelope<T>> => {
      seq += 1;
      const envelope = createEventEnvelope({
        projectId: input.projectId,
        agentId: input.agentId,
        groupId: input.groupId,
        runId: input.runId,
        seq,
        payload
      });
      await this.deps.trace.appendEvent(envelope);
      return envelope;
    };

    const totalUsage = createEmptyUsage();
    const tokenEstimator =
      input.tokenEstimator ?? this.options.tokenEstimator ?? new DynamicTokenEstimator();
    const projectionCache =
      input.projectionCache ?? this.options.projectionCache ?? new SessionProjectionCache();
    const artifactMaxBytes = this.options.artifactMaxBytes ?? DEFAULT_ARTIFACT_MAX_BYTES;
    const artifactMaxFiles = this.options.artifactMaxFiles ?? DEFAULT_ARTIFACT_MAX_FILES;
    const doomLoop = new DoomLoopDetector(this.options.doomLoopOptions);
    const stateCardMerger =
      this.options.stateCardMerger ?? new AnchoredStateCardMerger(this.deps.provider);
    const readFileHeader = this.options.readFileHeader ?? createWorkspaceFileHeaderReader();
    const fileHashTracker = input.fileHashTracker ?? new Map<string, string>();
    const toolMap = new Map<string, SandboxedTool>();
    for (const tool of this.deps.tools) {
      toolMap.set(tool.definition.name, tool);
    }
    const sortedToolDefinitions = sortToolDefinitionsDeterministically(this.deps.tools);
    const artifactDir = this.resolveArtifactDir(input);
    const snapshotDir = this.resolveSnapshotDir(input);
    const previewChars = this.options.outputPreviewChars ?? DEFAULT_OUTPUT_PREVIEW_CHARS;
    const diffPreviewChars = this.options.diffPreviewChars ?? DEFAULT_DIFF_PREVIEW_CHARS;
    const triggerThreshold = computeTriggerThreshold(input.model);
    const tier1HotTurns = this.options.tier1HotTurns ?? DEFAULT_TIER1_HOT_TURNS;
    const tier1CharThreshold =
      this.options.tier1ArchiveCharThreshold ?? DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD;
    const tier2TailBudgetRatio =
      this.options.tier2TailBudgetRatio ?? DEFAULT_TIER2_TAIL_BUDGET_RATIO;

    yield await emit({
      type: 'run.started',
      modelId: input.model.id,
      workspaceRoot: input.workspaceRoot
    });

    if (input.signal?.aborted) {
      yield await emit({
        type: 'run.finished',
        status: 'aborted',
        totalUsage: { ...totalUsage }
      });
      return;
    }

    let currentUserMessageId: string | undefined;
    let runProducedAssistantOutput = false;
    let rollbackCandidateMessages: CanonicalMessage[] | undefined;
    let notifyRollbackMessages: (() => Promise<void>) | undefined;

    try {
      const isGeneralChat =
        input.mode === 'general_chat' ||
        (input.mode === undefined && input.projectId === GENERAL_WORKSPACE_PROJECT_ID);

      const sessionId = input.sessionId ?? input.runId;
      let goalAnchor = await this.deps.anchors.loadGoalAnchor(input.projectId, sessionId);
      const requestedConstraints = dedupeConstraints(input.hardConstraints ?? []);

      if (isGeneralChat) {
        if (requestedConstraints.length > 0) {
          if (!goalAnchor) {
            goalAnchor = {
              sessionId,
              initialObjectiveVerbatim: input.userPrompt,
              hardConstraintsVerbatim: requestedConstraints,
              updatedAt: Date.now()
            };
            await this.deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
          } else {
            const mergedConstraints = dedupeConstraints([
              ...goalAnchor.hardConstraintsVerbatim,
              ...requestedConstraints
            ]);
            if (mergedConstraints.length !== goalAnchor.hardConstraintsVerbatim.length) {
              goalAnchor = {
                ...goalAnchor,
                hardConstraintsVerbatim: mergedConstraints,
                updatedAt: Date.now()
              };
              await this.deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
            }
          }
        } else if (goalAnchor && goalAnchor.hardConstraintsVerbatim.length === 0) {
          goalAnchor = undefined;
        }
      } else if (!goalAnchor) {
        goalAnchor = {
          sessionId,
          initialObjectiveVerbatim: input.userPrompt,
          hardConstraintsVerbatim: requestedConstraints,
          updatedAt: Date.now()
        };
        await this.deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
      } else if (requestedConstraints.length > 0) {
        const mergedConstraints = dedupeConstraints([
          ...goalAnchor.hardConstraintsVerbatim,
          ...requestedConstraints
        ]);
        if (mergedConstraints.length !== goalAnchor.hardConstraintsVerbatim.length) {
          goalAnchor = {
            ...goalAnchor,
            hardConstraintsVerbatim: mergedConstraints,
            updatedAt: Date.now()
          };
          await this.deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
        }
      }

      const projectRules = isGeneralChat
        ? []
        : await this.loadProjectRulesChain(input.workspaceRoot, input.activeSubPath);
      const collabGroupSnapshot = await this.resolveCollabGroupSnapshot(
        input.projectId,
        input.agentId,
        input.groupId,
        input.collabGroupSnapshot
      );
      const knowledgeCatalogSummary = await this.resolveKnowledgeCatalogSummary(
        input.projectId,
        input.knowledgeAllowedTiers
      );
      const persistedAnchorCard: AnchoredStateCard | undefined =
        await this.deps.anchors.loadStateCard?.(input.projectId, sessionId);
      const baseUnscopedStateCard: AnchoredStateCard | undefined =
        persistedAnchorCard !== undefined && persistedAnchorCard.coveredThroughTurn === undefined
          ? persistedAnchorCard
          : undefined;

      const rawGlobalStaticPrompt =
        input.systemPrompt ??
        this.options.baseSystemPrompt ??
        (isGeneralChat ? GENERAL_CHAT_SYSTEM_PROMPT : DEFAULT_SYSTEM_PROMPT);
      const globalStaticPrompt = buildGlobalStaticPrompt(
        rawGlobalStaticPrompt,
        input.model,
        input.customInstructions
      );

      const buildSystemContext = (
        stateCard?: AnchoredStateCard,
        tailSections: readonly string[] = []
      ): AssembledSystemContext => {
        const segments = assembleContextSegments({
          globalStaticPrompt,
          projectRules,
          goalAnchor,
          knowledgeCatalogSummary,
          collabGroupSnapshot,
          ...(stateCard !== undefined ? { stateCard } : {}),
          dynamicTailSections: tailSections
        });
        return {
          segments,
          flatPrompt: flattenContextSegments(segments),
          breakpoints: computeSegmentCacheBreakpoints(segments, tokenEstimator)
        };
      };

      const baseSysCtx = buildSystemContext(baseUnscopedStateCard, []);

      // Append-only verbatim canonical session ledger — NEVER destructively spliced by Tier-2/Tier-3!
      // Heal any orphaned tool_call left behind by an abrupt process exit before appending the new user turn.
      const messages: CanonicalMessage[] = input.initialMessages
        ? repairOrphanToolCalls(input.initialMessages).messages
        : [];
      const initialTurnBase = messages.reduce(
        (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
        0
      );
      const userTurnIndex = initialTurnBase + 1;

      let messagesVersion = 0;
      let lastNotifiedVersion = -1;
      const notifyMessagesUpdated = async (): Promise<void> => {
        if (input.onMessagesUpdated !== undefined) {
          await input.onMessagesUpdated(cloneMessagesSnapshot(messages));
        }
        lastNotifiedVersion = messagesVersion;
      };
      const markMessagesMutatedAndNotify = async (): Promise<void> => {
        messagesVersion += 1;
        await notifyMessagesUpdated();
      };
      const flushFinalMessagesIfNeeded = async (): Promise<void> => {
        if (lastNotifiedVersion !== messagesVersion) {
          await notifyMessagesUpdated();
        }
      };

      const userMessageId =
        input.userMessageId?.trim() || `${input.runId}_msg_user_${userTurnIndex}`;
      currentUserMessageId = userMessageId;
      rollbackCandidateMessages = messages;
      notifyRollbackMessages = markMessagesMutatedAndNotify;

      const userMessage: CanonicalMessage = {
        id: userMessageId,
        role: 'user',
        turnIndex: userTurnIndex,
        blocks: buildUserContentBlocks(
          input.userPrompt,
          input.attachments,
          input.fileAttachments
        ),
        createdAt: Date.now()
      };
      messages.push(userMessage);
      await markMessagesMutatedAndNotify();

      yield await emit({
        type: 'message.user',
        turn: userTurnIndex,
        messageId: userMessage.id,
        text: input.userPrompt,
        source: input.userMessageSource ?? 'user',
        ...(input.attachments && input.attachments.length > 0
          ? { attachments: input.attachments.map((att) => ({ ...att })) }
          : {}),
        ...(input.fileAttachments && input.fileAttachments.length > 0
          ? { fileAttachments: input.fileAttachments.map((file) => ({ ...file })) }
          : {})
      });

      const persistPartialOrRollbackOnStop = async (
        turn: number,
        partialBlocks: readonly ContentBlock[]
      ): Promise<void> => {
        const usableBlocks = partialBlocks.filter(
          (block) =>
            (block.type === 'text' && block.text.length > 0) ||
            (block.type === 'thinking' && block.thinking.length > 0)
        );
        if (usableBlocks.length > 0) {
          messages.push({
            id: `${input.runId}_msg_assistant_${turn}`,
            role: 'assistant',
            turnIndex: turn,
            blocks: usableBlocks.map(cloneContentBlock),
            createdAt: Date.now(),
            originProvider: input.model.provider,
            originModelId: input.model.id
          });
          runProducedAssistantOutput = true;
          await markMessagesMutatedAndNotify();
          return;
        }
        if (!runProducedAssistantOutput && messages.at(-1)?.id === userMessage.id) {
          messages.pop();
          await markMessagesMutatedAndNotify();
          return;
        }
        await flushFinalMessagesIfNeeded();
      };

      const ensureCompleteToolResults = async (
        turn: number,
        parsedCalls: readonly ParsedToolCall[],
        existingResults: ToolResultContentBlock[],
        reasonPrefix: string
      ): Promise<void> => {
        const completedIds = new Set(existingResults.map((block) => block.callId));
        for (const call of parsedCalls) {
          if (completedIds.has(call.callId)) {
            continue;
          }
          existingResults.push({
            type: 'tool_result',
            callId: call.callId,
            toolName: call.toolName,
            content: `${reasonPrefix}: Tool "${call.toolName}" did not run because execution stopped.`,
            isError: true
          });
        }
        if (existingResults.length > 0) {
          messages.push({
            id: `${input.runId}_msg_tool_${turn}`,
            role: 'tool',
            turnIndex: turn,
            blocks: existingResults,
            createdAt: Date.now()
          });
          await markMessagesMutatedAndNotify();
        }
      };

      const applyTier2ProjectionCompaction = async (params: {
        sourceMessages: readonly CanonicalMessage[];
        basePrefixLen: number;
        previousCard?: AnchoredStateCard;
        turn: number;
        beforeTokens: number;
        tailBudgetRatio: number;
        forceCompact: boolean;
      }): Promise<{
        compacted: boolean;
        afterTokens: number;
        stateCard?: AnchoredStateCard;
        previousStateCard?: AnchoredStateCard;
        projectedMessages?: CanonicalMessage[];
        sysCtx?: AssembledSystemContext;
        coveredPrefixLen?: number;
        coveredThroughTurn?: number;
      }> => {
        const split = findSafeCompactionSplit(params.sourceMessages, {
          model: input.model,
          tokenEstimator,
          tailBudgetRatio: params.tailBudgetRatio,
          forceCompact: params.forceCompact
        });

        if (
          split.deltaMessages.length === 0 ||
          isOnlySyntheticResumeMessage(split.deltaMessages)
        ) {
          return { compacted: false, afterTokens: params.beforeTokens };
        }

        const priorCardSnapshot =
          params.previousCard !== undefined
            ? cloneAnchoredStateCard(params.previousCard)
            : undefined;

        const mergeResult = await stateCardMerger.merge({
          model: input.model,
          previousCard: params.previousCard,
          goalAnchor,
          deltaMessages: split.deltaMessages,
          retainedMessages: split.retainedMessages,
          workspaceRoot: input.workspaceRoot,
          focusInstruction: input.compactFocus,
          readFileHeader,
          signal: input.signal
        });

        if (mergeResult.compactionUsage !== undefined) {
          addUsage(totalUsage, mergeResult.compactionUsage);
        }

        const newCoveredPrefixLen = Math.min(
          messages.length,
          params.basePrefixLen + split.splitIndex
        );
        const lastCoveredMsg =
          newCoveredPrefixLen > 0 ? messages[newCoveredPrefixLen - 1] : undefined;
        const coveredThroughTurn =
          mergeResult.stateCard.coveredThroughTurn ??
          lastCoveredMsg?.turnIndex ??
          params.turn;
        const nextCard: AnchoredStateCard = {
          ...mergeResult.stateCard,
          coveredThroughTurn
        };

        await this.deps.anchors.saveStateCard?.(input.projectId, sessionId, nextCard);

        if (newCoveredPrefixLen > 0 && lastCoveredMsg !== undefined) {
          projectionCache.set({
            sessionId,
            effectiveContextLimit: input.model.effectiveContextLimit,
            coveredPrefixLen: newCoveredPrefixLen,
            lastCoveredMessageId: lastCoveredMsg.id,
            coveredThroughTurn,
            stateCard: cloneAnchoredStateCard(nextCard),
            rehydratedFiles: mergeResult.rehydratedFiles
          });
        }

        const rehydratedText = formatRehydratedFilesSection(mergeResult.rehydratedFiles);
        const nextSysCtx = buildSystemContext(
          nextCard,
          rehydratedText !== undefined ? [rehydratedText] : []
        );
        const nextProjected = ensureLeadingUserAfterCompaction(
          split.retainedMessages,
          'projection',
          nextCard.compactionGeneration,
          coveredThroughTurn
        );
        const afterTokens = tokenEstimator.estimateMessages(
          nextProjected,
          nextSysCtx.flatPrompt,
          sortedToolDefinitions
        );

        return {
          compacted: true,
          afterTokens,
          stateCard: cloneAnchoredStateCard(nextCard),
          ...(priorCardSnapshot !== undefined ? { previousStateCard: priorCardSnapshot } : {}),
          projectedMessages: nextProjected,
          sysCtx: nextSysCtx,
          coveredPrefixLen: newCoveredPrefixLen,
          coveredThroughTurn
        };
      };

      // Unbounded streaming turn loop with globally monotonic cross-run turn numbering
      for (let turn = userTurnIndex; ; turn += 1) {
        if (input.signal?.aborted) {
          await persistPartialOrRollbackOnStop(turn, []);
          yield await emit({
            type: 'run.finished',
            status: 'aborted',
            totalUsage: { ...totalUsage }
          });
          return;
        }

        // Zero-polling inbox drain before PREPARING_CONTEXT
        if (input.drainInboxMessages !== undefined) {
          const drained = await input.drainInboxMessages();
          if (drained.length > 0) {
            messages.push(...cloneMessagesSnapshot(drained));
            await markMessagesMutatedAndNotify();
          }
        }

        // Tier-1 zero-LLM-cost sliding-window archival with verified write/budget/readback (`P1-19`)
        const archiveStats = archiveColdToolOutputs(
          messages,
          turn,
          tier1HotTurns,
          tier1CharThreshold,
          artifactDir,
          artifactMaxBytes,
          artifactMaxFiles
        );
        if (archiveStats.warnings.length > 0) {
          await this.deps.trace.appendRawRecord?.({
            type: 'artifact_archive_warning',
            projectId: input.projectId,
            agentId: input.agentId,
            runId: input.runId,
            turn,
            timestamp: Date.now(),
            warnings: archiveStats.warnings
          });
        }
        if (archiveStats.archivedCallIds.length > 0) {
          await markMessagesMutatedAndNotify();
          yield await emit({
            type: 'context.archived',
            archivedCallIds: archiveStats.archivedCallIds,
            reclaimedChars: archiveStats.reclaimedChars
          });
        }

        // Non-destructive adaptive per-model context & multimodal projection (`UX-03`)
        const multimodalBase = projectMultimodalMessagesForModel({
          messages,
          model: input.model,
          tokenEstimator,
          systemPrompt: baseSysCtx.flatPrompt,
          tools: sortedToolDefinitions
        });
        let projectedMessages: CanonicalMessage[] = multimodalBase.messages;
        let activeSysCtx: AssembledSystemContext = baseSysCtx;
        let activeStateCard: AnchoredStateCard | undefined = baseUnscopedStateCard;
        let activeCoveredPrefixLen = 0;
        let activeCoveredThroughTurn: number | undefined;
        let isCompactedProjection = false;

        const fullCanonicalTokens = tokenEstimator.estimateMessages(
          projectedMessages,
          baseSysCtx.flatPrompt,
          sortedToolDefinitions
        );

        const cached = projectionCache.get(sessionId, input.model.effectiveContextLimit);
        const cacheValid =
          cached !== undefined &&
          cached.coveredPrefixLen > 0 &&
          cached.coveredPrefixLen <= messages.length &&
          messages[cached.coveredPrefixLen - 1]?.id === cached.lastCoveredMessageId;

        if (cacheValid || shouldTriggerTier2Compaction(fullCanonicalTokens, input.model)) {
          if (cacheValid) {
            const tailSlice = messages.slice(cached.coveredPrefixLen);
            const cachedRehydrated = formatRehydratedFilesSection(cached.rehydratedFiles);
            const cachedSysCtx = buildSystemContext(
              cached.stateCard,
              cachedRehydrated !== undefined ? [cachedRehydrated] : []
            );
            const cachedProjected = projectMultimodalMessagesForModel({
              messages: ensureLeadingUserAfterCompaction(
                tailSlice,
                'projection',
                cached.stateCard.compactionGeneration,
                cached.coveredThroughTurn
              ),
              model: input.model,
              tokenEstimator,
              systemPrompt: cachedSysCtx.flatPrompt,
              tools: sortedToolDefinitions
            }).messages;
            const cachedTokens = tokenEstimator.estimateMessages(
              cachedProjected,
              cachedSysCtx.flatPrompt,
              sortedToolDefinitions
            );

            if (!shouldTriggerTier2Compaction(cachedTokens, input.model)) {
              projectedMessages = cachedProjected;
              activeSysCtx = cachedSysCtx;
              activeStateCard = cached.stateCard;
              activeCoveredPrefixLen = cached.coveredPrefixLen;
              activeCoveredThroughTurn = cached.coveredThroughTurn;
              isCompactedProjection = true;
            } else {
              const compactOutcome = await applyTier2ProjectionCompaction({
                sourceMessages: tailSlice,
                basePrefixLen: cached.coveredPrefixLen,
                previousCard: cached.stateCard,
                turn,
                beforeTokens: cachedTokens,
                tailBudgetRatio: tier2TailBudgetRatio,
                forceCompact: false
              });
              if (
                compactOutcome.compacted &&
                compactOutcome.stateCard !== undefined &&
                compactOutcome.projectedMessages !== undefined &&
                compactOutcome.sysCtx !== undefined
              ) {
                projectedMessages = projectMultimodalMessagesForModel({
                  messages: compactOutcome.projectedMessages,
                  model: input.model,
                  tokenEstimator,
                  systemPrompt: compactOutcome.sysCtx.flatPrompt,
                  tools: sortedToolDefinitions
                }).messages;
                activeSysCtx = compactOutcome.sysCtx;
                activeStateCard = compactOutcome.stateCard;
                activeCoveredPrefixLen = compactOutcome.coveredPrefixLen ?? cached.coveredPrefixLen;
                activeCoveredThroughTurn = compactOutcome.coveredThroughTurn;
                isCompactedProjection = true;
                yield await emit({
                  type: 'context.compacted',
                  beforeTokens: cachedTokens,
                  afterTokens: compactOutcome.afterTokens,
                  stateCard: compactOutcome.stateCard,
                  ...(compactOutcome.previousStateCard !== undefined
                    ? { previousStateCard: compactOutcome.previousStateCard }
                    : {})
                });
              } else {
                projectedMessages = cachedProjected;
                activeSysCtx = cachedSysCtx;
                activeStateCard = cached.stateCard;
                activeCoveredPrefixLen = cached.coveredPrefixLen;
                activeCoveredThroughTurn = cached.coveredThroughTurn;
                isCompactedProjection = true;
              }
            }
          } else {
            const compactOutcome = await applyTier2ProjectionCompaction({
              sourceMessages: messages,
              basePrefixLen: 0,
              previousCard: baseUnscopedStateCard,
              turn,
              beforeTokens: fullCanonicalTokens,
              tailBudgetRatio: tier2TailBudgetRatio,
              forceCompact: false
            });
            if (
              compactOutcome.compacted &&
              compactOutcome.stateCard !== undefined &&
              compactOutcome.projectedMessages !== undefined &&
              compactOutcome.sysCtx !== undefined
            ) {
              projectedMessages = projectMultimodalMessagesForModel({
                messages: compactOutcome.projectedMessages,
                model: input.model,
                tokenEstimator,
                systemPrompt: compactOutcome.sysCtx.flatPrompt,
                tools: sortedToolDefinitions
              }).messages;
              activeSysCtx = compactOutcome.sysCtx;
              activeStateCard = compactOutcome.stateCard;
              activeCoveredPrefixLen = compactOutcome.coveredPrefixLen ?? 0;
              activeCoveredThroughTurn = compactOutcome.coveredThroughTurn;
              isCompactedProjection = true;
              yield await emit({
                type: 'context.compacted',
                beforeTokens: fullCanonicalTokens,
                afterTokens: compactOutcome.afterTokens,
                stateCard: compactOutcome.stateCard,
                ...(compactOutcome.previousStateCard !== undefined
                  ? { previousStateCard: compactOutcome.previousStateCard }
                  : {})
              });
            }
          }
        }

        // Execute inference with Tier-3 reactive healing strictly on projectedMessages
        let turnStartMs = Date.now();
        let firstTokenMs: number | undefined;
        let stopReason: ProviderStopReason = 'end_turn';
        let streamStopError: string | undefined;
        let turnUsage = createEmptyUsage();
        let assistantBlocks: ContentBlock[] = [];
        let pendingToolCalls = new Map<number, PendingToolCallAccumulator>();
        let toolCallOrder: number[] = [];
        let rawEstimatedTokens = 0;

        for (let healAttempt = 0; ; healAttempt += 1) {
          turnStartMs = Date.now();
          firstTokenMs = undefined;
          stopReason = 'end_turn';
          streamStopError = undefined;
          turnUsage = createEmptyUsage();
          assistantBlocks = [];
          pendingToolCalls = new Map<number, PendingToolCallAccumulator>();
          toolCallOrder = [];

          rawEstimatedTokens = tokenEstimator.estimateMessagesRaw(
            projectedMessages,
            activeSysCtx.flatPrompt,
            sortedToolDefinitions
          );
          const estimatedInputTokens =
            rawEstimatedTokens === 0 ? 0 : Math.ceil(rawEstimatedTokens * tokenEstimator.alpha);

          const projectionTelemetry: ContextProjectionTelemetry = {
            canonicalMessageCount: messages.length,
            projectedMessageCount: projectedMessages.length,
            isCompactedProjection,
            ...(activeCoveredThroughTurn !== undefined
              ? { coveredThroughTurn: activeCoveredThroughTurn }
              : {})
          };

          const buildLlmRequestPayload = (
            requestSnapshot?: RedactedRequestSnapshot
          ): Extract<AgentEventPayload, { type: 'turn.llm_request' }> => ({
            type: 'turn.llm_request',
            turn,
            estimatedInputTokens,
            calibrationFactor: tokenEstimator.alpha,
            cacheBreakpoints: [...activeSysCtx.breakpoints],
            modelId: input.model.id,
            effectiveContextLimit: input.model.effectiveContextLimit,
            triggerThreshold,
            projection: projectionTelemetry,
            ...(requestSnapshot !== undefined ? { requestSnapshot } : {})
          });
          let llmRequestEmitted = false;

          const inferenceRequest: InferenceRequest = {
            model: input.model,
            systemPrompt: activeSysCtx.flatPrompt,
            systemSegments: cloneSegmentsSnapshot(activeSysCtx.segments),
            messages: repairOrphanToolCalls(projectedMessages).messages,
            tools: sortedToolDefinitions,
            ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
            ...(input.maxOutputTokens !== undefined
              ? { maxOutputTokens: input.maxOutputTokens }
              : {}),
            ...(input.reasoningEffort !== undefined
              ? { reasoningEffort: input.reasoningEffort }
              : {}),
            ...(input.signal !== undefined ? { signal: input.signal } : {})
          };

          let currentThinkingBlock: ThinkingContentBlock | undefined;
          let currentTextBlock: { type: 'text'; text: string } | undefined;

          try {
            for await (const chunk of this.deps.provider.streamInference(inferenceRequest)) {
              if (input.signal?.aborted) {
                await persistPartialOrRollbackOnStop(turn, assistantBlocks);
                yield await emit({
                  type: 'run.finished',
                  status: 'aborted',
                  totalUsage: { ...totalUsage }
                });
                return;
              }

              if (chunk.type !== 'request_snapshot' && !llmRequestEmitted) {
                llmRequestEmitted = true;
                yield await emit(buildLlmRequestPayload());
              }

              switch (chunk.type) {
                case 'request_snapshot': {
                  const snapshot: RedactedRequestSnapshot = {
                    url: chunk.url,
                    headers: { ...chunk.headers },
                    body: { ...chunk.body }
                  };
                  await this.deps.trace.appendRawRecord?.({
                    type: 'request_snapshot',
                    projectId: input.projectId,
                    agentId: input.agentId,
                    runId: input.runId,
                    turn,
                    timestamp: Date.now(),
                    url: snapshot.url,
                    headers: snapshot.headers,
                    body: snapshot.body
                  });
                  if (!llmRequestEmitted) {
                    llmRequestEmitted = true;
                    yield await emit(buildLlmRequestPayload(snapshot));
                  }
                  break;
                }
                case 'thinking_delta': {
                  if (firstTokenMs === undefined) {
                    firstTokenMs = Date.now();
                  }
                  currentTextBlock = undefined;
                  if (!currentThinkingBlock) {
                    currentThinkingBlock = {
                      type: 'thinking',
                      thinking: '',
                      originProvider: input.model.provider,
                      originModelId: input.model.id
                    };
                    assistantBlocks.push(currentThinkingBlock);
                  }
                  currentThinkingBlock.thinking += chunk.delta;
                  if (chunk.providerOpaqueMeta !== undefined) {
                    const mergedMeta: NonNullable<ThinkingContentBlock['providerOpaqueMeta']> = {
                      ...currentThinkingBlock.providerOpaqueMeta
                    };
                    if (chunk.providerOpaqueMeta.signature !== undefined) {
                      mergedMeta.signature = chunk.providerOpaqueMeta.signature;
                    }
                    if (chunk.providerOpaqueMeta.thoughtSignature !== undefined) {
                      mergedMeta.thoughtSignature = chunk.providerOpaqueMeta.thoughtSignature;
                    }
                    if (chunk.providerOpaqueMeta.redactedPayload !== undefined) {
                      mergedMeta.redactedPayload = chunk.providerOpaqueMeta.redactedPayload;
                    }
                    currentThinkingBlock.providerOpaqueMeta = mergedMeta;
                  }
                  if (chunk.delta.length > 0) {
                    yield await emit({
                      type: 'message.delta',
                      turn,
                      channel: 'thinking',
                      delta: chunk.delta
                    });
                  }
                  break;
                }
                case 'text_delta': {
                  if (firstTokenMs === undefined) {
                    firstTokenMs = Date.now();
                  }
                  currentThinkingBlock = undefined;
                  if (!currentTextBlock) {
                    currentTextBlock = { type: 'text', text: '' };
                    assistantBlocks.push(currentTextBlock);
                  }
                  currentTextBlock.text += chunk.delta;
                  if (chunk.delta.length > 0) {
                    yield await emit({
                      type: 'message.delta',
                      turn,
                      channel: 'text',
                      delta: chunk.delta
                    });
                  }
                  break;
                }
                case 'tool_call_start': {
                  if (firstTokenMs === undefined) {
                    firstTokenMs = Date.now();
                  }
                  currentThinkingBlock = undefined;
                  currentTextBlock = undefined;
                  if (!pendingToolCalls.has(chunk.index)) {
                    toolCallOrder.push(chunk.index);
                  }
                  pendingToolCalls.set(chunk.index, {
                    index: chunk.index,
                    callId: chunk.callId,
                    toolName: chunk.toolName,
                    rawArgsChunks: [],
                    ended: false
                  });
                  break;
                }
                case 'tool_call_args_delta': {
                  const acc = pendingToolCalls.get(chunk.index);
                  if (acc) {
                    acc.rawArgsChunks.push(chunk.argsDelta);
                  }
                  break;
                }
                case 'tool_call_end': {
                  const acc = pendingToolCalls.get(chunk.index);
                  if (acc) {
                    acc.ended = true;
                  }
                  break;
                }
                case 'usage': {
                  turnUsage = {
                    inputTokens: chunk.usage.inputTokens || turnUsage.inputTokens,
                    cacheReadTokens: chunk.usage.cacheReadTokens || turnUsage.cacheReadTokens,
                    cacheWriteTokens: chunk.usage.cacheWriteTokens || turnUsage.cacheWriteTokens,
                    outputTokens: chunk.usage.outputTokens || turnUsage.outputTokens,
                    ...(chunk.usage.reasoningTokens !== undefined
                      ? { reasoningTokens: chunk.usage.reasoningTokens }
                      : turnUsage.reasoningTokens !== undefined
                        ? { reasoningTokens: turnUsage.reasoningTokens }
                        : {})
                  };
                  break;
                }
                case 'done': {
                  stopReason = chunk.stopReason;
                  if (chunk.error !== undefined) {
                    streamStopError = chunk.error;
                  }
                  break;
                }
              }
            }

            if (!llmRequestEmitted) {
              llmRequestEmitted = true;
              yield await emit(buildLlmRequestPayload());
            }

            break;
          } catch (err) {
            if (input.signal?.aborted) {
              await persistPartialOrRollbackOnStop(turn, assistantBlocks);
              yield await emit({
                type: 'run.finished',
                status: 'aborted',
                totalUsage: { ...totalUsage }
              });
              return;
            }

            if (!llmRequestEmitted) {
              llmRequestEmitted = true;
              yield await emit(buildLlmRequestPayload());
            }

            if (err instanceof ContextOverflowError && healAttempt < MAX_OVERFLOW_HEAL_ATTEMPTS) {
              const beforeHealTokens = tokenEstimator.estimateMessages(
                projectedMessages,
                activeSysCtx.flatPrompt,
                sortedToolDefinitions
              );

              const emergencyArchive = emergencyArchiveToolOutputs(
                projectedMessages,
                artifactDir,
                artifactMaxBytes,
                artifactMaxFiles
              );
              if (emergencyArchive.warnings.length > 0) {
                await this.deps.trace.appendRawRecord?.({
                  type: 'artifact_archive_warning',
                  projectId: input.projectId,
                  agentId: input.agentId,
                  runId: input.runId,
                  turn,
                  timestamp: Date.now(),
                  warnings: emergencyArchive.warnings
                });
              }
              if (emergencyArchive.archivedCount > 0 && healAttempt === 0) {
                yield await emit({
                  type: 'context.healed',
                  turn,
                  recoveryDetail: `Emergency Tier-1 archive compressed ${emergencyArchive.archivedCount} tool output(s), reclaiming ${emergencyArchive.reclaimedChars} chars.`
                });
                continue;
              }

              const tightenedRatio = Math.max(
                0.05,
                tier2TailBudgetRatio / Math.pow(2, healAttempt + 1)
              );
              const projectionSource =
                activeCoveredPrefixLen > 0 && activeCoveredPrefixLen < messages.length
                  ? messages.slice(activeCoveredPrefixLen)
                  : projectedMessages.filter((m) => !isOnlySyntheticResumeMessage([m]));
              const emergencyCompact = await applyTier2ProjectionCompaction({
                sourceMessages: projectionSource,
                basePrefixLen: activeCoveredPrefixLen,
                previousCard: activeStateCard,
                turn,
                beforeTokens: beforeHealTokens,
                tailBudgetRatio: tightenedRatio,
                forceCompact: true
              });
              if (
                emergencyCompact.compacted &&
                emergencyCompact.stateCard !== undefined &&
                emergencyCompact.projectedMessages !== undefined &&
                emergencyCompact.sysCtx !== undefined
              ) {
                projectedMessages = projectMultimodalMessagesForModel({
                  messages: emergencyCompact.projectedMessages,
                  model: input.model,
                  tokenEstimator,
                  systemPrompt: emergencyCompact.sysCtx.flatPrompt,
                  tools: sortedToolDefinitions
                }).messages;
                activeSysCtx = emergencyCompact.sysCtx;
                activeStateCard = emergencyCompact.stateCard;
                activeCoveredPrefixLen = emergencyCompact.coveredPrefixLen ?? activeCoveredPrefixLen;
                activeCoveredThroughTurn = emergencyCompact.coveredThroughTurn;
                isCompactedProjection = true;
                yield await emit({
                  type: 'context.compacted',
                  beforeTokens: beforeHealTokens,
                  afterTokens: emergencyCompact.afterTokens,
                  stateCard: emergencyCompact.stateCard,
                  ...(emergencyCompact.previousStateCard !== undefined
                    ? { previousStateCard: emergencyCompact.previousStateCard }
                    : {})
                });
                yield await emit({
                  type: 'context.healed',
                  turn,
                  recoveryDetail: `Emergency Tier-1+Tier-2 compaction reduced context from ${beforeHealTokens} to ${emergencyCompact.afterTokens} tokens (Gen ${emergencyCompact.stateCard.compactionGeneration}).`
                });
                continue;
              }

              const evictionDetail = evictOldestMessageGroup(
                projectedMessages,
                emergencyArchive.archivedCount,
                healAttempt
              );
              if (evictionDetail !== undefined) {
                isCompactedProjection = true;
                yield await emit({
                  type: 'context.healed',
                  turn,
                  recoveryDetail: evictionDetail
                });
                continue;
              }

              if (emergencyArchive.archivedCount > 0) {
                yield await emit({
                  type: 'context.healed',
                  turn,
                  recoveryDetail: `Emergency Tier-1 archive compressed ${emergencyArchive.archivedCount} tool output(s), reclaiming ${emergencyArchive.reclaimedChars} chars.`
                });
                continue;
              }
            }

            // Preserve any partial text/thinking streamed before a mid-stream error (`P1-14`)
            if (assistantBlocks.length > 0) {
              await persistPartialOrRollbackOnStop(turn, assistantBlocks);
            }
            throw err;
          }
        }

        // Update cumulative usage & calibrate DynamicTokenEstimator via EMA
        addUsage(totalUsage, turnUsage);
        const actualInputTokens =
          turnUsage.inputTokens > 0
            ? turnUsage.inputTokens
            : turnUsage.cacheReadTokens + turnUsage.cacheWriteTokens;
        if (actualInputTokens > 0 && rawEstimatedTokens > 0) {
          tokenEstimator.calibrate(rawEstimatedTokens, actualInputTokens);
        }

        const totalLatencyMs = Math.max(0, Date.now() - turnStartMs);
        const ttftMs =
          firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;

        yield await emit({
          type: 'turn.llm_response',
          turn,
          usage: { ...turnUsage },
          stopReason,
          ttftMs,
          totalLatencyMs
        });

        // `P1-14`: Guard abnormal stream termination BEFORE parsing or executing any partial tool calls.
        if (isAbnormalProviderStopReason(stopReason)) {
          await persistPartialOrRollbackOnStop(turn, assistantBlocks);
          const errorDetail =
            streamStopError !== undefined && streamStopError.trim().length > 0
              ? formatRuntimeErrorMessage(streamStopError)
              : `Provider terminated stream abnormally with stopReason "${stopReason}".`;
          yield await emit({
            type: 'run.finished',
            status: 'failed',
            totalUsage: { ...totalUsage },
            error: errorDetail
          });
          return;
        }

        // Parse accumulated streaming tool-call fragments with schema self-healing
        const parsedToolCalls: ParsedToolCall[] = [];
        for (const callIndex of toolCallOrder) {
          const acc = pendingToolCalls.get(callIndex);
          if (!acc) {
            continue;
          }
          const parsedCall = parseAccumulatedToolCall(acc);
          parsedToolCalls.push(parsedCall);
          const toolCallBlock: ToolCallContentBlock = {
            type: 'tool_call',
            callId: parsedCall.callId,
            toolName: parsedCall.toolName,
            args: parsedCall.args,
            rawArgumentsJson: parsedCall.rawArgumentsJson
          };
          assistantBlocks.push(toolCallBlock);
        }

        if (assistantBlocks.length > 0) {
          messages.push({
            id: `${input.runId}_msg_assistant_${turn}`,
            role: 'assistant',
            turnIndex: turn,
            blocks: assistantBlocks,
            createdAt: Date.now(),
            originProvider: input.model.provider,
            originModelId: input.model.id
          });
          runProducedAssistantOutput = true;
          await markMessagesMutatedAndNotify();
        }

        // No tool calls -> phase delivery complete
        if (parsedToolCalls.length === 0) {
          await flushFinalMessagesIfNeeded();
          yield await emit({
            type: 'run.finished',
            status: 'completed',
            totalUsage: { ...totalUsage }
          });
          return;
        }

        const baseToolCtx: ToolExecutionContext = {
          projectId: input.projectId,
          agentId: input.agentId,
          runId: input.runId,
          workspaceRoot: input.workspaceRoot,
          artifactDir,
          snapshotDir,
          fileHashTracker,
          ...(input.fileLease !== undefined ? { fileLease: input.fileLease } : {}),
          ...(input.signal !== undefined ? { signal: input.signal } : {})
        };

        const effectivePermissionPolicy =
          input.permissionPolicy ?? this.options.permissionPolicy;
        const effectiveSessionAllowRules =
          input.sessionAllowRules ?? this.options.sessionAllowRules ?? new Set<string>();
        const effectiveOnSessionAllowRulesChanged =
          input.onSessionAllowRulesChanged ?? this.options.onSessionAllowRulesChanged;

        const scheduleResult = yield* scheduleToolCalls({
          projectId: input.projectId,
          agentId: input.agentId,
          runId: input.runId,
          parsedToolCalls,
          toolMap,
          sortedToolDefinitions,
          baseToolCtx,
          verificationHooks: this.deps.verificationHooks,
          permissionPolicy: effectivePermissionPolicy,
          sessionAllowRules: effectiveSessionAllowRules,
          ...(effectiveOnSessionAllowRulesChanged !== undefined
            ? { onSessionAllowRulesChanged: effectiveOnSessionAllowRulesChanged }
            : {}),
          approvalHandler: this.options.approvalHandler,
          userChoiceHandler: this.options.userChoiceHandler,
          doomLoop,
          previewChars,
          diffPreviewChars,
          signal: input.signal,
          emit
        });

        if (scheduleResult.aborted) {
          await ensureCompleteToolResults(
            turn,
            parsedToolCalls,
            scheduleResult.toolResultBlocks,
            'TOOL_EXECUTION_ABORTED'
          );
          yield await emit({
            type: 'run.finished',
            status: 'aborted',
            totalUsage: { ...totalUsage }
          });
          return;
        }

        if (scheduleResult.pauseDetail !== undefined) {
          await ensureCompleteToolResults(
            turn,
            parsedToolCalls,
            scheduleResult.toolResultBlocks,
            'TOOL_EXECUTION_PAUSED'
          );
          await flushFinalMessagesIfNeeded();
          yield await emit({
            type: 'run.paused',
            reason: 'doom_loop',
            detail: scheduleResult.pauseDetail
          });
          return;
        }

        messages.push({
          id: `${input.runId}_msg_tool_${turn}`,
          role: 'tool',
          turnIndex: turn,
          blocks: scheduleResult.toolResultBlocks,
          createdAt: Date.now()
        });
        await markMessagesMutatedAndNotify();
      }
    } catch (err) {
      if (
        !runProducedAssistantOutput &&
        currentUserMessageId !== undefined &&
        rollbackCandidateMessages !== undefined &&
        rollbackCandidateMessages.at(-1)?.id === currentUserMessageId
      ) {
        rollbackCandidateMessages.pop();
        await notifyRollbackMessages?.().catch(() => {});
      }

      if (input.signal?.aborted) {
        yield await emit({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      yield await emit({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: formatRuntimeErrorMessage(err)
      });
    }
  }

  private async loadProjectRulesChain(
    workspaceRoot: string,
    activeSubPath?: string
  ): Promise<string[]> {
    if (this.deps.anchors.loadHierarchicalProjectRules !== undefined) {
      const rules = await this.deps.anchors.loadHierarchicalProjectRules(
        workspaceRoot,
        activeSubPath
      );
      return rules.map((r) => r.trim()).filter((r) => r.length > 0);
    }

    const singleRule = await this.deps.anchors.loadProjectRules?.(workspaceRoot);
    if (singleRule !== undefined && singleRule.trim().length > 0) {
      return [singleRule.trim()];
    }
    return [];
  }

  private async resolveCollabGroupSnapshot(
    projectId: string,
    agentId: string,
    groupId?: string,
    explicitSnapshot?: string
  ): Promise<string | undefined> {
    if (explicitSnapshot !== undefined) {
      const trimmed = explicitSnapshot.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }

    if (groupId !== undefined && groupId.trim().length > 0) {
      const loaded = await this.deps.anchors.loadCollabGroupSnapshot?.(projectId, agentId);
      if (loaded !== undefined && loaded.trim().length > 0) {
        return loaded.trim();
      }
    }

    return undefined;
  }

  private async resolveKnowledgeCatalogSummary(
    projectId: string,
    allowedTiers?: readonly AccessClearanceTier[]
  ): Promise<string | undefined> {
    const explicit = this.deps.knowledgeCatalogSummary?.trim();
    if (explicit !== undefined && explicit.length > 0) {
      return explicit;
    }

    if (
      this.deps.knowledge?.buildCatalogMap !== undefined &&
      allowedTiers !== undefined &&
      allowedTiers.length > 0
    ) {
      const built = await this.deps.knowledge.buildCatalogMap(projectId, allowedTiers);
      const trimmed = built.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }

    return undefined;
  }

  private resolveArtifactDir(input: AgentRunInput): string {
    if (this.options.resolveArtifactDir) {
      return this.options.resolveArtifactDir(input);
    }
    if (this.options.artifactDir) {
      return this.options.artifactDir;
    }
    return path.join(input.workspaceRoot, '.trace', 'artifacts');
  }

  private resolveSnapshotDir(input: AgentRunInput): string {
    if (this.options.resolveSnapshotDir) {
      return this.options.resolveSnapshotDir(input);
    }
    if (this.options.snapshotDir) {
      return this.options.snapshotDir;
    }
    return path.join(input.workspaceRoot, '.trace', 'snapshots', input.runId);
  }
}
