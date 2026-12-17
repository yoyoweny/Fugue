export type {
  DiffLineKind,
  ParsedDiffLine,
  ParsedDiffHunk,
  ParsedFileDiff,
  HunkTextOperationResult,
  DiffHunkUndoRecord,
  DiffHunkStateSnapshot
} from './types.js';
export {
  parseUnifiedDiff,
  toDiffHunkItem,
  toDiffPatchPart,
  parseUnifiedDiffToParts
} from './unified-diff-parser.js';
export {
  revertHunkInText,
  applyHunkInText,
  DiffHunkStateMachine
} from './hunk-state.js';
