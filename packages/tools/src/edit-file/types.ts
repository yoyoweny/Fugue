export type EditMatchLevel = 'L1_EXACT' | 'L2_NORMALIZED';

export interface RollbackSnapshotOptions {
  workspaceRoot?: string;
  fileHashTracker?: Map<string, string>;
}

export interface RollbackSnapshotResult {
  restoredPath: string;
  fileSha256: string;
}

export interface RawLine {
  text: string;
  eol: string;
  startOffset: number;
  endOffset: number;
}

export interface ParsedTarget {
  lines: string[];
  hasTrailingNewline: boolean;
}

export interface NormalizedMatchOutcome {
  status: 'unique' | 'ambiguous' | 'none';
  newContent?: string;
  matchLines?: number[];
}
