import type {
  AnchoredStateCard,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry
} from '@fugue/protocol';

export function dedupeStrings(items: readonly string[]): string[] {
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

export function mergeFileLedgers(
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

export function mergeRuledOutHypotheses(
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

export function tryExtractCandidateCard(rawText: string): Partial<AnchoredStateCard> | undefined {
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
