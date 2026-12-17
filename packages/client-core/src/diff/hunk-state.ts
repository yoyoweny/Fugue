import type { DiffHunkDecision, DiffHunkItem } from '@fugue/protocol';
import type {
  DiffHunkStateSnapshot,
  DiffHunkUndoRecord,
  DiffLineKind,
  HunkTextOperationResult,
  ParsedDiffHunk,
  ParsedDiffLine,
  ParsedFileDiff
} from './types.js';

type HunkLike =
  | Pick<ParsedDiffHunk, 'oldStart' | 'oldCount' | 'newStart' | 'newCount' | 'lines'>
  | Pick<DiffHunkItem, 'oldStart' | 'oldCount' | 'newStart' | 'newCount' | 'lines'>;

interface NormalizedHunkEntry {
  kind: DiffLineKind;
  text: string;
}

function normalizeHunkEntries(lines: readonly (ParsedDiffLine | string)[]): NormalizedHunkEntry[] {
  const out: NormalizedHunkEntry[] = [];
  for (const line of lines) {
    if (typeof line !== 'string') {
      out.push({ kind: line.kind, text: line.text });
      continue;
    }
    if (line.startsWith('+')) out.push({ kind: 'addition', text: line.slice(1) });
    else if (line.startsWith('-')) out.push({ kind: 'deletion', text: line.slice(1) });
    else if (line.startsWith('\\ No newline at end of file')) out.push({ kind: 'no_newline', text: line });
    else if (line.startsWith(' ')) out.push({ kind: 'context', text: line.slice(1) });
    else out.push({ kind: 'context', text: line });
  }
  return out;
}

function splitPreservingEol(text: string): { lines: string[]; eol: '\r\n' | '\n'; hasTrailingNewline: boolean } {
  const eol: '\r\n' | '\n' = text.includes('\r\n') ? '\r\n' : '\n';
  if (text.length === 0) return { lines: [], eol, hasTrailingNewline: false };
  const normalized = text.replace(/\r\n/g, '\n');
  const hasTrailingNewline = normalized.endsWith('\n');
  const raw = normalized.split('\n');
  if (hasTrailingNewline) raw.pop();
  return { lines: raw, eol, hasTrailingNewline };
}

function joinPreservingEol(lines: readonly string[], eol: '\r\n' | '\n', hasTrailingNewline: boolean): string {
  if (lines.length === 0) return '';
  const body = lines.join(eol);
  return hasTrailingNewline ? `${body}${eol}` : body;
}

function matchesAt(haystack: readonly string[], startIndex: number, needle: readonly string[]): boolean {
  if (startIndex < 0 || startIndex + needle.length > haystack.length) return false;
  for (let i = 0; i < needle.length; i += 1) {
    if (haystack[startIndex + i] !== needle[i]) return false;
  }
  return true;
}

function findSegmentIndex(
  fileLines: readonly string[],
  targetSegment: readonly string[],
  preferredStartLine: number
): number {
  const preferredIdx = Math.max(0, preferredStartLine - 1);
  if (targetSegment.length === 0) return Math.min(fileLines.length, Math.max(0, preferredStartLine));
  if (matchesAt(fileLines, preferredIdx, targetSegment)) return preferredIdx;

  const maxIndex = fileLines.length - targetSegment.length;
  const maxDistance = Math.max(preferredIdx, maxIndex - preferredIdx);
  for (let delta = 1; delta <= maxDistance; delta += 1) {
    const before = preferredIdx - delta;
    const after = preferredIdx + delta;
    const beforeMatch = before >= 0 && matchesAt(fileLines, before, targetSegment);
    const afterMatch = after <= maxIndex && matchesAt(fileLines, after, targetSegment);
    if (beforeMatch) return before;
    if (afterMatch) return after;
  }
  return -1;
}

