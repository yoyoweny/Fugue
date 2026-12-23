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
  readCodexLocalModelCatalog,
  resolveCodexBinaryPath,
  type ProcessGroupKiller,
  type SpawnLike
} from '../codex/index.js';
import type {
  AcpBridgeDiscoveredMetadata,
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
  DEFAULT_ACP_TIMEOUT_MS
} from './jsonrpc-transport.js';
import {
  ACP_BRIDGE_CAPABILITIES,
  getAcpPresetSpec,
  type AcpLauncherCommand
} from './presets-registry.js';
import { AcpProcessPool, DEFAULT_ACP_CANCEL_GRACE_MS } from './process-pool.js';
import { probeAcpSessionMetadata } from './metadata-probe.js';
import { streamAcpInitializedSession } from './session-adapter.js';
import { acquireOrSpawnPooledAcpEntry, streamCodexExecFallback } from './session-launcher.js';

export interface AcpBridgeOptions {
  /** Target engineType (e.g. `'acp:claude-code'`, `'acp:codex'`, `'acp:gemini'`, `'acp:dsh'`, `'acp:opencode'`, `'acp:custom:my-agent'`). */
  engineType: ExternalBridgeEngineType;
  presetId?: AcpPresetId | 'custom';
  /** Explicit executable override (defaults to preset command). */
  command?: string;
  /** Optional prefix arguments prepended before both runtime `args` and `--version` probes (e.g. `[jsEntry]`). */
  commandPrefixArgs?: readonly string[];
  /** Opt-in flag preserving `ELECTRON_RUN_AS_NODE=1` when `command` is the Electron/Node host binary. */
  preserveElectronRunAsNode?: boolean;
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
  /** Optional shared daemon-wide bounded persistent ACP process pool (defaults to private pool). */
  processPool?: AcpProcessPool;
  /** Graceful `session/cancel` convergence wait window in ms (default: 2,000ms). */
  cancelGraceMs?: number;
  /** Optional persisted models/configOptions restored on startup without cold-probing CLIs. */
  initialDiscoveredMetadata?: AcpBridgeDiscoveredMetadata;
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
  private readonly commandPrefixArgs: readonly string[];
  private readonly preserveElectronRunAsNode: boolean;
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
  private readonly processPool: AcpProcessPool;
  private readonly ownsProcessPool: boolean;
  private readonly cancelGraceMs: number;

  private quotaExhausted = false;
  private lastFailureReason: BridgeFailureReason | undefined;
  private discoveredMetadata: AcpBridgeDiscoveredMetadata | undefined;

  constructor(options: AcpBridgeOptions) {
    this.engineType = options.engineType;
    const preset = getAcpPresetSpec(options.presetId ?? options.engineType);
    this.presetId = options.presetId ?? preset?.presetId ?? 'custom';
    this.command = options.command?.trim() || preset?.command || '';
    this.commandPrefixArgs = options.commandPrefixArgs ? [...options.commandPrefixArgs] : [];
    this.preserveElectronRunAsNode = options.preserveElectronRunAsNode === true;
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
    this.ownsProcessPool = options.processPool === undefined;
    this.cancelGraceMs = options.cancelGraceMs ?? options.processPool?.cancelGraceMs ?? DEFAULT_ACP_CANCEL_GRACE_MS;
    this.processPool =
      options.processPool ??
      new AcpProcessPool({ cancelGraceMs: this.cancelGraceMs });
    if (options.initialDiscoveredMetadata !== undefined) {
      this.discoveredMetadata = { ...options.initialDiscoveredMetadata };
    }
  }

  hasWarmSession(agentId: string, cwd?: string): boolean { return this.processPool.hasWarm(agentId, this.engineType, cwd); }
  async evictSession(agentId: string): Promise<void> { await this.processPool.evict(agentId, this.engineType); }

  getDiscoveredMetadata(): AcpBridgeDiscoveredMetadata | undefined {
    if (this.discoveredMetadata?.models && this.discoveredMetadata.models.length > 0) {
      return this.discoveredMetadata;
    }
    if (this.presetId === 'codex') {
      const catalog = readCodexLocalModelCatalog({ env: this.buildChildEnv() });
      if (catalog.models.length > 0 || catalog.defaultModel !== undefined) {
        this.discoveredMetadata = {
          ...(this.discoveredMetadata ?? {}),
          ...(catalog.models.length > 0 ? { models: catalog.models } : {}),
          ...(catalog.defaultModel !== undefined ? { defaultModel: catalog.defaultModel } : {})
        };
        return this.discoveredMetadata;
      }
    }
    return this.discoveredMetadata;
  }

