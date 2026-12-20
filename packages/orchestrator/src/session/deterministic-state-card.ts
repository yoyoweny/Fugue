import {
  MAX_STATE_CARD_UTF8_BYTES,
  scrubPersonalPathsInText,
  serializeStateCardJson,
  truncateCharsSafe
} from '@fugue/client-core';
import type {
  AgentEngineType,
  AgentPlanSnapshot,
  AnchoredStateCard,
  CanonicalMessage,
  MessageOriginEngineType,
  SessionGoalAnchor,
  Tier0AnchorStore
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID } from '../orchestrator.js';
import {
  extractDeterministicSignals,
  extractFirstUserObjective,
  mergeConsensusAndSwitchEntries,
  mergeRuledOutPreferringResolved
} from './state-card-signals.js';

export interface DeterministicStateCardUpdateParams {
  projectId: string;
  agentId: string;
  workspaceRoot: string;
  messages: readonly CanonicalMessage[];
  anchors: Tier0AnchorStore;
  activePlan?: AgentPlanSnapshot;
  currentEngineType?: AgentEngineType;
  previousEngineType?: AgentEngineType;
  currentModelId?: string;
  focusInstruction?: string;
  incrementGeneration?: boolean;
  maxBytes?: number;
  now?: number;
}

export interface DeterministicStateCardUpdateResult {
  stateCard?: AnchoredStateCard;
  byteLength: number;
  truncated: boolean;
  skipped?: boolean;
  goalAnchor?: SessionGoalAnchor;
}

const stateCardLockQueues = new Map<string, Promise<unknown>>();

/**
 * Serializes all StateCard reads, updates, compactions, and clears per `(projectId, agentId)`
 * so concurrent post-turn updates cannot race against rewind, cleanup, or manual compaction.
 */
export async function withStateCardLock<T>(
  projectId: string,
  agentId: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = `${projectId}\0${agentId}`;
  const prev = stateCardLockQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.catch(() => undefined).then(() => gate);
  stateCardLockQueues.set(key, tail);

  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (stateCardLockQueues.get(key) === tail) {
      stateCardLockQueues.delete(key);
    }
  }
}

