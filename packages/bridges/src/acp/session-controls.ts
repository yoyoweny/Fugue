import type {
  AcpSessionConfigOption, AcpSessionLoadResult, AcpSessionModelInfo, AcpSessionNewResult,
  CrossEngineContextHandoff, CrossEngineHandoffMode, ExecutionMode, ReasoningEffortLevel
} from '@fugue/protocol';
import { isRecord } from '../bridge-utils.js';
import type { AcpBridgeDiscoveredMetadata, BridgeDispatchParams } from '../types.js';
import type { PooledAcpProcessEntry } from './process-pool.js';

export interface ExtractedAcpSessionMeta {
  currentModelId?: string;
  availableModels?: AcpSessionModelInfo[];
  currentModeId?: string;
  availableModes?: Array<{ id: string; name: string; description?: string }>;
  configOptions?: AcpSessionConfigOption[];
}

export function extractAcpSessionMetadata(
  result: AcpSessionNewResult | AcpSessionLoadResult | undefined
): ExtractedAcpSessionMeta {
  if (!result || !isRecord(result)) {
    return {};
  }
  const meta: ExtractedAcpSessionMeta = {};
  if (isRecord(result.models)) {
    if (typeof result.models.currentModelId === 'string' && result.models.currentModelId.trim()) {
      meta.currentModelId = result.models.currentModelId.trim();
    }
    if (Array.isArray(result.models.availableModels)) {
      const models = result.models.availableModels.filter(
        (m): m is AcpSessionModelInfo => isRecord(m) && typeof m.modelId === 'string' && m.modelId.trim().length > 0
      );
      if (models.length > 0) {
        meta.availableModels = models.map((m) => ({ ...m }));
      }
    }
  }
  if (isRecord(result.modes)) {
    if (typeof result.modes.currentModeId === 'string' && result.modes.currentModeId.trim()) {
      meta.currentModeId = result.modes.currentModeId.trim();
    }
    if (Array.isArray(result.modes.availableModes)) {
      const modes = result.modes.availableModes.filter(
        (m): m is { id: string; name: string; description?: string } =>
          isRecord(m) && typeof m.id === 'string' && typeof m.name === 'string'
      );
      if (modes.length > 0) {
        meta.availableModes = modes.map((m) => ({ ...m }));
      }
    }
  }
  if (Array.isArray(result.configOptions)) {
    const opts = result.configOptions.filter(
      (opt): opt is AcpSessionConfigOption =>
        isRecord(opt) &&
        typeof opt.id === 'string' &&
        typeof opt.name === 'string' &&
        typeof opt.currentValue === 'string' &&
        Array.isArray(opt.options)
    );
    if (opts.length > 0) {
      meta.configOptions = opts.map((opt) => ({
        ...opt,
        options: opt.options.map((choice) => ({ ...choice }))
      }));
    }
  }
  return meta;
}

export function applySessionMetaToEntry(
  entry: PooledAcpProcessEntry,
  meta: ExtractedAcpSessionMeta
): void {
  if (meta.currentModelId !== undefined) entry.currentModelId = meta.currentModelId;
  if (meta.availableModels !== undefined) entry.availableModels = meta.availableModels;
  if (meta.currentModeId !== undefined) entry.currentModeId = meta.currentModeId;
  if (meta.availableModes !== undefined) entry.availableModes = meta.availableModes;
  if (meta.configOptions !== undefined) entry.configOptions = meta.configOptions;
}

function matchAdvertisedModeId(
  availableModes: ReadonlyArray<{ id: string; name: string }> | undefined,
  executionMode: ExecutionMode
): string | undefined {
  if (!availableModes || availableModes.length === 0) {
    return undefined;
  }
  const patterns =
    executionMode === 'plan'
      ? [/^plan$/i, /plan/i, /architect/i, /read[_-]?only/i]
      : [/^build$/i, /^code$/i, /^default$/i, /build/i, /edit/i];
  for (const re of patterns) {
    const found = availableModes.find((m) => re.test(m.id) || re.test(m.name));
    if (found) return found.id;
  }
  return undefined;
}

