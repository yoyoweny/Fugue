import {
  computeTriggerThreshold,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ContentBlock,
  type ExecutionMode,
  type SandboxedTool,
  type SessionGoalAnchor,
  type ToolDefinition,
  type ToolResultContentBlock
} from '@fugue/protocol';
import {
  DEFAULT_ARTIFACT_MAX_BYTES,
  DEFAULT_ARTIFACT_MAX_FILES
} from '../context/artifact-store.js';
import { SessionProjectionCache } from '../context/projection-cache.js';
import {
  AnchoredStateCardMerger,
  createWorkspaceFileHeaderReader,
  DEFAULT_TIER2_TAIL_BUDGET_RATIO,
  type ReadFileHeaderFn
} from '../context/state-card-merger.js';
import {
  buildGlobalStaticPrompt,
  buildUserContentBlocks,
  cloneContentBlock,
  cloneMessagesSnapshot,
  DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD,
  DEFAULT_TIER1_HOT_TURNS,
  repairOrphanToolCalls,
  type AssembledSystemContext
} from '../context-projector.js';
import { DoomLoopDetector } from '../doom-loop.js';
import { DynamicTokenEstimator } from '../token-estimator.js';
import {
  DEFAULT_DIFF_PREVIEW_CHARS,
  DEFAULT_OUTPUT_PREVIEW_CHARS,
  sortToolDefinitionsDeterministically,
  type ParsedToolCall
} from '../tool-scheduler.js';
import {
  createSystemContextBuilder,
  loadOrUpdateGoalAnchor,
  loadProjectRulesChain,
  resolveArtifactDir,
  resolveCollabGroupSnapshot,
  resolveCollabStaticTopology,
  resolveKnowledgeCatalogSummary,
  resolveSnapshotDir,
  type BuildSystemContextFn
} from './anchor-loader.js';
import {
  DEFAULT_SYSTEM_PROMPT,
  GENERAL_CHAT_SYSTEM_PROMPT,
  GENERAL_WORKSPACE_PROJECT_ID,
  type AgentRunInput,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions
} from './types.js';

export interface RunLoopRuntimeConfig {
  tokenEstimator: DynamicTokenEstimator;
  projectionCache: SessionProjectionCache;
  useIsolatedProjectionCache: boolean;
  artifactMaxBytes: number;
  artifactMaxFiles: number;
  doomLoop: DoomLoopDetector;
  stateCardMerger: AnchoredStateCardMerger;
  readFileHeader: ReadFileHeaderFn;
  fileHashTracker: Map<string, string>;
  toolMap: Map<string, SandboxedTool>;
  sortedToolDefinitions: ToolDefinition[];
  artifactDir: string;
  snapshotDir: string;
  previewChars: number;
  diffPreviewChars: number;
  triggerThreshold: number;
  tier1HotTurns: number;
  tier1CharThreshold: number;
  tier2TailBudgetRatio: number;
  executionMode: ExecutionMode;
}

export function resolveRunLoopConfig(
  deps: RuntimeKernelDependencies,
  options: RuntimeKernelOptions,
  input: AgentRunInput
): RunLoopRuntimeConfig {
  const toolMap = new Map<string, SandboxedTool>();
  for (const tool of deps.tools) {
    toolMap.set(tool.definition.name, tool);
  }
  const useIsolatedProjectionCache = Boolean(
    input.disableSharedStateCard && input.isolatedProjectionCache !== undefined
  );
  return {
    tokenEstimator: input.tokenEstimator ?? options.tokenEstimator ?? new DynamicTokenEstimator(),
    projectionCache: input.disableSharedStateCard
      ? (input.isolatedProjectionCache ?? new SessionProjectionCache())
      : (input.projectionCache ?? options.projectionCache ?? new SessionProjectionCache()),
    useIsolatedProjectionCache,
    artifactMaxBytes: options.artifactMaxBytes ?? DEFAULT_ARTIFACT_MAX_BYTES,
    artifactMaxFiles: options.artifactMaxFiles ?? DEFAULT_ARTIFACT_MAX_FILES,
    doomLoop: new DoomLoopDetector(options.doomLoopOptions),
    stateCardMerger: options.stateCardMerger ?? new AnchoredStateCardMerger(deps.provider),
    readFileHeader: options.readFileHeader ?? createWorkspaceFileHeaderReader(),
    fileHashTracker: input.fileHashTracker ?? new Map<string, string>(),
    toolMap,
    sortedToolDefinitions: sortToolDefinitionsDeterministically(deps.tools),
    artifactDir: resolveArtifactDir(options, input),
    snapshotDir: resolveSnapshotDir(options, input),
    previewChars: options.outputPreviewChars ?? DEFAULT_OUTPUT_PREVIEW_CHARS,
    diffPreviewChars: options.diffPreviewChars ?? DEFAULT_DIFF_PREVIEW_CHARS,
    triggerThreshold: computeTriggerThreshold(input.model),
    tier1HotTurns: options.tier1HotTurns ?? DEFAULT_TIER1_HOT_TURNS,
    tier1CharThreshold:
      options.tier1ArchiveCharThreshold ?? DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD,
    tier2TailBudgetRatio: options.tier2TailBudgetRatio ?? DEFAULT_TIER2_TAIL_BUDGET_RATIO,
    executionMode: input.executionMode ?? options.executionMode ?? 'build'
  };
}

