import { DynamicTokenEstimator } from '@fugue/core';
import {
  normalizeReasoningEffort,
  type AccessClearanceTier,
  type AgentInstanceSummary,
  type ExecutionPermissionMode,
  type ModelProfile,
  type ProjectWorkspace,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import type { PeerToolsHostBridge } from '../peer-tools.js';
import { planAcpMemoryMcpMount, sanitizeHandoffInputsForEngine } from '../mcp-memory/index.js';
import type { AutoResumeDeps } from './auto-resume.js';
import { executeBridgeRun } from './bridge-dispatcher.js';
import { resolveAllowedClearanceTiersForAgent } from './clearance-guard.js';
import type { CompactionServiceDeps } from './compaction-service.js';
import type { SessionHostState } from './host-state.js';
import type { InboxSteererDeps } from './inbox-steerer.js';
import type { InteractionBridgeDeps } from './interaction-bridge.js';
import { resolveAgentModelProfile, resolveEffectiveReasoningEffort } from './model-helpers.js';
import { executeNativeRun, prepareNativeRun, type NativeRunnerDeps } from './native-runner.js';
import type { PeerAccessDeps } from './peer-access.js';
import type { PeerMessengerDeps } from './peer-messenger.js';
import { launchAgentRun, type RunLifecycleDeps } from './run-lifecycle.js';
import {
  getOrCreateAgentSession,
  resolveCallerEffectivePermissionMode
} from './session-state.js';
import { buildToolsForAgent } from './tool-assembly.js';
import type { ActiveRunState, AgentSessionState, LaunchRunParams } from './types.js';

export interface SessionHostCoordinator {
  getOrCreateSession(agentId: string): AgentSessionState;
  getTokenEstimatorForModel(modelId: string): DynamicTokenEstimator;
  getAgentReasoningEffort(agentId: string): ReasoningEffortLevel | undefined;
  resolveAllowedTiers(projectId: string, agentId: string, model: ModelProfile): AccessClearanceTier[];
  resolveCallerPermMode(agentId: string): ExecutionPermissionMode;
  launchRun(project: ProjectWorkspace, agent: AgentInstanceSummary, params: LaunchRunParams): ActiveRunState;
  inboxDeps(): InboxSteererDeps;
  interactionBridgeDeps(): InteractionBridgeDeps;
  compactionDeps(): CompactionServiceDeps;
  peerAccessDeps(): PeerAccessDeps;
  peerMessengerDeps(waitForAgentIdle: (agentId: string) => Promise<void>): PeerMessengerDeps;
  autoResumeDeps(isAgentRunning: (agentId: string) => boolean): AutoResumeDeps;
}

export function createSessionHostCoordinator(
  state: SessionHostState,
  peerBridge: PeerToolsHostBridge
): SessionHostCoordinator {
  const getOrCreateSession = (agentId: string): AgentSessionState =>
    getOrCreateAgentSession(state.orchestrator, state.sessions, agentId);

  const getTokenEstimatorForModel = (modelId: string): DynamicTokenEstimator => {
    let estimator = state.tokenEstimatorsByModelId.get(modelId);
    if (!estimator) {
      estimator = new DynamicTokenEstimator();
      state.tokenEstimatorsByModelId.set(modelId, estimator);
    }
    return estimator;
  };

  const getAgentReasoningEffort = (agentId: string): ReasoningEffortLevel | undefined => {
    const cached = state.agentReasoningEfforts.get(agentId);
    if (cached !== undefined) return cached;
    const stored = state.orchestrator.store.getAgent(agentId)?.reasoningEffort;
    const normalized = normalizeReasoningEffort(stored);
    if (normalized !== undefined) {
      state.agentReasoningEfforts.set(agentId, normalized);
    }
    return normalized;
  };

  const resolveAllowedTiers = (
    projectId: string,
    agentId: string,
    model: ModelProfile
  ): AccessClearanceTier[] =>
    resolveAllowedClearanceTiersForAgent({
      projectId,
      agentId,
      model,
      agentOverrides: state.agentClearanceOverrides,
      projectOverrides: state.projectClearanceOverrides
    });

  const resolveCallerPermMode = (agentId: string): ExecutionPermissionMode =>
    resolveCallerEffectivePermissionMode({
      orchestrator: state.orchestrator,
      sessions: state.sessions,
      agentId,
      getPermissionPolicy: state.getPermissionPolicy
    });

  const resolveModel = (agent: AgentInstanceSummary, fallbackModelId?: string) =>
    resolveAgentModelProfile({
      agent,
      fallbackModelId,
      agentModelOverrides: state.agentModelOverrides,
      resolveModelFn: state.resolveModelFn,
      modelRegistry: state.modelRegistry,
      externalModelRegistry: state.externalModelRegistry
    });

  const resolveEffort = (
    agent: AgentInstanceSummary,
    overrideEffort?: ReasoningEffortLevel
  ) =>
    resolveEffectiveReasoningEffort({
      agent,
      storedEffort: getAgentReasoningEffort(agent.agentId),
      overrideEffort
    });

  const nativeRunnerDeps = (): NativeRunnerDeps => ({
    orchestrator: state.orchestrator,
    fileLease: state.fileLease,
    anchors: state.anchors,
    trace: state.trace,
    interactions: state.interactions,
    pendingDirectoryScopes: state.pendingDirectoryScopes,
    preRegisteredApprovals: state.preRegisteredApprovals,
    knowledge: state.knowledge,
    provider: state.provider,
    staticRuntime: state.staticRuntime,
    runtimeFactory: state.runtimeFactory,
    verificationHooks: state.verificationHooks,
    kernelOptions: state.kernelOptions,
    getPermissionPolicy: state.getPermissionPolicy,
    getGeneralPreferences: state.getGeneralPreferences,
    getSkillsManager: () => state.skillsManager,
    getSwarmEngine: () => state.swarmEngine,
    onProviderAuthError: state.onProviderAuthError,
    nowFn: state.nowFn,
    getOrCreateSession,
    getTokenEstimatorForModel,
    resolveModel,
    resolveAllowedTiers,
    resolveEffectiveReasoningEffort: resolveEffort,
    buildToolsForAgent: (project, agent, model, allowedTiers, swarmContext) =>
      buildToolsForAgent(
        {
          orchestrator: state.orchestrator,
          peerBridge,
          resourceGovernor: state.resourceGovernor,
          anchors: state.anchors,
          trace: state.trace,
          nowFn: state.nowFn,
          knowledge: state.knowledge,
          baseToolsOption: state.baseToolsOption,
          generalToolsOption: state.generalToolsOption,
          kernelOptions: state.kernelOptions,
          getSwarmEngine: () => state.swarmEngine,
          getSkillsManager: () => state.skillsManager,
          getBrowserDriver: () => state.browserDriver,
          getExtraTools: state.getExtraTools,
          getGeneralPreferences: state.getGeneralPreferences,
          getOrCreateSession
        },
        project,
        agent,
        model,
        allowedTiers,
        swarmContext
      )
  });

  const runLifecycleDeps = (): RunLifecycleDeps => {
    const nativeDeps = nativeRunnerDeps();
    return {
      orchestrator: state.orchestrator,
      anchors: state.anchors,
      trace: state.trace,
      resourceGovernor: state.resourceGovernor,
      runPromises: state.runPromises,
      autoStartOnWakeup: state.autoStartOnWakeup,
      nowFn: state.nowFn,
      isClosed: () => state.closed,
      getPermissionPolicy: state.getPermissionPolicy,
      getCheckpointManager: () => state.checkpointManager,
      getSwarmEngine: () => state.swarmEngine,
      getOrCreateSession,
      onRunError: state.onRunError,
      prepareNativeRun: (ctx, fb) => prepareNativeRun(nativeDeps, ctx, fb),
      executeNativeRun: (ctx, nr) => executeNativeRun(nativeDeps, ctx, nr),
      executeBridgeRun: (ctx, engine) =>
        executeBridgeRun(
          {
            orchestrator: state.orchestrator,
            bridges: state.bridgeRegistry,
            anchors: state.anchors,
            trace: state.trace,
            interactions: state.interactions,
            pendingDirectoryScopes: state.pendingDirectoryScopes,
            enableBridgeFallbackToNative: state.enableBridgeFallbackToNative,
            kernelOptions: state.kernelOptions,
            nowFn: state.nowFn,
            getPermissionPolicy: state.getPermissionPolicy,
            getGeneralPreferences: state.getGeneralPreferences,
            getOrCreateSession,
            resolveEffectiveReasoningEffort: resolveEffort,
            prepareNativeRun: (c, fb) => prepareNativeRun(nativeDeps, c, fb),
            executeNativeRun: (c, nr) => executeNativeRun(nativeDeps, c, nr),
            planMemoryMcpMount: (mountParams) => planAcpMemoryMcpMount(state, mountParams),
            sanitizeHandoffInputs: (handoffParams) => sanitizeHandoffInputsForEngine(state, handoffParams),
            getAgentMessages: (targetAgentId) => peerBridge.getAgentMessages(targetAgentId),
            ...(peerBridge.ensureCrossProjectPeerAccess
              ? {
                  ensureCrossProjectPeerAccess: (req) =>
                    peerBridge.ensureCrossProjectPeerAccess!(req)
                }
              : {}),
            evictBridgeSessions: async (agentId, targetEngine) => {
              state.mcpMemoryTokens.revokeForAgent(agentId, targetEngine);
              await state.acpProcessPool.evict(agentId, targetEngine).catch(() => undefined);
              await state.bridgeRegistry.evictAgentSessions(agentId, targetEngine);
            }
          },
          ctx,
          engine
        )
    };
  };

  const launchRun = (
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    params: LaunchRunParams
  ): ActiveRunState => launchAgentRun(runLifecycleDeps(), project, agent, params);

  return {
    getOrCreateSession,
    getTokenEstimatorForModel,
    getAgentReasoningEffort,
    resolveAllowedTiers,
    resolveCallerPermMode,
    launchRun,
    inboxDeps: () => ({
      orchestrator: state.orchestrator,
      interactions: state.interactions,
      trace: state.trace,
      nowFn: state.nowFn,
      autoStartOnWakeup: state.autoStartOnWakeup,
      isClosed: () => state.closed,
      getOrCreateSession,
      launchRun,
      onRunError: state.onRunError
    }),
    interactionBridgeDeps: () => ({
      orchestrator: state.orchestrator,
      interactions: state.interactions,
      pendingDirectoryScopes: state.pendingDirectoryScopes,
      trace: state.trace,
      nowFn: state.nowFn,
      isClosed: () => state.closed,
      getOrCreateSession,
      launchRun,
      onRunError: state.onRunError
    }),
    compactionDeps: () => ({
      orchestrator: state.orchestrator,
      anchors: state.anchors,
      trace: state.trace,
      knowledge: state.knowledge,
      provider: state.provider,
      kernelOptions: state.kernelOptions,
      modelRegistry: state.modelRegistry,
      externalModelRegistry: state.externalModelRegistry,
      resolveModelFn: state.resolveModelFn,
      getFallbackModelId: () => state.bridgeRegistry.getFallbackModelId(),
      getGeneralPreferences: state.getGeneralPreferences,
      nowFn: state.nowFn,
      getOrCreateSession,
      getTokenEstimatorForModel,
      resolveModel,
      resolveAllowedTiers,
      resolveEffectiveReasoningEffort: resolveEffort,
      evictBridgeSessions: async (agentId: string) => {
        state.mcpMemoryTokens.revokeForAgent(agentId);
        await state.acpProcessPool.evict(agentId);
        await state.bridgeRegistry.evictAgentSessions(agentId);
      }
    }),
    peerAccessDeps: () => ({
      orchestrator: state.orchestrator,
      sessions: state.sessions,
      interactions: state.interactions,
      getOrCreateSession,
      resolveCallerEffectivePermissionMode: resolveCallerPermMode
    }),
    peerMessengerDeps: (waitForAgentIdle) => ({
      orchestrator: state.orchestrator,
      interactions: state.interactions,
      peerDispatchQueues: state.peerDispatchQueues,
      activePeerDepthByAgent: state.activePeerDepthByAgent,
      activePeerAncestorsByAgent: state.activePeerAncestorsByAgent,
      isClosed: () => state.closed,
      getOrCreateSession,
      waitForAgentIdle,
      launchRun,
      onRunError: state.onRunError
    }),
    autoResumeDeps: (isAgentRunning) => ({
      orchestrator: state.orchestrator,
      nowFn: state.nowFn,
      isClosed: () => state.closed,
      isAgentRunning,
      resolveCallerEffectivePermissionMode: resolveCallerPermMode,
      getOrCreateSession,
      launchRun,
      onRunError: state.onRunError
    })
  };
}
