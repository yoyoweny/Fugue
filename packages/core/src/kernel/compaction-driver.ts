import type {
  AccessClearanceTier,
  AnchoredStateCard,
  CanonicalMessage,
  EventEnvelope,
  ModelProfile,
  SessionGoalAnchor,
  TokenUsage,
  ToolDefinition
} from '@fugue/protocol';
import {
  computeClearanceCacheScope,
  type SessionProjectionCache
} from '../context/projection-cache.js';
import {
  findSafeCompactionSplit,
  formatRehydratedFilesSection,
  shouldTriggerTier2Compaction,
  type AnchoredStateCardMerger,
  type ReadFileHeaderFn
} from '../context/state-card-merger.js';
import {
  cloneAnchoredStateCard,
  ensureLeadingUserAfterCompaction,
  isOnlySyntheticResumeMessage,
  projectMultimodalMessagesForModel,
  type AssembledSystemContext
} from '../context-projector.js';
import type { DynamicTokenEstimator } from '../token-estimator.js';
import type { BuildSystemContextFn } from './anchor-loader.js';
import {
  addUsage,
  type EmitEventFn,
  type RuntimeKernelDependencies
} from './types.js';

export interface Tier2CompactionOutcome {
  compacted: boolean;
  afterTokens: number;
  stateCard?: AnchoredStateCard;
  previousStateCard?: AnchoredStateCard;
  projectedMessages?: CanonicalMessage[];
  sysCtx?: AssembledSystemContext;
  coveredPrefixLen?: number;
  coveredThroughTurn?: number;
}

export interface TurnProjectionState {
  projectedMessages: CanonicalMessage[];
  activeSysCtx: AssembledSystemContext;
  activeStateCard?: AnchoredStateCard;
  activeCoveredPrefixLen: number;
  activeCoveredThroughTurn?: number;
  isCompactedProjection: boolean;
}

