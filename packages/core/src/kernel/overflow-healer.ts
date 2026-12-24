import type {
  AnchoredStateCard,
  CanonicalMessage,
  EventEnvelope,
  SessionGoalAnchor,
  TokenUsage,
  ToolDefinition
} from '@fugue/protocol';
import type { SessionProjectionCache } from '../context/projection-cache.js';
import type {
  AnchoredStateCardMerger,
  ReadFileHeaderFn
} from '../context/state-card-merger.js';
import {
  emergencyArchiveToolOutputs,
  evictOldestMessageGroup,
  isOnlySyntheticResumeMessage,
  projectMultimodalMessagesForModel
} from '../context-projector.js';
import type { DynamicTokenEstimator } from '../token-estimator.js';
import type { BuildSystemContextFn } from './anchor-loader.js';
import {
  applyTier2ProjectionCompaction,
  type TurnProjectionState
} from './compaction-driver.js';
import type {
  AgentRunInput,
  EmitEventFn,
  RuntimeKernelDependencies
} from './types.js';

/**
 * Executes Tier-3 reactive overflow healing strictly on `state.projectedMessages`
 * (never mutating canonical history):
 * 1. Emergency Tier-1 tool-output archival
 * 2. Tightened emergency Tier-2 state-card compaction
 * 3. Oldest message group eviction
 *
 * Returns `true` when context was reduced and inference should be retried.
 */
export async function* attemptContextOverflowHeal(params: {
  deps: RuntimeKernelDependencies;
  input: AgentRunInput;
  sessionId: string;
  turn: number;
  healAttempt: number;
  goalAnchor?: SessionGoalAnchor;
  persistedStateCard?: AnchoredStateCard;
  messages: readonly CanonicalMessage[];
  state: TurnProjectionState;
  tier2TailBudgetRatio: number;
  artifactDir: string;
  artifactMaxBytes: number;
  artifactMaxFiles: number;
  tokenEstimator: DynamicTokenEstimator;
  stateCardMerger: AnchoredStateCardMerger;
  readFileHeader: ReadFileHeaderFn;
  projectionCache: SessionProjectionCache;
  buildSystemContext: BuildSystemContextFn;
  sortedToolDefinitions: readonly ToolDefinition[];
  totalUsage: TokenUsage;
  emit: EmitEventFn;
}): AsyncGenerator<EventEnvelope, boolean> {
  const { deps, input, turn, healAttempt, state, tokenEstimator, sortedToolDefinitions, emit } =
    params;

  const beforeHealTokens = tokenEstimator.estimateMessages(
    state.projectedMessages,
    state.activeSysCtx.flatPrompt,
    sortedToolDefinitions
  );

  const emergencyArchive = emergencyArchiveToolOutputs(
    state.projectedMessages,
    params.artifactDir,
    params.artifactMaxBytes,
    params.artifactMaxFiles
  );
  if (emergencyArchive.warnings.length > 0) {
    await deps.trace.appendRawRecord?.({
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
    return true;
  }

  const tightenedRatio = Math.max(
    0.05,
    params.tier2TailBudgetRatio / Math.pow(2, healAttempt + 1)
  );
  const projectionSource =
    state.activeCoveredPrefixLen > 0 && state.activeCoveredPrefixLen < params.messages.length
      ? params.messages.slice(state.activeCoveredPrefixLen)
      : state.projectedMessages.filter((m) => !isOnlySyntheticResumeMessage([m]));

  const emergencyCompact = await applyTier2ProjectionCompaction({
    deps,
    projectId: input.projectId,
    sessionId: params.sessionId,
    workspaceRoot: input.workspaceRoot,
    model: input.model,
    ...(input.knowledgeAllowedTiers !== undefined
      ? { knowledgeAllowedTiers: input.knowledgeAllowedTiers }
      : {}),
    ...(input.disableSharedStateCard ? { disableSharedStateCard: true } : {}),
    ...(input.disableSharedStateCard && input.isolatedProjectionCache !== undefined
      ? { useIsolatedProjectionCache: true }
      : {}),
    compactFocus: input.compactFocus,
    signal: input.signal,
    goalAnchor: params.goalAnchor,
    messages: params.messages,
    sourceMessages: projectionSource,
    basePrefixLen: state.activeCoveredPrefixLen,
    previousCard: state.activeStateCard ?? params.persistedStateCard,
    turn,
    beforeTokens: beforeHealTokens,
    tailBudgetRatio: tightenedRatio,
    forceCompact: true,
    tokenEstimator,
    stateCardMerger: params.stateCardMerger,
    readFileHeader: params.readFileHeader,
    projectionCache: params.projectionCache,
    buildSystemContext: params.buildSystemContext,
    sortedToolDefinitions,
    totalUsage: params.totalUsage
  });

  if (
    emergencyCompact.compacted &&
    emergencyCompact.stateCard !== undefined &&
    emergencyCompact.projectedMessages !== undefined &&
    emergencyCompact.sysCtx !== undefined
  ) {
    state.projectedMessages = projectMultimodalMessagesForModel({
      messages: emergencyCompact.projectedMessages,
      model: input.model,
      tokenEstimator,
      systemPrompt: emergencyCompact.sysCtx.flatPrompt,
      tools: sortedToolDefinitions
    }).messages;
    state.activeSysCtx = emergencyCompact.sysCtx;
    state.activeStateCard = emergencyCompact.stateCard;
    state.activeCoveredPrefixLen =
      emergencyCompact.coveredPrefixLen ?? state.activeCoveredPrefixLen;
    state.activeCoveredThroughTurn = emergencyCompact.coveredThroughTurn;
    state.isCompactedProjection = true;
    input.onContextCompacted?.(emergencyCompact.coveredThroughTurn);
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
    return true;
  }

  const evictionDetail = evictOldestMessageGroup(
    state.projectedMessages,
    emergencyArchive.archivedCount,
    healAttempt
  );
  if (evictionDetail !== undefined) {
    state.isCompactedProjection = true;
    input.onContextCompacted?.();
    yield await emit({
      type: 'context.healed',
      turn,
      recoveryDetail: evictionDetail
    });
    return true;
  }

  if (emergencyArchive.archivedCount > 0) {
    yield await emit({
      type: 'context.healed',
      turn,
      recoveryDetail: `Emergency Tier-1 archive compressed ${emergencyArchive.archivedCount} tool output(s), reclaiming ${emergencyArchive.reclaimedChars} chars.`
    });
    return true;
  }

  return false;
}
