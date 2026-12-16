import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  type AcpContentBlock,
  type AcpFsReadTextFileParams,
  type AcpFsWriteTextFileParams,
  type AcpInitializeResult,
  type AcpPermissionOption,
  type AcpPermissionRequestParams,
  type AcpPermissionRequestResult,
  type AcpPlanEntry,
  type AcpPresetId,
  type AcpSessionNewResult,
  type AcpSessionPromptResult,
  type AcpSessionUpdateNotification,
  type AgentEngineType,
  type AgentPlanSnapshot,
  type AnchoredStateCard,
  type BridgeRuntimeCapabilities,
  type CanonicalMessage,
  type CrossEngineContextHandoff,
  type EventEnvelope,
  type PlanStepStatus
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
import {
  CODEX_NON_INTERACTIVE_ENV,
  CodexBridge,
  killBridgeProcessGroup,
  resolveCodexBinaryPath,
  type ProcessGroupKiller,
  type SpawnLike
} from './codex-bridge.js';
import type {
  BridgeApprovalHandler,
  BridgeDispatchParams,
  BridgeFailureReason,
  ExternalBridgeEngineType,
  ExternalRuntimeBridge
} from './types.js';

export const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_ACP_TIMEOUT_MS = 600_000;
const DEFAULT_ACP_INITIALIZE_TIMEOUT_MS = 15_000;
const DEFAULT_ACP_AVAILABILITY_TIMEOUT_MS = 5_000;
const MAX_ACP_STDERR_CHARS = 4_096;
const MAX_ACP_FS_READ_BYTES = 1024 * 1024;
const DEFAULT_HANDOFF_MAX_RECENT_TURNS = 8;
const DEFAULT_HANDOFF_MAX_CHARS = 6_000;

export const ACP_BRIDGE_CAPABILITIES: Readonly<BridgeRuntimeCapabilities> = {
  supportsInteractiveApproval: true,
  supportsSessionHistory: false,
  supportsMidRunModelSwitch: false,
  supportsTokenUsage: true
};

export interface AcpLauncherCommand {
  command: string;
  args: readonly string[];
}

export interface AcpPresetSpec {
  presetId: AcpPresetId;
  engineType: Exclude<AgentEngineType, 'native'>;
  id: AcpPresetId;
  displayName: string;
  description: string;
  command: string;
  args: readonly string[];
  /** Secondary launchers tried automatically when the primary binary is missing or rejects the ACP flag. */
  fallbackLaunchers?: readonly AcpLauncherCommand[];
  /** For `acp:codex`: seamlessly delegate to `CodexBridge` (`exec --json`) if the installed binary predates `--acp`. */
  fallbackToCodexExec?: boolean;
  defaultModel?: string;
}

/**
 * Built-in zero-cold-probe ACP preset definitions for major first-party subscription CLIs.
 * None of these spawn subprocesses until the user explicitly enables or probes an agent.
 */
export const ACP_PRESETS: Readonly<Record<AcpPresetId, AcpPresetSpec>> = {
  'claude-code': {
    presetId: 'claude-code',
    engineType: 'acp:claude-code',
    id: 'claude-code',
    displayName: 'Claude Code',
    description: 'Anthropic Claude Code CLI via Agent Client Protocol (uses your existing Claude subscription).',
    command: 'claude',
    args: ['--acp'],
    fallbackLaunchers: [{ command: 'npx', args: ['-y', '@zed-industries/claude-code-acp'] }]
  },
  codex: {
    presetId: 'codex',
    engineType: 'acp:codex',
    id: 'codex',
    displayName: 'Codex',
    description: 'OpenAI Codex CLI via ACP with automatic fallback to `codex exec --json`.',
    command: 'codex',
    args: ['--acp'],
    fallbackToCodexExec: true
  },
  gemini: {
    presetId: 'gemini',
    engineType: 'acp:gemini',
    id: 'gemini',
    displayName: 'Gemini CLI',
    description: 'Google Gemini CLI via Agent Client Protocol (uses your Google account / Gemini subscription).',
    command: 'gemini',
    args: ['--experimental-acp'],
    fallbackLaunchers: [{ command: 'gemini', args: ['--acp'] }]
  },
  dsh: {
    presetId: 'dsh',
    engineType: 'acp:dsh',
    id: 'dsh',
    displayName: 'DeepSeek Harness',
    description: 'DeepSeek Harness CLI via ACP (`dsh --profile acp`).',
    command: 'dsh',
    args: ['--profile', 'acp']
  },
  opencode: {
    presetId: 'opencode',
    engineType: 'acp:opencode',
    id: 'opencode',
    displayName: 'OpenCode',
    description: 'OpenCode native ACP stdio server (`opencode acp`).',
    command: 'opencode',
    args: ['acp']
  }
};

export function listAcpPresetSpecs(): AcpPresetSpec[] {
  return [
    ACP_PRESETS['claude-code'],
    ACP_PRESETS.codex,
    ACP_PRESETS.gemini,
    ACP_PRESETS.dsh,
    ACP_PRESETS.opencode
  ];
}

export function getAcpPresetSpec(engineOrPresetId: string): AcpPresetSpec | undefined {
  const normalized = engineOrPresetId.startsWith('acp:')
    ? engineOrPresetId.slice('acp:'.length)
    : engineOrPresetId;
  if (normalized in ACP_PRESETS) {
    return ACP_PRESETS[normalized as AcpPresetId];
  }
  return undefined;
}

export interface AcpBridgeOptions {
  /** Target engineType (e.g. `'acp:claude-code'`, `'acp:codex'`, `'acp:gemini'`, `'acp:dsh'`, `'acp:opencode'`, `'acp:custom:my-agent'`). */
  engineType: ExternalBridgeEngineType;
  presetId?: AcpPresetId | 'custom';
  /** Explicit executable override (defaults to preset command). */
  command?: string;
  /** Explicit CLI arguments override (defaults to preset args). */
  args?: readonly string[];
  /** Optional fallback launcher candidates tried when primary binary fails `ENOENT` or rejects ACP flag. */
  fallbackLaunchers?: readonly AcpLauncherCommand[];
  /** When true (`acp:codex`), falls back seamlessly to `CodexBridge` (`exec --json`) if `--acp` is unsupported. */
  fallbackToCodexExec?: boolean;
  /** Injectable Codex fallback bridge for deterministic offline unit testing. */
  codexFallbackBridge?: ExternalRuntimeBridge;
  /** Optional default model label reported in `run.started`. */
  model?: string;
  /** Optional extra environment variables merged onto sanitized child env. */
  env?: Record<string, string>;
  /** Full prompt execution timeout in ms (default: 600_000). */
  timeoutMs?: number;
  /** ACP `initialize` handshake timeout in ms (default: 15_000). */
  initializeTimeoutMs?: number;
  /** Availability probe timeout in ms (default: 5_000). */
  availabilityTimeoutMs?: number;
  /** Optional default interactive approval callback for `session/request_permission`. */
  approvalHandler?: BridgeApprovalHandler;
  /** Injectable `spawn` implementation for offline tests. */
  spawnImpl?: SpawnLike;
  /** Injectable availability check for offline tests. */
  availabilityCheck?: () => Promise<boolean>;
  /** Injectable process-group killer for offline tests. */
  killProcessGroupImpl?: ProcessGroupKiller;
}

