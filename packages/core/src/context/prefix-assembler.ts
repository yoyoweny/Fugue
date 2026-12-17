import type {
  AnchoredStateCard,
  SessionGoalAnchor,
  SystemPromptSegment
} from '@fugue/protocol';
import type { DynamicTokenEstimator } from '../token-estimator.js';

export interface AssembleContextSegmentsParams {
  /** Segment 1 (cacheable): static core system prompt with zero timestamps or random values. */
  globalStaticPrompt: string;
  /** Segment 2 (cacheable): hierarchical workspace/subdirectory project rules (e.g. AGENTS.md chain). */
  projectRules?: readonly string[];
  /** Segment 2 (cacheable): verbatim Tier-0 session goal anchor (initial objective + hard constraints). */
  goalAnchor?: SessionGoalAnchor;
  /** Segment 2 (cacheable): optional read-only knowledge catalog map summary. */
  knowledgeCatalogSummary?: string;
  /** Segment 2 (cacheable): optional static collaboration role topology / member charter that rarely changes. */
  collabStaticTopology?: string;
  /** Segment 4 (non-cacheable): optional dynamic CollabGroup snapshot placed after cached prefixes to prevent multi-agent cache invalidation. */
  collabGroupSnapshot?: string;
  /** Segment 3 (cacheable): Tier-2 7-slot AnchoredStateCard (mutates ONLY on compaction turns). */
  stateCard?: AnchoredStateCard;
  /** Segment 4 (non-cacheable): volatile tail context such as re-hydrated active file headers. */
  dynamicTailSections?: readonly string[];
}

function formatBulletList(items: readonly string[]): string {
  if (items.length === 0) {
    return '- (none)';
  }
  return items.map((item) => `- ${item}`).join('\n');
}

function formatNumberedList(items: readonly string[]): string {
  if (items.length === 0) {
    return '1. (none)';
  }
  return items.map((item, idx) => `${idx + 1}. ${item}`).join('\n');
}

/**
 * Deterministically renders a Tier-2 7-slot AnchoredStateCard without any
 * timestamps or unstable formatting so Segment 3 stays 100% byte-stable between compactions.
 */
export function renderAnchoredStateCard(card: AnchoredStateCard): string {
  const ledgerLines =
    card.slot3_modifiedFilesLedger.length === 0
      ? '- (none)'
      : card.slot3_modifiedFilesLedger
          .map((entry) => {
            const symbols =
              entry.symbolsChanged.length > 0
                ? ` [symbols: ${entry.symbolsChanged.join(', ')}]`
                : '';
            return `- \`${entry.path}\`${symbols}: ${entry.changeSummary}`;
          })
          .join('\n');

  const ruledOutLines =
    card.slot4_ruledOutHypothesesAndFixes.length === 0
      ? '- (none)'
      : card.slot4_ruledOutHypothesesAndFixes
          .map(
            (entry) =>
              `- Issue: ${entry.issue} | Failed Attempt: ${entry.failedAttempt} | Root Cause/Resolution: ${entry.rootCauseOrResolution}`
          )
          .join('\n');

  const coverageSuffix =
    card.coveredThroughTurn !== undefined ? ` | Covered Through Turn ${card.coveredThroughTurn}` : '';
  const topicLine =
    card.topicCue && card.topicCue.trim().length > 0
      ? [`Topic Cue: ${card.topicCue.trim()}`]
      : [];

  return [
    `## Tier-2 Anchored State Card (Generation ${card.compactionGeneration}${coverageSuffix})`,
    ...topicLine,
    '### 1. Goal & Hard Constraints Progress',
    formatBulletList(card.slot1_goalAndHardConstraintsRef),
    '### 2. Architectural Consensus & Contracts',
    formatBulletList(card.slot2_architecturalConsensus),
    '### 3. Modified Files Ledger',
    ledgerLines,
    '### 4. Ruled-Out Hypotheses & Fixes',
    ruledOutLines,
    '### 5. Key User Directives (Verbatim)',
    formatBulletList(card.slot5_keyUserDirectivesVerbatim),
    '### 6. Current Active Focus',
    card.slot6_currentActiveFocus.trim().length > 0 ? card.slot6_currentActiveFocus.trim() : '(none)',
    '### 7. Pending Next Steps',
    formatNumberedList(card.slot7_pendingNextSteps)
  ].join('\n');
}

/**
 * Assembles the 4 byte-aligned prompt-caching segments in strict canonical order:
 * 1. `global_static` (`cacheable: true`)
 * 2. `tier0_anchors` (`cacheable: true`)
 * 3. `tier2_state_card` (`cacheable: true`)
 * 4. `dynamic_tail` (`cacheable: false`)
 *
 * Segments 1–3 never contain volatile timestamps or random tokens, ensuring
 * 100% byte-identical prefix alignment across all non-compacted turns.
 */
