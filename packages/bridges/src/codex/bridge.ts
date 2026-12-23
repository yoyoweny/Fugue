import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import {
  normalizeReasoningEffort,
  type BridgeRuntimeCapabilities,
  type EventEnvelope
} from '@fugue/protocol';
import { applyCrossEngineHandoffToPrompt } from '../acp/presets-registry.js';
import { discoverAcpBinary } from '../acp/binary-discovery.js';
import {
  BridgeEventSequencer,
  classifyBridgeFailureReason,
  createEmptyUsage,
  formatBridgeErrorWithFallbackTag,
  formatErrorMessage,
  sanitizeBridgeChildEnv,
  truncatePreview
} from '../bridge-utils.js';
import { spawnBridgeProcess } from '../win32-spawn.js';
import type {
  AcpBridgeDiscoveredMetadata,
  BridgeDispatchParams,
  BridgeFailureReason,
  ExternalRuntimeBridge
} from '../types.js';
import { createCodexStreamParserState, parseCodexJsonlLine } from './jsonl-parser.js';
import {
  isCodexGenericModelAlias,
  readCodexLocalModelCatalog,
  resolveSafeCodexExecModel
} from './model-catalog.js';
import { attachCodexProcessStream, probeCodexBinaryAvailability } from './process-runner.js';
import {
  killBridgeProcessGroup,
  resolveCodexBinaryPath,
  resolveCodexPermissionFlags
} from './process-utils.js';
import {
  CODEX_BRIDGE_CAPABILITIES,
  CODEX_NON_INTERACTIVE_ENV,
  DEFAULT_CODEX_APPROVAL_POLICY,
  DEFAULT_CODEX_AVAILABILITY_TIMEOUT_MS,
  DEFAULT_CODEX_BASE_ARGS,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
  DEFAULT_CODEX_SANDBOX_MODE,
  DEFAULT_CODEX_TIMEOUT_MS,
  type CodexApprovalPolicy,
  type CodexBridgeOptions,
  type CodexReasoningEffort,
  type CodexSandboxMode,
  type ProcessGroupKiller,
  type SpawnLike
} from './types.js';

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
  private readonly commandPrefixArgs: readonly string[];
  private readonly preserveElectronRunAsNode: boolean;
  private readonly model: string;
  private readonly hasExplicitModel: boolean;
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
  private readonly platform: NodeJS.Platform;
  private readonly availabilityCheck?: () => Promise<boolean>;
  private readonly killProcessGroupImpl: ProcessGroupKiller;
  private quotaExhausted = false;

  constructor(options: CodexBridgeOptions = {}) {
    this.extraEnv = options.env ? { ...options.env } : {};
    this.platform = options.platform ?? process.platform;
    const resolvedEnv = { ...process.env, ...this.extraEnv };
    let resolvedBinary = resolveCodexBinaryPath({
      binaryPath: options.binaryPath,
      env: resolvedEnv,
      platform: this.platform,
      existsSyncImpl: options.existsSyncImpl
    });
    if (!options.spawnImpl && this.platform === 'win32' && resolvedBinary === 'codex') {
      resolvedBinary =
        discoverAcpBinary(resolvedBinary, { env: resolvedEnv, platform: this.platform }) ??
        resolvedBinary;
    }
    this.binaryPath = resolvedBinary;
    this.commandPrefixArgs = options.commandPrefixArgs ? [...options.commandPrefixArgs] : [];
    this.preserveElectronRunAsNode = options.preserveElectronRunAsNode === true;
    const rawConfiguredModel = options.model?.trim();
    this.hasExplicitModel = Boolean(rawConfiguredModel && !isCodexGenericModelAlias(rawConfiguredModel));
    this.model = this.hasExplicitModel ? rawConfiguredModel! : DEFAULT_CODEX_MODEL;
    this.reasoningEffort =
      normalizeReasoningEffort(options.reasoningEffort) ?? DEFAULT_CODEX_REASONING_EFFORT;
    this.sandboxMode = options.sandboxMode ?? DEFAULT_CODEX_SANDBOX_MODE;
    this.approvalPolicy = options.approvalPolicy ?? DEFAULT_CODEX_APPROVAL_POLICY;
    this.ephemeral = options.ephemeral ?? true;
    this.baseArgs = options.baseArgs ? [...options.baseArgs] : [...DEFAULT_CODEX_BASE_ARGS];
    this.extraArgs = options.extraArgs ? [...options.extraArgs] : [];
    this.modelId = options.modelId?.trim() || this.model;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CODEX_TIMEOUT_MS;
    this.availabilityTimeoutMs =
      options.availabilityTimeoutMs ?? DEFAULT_CODEX_AVAILABILITY_TIMEOUT_MS;
    this.spawnImpl = options.spawnImpl ?? ((cmd, args, opts) => spawn(cmd, args, opts));
    this.availabilityCheck = options.availabilityCheck;
    this.killProcessGroupImpl = options.killProcessGroupImpl ?? killBridgeProcessGroup;
  }

  getResolvedBinaryPath(): string { return this.binaryPath; }
  getConfiguredModel(): string { return this.model; }

  getConfiguredReasoningEffort(): CodexReasoningEffort { return this.reasoningEffort; }
  isQuotaExhausted(): boolean { return this.quotaExhausted; }
  resetQuotaStatus(): void { this.quotaExhausted = false; }

  getDiscoveredMetadata(): AcpBridgeDiscoveredMetadata | undefined {
    const catalog = readCodexLocalModelCatalog({ env: this.buildEnv() });
    if (catalog.models.length === 0 && !catalog.defaultModel) {
      return undefined;
    }
    return {
      ...(catalog.models.length > 0 ? { models: catalog.models } : {}),
      ...(catalog.defaultModel !== undefined ? { defaultModel: catalog.defaultModel } : {})
    };
  }

  private buildEnv(): NodeJS.ProcessEnv {
    // Preserve host proxy & developer env vars while strictly stripping FUGUE_* and ELECTRON_* secrets (`SEC-01`).
    const merged: NodeJS.ProcessEnv = { ...sanitizeBridgeChildEnv(process.env), ...CODEX_NON_INTERACTIVE_ENV };
    for (const [k, v] of Object.entries(
      sanitizeBridgeChildEnv(this.extraEnv, {
        preserveElectronRunAsNode: this.preserveElectronRunAsNode
      })
    )) {
      if (k.toLowerCase() === 'path') {
        for (const existingKey of Object.keys(merged)) {
          if (existingKey.toLowerCase() === 'path' && existingKey !== k) delete merged[existingKey];
        }
      }
      merged[k] = v;
    }
    if (this.preserveElectronRunAsNode) {
      merged.ELECTRON_RUN_AS_NODE = '1';
    }
    return merged;
  }

  private classifyAndTrackFailure(detail: string, extraContext?: string): { reason: BridgeFailureReason; formattedError: string } {
    const combined = extraContext?.trim() ? `${detail}\n${extraContext}` : detail;
    const reason = classifyBridgeFailureReason(combined);
    if (reason === 'quota_exhausted') this.quotaExhausted = true;
    return { reason, formattedError: formatBridgeErrorWithFallbackTag(detail, reason) };
  }

  async isAvailable(): Promise<boolean> {
    if (this.availabilityCheck) {
      try { return await this.availabilityCheck(); } catch { return false; }
    }
    return probeCodexBinaryAvailability({
      binaryPath: this.binaryPath,
      ...(this.commandPrefixArgs.length > 0 ? { commandPrefixArgs: this.commandPrefixArgs } : {}),
      env: this.buildEnv(),
      timeoutMs: this.availabilityTimeoutMs,
      spawnImpl: this.spawnImpl,
      killProcessGroupImpl: this.killProcessGroupImpl,
      platform: this.platform
    });
  }

  private buildSpawnArgs(params: BridgeDispatchParams, effectiveModel: string): string[] {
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

    const effectivePrompt = applyCrossEngineHandoffToPrompt(params.prompt, params.contextHandoff);
    return [...this.commandPrefixArgs, ...this.baseArgs, ...managedArgs, ...this.extraArgs, effectivePrompt];
  }

  async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
    const sequencer = new BridgeEventSequencer(params);
    const totalUsage = createEmptyUsage();
    const runStartMs = Date.now();

    const trimmedOverrideModel = params.model?.trim();
    const effectiveModel = resolveSafeCodexExecModel({
      requestedModel: trimmedOverrideModel,
      configuredModel: this.model,
      hasExplicitConfiguredModel: this.hasExplicitModel,
      env: this.buildEnv()
    });
    const effectiveModelId =
      trimmedOverrideModel && !isCodexGenericModelAlias(trimmedOverrideModel)
        ? trimmedOverrideModel
        : !isCodexGenericModelAlias(this.modelId) && this.hasExplicitModel
          ? this.modelId
          : effectiveModel;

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

    const isWindows = this.platform === 'win32';
    const spawnArgs = this.buildSpawnArgs(params, effectiveModel);
    const spawnOptions: SpawnOptions = {
      cwd: params.workspaceRoot,
      env: this.buildEnv(),
      detached: !isWindows,
      windowsHide: isWindows,
      stdio: ['ignore', 'pipe', 'pipe']
    };

    let child: ChildProcess;
    try {
      child = spawnBridgeProcess(
        this.spawnImpl,
        this.binaryPath,
        spawnArgs,
        spawnOptions,
        this.platform
      );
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

    const stream = attachCodexProcessStream({
      child,
      timeoutMs: this.timeoutMs,
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
      killProcessGroupImpl: this.killProcessGroupImpl
    });
    const parserState = createCodexStreamParserState(runStartMs);

    try {
      for await (const line of stream.lineChannel) {
        if (stream.isAborted() || stream.isTimedOut()) {
          break;
        }
        const envelopes = parseCodexJsonlLine(line, parserState, sequencer, totalUsage);
        for (const envelope of envelopes) {
          yield envelope;
        }
      }

      if (stream.isTimedOut()) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `Codex CLI timed out after ${this.timeoutMs}ms`
        });
        return;
      }

      if (stream.isAborted() || params.signal?.aborted) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      const spawnError = stream.getSpawnError();
      const stderrCapture = stream.getStderr();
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

      if (parserState.streamError !== undefined) {
        const { formattedError } = this.classifyAndTrackFailure(
          parserState.streamError,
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

      const exitCode = stream.getExitCode();
      const exitSignal = stream.getExitSignal();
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

      if (!parserState.emittedTurnResponse && parserState.sawContentDelta) {
        const now = Date.now();
        const totalLatencyMs = Math.max(0, now - parserState.turnStartMs);
        const ttftMs =
          parserState.firstTokenMs !== undefined
            ? Math.max(0, parserState.firstTokenMs - parserState.turnStartMs)
            : totalLatencyMs;
        yield sequencer.next({
          type: 'turn.llm_response',
          turn: parserState.currentTurn,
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
      stream.cleanup();
    }
  }
}
