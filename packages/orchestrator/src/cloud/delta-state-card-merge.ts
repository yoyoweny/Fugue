import type { AnchoredStateCard } from '@fugue/protocol';
import { ALL_STATE_CARD_SECTIONS, isValidSectionValue, type StateCardSectionName } from './delta-state-plan-validation.js';
import { compareLwwTimestamps } from './e2ee-helpers.js';
import { itemCompositeKey, type LwwVersionStamp, type PendingOutboxItemEntry } from './types.js';

/** Non-SHA-256 sentinel written to `itemDigests[wholeComposite]` when a previously ACKed StateCard has unpushed offline edits. */
export const DIRTY_STATE_CARD_DIGEST_SENTINEL = '__dirty__';

export function emptyAnchoredStateCard(): AnchoredStateCard {
  return {
    compactionGeneration: 0,
    slot1_goalAndHardConstraintsRef: [],
    slot2_architecturalConsensus: [],
    slot3_modifiedFilesLedger: [],
    slot4_ruledOutHypothesesAndFixes: [],
    slot5_keyUserDirectivesVerbatim: [],
    slot6_currentActiveFocus: '',
    slot7_pendingNextSteps: []
  };
}

const SECTION_TO_FIELD: Readonly<Record<StateCardSectionName, keyof AnchoredStateCard>> = {
  goal: 'slot1_goalAndHardConstraintsRef',
  consensus: 'slot2_architecturalConsensus',
  files: 'slot3_modifiedFilesLedger',
  ruled_out: 'slot4_ruledOutHypothesesAndFixes',
  directives: 'slot5_keyUserDirectivesVerbatim',
  focus: 'slot6_currentActiveFocus',
  next_steps: 'slot7_pendingNextSteps'
};

export function getCardSectionValue(card: AnchoredStateCard, section: StateCardSectionName): unknown {
  return card[SECTION_TO_FIELD[section]];
}

export function clearCardSection(card: AnchoredStateCard, section: StateCardSectionName): AnchoredStateCard {
  const field = SECTION_TO_FIELD[section];
  return { ...card, [field]: section === 'focus' ? '' : [] };
}

export function applySectionPatchToCard(
  base: AnchoredStateCard,
  section: StateCardSectionName,
  value: unknown,
  compactionGeneration?: number,
  coveredThroughTurn?: number
): AnchoredStateCard {
  const next: AnchoredStateCard = {
    ...base,
    ...(typeof compactionGeneration === 'number' && compactionGeneration > base.compactionGeneration
      ? { compactionGeneration: Math.floor(compactionGeneration) }
      : {}),
    ...(typeof coveredThroughTurn === 'number' && coveredThroughTurn > (base.coveredThroughTurn ?? 0)
      ? { coveredThroughTurn: Math.floor(coveredThroughTurn) }
      : {})
  };
  if (!isValidSectionValue(section, value)) return next;
  if (section === 'files') {
    next.slot3_modifiedFilesLedger = (
      value as Array<{ path: string; symbolsChanged?: string[]; changeSummary?: string }>
    ).map((e) => ({ path: e.path, symbolsChanged: e.symbolsChanged ? [...e.symbolsChanged] : [], changeSummary: e.changeSummary ?? '' }));
  } else if (section === 'ruled_out') {
    next.slot4_ruledOutHypothesesAndFixes = (
      value as Array<{ issue: string; failedAttempt?: string; rootCauseOrResolution?: string }>
    ).map((e) => ({ issue: e.issue, failedAttempt: e.failedAttempt ?? '', rootCauseOrResolution: e.rootCauseOrResolution ?? '' }));
  } else if (section === 'focus') {
    next.slot6_currentActiveFocus = value as string;
  } else {
    (next as unknown as Record<string, unknown>)[SECTION_TO_FIELD[section]] = [...(value as string[])];
  }
  return next;
}

export function readSectionFromPartialCard(
  incoming: Partial<AnchoredStateCard>,
  section: StateCardSectionName
): { present: boolean; value: unknown } {
  const field = SECTION_TO_FIELD[section];
  return { present: field in incoming, value: incoming[field] };
}

export function isLocallyDeletedConversation(
  meta: {
    syncedConversationIds: readonly string[];
    itemVersions?: Record<string, LwwVersionStamp>;
    itemDigests?: Record<string, string>;
  },
  pendingItemOutbox: ReadonlyMap<string, PendingOutboxItemEntry> | undefined,
  conversationId: string,
  wholeComposite: string
): boolean {
  if (meta.syncedConversationIds.includes(conversationId)) return true;
  const metaComposite = itemCompositeKey('conversation_meta', conversationId);
  const planComposite = itemCompositeKey('conversation_plan', `plan:${conversationId}`);
  if (
    pendingItemOutbox?.get(metaComposite)?.deleted === true ||
    pendingItemOutbox?.get(wholeComposite)?.deleted === true ||
    pendingItemOutbox?.get(planComposite)?.deleted === true
  ) {
    return true;
  }
  const hasAckedTombstone = (composite: string): boolean =>
    Boolean(
      meta.itemVersions &&
        Object.hasOwn(meta.itemVersions, composite) &&
        (!meta.itemDigests || !Object.hasOwn(meta.itemDigests, composite))
    );
  return (
    hasAckedTombstone(metaComposite) ||
    hasAckedTombstone(wholeComposite) ||
    hasAckedTombstone(planComposite)
  );
}

export function applyWholeCardTombstoneSectionCleanup(
  liveMeta: {
    itemVersions: Record<string, LwwVersionStamp>;
    itemDigests: Record<string, string>;
  },
  conversationId: string,
  stamp: LwwVersionStamp
): void {
  for (const sec of ALL_STATE_CARD_SECTIONS) {
    const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${sec}`);
    const prevSec = Object.hasOwn(liveMeta.itemVersions, secKey) ? liveMeta.itemVersions[secKey] : undefined;
    if (!prevSec || compareLwwTimestamps(stamp, prevSec) >= 0) {
      liveMeta.itemVersions[secKey] = stamp;
      delete liveMeta.itemDigests[secKey];
    }
  }
}

export function markWholeCardDigestDirtyOrDelete(
  itemDigests: Record<string, string>,
  wholeComposite: string,
  prevWholeAckDigest: string | undefined
): void {
  if (prevWholeAckDigest !== undefined) {
    itemDigests[wholeComposite] = DIRTY_STATE_CARD_DIGEST_SENTINEL;
  } else {
    delete itemDigests[wholeComposite];
  }
}
