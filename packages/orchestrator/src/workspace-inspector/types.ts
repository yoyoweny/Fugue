export interface ListWorkspaceTreeOptions {
  subPath?: string;
  depth?: number;
  maxEntries?: number;
}

export interface ReadWorkspaceFileOptions {
  maxBytes?: number;
}

export interface RunWorkspaceTerminalCommandOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface BufferedCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export const DEFAULT_TREE_DEPTH = 3;
export const MAX_TREE_DEPTH = 6;
export const DEFAULT_MAX_TREE_ENTRIES = 500;
export const MAX_TREE_ENTRIES = 2_000;

export const DEFAULT_READ_MAX_BYTES = 256 * 1024;
export const MIN_READ_MAX_BYTES = 1_024;
export const MAX_READ_MAX_BYTES = 2 * 1024 * 1024;
export const BINARY_SNIFF_BYTES = 8_192;

export const MAX_GIT_DIFF_FILES = 120;
export const MAX_GIT_DIFF_BYTES_PER_FILE = 64 * 1024;
export const MAX_UNTRACKED_PREVIEW_BYTES = 32 * 1024;
export const GIT_COMMAND_TIMEOUT_MS = 15_000;

export const DEFAULT_TERMINAL_TIMEOUT_MS = 60_000;
export const MIN_TERMINAL_TIMEOUT_MS = 1_000;
export const MAX_TERMINAL_TIMEOUT_MS = 300_000;
export const DEFAULT_TERMINAL_MAX_OUTPUT_BYTES = 64 * 1024;

export const NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  CI: 'true',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  FORCE_COLOR: '0'
};
