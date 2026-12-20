import {
  normalizeRepoRelativePosixPath,
  scrubPersonalPathsInText,
  truncateCharsSafe
} from '@fugue/client-core';
import type {
  CanonicalMessage,
  MessageOriginEngineType,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry,
  ToolCallContentBlock
} from '@fugue/protocol';
import { isInternalSystemUserPromptText, splitUserBlocksAndFileAttachments } from '../store.js';

const MUTATING_TOOL_NAME_RE =
  /write|edit|patch|create|update|delete|remove|rename|move|replace|apply|insert|append/i;
const FILE_DIFF_MARKER_RE =
  /^\[file\.diff\s*\|\s*path=([^|\n]+?)(?:\s*\|\s*\+(\d+)\/-(\d+))?\]\r?$/gm;
const UNIFIED_DIFF_PLUS_FILE_RE = /^\+\+\+\s+(?:b\/)?(.+)$/gm;
const ENGINE_SWITCH_ENTRY_RE =
  /^\[Engine Switch @ turn (\d+)\]\s+([^\s]+)\s+->\s+([^\s(]+)(?:\s*\(model=([^)]+)\))?$/;
const RESOLVED_MARKER = '-> Resolved on turn ';

export interface ExtractedTurnSignals {
  modifiedFiles: ModifiedFileLedgerEntry[];
  reconciledPrevRuledOut: RuledOutHypothesisEntry[];
  newRuledOut: RuledOutHypothesisEntry[];
  userDirectives: string[];
  engineSwitches: string[];
  latestFocus: string;
  maxTurn: number;
}

