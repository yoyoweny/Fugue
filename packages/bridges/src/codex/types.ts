import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { BridgeRuntimeCapabilities, ReasoningEffortLevel } from '@fugue/protocol';

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export type ProcessGroupKiller = (pid: number | undefined) => void;

export type CodexReasoningEffort = ReasoningEffortLevel;
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type CodexApprovalPolicy = 'never' | 'on-request';

/**
 * Standard public macOS application bundle location for the bundled Codex CLI binary.
 * Used as an automatic fallback when launched from macOS Finder without a shell `PATH`.
 */
export const MACOS_CHATGPT_CODEX_BINARY_PATH =
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';

export const DEFAULT_CODEX_MODEL = 'gpt-6.3-astra';

export const CODEX_BRIDGE_CAPABILITIES: Readonly<BridgeRuntimeCapabilities> = {
  supportsInteractiveApproval: false,
  supportsSessionHistory: false,
  supportsMidRunModelSwitch: false,
  supportsTokenUsage: true
};

export interface CodexBridgeOptions {
  /** Path or executable name of the official Codex CLI (auto-detected when omitted). */
  binaryPath?: string;
  /** Optional prefix arguments prepended before both `baseArgs` (`exec --json`) and `--version` probes (e.g. `[jsEntry]`). */
  commandPrefixArgs?: readonly string[];
  /** Opt-in flag preserving `ELECTRON_RUN_AS_NODE=1` when `binaryPath` is the Electron/Node host binary. */
  preserveElectronRunAsNode?: boolean;
  /** Target Codex model passed via `-m <model>` (default: 'gpt-6.3-astra'). */
  model?: string;
  /** Reasoning effort policy passed via `-c model_reasoning_effort=...` (default: 'default', which omits the flag to use Codex CLI's native default). */
  reasoningEffort?: CodexReasoningEffort;
  /** Sandbox permission mode passed via `-s <sandboxMode>` (default: 'workspace-write'). */
  sandboxMode?: CodexSandboxMode;
  /** Approval policy passed via `-c approval_policy=...` (default: 'never'). */
  approvalPolicy?: CodexApprovalPolicy;
  /** Whether to pass `--ephemeral` so runs do not pollute user CLI history (default: true). */
  ephemeral?: boolean;
  /** Subcommand flags placed before managed flags, `extraArgs`, and prompt (default: ['exec', '--json']). */
  baseArgs?: readonly string[];
  /** Optional extra CLI arguments forwarded before the prompt. */
  extraArgs?: readonly string[];
  /** Optional model label recorded in `run.started` (defaults to `model`). */
  modelId?: string;
  /** Execution timeout in milliseconds (default: 600_000). */
  timeoutMs?: number;
  /** Availability probe timeout in milliseconds (default: 5_000). */
  availabilityTimeoutMs?: number;
  /** Optional extra environment variables merged with current `process.env` (preserving proxy vars) and non-interactive defaults. */
  env?: Record<string, string>;
  /** Optional injectable `spawn` implementation for offline tests without a real binary. */
  spawnImpl?: SpawnLike;
  /** Optional injectable availability check for offline tests. */
  availabilityCheck?: () => Promise<boolean>;
  /** Optional injectable process-group terminator (defaults to POSIX `process.kill(-pid, 'SIGKILL')`). */
  killProcessGroupImpl?: ProcessGroupKiller;
  /** Optional platform override used for deterministic cross-platform binary resolution tests. */
  platform?: NodeJS.Platform;
  /** Optional `fs.existsSync` override used for deterministic binary detection tests. */
  existsSyncImpl?: (filePath: string) => boolean;
}

export interface ResolveCodexBinaryOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  existsSyncImpl?: (filePath: string) => boolean;
}

export const CODEX_NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  CI: 'true',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  FORCE_COLOR: '0',
  NO_COLOR: '1'
};

export const DEFAULT_CODEX_BINARY_FALLBACK = 'codex';
export const DEFAULT_CODEX_BASE_ARGS: readonly string[] = ['exec', '--json'];
export const DEFAULT_CODEX_REASONING_EFFORT: CodexReasoningEffort = 'default';
export const DEFAULT_CODEX_SANDBOX_MODE: CodexSandboxMode = 'workspace-write';
export const DEFAULT_CODEX_APPROVAL_POLICY: CodexApprovalPolicy = 'never';
export const DEFAULT_CODEX_TIMEOUT_MS = 600_000;
export const DEFAULT_CODEX_AVAILABILITY_TIMEOUT_MS = 5_000;
export const MAX_CODEX_STDERR_CAPTURE_CHARS = 4_096;