function hasSubstantiveGeneralChatActivity(params: {
  messages: readonly CanonicalMessage[];
  activePlan?: AgentPlanSnapshot;
  currentEngineType?: AgentEngineType;
  previousEngineType?: AgentEngineType;
  prevCard?: AnchoredStateCard;
}): boolean {
  if (params.prevCard !== undefined) {
    return true;
  }
  if (params.activePlan !== undefined && params.activePlan.steps.length > 0) {
    return true;
  }
  if (
    params.previousEngineType !== undefined &&
    params.currentEngineType !== undefined &&
    params.previousEngineType !== params.currentEngineType
  ) {
    return true;
  }
  const enginesSeen = new Set<MessageOriginEngineType>();
  for (const msg of params.messages) {
    if (msg.role === 'assistant' && msg.originEngineType !== undefined) {
      enginesSeen.add(msg.originEngineType);
      if (enginesSeen.size > 1) {
        return true;
      }
    }
    for (const block of msg.blocks) {
      if (block.type === 'tool_call' || block.type === 'tool_result') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Deterministic Zero-LLM Tier-0/1 StateCard updater (0 tokens, zero API keys required).
 * Runs after completed turns and during provider-less `session.compact`, maintaining
 * Goal Anchor (for project workspaces), active plan steps, repo-relative modified files +
 * diff stats, cross-turn error resolutions, and deduplicated engine switch logs strictly
 * within 16 KB UTF-8 — while keeping casual `__general__` greetings clean.
 */
export async function updateDeterministicStateCard(
  params: DeterministicStateCardUpdateParams
): Promise<DeterministicStateCardUpdateResult> {
  return withStateCardLock(params.projectId, params.agentId, () =>
    updateDeterministicStateCardUnlocked(params)
  );
}

/**
 * Unlocked variant for callers that already hold `withStateCardLock(projectId, agentId, ...)`
 * across an atomic read-modify-save sequence (such as zero-API-key `compactAgentSession`).
 */
export async function updateDeterministicStateCardUnlocked(
  params: DeterministicStateCardUpdateParams
): Promise<DeterministicStateCardUpdateResult> {
  const { projectId, agentId, workspaceRoot, messages, anchors, activePlan } = params;
    const now = params.now ?? Date.now();
    const isGeneralChat = projectId === GENERAL_WORKSPACE_PROJECT_ID;
    const prevCard = await anchors.loadStateCard?.(projectId, agentId).catch(() => undefined);

    // P0-2: Keep casual `__general__` greeting chats completely free of spurious state-card.json
    // unless explicit `session.compact` (`incrementGeneration === true`) or substantive activity occurred.
    if (
      isGeneralChat &&
      params.incrementGeneration !== true &&
      !hasSubstantiveGeneralChatActivity({
        messages,
        activePlan,
        currentEngineType: params.currentEngineType,
        previousEngineType: params.previousEngineType,
        prevCard
      })
    ) {
      return { byteLength: 0, truncated: false, skipped: true };
    }

    let goalAnchor = await anchors.loadGoalAnchor(projectId, agentId).catch(() => undefined);
    if (!goalAnchor && !isGeneralChat) {
      const firstObjective = extractFirstUserObjective(messages);
      if (firstObjective) {
        goalAnchor = {
          sessionId: agentId,
          initialObjectiveVerbatim: scrubPersonalPathsInText(firstObjective, workspaceRoot),
          hardConstraintsVerbatim: [],
          updatedAt: now
        };
        await anchors.saveGoalAnchor(projectId, goalAnchor).catch(() => {});
      }
    }

    const sinceTurn =
      prevCard !== undefined && params.incrementGeneration !== true
        ? (prevCard.coveredThroughTurn ?? 0)
        : 0;
    const signals = extractDeterministicSignals({
      messages,
      workspaceRoot,
      sinceTurn,
      prevRuledOut: prevCard?.slot4_ruledOutHypothesesAndFixes ?? []
    });

    const explicitSwitchLog: string[] = [];
    if (
      params.previousEngineType !== undefined &&
      params.currentEngineType !== undefined &&
      params.previousEngineType !== params.currentEngineType
    ) {
      const modelSuffix = params.currentModelId ? ` (model=${params.currentModelId})` : '';
      const turnLabel = Math.max(1, signals.maxTurn);
      explicitSwitchLog.push(
        `[Engine Switch @ turn ${turnLabel}] ${params.previousEngineType} -> ${params.currentEngineType}${modelSuffix}`
      );
    }

    const anchorSlot1 = goalAnchor
      ? [`Objective: ${goalAnchor.initialObjectiveVerbatim}`, ...goalAnchor.hardConstraintsVerbatim]
      : [];

    const inProgressStep = activePlan?.steps.find((step) => step.status === 'in_progress');
    const pendingPlanSteps =
      activePlan !== undefined
        ? activePlan.steps
            .filter((step) => step.status === 'in_progress' || step.status === 'pending')
            .map((step) =>
              step.status === 'in_progress' ? `[in_progress] ${step.title}` : step.title
            )
        : undefined;

    const focusTrimmed = params.focusInstruction?.trim() ?? '';
    const nextFocus =
      focusTrimmed.length > 0
        ? `Focused compaction: ${focusTrimmed}`
        : inProgressStep !== undefined
          ? `${activePlan?.title ? `${activePlan.title}: ` : ''}${inProgressStep.title}`
          : signals.latestFocus.length > 0
            ? signals.latestFocus
            : (prevCard?.slot6_currentActiveFocus ?? 'Continuing task execution');

    const nextGeneration =
      params.incrementGeneration === true
        ? (prevCard?.compactionGeneration ?? 0) + 1
        : (prevCard?.compactionGeneration ?? 0);

    const coveredThroughTurn = Math.max(prevCard?.coveredThroughTurn ?? 0, signals.maxTurn);
    const rawTopicCue =
      (nextFocus && nextFocus !== 'Continuing task execution' ? nextFocus : '') ||
      signals.userDirectives[signals.userDirectives.length - 1] ||
      prevCard?.topicCue ||
      '';

    const mergedSlot2 = mergeConsensusAndSwitchEntries([
      ...(prevCard?.slot2_architecturalConsensus ?? []),
      ...signals.engineSwitches,
      ...explicitSwitchLog
    ]);
    const mergedSlot4 = mergeRuledOutPreferringResolved(
      signals.reconciledPrevRuledOut,
      signals.newRuledOut
    );

    const rawCard: AnchoredStateCard = {
      compactionGeneration: nextGeneration,
      slot1_goalAndHardConstraintsRef: [
        ...anchorSlot1,
        ...(prevCard?.slot1_goalAndHardConstraintsRef ?? [])
      ],
      slot2_architecturalConsensus: mergedSlot2,
      slot3_modifiedFilesLedger: [
        ...(prevCard?.slot3_modifiedFilesLedger ?? []),
        ...signals.modifiedFiles
      ],
      slot4_ruledOutHypothesesAndFixes: mergedSlot4,
      slot5_keyUserDirectivesVerbatim: [
        ...(prevCard?.slot5_keyUserDirectivesVerbatim ?? []),
        ...signals.userDirectives
      ],
      slot6_currentActiveFocus: nextFocus,
      slot7_pendingNextSteps:
        pendingPlanSteps !== undefined
          ? pendingPlanSteps
          : (prevCard?.slot7_pendingNextSteps ?? []),
      ...(coveredThroughTurn > 0 ? { coveredThroughTurn } : {}),
      ...(rawTopicCue.length > 0 ? { topicCue: truncateCharsSafe(rawTopicCue, 100, '') } : {})
    };

    const serialized = serializeStateCardJson(rawCard, {
      workspaceRoot,
      maxBytes: params.maxBytes ?? MAX_STATE_CARD_UTF8_BYTES
    });

    await anchors.saveStateCard?.(projectId, agentId, serialized.card).catch(() => {});

    return {
      stateCard: serialized.card,
      byteLength: serialized.byteLength,
      truncated: serialized.truncated,
      ...(goalAnchor !== undefined ? { goalAnchor } : {})
    };
}