export interface BuildCrossEngineHandoffOptions {
  fromEngine?: AgentEngineType;
  stateCard?: AnchoredStateCard;
  maxRecentTurns?: number;
  maxChars?: number;
}

function summarizeMessageForHandoff(msg: CanonicalMessage): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push(truncatePreview(block.text.trim(), 700));
    } else if (block.type === 'tool_call') {
      parts.push(`[tool_call ${block.toolName}]`);
    } else if (block.type === 'tool_result') {
      const status = block.isError ? 'error' : 'ok';
      parts.push(`[tool_result ${block.toolName} (${status}): ${truncatePreview(block.content.trim(), 180)}]`);
    } else if (block.type === 'image') {
      parts.push(`[image: ${block.fileName ?? block.mimeType}]`);
    }
  }
  return parts.join('\n');
}

/**
 * Synthesizes a concise, high-signal cross-engine context handoff Markdown block from
 * canonical conversation history and an optional `AnchoredStateCard` so switching between
 * Claude Code, Codex, Gemini CLI, DSH, OpenCode, and Native API models preserves full continuity.
 */
export function buildCrossEngineHandoffPrompt(
  messages: readonly CanonicalMessage[],
  targetEngine: AgentEngineType,
  options: BuildCrossEngineHandoffOptions = {}
): CrossEngineContextHandoff {
  const maxRecentTurns = Math.max(1, options.maxRecentTurns ?? DEFAULT_HANDOFF_MAX_RECENT_TURNS);
  const maxChars = Math.max(400, options.maxChars ?? DEFAULT_HANDOFF_MAX_CHARS);
  const relevant = messages.filter(
    (msg) => (msg.role === 'user' || msg.role === 'assistant') && msg.blocks.length > 0
  );
  const recent = relevant.slice(-maxRecentTurns);

  if (recent.length === 0 && options.stateCard === undefined) {
    return {
      ...(options.fromEngine !== undefined ? { fromEngine: options.fromEngine } : {}),
      toEngine: targetEngine,
      summaryMarkdown: '',
      recentTurnCount: 0
    };
  }

  const sections: string[] = [
    `[Fugue Cross-Engine Context Handoff: ${options.fromEngine ?? 'previous'} -> ${targetEngine}]`,
    'Continue seamlessly from the prior conversation context below without repeating completed work.'
  ];

  const card = options.stateCard;
  if (card !== undefined) {
    const cardLines: string[] = ['### Session State Summary'];
    if (card.slot1_goalAndHardConstraintsRef.length > 0) {
      cardLines.push(`- Goal & Constraints: ${card.slot1_goalAndHardConstraintsRef.slice(0, 4).join('; ')}`);
    }
    if (card.slot2_architecturalConsensus.length > 0) {
      cardLines.push(`- Decisions: ${card.slot2_architecturalConsensus.slice(0, 4).join('; ')}`);
    }
    if (card.slot3_modifiedFilesLedger.length > 0) {
      const files = card.slot3_modifiedFilesLedger
        .slice(0, 8)
        .map((f) => `${f.path} (${truncatePreview(f.changeSummary, 80)})`)
        .join(', ');
      cardLines.push(`- Modified Files: ${files}`);
    }
    if (card.slot6_currentActiveFocus.trim().length > 0) {
      cardLines.push(`- Active Focus: ${card.slot6_currentActiveFocus.trim()}`);
    }
    if (card.slot7_pendingNextSteps.length > 0) {
      cardLines.push(`- Next Steps: ${card.slot7_pendingNextSteps.slice(0, 4).join('; ')}`);
    }
    if (cardLines.length > 1) {
      sections.push(cardLines.join('\n'));
    }
  }

  if (recent.length > 0) {
    const turnLines: string[] = ['### Recent Conversation Turns'];
    for (const msg of recent) {
      const body = summarizeMessageForHandoff(msg);
      if (body.length > 0) {
        const label = msg.role === 'user' ? 'User' : 'Assistant';
        turnLines.push(`**${label}**: ${body}`);
      }
    }
    if (turnLines.length > 1) {
      sections.push(turnLines.join('\n\n'));
    }
  }

  let markdown = sections.join('\n\n');
  if (markdown.length > maxChars) {
    markdown = `${markdown.slice(0, maxChars - 24)}\n... [handoff truncated]`;
  }

  return {
    ...(options.fromEngine !== undefined ? { fromEngine: options.fromEngine } : {}),
    toEngine: targetEngine,
    summaryMarkdown: markdown,
    recentTurnCount: recent.length
  };
}

export function applyCrossEngineHandoffToPrompt(
  prompt: string,
  handoff?: CrossEngineContextHandoff
): string {
  const summary = handoff?.summaryMarkdown?.trim() ?? '';
  if (summary.length === 0) {
    return prompt;
  }
  return `${summary}\n\n---\n\n### Current User Instruction\n${prompt}`;
}

/**
 * Resolves a path requested by an ACP child process (`fs/read_text_file`, `fs/write_text_file`)
 * strictly inside `workspaceRoot`, following existing symlinks to prevent workspace escape.
 */
