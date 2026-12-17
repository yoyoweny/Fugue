import type {
  AnchoredStateCard,
  CanonicalMessage,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry,
  SessionGoalAnchor,
  ToolCallContentBlock
} from '@fugue/protocol';
import {
  dedupeStrings,
  mergeFileLedgers,
  mergeRuledOutHypotheses
} from './card-parsing.js';
import type { StateCardMergeInput } from './types.js';

export interface FallbackDeltaSignals {
  modifiedFiles: ModifiedFileLedgerEntry[];
  ruledOut: RuledOutHypothesisEntry[];
  userDirectives: string[];
  latestFocus: string;
}

export function extractFallbackSignalsFromDelta(
  deltaMessages: readonly CanonicalMessage[]
): FallbackDeltaSignals {
  const modifiedFiles: ModifiedFileLedgerEntry[] = [];
  const ruledOut: RuledOutHypothesisEntry[] = [];
  const userDirectives: string[] = [];
  const toolCallsById = new Map<string, ToolCallContentBlock>();
  let latestFocus = '';

  for (const msg of deltaMessages) {
    for (const block of msg.blocks) {
      if (msg.role === 'user' && block.type === 'text') {
        const text = block.text.trim();
        if (text.length > 0 && !text.startsWith('[Session compacted')) {
          userDirectives.push(text.slice(0, 240));
          latestFocus = text.slice(0, 200);
        }
      } else if (block.type === 'tool_call') {
        toolCallsById.set(block.callId, block);
        const pathArg = block.args['path'];
        if (
          typeof pathArg === 'string' &&
          pathArg.trim().length > 0 &&
          /edit|write|patch|create|update/i.test(block.toolName)
        ) {
          modifiedFiles.push({
            path: pathArg.trim(),
            symbolsChanged: [],
            changeSummary: `Modified via ${block.toolName}`
          });
        }
      } else if (block.type === 'tool_result' && block.isError) {
        const call = toolCallsById.get(block.callId);
        const summaryArgs = call ? JSON.stringify(call.args).slice(0, 140) : block.callId;
        ruledOut.push({
          issue: `${block.toolName} error`,
          failedAttempt: `${block.toolName}(${summaryArgs})`,
          rootCauseOrResolution: block.content.trim().slice(0, 220)
        });
      } else if (msg.role === 'assistant' && block.type === 'text' && block.text.trim().length > 0) {
        latestFocus = block.text.trim().slice(0, 200);
      }
    }
  }

  return { modifiedFiles, ruledOut, userDirectives, latestFocus };
}

function serializeDeltaMessagesForMerge(deltaMessages: readonly CanonicalMessage[]): string {
  const lines: string[] = [];
  for (const msg of deltaMessages) {
    lines.push(`--- [${msg.role.toUpperCase()} | turn=${msg.turnIndex}] ---`);
    for (const block of msg.blocks) {
      switch (block.type) {
        case 'text':
          lines.push(block.text);
          break;
        case 'thinking':
          lines.push(`[thinking] ${block.thinking}`);
          break;
        case 'image':
          lines.push(`[image] ${block.fileName ?? block.mimeType}`);
          break;
        case 'tool_call':
          lines.push(
            `[tool_call ${block.callId}] ${block.toolName}(${block.rawArgumentsJson ?? JSON.stringify(block.args)})`
          );
          break;
        case 'tool_result':
          lines.push(
            `[tool_result ${block.callId} | ${block.toolName} | isError=${block.isError}]\n${block.content}`
          );
          break;
      }
    }
  }
  return lines.join('\n');
}

export function buildMergeUserPrompt(input: StateCardMergeInput, nextGeneration: number): string {
  const sections: string[] = [];

  sections.push(`Target compactionGeneration: ${nextGeneration}`);

  if (input.goalAnchor !== undefined) {
    sections.push(
      `## Tier-0 Goal Anchor (Immutable Reference)\nObjective: ${input.goalAnchor.initialObjectiveVerbatim}\nHard Constraints:\n${
        input.goalAnchor.hardConstraintsVerbatim.length > 0
          ? input.goalAnchor.hardConstraintsVerbatim.map((c) => `- ${c}`).join('\n')
          : '- (none)'
      }`
    );
  }

  if (input.focusInstruction !== undefined && input.focusInstruction.trim().length > 0) {
    sections.push(
      `## User Compaction Focus Directive (/compact)\nPrioritize retaining all concrete context relevant to: ${input.focusInstruction.trim()}`
    );
  }

  if (input.previousCard !== undefined) {
    sections.push(
      `## Previous AnchoredStateCard (Gen ${input.previousCard.compactionGeneration})\n${JSON.stringify(input.previousCard, null, 2)}`
    );
  } else {
    sections.push('## Previous AnchoredStateCard\n(none — this is Generation 1)');
  }

  sections.push(
    `## Overflowed DeltaTurns to Incrementally Merge (${input.deltaMessages.length} message(s))\n${serializeDeltaMessagesForMerge(input.deltaMessages)}`
  );

  return sections.join('\n\n');
}