export function assembleContextSegments(
  params: AssembleContextSegmentsParams
): SystemPromptSegment[] {
  const segments: SystemPromptSegment[] = [];

  // Segment 1: Global static instructions
  const globalStatic = params.globalStaticPrompt.trim();
  if (globalStatic.length > 0) {
    segments.push({
      id: 'global_static',
      content: globalStatic,
      cacheable: true
    });
  }

  // Segment 2: Tier-0 hierarchical project rules + verbatim goal anchor + optional knowledge map
  const tier0Parts: string[] = [];

  const nonEmptyRules = (params.projectRules ?? [])
    .map((rule) => rule.trim())
    .filter((rule) => rule.length > 0);
  if (nonEmptyRules.length === 1) {
    const onlyRule = nonEmptyRules[0];
    if (onlyRule !== undefined) {
      tier0Parts.push(`## Project Rules (Tier-0)\n${onlyRule}`);
    }
  } else if (nonEmptyRules.length > 1) {
    tier0Parts.push(`## Project Rules (Tier-0 Hierarchical)\n${nonEmptyRules.join('\n\n---\n\n')}`);
  }

  if (params.goalAnchor !== undefined) {
    const constraintBlock =
      params.goalAnchor.hardConstraintsVerbatim.length > 0
        ? `\nHard Constraints (Verbatim):\n${params.goalAnchor.hardConstraintsVerbatim
            .map((item, idx) => `${idx + 1}. ${item}`)
            .join('\n')}`
        : '';
    tier0Parts.push(
      `## Session Goal Anchor (Tier-0 Verbatim)\nObjective: ${params.goalAnchor.initialObjectiveVerbatim}${constraintBlock}`
    );
  }

  if (
    params.knowledgeCatalogSummary !== undefined &&
    params.knowledgeCatalogSummary.trim().length > 0
  ) {
    tier0Parts.push(
      `## Knowledge Catalog Map (Tier-0)\n${params.knowledgeCatalogSummary.trim()}`
    );
  }

  if (
    params.collabStaticTopology !== undefined &&
    params.collabStaticTopology.trim().length > 0
  ) {
    tier0Parts.push(
      `## Collaboration Topology (Tier-0)\n${params.collabStaticTopology.trim()}`
    );
  }

  if (tier0Parts.length > 0) {
    segments.push({
      id: 'tier0_anchors',
      content: tier0Parts.join('\n\n'),
      cacheable: true
    });
  }

  // Segment 3: Tier-2 7-slot AnchoredStateCard (changes only when compaction occurs)
  if (params.stateCard !== undefined) {
    segments.push({
      id: 'tier2_state_card',
      content: renderAnchoredStateCard(params.stateCard),
      cacheable: true
    });
  }

  // Segment 4: Dynamic volatile tail (never cached; placed strictly after all cacheable prefixes)
  const nonEmptyTail: string[] = [];
  if (
    params.collabGroupSnapshot !== undefined &&
    params.collabGroupSnapshot.trim().length > 0
  ) {
    nonEmptyTail.push(
      `## Collaboration Group Snapshot\n${params.collabGroupSnapshot.trim()}`
    );
  }
  for (const section of params.dynamicTailSections ?? []) {
    const trimmed = section.trim();
    if (trimmed.length > 0) {
      nonEmptyTail.push(trimmed);
    }
  }
  if (nonEmptyTail.length > 0) {
    segments.push({
      id: 'dynamic_tail',
      content: nonEmptyTail.join('\n\n'),
      cacheable: false
    });
  }

  return segments;
}

/**
 * Deterministically flattens SystemPromptSegments into a single system prompt string
 * for adapters or estimators expecting flat text.
 */
export function flattenContextSegments(segments: readonly SystemPromptSegment[]): string {
  return segments.map((segment) => segment.content).join('\n\n');
}

/**
 * Computes deterministic raw-token cache breakpoint offsets at the end of every
 * `cacheable: true` segment.
 */
export function computeSegmentCacheBreakpoints(
  segments: readonly SystemPromptSegment[],
  tokenEstimator: Pick<DynamicTokenEstimator, 'estimateRaw'>
): number[] {
  const breakpoints: number[] = [];
  let cumulativeTokens = 0;

  for (const segment of segments) {
    cumulativeTokens += tokenEstimator.estimateRaw(segment.content);
    if (segment.cacheable) {
      breakpoints.push(cumulativeTokens);
    }
  }

  return breakpoints;
}
