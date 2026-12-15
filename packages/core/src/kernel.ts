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
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolResultContentBlock,
  type TraceRecorder,
  type UiOpenUrlAction,
  type UserChoiceAnswer,
  type UserChoiceRequest
} from '@fugue/protocol';
import {
  buildToolPermissionRuleKey,
  evaluateToolPermission,
  type ToolPermissionEvaluation
} from '@fugue/tools';
import {
  buildStructuredToolClueStub,
  DEFAULT_ARTIFACT_MAX_BYTES,
  DEFAULT_ARTIFACT_MAX_FILES,
  isArchivedToolStub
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
  DoomLoopDetector,
  type DoomLoopAction,
  type DoomLoopDetectorOptions
} from './doom-loop.js';
import { DynamicTokenEstimator } from './token-estimator.js';

export const DEFAULT_SYSTEM_PROMPT = [
  'You are Fugue, a transparent, zero-black-box AI engineering assistant.',
  'Use the registered sandboxed tools carefully, inspect errors thoroughly before retrying, and adhere strictly to workspace rules and user constraints.',
  'Prefer list_dir, find_files, read_file, and search_files for read-only repository exploration before using run_shell.',
  'For mathematical formulas and equations, use standard LaTeX ($...$ inline and $$...$$ for display blocks).',
  'Only call web_search, web_fetch, or open_url when live web information or opening a page is actually needed. Only call ask_user_choice when genuine multi-option ambiguity blocks progress.',
  'When swarm_* tools are available, decompose complex multi-track work into parallel workers with clear boundaries, coordinate via the board, and synthesize the verified result.'
].join('\n');

export const GENERAL_CHAT_SYSTEM_PROMPT = [
  'You are Fugue, a helpful, concise, and transparent AI assistant.',
  'Answer directly in the user\'s language without inventing workspace files, tools, or knowledge bases that are not registered.',
  'For general Q&A, writing, or math, answer immediately without calling unnecessary tools; use standard LaTeX ($...$ inline and $$...$$ for display blocks).',
  'When up-to-date web facts, documentation, or opening a page are needed, use web_search, web_fetch, or open_url.',
  'When a request has genuine multi-option ambiguity that requires a user decision before proceeding, call ask_user_choice with concise options.',
  'When Swarm mode is active and swarm_* tools are available, coordinate specialized parallel workers on the board and deliver a synthesized answer.'
].join('\n');

const GENERAL_WORKSPACE_PROJECT_ID = '__general__';

const COMPACT_RESUME_PREFIX = '[Session compacted into Tier-2 Anchored State Card';
const DEFAULT_OUTPUT_PREVIEW_CHARS = 400;
export const DEFAULT_DIFF_PREVIEW_CHARS = 1_500;
const DEFAULT_TIER1_HOT_TURNS = 6;
const DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD = 3_000;
const EMERGENCY_ARCHIVE_CHAR_THRESHOLD = 300;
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
  activeSubPath?: string;
  systemPrompt?: string;
  /** Optional user-defined global instructions appended deterministically to Segment 1. */
  customInstructions?: string;
  collabGroupSnapshot?: string;
  knowledgeAllowedTiers?: AccessClearanceTier[];
  previousCard?: AnchoredStateCard;
  tokenEstimator?: DynamicTokenEstimator;
  seq?: number;
  signal?: AbortSignal;
}

export interface CompactSessionResult {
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

export interface ApprovalRequest {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface ApprovalDecision {
  approved: boolean;
  feedback?: string;
  /** When true, remembers the approved permission rule for the rest of this session. */
  rememberForSession?: boolean;
}

export type ApprovalHandler = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export type UserChoiceHandler = (req: UserChoiceRequest) => Promise<UserChoiceAnswer>;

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

interface PendingToolCallAccumulator {
  index: number;
  callId: string;
  toolName: string;
  rawArgsChunks: string[];
  ended: boolean;
}

interface ParsedToolCall {
  index: number;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  rawArgumentsJson: string;
  schemaError?: string;
}

interface ToolCallExecutionOutcome {
  call: ParsedToolCall;
  toolResult: ToolResultContentBlock;
  durationMs: number;
  doomArgs: Record<string, unknown>;
}

interface AssembledSystemContext {
  segments: SystemPromptSegment[];
  flatPrompt: string;
  breakpoints: number[];
}

class InlineEventQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<() => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    this.items.push(item);
    const waiter = this.waiters.shift();
    waiter?.();
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.();
    }
  }

  async *drain(): AsyncGenerator<T> {
    while (true) {
      while (this.items.length > 0) {
        const next = this.items.shift()!;
        yield next;
      }
      if (this.closed) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }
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

function truncatePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const safeLimit = Math.max(16, maxChars);
  return `${text.slice(0, safeLimit - 3)}...`;
}

function redactKeyFragments(text: string): string {
  return text
    .replace(/\b(?:sk-[A-Za-z0-9*_.-]{8,}|AIza[A-Za-z0-9*_.-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9*_.-]{8,}/gi, '$1[REDACTED_KEY]');
}

function formatErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactKeyFragments(raw);
}

function buildGlobalStaticPrompt(
  basePrompt: string,
  model: Pick<ModelProfile, 'id' | 'displayName'>,
  customInstructions?: string
): string {
  const trimmed = basePrompt.trim();
  const displayName = model.displayName?.trim();
  const modelLabel =
    displayName && displayName.length > 0 && displayName !== model.id
      ? `${displayName} (${model.id})`
      : model.id;
  const runtimeLine = `Active Runtime Model: ${modelLabel}`;
  const corePrompt =
    trimmed.length === 0
      ? runtimeLine
      : trimmed.includes('Active Runtime Model:')
        ? trimmed
        : `${trimmed}\n${runtimeLine}`;
  const trimmedInstructions = customInstructions?.trim() ?? '';
  if (trimmedInstructions.length === 0) {
    return corePrompt;
  }
  return `${corePrompt}\n\n## User Instructions\n${trimmedInstructions}`;
}

