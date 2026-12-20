import type {
  AnchoredStateCard,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry
} from '@fugue/protocol';
import {
  normalizeRepoRelativePosixPath,
  scrubPersonalPathsInText,
  truncateCharsSafe,
  truncateUtf8ToBytes,
  utf8ByteLength
} from './path-normalizer.js';

/** Strict portable UTF-8 byte ceiling for normalized `AnchoredStateCard` JSON payloads. */
export const MAX_STATE_CARD_UTF8_BYTES = 16 * 1024;

const MIN_STATE_CARD_UTF8_BYTES = 512;

export interface NormalizeStateCardOptions {
  workspaceRoot?: string;
  maxBytes?: number;
}

export interface SerializedStateCardResult {
  card: AnchoredStateCard;
  json: string;
  byteLength: number;
  truncated: boolean;
}

function cleanStringList(items: readonly string[], workspaceRoot?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== 'string') continue;
    const cleaned = scrubPersonalPathsInText(raw, workspaceRoot).replace(/\s+/g, ' ').trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function normalizeFileLedger(
  entries: readonly ModifiedFileLedgerEntry[],
  workspaceRoot?: string
): ModifiedFileLedgerEntry[] {
  const byPath = new Map<string, ModifiedFileLedgerEntry>();
  const order: string[] = [];

  for (const raw of entries) {
    if (!raw || typeof raw.path !== 'string') continue;
    const normPath = normalizeRepoRelativePosixPath(raw.path, workspaceRoot);
    if (!normPath) continue;
    const symbols = cleanStringList(raw.symbolsChanged ?? [], workspaceRoot);
    const summary = scrubPersonalPathsInText(raw.changeSummary ?? '', workspaceRoot)
      .replace(/\s+/g, ' ')
      .trim();

    const existing = byPath.get(normPath);
    if (!existing) {
      order.push(normPath);
      byPath.set(normPath, {
        path: normPath,
        symbolsChanged: symbols,
        changeSummary: summary
      });
      continue;
    }

    const mergedSymbols = cleanStringList([...existing.symbolsChanged, ...symbols]);
    const mergedSummary =
      !summary
        ? existing.changeSummary
        : !existing.changeSummary || summary.toLowerCase().includes(existing.changeSummary.toLowerCase())
          ? summary
          : existing.changeSummary.toLowerCase().includes(summary.toLowerCase())
            ? existing.changeSummary
            : `${existing.changeSummary}; ${summary}`;

    byPath.set(normPath, {
      path: normPath,
      symbolsChanged: mergedSymbols,
      changeSummary: mergedSummary
    });
  }

  return order.map((p) => byPath.get(p)!);
}