function resolveThoughtLevelValue(
  option: AcpSessionConfigOption,
  effort: ReasoningEffortLevel
): string | undefined {
  if (effort === 'default') {
    return undefined;
  }
  const lower = effort.toLowerCase();
  const exact = option.options.find(
    (c) => c.value.toLowerCase() === lower || c.name.toLowerCase() === lower
  );
  if (exact) return exact.value;
  if (lower === 'xhigh') {
    const maxMatch = option.options.find((c) => /max|high|deep|ultra/i.test(c.value));
    if (maxMatch) return maxMatch.value;
  }
  return undefined;
}

export interface ApplyAcpDynamicControlsResult {
  planModeAppliedNatively: boolean;
  changed: boolean;
}

/**
 * Applies dynamic ACP session controls (`session/set_model`, `session/set_mode`,
 * `session/set_config_option`) on warm or loaded sessions whenever requested state differs
 * from the entry's current state. Unsupported methods fail soft without aborting the turn.
 */
export async function applyAcpDynamicControls(params: {
  entry: PooledAcpProcessEntry;
  sessionId: string;
  requestedModel?: string;
  executionMode?: ExecutionMode;
  reasoningEffort?: ReasoningEffortLevel;
  desiredConfigOptions?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  timeoutMs: number;
}): Promise<ApplyAcpDynamicControlsResult> {
  const { entry, sessionId, timeoutMs, signal } = params;
  const controlTimeoutMs = Math.min(timeoutMs, 3_000);
  let changed = false;
  let planModeAppliedNatively = false;

  if (signal?.aborted) {
    return { planModeAppliedNatively, changed };
  }

  // 1. Dynamic model switching (`session/set_model`) — only when server advertises selectable models
  const targetModel = params.requestedModel?.trim();
  if (targetModel && targetModel !== entry.currentModelId) {
    const allowedByAdvertised =
      entry.availableModels !== undefined &&
      entry.availableModels.length > 0 &&
      entry.availableModels.some((m) => m.modelId === targetModel);
    if (allowedByAdvertised) {
      try {
        await entry.transport.sendRequest(
          'session/set_model',
          { sessionId, modelId: targetModel },
          controlTimeoutMs
        );
        entry.currentModelId = targetModel;
        changed = true;
      } catch {
        // Older ACP CLIs without `session/set_model` continue cleanly with session default.
      }
    }
  }

  if (signal?.aborted) {
    return { planModeAppliedNatively, changed };
  }

  // 2. Dynamic mode switching (`session/set_mode`)
  if (params.executionMode) {
    const targetModeId = matchAdvertisedModeId(entry.availableModes, params.executionMode);
    if (targetModeId) {
      if (entry.currentModeId === targetModeId) {
        planModeAppliedNatively = params.executionMode === 'plan';
      } else {
        try {
          await entry.transport.sendRequest(
            'session/set_mode',
            { sessionId, modeId: targetModeId },
            controlTimeoutMs
          );
          entry.currentModeId = targetModeId;
          planModeAppliedNatively = params.executionMode === 'plan';
          changed = true;
        } catch {
          // Fall back to prompt prefix for plan mode when unsupported.
        }
      }
    }
  }

  if (signal?.aborted) {
    return { planModeAppliedNatively, changed };
  }

  // 3. Dynamic config options (`session/set_config_option`)
  const desiredPairs = new Map<string, string>();
  if (params.desiredConfigOptions) {
    for (const [configId, value] of Object.entries(params.desiredConfigOptions)) {
      const id = configId.trim();
      const val = value.trim();
      if (id && val) desiredPairs.set(id, val);
    }
  }
  if (params.reasoningEffort && entry.configOptions) {
    const thoughtOpt = entry.configOptions.find(
      (opt) => opt.category === 'thought_level' || /thought|reason|effort/i.test(opt.id)
    );
    if (thoughtOpt && !desiredPairs.has(thoughtOpt.id)) {
      const mappedVal = resolveThoughtLevelValue(thoughtOpt, params.reasoningEffort);
      if (mappedVal !== undefined) {
        desiredPairs.set(thoughtOpt.id, mappedVal);
      }
    }
  }

  for (const [configId, value] of desiredPairs.entries()) {
    if (signal?.aborted) break;
    const currentOpt = entry.configOptions?.find((opt) => opt.id === configId);
    if (currentOpt && currentOpt.currentValue === value) {
      continue;
    }
    try {
      const res = await entry.transport.sendRequest<
        { configOptions?: AcpSessionConfigOption[] } | undefined
      >('session/set_config_option', { sessionId, configId, value }, controlTimeoutMs);
      if (res && isRecord(res) && Array.isArray(res.configOptions)) {
        entry.configOptions = res.configOptions.map((opt) => ({
          ...opt,
          options: Array.isArray(opt.options) ? opt.options.map((c) => ({ ...c })) : []
        }));
      } else if (entry.configOptions) {
        entry.configOptions = entry.configOptions.map((opt) =>
          opt.id === configId ? { ...opt, currentValue: value } : opt
        );
      } else {
        entry.configOptions = [
          {
            id: configId,
            name: configId,
            currentValue: value,
            options: [{ value, name: value }]
          }
        ];
      }
      changed = true;
    } catch {
      // Unsupported config option or method fails soft without aborting the turn.
    }
  }

  return { planModeAppliedNatively, changed };
}