  async probeMetadata(options?: { cwd?: string; timeoutMs?: number }): Promise<AcpBridgeDiscoveredMetadata | undefined> {
    if (this.presetId === 'codex') {
      const local = this.getDiscoveredMetadata();
      if (local?.models && local.models.length > 0) return local;
    }
    const probed = await probeAcpSessionMetadata({
      launchers: this.resolveLaunchers(),
      env: this.buildChildEnv(),
      ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      spawnImpl: this.spawnImpl,
      killProcessGroupImpl: this.killProcessGroupImpl
    });
    if (probed) {
      this.discoveredMetadata = { ...(this.discoveredMetadata ?? {}), ...probed };
    }
    return this.getDiscoveredMetadata();
  }

  async dispose(): Promise<void> { if (this.ownsProcessPool) await this.processPool.dispose(); }
  isQuotaExhausted(): boolean { return this.quotaExhausted; }
  getLastFailureReason(): BridgeFailureReason | undefined { return this.lastFailureReason; }
  resetQuotaStatus(): void { this.quotaExhausted = false; this.lastFailureReason = undefined; }

  private buildChildEnv(): NodeJS.ProcessEnv {
    const merged: NodeJS.ProcessEnv = { ...sanitizeBridgeChildEnv(process.env), ...CODEX_NON_INTERACTIVE_ENV };
    if (this.extraEnv !== undefined) {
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
    }
    if (this.preserveElectronRunAsNode) {
      merged.ELECTRON_RUN_AS_NODE = '1';
    }
    return merged;
  }

  private resolveLaunchers(): AcpLauncherCommand[] {
    const list: AcpLauncherCommand[] = [];
    if (this.command.length > 0) {
      let effectiveCmd = this.presetId === 'codex' && this.command === 'codex' ? resolveCodexBinaryPath() : this.command;
      if (!this.hasCustomSpawnImpl) effectiveCmd = discoverAcpBinary(effectiveCmd, { env: this.buildChildEnv() }) ?? effectiveCmd;
      list.push({
        command: effectiveCmd,
        ...(this.commandPrefixArgs.length > 0 ? { commandPrefixArgs: this.commandPrefixArgs } : {}),
        args: this.args,
        ...(this.preserveElectronRunAsNode ? { preserveElectronRunAsNode: true } : {})
      });
    }
    for (const fb of this.fallbackLaunchers) {
      const trimmed = fb.command.trim();
      if (trimmed.length > 0) {
        const resolvedFb = this.hasCustomSpawnImpl ? trimmed : (discoverAcpBinary(trimmed, { env: this.buildChildEnv() }) ?? trimmed);
        list.push({
          command: resolvedFb,
          ...(fb.commandPrefixArgs && fb.commandPrefixArgs.length > 0
            ? { commandPrefixArgs: fb.commandPrefixArgs }
            : {}),
          args: fb.args,
          ...(fb.preserveElectronRunAsNode ? { preserveElectronRunAsNode: true } : {})
        });
      }
    }
    return list;
  }

  private createCodexFallbackBridge(): ExternalRuntimeBridge {
    return this.codexFallbackBridge ?? new CodexBridge({
      ...(this.command && this.command !== 'codex' ? { binaryPath: this.command } : {}),
      ...(this.commandPrefixArgs.length > 0 ? { commandPrefixArgs: this.commandPrefixArgs } : {}),
      ...(this.preserveElectronRunAsNode ? { preserveElectronRunAsNode: true } : {}),
      ...(this.defaultModel !== undefined ? { model: this.defaultModel } : {}),
      ...(this.extraEnv !== undefined ? { env: this.extraEnv } : {}),
      timeoutMs: this.timeoutMs,
      spawnImpl: this.spawnImpl,
      killProcessGroupImpl: this.killProcessGroupImpl
    });
  }