function normalizeRuledOut(
  entries: readonly RuledOutHypothesisEntry[],
  workspaceRoot?: string
): RuledOutHypothesisEntry[] {
  const seen = new Set<string>();
  const out: RuledOutHypothesisEntry[] = [];
  for (const raw of entries) {
    if (!raw) continue;
    const issue = scrubPersonalPathsInText(raw.issue ?? '', workspaceRoot).replace(/\s+/g, ' ').trim();
    const failedAttempt = scrubPersonalPathsInText(raw.failedAttempt ?? '', workspaceRoot)
      .replace(/\s+/g, ' ')
      .trim();
    const rootCauseOrResolution = scrubPersonalPathsInText(
      raw.rootCauseOrResolution ?? '',
      workspaceRoot
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!issue && !failedAttempt) continue;
    const key = `${issue.toLowerCase()}::${failedAttempt.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ issue, failedAttempt, rootCauseOrResolution });
  }
  return out;
}

function capCardFieldLengths(card: AnchoredStateCard, textCapBytes: number): void {
  const cap = (s: string, limit: number): string => truncateUtf8ToBytes(s, limit);
  card.slot1_goalAndHardConstraintsRef = card.slot1_goalAndHardConstraintsRef.map((s) =>
    cap(s, Math.max(120, textCapBytes))
  );
  card.slot2_architecturalConsensus = card.slot2_architecturalConsensus.map((s) =>
    cap(s, textCapBytes)
  );
  card.slot3_modifiedFilesLedger = card.slot3_modifiedFilesLedger.map((entry) => ({
    path: cap(entry.path, 180),
    symbolsChanged: entry.symbolsChanged.slice(0, 6).map((sym) => cap(sym, 64)),
    changeSummary: cap(entry.changeSummary, Math.min(180, textCapBytes))
  }));
  card.slot4_ruledOutHypothesesAndFixes = card.slot4_ruledOutHypothesesAndFixes.map((entry) => ({
    issue: cap(entry.issue, Math.min(120, textCapBytes)),
    failedAttempt: cap(entry.failedAttempt, Math.min(140, textCapBytes)),
    rootCauseOrResolution: cap(entry.rootCauseOrResolution, textCapBytes)
  }));
  card.slot5_keyUserDirectivesVerbatim = card.slot5_keyUserDirectivesVerbatim.map((s) =>
    cap(s, textCapBytes)
  );
  card.slot6_currentActiveFocus = cap(card.slot6_currentActiveFocus, Math.min(320, textCapBytes));
  card.slot7_pendingNextSteps = card.slot7_pendingNextSteps.map((s) => cap(s, textCapBytes));
  if (card.topicCue !== undefined) {
    card.topicCue = cap(card.topicCue, 100);
  }
}

function trimOneOldestEntry(card: AnchoredStateCard): boolean {
  // Evict oldest/lowest-priority entries first while preserving recent files, plan steps, and goal anchor.
  if (card.slot5_keyUserDirectivesVerbatim.length > 1) {
    card.slot5_keyUserDirectivesVerbatim.shift();
    return true;
  }
  if (card.slot4_ruledOutHypothesesAndFixes.length > 1) {
    card.slot4_ruledOutHypothesesAndFixes.shift();
    return true;
  }
  if (card.slot2_architecturalConsensus.length > 2) {
    card.slot2_architecturalConsensus.shift();
    return true;
  }
  if (card.slot3_modifiedFilesLedger.length > 3) {
    card.slot3_modifiedFilesLedger.shift();
    return true;
  }
  if (card.slot7_pendingNextSteps.length > 2) {
    card.slot7_pendingNextSteps.pop();
    return true;
  }
  if (card.slot5_keyUserDirectivesVerbatim.length > 0) {
    card.slot5_keyUserDirectivesVerbatim.shift();
    return true;
  }
  if (card.slot4_ruledOutHypothesesAndFixes.length > 0) {
    card.slot4_ruledOutHypothesesAndFixes.shift();
    return true;
  }
  if (card.slot2_architecturalConsensus.length > 0) {
    card.slot2_architecturalConsensus.shift();
    return true;
  }
  if (card.slot3_modifiedFilesLedger.length > 0) {
    card.slot3_modifiedFilesLedger.shift();
    return true;
  }
  if (card.slot7_pendingNextSteps.length > 0) {
    card.slot7_pendingNextSteps.pop();
    return true;
  }
  if (card.slot1_goalAndHardConstraintsRef.length > 1) {
    card.slot1_goalAndHardConstraintsRef.pop();
    return true;
  }
  return false;
}

/**
 * Normalizes an `AnchoredStateCard` (POSIX repo-relative file paths, personal-path scrubbing,
 * deduplication) and guarantees its serialized UTF-8 JSON size is strictly `<= maxBytes`
 * (default 16 KB).
 */
export function serializeStateCardJson(
  rawCard: AnchoredStateCard,
  options: NormalizeStateCardOptions = {}
): SerializedStateCardResult {
  const rawMaxBytes =
    typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes)
      ? options.maxBytes
      : MAX_STATE_CARD_UTF8_BYTES;
  const maxBytes = Math.max(MIN_STATE_CARD_UTF8_BYTES, Math.floor(rawMaxBytes));
  const root = options.workspaceRoot;

  const normalizedFocus = scrubPersonalPathsInText(rawCard.slot6_currentActiveFocus ?? '', root)
    .replace(/\s+/g, ' ')
    .trim();
  const normalizedTopicCue =
    rawCard.topicCue !== undefined
      ? scrubPersonalPathsInText(rawCard.topicCue, root).replace(/\s+/g, ' ').trim()
      : undefined;

  const card: AnchoredStateCard = {
    compactionGeneration:
      typeof rawCard.compactionGeneration === 'number' &&
      Number.isInteger(rawCard.compactionGeneration) &&
      rawCard.compactionGeneration >= 0
        ? rawCard.compactionGeneration
        : 0,
    slot1_goalAndHardConstraintsRef: cleanStringList(
      rawCard.slot1_goalAndHardConstraintsRef ?? [],
      root
    ),
    slot2_architecturalConsensus: cleanStringList(rawCard.slot2_architecturalConsensus ?? [], root),
    slot3_modifiedFilesLedger: normalizeFileLedger(rawCard.slot3_modifiedFilesLedger ?? [], root),
    slot4_ruledOutHypothesesAndFixes: normalizeRuledOut(
      rawCard.slot4_ruledOutHypothesesAndFixes ?? [],
      root
    ),
    slot5_keyUserDirectivesVerbatim: cleanStringList(
      rawCard.slot5_keyUserDirectivesVerbatim ?? [],
      root
    ),
    slot6_currentActiveFocus: normalizedFocus,
    slot7_pendingNextSteps: cleanStringList(rawCard.slot7_pendingNextSteps ?? [], root),
    ...(typeof rawCard.coveredThroughTurn === 'number' && Number.isFinite(rawCard.coveredThroughTurn)
      ? { coveredThroughTurn: Math.max(0, Math.floor(rawCard.coveredThroughTurn)) }
      : {}),
    ...(normalizedTopicCue && normalizedTopicCue.length > 0 ? { topicCue: normalizedTopicCue } : {})
  };

  let json = JSON.stringify(card);
  let byteLength = utf8ByteLength(json);
  let truncated = false;

  if (byteLength > maxBytes) {
    truncated = true;
    capCardFieldLengths(card, 240);
    json = JSON.stringify(card);
    byteLength = utf8ByteLength(json);
  }

  while (byteLength > maxBytes && trimOneOldestEntry(card)) {
    truncated = true;
    json = JSON.stringify(card);
    byteLength = utf8ByteLength(json);
  }

  if (byteLength > maxBytes) {
    truncated = true;
    if (card.topicCue !== undefined) {
      delete card.topicCue;
    }
    const baseOverhead = utf8ByteLength(
      JSON.stringify({
        ...card,
        slot1_goalAndHardConstraintsRef: [],
        slot6_currentActiveFocus: ''
      })
    );
    let remaining = Math.max(32, maxBytes - baseOverhead - 16);
    while (byteLength > maxBytes && remaining >= 0) {
      const goalBudget = Math.floor(remaining * 0.65);
      const focusBudget = Math.max(0, remaining - goalBudget);
      if (card.slot1_goalAndHardConstraintsRef.length > 0) {
        card.slot1_goalAndHardConstraintsRef =
          goalBudget > 0
            ? [truncateUtf8ToBytes(card.slot1_goalAndHardConstraintsRef[0]!, goalBudget)]
            : [];
      }
      card.slot6_currentActiveFocus =
        focusBudget > 0 ? truncateUtf8ToBytes(card.slot6_currentActiveFocus, focusBudget) : '';
      json = JSON.stringify(card);
      byteLength = utf8ByteLength(json);
      if (remaining === 0) {
        break;
      }
      remaining = Math.floor(remaining * 0.7);
    }
  }

  return { card, json, byteLength, truncated };
}

export function normalizeAnchoredStateCard(
  rawCard: AnchoredStateCard,
  options: NormalizeStateCardOptions = {}
): AnchoredStateCard {
  return serializeStateCardJson(rawCard, options).card;
}

/**
 * Formats an `AnchoredStateCard` into concise Markdown suitable for cross-engine projection.
 */
export function formatStateCardMarkdown(
  card: AnchoredStateCard,
  options: { maxChars?: number } = {}
): string {
  const lines: string[] = ['### Session State Summary'];
  if (card.slot1_goalAndHardConstraintsRef.length > 0) {
    lines.push(
      `- Goal & Constraints: ${card.slot1_goalAndHardConstraintsRef.slice(0, 5).join('; ')}`
    );
  }
  if (card.slot2_architecturalConsensus.length > 0) {
    lines.push(`- Consensus & Log: ${card.slot2_architecturalConsensus.slice(-6).join('; ')}`);
  }
  if (card.slot3_modifiedFilesLedger.length > 0) {
    const files = card.slot3_modifiedFilesLedger
      .slice(-12)
      .map((f) => (f.changeSummary ? `${f.path} (${f.changeSummary})` : f.path))
      .join(', ');
    lines.push(`- Modified Files: ${files}`);
  }
  if (card.slot4_ruledOutHypothesesAndFixes.length > 0) {
    const fixes = card.slot4_ruledOutHypothesesAndFixes
      .slice(-4)
      .map((r) => `${r.issue}: ${r.rootCauseOrResolution || r.failedAttempt}`)
      .join('; ');
    lines.push(`- Resolved/Ruled-Out Issues: ${fixes}`);
  }
  if (card.slot6_currentActiveFocus.trim().length > 0) {
    lines.push(`- Active Focus: ${card.slot6_currentActiveFocus.trim()}`);
  }
  if (card.slot7_pendingNextSteps.length > 0) {
    lines.push(`- Pending Next Steps: ${card.slot7_pendingNextSteps.slice(0, 6).join('; ')}`);
  }
  if (lines.length <= 1) {
    return '';
  }
  const rendered = lines.join('\n');
  if (options.maxChars !== undefined && rendered.length > options.maxChars) {
    return `${truncateCharsSafe(rendered, Math.max(64, options.maxChars - 16), '')}\n... [truncated]`;
  }
  return rendered;
}