export function notifyAcpSessionSnapshot(
  entry: PooledAcpProcessEntry,
  params: BridgeDispatchParams,
  extra: {
    effectiveHandoffMode?: CrossEngineHandoffMode;
    effectiveHandoff?: CrossEngineContextHandoff;
    promptDispatched?: boolean;
    warm?: boolean;
    memoryMcpMounted?: boolean;
  },
  onDiscoveredMetadata?: (meta: AcpBridgeDiscoveredMetadata) => void
): void {
  onDiscoveredMetadata?.({
    ...(entry.availableModels !== undefined ? { models: entry.availableModels } : {}),
    ...(entry.configOptions !== undefined ? { configOptions: entry.configOptions } : {}),
    ...(entry.initializeResult.agentCapabilities !== undefined
      ? { capabilities: entry.initializeResult.agentCapabilities }
      : {})
  });
  const mountedFlag = extra.memoryMcpMounted ?? entry.memoryMcpMounted;
  params.acpSession?.onSessionStateChanged?.({
    transportKind: 'acp',
    ...(entry.sessionId !== undefined ? { acpSessionId: entry.sessionId } : {}),
    cwd: entry.cwd,
    ...(entry.currentModelId !== undefined ? { currentModelId: entry.currentModelId } : {}),
    ...(entry.currentModeId !== undefined ? { currentModeId: entry.currentModeId } : {}),
    ...(entry.availableModels !== undefined ? { availableModels: entry.availableModels } : {}),
    ...(entry.configOptions !== undefined ? { configOptions: entry.configOptions } : {}),
    ...(entry.initializeResult.agentCapabilities !== undefined ? { capabilities: entry.initializeResult.agentCapabilities } : {}),
    ...(extra.effectiveHandoffMode !== undefined ? { effectiveHandoffMode: extra.effectiveHandoffMode } : {}),
    ...(extra.effectiveHandoff !== undefined ? { effectiveHandoff: extra.effectiveHandoff } : {}),
    ...(extra.promptDispatched !== undefined ? { promptDispatched: extra.promptDispatched } : {}),
    ...(extra.warm !== undefined ? { warm: extra.warm } : {}),
    ...(mountedFlag !== undefined ? { memoryMcpMounted: mountedFlag } : {})
  });
}

