import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  computeTriggerThreshold,
  resolveModelThinkingSupport,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ModelProfile,
  type ModelProviderAdapter,
  type ModifiedFileLedgerEntry,
  type RuledOutHypothesisEntry,
  type SessionGoalAnchor,
  type TokenUsage,
  type ToolCallContentBlock
} from '@fugue/protocol';
import type { DynamicTokenEstimator } from '../token-estimator.js';

export const DEFAULT_TIER2_TAIL_BUDGET_RATIO = 0.25;
export const MAX_REHYDRATED_FILES = 3;

const MERGER_SYSTEM_PROMPT = [
  'You are the Fugue Tier-2 Incremental State Card Merger.',
  'Your job is to incrementally merge the previous AnchoredStateCard (if present) with the newly overflowed conversation turns (DeltaTurns) into an updated 7-slot JSON AnchoredStateCard.',
  'CRITICAL ANTI-DRIFT RULES:',
  '1. NEVER summarize-of-summaries destructively. Carry forward ALL prior architectural decisions, modified file paths & changed symbols, ruled-out failed hypotheses/fixes, and verbatim user directives.',
  '2. NEVER alter or weaken Tier-0 hard constraints.',
  '3. Preserve exact file paths, symbol names, error codes, and concrete root causes.',
  '4. Respond ONLY with a valid JSON object matching this exact schema:',
  '{',
  '  "compactionGeneration": number,',
  '  "slot1_goalAndHardConstraintsRef": string[],',
  '  "slot2_architecturalConsensus": string[],',
  '  "slot3_modifiedFilesLedger": [{ "path": string, "symbolsChanged": string[], "changeSummary": string }],',
  '  "slot4_ruledOutHypothesesAndFixes": [{ "issue": string, "failedAttempt": string, "rootCauseOrResolution": string }],',
  '  "slot5_keyUserDirectivesVerbatim": string[],',
  '  "slot6_currentActiveFocus": string,',
  '  "slot7_pendingNextSteps": string[]',
  '}'
].join('\n');

export interface SafeSplitOptions {
  model: Pick<ModelProfile, 'maxContextWindow' | 'effectiveContextLimit' | 'maxOutputTokens'>;
  tokenEstimator: DynamicTokenEstimator;
  /** Fraction of effectiveContextLimit reserved for verbatim tail (default: 0.25). */
  tailBudgetRatio?: number;
  /** Optional explicit token budget for retained verbatim tail. */
  tailTokenBudget?: number;
  /** Minimum atomic message groups kept verbatim when possible (default: 1). */
  minRetainedGroups?: number;
  /** Force compacting at least one group even if messages fit under tailBudget (e.g. manual /compact). */
  forceCompact?: boolean;
}

export interface CompactionSplitResult {
  deltaMessages: CanonicalMessage[];
  retainedMessages: CanonicalMessage[];
  splitIndex: number;
}

export type ReadFileHeaderFn = (
  filePath: string,
  workspaceRoot: string
) => Promise<string | undefined>;

export interface RehydratedFileHeader {
  path: string;
  headerPreview: string;
}

export interface StateCardMergeInput {
  model: ModelProfile;
  previousCard?: AnchoredStateCard;
  goalAnchor?: SessionGoalAnchor;
  deltaMessages: readonly CanonicalMessage[];
  retainedMessages: readonly CanonicalMessage[];
  workspaceRoot: string;
  /** Optional focus directive from manual `/compact [focus]`. */
  focusInstruction?: string;
  /** Optional callback to fetch file head signatures for workspace re-hydration. */
  readFileHeader?: ReadFileHeaderFn;
  signal?: AbortSignal;
}

export interface StateCardMergeResult {
  stateCard: AnchoredStateCard;
  rehydratedFiles: RehydratedFileHeader[];
  usedFallback: boolean;
  compactionUsage?: TokenUsage;
}

/**
 * Exact sweet-spot Tier-2 compaction trigger predicate:
 * triggers iff `estimatedInputTokens >= effectiveContextLimit - outputReserve`.
 */
export function shouldTriggerTier2Compaction(
  estimatedInputTokens: number,
  model: Pick<ModelProfile, 'maxContextWindow' | 'effectiveContextLimit' | 'maxOutputTokens'>
): boolean {
  return estimatedInputTokens >= computeTriggerThreshold(model);
}

interface AtomicMessageGroup {
  startIndex: number;
  messages: CanonicalMessage[];
}

