import type { ExecutionPermissionPolicy, PermissionTier } from '@fugue/protocol';

export interface ShellCommandSafetyClassification {
  safeReadOnly: boolean;
  /**
   * True when every segment is either read-only inspection or a non-destructive
   * workspace-scoped development command safe for `智能自动` (`policy.mode === 'auto'`).
   */
  safeWorkspaceAuto: boolean;
  /** True when `safeWorkspaceAuto` relies on workspace/temp file writes (redirections, `mkdir`/`touch`/`cp`/`mv`). */
  writesWorkspaceFiles?: boolean;
  dangerous: boolean;
  reason: string;
  commandPrefix?: string;
}

export interface ClassifyShellCommandOptions {
  /** Workspace root used to enforce strict workspace/tmp containment for `safeWorkspaceAuto`. */
  workspaceRoot?: string;
}

export interface EvaluateToolPermissionInput {
  toolName: string;
  defaultPermission: PermissionTier;
  isReadOnly: boolean;
  args: Record<string, unknown>;
  policy: ExecutionPermissionPolicy;
  sessionAllowRules?: ReadonlySet<string>;
  /** Optional session-scoped directories whose contained non-destructive operations auto-allow. */
  sessionAllowedDirectories?: readonly string[];
  /** Optional workspace root forwarded from ToolExecutionContext for workspace-scoped auto allowlist checks. */
  workspaceRoot?: string;
}

export interface ToolPermissionEvaluation {
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  ruleKey: string;
  /** All non-readonly command rule keys in a multi-segment shell chain (for `rememberForSession`). */
  ruleKeys?: string[];
  /** Canonical directory path when allowed via `sessionAllowedDirectories`. */
  matchedDirectoryGrant?: string;
}

export type SegmentOperator = '|' | '&&' | '||' | ';';

export interface ParsedShellSegments {
  segments: string[];
  /** Operator immediately following `segments[i]` (`operators.length === Math.max(0, segments.length - 1)`). */
  operators: SegmentOperator[];
  /** True when the command uses `$(...)`, backticks, `<(...)`, `>(...)`, or unquoted heredoc command substitution. */
  hasCommandSubstitution: boolean;
  /** Extracted inner commands from `$(...)`, backticks, `<(...)`, `>(...)`, and unquoted heredocs for recursive redline auditing. */
  embeddedCommands: string[];
  /** True when a `$(...)`, backtick, or process substitution construct is unterminated/malformed. */
  hasMalformedConstruct: boolean;
  hasBackgroundOperator: boolean;
  hasMalformedHeredoc: boolean;
}

export interface PendingHeredocSpec {
  delimiter: string;
  stripTabs: boolean;
  quoted: boolean;
}

export interface RedirectionScanResult {
  cleaned: string;
  hasUnsafeRedirection: boolean;
  outputRedirectionTargets: string[];
  hasHeredocOrMalformedRedirection: boolean;
}

export interface SegmentClassification {
  safeReadOnly: boolean;
  safeWorkspaceAuto: boolean;
  writesWorkspaceFiles: boolean;
  dangerous: boolean;
  reason: string;
  prefix?: string;
  nextCwd?: string;
  nextCwdOutsideAllowed?: boolean;
  declaredSafeLoopVar?: string;
}

export interface SegmentClassificationContext {
  effectiveCwd?: string;
  cwdOutsideAllowed?: boolean;
  workspaceRoot?: string;
  safeLoopVars?: ReadonlySet<string>;
  depth?: number;
}

export type RecursiveShellClassifier = (
  command: string,
  internal: {
    workspaceRoot?: string;
    depth: number;
    effectiveCwd?: string;
    cwdOutsideAllowed?: boolean;
  }
) => ShellCommandSafetyClassification;
