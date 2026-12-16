import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  normalizeReasoningEffort,
  type BridgeRuntimeCapabilities,
  type EventEnvelope,
  type ExecutionPermissionMode,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import {
  addUsage,
  BridgeEventSequencer,
  classifyBridgeFailureReason,
  createEmptyUsage,
  formatBridgeErrorWithFallbackTag,
  formatErrorMessage,
  isRecord,
  parseUsageObject,
  sanitizeBridgeChildEnv,
  truncatePreview
} from './bridge-utils.js';
import type { BridgeDispatchParams, BridgeFailureReason, ExternalRuntimeBridge } from './types.js';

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

function resolveCodexPermissionFlags(
  permissionMode: ExecutionPermissionMode | undefined,
  defaultSandbox: CodexSandboxMode,
  defaultApproval: CodexApprovalPolicy
): { sandboxMode: CodexSandboxMode; approvalPolicy: CodexApprovalPolicy } {
  if (permissionMode === 'ask') {
    // Non-interactive `codex exec --json` cannot prompt mid-run; map `ask` safely to read-only + on-request.
    return {
      sandboxMode: 'read-only',
      approvalPolicy: 'on-request'
    };
  }
  if (permissionMode === 'auto') {
    return {
      sandboxMode: 'workspace-write',
      approvalPolicy: 'never'
    };
  }
  if (permissionMode === 'full_auto') {
    return {
      sandboxMode: 'danger-full-access',
      approvalPolicy: 'never'
    };
  }
  return {
    sandboxMode: defaultSandbox,
    approvalPolicy: defaultApproval
  };
}

export interface CodexBridgeOptions {
  /** Path or executable name of the official Codex CLI (auto-detected when omitted). */
  binaryPath?: string;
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

export const CODEX_NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  CI: 'true',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  FORCE_COLOR: '0',
  NO_COLOR: '1'
};

const DEFAULT_BINARY_FALLBACK = 'codex';
const DEFAULT_BASE_ARGS: readonly string[] = ['exec', '--json'];
const DEFAULT_REASONING_EFFORT: CodexReasoningEffort = 'default';
const DEFAULT_SANDBOX_MODE: CodexSandboxMode = 'workspace-write';
const DEFAULT_APPROVAL_POLICY: CodexApprovalPolicy = 'never';
const DEFAULT_TIMEOUT_MS = 600_000;
const DEFAULT_AVAILABILITY_TIMEOUT_MS = 5_000;
const MAX_STDERR_CAPTURE_CHARS = 4_096;

const MAX_COMPLEXITY_PATTERNS: readonly RegExp[] = [
  /\b(?:architect(?:ure|ural)?|deadlock|race\s+condition|concurren(?:cy|t)|major\s+refactor|full\s+refactor|large[\s-]scale\s+refactor|red[\s-]?team|security\s+audit|deep\s+audit|code\s+audit|notariz(?:e|ation)|cross[\s-]layer|distributed|migration\s+plan|root\s+cause|memory\s+leak)\b/i,
  /架构设计|系统架构|重构整个|大重构|全面重构|深度审计|安全审计|红队|并发死锁|死锁|竞态|跨层协议|内存泄漏|公证签名|打包调试|根因分析/
];

const MEDIUM_SIMPLE_PATTERNS: readonly RegExp[] = [
  /\b(?:typo|rename|comment|docstring|format|lint|bump\s+version|fix\s+import|missing\s+import|add\s+export|one[\s-]line|single[\s-]line|small\s+(?:fix|tweak|change|edit)|quick\s+(?:fix|check)|tweak|copy\s+change)\b/i,
  /错别字|重命名|改名|补注释|加注释|格式化|微调|小改|单点修改|改一下文案|改文案|改个变量名|补个导出|导出类型|顺手改|改一行/
];

const HIGH_WORK_PATTERNS: readonly RegExp[] = [
  /\b(?:implement|build|create|design|refactor|debug|investigate|integrate|adapter|pipeline|multi[\s-]file|protocol|patch|test|tests|feature|endpoint)\b/i,
  /实现|开发|重构|设计|排查|调试|集成|适配器|多文件|协议|修复|新增|测试|功能/
];