function hasToolCallBlock(message: CanonicalMessage): boolean {
  return message.blocks.some((block) => block.type === 'tool_call');
}

/**
 * Partitions messages into atomic groups that NEVER separate an
 * `assistant(tool_call)` message from its matching `tool(tool_result)` response(s).
 */
function buildAtomicGroups(messages: readonly CanonicalMessage[]): AtomicMessageGroup[] {
  const groups: AtomicMessageGroup[] = [];
  let i = 0;

  while (i < messages.length) {
    const current = messages[i];
    if (current === undefined) {
      i += 1;
      continue;
    }

    if (current.role === 'assistant' && hasToolCallBlock(current)) {
      const grouped: CanonicalMessage[] = [current];
      let j = i + 1;
      while (j < messages.length) {
        const nextMsg = messages[j];
        if (nextMsg !== undefined && nextMsg.role === 'tool') {
          grouped.push(nextMsg);
          j += 1;
        } else {
          break;
        }
      }
      groups.push({ startIndex: i, messages: grouped });
      i = j;
      continue;
    }

    if (current.role === 'tool' && groups.length > 0) {
      // Defensive: never allow an orphaned tool message to open a standalone group.
      const prevGroup = groups[groups.length - 1];
      if (prevGroup !== undefined) {
        prevGroup.messages.push(current);
        i += 1;
        continue;
      }
    }

    groups.push({ startIndex: i, messages: [current] });
    i += 1;
  }

  return groups;
}

/**
 * Finds a safe Tier-2 compaction split point that retains ~25% of
 * `effectiveContextLimit` as a verbatim recent tail while strictly preserving
 * every paired `assistant(tool_call)` + `tool(tool_result)` boundary.
 */
export function findSafeCompactionSplit(
  messages: readonly CanonicalMessage[],
  options: SafeSplitOptions
): CompactionSplitResult {
  if (messages.length === 0) {
    return { deltaMessages: [], retainedMessages: [], splitIndex: 0 };
  }

  const groups = buildAtomicGroups(messages);
  if (groups.length === 0) {
    return { deltaMessages: [], retainedMessages: [...messages], splitIndex: 0 };
  }

  if (groups.length === 1) {
    if (options.forceCompact) {
      return {
        deltaMessages: [...messages],
        retainedMessages: [],
        splitIndex: messages.length
      };
    }
    return {
      deltaMessages: [],
      retainedMessages: [...messages],
      splitIndex: 0
    };
  }

  const ratio = options.tailBudgetRatio ?? DEFAULT_TIER2_TAIL_BUDGET_RATIO;
  const tailBudget =
    options.tailTokenBudget ??
    Math.max(1, Math.floor(options.model.effectiveContextLimit * ratio));
  const minRetainedGroups = Math.max(
    0,
    Math.min(options.minRetainedGroups ?? 1, groups.length - 1)
  );

  let retainedGroupStart = groups.length;
  let retainedTokens = 0;

  for (let g = groups.length - 1; g >= 1; g -= 1) {
    const group = groups[g];
    if (group === undefined) {
      continue;
    }

    const groupTokens = options.tokenEstimator.estimateMessages(group.messages);
    const retainedCountSoFar = groups.length - retainedGroupStart;

    if (retainedCountSoFar < minRetainedGroups) {
      retainedGroupStart = g;
      retainedTokens += groupTokens;
      continue;
    }

    if (retainedTokens + groupTokens <= tailBudget) {
      retainedGroupStart = g;
      retainedTokens += groupTokens;
    } else {
      break;
    }
  }

  // If forced compaction (e.g. manual /compact) and budget kept almost everything except group 0,
  // still compact down to `minRetainedGroups` so the user gets meaningful contraction.
  if (options.forceCompact && retainedGroupStart <= 1 && groups.length > minRetainedGroups) {
    retainedGroupStart = Math.max(1, groups.length - Math.max(1, minRetainedGroups));
  }

  if (retainedGroupStart <= 0) {
    return {
      deltaMessages: [],
      retainedMessages: [...messages],
      splitIndex: 0
    };
  }

  const splitGroup = groups[retainedGroupStart];
  const splitIndex = splitGroup !== undefined ? splitGroup.startIndex : messages.length;

  return {
    deltaMessages: messages.slice(0, splitIndex),
    retainedMessages: messages.slice(splitIndex),
    splitIndex
  };
}

