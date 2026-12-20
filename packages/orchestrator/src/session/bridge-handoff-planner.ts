import {
  buildDeltaCatchupHandoff,
  buildFullProjectionHandoff,
  buildPersistedHandoffSummary
} from '@fugue/client-core';
import type {
  AcpBridgeSessionDispatchHint,
  AcpBridgeSessionStateUpdate,
  BridgeDispatchParams
} from '@fugue/bridges';
import {
  normalizeExecutionPermissionMode,
  type AgentEngineType,
  type AnchoredStateCard,
  type CrossEngineContextHandoff,
  type CrossEngineHandoffMode,
  type EngineHandleTransportKind,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type PersistedHandoffSummary
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { SessionBridgeRegistry } from './bridge-registry.js';
import type { BridgeTerminalStatus } from './bridge-transcript.js';
import { resolveBridgeDispatchModel } from './model-helpers.js';
import type {
  BridgedAgentEngineType,
  ExtendedBridgeDispatchParams,
  RunContext,
  SessionBridge
} from './types.js';

export const BRIDGE_PLAN_MODE_PREFIX = [
  '[Execution Mode: PLAN (Read-Only)]',
  'You are strictly in read-only Plan mode. Do NOT edit, create, or delete files, and do NOT execute mutating shell commands.',
  'Inspect relevant context read-only, present a clear step-by-step plan, and wait for the user to confirm switching to Build mode before applying changes.'
].join('\n');

const REMOTE_CLOUD_SYNC_RUN_PREFIX = 'cloud_sync_';

export interface ObservedAcpTurnState {
  transportKind?: EngineHandleTransportKind;
  acpSessionId?: string | null;
  cwd?: string;
  currentModelId?: string;
  currentModeId?: string;
  availableModels?: AcpBridgeSessionStateUpdate['availableModels'];
  configOptions?: AcpBridgeSessionStateUpdate['configOptions'];
  capabilities?: AcpBridgeSessionStateUpdate['capabilities'];
  effectiveHandoffMode?: CrossEngineHandoffMode;
  effectiveHandoff?: CrossEngineContextHandoff;
  warm?: boolean;
}

export interface PlannedBridgeDispatch {
  readonly dispatchParams: ExtendedBridgeDispatchParams;
  readonly observedState: ObservedAcpTurnState;
  readonly fromModelId?: string;
  readonly latestRemoteCloudSeq: number;
  readonly plannedHandoffMode: CrossEngineHandoffMode;
  readonly plannedHandoff?: CrossEngineContextHandoff;
  readonly priorHandleSyncTurn: number;
}

function findLatestRemoteCloudEventSeq(
  orchestrator: LocalWorkspaceOrchestrator,
  projectId: string,
  agentId: string
): number {
  if (projectId !== GENERAL_WORKSPACE_PROJECT_ID) return 0;
  let maxSeq = 0;
  for (const env of orchestrator.store.listAgentEvents(projectId, agentId, { excludeDeltas: true })) {
    if (env.runId.startsWith(REMOTE_CLOUD_SYNC_RUN_PREFIX) && env.seq > maxSeq) maxSeq = env.seq;
  }
  return maxSeq;
}

function extractDesiredConfigOptions(
  configOptions: readonly { id: string; category?: string; currentValue: string }[] | undefined,
  explicitTurnEffortOverride: boolean
): Record<string, string> | undefined {
  if (!configOptions || configOptions.length === 0) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const opt of configOptions) {
    if (
      explicitTurnEffortOverride &&
      (opt.category === 'thought_level' || /thought|reason|effort/i.test(opt.id))
    ) {
      continue;
    }
    const id = opt.id.trim();
    const val = opt.currentValue.trim();
    if (id && val) {
      out[id] = val;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function applyObservedUpdate(
  observed: ObservedAcpTurnState,
  update: AcpBridgeSessionStateUpdate
): void {
  if (update.transportKind !== undefined) observed.transportKind = update.transportKind;
  if (update.acpSessionId !== undefined) observed.acpSessionId = update.acpSessionId;
  if (update.cwd !== undefined) observed.cwd = update.cwd;
  if (update.currentModelId !== undefined) observed.currentModelId = update.currentModelId;
  if (update.currentModeId !== undefined) observed.currentModeId = update.currentModeId;
  if (update.availableModels !== undefined) observed.availableModels = update.availableModels;
  if (update.configOptions !== undefined) observed.configOptions = update.configOptions;
  if (update.capabilities !== undefined) observed.capabilities = update.capabilities;
  if (update.effectiveHandoffMode !== undefined) {
    observed.effectiveHandoffMode = update.effectiveHandoffMode;
    if (update.effectiveHandoffMode === 'reuse_warm' && update.effectiveHandoff === undefined) {
      observed.effectiveHandoff = undefined;
    }
  }
  if (update.effectiveHandoff !== undefined) observed.effectiveHandoff = update.effectiveHandoff;
  if (update.warm !== undefined) observed.warm = update.warm;
}

export async function planBridgeHandoffAndSessionHint(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  bridges: SessionBridgeRegistry;
  bridge: SessionBridge;
  engineType: BridgedAgentEngineType;
  context: RunContext;
  scope: { projectId: string; agentId: string; runId: string; groupId?: string };
  effectiveReasoningEffort?: ExtendedBridgeDispatchParams['reasoningEffort'];
  getPermissionPolicy?: () => ExecutionPermissionPolicy;
  getGeneralPreferences?: () => GeneralUserPreferences;
  loadStateCard: (projectId: string, agentId: string) => Promise<AnchoredStateCard | undefined>;
  approvalHandler: BridgeDispatchParams['approvalHandler'];
}): Promise<PlannedBridgeDispatch> {
  const {
    orchestrator, bridges, bridge, engineType, context, scope,
    effectiveReasoningEffort, getPermissionPolicy, getGeneralPreferences, loadStateCard, approvalHandler
  } = params;
  const { project, agent, session, controller, effectiveWorkspaceRoot, priorCanonicalMessages } = context;

  const configuredBridgeModel = bridge.getConfiguredModel?.() ?? bridges.getMetadata(engineType)?.model;
  const dispatchModel = resolveBridgeDispatchModel(engineType, agent.modelId, configuredBridgeModel);
  const resolvedBridgePermMode =
    normalizeExecutionPermissionMode(context.params.permissionMode) ??
    normalizeExecutionPermissionMode(agent.permissionMode) ??
    getPermissionPolicy?.().mode;

  const isAcpEngine = engineType.startsWith('acp:');
  const handle = orchestrator.store.getEngineHandle(agent.agentId, engineType);
  const latestPriorTurn = priorCanonicalMessages.reduce((m, msg) => Math.max(m, msg.turnIndex), 0);
  const lastPriorAssistant = [...priorCanonicalMessages].reverse().find((m) => m.role === 'assistant');
  const fromEngine: AgentEngineType | undefined =
    session.lastEngineType ??
    (lastPriorAssistant?.originEngineType === 'direct' ? 'native' : lastPriorAssistant?.originEngineType);
  const fromModelId = lastPriorAssistant?.originModelId;

  const shareCrossEngineMemory = getGeneralPreferences?.().shareCrossEngineMemory ?? true;
  const latestRemoteCloudSeq = findLatestRemoteCloudEventSeq(orchestrator, project.projectId, agent.agentId);
  const hasUninjectedCloudDelta = handle !== undefined && latestRemoteCloudSeq > handle.lastInjectedCloudSeq;

  let cachedFullProjection: Promise<CrossEngineContextHandoff | undefined> | undefined;
  const buildFullProjectionFallback: (() => Promise<CrossEngineContextHandoff | undefined>) | undefined =
    shareCrossEngineMemory && priorCanonicalMessages.length > 0
      ? () => {
          if (!cachedFullProjection) {
            cachedFullProjection = (async () => {
              const stateCard = await loadStateCard(project.projectId, agent.agentId).catch(() => undefined);
              const built = buildFullProjectionHandoff({
                messages: priorCanonicalMessages,
                targetEngine: engineType,
                ...(fromEngine !== undefined ? { fromEngine } : {}),
                ...(stateCard !== undefined ? { stateCard } : {}),
                workspaceRoot: effectiveWorkspaceRoot
              });
              return built.summaryMarkdown.length > 0 ? built : undefined;
            })();
          }
          return cachedFullProjection;
        }
      : undefined;

  let plannedHandoffMode: CrossEngineHandoffMode = 'full_projection';
  let contextHandoff: CrossEngineContextHandoff | undefined;

  if (isAcpEngine) {
    const isWarm = bridge.hasWarmSession?.(agent.agentId, effectiveWorkspaceRoot) === true;
    const handleMatchesWorkspace =
      handle !== undefined &&
      handle.cwd === effectiveWorkspaceRoot &&
      handle.transportKind === 'acp' &&
      Boolean(handle.acpSessionId);
    const canReuseOrLoad = isWarm || handle?.capabilities?.loadSession === true;

    if (
      handleMatchesWorkspace &&
      !hasUninjectedCloudDelta &&
      handle.lastSyncedTurn === latestPriorTurn &&
      (isWarm || (handle.lastSyncedTurn > 0 && handle.capabilities?.loadSession === true))
    ) {
      plannedHandoffMode = 'reuse_warm';
    } else if (
      shareCrossEngineMemory &&
      priorCanonicalMessages.length > 0 &&
      handleMatchesWorkspace &&
      handle.lastSyncedTurn > 0 &&
      (handle.lastSyncedTurn < latestPriorTurn || hasUninjectedCloudDelta) &&
      canReuseOrLoad
    ) {
      const stateCard = await loadStateCard(project.projectId, agent.agentId).catch(() => undefined);
      const builtDelta = buildDeltaCatchupHandoff({
        messages: priorCanonicalMessages,
        targetEngine: engineType,
        lastSyncedTurn: handle.lastSyncedTurn,
        ...(fromEngine !== undefined ? { fromEngine } : {}),
        ...(stateCard !== undefined ? { stateCard } : {}),
        workspaceRoot: effectiveWorkspaceRoot
      });
      if (builtDelta.summaryMarkdown.length > 0) {
        plannedHandoffMode = 'delta_catchup';
        contextHandoff = builtDelta;
      } else {
        plannedHandoffMode = 'full_projection';
        contextHandoff = await buildFullProjectionFallback?.();
      }
    } else {
      plannedHandoffMode = 'full_projection';
      contextHandoff = await buildFullProjectionFallback?.();
    }
  } else if (
    shareCrossEngineMemory &&
    priorCanonicalMessages.length > 0 &&
    (engineType === 'bridge:codex' ||
      session.lastEngineType !== engineType ||
      bridge.capabilities?.supportsSessionHistory !== true)
  ) {
    plannedHandoffMode = 'full_projection';
    contextHandoff = await buildFullProjectionFallback?.();
  }

  const observedState: ObservedAcpTurnState = {
    effectiveHandoffMode: plannedHandoffMode,
    ...(contextHandoff !== undefined ? { effectiveHandoff: contextHandoff } : {})
  };
  const explicitTurnEffortOverride =
    context.params.reasoningEffort !== undefined && context.params.reasoningEffort !== 'default';
  const desiredConfigOptions = isAcpEngine
    ? extractDesiredConfigOptions(handle?.configOptions, explicitTurnEffortOverride)
    : undefined;

  const acpSession: AcpBridgeSessionDispatchHint | undefined = isAcpEngine
    ? {
        ...(handle?.acpSessionId !== undefined ? { persistedSessionId: handle.acpSessionId } : {}),
        ...(handle?.transportKind !== undefined ? { transportKind: handle.transportKind } : {}),
        preferredHandoffMode: plannedHandoffMode,
        ...(handle?.capabilities !== undefined ? { capabilities: handle.capabilities } : {}),
        ...(desiredConfigOptions !== undefined ? { desiredConfigOptions } : {}),
        planModeFallbackPrefix: BRIDGE_PLAN_MODE_PREFIX,
        ...(buildFullProjectionFallback !== undefined ? { buildFullProjectionFallback } : {}),
        onSessionStateChanged: (update) => {
          applyObservedUpdate(observedState, update);
          const prevLive = session.liveAcpMetaByEngine.get(engineType) ?? {};
          session.liveAcpMetaByEngine.set(engineType, {
            ...prevLive,
            ...(observedState.availableModels !== undefined ? { availableModels: observedState.availableModels } : {}),
            ...(observedState.effectiveHandoffMode !== undefined ? { lastHandoffMode: observedState.effectiveHandoffMode } : {})
          });
        }
      }
    : undefined;

  const dispatchPromptText =
    !isAcpEngine && context.executionMode === 'plan'
      ? `${BRIDGE_PLAN_MODE_PREFIX}\n\n${context.params.prompt}`
      : context.params.prompt;

  return {
    dispatchParams: {
      ...scope,
      initialSeq: orchestrator.getLatestEventSeq(project.projectId),
      workspaceRoot: effectiveWorkspaceRoot,
      prompt: dispatchPromptText,
      signal: controller.signal,
      ...(dispatchModel !== undefined ? { model: dispatchModel } : {}),
      ...(effectiveReasoningEffort !== undefined ? { reasoningEffort: effectiveReasoningEffort } : {}),
      ...(resolvedBridgePermMode !== undefined ? { permissionMode: resolvedBridgePermMode } : {}),
      ...(context.executionMode !== undefined ? { executionMode: context.executionMode } : {}),
      approvalHandler,
      ...(contextHandoff !== undefined ? { contextHandoff } : {}),
      ...(acpSession !== undefined ? { acpSession } : {})
    },
    observedState,
    ...(fromModelId !== undefined ? { fromModelId } : {}),
    latestRemoteCloudSeq,
    plannedHandoffMode,
    ...(contextHandoff !== undefined ? { plannedHandoff: contextHandoff } : {}),
    priorHandleSyncTurn: handle?.lastSyncedTurn ?? 0
  };
}

export function resolveBridgeHandoffSummary(
  planned: PlannedBridgeDispatch
): PersistedHandoffSummary | undefined {
  const effectiveMode = planned.observedState.effectiveHandoffMode ?? planned.plannedHandoffMode;
  if (effectiveMode === 'reuse_warm') return undefined;
  const effectiveHandoff = planned.observedState.effectiveHandoff ?? planned.plannedHandoff;
  return effectiveHandoff ? buildPersistedHandoffSummary(effectiveHandoff, planned.fromModelId) : undefined;
}

export function persistBridgeTurnHandleState(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  context: RunContext;
  engineType: BridgedAgentEngineType;
  baseTurn: number;
  planned: PlannedBridgeDispatch;
  terminalStatus: BridgeTerminalStatus;
  transcriptPersisted: boolean;
  nowFn: () => number;
}): void {
  const { orchestrator, context, engineType, baseTurn, planned, terminalStatus, transcriptPersisted, nowFn } = params;
  const { agent, session, effectiveWorkspaceRoot } = context;
  const observed = planned.observedState;
  const effectiveTransportKind: EngineHandleTransportKind =
    observed.transportKind ??
    (engineType.startsWith('acp:') ? 'acp' : engineType === 'bridge:codex' ? 'codex_exec_fallback' : 'legacy_bridge');
  const effectiveHandoffMode = observed.effectiveHandoffMode ?? planned.plannedHandoffMode;

  const prevLive = session.liveAcpMetaByEngine.get(engineType) ?? {};
  session.liveAcpMetaByEngine.set(engineType, {
    ...prevLive,
    ...(observed.availableModels !== undefined ? { availableModels: observed.availableModels } : {}),
    lastHandoffMode: effectiveHandoffMode
  });

  const existing = orchestrator.store.getEngineHandle(agent.agentId, engineType);
  const resolvedSessionId =
    effectiveTransportKind !== 'acp'
      ? null
      : observed.acpSessionId !== undefined
        ? observed.acpSessionId
        : undefined;
  const shouldAdvanceSync =
    (terminalStatus === 'completed' ||
      (terminalStatus === 'aborted' && observed.warm === true)) &&
    transcriptPersisted;

  try {
    orchestrator.store.upsertEngineHandle({
      agentId: agent.agentId,
      engineType,
      transportKind: effectiveTransportKind,
      ...(resolvedSessionId !== undefined ? { acpSessionId: resolvedSessionId } : {}),
      cwd: observed.cwd ?? effectiveWorkspaceRoot,
      ...(shouldAdvanceSync ? { lastSyncedTurn: baseTurn } : {}),
      ...(shouldAdvanceSync
        ? { lastInjectedCloudSeq: Math.max(existing?.lastInjectedCloudSeq ?? 0, planned.latestRemoteCloudSeq) }
        : {}),
      ...(observed.currentModelId !== undefined ? { currentModelId: observed.currentModelId } : {}),
      ...(observed.currentModeId !== undefined ? { currentModeId: observed.currentModeId } : {}),
      ...(observed.configOptions !== undefined ? { configOptions: observed.configOptions } : {}),
      ...(observed.capabilities !== undefined ? { capabilities: observed.capabilities } : {}),
      updatedAt: nowFn()
    });
  } catch {
    // Best-effort persistence if agent was concurrently deleted.
  }
}