export async function resolveSandboxedAcpPath(
  workspaceRoot: string,
  rawPath: string
): Promise<string> {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new Error('SANDBOX_VIOLATION: Path must be non-empty.');
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = await fs.realpath(workspaceRoot);
  } catch {
    canonicalRoot = path.resolve(workspaceRoot);
  }

  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(canonicalRoot, trimmed);

  const isInside = (targetAbs: string): boolean => {
    const rel = path.relative(canonicalRoot, targetAbs);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };

  // Walk upward to the deepest existing ancestor to defeat symlink escapes on not-yet-created files.
  let probe = candidate;
  const trailingParts: string[] = [];
  while (true) {
    try {
      const realAncestor = await fs.realpath(probe);
      const resolved =
        trailingParts.length > 0
          ? path.resolve(realAncestor, ...trailingParts.reverse())
          : realAncestor;
      if (!isInside(resolved)) {
        throw new Error(`SANDBOX_VIOLATION: Path "${rawPath}" escapes workspaceRoot.`);
      }
      return resolved;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw err;
      }
      const parent = path.dirname(probe);
      if (parent === probe) {
        if (!isInside(candidate)) {
          throw new Error(`SANDBOX_VIOLATION: Path "${rawPath}" escapes workspaceRoot.`);
        }
        return candidate;
      }
      trailingParts.push(path.basename(probe));
      probe = parent;
    }
  }
}

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(res: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
      return;
    }
    this.buffer.push(item);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      waiter({ value: undefined as unknown as T, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.buffer.length > 0) {
          return Promise.resolve({ value: this.buffer.shift()!, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      }
    };
  }
}

interface PendingRpcCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface AcpRpcErrorObject {
  code?: number;
  message?: string;
  data?: unknown;
}

const UNSUPPORTED_ACP_FLAG_RE =
  /unknown\s+(?:option|flag|argument)|unrecognized\s+(?:option|flag|arguments?)|unexpected\s+argument.*--?(?:experimental-)?acp|invalid\s+option.*acp|no\s+such\s+command.*acp|flag\s+provided\s+but\s+not\s+defined.*acp/i;

function isUnsupportedAcpLauncherError(message: string): boolean {
  return /\bENOENT\b|command\s+not\s+found/i.test(message) || UNSUPPORTED_ACP_FLAG_RE.test(message);
}

function extractAcpTextFromBlock(block: AcpContentBlock | unknown): string {
  if (!isRecord(block)) {
    return '';
  }
  if (block['type'] === 'text' && typeof block['text'] === 'string') {
    return block['text'];
  }
  if (block['type'] === 'resource' && isRecord(block['resource']) && typeof block['resource']['text'] === 'string') {
    return block['resource']['text'];
  }
  return '';
}

function mapAcpPlanEntries(agentId: string, entries: readonly AcpPlanEntry[]): AgentPlanSnapshot {
  const mapStatus = (status: string): PlanStepStatus => {
    if (status === 'completed' || status === 'in_progress' || status === 'pending' || status === 'skipped') {
      return status;
    }
    return 'pending';
  };
  return {
    agentId,
    steps: entries.map((entry, idx) => ({
      id: `acp_step_${idx + 1}`,
      title: entry.content,
      status: mapStatus(entry.status)
    })),
    updatedAt: Date.now()
  };
}

function selectPermissionOptionId(
  options: readonly AcpPermissionOption[],
  approved: boolean,
  rememberForSession: boolean
): string | undefined {
  if (approved) {
    if (rememberForSession) {
      const always = options.find((o) => o.kind === 'allow_always');
      if (always) return always.optionId;
    }
    const once = options.find((o) => o.kind === 'allow_once');
    if (once) return once.optionId;
    return options.find((o) => o.kind === 'allow_always')?.optionId;
  }
  const rejectOnce = options.find((o) => o.kind === 'reject_once');
  if (rejectOnce) return rejectOnce.optionId;
  return options.find((o) => o.kind === 'reject_always')?.optionId;
}

function extractToolOutputPreview(update: Record<string, unknown>): {
  preview: string;
  filePath?: string;
  diffPreview?: string;
} {
  let filePath: string | undefined;
  let diffPreview: string | undefined;
  const textParts: string[] = [];

  if (Array.isArray(update['locations'])) {
    const firstLoc = update['locations'][0];
    if (isRecord(firstLoc) && typeof firstLoc['path'] === 'string') {
      filePath = firstLoc['path'];
    }
  }

  if (Array.isArray(update['content'])) {
    for (const item of update['content']) {
      if (!isRecord(item)) continue;
      if (item['type'] === 'diff' && typeof item['path'] === 'string') {
        filePath = filePath ?? item['path'];
        const oldText = typeof item['oldText'] === 'string' ? item['oldText'] : '';
        const newText = typeof item['newText'] === 'string' ? item['newText'] : '';
        if (oldText.length > 0 || newText.length > 0) {
          diffPreview = truncatePreview(`--- ${item['path']}\n+++ ${item['path']}\n-${oldText}\n+${newText}`, 1_600);
        }
      } else if (item['type'] === 'content' && item['content'] !== undefined) {
        const t = extractAcpTextFromBlock(item['content']);
        if (t.length > 0) textParts.push(t);
      } else if (typeof item['text'] === 'string' && item['text'].length > 0) {
        textParts.push(item['text']);
      }
    }
  }

  if (textParts.length === 0 && update['rawOutput'] !== undefined) {
    const raw = update['rawOutput'];
    if (typeof raw === 'string') {
      textParts.push(raw);
    } else {
      try {
        textParts.push(JSON.stringify(raw));
      } catch {
        textParts.push(String(raw));
      }
    }
  }

  return {
    preview: truncatePreview(textParts.join('\n'), 400),
    ...(filePath !== undefined ? { filePath } : {}),
    ...(diffPreview !== undefined ? { diffPreview } : {})
  };
}

/**
 * Universal Agent Client Protocol (ACP) stdio JSON-RPC 2.0 bridge implementing
 * `ExternalRuntimeBridge`. Drives Claude Code, Codex, Gemini CLI, DeepSeek Harness,
 * OpenCode, and arbitrary user-configured ACP agents over newline-delimited JSON-RPC,
 * with sandboxed filesystem callbacks, interactive permission forwarding, abort cleanup,
 * and automatic `CodexBridge` fallback for older Codex CLI binaries.
 */
export class AcpBridge implements ExternalRuntimeBridge {
  readonly engineType: ExternalBridgeEngineType;
  readonly capabilities: BridgeRuntimeCapabilities = { ...ACP_BRIDGE_CAPABILITIES };