/**
 * Selects dynamic Codex reasoning effort (`medium` | `high` | `max`) based on task complexity:
 * - `medium`: short, localized, single-point fixes/renames/typos
 * - `high`: standard feature implementation, bug fixes, and multi-file work
 * - `max`: architecture design, concurrency/deadlock analysis, major refactors, deep audits
 */
export function selectDynamicReasoningEffort(prompt: string): 'medium' | 'high' | 'max' {
  const trimmed = prompt.trim();
  if (trimmed.length === 0) {
    return 'medium';
  }

  if (
    trimmed.length >= 1_200 ||
    MAX_COMPLEXITY_PATTERNS.some((pattern) => pattern.test(trimmed))
  ) {
    return 'max';
  }

  if (
    trimmed.length <= 240 &&
    MEDIUM_SIMPLE_PATTERNS.some((pattern) => pattern.test(trimmed)) &&
    !/\b(?:multi[\s-]file|refactor|architect(?:ure)?)\b|多文件|重构|架构/i.test(trimmed)
  ) {
    return 'medium';
  }

  if (trimmed.length <= 50 && !HIGH_WORK_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return 'medium';
  }

  return 'high';
}

export interface ResolveCodexBinaryOptions {
  binaryPath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  existsSyncImpl?: (filePath: string) => boolean;
}

/**
 * Resolves the Codex CLI executable path with Finder-safe macOS auto-detection:
 * 1. Explicit `binaryPath` option
 * 2. `FUGUE_CODEX_BIN` environment variable
 * 3. Bundled macOS ChatGPT.app binary when `platform === 'darwin'` and the file exists
 * 4. Fallback to `'codex'` on `PATH`
 */
export function resolveCodexBinaryPath(options: ResolveCodexBinaryOptions = {}): string {
  const explicit = options.binaryPath?.trim();
  if (explicit && explicit.length > 0) {
    return explicit;
  }

  const sourceEnv = options.env ?? process.env;
  const envBin = sourceEnv.FUGUE_CODEX_BIN?.trim();
  if (envBin && envBin.length > 0) {
    return envBin;
  }

  const platform = options.platform ?? process.platform;
  const checkExists = options.existsSyncImpl ?? existsSync;
  if (platform === 'darwin' && checkExists(MACOS_CHATGPT_CODEX_BINARY_PATH)) {
    return MACOS_CHATGPT_CODEX_BINARY_PATH;
  }

  return DEFAULT_BINARY_FALLBACK;
}

/**
 * Terminates a detached child process together with its entire POSIX process group
 * (`process.kill(-pid, 'SIGKILL')`) or Windows process tree (`taskkill /t /f`)
 * to guarantee zero orphaned subprocesses on abort or timeout.
 */
export function killBridgeProcessGroup(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) {
    return;
  }

  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true
      });
    } catch {
      // Ignore cleanup failures if process already exited.
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH') {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore cleanup failures if process already exited.
      }
    }
  }
}

class AsyncLineChannel implements AsyncIterable<string> {
  private readonly buffer: string[] = [];
  private readonly waiters: Array<(result: IteratorResult<string>) => void> = [];
  private closed = false;

  push(line: string): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: line, done: false });
      return;
    }
    this.buffer.push(line);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: (): Promise<IteratorResult<string>> => {
        const queued = this.buffer.shift();
        if (queued !== undefined) {
          return Promise.resolve({ value: queued, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<string>>((resolve) => {
          this.waiters.push(resolve);
        });
      }
    };
  }
}