function dedupeConstraints(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sortToolDefinitionsDeterministically(tools: readonly SandboxedTool[]): ToolDefinition[] {
  return tools
    .map((tool) => tool.definition)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function cloneContentBlock(block: ContentBlock): ContentBlock {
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

function cloneMessagesSnapshot(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  return messages.map((msg) => ({
    id: msg.id,
    role: msg.role,
    turnIndex: msg.turnIndex,
    blocks: msg.blocks.map(cloneContentBlock),
    createdAt: msg.createdAt,
    ...(msg.originProvider !== undefined ? { originProvider: msg.originProvider } : {}),
    ...(msg.originModelId !== undefined ? { originModelId: msg.originModelId } : {})
  }));
}

function cloneSegmentsSnapshot(segments: readonly SystemPromptSegment[]): SystemPromptSegment[] {
  return segments.map((segment) => ({
    id: segment.id,
    content: segment.content,
    cacheable: segment.cacheable
  }));
}

function cloneAnchoredStateCard(card: AnchoredStateCard): AnchoredStateCard {
  return {
    compactionGeneration: card.compactionGeneration,
    slot1_goalAndHardConstraintsRef: [...card.slot1_goalAndHardConstraintsRef],
    slot2_architecturalConsensus: [...card.slot2_architecturalConsensus],
    slot3_modifiedFilesLedger: card.slot3_modifiedFilesLedger.map((entry) => ({
      path: entry.path,
      symbolsChanged: [...entry.symbolsChanged],
      changeSummary: entry.changeSummary
    })),
    slot4_ruledOutHypothesesAndFixes: card.slot4_ruledOutHypothesesAndFixes.map((entry) => ({
      issue: entry.issue,
      failedAttempt: entry.failedAttempt,
      rootCauseOrResolution: entry.rootCauseOrResolution
    })),
    slot5_keyUserDirectivesVerbatim: [...card.slot5_keyUserDirectivesVerbatim],
    slot6_currentActiveFocus: card.slot6_currentActiveFocus,
    slot7_pendingNextSteps: [...card.slot7_pendingNextSteps],
    ...(card.coveredThroughTurn !== undefined
      ? { coveredThroughTurn: card.coveredThroughTurn }
      : {}),
    ...(card.topicCue !== undefined ? { topicCue: card.topicCue } : {})
  };
}

function pickStringArg(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function splitDiffLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function truncateDiffPreview(diff: string, maxChars: number): string {
  if (diff.length <= maxChars) {
    return diff;
  }
  const suffix = '\n... [diff truncated]';
  const budget = Math.max(32, maxChars - suffix.length);
  return `${diff.slice(0, budget)}${suffix}`;
}

/**
 * Generates bounded unified diff metadata (`filePath` and `diffPreview`) for successful
 * `edit_file` and `write_file` invocations to feed Layer 1 Diff Review panels directly.
 */
export function buildToolDiffMetadata(
  toolName: string,
  args: Record<string, unknown>,
  maxChars: number = DEFAULT_DIFF_PREVIEW_CHARS
): { filePath?: string; diffPreview?: string } {
  if (toolName !== 'edit_file' && toolName !== 'write_file') {
    return {};
  }

  const rawPath = pickStringArg(args, ['path', 'filePath', 'file_path']);
  if (rawPath === undefined || rawPath.trim().length === 0) {
    return {};
  }
  const filePath = rawPath.trim();

  if (toolName === 'edit_file') {
    const oldText = pickStringArg(args, ['oldString', 'old_string', 'target']);
    const newText = pickStringArg(args, ['newString', 'new_string', 'replacement']);
    if (oldText === undefined && newText === undefined) {
      return { filePath };
    }

    const oldLines = splitDiffLines(oldText ?? '');
    const newLines = splitDiffLines(newText ?? '');
    const diffLines: string[] = [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
      ...oldLines.map((line) => `-${line}`),
      ...newLines.map((line) => `+${line}`)
    ];
    return {
      filePath,
      diffPreview: truncateDiffPreview(diffLines.join('\n'), maxChars)
    };
  }

  const content = pickStringArg(args, ['content', 'text']);
  if (content === undefined) {
    return { filePath };
  }

  const newLines = splitDiffLines(content);
  const diffLines: string[] = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${newLines.length} @@`,
    ...newLines.map((line) => `+${line}`)
  ];
  return {
    filePath,
    diffPreview: truncateDiffPreview(diffLines.join('\n'), maxChars)
  };
}

function buildToolFinishedPayload(
  outcome: ToolCallExecutionOutcome,
  previewChars: number,
  diffPreviewChars: number
): Extract<AgentEventPayload, { type: 'tool.finished' }> {
  const ok = !outcome.toolResult.isError;
  const diffMeta = ok
    ? buildToolDiffMetadata(outcome.call.toolName, outcome.call.args, diffPreviewChars)
    : {};

  return {
    type: 'tool.finished',
    callId: outcome.call.callId,
    toolName: outcome.call.toolName,
    ok,
    outputPreview: truncatePreview(outcome.toolResult.content, previewChars),
    ...(outcome.toolResult.archivedArtifactPath !== undefined
      ? { archivedArtifactPath: outcome.toolResult.archivedArtifactPath }
      : {}),
    durationMs: outcome.durationMs,
    ...(diffMeta.filePath !== undefined ? { filePath: diffMeta.filePath } : {}),
    ...(diffMeta.diffPreview !== undefined ? { diffPreview: diffMeta.diffPreview } : {})
  };
}

function buildToolCallArgsLookup(
  messages: readonly CanonicalMessage[]
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const msg of messages) {
    if (msg.role !== 'assistant') {
      continue;
    }
    for (const block of msg.blocks) {
      if (block.type === 'tool_call') {
        map.set(block.callId, block.args);
      }
    }
  }
  return map;
}

function isOnlySyntheticResumeMessage(deltaMessages: readonly CanonicalMessage[]): boolean {
  if (deltaMessages.length !== 1) {
    return false;
  }
  const only = deltaMessages[0];
  if (only === undefined || only.role !== 'user' || only.blocks.length !== 1) {
    return false;
  }
  const block = only.blocks[0];
  return block?.type === 'text' && block.text.startsWith(COMPACT_RESUME_PREFIX);
}

function ensureLeadingUserAfterCompaction(
  retainedMessages: readonly CanonicalMessage[],
  runId: string,
  compactionGeneration: number,
  turnIndex: number
): CanonicalMessage[] {
  const cloned = cloneMessagesSnapshot(retainedMessages);
  if (cloned.length > 0 && cloned[0]?.role === 'user') {
    return cloned;
  }

  const bridgeMsg: CanonicalMessage = {
    id: `${runId}_compact_resume_gen_${compactionGeneration}`,
    role: 'user',
    turnIndex,
    blocks: [
      {
        type: 'text',
        text: `${COMPACT_RESUME_PREFIX} (Gen ${compactionGeneration}). Continue executing pending steps while honoring Tier-0 hard constraints.]`
      }
    ],
    createdAt: Date.now()
  };
  return [bridgeMsg, ...cloned];
}

function parseAccumulatedToolCall(acc: PendingToolCallAccumulator): ParsedToolCall {
  const rawArgumentsJson = acc.rawArgsChunks.join('');
  const trimmed = rawArgumentsJson.trim();

  if (trimmed.length === 0) {
    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: {},
      rawArgumentsJson
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawArgumentsJson);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const actualType = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
      return {
        index: acc.index,
        callId: acc.callId,
        toolName: acc.toolName,
        args: {},
        rawArgumentsJson,
        schemaError: `TOOL_ARG_SCHEMA_ERROR: Arguments for tool "${acc.toolName}" must be a JSON object, but got ${actualType}. Please fix the arguments and retry.`
      };
    }

    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: parsed as Record<string, unknown>,
      rawArgumentsJson
    };
  } catch (err) {
    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: {},
      rawArgumentsJson,
      schemaError: `TOOL_ARG_SCHEMA_ERROR: Invalid JSON arguments for tool "${acc.toolName}" (${formatErrorMessage(err)}). Please fix the JSON syntax/escaping and re-invoke the tool.`
    };
  }
}

function appendDoomLoopReminder(block: ToolResultContentBlock): ToolResultContentBlock {
  const reminder = [
    '',
    `[SYSTEM REMINDER - DOOM LOOP WARNING]: Tool "${block.toolName}" has failed 3 consecutive times with identical arguments.`,
    'Stop repeating the same failing call. Re-examine the error output, change your hypothesis, or inspect different context before retrying.'
  ].join('\n');

  return {
    ...block,
    content: `${block.content}${reminder}`
  };
}

/**
 * Layer 3 Native Agent Runtime Kernel.
 *
 * Implements an unbounded streaming turn loop strictly against `@fugue/protocol`
 * contracts with:
 * - Zero hard turn or cost caps
 * - 4-segment byte-aligned prompt-caching prefix assembly (`systemSegments`)
 * - 4-tier anti-drift context engine (Tier-0 verbatim anchors, Tier-1 sliding archival,
 *   Tier-2 7-slot incremental state card merger + re-hydration, Tier-3 overflow healing)
 * - Deterministic PostToolVerificationHook pipeline feeding errors directly back to model
 * - Lossless multi-vendor ThinkingContentBlock.providerOpaqueMeta round-tripping
 * - Incremental tool-call JSON fragment assembly with TOOL_ARG_SCHEMA_ERROR self-healing
 * - Read-only parallel / mutating serial scheduling with ask_user approval gate
 * - Sliding-window DoomLoopDetector (3rd failure reminder, 4th failure graceful pause)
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
    const beforeTokens = tokenEstimator.estimateMessages(
      input.messages,
      flattenContextSegments(beforeSegments),
      sortedToolDefinitions
    );

    const split = findSafeCompactionSplit(input.messages, {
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
      focusInstruction: input.focusInstruction,
      readFileHeader,
      signal: input.signal
    });

    await this.deps.anchors.saveStateCard?.(input.projectId, sessionId, mergeResult.stateCard);

    const rehydratedSection = formatRehydratedFilesSection(mergeResult.rehydratedFiles);
    const retainedMessages = ensureLeadingUserAfterCompaction(
      split.retainedMessages,
      input.runId,
      mergeResult.stateCard.compactionGeneration,
      input.messages[input.messages.length - 1]?.turnIndex ?? 0
    );

    const systemSegments = assembleContextSegments({
      globalStaticPrompt,
      projectRules,
      goalAnchor,
      knowledgeCatalogSummary,
      collabGroupSnapshot,
      stateCard: mergeResult.stateCard,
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
        stateCard: cloneAnchoredStateCard(mergeResult.stateCard),
        ...(priorCardSnapshot !== undefined ? { previousStateCard: priorCardSnapshot } : {})
      }
    });
    await this.deps.trace.appendEvent(event);

    return {
      stateCard: mergeResult.stateCard,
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

      // Load or persist Tier-0 Session Goal Anchor (append-only verbatim hard constraints).
      // In general_chat mode, avoid freezing casual greetings (e.g. "你好") as a permanent
      // Tier-0 objective unless explicit hardConstraints are provided.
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

      // Load hierarchical project rules, Tier-0 collab snapshot (on-demand), KB catalog map, & historical Tier-2 state card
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
      // Pre-seeded or manual /compact state cards without a window-projection boundary stay mounted
      // in Segment 3 even when full canonical history fits, whereas window-scoped projections are
      // resolved dynamically per model effectiveContextLimit.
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
      const messages: CanonicalMessage[] = input.initialMessages
        ? cloneMessagesSnapshot(input.initialMessages)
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
        blocks: [{ type: 'text', text: input.userPrompt }],
        createdAt: Date.now()
      };
      messages.push(userMessage);
      await markMessagesMutatedAndNotify();

      yield await emit({
        type: 'message.user',
        turn: userTurnIndex,
        messageId: userMessage.id,
        text: input.userPrompt,
        source: input.userMessageSource ?? 'user'
      });

      const persistPartialOrRollbackOnAbort = async (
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
          await persistPartialOrRollbackOnAbort(turn, []);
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

        // Tier-1 zero-LLM-cost sliding-window archival into bounded content-addressed Clue Stubs
        const archiveStats = this.archiveColdToolOutputs(
          messages,
          turn,
          tier1HotTurns,
          tier1CharThreshold,
          artifactDir,
          artifactMaxBytes,
          artifactMaxFiles
        );
        if (archiveStats.archivedCallIds.length > 0) {
          await markMessagesMutatedAndNotify();
          yield await emit({
            type: 'context.archived',
            archivedCallIds: archiveStats.archivedCallIds,
            reclaimedChars: archiveStats.reclaimedChars
          });
        }

        // Non-destructive adaptive per-model context projection:
        // If full canonical ledger fits under input.model's sweet-spot threshold, project verbatim;
        // otherwise reuse or incrementally update a window-scoped AnchoredStateCard projection
        // WITHOUT deleting or mutating canonicalMessages.
        let projectedMessages: CanonicalMessage[] = cloneMessagesSnapshot(messages);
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

        if (shouldTriggerTier2Compaction(fullCanonicalTokens, input.model)) {
          const cached = projectionCache.get(sessionId, input.model.effectiveContextLimit);
          const cacheValid =
            cached !== undefined &&
            cached.coveredPrefixLen > 0 &&
            cached.coveredPrefixLen <= messages.length &&
            messages[cached.coveredPrefixLen - 1]?.id === cached.lastCoveredMessageId;

          if (cacheValid) {
            const tailSlice = messages.slice(cached.coveredPrefixLen);
            const cachedRehydrated = formatRehydratedFilesSection(cached.rehydratedFiles);
            const cachedSysCtx = buildSystemContext(
              cached.stateCard,
              cachedRehydrated !== undefined ? [cachedRehydrated] : []
            );
            const cachedProjected = ensureLeadingUserAfterCompaction(
              tailSlice,
              'projection',
              cached.stateCard.compactionGeneration,
              cached.coveredThroughTurn
            );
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
                projectedMessages = compactOutcome.projectedMessages;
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
              projectedMessages = compactOutcome.projectedMessages;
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
        let turnUsage = createEmptyUsage();
        let assistantBlocks: ContentBlock[] = [];
        let pendingToolCalls = new Map<number, PendingToolCallAccumulator>();
        let toolCallOrder: number[] = [];
        let rawEstimatedTokens = 0;

        for (let healAttempt = 0; ; healAttempt += 1) {
          turnStartMs = Date.now();
          firstTokenMs = undefined;
          stopReason = 'end_turn';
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
            messages: cloneMessagesSnapshot(projectedMessages),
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
                await persistPartialOrRollbackOnAbort(turn, assistantBlocks);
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
                  break;
                }
              }
            }

            // Ensure turn.llm_request is emitted even if provider yielded zero chunks
            if (!llmRequestEmitted) {
              llmRequestEmitted = true;
              yield await emit(buildLlmRequestPayload());
            }

            // Inference succeeded — break out of Tier-3 healing loop
            break;
          } catch (err) {
            if (input.signal?.aborted) {
              await persistPartialOrRollbackOnAbort(turn, assistantBlocks);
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

              // Step 1: Zero-LLM-cost aggressive Tier-1 archival strictly on projectedMessages
              const emergencyArchive = this.emergencyArchiveToolOutputs(
                projectedMessages,
                artifactDir,
                artifactMaxBytes,
                artifactMaxFiles
              );
              if (emergencyArchive.archivedCount > 0 && healAttempt === 0) {
                yield await emit({
                  type: 'context.healed',
                  turn,
                  recoveryDetail: `Emergency Tier-1 archive compressed ${emergencyArchive.archivedCount} tool output(s), reclaiming ${emergencyArchive.reclaimedChars} chars.`
                });
                continue;
              }

              // Step 2: Tighten hot tail budget & invoke non-destructive Tier-2 projection compaction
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
                projectedMessages = emergencyCompact.projectedMessages;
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

              // Step 3: Last-resort pair-preserving eviction strictly on projectedMessages (canonical ledger stays intact)
              const evictionDetail = this.evictOldestMessageGroup(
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
          if (stopReason === 'error') {
            if (!runProducedAssistantOutput && messages.at(-1)?.id === userMessage.id) {
              messages.pop();
              await markMessagesMutatedAndNotify();
            } else {
              await flushFinalMessagesIfNeeded();
            }
            yield await emit({
              type: 'run.finished',
              status: 'failed',
              totalUsage: { ...totalUsage },
              error: 'Provider terminated stream with stopReason "error".'
            });
            return;
          }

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

        const createCallToolCtx = (
          callId: string,
          inlineQueue: InlineEventQueue<AgentEventPayload>
        ): ToolExecutionContext => {
          const userChoiceHandler = this.options.userChoiceHandler;
          const emitUiAction = (action: UiOpenUrlAction): void => {
            inlineQueue.push({
              type: 'ui.open_url',
              url: action.url,
              target: action.target,
              ...(action.title !== undefined ? { title: action.title } : {})
            });
          };
          if (!userChoiceHandler) {
            return {
              ...baseToolCtx,
              emitUiAction
            };
          }
          return {
            ...baseToolCtx,
            emitUiAction,
            askUserChoice: async (req): Promise<UserChoiceAnswer> => {
              const fullReq: UserChoiceRequest = {
                projectId: input.projectId,
                agentId: input.agentId,
                runId: input.runId,
                callId,
                question: req.question,
                options: req.options.map((opt) => ({
                  id: opt.id,
                  label: opt.label,
                  ...(opt.description !== undefined ? { description: opt.description } : {})
                })),
                ...(req.allowMultiple !== undefined ? { allowMultiple: req.allowMultiple } : {}),
                ...(req.allowCustomInput !== undefined
                  ? { allowCustomInput: req.allowCustomInput }
                  : {})
              };

              inlineQueue.push({
                type: 'interaction.choice_requested',
                callId: fullReq.callId,
                question: fullReq.question,
                options: fullReq.options,
                ...(fullReq.allowMultiple !== undefined
                  ? { allowMultiple: fullReq.allowMultiple }
                  : {}),
                ...(fullReq.allowCustomInput !== undefined
                  ? { allowCustomInput: fullReq.allowCustomInput }
                  : {})
              });

              const abortSignal = input.signal;
              let answer: UserChoiceAnswer;
              try {
                if (abortSignal) {
                  if (abortSignal.aborted) {
                    answer = { selectedOptionIds: [], cancelled: true };
                  } else {
                    let onAbort!: () => void;
                    const abortedPromise = new Promise<UserChoiceAnswer>((resolve) => {
                      onAbort = () => resolve({ selectedOptionIds: [], cancelled: true });
                      abortSignal.addEventListener('abort', onAbort, { once: true });
                    });
                    try {
                      answer = await Promise.race([userChoiceHandler(fullReq), abortedPromise]);
                    } finally {
                      abortSignal.removeEventListener('abort', onAbort);
                    }
                  }
                } else {
                  answer = await userChoiceHandler(fullReq);
                }
              } catch (err) {
                inlineQueue.push({
                  type: 'interaction.choice_resolved',
                  callId: fullReq.callId,
                  selectedOptionIds: [],
                  cancelled: true
                });
                throw err;
              }

              inlineQueue.push({
                type: 'interaction.choice_resolved',
                callId: fullReq.callId,
                selectedOptionIds: [...answer.selectedOptionIds],
                ...(answer.customText !== undefined ? { customText: answer.customText } : {}),
                ...(answer.cancelled !== undefined ? { cancelled: answer.cancelled } : {})
              });

              return answer;
            }
          };
        };

        const effectivePermissionPolicy =
          input.permissionPolicy ?? this.options.permissionPolicy;
        const effectiveSessionAllowRules =
          input.sessionAllowRules ?? this.options.sessionAllowRules ?? new Set<string>();

        const resolveCallPermission = (
          tool: SandboxedTool,
          callArgs: Record<string, unknown>
        ): ToolPermissionEvaluation => {
          if (effectivePermissionPolicy !== undefined) {
            return evaluateToolPermission({
              toolName: tool.definition.name,
              defaultPermission: tool.definition.defaultPermission,
              isReadOnly: tool.definition.readOnly,
              args: callArgs,
              policy: effectivePermissionPolicy,
              sessionAllowRules: effectiveSessionAllowRules
            });
          }

          const ruleKey = buildToolPermissionRuleKey(tool.definition.name, callArgs);
          if (tool.definition.defaultPermission === 'deny') {
            return {
              decision: 'deny',
              reason: `Tool "${tool.definition.name}" is denied by policy.`,
              ruleKey
            };
          }
          if (tool.definition.defaultPermission === 'ask_user') {
            if (
              effectiveSessionAllowRules.has(ruleKey) ||
              effectiveSessionAllowRules.has(tool.definition.name)
            ) {
              return {
                decision: 'allow',
                reason: `Allowed by session rule "${ruleKey}".`,
                ruleKey
              };
            }
            return {
              decision: 'ask',
              reason: `Tool "${tool.definition.name}" requires user approval.`,
              ruleKey
            };
          }
          return {
            decision: 'allow',
            reason: 'Auto-allowed tool.',
            ruleKey
          };
        };

        const canExecuteInParallel =
          parsedToolCalls.length > 1 &&
          parsedToolCalls.every((call) => {
            if (call.schemaError !== undefined) {
              return true;
            }
            if (call.toolName === 'ask_user_choice') {
              return false;
            }
            const tool = toolMap.get(call.toolName);
            if (!tool) {
              return true;
            }
            if (!tool.definition.readOnly) {
              return false;
            }
            const perm = resolveCallPermission(tool, call.args);
            if (perm.decision === 'deny') {
              return false;
            }
            if (perm.decision === 'ask' && this.options.approvalHandler) {
              return false;
            }
            return true;
          });

        const toolResultBlocks: ToolResultContentBlock[] = [];
        let pauseDetail: string | undefined;

        if (canExecuteInParallel) {
          for (const call of parsedToolCalls) {
            if (call.schemaError !== undefined) {
              continue;
            }
            const tool = toolMap.get(call.toolName);
            if (!tool || tool.definition.defaultPermission === 'deny') {
              continue;
            }
            yield await emit({
              type: 'tool.started',
              callId: call.callId,
              toolName: call.toolName,
              args: { ...call.args }
            });
          }

          const parallelInlineQueue = new InlineEventQueue<AgentEventPayload>();
          const outcomesPromise = Promise.all(
            parsedToolCalls.map((call) =>
              this.executeSingleToolCall(
                call,
                toolMap,
                createCallToolCtx(call.callId, parallelInlineQueue)
              )
            )
          ).finally(() => {
            parallelInlineQueue.close();
          });

          for await (const inlinePayload of parallelInlineQueue.drain()) {
            yield await emit(inlinePayload);
          }

          const outcomes = await outcomesPromise;

          if (input.signal?.aborted) {
            await ensureCompleteToolResults(turn, parsedToolCalls, toolResultBlocks, 'TOOL_EXECUTION_ABORTED');
            yield await emit({
              type: 'run.finished',
              status: 'aborted',
              totalUsage: { ...totalUsage }
            });
            return;
          }

          for (const outcome of outcomes) {
            yield await emit(
              buildToolFinishedPayload(outcome, previewChars, diffPreviewChars)
            );

            const doomAction = doomLoop.observe(
              outcome.call.toolName,
              outcome.doomArgs,
              outcome.toolResult.isError
            );
            const finalBlock = this.applyDoomLoopAction(
              doomAction,
              outcome.toolResult,
              outcome.call.toolName,
              doomLoop.fingerprint(outcome.call.toolName, outcome.doomArgs)
            );
            toolResultBlocks.push(finalBlock.block);
            if (finalBlock.pauseDetail !== undefined && pauseDetail === undefined) {
              pauseDetail = finalBlock.pauseDetail;
            }
          }
        } else {
          // Strict serial approval and execution in model-declared order
          for (const call of parsedToolCalls) {
            if (input.signal?.aborted) {
              await ensureCompleteToolResults(turn, parsedToolCalls, toolResultBlocks, 'TOOL_EXECUTION_ABORTED');
              yield await emit({
                type: 'run.finished',
                status: 'aborted',
                totalUsage: { ...totalUsage }
              });
              return;
            }

            let outcome: ToolCallExecutionOutcome;

            if (call.schemaError !== undefined) {
              outcome = {
                call,
                toolResult: {
                  type: 'tool_result',
                  callId: call.callId,
                  toolName: call.toolName,
                  content: call.schemaError,
                  isError: true
                },
                durationMs: 0,
                doomArgs: { __rawArgumentsJson: call.rawArgumentsJson }
              };
            } else {
              const tool = toolMap.get(call.toolName);
              if (!tool) {
                const available = sortedToolDefinitions.map((d) => d.name).join(', ');
                outcome = {
                  call,
                  toolResult: {
                    type: 'tool_result',
                    callId: call.callId,
                    toolName: call.toolName,
                    content: `TOOL_NOT_FOUND_ERROR: Tool "${call.toolName}" is not registered. Available tools: [${available}].`,
                    isError: true
                  },
                  durationMs: 0,
                  doomArgs: call.args
                };
              } else {
                const perm = resolveCallPermission(tool, call.args);
                if (perm.decision === 'deny') {
                  outcome = {
                    call,
                    toolResult: {
                      type: 'tool_result',
                      callId: call.callId,
                      toolName: call.toolName,
                      content: `PERMISSION_DENIED: Tool "${call.toolName}" is denied by policy (${perm.reason}).`,
                      isError: true
                    },
                    durationMs: 0,
                    doomArgs: call.args
                  };
                } else {
                  let approved = true;
                  let denialFeedback: string | undefined;
                  const approvalStartMs = Date.now();

                  if (
                    perm.decision === 'ask' &&
                    this.options.approvalHandler !== undefined
                  ) {
                    yield await emit({
                      type: 'tool.approval_required',
                      callId: call.callId,
                      toolName: call.toolName,
                      args: { ...call.args }
                    });

                    const decision = await this.options.approvalHandler({
                      projectId: input.projectId,
                      agentId: input.agentId,
                      runId: input.runId,
                      callId: call.callId,
                      toolName: call.toolName,
                      args: { ...call.args }
                    });

                    if (input.signal?.aborted) {
                      yield await emit({
                        type: 'tool.approval_resolved',
                        callId: call.callId,
                        toolName: call.toolName,
                        approved: false,
                        feedback: 'Run aborted while awaiting approval.'
                      });
                      await ensureCompleteToolResults(turn, parsedToolCalls, toolResultBlocks, 'TOOL_EXECUTION_ABORTED');
                      yield await emit({
                        type: 'run.finished',
                        status: 'aborted',
                        totalUsage: { ...totalUsage }
                      });
                      return;
                    }

                    approved = decision.approved;
                    denialFeedback = decision.feedback;
                    if (approved && decision.rememberForSession) {
                      effectiveSessionAllowRules.add(perm.ruleKey);
                    }
                    yield await emit({
                      type: 'tool.approval_resolved',
                      callId: call.callId,
                      toolName: call.toolName,
                      approved,
                      ...(denialFeedback !== undefined && denialFeedback.trim().length > 0
                        ? { feedback: denialFeedback.trim() }
                        : {})
                    });
                  }

                  if (!approved) {
                    const feedbackNote =
                      denialFeedback !== undefined && denialFeedback.trim().length > 0
                        ? denialFeedback.trim()
                        : 'No feedback provided.';
                    outcome = {
                      call,
                      toolResult: {
                        type: 'tool_result',
                        callId: call.callId,
                        toolName: call.toolName,
                        content: `USER_APPROVAL_DENIED: Execution of tool "${call.toolName}" was rejected by user. Feedback: ${feedbackNote}`,
                        isError: true
                      },
                      durationMs: Math.max(0, Date.now() - approvalStartMs),
                      doomArgs: call.args
                    };
                  } else {
                    yield await emit({
                      type: 'tool.started',
                      callId: call.callId,
                      toolName: call.toolName,
                      args: { ...call.args }
                    });

                    const serialInlineQueue = new InlineEventQueue<AgentEventPayload>();
                    const outcomePromise = this.executeSingleToolCall(
                      call,
                      toolMap,
                      createCallToolCtx(call.callId, serialInlineQueue)
                    ).finally(() => {
                      serialInlineQueue.close();
                    });

                    for await (const inlinePayload of serialInlineQueue.drain()) {
                      yield await emit(inlinePayload);
                    }

                    outcome = await outcomePromise;

                    if (input.signal?.aborted) {
                      toolResultBlocks.push(outcome.toolResult);
                      await ensureCompleteToolResults(turn, parsedToolCalls, toolResultBlocks, 'TOOL_EXECUTION_ABORTED');
                      yield await emit({
                        type: 'run.finished',
                        status: 'aborted',
                        totalUsage: { ...totalUsage }
                      });
                      return;
                    }
                  }
                }
              }
            }

            yield await emit(
              buildToolFinishedPayload(outcome, previewChars, diffPreviewChars)
            );

            const doomAction = doomLoop.observe(
              outcome.call.toolName,
              outcome.doomArgs,
              outcome.toolResult.isError
            );
            const finalBlock = this.applyDoomLoopAction(
              doomAction,
              outcome.toolResult,
              outcome.call.toolName,
              doomLoop.fingerprint(outcome.call.toolName, outcome.doomArgs)
            );
            toolResultBlocks.push(finalBlock.block);

            if (finalBlock.pauseDetail !== undefined) {
              pauseDetail = finalBlock.pauseDetail;
              break;
            }
          }
        }

        if (pauseDetail !== undefined) {
          await ensureCompleteToolResults(turn, parsedToolCalls, toolResultBlocks, 'TOOL_EXECUTION_PAUSED');
          await flushFinalMessagesIfNeeded();
          yield await emit({
            type: 'run.paused',
            reason: 'doom_loop',
            detail: pauseDetail
          });
          return;
        }

        messages.push({
          id: `${input.runId}_msg_tool_${turn}`,
          role: 'tool',
          turnIndex: turn,
          blocks: toolResultBlocks,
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
        error: formatErrorMessage(err)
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

  /**
   * Resolves Tier-0 on-demand CollabGroup snapshot:
   * - Explicit `explicitSnapshot` takes precedence (trimmed; empty string opts out).
   * - Otherwise, if `groupId` is non-empty, loads from `anchors.loadCollabGroupSnapshot`.
   * - For standalone agents (neither `explicitSnapshot` nor `groupId`), returns `undefined` (0 bytes).
   */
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

  /**
   * Resolves Tier-0 deterministic KB catalog map once per Run:
   * uses explicit `deps.knowledgeCatalogSummary` if provided; otherwise queries
   * `deps.knowledge.buildCatalogMap(projectId, allowedTiers)` when `allowedTiers` is non-empty.
   */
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

  private async executeSingleToolCall(
    call: ParsedToolCall,
    toolMap: ReadonlyMap<string, SandboxedTool>,
    toolCtx: ToolExecutionContext
  ): Promise<ToolCallExecutionOutcome> {
    if (call.schemaError !== undefined) {
      return {
        call,
        toolResult: {
          type: 'tool_result',
          callId: call.callId,
          toolName: call.toolName,
          content: call.schemaError,
          isError: true
        },
        durationMs: 0,
        doomArgs: { __rawArgumentsJson: call.rawArgumentsJson }
      };
    }

    const tool = toolMap.get(call.toolName);
    if (!tool) {
      return {
        call,
        toolResult: {
          type: 'tool_result',
          callId: call.callId,
          toolName: call.toolName,
          content: `TOOL_NOT_FOUND_ERROR: Tool "${call.toolName}" is not registered.`,
          isError: true
        },
        durationMs: 0,
        doomArgs: call.args
      };
    }

    if (tool.definition.defaultPermission === 'deny') {
      return {
        call,
        toolResult: {
          type: 'tool_result',
          callId: call.callId,
          toolName: call.toolName,
          content: `PERMISSION_DENIED: Tool "${call.toolName}" is denied by policy.`,
          isError: true
        },
        durationMs: 0,
        doomArgs: call.args
      };
    }

    const startMs = Date.now();
    try {
      const result = await tool.execute(call.args, toolCtx);
      const outputWithVerification = await this.runVerificationHooks(
        call.toolName,
        call.args,
        result,
        toolCtx
      );
      const durationMs = Math.max(0, Date.now() - startMs);
      return {
        call,
        toolResult: {
          type: 'tool_result',
          callId: call.callId,
          toolName: call.toolName,
          content: outputWithVerification,
          isError: !result.ok,
          ...(result.archivedArtifactPath !== undefined
            ? { archivedArtifactPath: result.archivedArtifactPath }
            : {})
        },
        durationMs,
        doomArgs: call.args
      };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startMs);
      return {
        call,
        toolResult: {
          type: 'tool_result',
          callId: call.callId,
          toolName: call.toolName,
          content: `TOOL_EXECUTION_ERROR: ${formatErrorMessage(err)}`,
          isError: true
        },
        durationMs,
        doomArgs: call.args
      };
    }
  }

  private async runVerificationHooks(
    toolName: string,
    args: Record<string, unknown>,
    result: { ok: boolean; output: string; archivedArtifactPath?: string; snapshotPath?: string; fileSha256?: string },
    ctx: ToolExecutionContext
  ): Promise<string> {
    const hooks = this.deps.verificationHooks;
    if (!hooks || hooks.length === 0) {
      return result.output;
    }

    const failedDiagnostics: string[] = [];
    for (const hook of hooks) {
      let matched = false;
      try {
        matched = hook.shouldRun(toolName, args, result);
      } catch {
        matched = false;
      }
      if (!matched) {
        continue;
      }

      try {
        const hookResult = await hook.run(ctx, toolName, args);
        if (!hookResult.ok) {
          failedDiagnostics.push(
            `[POST-TOOL VERIFICATION FAILED | hook=${hookResult.hookName} | duration=${hookResult.durationMs}ms]\n${hookResult.diagnostics.trim()}`
          );
        }
      } catch (err) {
        failedDiagnostics.push(
          `[POST-TOOL VERIFICATION FAILED | hook=${hook.name}]\nHook execution error: ${formatErrorMessage(err)}`
        );
      }
    }

    if (failedDiagnostics.length === 0) {
      return result.output;
    }

    return `${result.output}\n\n${failedDiagnostics.join('\n\n')}`;
  }

  private applyDoomLoopAction(
    action: DoomLoopAction,
    block: ToolResultContentBlock,
    toolName: string,
    fingerprint: string
  ): { block: ToolResultContentBlock; pauseDetail?: string } {
    if (action === 'inject_reminder') {
      return { block: appendDoomLoopReminder(block) };
    }
    if (action === 'pause') {
      return {
        block,
        pauseDetail: `Doom loop detected: tool "${toolName}" repeated identical failing call (fingerprint=${fingerprint.slice(0, 12)}...). Pausing run for guidance.`
      };
    }
    return { block };
  }

  private archiveColdToolOutputs(
    messages: CanonicalMessage[],
    currentTurn: number,
    hotTurns: number,
    charThreshold: number,
    artifactDir: string,
    maxBytes: number = DEFAULT_ARTIFACT_MAX_BYTES,
    maxFiles: number = DEFAULT_ARTIFACT_MAX_FILES
  ): { archivedCallIds: string[]; reclaimedChars: number } {
    const archivedCallIds: string[] = [];
    let reclaimedChars = 0;
    const toolArgsByCallId = buildToolCallArgsLookup(messages);

    for (const msg of messages) {
      if (msg.role !== 'tool' || msg.turnIndex > currentTurn - hotTurns) {
        continue;
      }

      for (let i = 0; i < msg.blocks.length; i += 1) {
        const block = msg.blocks[i];
        if (
          block === undefined ||
          block.type !== 'tool_result' ||
          block.content.length <= charThreshold ||
          isArchivedToolStub(block.content)
        ) {
          continue;
        }

        const { stub, artifactPath } = buildStructuredToolClueStub({
          block,
          artifactDir,
          toolArgs: toolArgsByCallId.get(block.callId),
          maxBytes,
          maxFiles
        });
        if (stub.length >= block.content.length) {
          continue;
        }

        reclaimedChars += block.content.length - stub.length;
        archivedCallIds.push(block.callId);
        msg.blocks[i] = {
          ...block,
          content: stub,
          archivedArtifactPath: artifactPath
        };
      }
    }

    return { archivedCallIds, reclaimedChars };
  }

  private emergencyArchiveToolOutputs(
    messages: CanonicalMessage[],
    artifactDir: string,
    maxBytes: number = DEFAULT_ARTIFACT_MAX_BYTES,
    maxFiles: number = DEFAULT_ARTIFACT_MAX_FILES
  ): { archivedCount: number; reclaimedChars: number } {
    let archivedCount = 0;
    let reclaimedChars = 0;
    const toolArgsByCallId = buildToolCallArgsLookup(messages);

    for (const msg of messages) {
      if (msg.role !== 'tool') {
        continue;
      }
      for (let i = 0; i < msg.blocks.length; i += 1) {
        const block = msg.blocks[i];
        if (
          block === undefined ||
          block.type !== 'tool_result' ||
          block.content.length <= EMERGENCY_ARCHIVE_CHAR_THRESHOLD ||
          isArchivedToolStub(block.content)
        ) {
          continue;
        }
        const { stub, artifactPath } = buildStructuredToolClueStub({
          block,
          artifactDir,
          toolArgs: toolArgsByCallId.get(block.callId),
          maxBytes,
          maxFiles
        });
        if (stub.length < block.content.length) {
          reclaimedChars += block.content.length - stub.length;
          archivedCount += 1;
          msg.blocks[i] = {
            ...block,
            content: stub,
            archivedArtifactPath: artifactPath
          };
        }
      }
    }

    return { archivedCount, reclaimedChars };
  }

  private evictOldestMessageGroup(
    messages: CanonicalMessage[],
    archivedCount: number,
    attempt: number
  ): string | undefined {
    if (messages.length <= 2) {
      return undefined;
    }

    const oldestRemovable = messages[1];
    let dropCount = 1;
    if (oldestRemovable?.role === 'assistant' && messages[2]?.role === 'tool') {
      dropCount = 2;
    }
    messages.splice(1, dropCount);
    return `Emergency Tier-3 context trim evicted ${dropCount} oldest message(s)${
      archivedCount > 0 ? ` and archived ${archivedCount} tool output(s)` : ''
    } (attempt ${attempt + 1}).`;
  }
}
