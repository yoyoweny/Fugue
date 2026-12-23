import {
  buildDeltaCatchupHandoff, buildFullProjectionHandoff, buildPersistedHandoffSummary
} from '@fugue/client-core';
import type {
  AcpBridgeSessionDispatchHint, AcpBridgeSessionStateUpdate, BridgeDispatchParams
} from '@fugue/bridges';
import {
  normalizeExecutionPermissionMode, resolveEnginePeerCollabCapability, type AgentEngineType,
  type AnchoredStateCard, type CanonicalMessage, type CrossEngineContextHandoff,
  type CrossEngineHandoffMode, type EngineHandleTransportKind, type ExecutionPermissionPolicy,
  type GeneralUserPreferences, type PersistedHandoffSummary
} from '@fugue/protocol';
import { REMOTE_SYNC_EVENT_RUN_PREFIX } from '../cloud/types.js';
import { sanitizeHandoffFallback, type AcpMemoryMountPlan } from '../mcp-memory/index.js';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { CrossProjectPeerAccessRequest } from '../peer-tools.js';
import { formatAttachedFileContentBlock } from '../store.js';
import type { SessionBridgeRegistry } from './bridge-registry.js';
import type { BridgeTerminalStatus } from './bridge-transcript.js';
import { resolveBridgeDispatchModel } from './model-helpers.js';
import { buildPeerContextPrefixForBridge } from './peer-context-injection.js';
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
  promptDispatched?: boolean;
  warm?: boolean;
  memoryMcpMounted?: boolean;
}

export interface PlannedBridgeDispatch {
  readonly dispatchParams: ExtendedBridgeDispatchParams;
  readonly observedState: ObservedAcpTurnState;
  readonly fromModelId?: string;
  readonly fromEngine?: AgentEngineType;
  readonly targetEngine: BridgedAgentEngineType;
  readonly targetModelId?: string;
  readonly shareCrossEngineMemory: boolean;
  readonly latestRemoteCloudSeq: number;
  readonly plannedHandoffMode: CrossEngineHandoffMode;
  readonly plannedHandoff?: CrossEngineContextHandoff;
  readonly priorHandleSyncTurn: number;
}

function filterSameEngineProjectionMessages(
  messages: readonly CanonicalMessage[],
  targetEngine: BridgedAgentEngineType
): CanonicalMessage[] {
  const allowedTurns = new Set<number>();
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.originEngineType === targetEngine) {
      allowedTurns.add(msg.turnIndex);
    }
  }
  if (allowedTurns.size === 0) return [];
  return messages.filter(
    (msg) =>
      allowedTurns.has(msg.turnIndex) &&
      (msg.role === 'user' || msg.originEngineType === targetEngine)
  );
}