export async function applyTier2ProjectionCompaction(params: {
  deps: RuntimeKernelDependencies;
  projectId: string;
  sessionId: string;
  workspaceRoot: string;
  model: ModelProfile;
  knowledgeAllowedTiers?: readonly AccessClearanceTier[];
  disableSharedStateCard?: boolean;
  useIsolatedProjectionCache?: boolean;
  compactFocus?: string;
  signal?: AbortSignal;
  goalAnchor?: SessionGoalAnchor;
  messages: readonly CanonicalMessage[];
  sourceMessages: readonly CanonicalMessage[];
  basePrefixLen: number;
  previousCard?: AnchoredStateCard;
  turn: number;
  beforeTokens: number;
  tailBudgetRatio: number;
  forceCompact: boolean;
  tokenEstimator: DynamicTokenEstimator;
  stateCardMerger: AnchoredStateCardMerger;
  readFileHeader: ReadFileHeaderFn;
  projectionCache: SessionProjectionCache;
  buildSystemContext: BuildSystemContextFn;
  sortedToolDefinitions: readonly ToolDefinition[];
  totalUsage: TokenUsage;
}): Promise<Tier2CompactionOutcome> {
  const split = findSafeCompactionSplit(params.sourceMessages, {
    model: params.model,
    tokenEstimator: params.tokenEstimator,
    tailBudgetRatio: params.tailBudgetRatio,
    forceCompact: params.forceCompact
  });

  if (split.deltaMessages.length === 0 || isOnlySyntheticResumeMessage(split.deltaMessages)) {
    return { compacted: false, afterTokens: params.beforeTokens };
  }

  const priorCardSnapshot =
    params.previousCard !== undefined ? cloneAnchoredStateCard(params.previousCard) : undefined;

  const mergeResult = await params.stateCardMerger.merge({
    model: params.model,
    previousCard: params.previousCard,
    goalAnchor: params.goalAnchor,
    deltaMessages: split.deltaMessages,
    retainedMessages: split.retainedMessages,
    workspaceRoot: params.workspaceRoot,
    focusInstruction: params.compactFocus,
    readFileHeader: params.readFileHeader,
    signal: params.signal
  });

  if (mergeResult.compactionUsage !== undefined) {
    addUsage(params.totalUsage, mergeResult.compactionUsage);
  }

  const newCoveredPrefixLen = Math.min(
    params.messages.length,
    params.basePrefixLen + split.splitIndex
  );
  const lastCoveredMsg =
    newCoveredPrefixLen > 0 ? params.messages[newCoveredPrefixLen - 1] : undefined;
  const coveredThroughTurn =
    mergeResult.stateCard.coveredThroughTurn ?? lastCoveredMsg?.turnIndex ?? params.turn;
  const nextCard: AnchoredStateCard = {
    ...mergeResult.stateCard,
    coveredThroughTurn
  };

  if (!params.disableSharedStateCard) {
    await params.deps.anchors.saveStateCard?.(params.projectId, params.sessionId, nextCard);
  }

  const allowProjectionCache =
    !params.disableSharedStateCard || params.useIsolatedProjectionCache === true;
  const baseScope = computeClearanceCacheScope(
    params.model.trustDomain,
    params.knowledgeAllowedTiers
  );
  const clearanceScope = params.disableSharedStateCard ? `${baseScope}|isolated` : baseScope;
  if (allowProjectionCache && newCoveredPrefixLen > 0 && lastCoveredMsg !== undefined) {
    params.projectionCache.set({
      sessionId: params.sessionId,
      effectiveContextLimit: params.model.effectiveContextLimit,
      clearanceScope,
      coveredPrefixLen: newCoveredPrefixLen,
      lastCoveredMessageId: lastCoveredMsg.id,
      coveredThroughTurn,
      stateCard: cloneAnchoredStateCard(nextCard),
      rehydratedFiles: mergeResult.rehydratedFiles
    });
  }

  const rehydratedText = formatRehydratedFilesSection(mergeResult.rehydratedFiles);
  const nextSysCtx = params.buildSystemContext(
    nextCard,
    rehydratedText !== undefined ? [rehydratedText] : []
  );
  const nextProjected = ensureLeadingUserAfterCompaction(
    split.retainedMessages,
    'projection',
    nextCard.compactionGeneration,
    coveredThroughTurn
  );
  const afterTokens = params.tokenEstimator.estimateMessages(
    nextProjected,
    nextSysCtx.flatPrompt,
    params.sortedToolDefinitions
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
}

export async function* prepareTurnContextProjection(params: {
  deps: RuntimeKernelDependencies;
  projectId: string;
  sessionId: string;
  workspaceRoot: string;
  model: ModelProfile;
  knowledgeAllowedTiers?: readonly AccessClearanceTier[];
  disableSharedStateCard?: boolean;
  useIsolatedProjectionCache?: boolean;
  compactFocus?: string;
  signal?: AbortSignal;
  goalAnchor?: SessionGoalAnchor;
  messages: readonly CanonicalMessage[];
  baseSysCtx: AssembledSystemContext;
  persistedStateCard?: AnchoredStateCard;
  baseUnscopedStateCard?: AnchoredStateCard;
  turn: number;
  tier2TailBudgetRatio: number;
  tokenEstimator: DynamicTokenEstimator;
  stateCardMerger: AnchoredStateCardMerger;
  readFileHeader: ReadFileHeaderFn;
  projectionCache: SessionProjectionCache;
  buildSystemContext: BuildSystemContextFn;
  sortedToolDefinitions: readonly ToolDefinition[];
  totalUsage: TokenUsage;
  emit: EmitEventFn;
}): AsyncGenerator<EventEnvelope, TurnProjectionState> {
  const multimodalBase = projectMultimodalMessagesForModel({
    messages: params.messages,
    model: params.model,
    tokenEstimator: params.tokenEstimator,
    systemPrompt: params.baseSysCtx.flatPrompt,
    tools: params.sortedToolDefinitions
  });
  let projectedMessages: CanonicalMessage[] = multimodalBase.messages;
  let activeSysCtx: AssembledSystemContext = params.baseSysCtx;
  let activeStateCard: AnchoredStateCard | undefined = params.baseUnscopedStateCard;
  let activeCoveredPrefixLen = 0;
  let activeCoveredThroughTurn: number | undefined;
  let isCompactedProjection = false;

  const fullCanonicalTokens = params.tokenEstimator.estimateMessages(
    projectedMessages,
    params.baseSysCtx.flatPrompt,
    params.sortedToolDefinitions
  );

  const allowProjectionCache =
    !params.disableSharedStateCard || params.useIsolatedProjectionCache === true;
  const baseScope = computeClearanceCacheScope(
    params.model.trustDomain,
    params.knowledgeAllowedTiers
  );
  const clearanceScope = params.disableSharedStateCard ? `${baseScope}|isolated` : baseScope;
  const cached = allowProjectionCache
    ? params.projectionCache.get(params.sessionId, params.model.effectiveContextLimit, clearanceScope)
    : undefined;
  const cacheValid =
    cached !== undefined &&
    cached.coveredPrefixLen > 0 &&
    cached.coveredPrefixLen <= params.messages.length &&
    params.messages[cached.coveredPrefixLen - 1]?.id === cached.lastCoveredMessageId;

  if (cacheValid || shouldTriggerTier2Compaction(fullCanonicalTokens, params.model)) {
    if (cacheValid) {
      const tailSlice = params.messages.slice(cached.coveredPrefixLen);
      const cachedRehydrated = formatRehydratedFilesSection(cached.rehydratedFiles);
      const cachedSysCtx = params.buildSystemContext(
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
        model: params.model,
        tokenEstimator: params.tokenEstimator,
        systemPrompt: cachedSysCtx.flatPrompt,
        tools: params.sortedToolDefinitions
      }).messages;
      const cachedTokens = params.tokenEstimator.estimateMessages(
        cachedProjected,
        cachedSysCtx.flatPrompt,
        params.sortedToolDefinitions
      );

      if (!shouldTriggerTier2Compaction(cachedTokens, params.model)) {
        projectedMessages = cachedProjected;
        activeSysCtx = cachedSysCtx;
        activeStateCard = cached.stateCard;
        activeCoveredPrefixLen = cached.coveredPrefixLen;
        activeCoveredThroughTurn = cached.coveredThroughTurn;
        isCompactedProjection = true;
      } else {
        const compactOutcome = await applyTier2ProjectionCompaction({
          deps: params.deps,
          projectId: params.projectId,
          sessionId: params.sessionId,
          workspaceRoot: params.workspaceRoot,
          model: params.model,
          ...(params.knowledgeAllowedTiers !== undefined ? { knowledgeAllowedTiers: params.knowledgeAllowedTiers } : {}),
          ...(params.disableSharedStateCard ? { disableSharedStateCard: true } : {}),
          ...(params.useIsolatedProjectionCache ? { useIsolatedProjectionCache: true } : {}),
          compactFocus: params.compactFocus,
          signal: params.signal,
          goalAnchor: params.goalAnchor,
          messages: params.messages,
          sourceMessages: tailSlice,
          basePrefixLen: cached.coveredPrefixLen,
          previousCard: cached.stateCard,
          turn: params.turn,
          beforeTokens: cachedTokens,
          tailBudgetRatio: params.tier2TailBudgetRatio,
          forceCompact: false,
          tokenEstimator: params.tokenEstimator,
          stateCardMerger: params.stateCardMerger,
          readFileHeader: params.readFileHeader,
          projectionCache: params.projectionCache,
          buildSystemContext: params.buildSystemContext,
          sortedToolDefinitions: params.sortedToolDefinitions,
          totalUsage: params.totalUsage
        });
        if (
          compactOutcome.compacted &&
          compactOutcome.stateCard !== undefined &&
          compactOutcome.projectedMessages !== undefined &&
          compactOutcome.sysCtx !== undefined
        ) {
          projectedMessages = projectMultimodalMessagesForModel({
            messages: compactOutcome.projectedMessages,
            model: params.model,
            tokenEstimator: params.tokenEstimator,
            systemPrompt: compactOutcome.sysCtx.flatPrompt,
            tools: params.sortedToolDefinitions
          }).messages;
          activeSysCtx = compactOutcome.sysCtx;
          activeStateCard = compactOutcome.stateCard;
          activeCoveredPrefixLen = compactOutcome.coveredPrefixLen ?? cached.coveredPrefixLen;
          activeCoveredThroughTurn = compactOutcome.coveredThroughTurn;
          isCompactedProjection = true;
          yield await params.emit({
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
        deps: params.deps,
        projectId: params.projectId,
        sessionId: params.sessionId,
        workspaceRoot: params.workspaceRoot,
        model: params.model,
        ...(params.knowledgeAllowedTiers !== undefined ? { knowledgeAllowedTiers: params.knowledgeAllowedTiers } : {}),
        ...(params.disableSharedStateCard ? { disableSharedStateCard: true } : {}),
        ...(params.useIsolatedProjectionCache ? { useIsolatedProjectionCache: true } : {}),
        compactFocus: params.compactFocus,
        signal: params.signal,
        goalAnchor: params.goalAnchor,
        messages: params.messages,
        sourceMessages: params.messages,
        basePrefixLen: 0,
        previousCard: params.persistedStateCard ?? params.baseUnscopedStateCard,
        turn: params.turn,
        beforeTokens: fullCanonicalTokens,
        tailBudgetRatio: params.tier2TailBudgetRatio,
        forceCompact: false,
        tokenEstimator: params.tokenEstimator,
        stateCardMerger: params.stateCardMerger,
        readFileHeader: params.readFileHeader,
        projectionCache: params.projectionCache,
        buildSystemContext: params.buildSystemContext,
        sortedToolDefinitions: params.sortedToolDefinitions,
        totalUsage: params.totalUsage
      });
      if (
        compactOutcome.compacted &&
        compactOutcome.stateCard !== undefined &&
        compactOutcome.projectedMessages !== undefined &&
        compactOutcome.sysCtx !== undefined
      ) {
        projectedMessages = projectMultimodalMessagesForModel({
          messages: compactOutcome.projectedMessages,
          model: params.model,
          tokenEstimator: params.tokenEstimator,
          systemPrompt: compactOutcome.sysCtx.flatPrompt,
          tools: params.sortedToolDefinitions
        }).messages;
        activeSysCtx = compactOutcome.sysCtx;
        activeStateCard = compactOutcome.stateCard;
        activeCoveredPrefixLen = compactOutcome.coveredPrefixLen ?? 0;
        activeCoveredThroughTurn = compactOutcome.coveredThroughTurn;
        isCompactedProjection = true;
        yield await params.emit({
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

  return {
    projectedMessages,
    activeSysCtx,
    ...(activeStateCard !== undefined ? { activeStateCard } : {}),
    activeCoveredPrefixLen,
    ...(activeCoveredThroughTurn !== undefined ? { activeCoveredThroughTurn } : {}),
    isCompactedProjection
  };
}