  async isAvailable(): Promise<boolean> {
    if (this.availabilityCheck !== undefined) {
      try { return await this.availabilityCheck(); } catch { return false; }
    }
    const baseEnv = this.buildChildEnv();
    for (const launcher of this.resolveLaunchers()) {
      const probeEnv = launcher.preserveElectronRunAsNode
        ? { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' }
        : baseEnv;
      const ok = await probeAcpBinaryVersion({
        command: launcher.command,
        ...(launcher.commandPrefixArgs && launcher.commandPrefixArgs.length > 0
          ? { commandPrefixArgs: launcher.commandPrefixArgs }
          : {}),
        env: probeEnv,
        timeoutMs: this.availabilityTimeoutMs,
        spawnImpl: this.spawnImpl,
        killProcessGroupImpl: this.killProcessGroupImpl
      });
      if (ok) return true;
    }
    return this.fallbackToCodexExec ? this.createCodexFallbackBridge().isAvailable() : false;
  }

  private classifyAndTrackFailure(primaryDetail: string, stderrDetail?: string): { reason: BridgeFailureReason; formattedError: string } {
    const combined = stderrDetail?.trim() ? `${primaryDetail}\n${stderrDetail.trim()}` : primaryDetail;
    const reason = classifyBridgeFailureReason(combined);
    this.lastFailureReason = reason;
    if (reason === 'quota_exhausted') this.quotaExhausted = true;
    return { reason, formattedError: formatBridgeErrorWithFallbackTag(primaryDetail, reason) };
  }

  async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
    const sequencer = new BridgeEventSequencer(params);
    const totalUsage = createEmptyUsage();
    const effectiveModelId = params.model?.trim() || this.defaultModel || this.engineType;

    const emitImmediate = (status: 'aborted' | 'failed', error?: string): EventEnvelope[] => [
      sequencer.next({ type: 'run.started', modelId: effectiveModelId, workspaceRoot: params.workspaceRoot }),
      sequencer.next({
        type: 'run.finished',
        status,
        totalUsage: { ...totalUsage },
        ...(error !== undefined ? { error } : {})
      })
    ];

    if (params.signal?.aborted) {
      yield* emitImmediate('aborted');
      return;
    }

    if (this.quotaExhausted) {
      yield* emitImmediate(
        'failed',
        formatBridgeErrorWithFallbackTag(
          `${this.engineType} quota is currently marked exhausted; call resetQuotaStatus() before retrying.`,
          'quota_exhausted'
        )
      );
      return;
    }

    const launchers = this.resolveLaunchers();
    if (launchers.length === 0) {
      const { formattedError } = this.classifyAndTrackFailure(
        `ACP agent "${this.engineType}" has no executable command configured.`
      );
      yield* emitImmediate('failed', formattedError);
      return;
    }

    const acquired = await acquireOrSpawnPooledAcpEntry({
      engineType: this.engineType,
      launchers,
      params,
      env: this.buildChildEnv(),
      ...(this.extraEnv !== undefined ? { extraEnv: this.extraEnv } : {}),
      initializeTimeoutMs: this.initializeTimeoutMs,
      fallbackToCodexExec: this.fallbackToCodexExec,
      processPool: this.processPool,
      spawnImpl: this.spawnImpl,
      killProcessGroupImpl: this.killProcessGroupImpl
    });

    if (acquired.kind === 'aborted') {
      yield* emitImmediate('aborted');
      return;
    }

    if (acquired.kind === 'codex_exec_fallback') {
      yield* streamCodexExecFallback(this.createCodexFallbackBridge(), params);
      return;
    }

    if (acquired.kind === 'failed') {
      const { formattedError } = this.classifyAndTrackFailure(
        acquired.error || `Failed to initialize ACP agent "${this.engineType}".`
      );
      yield* emitImmediate('failed', formattedError);
      return;
    }

    yield sequencer.next({
      type: 'run.started',
      modelId: effectiveModelId,
      workspaceRoot: params.workspaceRoot
    });

    const effectiveApprovalHandler = params.approvalHandler ?? this.defaultApprovalHandler;
    for await (const env of streamAcpInitializedSession({
      engineType: this.engineType,
      pool: this.processPool,
      entry: acquired.entry,
      isWarmReuse: acquired.isWarmReuse,
      params,
      sequencer,
      totalUsage,
      timeoutMs: this.timeoutMs,
      initializeTimeoutMs: this.initializeTimeoutMs,
      cancelGraceMs: this.cancelGraceMs,
      ...(effectiveApprovalHandler !== undefined
        ? { approvalHandler: effectiveApprovalHandler }
        : {}),
      classifyAndTrackFailure: (detail, stderr) => this.classifyAndTrackFailure(detail, stderr),
      onRunCompleted: () => {
        this.quotaExhausted = false;
      },
      onDiscoveredMetadata: (meta) => {
        this.discoveredMetadata = {
          ...(this.discoveredMetadata ?? {}),
          ...meta
        };
      }
    })) {
      yield env;
    }
  }
}