function rewriteHunkInText(
  sourceText: string,
  hunk: HunkLike,
  direction: 'revert' | 'apply'
): HunkTextOperationResult {
  const entries = normalizeHunkEntries(hunk.lines);
  const oldSegment: string[] = [];
  const newSegment: string[] = [];
  for (const entry of entries) {
    if (entry.kind === 'context') {
      oldSegment.push(entry.text);
      newSegment.push(entry.text);
    } else if (entry.kind === 'deletion') {
      oldSegment.push(entry.text);
    } else if (entry.kind === 'addition') {
      newSegment.push(entry.text);
    }
  }

  const findSegment = direction === 'revert' ? newSegment : oldSegment;
  const replaceSegment = direction === 'revert' ? oldSegment : newSegment;
  const preferredStart = direction === 'revert' ? hunk.newStart : hunk.oldStart;

  const { lines, eol, hasTrailingNewline } = splitPreservingEol(sourceText);
  const startIdx = findSegmentIndex(lines, findSegment, preferredStart);
  if (startIdx < 0) {
    return {
      ok: false,
      text: sourceText,
      undoText: sourceText,
      error:
        direction === 'revert'
          ? 'Unable to locate hunk lines in current file content'
          : 'Unable to locate source hunk lines in file content'
    };
  }

  const nextLines = [
    ...lines.slice(0, startIdx),
    ...replaceSegment,
    ...lines.slice(startIdx + findSegment.length)
  ];
  const trailing = hasTrailingNewline || (lines.length === 0 && replaceSegment.length > 0);
  return {
    ok: true,
    text: joinPreservingEol(nextLines, eol, trailing),
    undoText: sourceText,
    appliedStartLine: startIdx + 1
  };
}

/**
 * Deterministically reverts a single unified-diff hunk inside `currentText` (new -> old),
 * returning an `undoText` snapshot for instant one-click undo toasts.
 */
export function revertHunkInText(currentText: string, hunk: HunkLike): HunkTextOperationResult {
  return rewriteHunkInText(currentText, hunk, 'revert');
}

/**
 * Deterministically applies a single unified-diff hunk to `oldText` (old -> new),
 * returning an `undoText` snapshot.
 */
export function applyHunkInText(oldText: string, hunk: HunkLike): HunkTextOperationResult {
  return rewriteHunkInText(oldText, hunk, 'apply');
}

/**
 * Hunk-level Keep / Revert state machine with deterministic text mutation and undo snapshots.
 */
export class DiffHunkStateMachine {
  private readonly fileDiff: ParsedFileDiff;
  private readonly decisions = new Map<string, DiffHunkDecision>();
  private currentText: string | undefined;
  private lastUndo: DiffHunkUndoRecord | undefined;

  constructor(fileDiff: ParsedFileDiff, initialText?: string) {
    this.fileDiff = fileDiff;
    this.currentText = initialText;
    for (const hunk of fileDiff.hunks) {
      this.decisions.set(hunk.id, hunk.decision);
    }
  }

  getDecision(hunkId: string): DiffHunkDecision | undefined {
    return this.decisions.get(hunkId);
  }

  keepHunk(hunkId: string): DiffHunkStateSnapshot {
    if (!this.decisions.has(hunkId)) return this.getSnapshot();
    const prev = this.decisions.get(hunkId) ?? 'pending';
    if (prev === 'reverted' && this.currentText !== undefined) {
      const hunk = this.fileDiff.hunks.find((h) => h.id === hunkId);
      if (hunk) {
        const applied = applyHunkInText(this.currentText, hunk);
        if (applied.ok) {
          this.lastUndo = {
            hunkIds: [hunkId],
            undoText: applied.undoText,
            previousDecisions: { [hunkId]: prev }
          };
          this.currentText = applied.text;
        }
      }
    }
    this.decisions.set(hunkId, 'kept');
    return this.getSnapshot();
  }