export async function resolveOrCreateAcpSession(params: {
  entry: PooledAcpProcessEntry;
  isWarmReuse: boolean;
  dispatchParams: BridgeDispatchParams;
  initializeTimeoutMs: number;
}): Promise<{
  sessionId: string;
  effectiveHandoffMode: CrossEngineHandoffMode;
  effectiveHandoff?: CrossEngineContextHandoff;
  memoryMcpMounted: boolean;
}> {
  const { entry, isWarmReuse, dispatchParams, initializeTimeoutMs } = params;
  const session = entry.transport;
  const hint = dispatchParams.acpSession;
  const plannedMode: CrossEngineHandoffMode =
    hint?.preferredHandoffMode ?? dispatchParams.contextHandoff?.handoffMode ?? 'full_projection';
  let effectiveHandoffMode: CrossEngineHandoffMode = plannedMode;
  let effectiveHandoff: CrossEngineContextHandoff | undefined =
    plannedMode === 'reuse_warm' ? undefined : dispatchParams.contextHandoff;

  const stripMemoryHint = (md: string): string =>
    md.replace(/\n\nFull session history, archived tool outputs[^\n]+/g, '');

  if (isWarmReuse && entry.sessionId && plannedMode !== 'full_projection') {
    const warmMounted = Boolean(entry.memoryMcpMounted);
    if (effectiveHandoff !== undefined && effectiveHandoff.memoryMcpMounted !== warmMounted) {
      effectiveHandoff = {
        ...effectiveHandoff,
        summaryMarkdown: warmMounted ? effectiveHandoff.summaryMarkdown : stripMemoryHint(effectiveHandoff.summaryMarkdown),
        memoryMcpMounted: warmMounted
      };
    }
    return {
      sessionId: entry.sessionId, effectiveHandoffMode,
      ...(effectiveHandoff !== undefined ? { effectiveHandoff } : {}),
      memoryMcpMounted: warmMounted
    };
  }

  const mcpServers = hint?.resolveMcpServers
    ? await hint.resolveMcpServers(entry.initializeResult.agentCapabilities)
    : [];
  const memoryMcpMounted = mcpServers.some((spec) => spec.name === 'fugue-session-memory');
  entry.memoryMcpMounted = memoryMcpMounted;
  if (effectiveHandoff !== undefined && effectiveHandoff.memoryMcpMounted !== memoryMcpMounted) {
    effectiveHandoff =
      plannedMode === 'full_projection' && hint?.buildFullProjectionFallback
        ? await hint.buildFullProjectionFallback(memoryMcpMounted)
        : {
            ...effectiveHandoff,
            summaryMarkdown: memoryMcpMounted ? effectiveHandoff.summaryMarkdown : stripMemoryHint(effectiveHandoff.summaryMarkdown),
            memoryMcpMounted
          };
  }

  const canTryLoad =
    (plannedMode === 'delta_catchup' || plannedMode === 'reuse_warm') &&
    typeof hint?.persistedSessionId === 'string' && hint.persistedSessionId.length > 0 &&
    entry.initializeResult.agentCapabilities?.loadSession === true;

  if (canTryLoad) {
    try {
      const loadRes = await session.sendRequest<AcpSessionLoadResult>(
        'session/load', { sessionId: hint!.persistedSessionId!, cwd: dispatchParams.workspaceRoot, mcpServers }, initializeTimeoutMs
      );
      if (memoryMcpMounted && session.isExited()) hint?.onMcpMountFailed?.();
      const sessionId = typeof loadRes?.sessionId === 'string' && loadRes.sessionId.length > 0 ? loadRes.sessionId : hint!.persistedSessionId!;
      entry.sessionId = sessionId;
      applySessionMetaToEntry(entry, extractAcpSessionMetadata(loadRes));
      return { sessionId, effectiveHandoffMode: plannedMode, ...(effectiveHandoff !== undefined ? { effectiveHandoff } : {}), memoryMcpMounted };
    } catch { /* Fall back seamlessly to `session/new` + `full_projection`. */ }
  }

  if (plannedMode !== 'full_projection') {
    effectiveHandoff = hint?.buildFullProjectionFallback ? await hint.buildFullProjectionFallback(memoryMcpMounted) : undefined;
    effectiveHandoffMode = 'full_projection';
  }

  try {
    const newSession = await session.sendRequest<AcpSessionNewResult>(
      'session/new', { cwd: dispatchParams.workspaceRoot, mcpServers }, initializeTimeoutMs
    );
    if (!newSession || typeof newSession.sessionId !== 'string' || newSession.sessionId.length === 0) {
      throw new Error('ACP session/new returned invalid sessionId.');
    }
    if (memoryMcpMounted && session.isExited()) hint?.onMcpMountFailed?.();
    entry.sessionId = newSession.sessionId;
    applySessionMetaToEntry(entry, extractAcpSessionMetadata(newSession));
    return { sessionId: newSession.sessionId, effectiveHandoffMode, ...(effectiveHandoff !== undefined ? { effectiveHandoff } : {}), memoryMcpMounted };
  } catch (err) {
    if (memoryMcpMounted) hint?.onMcpMountFailed?.();
    throw err;
  }
}