/**
 * Default sandbox-safe workspace file header reader for post-compaction re-hydration.
 * Returns up to `maxLines` / `maxChars` of the file head, or `undefined` if outside workspace or missing.
 */
export function createWorkspaceFileHeaderReader(
  maxLines = 20,
  maxChars = 1_200
): ReadFileHeaderFn {
  return async (filePath: string, workspaceRoot: string): Promise<string | undefined> => {
    const resolvedRoot = path.resolve(workspaceRoot);
    const resolvedFile = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(resolvedRoot, filePath);

    const relative = path.relative(resolvedRoot, resolvedFile);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return undefined;
    }

    try {
      const content = await readFile(resolvedFile, 'utf8');
      const lines = content.split(/\r?\n/).slice(0, maxLines);
      const numbered = lines.map((line, idx) => `${idx + 1}: ${line}`).join('\n');
      return numbered.length > maxChars ? `${numbered.slice(0, maxChars - 3)}...` : numbered;
    } catch {
      return undefined;
    }
  };
}

export function formatRehydratedFilesSection(
  rehydratedFiles: readonly RehydratedFileHeader[]
): string | undefined {
  if (rehydratedFiles.length === 0) {
    return undefined;
  }

  const blocks = rehydratedFiles.map(
    (item) => `### Active File Re-Hydration: \`${item.path}\`\n\`\`\`\n${item.headerPreview}\n\`\`\``
  );
  return `## Workspace Re-Hydration (Recently Modified Files)\n${blocks.join('\n\n')}`;
}