function readStringField(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function normalizeArgsObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

function describeToolItem(item: Record<string, unknown>): {
  toolName: string;
  args: Record<string, unknown>;
} {
  const itemType = readStringField(item, ['type']) ?? 'tool';
  if (itemType === 'command_execution') {
    const command = readStringField(item, ['command']);
    return {
      toolName: 'command_execution',
      args: command !== undefined ? { command } : {}
    };
  }
  if (itemType === 'file_change') {
    return {
      toolName: 'file_change',
      args: Array.isArray(item.changes) ? { changes: item.changes } : {}
    };
  }
  if (itemType === 'web_search') {
    const query = readStringField(item, ['query']);
    return {
      toolName: 'web_search',
      args: query !== undefined ? { query } : {}
    };
  }
  const toolName = readStringField(item, ['tool', 'name', 'toolName']) ?? itemType;
  return {
    toolName,
    args: normalizeArgsObject(item.arguments ?? item.args ?? item.input)
  };
}

function extractFileChangeMetadata(item: Record<string, unknown>): {
  filePath?: string;
  diffPreview?: string;
  summary: string;
} {
  const diffPreview = readStringField(item, ['diff', 'diffPreview']);
  if (Array.isArray(item.changes)) {
    const paths: string[] = [];
    for (const entry of item.changes) {
      if (isRecord(entry) && typeof entry.path === 'string') {
        const kind = typeof entry.kind === 'string' ? `${entry.kind}: ` : '';
        paths.push(`${kind}${entry.path}`);
      }
    }
    const firstEntry = item.changes[0];
    const firstPath =
      isRecord(firstEntry) && typeof firstEntry.path === 'string' ? firstEntry.path : undefined;
    return {
      ...(firstPath !== undefined ? { filePath: firstPath } : {}),
      ...(diffPreview !== undefined ? { diffPreview } : {}),
      summary: paths.length > 0 ? paths.join(', ') : 'File changes applied'
    };
  }
  const directPath = readStringField(item, ['filePath', 'path']);
  return {
    ...(directPath !== undefined ? { filePath: directPath } : {}),
    ...(diffPreview !== undefined ? { diffPreview } : {}),
    summary: directPath ? `Updated ${directPath}` : 'File changes applied'
  };
}

/**
 * External runtime bridge for the official Codex CLI non-interactive JSONL stream
 * (`codex exec --json`). Supports macOS ChatGPT.app CLI auto-detection, dynamic
 * reasoning effort scaling, weekly quota exhaustion tracking with `[BRIDGE_FALLBACK:<reason>]`
 * tagging, and POSIX process-group cleanup (`detached: true` + `process.kill(-pid, 'SIGKILL')`).
 * Never reads third-party private credential files.
 */
export class CodexBridge implements ExternalRuntimeBridge {
  readonly engineType = 'bridge:codex' as const;
  readonly capabilities: BridgeRuntimeCapabilities = { ...CODEX_BRIDGE_CAPABILITIES };

  private readonly binaryPath: string;
  private readonly model: string;
  private readonly reasoningEffort: CodexReasoningEffort;
  private readonly sandboxMode: CodexSandboxMode;
  private readonly approvalPolicy: CodexApprovalPolicy;
  private readonly ephemeral: boolean;
  private readonly baseArgs: readonly string[];
  private readonly extraArgs: readonly string[];
  private readonly modelId: string;
  private readonly timeoutMs: number;
  private readonly availabilityTimeoutMs: number;
  private readonly extraEnv: Record<string, string>;
  private readonly spawnImpl: SpawnLike;
  private readonly availabilityCheck?: () => Promise<boolean>;
  private readonly killProcessGroupImpl: ProcessGroupKiller;
  private quotaExhausted = false;

  constructor(options: CodexBridgeOptions = {}) {
    this.extraEnv = options.env ? { ...options.env } : {};
    this.binaryPath = resolveCodexBinaryPath({
      binaryPath: options.binaryPath,
      env: { ...process.env, ...this.extraEnv },
      platform: options.platform,
      existsSyncImpl: options.existsSyncImpl
    });
    this.model = options.model?.trim() || DEFAULT_CODEX_MODEL;
    this.reasoningEffort =
      normalizeReasoningEffort(options.reasoningEffort) ?? DEFAULT_REASONING_EFFORT;
    this.sandboxMode = options.sandboxMode ?? DEFAULT_SANDBOX_MODE;
    this.approvalPolicy = options.approvalPolicy ?? DEFAULT_APPROVAL_POLICY;
    this.ephemeral = options.ephemeral ?? true;
    this.baseArgs = options.baseArgs ? [...options.baseArgs] : [...DEFAULT_BASE_ARGS];
    this.extraArgs = options.extraArgs ? [...options.extraArgs] : [];
    this.modelId = options.modelId?.trim() || this.model;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.availabilityTimeoutMs = options.availabilityTimeoutMs ?? DEFAULT_AVAILABILITY_TIMEOUT_MS;
    this.spawnImpl = options.spawnImpl ?? ((cmd, args, opts) => spawn(cmd, args, opts));
    this.availabilityCheck = options.availabilityCheck;
    this.killProcessGroupImpl = options.killProcessGroupImpl ?? killBridgeProcessGroup;
  }

  getResolvedBinaryPath(): string {
    return this.binaryPath;
  }

  getConfiguredModel(): string {
    return this.model;
  }

  getConfiguredReasoningEffort(): CodexReasoningEffort {
    return this.reasoningEffort;
  }

  isQuotaExhausted(): boolean {
    return this.quotaExhausted;
  }

  resetQuotaStatus(): void {
    this.quotaExhausted = false;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    // Preserve host proxy & developer env vars while strictly stripping FUGUE_* and ELECTRON_* secrets (`SEC-01`).
    return {
      ...sanitizeBridgeChildEnv(process.env),
      ...CODEX_NON_INTERACTIVE_ENV,
      ...sanitizeBridgeChildEnv(this.extraEnv)
    };
  }

  private classifyAndTrackFailure(detail: string, extraContext?: string): {
    reason: BridgeFailureReason;
    formattedError: string;
  } {
    const combined =
      extraContext && extraContext.trim().length > 0 ? `${detail}\n${extraContext}` : detail;
    const reason = classifyBridgeFailureReason(combined);
    if (reason === 'quota_exhausted') {
      this.quotaExhausted = true;
    }
    return {
      reason,
      formattedError: formatBridgeErrorWithFallbackTag(detail, reason)
    };
  }

  async isAvailable(): Promise<boolean> {
    if (this.availabilityCheck) {
      try {
        return await this.availabilityCheck();
      } catch {
        return false;
      }
    }

    const isWindows = process.platform === 'win32';
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      let child: ChildProcess | undefined;

      const finish = (available: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        resolve(available);
      };

      const timer = setTimeout(() => {
        this.killProcessGroupImpl(child?.pid);
        finish(false);
      }, this.availabilityTimeoutMs);

      try {
        child = this.spawnImpl(this.binaryPath, ['--version'], {
          env: this.buildEnv(),
          detached: !isWindows,
          windowsHide: isWindows,
          stdio: ['ignore', 'ignore', 'ignore']
        });
      } catch {
        finish(false);
        return;
      }

      child.once('error', () => finish(false));
      child.once('close', (code) => finish(code === 0));
    });
  }

  async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
    const sequencer = new BridgeEventSequencer(params);
    const totalUsage = createEmptyUsage();
    const runStartMs = Date.now();

    const trimmedOverrideModel = params.model?.trim();
    const effectiveModel =
      trimmedOverrideModel && trimmedOverrideModel.length > 0 ? trimmedOverrideModel : this.model;
    const effectiveModelId =
      trimmedOverrideModel && trimmedOverrideModel.length > 0 ? trimmedOverrideModel : this.modelId;

    yield sequencer.next({
      type: 'run.started',
      modelId: effectiveModelId,
      workspaceRoot: params.workspaceRoot
    });

    if (params.signal?.aborted) {
      yield sequencer.next({
        type: 'run.finished',
        status: 'aborted',
        totalUsage: { ...totalUsage }
      });
      return;
    }

    if (this.quotaExhausted) {
      yield sequencer.next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: formatBridgeErrorWithFallbackTag(
          'Codex CLI weekly quota is currently marked exhausted; call resetQuotaStatus() before retrying.',
          'quota_exhausted'
        )
      });
      return;
    }

    const requestedEffort = normalizeReasoningEffort(params.reasoningEffort);
    const effectiveEffortConfig =
      requestedEffort !== undefined && requestedEffort !== 'default'
        ? requestedEffort
        : this.reasoningEffort;

    const effectivePermissions = resolveCodexPermissionFlags(
      params.permissionMode,
      this.sandboxMode,
      this.approvalPolicy
    );

    const managedArgs: string[] = [
      '-m',
      effectiveModel,
      '-c',
      `approval_policy="${effectivePermissions.approvalPolicy}"`
    ];
    if (effectiveEffortConfig !== 'default') {
      managedArgs.push('-c', `model_reasoning_effort="${effectiveEffortConfig}"`);
    }
    managedArgs.push('-s', effectivePermissions.sandboxMode);
    if (this.ephemeral) {
      managedArgs.push('--ephemeral');
    }

    const isWindows = process.platform === 'win32';
    const spawnArgs = [...this.baseArgs, ...managedArgs, ...this.extraArgs, params.prompt];
    const spawnOptions: SpawnOptions = {
      cwd: params.workspaceRoot,
      env: this.buildEnv(),
      detached: !isWindows,
      windowsHide: isWindows,
      stdio: ['ignore', 'pipe', 'pipe']
    };

    let child: ChildProcess;
    try {
      child = this.spawnImpl(this.binaryPath, spawnArgs, spawnOptions);
    } catch (err) {
      const { formattedError } = this.classifyAndTrackFailure(
        `Failed to spawn Codex CLI (${this.binaryPath}): ${formatErrorMessage(err)}`
      );
      yield sequencer.next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: formattedError
      });
      return;
    }

    const lineChannel = new AsyncLineChannel();
    const decoder = new TextDecoder('utf-8');
    let stdoutBuffer = '';
    let stderrCapture = '';
    let childExited = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let spawnError: string | undefined;
    let aborted = false;
    let timedOut = false;
    let killed = false;

    const terminateProcessTree = (): void => {
      if (killed || childExited) {
        return;
      }
      killed = true;
      this.killProcessGroupImpl(child.pid);
    };

    const flushStdoutLines = (isFinal: boolean): void => {
      if (isFinal) {
        stdoutBuffer += decoder.decode();
      }
      let newlineIdx = stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = stdoutBuffer.slice(0, newlineIdx);
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line.trim().length > 0) {
          lineChannel.push(line);
        }
        newlineIdx = stdoutBuffer.indexOf('\n');
      }
      if (isFinal) {
        const trailing = stdoutBuffer.endsWith('\r') ? stdoutBuffer.slice(0, -1) : stdoutBuffer;
        stdoutBuffer = '';
        if (trailing.trim().length > 0) {
          lineChannel.push(trailing);
        }
      }
    };

    const onStdoutData = (chunk: Buffer | string): void => {
      if (typeof chunk === 'string') {
        stdoutBuffer += chunk;
      } else {
        stdoutBuffer += decoder.decode(chunk, { stream: true });
      }
      flushStdoutLines(false);
    };

    const onStderrData = (chunk: Buffer | string): void => {
      if (stderrCapture.length >= MAX_STDERR_CAPTURE_CHARS) {
        return;
      }
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderrCapture = `${stderrCapture}${text}`.slice(0, MAX_STDERR_CAPTURE_CHARS);
    };

    const onChildError = (err: Error): void => {
      childExited = true;
      spawnError = formatErrorMessage(err);
      flushStdoutLines(true);
      lineChannel.close();
    };

    const onChildClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      childExited = true;
      exitCode = code;
      exitSignal = signal;
      flushStdoutLines(true);
      lineChannel.close();
    };

    const onUserAbort = (): void => {
      aborted = true;
      terminateProcessTree();
      lineChannel.close();
    };

    child.stdout?.on('data', onStdoutData);
    child.stderr?.on('data', onStderrData);
    child.once('error', onChildError);
    child.once('close', onChildClose);

    if (params.signal) {
      if (params.signal.aborted) {
        onUserAbort();
      } else {
        params.signal.addEventListener('abort', onUserAbort, { once: true });
      }
    }

    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    if (this.timeoutMs > 0 && !aborted) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminateProcessTree();
        lineChannel.close();
      }, this.timeoutMs);
    }

    const toolStartTimes = new Map<string, number>();
    const startedTools = new Set<string>();
    const finishedTools = new Set<string>();
    let currentTurn = 1;
    let sawTurnStarted = false;
    let turnStartMs = runStartMs;
    let firstTokenMs: number | undefined;
    let emittedTurnResponse = false;
    let sawContentDelta = false;
    let streamError: string | undefined;

    try {
      for await (const line of lineChannel) {
        if (aborted || timedOut) {
          break;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          // Malformed or non-JSON log line (e.g. codex-cli WARN noise): skip safely without crashing.
          continue;
        }

        if (!isRecord(parsed)) {
          continue;
        }

        const eventType = readStringField(parsed, ['type']) ?? '';

        if (eventType === 'turn.started') {
          if (sawTurnStarted) {
            currentTurn += 1;
          }
          sawTurnStarted = true;
          turnStartMs = Date.now();
          firstTokenMs = undefined;
          emittedTurnResponse = false;
          continue;
        }

        if (eventType === 'item.started' && isRecord(parsed.item)) {
          const item = parsed.item;
          const itemType = readStringField(item, ['type']) ?? '';
          if (
            itemType === 'command_execution' ||
            itemType === 'mcp_tool_call' ||
            itemType === 'tool_call' ||
            itemType === 'file_change' ||
            itemType === 'web_search'
          ) {
            const callId =
              readStringField(item, ['id', 'callId', 'call_id']) ??
              `codex_tool_${startedTools.size + 1}`;
            if (!startedTools.has(callId)) {
              const { toolName, args } = describeToolItem(item);
              startedTools.add(callId);
              toolStartTimes.set(callId, Date.now());
              yield sequencer.next({
                type: 'tool.started',
                callId,
                toolName,
                args
              });
            }
          }
          continue;
        }

        if (eventType === 'item.completed' && isRecord(parsed.item)) {
          const item = parsed.item;
          const itemType = readStringField(item, ['type']) ?? '';

          if (itemType === 'agent_message' || itemType === 'reasoning') {
            const text = readStringField(item, ['text', 'content']) ?? '';
            if (text.length > 0) {
              if (firstTokenMs === undefined) {
                firstTokenMs = Date.now();
              }
              sawContentDelta = true;
              yield sequencer.next({
                type: 'message.delta',
                turn: currentTurn,
                channel: itemType === 'reasoning' ? 'thinking' : 'text',
                delta: text
              });
            }
            continue;
          }

          if (
            itemType === 'command_execution' ||
            itemType === 'mcp_tool_call' ||
            itemType === 'tool_call' ||
            itemType === 'file_change' ||
            itemType === 'web_search'
          ) {
            const callId =
              readStringField(item, ['id', 'callId', 'call_id']) ??
              `codex_tool_${startedTools.size + 1}`;
            const { toolName, args } = describeToolItem(item);

            if (!startedTools.has(callId)) {
              startedTools.add(callId);
              toolStartTimes.set(callId, Date.now());
              yield sequencer.next({
                type: 'tool.started',
                callId,
                toolName,
                args
              });
            }

            if (!finishedTools.has(callId)) {
              finishedTools.add(callId);
              const startTs = toolStartTimes.get(callId) ?? Date.now();
              const durationMs =
                typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms)
                  ? Math.max(0, item.duration_ms)
                  : Math.max(0, Date.now() - startTs);

              if (itemType === 'command_execution') {
                const statusStr = readStringField(item, ['status']);
                const cmdExitCode =
                  typeof item.exit_code === 'number' ? item.exit_code : undefined;
                const ok =
                  statusStr !== 'failed' &&
                  (cmdExitCode === undefined || cmdExitCode === 0);
                const rawOutput =
                  readStringField(item, ['aggregated_output', 'output', 'error']) ?? '';
                yield sequencer.next({
                  type: 'tool.finished',
                  callId,
                  toolName,
                  ok,
                  outputPreview: truncatePreview(rawOutput),
                  durationMs
                });
              } else if (itemType === 'file_change') {
                const statusStr = readStringField(item, ['status']);
                const meta = extractFileChangeMetadata(item);
                yield sequencer.next({
                  type: 'tool.finished',
                  callId,
                  toolName,
                  ok: statusStr !== 'failed',
                  outputPreview: truncatePreview(meta.summary),
                  durationMs,
                  ...(meta.filePath !== undefined ? { filePath: meta.filePath } : {}),
                  ...(meta.diffPreview !== undefined ? { diffPreview: meta.diffPreview } : {})
                });
              } else {
                const statusStr = readStringField(item, ['status']);
                const errField = item.error;
                const errText = isRecord(errField)
                  ? readStringField(errField, ['message'])
                  : typeof errField === 'string'
                    ? errField
                    : undefined;
                const ok = statusStr !== 'failed' && errText === undefined;
                const resultText =
                  errText ??
                  readStringField(item, ['output', 'result', 'content', 'query']) ??
                  (item.result !== undefined ? JSON.stringify(item.result) : '');
                yield sequencer.next({
                  type: 'tool.finished',
                  callId,
                  toolName,
                  ok,
                  outputPreview: truncatePreview(resultText),
                  durationMs
                });
              }
            }
            continue;
          }
          continue;
        }

        if (
          eventType === 'message.delta' ||
          eventType === 'agent_message_delta' ||
          eventType === 'text_delta' ||
          eventType === 'reasoning_delta' ||
          eventType === 'thinking_delta'
        ) {
          const explicitChannel = readStringField(parsed, ['channel']);
          const channel: 'text' | 'thinking' =
            explicitChannel === 'thinking' ||
            eventType === 'reasoning_delta' ||
            eventType === 'thinking_delta'
              ? 'thinking'
              : 'text';
          const delta = readStringField(parsed, ['delta', 'text', 'content']) ?? '';
          if (delta.length > 0) {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now();
            }
            sawContentDelta = true;
            yield sequencer.next({
              type: 'message.delta',
              turn: currentTurn,
              channel,
              delta
            });
          }
          continue;
        }

        if (eventType === 'turn.completed' || eventType === 'turn.llm_response') {
          const usage = parseUsageObject(parsed.usage) ?? createEmptyUsage();
          addUsage(totalUsage, usage);
          const now = Date.now();
          const totalLatencyMs = Math.max(0, now - turnStartMs);
          const ttftMs =
            firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
          yield sequencer.next({
            type: 'turn.llm_response',
            turn: currentTurn,
            usage,
            stopReason: readStringField(parsed, ['stopReason', 'stop_reason']) ?? 'end_turn',
            ttftMs,
            totalLatencyMs
          });
          emittedTurnResponse = true;
          continue;
        }

        if (eventType === 'turn.failed' || eventType === 'error') {
          const errField = parsed.error;
          if (isRecord(errField) && typeof errField.message === 'string') {
            streamError = errField.message;
          } else if (typeof errField === 'string' && errField.length > 0) {
            streamError = errField;
          } else {
            streamError = readStringField(parsed, ['message']) ?? 'Codex CLI reported an error';
          }
          continue;
        }
      }

      if (timedOut) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `Codex bridge timed out after ${this.timeoutMs}ms`
        });
        return;
      }

      if (aborted || params.signal?.aborted) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      if (spawnError !== undefined) {
        const { formattedError } = this.classifyAndTrackFailure(
          `Codex CLI process error: ${spawnError}`,
          stderrCapture
        );
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: formattedError
        });
        return;
      }

      if (streamError !== undefined) {
        const { formattedError } = this.classifyAndTrackFailure(streamError, stderrCapture);
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: formattedError
        });
        return;
      }

      if (exitCode !== null && exitCode !== 0) {
        const stderrTrimmed = stderrCapture.trim();
        const detail =
          stderrTrimmed.length > 0
            ? `Codex CLI exited with code ${exitCode}: ${truncatePreview(stderrTrimmed, 300)}`
            : `Codex CLI exited with code ${exitCode}`;
        const { formattedError } = this.classifyAndTrackFailure(detail, stderrTrimmed);
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: formattedError
        });
        return;
      }

      if (exitCode === null && exitSignal !== null) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `Codex CLI terminated by signal ${exitSignal}`
        });
        return;
      }

      if (!emittedTurnResponse && sawContentDelta) {
        const now = Date.now();
        const totalLatencyMs = Math.max(0, now - turnStartMs);
        const ttftMs =
          firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
        yield sequencer.next({
          type: 'turn.llm_response',
          turn: currentTurn,
          usage: { ...totalUsage },
          stopReason: 'end_turn',
          ttftMs,
          totalLatencyMs
        });
      }

      this.quotaExhausted = false;
      yield sequencer.next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { ...totalUsage }
      });
    } finally {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      if (params.signal) {
        params.signal.removeEventListener('abort', onUserAbort);
      }
      child.stdout?.removeListener('data', onStdoutData);
      child.stderr?.removeListener('data', onStderrData);
      child.removeListener('error', onChildError);
      child.removeListener('close', onChildClose);
      // Ensure no zombie process tree survives if caller exited the async generator early.
      terminateProcessTree();
    }
  }
}
