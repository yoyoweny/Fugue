import {
  MAX_STATE_CARD_UTF8_BYTES,
  normalizeRepoRelativePosixPath,
  scrubPersonalPathsInText,
  serializeStateCardJson
} from '@fugue/client-core';
import type {
  AgentEngineType,
  AgentPlanSnapshot,
  AnchoredStateCard,
  CanonicalMessage,
  MessageOriginEngineType,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry,
  SessionGoalAnchor,
  Tier0AnchorStore,
  ToolCallContentBlock
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID } from '../orchestrator.js';
import { isInternalSystemUserPromptText, splitUserBlocksAndFileAttachments } from '../store.js';

const MUTATING_TOOL_NAME_RE =
  /write|edit|patch|create|update|delete|remove|rename|move|replace|apply|insert|append/i;
const FILE_DIFF_MARKER_RE = /\[file\.diff\s*\|\s*path=([^\]\n]+)\]/g;
const UNIFIED_DIFF_PLUS_FILE_RE = /^\+\+\+\s+(?:b\/)?(.+)$/gm;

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
  stateCard: AnchoredStateCard;
  byteLength: number;
  truncated: boolean;
  goalAnchor?: SessionGoalAnchor;
}

function extractFirstUserObjective(messages: readonly CanonicalMessage[]): string | undefined {
  for (const msg of messages) {
    if (msg.role !== 'user') continue;
    const { userText } = splitUserBlocksAndFileAttachments(msg.blocks);
    const trimmed = userText.trim();
    if (trimmed.length > 0 && !isInternalSystemUserPromptText(trimmed)) {
      return trimmed.slice(0, 1_200);
    }
  }
  return undefined;
}

function countDiffStats(diffText: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

function extractPathArg(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'filePath', 'file_path', 'targetPath', 'target_path'] as const) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function formatDiffSummary(toolName: string, additions: number, deletions: number): string {
  if (additions > 0 || deletions > 0) {
    return `Modified via ${toolName} (+${additions}/-${deletions} lines)`;
  }
  return `Modified via ${toolName}`;
}

interface ExtractedTurnSignals {
  modifiedFiles: ModifiedFileLedgerEntry[];
  ruledOut: RuledOutHypothesisEntry[];
  userDirectives: string[];
  engineSwitches: string[];
  latestFocus: string;
  maxTurn: number;
}