  revertHunk(hunkId: string): { result: HunkTextOperationResult; snapshot: DiffHunkStateSnapshot } {
    const hunk = this.fileDiff.hunks.find((h) => h.id === hunkId);
    const prev = this.decisions.get(hunkId) ?? 'pending';
    if (!hunk) {
      const text = this.currentText ?? '';
      return {
        result: { ok: false, text, undoText: text, error: `Unknown hunk id: ${hunkId}` },
        snapshot: this.getSnapshot()
      };
    }
    if (prev === 'reverted') {
      const text = this.currentText ?? '';
      return { result: { ok: true, text, undoText: text }, snapshot: this.getSnapshot() };
    }
    if (this.currentText === undefined) {
      this.decisions.set(hunkId, 'reverted');
      return { result: { ok: true, text: '', undoText: '' }, snapshot: this.getSnapshot() };
    }

    const op = revertHunkInText(this.currentText, hunk);
    if (!op.ok) return { result: op, snapshot: this.getSnapshot() };

    this.lastUndo = { hunkIds: [hunkId], undoText: op.undoText, previousDecisions: { [hunkId]: prev } };
    this.currentText = op.text;
    this.decisions.set(hunkId, 'reverted');
    return { result: op, snapshot: this.getSnapshot() };
  }

  keepAll(): DiffHunkStateSnapshot {
    for (const hunk of this.fileDiff.hunks) {
      if (this.decisions.get(hunk.id) !== 'kept') this.keepHunk(hunk.id);
    }
    return this.getSnapshot();
  }

  revertAll(): { result: HunkTextOperationResult; snapshot: DiffHunkStateSnapshot } {
    const initialText = this.currentText ?? '';
    const prevDecisions: Record<string, DiffHunkDecision> = {};
    const changedIds: string[] = [];
    let workingText = this.currentText;

    for (const hunk of [...this.fileDiff.hunks].reverse()) {
      const prev = this.decisions.get(hunk.id) ?? 'pending';
      if (prev === 'reverted') continue;
      if (workingText !== undefined) {
        const op = revertHunkInText(workingText, hunk);
        if (!op.ok) {
          return {
            result: { ok: false, text: initialText, undoText: initialText, error: op.error },
            snapshot: this.getSnapshot()
          };
        }
        workingText = op.text;
      }
      prevDecisions[hunk.id] = prev;
      changedIds.push(hunk.id);
    }

    if (changedIds.length > 0 && workingText !== undefined) {
      this.lastUndo = { hunkIds: changedIds, undoText: initialText, previousDecisions: prevDecisions };
      this.currentText = workingText;
    }
    for (const id of changedIds) this.decisions.set(id, 'reverted');

    return {
      result: { ok: true, text: this.currentText ?? '', undoText: initialText },
      snapshot: this.getSnapshot()
    };
  }

  undoLast(): DiffHunkStateSnapshot | null {
    if (!this.lastUndo) return null;
    const undo = this.lastUndo;
    this.currentText = undo.undoText;
    for (const [hunkId, decision] of Object.entries(undo.previousDecisions)) {
      this.decisions.set(hunkId, decision);
    }
    this.lastUndo = undefined;
    return this.getSnapshot();
  }

  getSnapshot(): DiffHunkStateSnapshot {
    const decisions: Record<string, DiffHunkDecision> = {};
    let keptCount = 0;
    let revertedCount = 0;
    let pendingCount = 0;

    for (const hunk of this.fileDiff.hunks) {
      const decision = this.decisions.get(hunk.id) ?? 'pending';
      decisions[hunk.id] = decision;
      if (decision === 'kept') keptCount += 1;
      else if (decision === 'reverted') revertedCount += 1;
      else pendingCount += 1;
    }

    return {
      filePath: this.fileDiff.filePath,
      decisions,
      keptCount,
      revertedCount,
      pendingCount,
      totalCount: this.fileDiff.hunks.length,
      allResolved: pendingCount === 0,
      ...(this.currentText !== undefined ? { currentText: this.currentText } : {}),
      ...(this.lastUndo !== undefined ? { lastUndo: this.lastUndo } : {})
    };
  }
}