export function finalizeMergedCard(params: {
  nextGeneration: number;
  previousCard?: AnchoredStateCard;
  goalAnchor?: SessionGoalAnchor;
  candidate?: Partial<AnchoredStateCard>;
  fallbackSignals: FallbackDeltaSignals;
  focusInstruction?: string;
  deltaMessages?: readonly CanonicalMessage[];
}): AnchoredStateCard {
  const prev = params.previousCard;
  const cand = params.candidate;
  const fallback = params.fallbackSignals;

  const anchorRefs = params.goalAnchor
    ? [
        `Objective: ${params.goalAnchor.initialObjectiveVerbatim}`,
        ...params.goalAnchor.hardConstraintsVerbatim
      ]
    : [];

  const slot1 = dedupeStrings([
    ...anchorRefs,
    ...(prev?.slot1_goalAndHardConstraintsRef ?? []),
    ...(cand?.slot1_goalAndHardConstraintsRef ?? [])
  ]);

  const slot2 = dedupeStrings([
    ...(prev?.slot2_architecturalConsensus ?? []),
    ...(cand?.slot2_architecturalConsensus ?? [])
  ]);

  const slot3 = mergeFileLedgers(
    prev?.slot3_modifiedFilesLedger ?? [],
    cand !== undefined ? (cand.slot3_modifiedFilesLedger ?? []) : fallback.modifiedFiles
  );

  const slot4 = mergeRuledOutHypotheses(
    prev?.slot4_ruledOutHypothesesAndFixes ?? [],
    cand !== undefined ? (cand.slot4_ruledOutHypothesesAndFixes ?? []) : fallback.ruledOut
  );

  const slot5 = dedupeStrings([
    ...(prev?.slot5_keyUserDirectivesVerbatim ?? []),
    ...(cand !== undefined ? (cand.slot5_keyUserDirectivesVerbatim ?? []) : fallback.userDirectives)
  ]);

  const focusTrimmed = params.focusInstruction?.trim() ?? '';
  const slot6 =
    cand?.slot6_currentActiveFocus && cand.slot6_currentActiveFocus.length > 0
      ? cand.slot6_currentActiveFocus
      : focusTrimmed.length > 0
        ? `Focused compaction: ${focusTrimmed}`
        : fallback.latestFocus.length > 0
          ? fallback.latestFocus
          : (prev?.slot6_currentActiveFocus ?? 'Continuing task execution');

  const slot7 =
    cand?.slot7_pendingNextSteps && cand.slot7_pendingNextSteps.length > 0
      ? dedupeStrings(cand.slot7_pendingNextSteps)
      : dedupeStrings(prev?.slot7_pendingNextSteps ?? []);

  const deltaMaxTurn = (params.deltaMessages ?? []).reduce(
    (max, msg) => (msg.turnIndex > max ? msg.turnIndex : max),
    0
  );
  const coveredThroughTurn =
    deltaMaxTurn > 0
      ? Math.max(deltaMaxTurn, prev?.coveredThroughTurn ?? 0)
      : prev?.coveredThroughTurn;

  const rawTopicCue =
    cand?.topicCue?.trim() ||
    (slot6.length > 0 && slot6 !== 'Continuing task execution' ? slot6 : '') ||
    fallback.userDirectives[fallback.userDirectives.length - 1] ||
    prev?.topicCue ||
    '';
  const topicCue =
    rawTopicCue.length > 100 ? `${rawTopicCue.slice(0, 97).trimEnd()}...` : rawTopicCue;

  return {
    compactionGeneration: params.nextGeneration,
    slot1_goalAndHardConstraintsRef: slot1,
    slot2_architecturalConsensus: slot2,
    slot3_modifiedFilesLedger: slot3,
    slot4_ruledOutHypothesesAndFixes: slot4,
    slot5_keyUserDirectivesVerbatim: slot5,
    slot6_currentActiveFocus: slot6,
    slot7_pendingNextSteps: slot7,
    ...(coveredThroughTurn !== undefined ? { coveredThroughTurn } : {}),
    ...(topicCue.length > 0 ? { topicCue } : {})
  };
}
