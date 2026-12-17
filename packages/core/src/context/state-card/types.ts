import type {
  AnchoredStateCard,
  CanonicalMessage,
  ModelProfile,
  SessionGoalAnchor,
  TokenUsage
} from '@fugue/protocol';
import type { DynamicTokenEstimator } from '../../token-estimator.js';

export const DEFAULT_TIER2_TAIL_BUDGET_RATIO = 0.25;
export const MAX_REHYDRATED_FILES = 3;

export const MERGER_SYSTEM_PROMPT = [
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
