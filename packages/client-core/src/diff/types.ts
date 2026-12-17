import type { DiffHunkDecision } from '@fugue/protocol';
import type { SyntaxLanguage } from '../syntax/types.js';

export type DiffLineKind = 'context' | 'addition' | 'deletion' | 'no_newline';

export interface ParsedDiffLine {
  kind: DiffLineKind;
  /** Line content without the leading unified-diff prefix (` `, `+`, `-`). */
  text: string;
  /** Original raw unified-diff line including prefix. */
  raw: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface ParsedDiffHunk {
  id: string;
  index: number;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: ParsedDiffLine[];
  rawLines: string[];
  additions: number;
  deletions: number;
  decision: DiffHunkDecision;
}

export interface ParsedFileDiff {
  id: string;
  filePath: string;
  oldPath: string;
  newPath: string;
  isNewFile: boolean;
  isDeletedFile: boolean;
  isRenamed: boolean;
  isBinary: boolean;
  language: SyntaxLanguage;
  additions: number;
  deletions: number;
  hunks: ParsedDiffHunk[];
}

export interface HunkTextOperationResult {
  ok: boolean;
  text: string;
  undoText: string;
  appliedStartLine?: number;
  error?: string;
}

export interface DiffHunkUndoRecord {
  hunkIds: string[];
  undoText: string;
  previousDecisions: Record<string, DiffHunkDecision>;
}

export interface DiffHunkStateSnapshot {
  filePath: string;
  decisions: Record<string, DiffHunkDecision>;
  keptCount: number;
  revertedCount: number;
  pendingCount: number;
  totalCount: number;
  allResolved: boolean;
  currentText?: string;
  lastUndo?: DiffHunkUndoRecord;
}
