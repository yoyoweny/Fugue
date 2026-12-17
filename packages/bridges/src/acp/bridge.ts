import { spawn } from 'node:child_process';
import type {
  AcpPresetId,
  BridgeRuntimeCapabilities,
  EventEnvelope
} from '@fugue/protocol';
import {
  BridgeEventSequencer,
  classifyBridgeFailureReason,
  createEmptyUsage,
  formatBridgeErrorWithFallbackTag,
  sanitizeBridgeChildEnv
} from '../bridge-utils.js';
import {
  CODEX_NON_INTERACTIVE_ENV,
  CodexBridge,
  killBridgeProcessGroup,
  resolveCodexBinaryPath,
  type ProcessGroupKiller,
  type SpawnLike
} from '../codex/index.js';
import type {
  BridgeApprovalHandler,
  BridgeDispatchParams,
  BridgeFailureReason,
  ExternalBridgeEngineType,
  ExternalRuntimeBridge
} from '../types.js';
import { discoverAcpBinary, probeAcpBinaryVersion } from './discovery.js';
import {
  DEFAULT_ACP_AVAILABILITY_TIMEOUT_MS,
  DEFAULT_ACP_INITIALIZE_TIMEOUT_MS,
  DEFAULT_ACP_TIMEOUT_MS,
  isUnsupportedAcpLauncherError,
  spawnAndInitializeAcpTransport,
  type AcpTransportSession
} from './jsonrpc-transport.js';
import {
  ACP_BRIDGE_CAPABILITIES,
  applyCrossEngineHandoffToPrompt,
  getAcpPresetSpec,
  type AcpLauncherCommand
} from './presets-registry.js';
import { streamAcpInitializedSession } from './session-adapter.js';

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
  private readonly hasCustomSpawnImpl: boolean;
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
    this.hasCustomSpawnImpl = options.spawnImpl !== undefined;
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
      let effectiveCmd =
        this.presetId === 'codex' && this.command === 'codex'
          ? resolveCodexBinaryPath()
          : this.command;
      if (!this.hasCustomSpawnImpl) {
        effectiveCmd = discoverAcpBinary(effectiveCmd, { env: this.buildChildEnv() }) ?? effectiveCmd;
      }
      list.push({ command: effectiveCmd, args: this.args });
    }
    for (const fb of this.fallbackLaunchers) {
      const trimmed = fb.command.trim();
      if (trimmed.length > 0) {
        const resolvedFb = this.hasCustomSpawnImpl
          ? trimmed
          : (discoverAcpBinary(trimmed, { env: this.buildChildEnv() }) ?? trimmed);
        list.push({ command: resolvedFb, args: fb.args });
      }
    }
    return list;
  }

  private createCodexFallbackBridge(): ExternalRuntimeBridge {
    return (
      this.codexFallbackBridge ??
      new CodexBridge({
        ...(this.command && this.command !== 'codex' ? { binaryPath: this.command } : {}),
        ...(this.defaultModel !== undefined ? { model: this.defaultModel } : {}),
        ...(this.extraEnv !== undefined ? { env: this.extraEnv } : {}),
        timeoutMs: this.timeoutMs,
        spawnImpl: this.spawnImpl,
        killProcessGroupImpl: this.killProcessGroupImpl
      })
    );
  }

  async isAvailable(): Promise<boolean> {
    if (this.availabilityCheck !== undefined) {
      try {
        return await this.availabilityCheck();
      } catch {
        return false;
      }
    }
    const env = this.buildChildEnv();
    const launchers = this.resolveLaunchers();
    for (const launcher of launchers) {
      const ok = await probeAcpBinaryVersion({
        command: launcher.command,
        env,
        timeoutMs: this.availabilityTimeoutMs,
        spawnImpl: this.spawnImpl,
        killProcessGroupImpl: this.killProcessGroupImpl
      });
      if (ok) {
        return true;
      }
    }
    if (this.fallbackToCodexExec) {
      return this.createCodexFallbackBridge().isAvailable();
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
    const effectiveModelId = params.model?.trim() || this.defaultModel || this.engineType;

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
    let initializedSession: AcpTransportSession | undefined;
    let lastInitError = '';
    let shouldTryCodexExecFallback = false;

    for (const launcher of launchers) {
      const attempt = await spawnAndInitializeAcpTransport({
        launcher,
        workspaceRoot: params.workspaceRoot,
        env: this.buildChildEnv(),
        initializeTimeoutMs: this.initializeTimeoutMs,
        spawnImpl: this.spawnImpl,
        killProcessGroupImpl: this.killProcessGroupImpl,
        ...(params.signal !== undefined ? { signal: params.signal } : {})
      });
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
      const codexFallback = this.createCodexFallbackBridge();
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

    const effectiveApprovalHandler = params.approvalHandler ?? this.defaultApprovalHandler;
    for await (const env of streamAcpInitializedSession({
      engineType: this.engineType,
      session: initializedSession,
      params,
      sequencer,
      totalUsage,
      timeoutMs: this.timeoutMs,
      initializeTimeoutMs: this.initializeTimeoutMs,
      ...(effectiveApprovalHandler !== undefined
        ? { approvalHandler: effectiveApprovalHandler }
        : {}),
      classifyAndTrackFailure: (detail, stderr) => this.classifyAndTrackFailure(detail, stderr),
      onRunCompleted: () => {
        this.quotaExhausted = false;
      }
    })) {
      yield env;
    }
  }
}