export function extractFirstUserObjective(
  messages: readonly CanonicalMessage[]
): string | undefined {
  for (const msg of messages) {
    if (msg.role !== 'user') continue;
    const { userText } = splitUserBlocksAndFileAttachments(msg.blocks);
    const trimmed = userText.trim();
    if (trimmed.length > 0 && !isInternalSystemUserPromptText(trimmed)) {
      return truncateCharsSafe(trimmed, 1_200, '');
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

function extractTargetHint(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'filePath', 'file_path', 'targetPath', 'command', 'query'] as const) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function scrubToolArgValue(value: unknown, workspaceRoot: string, depth = 0): unknown {
  if (depth > 4) return '[nested]';
  if (typeof value === 'string') return scrubPersonalPathsInText(value, workspaceRoot);
  if (Array.isArray(value)) return value.map((item) => scrubToolArgValue(item, workspaceRoot, depth + 1));
  if (value && typeof value === 'object') {
    const scrubbed: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      scrubbed[key] = scrubToolArgValue(val, workspaceRoot, depth + 1);
    }
    return scrubbed;
  }
  return value;
}

function formatDiffSummary(toolName: string, additions: number, deletions: number): string {
  if (additions > 0 || deletions > 0) {
    return `Modified via ${toolName} (+${additions}/-${deletions} lines)`;
  }
  return `Modified via ${toolName}`;
}

function matchesPriorErrorEntry(
  entry: RuledOutHypothesisEntry,
  toolName: string,
  targetHint: string | undefined,
  workspaceRoot: string
): boolean {
  if (entry.rootCauseOrResolution.includes(RESOLVED_MARKER)) {
    return false;
  }
  const lowerTool = toolName.toLowerCase();
  const issueLower = entry.issue.toLowerCase();
  const attemptLower = entry.failedAttempt.toLowerCase();
  const toolMatches =
    issueLower === `${lowerTool} error` || attemptLower.startsWith(`${lowerTool}(`);
  if (!toolMatches) {
    return false;
  }
  if (!targetHint) {
    return true;
  }
  const scrubbedHint = scrubPersonalPathsInText(targetHint, workspaceRoot).toLowerCase();
  return attemptLower.includes(scrubbedHint) || attemptLower.includes(targetHint.toLowerCase());
}

/**
 * Deduplicates architectural consensus & engine-switch entries cleanly by
 * `(turn, prevEngine, currEngine)`, preferring the variant that carries `(model=...)`.
 */
export function mergeConsensusAndSwitchEntries(
  entries: readonly string[]
): string[] {
  const out: string[] = [];
  const plainSeen = new Set<string>();
  const switchIndexByKey = new Map<string, number>();

  for (const raw of entries) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const swMatch = ENGINE_SWITCH_ENTRY_RE.exec(trimmed);
    if (swMatch) {
      const key = `${swMatch[1]}::${swMatch[2]}::${swMatch[3]}`;
      const hasModel = swMatch[4] !== undefined;
      const existingIdx = switchIndexByKey.get(key);
      if (existingIdx === undefined) {
        switchIndexByKey.set(key, out.length);
        out.push(trimmed);
      } else if (hasModel && !ENGINE_SWITCH_ENTRY_RE.exec(out[existingIdx]!)?.[4]) {
        out[existingIdx] = trimmed;
      }
      continue;
    }
    if (!plainSeen.has(trimmed)) {
      plainSeen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Merges ruled-out hypotheses keeping resolved entries over older unresolved duplicates.
 */
export function mergeRuledOutPreferringResolved(
  prev: readonly RuledOutHypothesisEntry[],
  next: readonly RuledOutHypothesisEntry[]
): RuledOutHypothesisEntry[] {
  const byKey = new Map<string, RuledOutHypothesisEntry>();
  const order: string[] = [];
  const upsert = (entry: RuledOutHypothesisEntry): void => {
    const key = `${entry.issue.trim().toLowerCase()}::${entry.failedAttempt.trim().toLowerCase()}`;
    if (!entry.issue.trim() && !entry.failedAttempt.trim()) return;
    const existing = byKey.get(key);
    if (!existing) {
      order.push(key);
      byKey.set(key, { ...entry });
      return;
    }
    const nextResolved = entry.rootCauseOrResolution.includes(RESOLVED_MARKER);
    const prevResolved = existing.rootCauseOrResolution.includes(RESOLVED_MARKER);
    if (nextResolved && !prevResolved) {
      byKey.set(key, { ...entry });
    }
  };
  for (const e of prev) upsert(e);
  for (const e of next) upsert(e);
  return order.map((k) => byKey.get(k)!);
}

export function extractDeterministicSignals(params: {
  messages: readonly CanonicalMessage[];
  workspaceRoot: string;
  sinceTurn: number;
  prevRuledOut: readonly RuledOutHypothesisEntry[];
}): ExtractedTurnSignals {
  const { messages, workspaceRoot, sinceTurn } = params;
  const modifiedFiles: ModifiedFileLedgerEntry[] = [];
  const reconciledPrevRuledOut = params.prevRuledOut.map((entry) => ({ ...entry }));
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
        userDirectives.push(truncateCharsSafe(cleaned, 220, ''));
        latestFocus = truncateCharsSafe(cleaned, 200, '');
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
        const callTarget = call ? extractTargetHint(call.args) : undefined;
        const targetKey = `${block.toolName}::${callTarget ?? ''}`.toLowerCase();

        let matchedDiff = false;
        const stats = countDiffStats(block.content);
        FILE_DIFF_MARKER_RE.lastIndex = 0;
        const markerMatches = [...block.content.matchAll(FILE_DIFF_MARKER_RE)];
        const multiFileMarkers = markerMatches.length > 1;
        for (const markerMatch of markerMatches) {
          const rawPath = markerMatch[1]?.trim();
          const inlineAdd =
            markerMatch[2] !== undefined
              ? Number(markerMatch[2])
              : multiFileMarkers
                ? 0
                : stats.additions;
          const inlineDel =
            markerMatch[3] !== undefined
              ? Number(markerMatch[3])
              : multiFileMarkers
                ? 0
                : stats.deletions;
          if (rawPath) {
            const relPath = normalizeRepoRelativePosixPath(rawPath, workspaceRoot);
            if (relPath && relPath !== '.') {
              modifiedFiles.push({
                path: relPath,
                symbolsChanged: [],
                changeSummary: formatDiffSummary(block.toolName, inlineAdd, inlineDel)
              });
              matchedDiff = true;
            }
          }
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
            ? truncateCharsSafe(
                JSON.stringify(scrubToolArgValue(call.args, workspaceRoot)),
                120,
                ''
              )
            : block.callId;
          const errSnippet = truncateCharsSafe(
            scrubPersonalPathsInText(block.content, workspaceRoot).replace(/\s+/g, ' ').trim(),
            180,
            ''
          );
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
            if (existing && !existing.rootCauseOrResolution.includes(RESOLVED_MARKER)) {
              existing.rootCauseOrResolution = `${existing.rootCauseOrResolution} ${RESOLVED_MARKER}${msg.turnIndex}`;
            }
            unresolvedByToolTarget.delete(targetKey);
          }
          // P1-7: Cross-turn error resolution reconciliation against previous StateCard entries.
          for (const prevEntry of reconciledPrevRuledOut) {
            if (matchesPriorErrorEntry(prevEntry, block.toolName, callTarget, workspaceRoot)) {
              prevEntry.rootCauseOrResolution = `${prevEntry.rootCauseOrResolution} ${RESOLVED_MARKER}${msg.turnIndex}`;
            }
          }
        }
      } else if (msg.role === 'assistant' && block.type === 'text') {
        const cleaned = scrubPersonalPathsInText(block.text, workspaceRoot)
          .replace(/\s+/g, ' ')
          .trim();
        if (cleaned.length > 0) {
          latestFocus = truncateCharsSafe(cleaned, 200, '');
        }
      }
    }
  }

  return {
    modifiedFiles,
    reconciledPrevRuledOut,
    newRuledOut: [...ruledOutByKey.values()],
    userDirectives,
    engineSwitches,
    latestFocus,
    maxTurn
  };
}
