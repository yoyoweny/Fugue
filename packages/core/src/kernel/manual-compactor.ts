import {
  createEventEnvelope,
  validateSweetSpotConfig,
  type AnchoredStateCard
} from '@fugue/protocol';
import {
  assembleContextSegments,
  flattenContextSegments
} from '../context/prefix-assembler.js';
import { computeClearanceCacheScope } from '../context/projection-cache.js';
import {
  AnchoredStateCardMerger,
  createWorkspaceFileHeaderReader,
  DEFAULT_TIER2_TAIL_BUDGET_RATIO,
  findSafeCompactionSplit,
  formatRehydratedFilesSection
} from '../context/state-card-merger.js';
import {
  buildGlobalStaticPrompt,
  cloneAnchoredStateCard,
  ensureLeadingUserAfterCompaction,
  repairOrphanToolCalls
} from '../context-projector.js';
import { DynamicTokenEstimator } from '../token-estimator.js';
import { sortToolDefinitionsDeterministically } from '../tool-scheduler.js';
import {
  loadProjectRulesChain,
  resolveCollabGroupSnapshot,
  resolveCollabStaticTopology,
  resolveKnowledgeCatalogSummary
} from './anchor-loader.js';
import {
  DEFAULT_SYSTEM_PROMPT,
  GENERAL_CHAT_SYSTEM_PROMPT,
  GENERAL_WORKSPACE_PROJECT_ID,
  type CompactSessionInput,
  type CompactSessionResult,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions
} from './types.js';

export async function compactSessionCore(
  deps: RuntimeKernelDependencies,
  options: RuntimeKernelOptions,
  input: CompactSessionInput
): Promise<CompactSessionResult> {
  validateSweetSpotConfig(input.model);

  const sessionId = input.sessionId ?? input.runId;
  const tokenEstimator =
    input.tokenEstimator ?? options.tokenEstimator ?? new DynamicTokenEstimator();
  const sortedToolDefinitions = sortToolDefinitionsDeterministically(deps.tools);
  const merger = options.stateCardMerger ?? new AnchoredStateCardMerger(deps.provider);
  const readFileHeader = options.readFileHeader ?? createWorkspaceFileHeaderReader();
  const rawGlobalStaticPrompt =
    input.systemPrompt ??
    options.baseSystemPrompt ??
    (input.projectId === GENERAL_WORKSPACE_PROJECT_ID
      ? GENERAL_CHAT_SYSTEM_PROMPT
      : DEFAULT_SYSTEM_PROMPT);
  const globalStaticPrompt = buildGlobalStaticPrompt(
    rawGlobalStaticPrompt,
    input.model,
    input.customInstructions
  );

  const goalAnchor = input.disableSharedStateCard
    ? undefined
    : await deps.anchors.loadGoalAnchor(input.projectId, sessionId);
  const projectRules = await loadProjectRulesChain(deps, input.workspaceRoot, input.activeSubPath);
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
  const previousCard = input.disableSharedStateCard
    ? undefined
    : (input.previousCard ?? (await deps.anchors.loadStateCard?.(input.projectId, sessionId)));
  const priorCardSnapshot =
    previousCard !== undefined ? cloneAnchoredStateCard(previousCard) : undefined;

  const beforeSegments = assembleContextSegments({
    globalStaticPrompt,
    projectRules,
    goalAnchor,
    knowledgeCatalogSummary,
    collabStaticTopology,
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
  const useIsolatedProjectionCache = Boolean(
    input.disableSharedStateCard && input.isolatedProjectionCache !== undefined
  );
  const projectionCache = input.disableSharedStateCard
    ? input.isolatedProjectionCache
    : (input.projectionCache ?? options.projectionCache);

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
    tailBudgetRatio: options.tier2TailBudgetRatio ?? DEFAULT_TIER2_TAIL_BUDGET_RATIO,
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

  if (!input.disableSharedStateCard) {
    await deps.anchors.saveStateCard?.(input.projectId, sessionId, nextStateCard);
  }

  const allowProjectionCache = !input.disableSharedStateCard || useIsolatedProjectionCache;
  const baseScope = computeClearanceCacheScope(
    input.model.trustDomain,
    input.knowledgeAllowedTiers
  );
  const clearanceScope = input.disableSharedStateCard ? `${baseScope}|isolated` : baseScope;
  if (allowProjectionCache && projectionCache !== undefined && split.deltaMessages.length > 0) {
    const lastCoveredMsg = split.deltaMessages[split.deltaMessages.length - 1];
    if (lastCoveredMsg !== undefined) {
      projectionCache.set({
        sessionId,
        effectiveContextLimit: input.model.effectiveContextLimit,
        clearanceScope,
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
    collabStaticTopology,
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
  await deps.trace.appendEvent(event);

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