  private readonly presetId: AcpPresetId | 'custom';
  private readonly command: string;
  private readonly args: readonly string[];
  private readonly fallbackLaunchers: readonly AcpLauncherCommand[];
  private readonly fallbackToCodexExec: boolean;
  private readonly codexFallbackBridge?: ExternalRuntimeBridge;
  private readonly defaultModel?: string;
  private readonly extraEnv?: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly initializeTimeoutMs: number;
  private readonly availabilityTimeoutMs: number;
  private readonly defaultApprovalHandler?: BridgeApprovalHandler;
  private readonly spawnImpl: SpawnLike;
  private readonly availabilityCheck?: () => Promise<boolean>;
  private readonly killProcessGroupImpl: ProcessGroupKiller;

  private quotaExhausted = false;
  private lastFailureReason: BridgeFailureReason | undefined;

  constructor(options: AcpBridgeOptions) {
    this.engineType = options.engineType;
    const preset = getAcpPresetSpec(options.presetId ?? options.engineType);
    this.presetId = options.presetId ?? preset?.presetId ?? 'custom';
    this.command = options.command?.trim() || preset?.command || '';
    this.args = options.args !== undefined ? [...options.args] : preset ? [...preset.args] : [];
    this.fallbackLaunchers =
      options.fallbackLaunchers !== undefined
        ? [...options.fallbackLaunchers]
        : preset?.fallbackLaunchers
          ? [...preset.fallbackLaunchers]
          : [];
    this.fallbackToCodexExec =
      options.fallbackToCodexExec ?? preset?.fallbackToCodexExec ?? false;
    this.codexFallbackBridge = options.codexFallbackBridge;
    this.defaultModel = options.model ?? preset?.defaultModel;
    this.extraEnv = options.env ? { ...options.env } : undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_ACP_TIMEOUT_MS;
    this.initializeTimeoutMs = options.initializeTimeoutMs ?? DEFAULT_ACP_INITIALIZE_TIMEOUT_MS;
    this.availabilityTimeoutMs =
      options.availabilityTimeoutMs ?? DEFAULT_ACP_AVAILABILITY_TIMEOUT_MS;
    this.defaultApprovalHandler = options.approvalHandler;
    this.spawnImpl = options.spawnImpl ?? ((cmd, args, opts) => spawn(cmd, args, opts));
    this.availabilityCheck = options.availabilityCheck;
    this.killProcessGroupImpl = options.killProcessGroupImpl ?? killBridgeProcessGroup;
  }

  isQuotaExhausted(): boolean {
    return this.quotaExhausted;
  }

  getLastFailureReason(): BridgeFailureReason | undefined {
    return this.lastFailureReason;
  }

  resetQuotaStatus(): void {
    this.quotaExhausted = false;
    this.lastFailureReason = undefined;
  }

  private buildChildEnv(): NodeJS.ProcessEnv {
    return {
      ...sanitizeBridgeChildEnv(process.env),
      ...CODEX_NON_INTERACTIVE_ENV,
      ...(this.extraEnv ?? {})
    };
  }

  private resolveLaunchers(): AcpLauncherCommand[] {
    const list: AcpLauncherCommand[] = [];
    if (this.command.length > 0) {
      const effectiveCmd =
        this.presetId === 'codex' && this.command === 'codex'
          ? resolveCodexBinaryPath()
          : this.command;
      list.push({ command: effectiveCmd, args: this.args });
    }
    for (const fb of this.fallbackLaunchers) {
      if (fb.command.trim().length > 0) {
        list.push({ command: fb.command.trim(), args: fb.args });
      }
    }
    return list;
  }

  private async probeBinary(command: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };

      let child: ChildProcess;
      try {
        child = this.spawnImpl(command, ['--version'], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: this.buildChildEnv(),
          detached: process.platform !== 'win32',
          windowsHide: true
        });
      } catch {
        resolve(false);
        return;
      }

      const timer = setTimeout(() => {
        this.killProcessGroupImpl(child.pid);
        finish(false);
      }, this.availabilityTimeoutMs);

      child.once('error', () => finish(false));
      child.once('close', (code) => finish(code === 0));
    });
  }

  async isAvailable(): Promise<boolean> {
    if (this.availabilityCheck !== undefined) {
      try {
        return await this.availabilityCheck();
      } catch {
        return false;
      }
    }
    const launchers = this.resolveLaunchers();
    for (const launcher of launchers) {
      if (await this.probeBinary(launcher.command)) {
        return true;
      }
    }
    if (this.fallbackToCodexExec) {
      const codexFallback =
        this.codexFallbackBridge ??
        new CodexBridge({
          ...(this.command && this.command !== 'codex' ? { binaryPath: this.command } : {}),
          ...(this.defaultModel !== undefined ? { model: this.defaultModel } : {}),
          ...(this.extraEnv !== undefined ? { env: this.extraEnv } : {}),
          spawnImpl: this.spawnImpl,
          killProcessGroupImpl: this.killProcessGroupImpl
        });
      return codexFallback.isAvailable();
    }
    return false;
  }

  private classifyAndTrackFailure(
    primaryDetail: string,
    stderrDetail?: string
  ): { reason: BridgeFailureReason; formattedError: string } {
    const combined =
      stderrDetail && stderrDetail.trim().length > 0
        ? `${primaryDetail}\n${stderrDetail.trim()}`
        : primaryDetail;
    const reason = classifyBridgeFailureReason(combined);
    this.lastFailureReason = reason;
    if (reason === 'quota_exhausted') {
      this.quotaExhausted = true;
    }
    return {
      reason,
      formattedError: formatBridgeErrorWithFallbackTag(primaryDetail, reason)
    };
  }

  async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
    const sequencer = new BridgeEventSequencer(params);
    const totalUsage = createEmptyUsage();
    const effectiveModelId =
      params.model?.trim() || this.defaultModel || this.engineType;

    if (params.signal?.aborted) {
      yield sequencer.next({
        type: 'run.started',
        modelId: effectiveModelId,
        workspaceRoot: params.workspaceRoot
      });
      yield sequencer.next({
        type: 'run.finished',
        status: 'aborted',
        totalUsage: { ...totalUsage }
      });
      return;
    }

    if (this.quotaExhausted) {
      yield sequencer.next({
        type: 'run.started',
        modelId: effectiveModelId,
        workspaceRoot: params.workspaceRoot
      });
      yield sequencer.next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: formatBridgeErrorWithFallbackTag(
          `${this.engineType} quota is currently marked exhausted; call resetQuotaStatus() before retrying.`,
          'quota_exhausted'
        )
      });
      return;
    }

    const launchers = this.resolveLaunchers();
    if (launchers.length === 0) {
      yield sequencer.next({
        type: 'run.started',
        modelId: effectiveModelId,
        workspaceRoot: params.workspaceRoot
      });
      const { formattedError } = this.classifyAndTrackFailure(
        `ACP agent "${this.engineType}" has no executable command configured.`
      );
      yield sequencer.next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: formattedError
      });
      return;
    }

    // Attempt ACP spawn + `initialize` across configured launcher candidates before emitting `run.started`,
    // so `acp:codex` can seamlessly fall back to `CodexBridge` (`exec --json`) with zero duplicate lifecycle events!
    let initializedSession:
      | {
          child: ChildProcess;
          sendRequest: <T>(method: string, reqParams: unknown, timeoutMs?: number) => Promise<T>;
          sendNotification: (method: string, notifParams: unknown) => void;
          sendResponse: (id: string | number, result?: unknown, error?: AcpRpcErrorObject) => void;
          setIncomingHandler: (
            handler: (msg: Record<string, unknown>) => void | Promise<void>
          ) => void;
          getStderr: () => string;
          terminateGracefully: (immediate?: boolean) => void;
          waitExit: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>;
        }
      | undefined;

    let lastInitError = '';
    let shouldTryCodexExecFallback = false;

    for (let candidateIdx = 0; candidateIdx < launchers.length; candidateIdx += 1) {
      const launcher = launchers[candidateIdx]!;
      const attempt = await this.spawnAndInitializeAcp(launcher, params.workspaceRoot, params.signal);
      if (attempt.ok) {
        initializedSession = attempt.session;
        break;
      }

      lastInitError = attempt.error;
      if (params.signal?.aborted) {
        yield sequencer.next({
          type: 'run.started',
          modelId: effectiveModelId,
          workspaceRoot: params.workspaceRoot
        });
        yield sequencer.next({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      if (this.fallbackToCodexExec && isUnsupportedAcpLauncherError(attempt.error)) {
        shouldTryCodexExecFallback = true;
      }

      // Only try subsequent fallback launchers when the error looks like missing binary or unsupported ACP flag.
      if (!isUnsupportedAcpLauncherError(attempt.error)) {
        break;
      }
    }

    if (initializedSession === undefined && shouldTryCodexExecFallback && this.fallbackToCodexExec) {
      const codexFallback =
        this.codexFallbackBridge ??
        new CodexBridge({
          ...(this.command && this.command !== 'codex' ? { binaryPath: this.command } : {}),
          ...(this.defaultModel !== undefined ? { model: this.defaultModel } : {}),
          ...(this.extraEnv !== undefined ? { env: this.extraEnv } : {}),
          timeoutMs: this.timeoutMs,
          spawnImpl: this.spawnImpl,
          killProcessGroupImpl: this.killProcessGroupImpl
        });
      const handoffPrompt = applyCrossEngineHandoffToPrompt(params.prompt, params.contextHandoff);
      for await (const env of codexFallback.dispatchPrompt({
        ...params,
        prompt: handoffPrompt
      })) {
        yield env;
      }
      return;
    }

    yield sequencer.next({
      type: 'run.started',
      modelId: effectiveModelId,
      workspaceRoot: params.workspaceRoot
    });

    if (initializedSession === undefined) {
      const { formattedError } = this.classifyAndTrackFailure(
        lastInitError || `Failed to initialize ACP agent "${this.engineType}".`
      );
      yield sequencer.next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: formattedError
      });
      return;
    }

    const session = initializedSession;
    const queue = new AsyncEventQueue<EventEnvelope>();
    const turnStartMs = Date.now();
    let firstTokenMs: number | undefined;
    let sawContentDelta = false;
    const activeToolStartTimes = new Map<string, { startMs: number; toolName: string }>();
    const approvalHandler = params.approvalHandler ?? this.defaultApprovalHandler;
    let activeSessionId: string | undefined;
    let aborted = false;
    let timedOut = false;

    const handleAbort = (): void => {
      if (aborted) return;
      aborted = true;
      if (activeSessionId !== undefined) {
        try {
          session.sendNotification('session/cancel', { sessionId: activeSessionId });
        } catch {
          // Ignore write errors if child already closed stdin.
        }
      }
      session.terminateGracefully(false);
    };

    if (params.signal) {
      if (params.signal.aborted) {
        handleAbort();
      } else {
        params.signal.addEventListener('abort', handleAbort, { once: true });
      }
    }

    const runTimer = setTimeout(() => {
      timedOut = true;
      handleAbort();
    }, this.timeoutMs);

    session.setIncomingHandler(async (msg) => {
      const method = typeof msg['method'] === 'string' ? msg['method'] : undefined;
      const msgId =
        typeof msg['id'] === 'string' || typeof msg['id'] === 'number' ? msg['id'] : undefined;

      // 1. Server Notification: `session/update`
      if (method === 'session/update' && isRecord(msg['params'])) {
        const notif = msg['params'] as unknown as AcpSessionUpdateNotification;
        const update = notif.update;
        if (!isRecord(update) || typeof update['sessionUpdate'] !== 'string') {
          return;
        }
        const updateKind = update['sessionUpdate'];

        if (updateKind === 'agent_message_chunk') {
          const text = extractAcpTextFromBlock(update['content']);
          if (text.length > 0) {
            if (firstTokenMs === undefined) firstTokenMs = Date.now();
            sawContentDelta = true;
            queue.push(
              sequencer.next({
                type: 'message.delta',
                turn: 1,
                channel: 'text',
                delta: text
              })
            );
          }
          return;
        }

        if (updateKind === 'agent_thought_chunk') {
          const thinking = extractAcpTextFromBlock(update['content']);
          if (thinking.length > 0) {
            if (firstTokenMs === undefined) firstTokenMs = Date.now();
            sawContentDelta = true;
            queue.push(
              sequencer.next({
                type: 'message.delta',
                turn: 1,
                channel: 'thinking',
                delta: thinking
              })
            );
          }
          return;
        }

        if (updateKind === 'tool_call') {
          const callId =
            typeof update['toolCallId'] === 'string' && update['toolCallId'].length > 0
              ? update['toolCallId']
              : `acp_tool_${Date.now()}`;
          const toolName =
            typeof update['title'] === 'string' && update['title'].trim().length > 0
              ? update['title'].trim()
              : typeof update['kind'] === 'string'
                ? update['kind']
                : 'acp_tool';
          const rawArgs = isRecord(update['rawInput']) ? update['rawInput'] : {};
          if (!activeToolStartTimes.has(callId)) {
            activeToolStartTimes.set(callId, { startMs: Date.now(), toolName });
            queue.push(
              sequencer.next({
                type: 'tool.started',
                callId,
                toolName,
                args: rawArgs
              })
            );
          }
          if (update['status'] === 'completed' || update['status'] === 'failed') {
            const meta = activeToolStartTimes.get(callId);
            activeToolStartTimes.delete(callId);
            const extracted = extractToolOutputPreview(update);
            queue.push(
              sequencer.next({
                type: 'tool.finished',
                callId,
                toolName: meta?.toolName ?? toolName,
                ok: update['status'] === 'completed',
                outputPreview: extracted.preview,
                durationMs: meta ? Math.max(0, Date.now() - meta.startMs) : 0,
                ...(extracted.filePath !== undefined ? { filePath: extracted.filePath } : {}),
                ...(extracted.diffPreview !== undefined ? { diffPreview: extracted.diffPreview } : {})
              })
            );
          }
          return;
        }

        if (updateKind === 'tool_call_update') {
          const callId =
            typeof update['toolCallId'] === 'string' && update['toolCallId'].length > 0
              ? update['toolCallId']
              : `acp_tool_${Date.now()}`;
          const existing = activeToolStartTimes.get(callId);
          const toolName =
            (typeof update['title'] === 'string' && update['title'].trim().length > 0
              ? update['title'].trim()
              : existing?.toolName) ??
            (typeof update['kind'] === 'string' ? update['kind'] : 'acp_tool');

          if (!existing) {
            activeToolStartTimes.set(callId, { startMs: Date.now(), toolName });
            queue.push(
              sequencer.next({
                type: 'tool.started',
                callId,
                toolName,
                args: isRecord(update['rawInput']) ? update['rawInput'] : {}
              })
            );
          }

          if (update['status'] === 'completed' || update['status'] === 'failed') {
            const meta = activeToolStartTimes.get(callId);
            activeToolStartTimes.delete(callId);
            const extracted = extractToolOutputPreview(update);
            queue.push(
              sequencer.next({
                type: 'tool.finished',
                callId,
                toolName: meta?.toolName ?? toolName,
                ok: update['status'] === 'completed',
                outputPreview: extracted.preview,
                durationMs: meta ? Math.max(0, Date.now() - meta.startMs) : 0,
                ...(extracted.filePath !== undefined ? { filePath: extracted.filePath } : {}),
                ...(extracted.diffPreview !== undefined ? { diffPreview: extracted.diffPreview } : {})
              })
            );
          }
          return;
        }

        if (updateKind === 'plan' && Array.isArray(update['entries'])) {
          const entries = update['entries'].filter(
            (e): e is AcpPlanEntry => isRecord(e) && typeof e['content'] === 'string'
          );
          if (entries.length > 0) {
            queue.push(
              sequencer.next({
                type: 'plan.updated',
                plan: mapAcpPlanEntries(params.agentId, entries)
              })
            );
          }
        }
        return;
      }

      // 2. Server Request: `session/request_permission`
      if (method === 'session/request_permission' && msgId !== undefined && isRecord(msg['params'])) {
        const permParams = msg['params'] as unknown as AcpPermissionRequestParams;
        const callId = permParams.toolCall?.toolCallId || `acp_perm_${msgId}`;
        const toolName =
          permParams.toolCall?.title?.trim() || permParams.toolCall?.kind || 'acp_permission';
        const args = isRecord(permParams.toolCall?.rawInput)
          ? permParams.toolCall.rawInput
          : {};
        const options = Array.isArray(permParams.options) ? permParams.options : [];

        if (approvalHandler !== undefined) {
          queue.push(
            sequencer.next({
              type: 'tool.approval_required',
              callId,
              toolName,
              args
            })
          );
          try {
            const decision = await approvalHandler({
              projectId: params.projectId,
              agentId: params.agentId,
              runId: params.runId,
              callId,
              toolName,
              args
            });
            queue.push(
              sequencer.next({
                type: 'tool.approval_resolved',
                callId,
                toolName,
                approved: decision.approved,
                ...(decision.feedback !== undefined && decision.feedback.trim().length > 0
                  ? { feedback: decision.feedback.trim() }
                  : {})
              })
            );
            const optionId = selectPermissionOptionId(
              options,
              decision.approved,
              Boolean(decision.rememberForSession)
            );
            const resp: AcpPermissionRequestResult =
              optionId !== undefined
                ? { outcome: { outcome: 'selected', optionId } }
                : { outcome: { outcome: 'cancelled' } };
            session.sendResponse(msgId, resp);
          } catch {
            session.sendResponse(msgId, { outcome: { outcome: 'cancelled' } });
          }
          return;
        }

        // No interactive handler: respect `ask` by rejecting; auto-allow in `auto`/`full_auto`.
        const autoApprove = params.permissionMode !== 'ask';
        const optionId = selectPermissionOptionId(options, autoApprove, false);
        const resp: AcpPermissionRequestResult =
          optionId !== undefined
            ? { outcome: { outcome: 'selected', optionId } }
            : { outcome: { outcome: 'cancelled' } };
        session.sendResponse(msgId, resp);
        return;
      }

      // 3. Server Request: `fs/read_text_file` (strictly sandboxed to workspaceRoot)
      if (method === 'fs/read_text_file' && msgId !== undefined && isRecord(msg['params'])) {
        const fsParams = msg['params'] as unknown as AcpFsReadTextFileParams;
        try {
          const safePath = await resolveSandboxedAcpPath(params.workspaceRoot, fsParams.path ?? '');
          const stat = await fs.stat(safePath);
          if (stat.size > MAX_ACP_FS_READ_BYTES) {
            session.sendResponse(msgId, undefined, {
              code: -32602,
              message: `File exceeds ${MAX_ACP_FS_READ_BYTES} byte ACP read limit.`
            });
            return;
          }
          let content = await fs.readFile(safePath, 'utf8');
          if (fsParams.line !== undefined || fsParams.limit !== undefined) {
            const lines = content.split(/\r?\n/);
            const startIdx = Math.max(0, (fsParams.line ?? 1) - 1);
            const endIdx =
              fsParams.limit !== undefined && fsParams.limit > 0
                ? startIdx + fsParams.limit
                : lines.length;
            content = lines.slice(startIdx, endIdx).join('\n');
          }
          session.sendResponse(msgId, { content });
        } catch (err) {
          session.sendResponse(msgId, undefined, {
            code: -32602,
            message: formatErrorMessage(err)
          });
        }
        return;
      }

      // 4. Server Request: `fs/write_text_file` (strictly sandboxed to workspaceRoot)
      if (method === 'fs/write_text_file' && msgId !== undefined && isRecord(msg['params'])) {
        const fsParams = msg['params'] as unknown as AcpFsWriteTextFileParams;
        try {
          const safePath = await resolveSandboxedAcpPath(params.workspaceRoot, fsParams.path ?? '');
          await fs.mkdir(path.dirname(safePath), { recursive: true });
          await fs.writeFile(safePath, String(fsParams.content ?? ''), 'utf8');
          session.sendResponse(msgId, {});
        } catch (err) {
          session.sendResponse(msgId, undefined, {
            code: -32602,
            message: formatErrorMessage(err)
          });
        }
        return;
      }

      // Unknown server-initiated JSON-RPC request -> respond with Method Not Found cleanly.
      if (method !== undefined && msgId !== undefined) {
        session.sendResponse(msgId, undefined, {
          code: -32601,
          message: `Method not implemented by Fugue ACP host: ${method}`
        });
      }
    });

    const driverPromise = (async (): Promise<void> => {
      try {
        const newSession = await session.sendRequest<AcpSessionNewResult>(
          'session/new',
          { cwd: params.workspaceRoot, mcpServers: [] },
          this.initializeTimeoutMs
        );
        if (!newSession || typeof newSession.sessionId !== 'string' || newSession.sessionId.length === 0) {
          throw new Error('ACP session/new returned invalid sessionId.');
        }
        activeSessionId = newSession.sessionId;

        if (aborted || params.signal?.aborted) {
          queue.push(
            sequencer.next({
              type: 'run.finished',
              status: 'aborted',
              totalUsage: { ...totalUsage }
            })
          );
          return;
        }

        const effectivePrompt = applyCrossEngineHandoffToPrompt(
          params.prompt,
          params.contextHandoff
        );

        const promptRes = await session.sendRequest<AcpSessionPromptResult>(
          'session/prompt',
          {
            sessionId: activeSessionId,
            prompt: [{ type: 'text', text: effectivePrompt }]
          },
          this.timeoutMs
        );

        const parsedUsage = parseUsageObject(promptRes?.usage);
        if (parsedUsage) {
          addUsage(totalUsage, parsedUsage);
        }

        if (timedOut) {
          queue.push(
            sequencer.next({
              type: 'run.finished',
              status: 'failed',
              totalUsage: { ...totalUsage },
              error: `ACP bridge (${this.engineType}) timed out after ${this.timeoutMs}ms`
            })
          );
          return;
        }

        if (aborted || params.signal?.aborted || promptRes?.stopReason === 'cancelled') {
          queue.push(
            sequencer.next({
              type: 'run.finished',
              status: 'aborted',
              totalUsage: { ...totalUsage }
            })
          );
          return;
        }

        const now = Date.now();
        const totalLatencyMs = Math.max(0, now - turnStartMs);
        const ttftMs =
          firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
        if (sawContentDelta || promptRes !== undefined) {
          queue.push(
            sequencer.next({
              type: 'turn.llm_response',
              turn: 1,
              usage: { ...totalUsage },
              stopReason: promptRes?.stopReason ?? 'end_turn',
              ttftMs,
              totalLatencyMs
            })
          );
        }

        this.quotaExhausted = false;
        queue.push(
          sequencer.next({
            type: 'run.finished',
            status: 'completed',
            totalUsage: { ...totalUsage }
          })
        );
      } catch (err) {
        if (timedOut) {
          queue.push(
            sequencer.next({
              type: 'run.finished',
              status: 'failed',
              totalUsage: { ...totalUsage },
              error: `ACP bridge (${this.engineType}) timed out after ${this.timeoutMs}ms`
            })
          );
          return;
        }
        if (aborted || params.signal?.aborted) {
          queue.push(
            sequencer.next({
              type: 'run.finished',
              status: 'aborted',
              totalUsage: { ...totalUsage }
            })
          );
          return;
        }
        const { formattedError } = this.classifyAndTrackFailure(
          formatErrorMessage(err),
          session.getStderr()
        );
        queue.push(
          sequencer.next({
            type: 'run.finished',
            status: 'failed',
            totalUsage: { ...totalUsage },
            error: formattedError
          })
        );
      } finally {
        queue.close();
      }
    })();

    try {
      for await (const env of queue) {
        yield env;
      }
      await driverPromise;
    } finally {
      clearTimeout(runTimer);
      if (params.signal) {
        params.signal.removeEventListener('abort', handleAbort);
      }
      session.terminateGracefully(true);
      await session.waitExit.catch(() => undefined);
    }
  }

  private async spawnAndInitializeAcp(
    launcher: AcpLauncherCommand,
    workspaceRoot: string,
    signal?: AbortSignal
  ): Promise<
    | {
        ok: true;
        session: {
          child: ChildProcess;
          sendRequest: <T>(method: string, reqParams: unknown, timeoutMs?: number) => Promise<T>;
          sendNotification: (method: string, notifParams: unknown) => void;
          sendResponse: (id: string | number, result?: unknown, error?: AcpRpcErrorObject) => void;
          setIncomingHandler: (
            handler: (msg: Record<string, unknown>) => void | Promise<void>
          ) => void;
          getStderr: () => string;
          terminateGracefully: (immediate?: boolean) => void;
          waitExit: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>;
        };
      }
    | { ok: false; error: string }
  > {
    let child: ChildProcess;
    try {
      child = this.spawnImpl(launcher.command, [...launcher.args], {
        cwd: workspaceRoot,
        env: this.buildChildEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true
      });
    } catch (err) {
      return { ok: false, error: `Failed to spawn ACP command "${launcher.command}": ${formatErrorMessage(err)}` };
    }

    let nextRpcId = 1;
    const pending = new Map<string | number, PendingRpcCall>();
    let stdoutBuffer = '';
    let stderrCapture = '';
    let exited = false;
    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined;
    let incomingHandler: ((msg: Record<string, unknown>) => void | Promise<void>) | undefined;

    const terminateGracefully = (immediate = false): void => {
      if (exited) return;
      if (killEscalationTimer !== undefined) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = undefined;
      }
      try {
        child.stdin?.end();
      } catch {
        // Ignore stdin close error.
      }
      if (immediate) {
        this.killProcessGroupImpl(child.pid);
        return;
      }
      // Send SIGTERM first, then escalate to process-group SIGKILL if still alive.
      if (this.killProcessGroupImpl !== killBridgeProcessGroup) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore mock child kill errors.
        }
        this.killProcessGroupImpl(child.pid);
        return;
      }
      try {
        if (process.platform !== 'win32' && child.pid !== undefined && child.pid > 0) {
          process.kill(-child.pid, 'SIGTERM');
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        this.killProcessGroupImpl(child.pid);
        return;
      }
      killEscalationTimer = setTimeout(() => {
        if (!exited) {
          this.killProcessGroupImpl(child.pid);
        }
      }, 500);
      killEscalationTimer.unref?.();
    };

    const rejectAllPending = (reason: string): void => {
      for (const [id, entry] of pending.entries()) {
        if (entry.timer !== undefined) clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        pending.delete(id);
      }
    };

    const writeFrame = (frame: Record<string, unknown>): void => {
      if (exited || !child.stdin || child.stdin.destroyed) {
        throw new Error('ACP child stdin is closed.');
      }
      child.stdin.write(`${JSON.stringify(frame)}\n`);
    };

    const sendRequest = <T>(
      method: string,
      reqParams: unknown,
      timeoutMs = this.initializeTimeoutMs
    ): Promise<T> => {
      return new Promise<T>((resolve, reject) => {
        const id = nextRpcId;
        nextRpcId += 1;
        const timer =
          timeoutMs > 0
            ? setTimeout(() => {
                pending.delete(id);
                reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms.`));
              }, timeoutMs)
            : undefined;
        pending.set(id, {
          resolve: resolve as (val: unknown) => void,
          reject,
          ...(timer !== undefined ? { timer } : {})
        });
        try {
          writeFrame({
            jsonrpc: '2.0',
            id,
            method,
            params: reqParams
          });
        } catch (err) {
          if (timer !== undefined) clearTimeout(timer);
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    const sendNotification = (method: string, notifParams: unknown): void => {
      writeFrame({
        jsonrpc: '2.0',
        method,
        params: notifParams
      });
    };

    const sendResponse = (
      id: string | number,
      result?: unknown,
      error?: AcpRpcErrorObject
    ): void => {
      try {
        if (error !== undefined) {
          writeFrame({ jsonrpc: '2.0', id, error });
        } else {
          writeFrame({ jsonrpc: '2.0', id, result: result ?? null });
        }
      } catch {
        // Ignore response write errors if child exited.
      }
    };

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        // Ignore non-JSON startup banner lines printed to stdout.
        return;
      }
      if (!isRecord(parsed)) return;

      const hasId = typeof parsed['id'] === 'string' || typeof parsed['id'] === 'number';
      const hasMethod = typeof parsed['method'] === 'string';

      // JSON-RPC Response to one of our outgoing requests
      if (hasId && !hasMethod && ('result' in parsed || 'error' in parsed)) {
        const id = parsed['id'] as string | number;
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        if (entry.timer !== undefined) clearTimeout(entry.timer);
        if (isRecord(parsed['error'])) {
          const errMsg =
            typeof parsed['error']['message'] === 'string'
              ? parsed['error']['message']
              : JSON.stringify(parsed['error']);
          entry.reject(new Error(errMsg));
        } else {
          entry.resolve(parsed['result']);
        }
        return;
      }

      // Incoming server notification or request
      if (hasMethod && incomingHandler !== undefined) {
        void Promise.resolve(incomingHandler(parsed)).catch(() => undefined);
      }
    };

    const onStdoutData = (chunk: Buffer | string): void => {
      stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let nlIdx = stdoutBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = stdoutBuffer.slice(0, nlIdx);
        stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
        handleLine(line);
        nlIdx = stdoutBuffer.indexOf('\n');
      }
    };

    const onStderrData = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (stderrCapture.length < MAX_ACP_STDERR_CHARS) {
        stderrCapture += text.slice(0, MAX_ACP_STDERR_CHARS - stderrCapture.length);
      }
    };

    child.stdout?.on('data', onStdoutData);
    child.stderr?.on('data', onStderrData);

    const waitExit = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      error?: string;
    }>((resolve) => {
      let resolved = false;
      const done = (res: { code: number | null; signal: NodeJS.Signals | null; error?: string }): void => {
        if (resolved) return;
        resolved = true;
        exited = true;
        if (killEscalationTimer !== undefined) {
          clearTimeout(killEscalationTimer);
          killEscalationTimer = undefined;
        }
        if (stdoutBuffer.trim().length > 0) {
          handleLine(stdoutBuffer);
          stdoutBuffer = '';
        }
        const stderrNote = stderrCapture.trim();
        const detail =
          res.error ??
          (stderrNote.length > 0
            ? `ACP process "${launcher.command}" exited (code=${res.code}): ${truncatePreview(stderrNote, 300)}`
            : `ACP process "${launcher.command}" exited unexpectedly (code=${res.code}).`);
        rejectAllPending(detail);
        resolve(res);
      };

      child.once('error', (err) => {
        done({ code: null, signal: null, error: `${launcher.command}: ${formatErrorMessage(err)}` });
      });
      child.once('close', (code, sig) => {
        done({ code, signal: sig });
      });
    });

    const onAbortDuringInit = (): void => {
      terminateGracefully(true);
    };
    if (signal) {
      if (signal.aborted) {
        terminateGracefully(true);
        return { ok: false, error: 'Aborted before ACP initialize.' };
      }
      signal.addEventListener('abort', onAbortDuringInit, { once: true });
    }

    try {
      await sendRequest<AcpInitializeResult>(
        'initialize',
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientInfo: { name: 'fugue', version: '0.7.0' },
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            terminal: false
          }
        },
        this.initializeTimeoutMs
      );
      return {
        ok: true,
        session: {
          child,
          sendRequest,
          sendNotification,
          sendResponse,
          setIncomingHandler: (handler) => {
            incomingHandler = handler;
          },
          getStderr: () => stderrCapture,
          terminateGracefully,
          waitExit
        }
      };
    } catch (err) {
      terminateGracefully(true);
      await waitExit.catch(() => undefined);
      const stderrNote = stderrCapture.trim();
      const baseErr = formatErrorMessage(err);
      const combinedErr =
        stderrNote.length > 0 && !baseErr.includes(stderrNote.slice(0, 40))
          ? `${baseErr}: ${truncatePreview(stderrNote, 300)}`
          : baseErr;
      return { ok: false, error: combinedErr };
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onAbortDuringInit);
      }
    }
  }
}