function dedupeStrings(items: readonly string[]): string[] {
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

function mergeFileLedgers(
  prev: readonly ModifiedFileLedgerEntry[],
  next: readonly ModifiedFileLedgerEntry[]
): ModifiedFileLedgerEntry[] {
  const byPath = new Map<string, ModifiedFileLedgerEntry>();
  const order: string[] = [];

  const upsert = (entry: ModifiedFileLedgerEntry): void => {
    const normalizedPath = entry.path.trim();
    if (normalizedPath.length === 0) {
      return;
    }
    const existing = byPath.get(normalizedPath);
    if (!existing) {
      order.push(normalizedPath);
      byPath.set(normalizedPath, {
        path: normalizedPath,
        symbolsChanged: dedupeStrings(entry.symbolsChanged),
        changeSummary: entry.changeSummary.trim()
      });
      return;
    }

    const mergedSymbols = dedupeStrings([...existing.symbolsChanged, ...entry.symbolsChanged]);
    const nextSummary = entry.changeSummary.trim();
    const mergedSummary =
      nextSummary.length === 0
        ? existing.changeSummary
        : existing.changeSummary.length === 0 ||
            nextSummary.toLowerCase().includes(existing.changeSummary.toLowerCase())
          ? nextSummary
          : existing.changeSummary.toLowerCase().includes(nextSummary.toLowerCase())
            ? existing.changeSummary
            : `${existing.changeSummary}; ${nextSummary}`;

    byPath.set(normalizedPath, {
      path: normalizedPath,
      symbolsChanged: mergedSymbols,
      changeSummary: mergedSummary
    });
  };

  for (const entry of prev) {
    upsert(entry);
  }
  for (const entry of next) {
    upsert(entry);
  }

  const merged: ModifiedFileLedgerEntry[] = [];
  for (const filePath of order) {
    const item = byPath.get(filePath);
    if (item !== undefined) {
      merged.push(item);
    }
  }
  return merged;
}

function mergeRuledOutHypotheses(
  prev: readonly RuledOutHypothesisEntry[],
  next: readonly RuledOutHypothesisEntry[]
): RuledOutHypothesisEntry[] {
  const seen = new Set<string>();
  const out: RuledOutHypothesisEntry[] = [];

  const add = (entry: RuledOutHypothesisEntry): void => {
    const issue = entry.issue.trim();
    const failedAttempt = entry.failedAttempt.trim();
    const rootCauseOrResolution = entry.rootCauseOrResolution.trim();
    if (issue.length === 0 && failedAttempt.length === 0) {
      return;
    }
    const key = `${issue.toLowerCase()}::${failedAttempt.toLowerCase()}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    out.push({ issue, failedAttempt, rootCauseOrResolution });
  };

  for (const entry of prev) {
    add(entry);
  }
  for (const entry of next) {
    add(entry);
  }
  return out;
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function parseModifiedFileLedger(value: unknown): ModifiedFileLedgerEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: ModifiedFileLedgerEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec['path'] !== 'string' || rec['path'].trim().length === 0) {
      continue;
    }
    out.push({
      path: rec['path'].trim(),
      symbolsChanged: parseStringArray(rec['symbolsChanged']),
      changeSummary: typeof rec['changeSummary'] === 'string' ? rec['changeSummary'].trim() : ''
    });
  }
  return out;
}

function parseRuledOutHypotheses(value: unknown): RuledOutHypothesisEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: RuledOutHypothesisEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const issue = typeof rec['issue'] === 'string' ? rec['issue'].trim() : '';
    const failedAttempt =
      typeof rec['failedAttempt'] === 'string' ? rec['failedAttempt'].trim() : '';
    const rootCauseOrResolution =
      typeof rec['rootCauseOrResolution'] === 'string' ? rec['rootCauseOrResolution'].trim() : '';
    if (issue.length === 0 && failedAttempt.length === 0) {
      continue;
    }
    out.push({ issue, failedAttempt, rootCauseOrResolution });
  }
  return out;
}

function tryExtractCandidateCard(rawText: string): Partial<AnchoredStateCard> | undefined {
  const candidates: string[] = [];
  const trimmed = rawText.trim();
  if (trimmed.length > 0) {
    candidates.push(trimmed);
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch?.[1] !== undefined) {
    candidates.push(fenceMatch[1].trim());
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        continue;
      }
      const rec = parsed as Record<string, unknown>;
      const hasRecognizedSlot =
        'slot1_goalAndHardConstraintsRef' in rec ||
        'slot2_architecturalConsensus' in rec ||
        'slot3_modifiedFilesLedger' in rec ||
        'slot4_ruledOutHypothesesAndFixes' in rec ||
        'slot5_keyUserDirectivesVerbatim' in rec ||
        'slot6_currentActiveFocus' in rec ||
        'slot7_pendingNextSteps' in rec;

      if (!hasRecognizedSlot) {
        continue;
      }

      return {
        slot1_goalAndHardConstraintsRef: parseStringArray(rec['slot1_goalAndHardConstraintsRef']),
        slot2_architecturalConsensus: parseStringArray(rec['slot2_architecturalConsensus']),
        slot3_modifiedFilesLedger: parseModifiedFileLedger(rec['slot3_modifiedFilesLedger']),
        slot4_ruledOutHypothesesAndFixes: parseRuledOutHypotheses(
          rec['slot4_ruledOutHypothesesAndFixes']
        ),
        slot5_keyUserDirectivesVerbatim: parseStringArray(rec['slot5_keyUserDirectivesVerbatim']),
        slot6_currentActiveFocus:
          typeof rec['slot6_currentActiveFocus'] === 'string'
            ? rec['slot6_currentActiveFocus'].trim()
            : '',
        slot7_pendingNextSteps: parseStringArray(rec['slot7_pendingNextSteps'])
      };
    } catch {
      // Try next extraction heuristic
    }
  }

  return undefined;
}

function extractFallbackSignalsFromDelta(
  deltaMessages: readonly CanonicalMessage[]
): {
  modifiedFiles: ModifiedFileLedgerEntry[];
  ruledOut: RuledOutHypothesisEntry[];
  userDirectives: string[];
  latestFocus: string;
} {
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

function buildMergeUserPrompt(input: StateCardMergeInput, nextGeneration: number): string {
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

function isFileReferencedInMessages(
  filePath: string,
  messages: readonly CanonicalMessage[]
): boolean {
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (normalized.length === 0) {
    return false;
  }

  for (const msg of messages) {
    for (const block of msg.blocks) {
      if (block.type === 'text' && block.text.includes(normalized)) {
        return true;
      }
      if (block.type === 'tool_call') {
        const pathArg = block.args['path'];
        if (typeof pathArg === 'string' && pathArg.replace(/\\/g, '/').trim() === normalized) {
          return true;
        }
      }
      if (block.type === 'tool_result' && block.content.includes(normalized)) {
        return true;
      }
    }
  }

  return false;
}

function finalizeMergedCard(params: {
  nextGeneration: number;
  previousCard?: AnchoredStateCard;
  goalAnchor?: SessionGoalAnchor;
  candidate?: Partial<AnchoredStateCard>;
  fallbackSignals: ReturnType<typeof extractFallbackSignalsFromDelta>;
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

/**
 * Tier-2 7-Slot AnchoredStateCard Incremental Merger with:
 * - Lossless carry-forward union across generations (zero summary-of-summaries decay)
 * - Robust JSON extraction + deterministic fallback merger on malformed model output
 * - Post-compaction workspace re-hydration of up to 3 active modified files
 */
export class AnchoredStateCardMerger {
  constructor(private readonly provider: ModelProviderAdapter) {}

  async merge(input: StateCardMergeInput): Promise<StateCardMergeResult> {
    const nextGeneration = (input.previousCard?.compactionGeneration ?? 0) + 1;
    const fallbackSignals = extractFallbackSignalsFromDelta(input.deltaMessages);
    const mergeUserPrompt = buildMergeUserPrompt(input, nextGeneration);

    let rawOutput = '';
    let compactionUsage: TokenUsage | undefined;
    let candidateCard: Partial<AnchoredStateCard> | undefined;

    try {
      const mergeMessage: CanonicalMessage = {
        id: `tier2_merge_gen_${nextGeneration}`,
        role: 'user',
        turnIndex: 0,
        blocks: [{ type: 'text', text: mergeUserPrompt }],
        createdAt: Date.now()
      };

      const thinkingSupport = resolveModelThinkingSupport(input.model.capabilities);
      for await (const chunk of this.provider.streamInference({
        model: input.model,
        systemPrompt: MERGER_SYSTEM_PROMPT,
        systemSegments: [
          {
            id: 'global_static',
            content: MERGER_SYSTEM_PROMPT,
            cacheable: true
          }
        ],
        messages: [mergeMessage],
        tools: [],
        ...(thinkingSupport.mode === 'none' ? { temperature: 0 } : {}),
        maxOutputTokens: Math.min(input.model.maxOutputTokens, 4_096),
        ...(input.signal !== undefined ? { signal: input.signal } : {})
      })) {
        if (chunk.type === 'text_delta') {
          rawOutput += chunk.delta;
        } else if (chunk.type === 'usage') {
          compactionUsage = {
            inputTokens: chunk.usage.inputTokens || (compactionUsage?.inputTokens ?? 0),
            cacheReadTokens:
              chunk.usage.cacheReadTokens || (compactionUsage?.cacheReadTokens ?? 0),
            cacheWriteTokens:
              chunk.usage.cacheWriteTokens || (compactionUsage?.cacheWriteTokens ?? 0),
            outputTokens: chunk.usage.outputTokens || (compactionUsage?.outputTokens ?? 0),
            ...(chunk.usage.reasoningTokens !== undefined
              ? { reasoningTokens: chunk.usage.reasoningTokens }
              : compactionUsage?.reasoningTokens !== undefined
                ? { reasoningTokens: compactionUsage.reasoningTokens }
                : {})
          };
        }
      }

      candidateCard = tryExtractCandidateCard(rawOutput);
    } catch (err) {
      if (input.signal?.aborted) {
        throw err;
      }
      candidateCard = undefined;
    }

    const usedFallback = candidateCard === undefined;
    const stateCard = finalizeMergedCard({
      nextGeneration,
      previousCard: input.previousCard,
      goalAnchor: input.goalAnchor,
      candidate: candidateCard,
      fallbackSignals,
      focusInstruction: input.focusInstruction,
      deltaMessages: input.deltaMessages
    });

    const rehydratedFiles: RehydratedFileHeader[] = [];
    if (input.readFileHeader !== undefined && stateCard.slot3_modifiedFilesLedger.length > 0) {
      // Pick up to the 3 most recently modified files absent from retained verbatim tail
      const recentEntries = [...stateCard.slot3_modifiedFilesLedger].reverse();
      for (const entry of recentEntries) {
        if (rehydratedFiles.length >= MAX_REHYDRATED_FILES) {
          break;
        }
        if (isFileReferencedInMessages(entry.path, input.retainedMessages)) {
          continue;
        }
        try {
          const headerPreview = await input.readFileHeader(entry.path, input.workspaceRoot);
          if (headerPreview !== undefined && headerPreview.trim().length > 0) {
            rehydratedFiles.push({
              path: entry.path,
              headerPreview: headerPreview.trim()
            });
          }
        } catch {
          // Best-effort re-hydration; never abort compaction due to missing/unreadable files
        }
      }
    }

    return {
      stateCard,
      rehydratedFiles,
      usedFallback,
      ...(compactionUsage !== undefined ? { compactionUsage } : {})
    };
  }
}
