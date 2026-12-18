import type {
  AnchoredStateCard,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry
} from '@fugue/protocol';

export interface StringSlotDiff {
  added: string[];
  removed: string[];
  unchangedCount: number;
}

export interface ModifiedFileLedgerDiff {
  added: ModifiedFileLedgerEntry[];
  removed: ModifiedFileLedgerEntry[];
  changed: Array<{
    path: string;
    before: ModifiedFileLedgerEntry;
    after: ModifiedFileLedgerEntry;
  }>;
  unchangedCount: number;
}

export interface RuledOutHypothesisDiff {
  added: RuledOutHypothesisEntry[];
  removed: RuledOutHypothesisEntry[];
  changed: Array<{
    issue: string;
    before: RuledOutHypothesisEntry;
    after: RuledOutHypothesisEntry;
  }>;
  unchangedCount: number;
}

export interface ActiveFocusSlotDiff {
  changed: boolean;
  before: string | null;
  after: string;
}

export interface StateCardDiff {
  previousGeneration: number | null;
  nextGeneration: number;
  slot1_goalAndHardConstraintsRef: StringSlotDiff;
  slot2_architecturalConsensus: StringSlotDiff;
  slot3_modifiedFilesLedger: ModifiedFileLedgerDiff;
  slot4_ruledOutHypothesesAndFixes: RuledOutHypothesisDiff;
  slot5_keyUserDirectivesVerbatim: StringSlotDiff;
  slot6_currentActiveFocus: ActiveFocusSlotDiff;
  slot7_pendingNextSteps: StringSlotDiff;
  totalAdded: number;
  totalRemoved: number;
  totalChanged: number;
  hasAnyDiff: boolean;
}