function extractDeterministicSignals(params: {
  messages: readonly CanonicalMessage[];
  workspaceRoot: string;
  sinceTurn: number;
}): ExtractedTurnSignals {
  const { messages, workspaceRoot, sinceTurn } = params;
  const modifiedFiles: ModifiedFileLedgerEntry[] = [];
  const ruledOutByKey = new Map<string, RuledOutHypothesisEntry>();
  const unresolvedByToolTarget = new Map<string, string>();
  const userDirectives: string[] = [];
  const engineSwitches: string[] = [];
  const toolCallsById = new Map<string, ToolCallContentBlock>();
  let latestFocus = '';
  let maxTurn = sinceTurn;
  let prevOriginEngine: MessageOriginEngineType | undefined;

  for (const msg of messages) {
    if (msg.turnIndex > maxTurn) {
      maxTurn = msg.turnIndex;
    }
    if (msg.role === 'assistant' && msg.originEngineType) {
      if (
        prevOriginEngine !== undefined &&
        prevOriginEngine !== msg.originEngineType &&
        msg.turnIndex > sinceTurn
      ) {
        const modelSuffix = msg.originModelId ? ` (model=${msg.originModelId})` : '';
        engineSwitches.push(
          `[Engine Switch @ turn ${msg.turnIndex}] ${prevOriginEngine} -> ${msg.originEngineType}${modelSuffix}`
        );
      }
      prevOriginEngine = msg.originEngineType;
    }

    if (msg.turnIndex <= sinceTurn) {
      for (const block of msg.blocks) {
        if (block.type === 'tool_call') {
          toolCallsById.set(block.callId, block);
        }
      }
      continue;
    }

    if (msg.role === 'user') {
      const { userText } = splitUserBlocksAndFileAttachments(msg.blocks);
      const cleaned = scrubPersonalPathsInText(userText, workspaceRoot).replace(/\s+/g, ' ').trim();
      if (cleaned.length > 0 && !isInternalSystemUserPromptText(cleaned)) {
        userDirectives.push(cleaned.slice(0, 220));
        latestFocus = cleaned.slice(0, 200);
      }
      continue;
    }

    for (const block of msg.blocks) {
      if (block.type === 'tool_call') {
        toolCallsById.set(block.callId, block);
        const rawPath = extractPathArg(block.args);
        if (rawPath && MUTATING_TOOL_NAME_RE.test(block.toolName)) {
          const relPath = normalizeRepoRelativePosixPath(rawPath, workspaceRoot);
          if (relPath && relPath !== '.') {
            modifiedFiles.push({
              path: relPath,
              symbolsChanged: [],
              changeSummary: `Modified via ${block.toolName}`
            });
          }
        }
      } else if (block.type === 'tool_result') {
        const call = toolCallsById.get(block.callId);
        const callPath = call ? extractPathArg(call.args) : undefined;
        const targetKey = `${block.toolName}::${callPath ?? ''}`.toLowerCase();

        // Capture structured `[file.diff | path=...]` and unified diff headers with +/- line stats.
        let matchedDiff = false;
        const stats = countDiffStats(block.content);
        FILE_DIFF_MARKER_RE.lastIndex = 0;
        let markerMatch = FILE_DIFF_MARKER_RE.exec(block.content);
        while (markerMatch !== null) {
          const rawPath = markerMatch[1]?.trim();
          if (rawPath) {
            const relPath = normalizeRepoRelativePosixPath(rawPath, workspaceRoot);
            if (relPath && relPath !== '.') {
              modifiedFiles.push({
                path: relPath,
                symbolsChanged: [],
                changeSummary: formatDiffSummary(block.toolName, stats.additions, stats.deletions)
              });
              matchedDiff = true;
            }
          }
          markerMatch = FILE_DIFF_MARKER_RE.exec(block.content);
        }

        if (!matchedDiff && (stats.additions > 0 || stats.deletions > 0)) {
          UNIFIED_DIFF_PLUS_FILE_RE.lastIndex = 0;
          let plusMatch = UNIFIED_DIFF_PLUS_FILE_RE.exec(block.content);
          while (plusMatch !== null) {
            const rawPath = plusMatch[1]?.trim();
            if (rawPath && rawPath !== '/dev/null') {
              const relPath = normalizeRepoRelativePosixPath(rawPath, workspaceRoot);
              if (relPath && relPath !== '.') {
                modifiedFiles.push({
                  path: relPath,
                  symbolsChanged: [],
                  changeSummary: formatDiffSummary(block.toolName, stats.additions, stats.deletions)
                });
                matchedDiff = true;
              }
            }
            plusMatch = UNIFIED_DIFF_PLUS_FILE_RE.exec(block.content);
          }
        }

        if (!matchedDiff && callPath && MUTATING_TOOL_NAME_RE.test(block.toolName) && !block.isError) {
          const relPath = normalizeRepoRelativePosixPath(callPath, workspaceRoot);
          if (relPath && relPath !== '.') {
            modifiedFiles.push({
              path: relPath,
              symbolsChanged: [],
              changeSummary: formatDiffSummary(block.toolName, stats.additions, stats.deletions)
            });
          }
        }

        if (block.isError) {
          const summaryArgs = call
            ? scrubPersonalPathsInText(JSON.stringify(call.args), workspaceRoot).slice(0, 120)
            : block.callId;
          const errSnippet = scrubPersonalPathsInText(block.content, workspaceRoot)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 180);
          const entryKey = `${block.toolName.toLowerCase()}::${summaryArgs.toLowerCase()}`;
          ruledOutByKey.set(entryKey, {
            issue: `${block.toolName} error`,
            failedAttempt: `${block.toolName}(${summaryArgs})`,
            rootCauseOrResolution: errSnippet || 'Tool failed'
          });
          unresolvedByToolTarget.set(targetKey, entryKey);
        } else {
          const priorErrKey = unresolvedByToolTarget.get(targetKey);
          if (priorErrKey) {
            const existing = ruledOutByKey.get(priorErrKey);
            if (existing) {
              existing.rootCauseOrResolution = `${existing.rootCauseOrResolution} -> Resolved on turn ${msg.turnIndex}`;
            }
            unresolvedByToolTarget.delete(targetKey);
          }
        }
      } else if (msg.role === 'assistant' && block.type === 'text') {
        const cleaned = scrubPersonalPathsInText(block.text, workspaceRoot)
          .replace(/\s+/g, ' ')
          .trim();
        if (cleaned.length > 0) {
          latestFocus = cleaned.slice(0, 200);
        }
      }
    }
  }

  return {
    modifiedFiles,
    ruledOut: [...ruledOutByKey.values()],
    userDirectives,
    engineSwitches,
    latestFocus,
    maxTurn
  };
}