export interface TurnSessionLedger {
  readonly sessionId: string;
  readonly goalAnchor?: SessionGoalAnchor;
  /** Full persisted StateCard loaded from Tier-0 anchor store (used as `previousCard` on compaction). */
  readonly persistedStateCard?: AnchoredStateCard;
  /** Legacy unscoped StateCard (`coveredThroughTurn === undefined`) safe for uncompacted Segment-3 injection. */
  readonly baseUnscopedStateCard?: AnchoredStateCard;
  readonly buildSystemContext: BuildSystemContextFn;
  readonly baseSysCtx: AssembledSystemContext;
  readonly messages: CanonicalMessage[];
  readonly userTurnIndex: number;
  readonly userMessage: CanonicalMessage;
  hasProducedAssistantOutput(): boolean;
  markAssistantOutputProduced(): void;
  markMessagesMutatedAndNotify(): Promise<void>;
  flushFinalMessagesIfNeeded(): Promise<void>;
  persistPartialOrRollbackOnStop(
    turn: number,
    partialBlocks: readonly ContentBlock[]
  ): Promise<void>;
  ensureCompleteToolResults(
    turn: number,
    parsedCalls: readonly ParsedToolCall[],
    existingResults: ToolResultContentBlock[],
    reasonPrefix: string
  ): Promise<void>;
  rollbackUserMessageOnError(): Promise<void>;
}

export async function initializeTurnSessionLedger(params: {
  deps: RuntimeKernelDependencies;
  options: RuntimeKernelOptions;
  input: AgentRunInput;
  executionMode: ExecutionMode;
  tokenEstimator: DynamicTokenEstimator;
}): Promise<TurnSessionLedger> {
  const { deps, options, input, executionMode, tokenEstimator } = params;
  const isGeneralChat =
    input.mode === 'general_chat' ||
    (input.mode === undefined && input.projectId === GENERAL_WORKSPACE_PROJECT_ID);

  const sessionId = input.sessionId ?? input.runId;
  const goalAnchor = input.disableSharedStateCard
    ? undefined
    : await loadOrUpdateGoalAnchor(deps, input, sessionId, isGeneralChat);
  const projectRules = isGeneralChat
    ? []
    : await loadProjectRulesChain(deps, input.workspaceRoot, input.activeSubPath);
  const collabStaticTopology = resolveCollabStaticTopology(
    input.collabStaticTopology,
    options.collabStaticTopology
  );
  const collabGroupSnapshot = await resolveCollabGroupSnapshot(
    deps,
    input.projectId,
    input.agentId,
    input.groupId,
    input.collabGroupSnapshot
  );
  const knowledgeCatalogSummary = await resolveKnowledgeCatalogSummary(
    deps,
    input.projectId,
    input.knowledgeAllowedTiers
  );
  const persistedAnchorCard: AnchoredStateCard | undefined = input.disableSharedStateCard
    ? undefined
    : await deps.anchors.loadStateCard?.(input.projectId, sessionId);
  const baseUnscopedStateCard: AnchoredStateCard | undefined =
    persistedAnchorCard !== undefined && persistedAnchorCard.coveredThroughTurn === undefined
      ? persistedAnchorCard
      : undefined;

  const rawGlobalStaticPrompt =
    input.systemPrompt ??
    options.baseSystemPrompt ??
    (isGeneralChat ? GENERAL_CHAT_SYSTEM_PROMPT : DEFAULT_SYSTEM_PROMPT);
  const globalStaticPrompt = buildGlobalStaticPrompt(
    rawGlobalStaticPrompt,
    input.model,
    input.customInstructions
  );

  const buildSystemContext = createSystemContextBuilder({
    globalStaticPrompt,
    projectRules,
    goalAnchor,
    knowledgeCatalogSummary,
    collabStaticTopology,
    collabGroupSnapshot,
    executionMode,
    tokenEstimator
  });
  const baseSysCtx = buildSystemContext(baseUnscopedStateCard, []);

  const messages: CanonicalMessage[] = input.initialMessages
    ? repairOrphanToolCalls(input.initialMessages).messages
    : [];
  const initialTurnBase = messages.reduce(
    (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
    0
  );
  const userTurnIndex = Math.max(initialTurnBase, input.turnIndexBase ?? 0) + 1;

  let messagesVersion = 0;
  let lastNotifiedVersion = -1;
  let runProducedAssistantOutput = false;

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
  const userMessage: CanonicalMessage = {
    id: userMessageId,
    role: 'user',
    turnIndex: userTurnIndex,
    blocks: buildUserContentBlocks(input.userPrompt, input.attachments, input.fileAttachments),
    ...(input.referencedPeers && input.referencedPeers.length > 0
      ? { referencedPeers: input.referencedPeers.map((peer) => ({ ...peer })) }
      : {}),
    createdAt: Date.now()
  };
  messages.push(userMessage);
  await markMessagesMutatedAndNotify();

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

  const rollbackUserMessageOnError = async (): Promise<void> => {
    if (!runProducedAssistantOutput && messages.at(-1)?.id === userMessage.id) {
      messages.pop();
      await markMessagesMutatedAndNotify().catch(() => {});
    }
  };

  return {
    sessionId,
    ...(goalAnchor !== undefined ? { goalAnchor } : {}),
    ...(persistedAnchorCard !== undefined ? { persistedStateCard: persistedAnchorCard } : {}),
    ...(baseUnscopedStateCard !== undefined ? { baseUnscopedStateCard } : {}),
    buildSystemContext,
    baseSysCtx,
    messages,
    userTurnIndex,
    userMessage,
    hasProducedAssistantOutput: () => runProducedAssistantOutput,
    markAssistantOutputProduced: () => {
      runProducedAssistantOutput = true;
    },
    markMessagesMutatedAndNotify,
    flushFinalMessagesIfNeeded,
    persistPartialOrRollbackOnStop,
    ensureCompleteToolResults,
    rollbackUserMessageOnError
  };
}