function diffStringSlot(previous: readonly string[], next: readonly string[]): StringSlotDiff {
  const prevSet = new Set(previous);
  const nextSet = new Set(next);

  const added: string[] = [];
  const removed: string[] = [];
  let unchangedCount = 0;

  for (const item of next) {
    if (prevSet.has(item)) {
      unchangedCount += 1;
    } else {
      added.push(item);
    }
  }

  for (const item of previous) {
    if (!nextSet.has(item)) {
      removed.push(item);
    }
  }

  return { added, removed, unchangedCount };
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function diffModifiedFilesLedger(
  previous: readonly ModifiedFileLedgerEntry[],
  next: readonly ModifiedFileLedgerEntry[]
): ModifiedFileLedgerDiff {
  const prevByPath = new Map<string, ModifiedFileLedgerEntry>();
  for (const entry of previous) {
    prevByPath.set(entry.path, entry);
  }
  const nextByPath = new Map<string, ModifiedFileLedgerEntry>();
  for (const entry of next) {
    nextByPath.set(entry.path, entry);
  }

  const added: ModifiedFileLedgerEntry[] = [];
  const removed: ModifiedFileLedgerEntry[] = [];
  const changed: ModifiedFileLedgerDiff['changed'] = [];
  let unchangedCount = 0;

  for (const nextEntry of next) {
    const prevEntry = prevByPath.get(nextEntry.path);
    if (!prevEntry) {
      added.push(nextEntry);
      continue;
    }
    const isSame =
      prevEntry.changeSummary === nextEntry.changeSummary &&
      stringArraysEqual(prevEntry.symbolsChanged, nextEntry.symbolsChanged);
    if (isSame) {
      unchangedCount += 1;
    } else {
      changed.push({
        path: nextEntry.path,
        before: prevEntry,
        after: nextEntry
      });
    }
  }

  for (const prevEntry of previous) {
    if (!nextByPath.has(prevEntry.path)) {
      removed.push(prevEntry);
    }
  }

  return { added, removed, changed, unchangedCount };
}

function diffRuledOutHypotheses(
  previous: readonly RuledOutHypothesisEntry[],
  next: readonly RuledOutHypothesisEntry[]
): RuledOutHypothesisDiff {
  const prevByIssue = new Map<string, RuledOutHypothesisEntry>();
  for (const entry of previous) {
    prevByIssue.set(entry.issue, entry);
  }
  const nextByIssue = new Map<string, RuledOutHypothesisEntry>();
  for (const entry of next) {
    nextByIssue.set(entry.issue, entry);
  }

  const added: RuledOutHypothesisEntry[] = [];
  const removed: RuledOutHypothesisEntry[] = [];
  const changed: RuledOutHypothesisDiff['changed'] = [];
  let unchangedCount = 0;

  for (const nextEntry of next) {
    const prevEntry = prevByIssue.get(nextEntry.issue);
    if (!prevEntry) {
      added.push(nextEntry);
      continue;
    }
    const isSame =
      prevEntry.failedAttempt === nextEntry.failedAttempt &&
      prevEntry.rootCauseOrResolution === nextEntry.rootCauseOrResolution;
    if (isSame) {
      unchangedCount += 1;
    } else {
      changed.push({
        issue: nextEntry.issue,
        before: prevEntry,
        after: nextEntry
      });
    }
  }

  for (const prevEntry of previous) {
    if (!nextByIssue.has(prevEntry.issue)) {
      removed.push(prevEntry);
    }
  }

  return { added, removed, changed, unchangedCount };
}

/**
 * Computes an exact structural before/after diff across all 7 slots of `AnchoredStateCard`.
 */
export function computeStateCardDiff(
  previousCard: AnchoredStateCard | undefined,
  nextCard: AnchoredStateCard
): StateCardDiff {
  const slot1 = diffStringSlot(
    previousCard?.slot1_goalAndHardConstraintsRef ?? [],
    nextCard.slot1_goalAndHardConstraintsRef
  );
  const slot2 = diffStringSlot(
    previousCard?.slot2_architecturalConsensus ?? [],
    nextCard.slot2_architecturalConsensus
  );
  const slot3 = diffModifiedFilesLedger(
    previousCard?.slot3_modifiedFilesLedger ?? [],
    nextCard.slot3_modifiedFilesLedger
  );
  const slot4 = diffRuledOutHypotheses(
    previousCard?.slot4_ruledOutHypothesesAndFixes ?? [],
    nextCard.slot4_ruledOutHypothesesAndFixes
  );
  const slot5 = diffStringSlot(
    previousCard?.slot5_keyUserDirectivesVerbatim ?? [],
    nextCard.slot5_keyUserDirectivesVerbatim
  );
  const slot6: ActiveFocusSlotDiff = {
    changed: previousCard
      ? previousCard.slot6_currentActiveFocus !== nextCard.slot6_currentActiveFocus
      : true,
    before: previousCard ? previousCard.slot6_currentActiveFocus : null,
    after: nextCard.slot6_currentActiveFocus
  };
  const slot7 = diffStringSlot(
    previousCard?.slot7_pendingNextSteps ?? [],
    nextCard.slot7_pendingNextSteps
  );

  const totalAdded =
    slot1.added.length +
    slot2.added.length +
    slot3.added.length +
    slot4.added.length +
    slot5.added.length +
    slot7.added.length;
  const totalRemoved =
    slot1.removed.length +
    slot2.removed.length +
    slot3.removed.length +
    slot4.removed.length +
    slot5.removed.length +
    slot7.removed.length;
  const totalChanged =
    slot3.changed.length + slot4.changed.length + (slot6.changed ? 1 : 0);

  return {
    previousGeneration: previousCard ? previousCard.compactionGeneration : null,
    nextGeneration: nextCard.compactionGeneration,
    slot1_goalAndHardConstraintsRef: slot1,
    slot2_architecturalConsensus: slot2,
    slot3_modifiedFilesLedger: slot3,
    slot4_ruledOutHypothesesAndFixes: slot4,
    slot5_keyUserDirectivesVerbatim: slot5,
    slot6_currentActiveFocus: slot6,
    slot7_pendingNextSteps: slot7,
    totalAdded,
    totalRemoved,
    totalChanged,
    hasAnyDiff: totalAdded > 0 || totalRemoved > 0 || totalChanged > 0
  };
}