/**
 * Deterministic Zero-LLM Tier-0/1 StateCard updater (0 tokens, zero API keys required).
 * Runs after every completed ACP or Native turn and during provider-less `session.compact`,
 * maintaining Tier-0 goal anchor, active plan steps, repo-relative modified files + diff stats,
 * error resolutions, and engine switch log strictly within 16 KB UTF-8.
 */
export async function updateDeterministicStateCard(
  params: DeterministicStateCardUpdateParams
): Promise<DeterministicStateCardUpdateResult> {
  const { projectId, agentId, workspaceRoot, messages, anchors, activePlan } = params;
  const now = params.now ?? Date.now();

  let goalAnchor = await anchors.loadGoalAnchor(projectId, agentId).catch(() => undefined);
  if (!goalAnchor && projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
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

  const prevCard = await anchors.loadStateCard?.(projectId, agentId).catch(() => undefined);
  const sinceTurn =
    prevCard !== undefined && params.incrementGeneration !== true
      ? (prevCard.coveredThroughTurn ?? 0)
      : 0;
  const signals = extractDeterministicSignals({ messages, workspaceRoot, sinceTurn });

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

  const rawCard: AnchoredStateCard = {
    compactionGeneration: nextGeneration,
    slot1_goalAndHardConstraintsRef: [
      ...anchorSlot1,
      ...(prevCard?.slot1_goalAndHardConstraintsRef ?? [])
    ],
    slot2_architecturalConsensus: [
      ...(prevCard?.slot2_architecturalConsensus ?? []),
      ...signals.engineSwitches,
      ...explicitSwitchLog
    ],
    slot3_modifiedFilesLedger: [
      ...(prevCard?.slot3_modifiedFilesLedger ?? []),
      ...signals.modifiedFiles
    ],
    slot4_ruledOutHypothesesAndFixes: [
      ...(prevCard?.slot4_ruledOutHypothesesAndFixes ?? []),
      ...signals.ruledOut
    ],
    slot5_keyUserDirectivesVerbatim: [
      ...(prevCard?.slot5_keyUserDirectivesVerbatim ?? []),
      ...signals.userDirectives
    ],
    slot6_currentActiveFocus: nextFocus,
    slot7_pendingNextSteps:
      pendingPlanSteps !== undefined ? pendingPlanSteps : (prevCard?.slot7_pendingNextSteps ?? []),
    ...(coveredThroughTurn > 0 ? { coveredThroughTurn } : {}),
    ...(rawTopicCue.length > 0 ? { topicCue: rawTopicCue.slice(0, 100) } : {})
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