function extractDesiredConfigOptions(
  configOptions: readonly { id: string; category?: string; currentValue: string }[] | undefined,
  hasEffectiveEffortOverride: boolean
): Record<string, string> | undefined {
  if (!configOptions?.length) return undefined;
  const out: Record<string, string> = {};
  for (const opt of configOptions) {
    if (hasEffectiveEffortOverride && (opt.category === 'thought_level' || /thought|reason|effort/i.test(opt.id))) {
      continue;
    }
    const id = opt.id.trim();
    const val = opt.currentValue.trim();
    if (id && val) out[id] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function applyObservedUpdate(observed: ObservedAcpTurnState, update: AcpBridgeSessionStateUpdate): void {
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
    if (update.effectiveHandoffMode === 'reuse_warm' && update.effectiveHandoff === undefined) observed.effectiveHandoff = undefined;
  }
  if (update.effectiveHandoff !== undefined) observed.effectiveHandoff = update.effectiveHandoff;
  if (update.promptDispatched !== undefined) observed.promptDispatched = update.promptDispatched;
  if (update.warm !== undefined) observed.warm = update.warm;
  if (update.memoryMcpMounted !== undefined) observed.memoryMcpMounted = update.memoryMcpMounted;
}

export async function planBridgeHandoffAndSessionHint(params: {
  orchestrator: LocalWorkspaceOrchestrator; bridges: SessionBridgeRegistry; bridge: SessionBridge;
  engineType: BridgedAgentEngineType; context: RunContext;
  scope: { projectId: string; agentId: string; runId: string; groupId?: string };
  effectiveReasoningEffort?: ExtendedBridgeDispatchParams['reasoningEffort'];
  getPermissionPolicy?: () => ExecutionPermissionPolicy;
  getGeneralPreferences?: () => GeneralUserPreferences;
  loadStateCard: (projectId: string, agentId: string) => Promise<AnchoredStateCard | undefined>;
  approvalHandler: BridgeDispatchParams['approvalHandler'];
  planMemoryMcpMount?: (mountParams: {
    projectId: string; agentId: string; engineType: BridgedAgentEngineType;
    workspaceRoot: string; shareCrossEngineMemory: boolean;
  }) => Promise<AcpMemoryMountPlan>;
  sanitizeHandoffInputs?: (p: {
    projectId: string; agentId: string; engineType: BridgedAgentEngineType;
    workspaceRoot: string; messages: readonly CanonicalMessage[]; stateCard?: AnchoredStateCard;
  }) => Promise<{ messages: CanonicalMessage[]; stateCard?: AnchoredStateCard }>;
  getAgentMessages?: (agentId: string) => CanonicalMessage[];
  ensureCrossProjectPeerAccess?: (
    req: CrossProjectPeerAccessRequest
  ) => Promise<{ allowed: boolean; reason?: string }>;
}): Promise<PlannedBridgeDispatch> {
  const {
    orchestrator, bridges, bridge, engineType, context, scope,
    effectiveReasoningEffort, getPermissionPolicy, getGeneralPreferences,
    loadStateCard, approvalHandler, planMemoryMcpMount, sanitizeHandoffInputs,
    getAgentMessages, ensureCrossProjectPeerAccess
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
  const shareCrossEngineMemory = getGeneralPreferences?.().shareCrossEngineMemory ?? true;
  const projectionMessages = shareCrossEngineMemory
    ? priorCanonicalMessages
    : filterSameEngineProjectionMessages(priorCanonicalMessages, engineType);
  const latestPriorTurn = projectionMessages.reduce((m, msg) => Math.max(m, msg.turnIndex), 0);
  const lastPriorAssistant = [...projectionMessages].reverse().find((m) => m.role === 'assistant');
  const fromEngine: AgentEngineType | undefined = shareCrossEngineMemory
    ? (session.lastEngineType ??
      (lastPriorAssistant?.originEngineType === 'direct' ? 'native' : lastPriorAssistant?.originEngineType))
    : lastPriorAssistant
      ? engineType
      : undefined;
  const fromModelId = lastPriorAssistant?.originModelId;

  const memoryMount: AcpMemoryMountPlan =
    isAcpEngine && planMemoryMcpMount
      ? await planMemoryMcpMount({
          projectId: project.projectId, agentId: agent.agentId, engineType,
          workspaceRoot: effectiveWorkspaceRoot, shareCrossEngineMemory
        })
      : { canMount: false };
  const latestRemoteCloudSeq =
    project.projectId === GENERAL_WORKSPACE_PROJECT_ID
      ? orchestrator.store.getLatestAgentEventSeqByRunPrefix(project.projectId, agent.agentId, REMOTE_SYNC_EVENT_RUN_PREFIX)
      : 0;
  const hasUninjectedCloudDelta =
    shareCrossEngineMemory && handle !== undefined && latestRemoteCloudSeq > handle.lastInjectedCloudSeq;

  const sanitizeForTarget = (msgs: readonly CanonicalMessage[], card?: AnchoredStateCard) =>
    sanitizeHandoffInputs
      ? sanitizeHandoffInputs({
          projectId: project.projectId, agentId: agent.agentId, engineType,
          workspaceRoot: effectiveWorkspaceRoot, messages: msgs, ...(card !== undefined ? { stateCard: card } : {})
        })
      : Promise.resolve(sanitizeHandoffFallback({
          engineType, workspaceRoot: effectiveWorkspaceRoot, messages: msgs, ...(card !== undefined ? { stateCard: card } : {}),
          docClearances: session.observedDocClearance, lineageClearances: session.observedLineageClearance
        }));

  const canMountMemoryMcp = memoryMount.canMountMemory ?? memoryMount.canMount;
  let cachedFullProjection: { mounted: boolean; promise: Promise<CrossEngineContextHandoff | undefined> } | undefined;
  const buildFullProjectionFallback: ((memoryMcpMounted?: boolean) => Promise<CrossEngineContextHandoff | undefined>) | undefined =
    projectionMessages.length > 0
      ? (overrideMounted?: boolean) => {
          const mounted = overrideMounted ?? canMountMemoryMcp;
          if (cachedFullProjection && cachedFullProjection.mounted === mounted) return cachedFullProjection.promise;
          const promise = (async () => {
            const rawCard = shareCrossEngineMemory ? await loadStateCard(project.projectId, agent.agentId).catch(() => undefined) : undefined;
            const safe = await sanitizeForTarget(priorCanonicalMessages, rawCard);
            const safeMsgs = shareCrossEngineMemory ? safe.messages : filterSameEngineProjectionMessages(safe.messages, engineType);
            const built = buildFullProjectionHandoff({
              messages: safeMsgs, targetEngine: engineType,
              ...(shareCrossEngineMemory ? (fromEngine !== undefined ? { fromEngine } : {}) : { fromEngine: engineType }),
              ...(safe.stateCard !== undefined ? { stateCard: safe.stateCard } : {}),
              workspaceRoot: effectiveWorkspaceRoot, memoryMcpMounted: mounted
            });
            return built.summaryMarkdown.length > 0 ? built : undefined;
          })();
          cachedFullProjection = { mounted, promise };
          return promise;
        }
      : undefined;

  let plannedHandoffMode: CrossEngineHandoffMode = 'full_projection';
  let contextHandoff: CrossEngineContextHandoff | undefined;

  if (isAcpEngine) {
  const isWarm = bridge.hasWarmSession?.(agent.agentId, effectiveWorkspaceRoot) === true;
  const handleMatchesWorkspace =
    handle !== undefined && handle.cwd === effectiveWorkspaceRoot &&
    handle.transportKind === 'acp' && Boolean(handle.acpSessionId);
  const canReuseOrLoad = isWarm || handle?.capabilities?.loadSession === true;

    if (
      handleMatchesWorkspace && !hasUninjectedCloudDelta && handle.lastSyncedTurn === latestPriorTurn &&
      (isWarm || (shareCrossEngineMemory && handle.lastSyncedTurn > 0 && handle.capabilities?.loadSession === true))
    ) {
      plannedHandoffMode = 'reuse_warm';
    } else if (
      shareCrossEngineMemory && priorCanonicalMessages.length > 0 && handleMatchesWorkspace &&
      handle.lastSyncedTurn > 0 && (handle.lastSyncedTurn < latestPriorTurn || hasUninjectedCloudDelta) && canReuseOrLoad
    ) {
      const rawDeltaCard = await loadStateCard(project.projectId, agent.agentId).catch(() => undefined);
      const safeDelta = await sanitizeForTarget(priorCanonicalMessages, rawDeltaCard);
      const builtDelta = buildDeltaCatchupHandoff({
        messages: safeDelta.messages, targetEngine: engineType, lastSyncedTurn: handle.lastSyncedTurn,
        ...(fromEngine !== undefined ? { fromEngine } : {}),
        ...(safeDelta.stateCard !== undefined ? { stateCard: safeDelta.stateCard } : {}),
        workspaceRoot: effectiveWorkspaceRoot, memoryMcpMounted: canMountMemoryMcp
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
    projectionMessages.length > 0 &&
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
  const hasEffectiveEffortOverride =
    effectiveReasoningEffort !== undefined && effectiveReasoningEffort !== 'default';
  const desiredConfigOptions = isAcpEngine
    ? extractDesiredConfigOptions(handle?.configOptions, hasEffectiveEffortOverride)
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
        ...(memoryMount.resolveMcpServers !== undefined ? { resolveMcpServers: memoryMount.resolveMcpServers } : {}),
        ...(memoryMount.onMcpMountFailed !== undefined ? { onMcpMountFailed: memoryMount.onMcpMountFailed } : {}),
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

  const canMountPeerMcp = memoryMount.canMountPeer ?? memoryMount.canMount;
  const effectivePeerCollabCapability =
    bridge.capabilities?.peerCollabCapability ??
    resolveEnginePeerCollabCapability(engineType, { mcpSupported: canMountPeerMcp });
  const peerContextPrefix = await buildPeerContextPrefixForBridge({
    orchestrator,
    project,
    agent,
    engineType,
    workspaceRoot: effectiveWorkspaceRoot,
    runId: scope.runId,
    prompt: context.params.prompt,
    ...(context.params.referencedPeerAgentIds !== undefined
      ? { referencedPeerAgentIds: context.params.referencedPeerAgentIds }
      : {}),
    peerCollabCapability: effectivePeerCollabCapability,
    signal: controller.signal,
    getAgentMessages: getAgentMessages ?? ((id) => orchestrator.store.listAgentMessages(id)),
    loadStateCard,
    sanitizeForTarget,
    ...(ensureCrossProjectPeerAccess !== undefined ? { ensureCrossProjectPeerAccess } : {})
  });
  const fileAttachmentBlocks = (context.params.fileAttachments ?? []).map((att) =>
    formatAttachedFileContentBlock(att)
  );
  const promptWithFiles = [context.params.prompt, ...fileAttachmentBlocks]
    .filter((segment) => segment.trim().length > 0)
    .join('\n\n');
  const basePromptText = peerContextPrefix
    ? promptWithFiles
      ? `${peerContextPrefix}\n\n---\n\n${promptWithFiles}`
      : peerContextPrefix
    : promptWithFiles;
  const dispatchPromptText =
    !isAcpEngine && context.executionMode === 'plan'
      ? `${BRIDGE_PLAN_MODE_PREFIX}\n\n${basePromptText}`
      : basePromptText;

  return {
    dispatchParams: {
      ...scope, initialSeq: orchestrator.getLatestEventSeq(project.projectId),
      workspaceRoot: effectiveWorkspaceRoot, prompt: dispatchPromptText, signal: controller.signal,
      ...(context.params.attachments && context.params.attachments.length > 0
        ? { attachments: context.params.attachments }
        : {}),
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
    ...(fromEngine !== undefined ? { fromEngine } : {}),
    targetEngine: engineType,
    ...(dispatchModel !== undefined ? { targetModelId: dispatchModel } : {}),
    shareCrossEngineMemory,
    latestRemoteCloudSeq, plannedHandoffMode,
    ...(contextHandoff !== undefined ? { plannedHandoff: contextHandoff } : {}),
    priorHandleSyncTurn: handle?.lastSyncedTurn ?? 0
  };
}

export function resolveBridgeHandoffSummary(
  planned: PlannedBridgeDispatch
): PersistedHandoffSummary | undefined {
  const effectiveMode = planned.observedState.effectiveHandoffMode ?? planned.plannedHandoffMode;
  if (effectiveMode === 'reuse_warm' || !planned.shareCrossEngineMemory) return undefined;
  const activeTargetModel = planned.observedState.currentModelId ?? planned.targetModelId;
  if (
    planned.fromEngine === planned.targetEngine &&
    (!planned.fromModelId || !activeTargetModel || planned.fromModelId === activeTargetModel)
  ) {
    return undefined;
  }
  const effectiveHandoff = planned.observedState.effectiveHandoff ?? planned.plannedHandoff;
  return effectiveHandoff ? buildPersistedHandoffSummary(effectiveHandoff, planned.fromModelId) : undefined;
}

export function persistBridgeTurnHandleState(params: {
  orchestrator: LocalWorkspaceOrchestrator; context: RunContext; engineType: BridgedAgentEngineType;
  baseTurn: number; planned: PlannedBridgeDispatch; terminalStatus: BridgeTerminalStatus;
  transcriptPersisted: boolean; abortedCleanly?: boolean; nowFn: () => number;
}): { invalidatedHandle: boolean } {
  const {
    orchestrator, context, engineType, baseTurn, planned,
    terminalStatus, transcriptPersisted, abortedCleanly, nowFn
  } = params;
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
  const candidateSessionId =
    effectiveTransportKind !== 'acp'
      ? null
      : observed.acpSessionId !== undefined
        ? observed.acpSessionId
        : (existing?.acpSessionId ?? null);
  const isSameSession = candidateSessionId !== null && existing?.acpSessionId !== undefined && candidateSessionId === existing.acpSessionId;
  const warmAlignedAbort =
    terminalStatus === 'aborted' && abortedCleanly !== false && observed.warm === true &&
    (transcriptPersisted || !observed.promptDispatched) &&
    (isSameSession || (existing?.acpSessionId === undefined && (existing?.lastSyncedTurn ?? 0) === 0));
  const shouldAdvanceSync = (terminalStatus === 'completed' || warmAlignedAbort) && transcriptPersisted;
  const mustInvalidateAcpHandle =
    effectiveTransportKind === 'acp' &&
    ((terminalStatus !== 'completed' && !warmAlignedAbort) ||
      (observed.promptDispatched === true && !transcriptPersisted) ||
      (observed.warm === false && terminalStatus !== 'completed') ||
      (candidateSessionId !== (existing?.acpSessionId ?? null) && !shouldAdvanceSync));
  const persistedSessionId = effectiveTransportKind !== 'acp' || mustInvalidateAcpHandle ? null : candidateSessionId;
  const persistedSyncTurn = mustInvalidateAcpHandle ? 0 : shouldAdvanceSync ? baseTurn : effectiveTransportKind !== 'acp' ? 0 : undefined;

  const persistInput = {
    agentId: agent.agentId, engineType, transportKind: effectiveTransportKind,
    acpSessionId: persistedSessionId, cwd: observed.cwd ?? effectiveWorkspaceRoot,
    ...(persistedSyncTurn !== undefined ? { lastSyncedTurn: persistedSyncTurn } : {}),
    ...(shouldAdvanceSync
      ? { lastInjectedCloudSeq: Math.max(existing?.lastInjectedCloudSeq ?? 0, planned.latestRemoteCloudSeq) }
      : {}),
    ...(observed.currentModelId !== undefined ? { currentModelId: observed.currentModelId } : {}),
    ...(observed.currentModeId !== undefined ? { currentModeId: observed.currentModeId } : {}),
    ...(observed.configOptions !== undefined ? { configOptions: observed.configOptions } : {}),
    ...(observed.capabilities !== undefined ? { capabilities: observed.capabilities } : {}),
    updatedAt: nowFn()
  };
  try { orchestrator.store.upsertEngineHandle(persistInput); } catch { /* concurrent delete */ }
  return { invalidatedHandle: mustInvalidateAcpHandle };
}
