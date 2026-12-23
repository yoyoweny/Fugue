import { AcpProcessPool, computeDefaultAcpPoolMaxProcesses } from '@fugue/bridges';
import type {
  AgentRuntime,
  ApprovalDecision,
  DynamicTokenEstimator,
  RuntimeKernelOptions
} from '@fugue/core';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  ExecutionPermissionPolicy,
  GeneralUserPreferences,
  ModelProfile,
  ModelProviderAdapter,
  PostToolVerificationHook,
  ReasoningEffortLevel,
  SandboxedTool,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import type { BrowserBridgeDriver } from '@fugue/tools';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import { InMemoryFileLeaseCoordinator } from '../file-lease.js';
import { InteractionRegistry } from '../interaction-registry.js';
import { McpMemoryTokenRegistry, type McpMemoryEndpointConfig } from '../mcp-memory/index.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { AdaptiveResourceGovernor } from '../resource-governor.js';
import type { SkillsManager } from '../skills-manager.js';
import type { SwarmEngine } from '../swarm-engine.js';
import type { GitWorktreeManager } from '../worktree-manager.js';
import { SessionBridgeRegistry } from './bridge-registry.js';
import { toTierOverrideMap } from './clearance-guard.js';
import { InMemoryTier0AnchorStore, NOOP_TRACE_RECORDER } from './message-helpers.js';
import { isModelProfileLookup } from './model-helpers.js';
import type {
  AgentRunSummary,
  AgentRuntimeFactory,
  AgentSessionHostOptions,
  AgentSessionState,
  ModelProfileLookup,
  ModelProfileResolver,
  ProviderAuthErrorContext,
  ProviderResolver,
  ToolSetFactory
} from './types.js';

export interface SessionHostState {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly fileLease: InMemoryFileLeaseCoordinator;
  readonly resourceGovernor: AdaptiveResourceGovernor;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly provider?: ModelProviderAdapter | ProviderResolver;
  readonly staticRuntime?: AgentRuntime;
  readonly runtimeFactory?: AgentRuntimeFactory;
  readonly bridgeRegistry: SessionBridgeRegistry;
  readonly acpProcessPool: AcpProcessPool;
  readonly mcpMemoryTokens: McpMemoryTokenRegistry;
  readonly unsubscribePoolEntryRemoved: () => void;
  mcpMemoryEndpoint?: McpMemoryEndpointConfig;
  readonly mcpMemoryBridgeScriptPath?: string;
  readonly nowFn: () => number;
  readonly enableBridgeFallbackToNative: boolean;
  readonly resolveModelFn?: ModelProfileResolver;
  readonly externalModelRegistry?: ModelProfileLookup;
  readonly modelRegistry: Map<string, ModelProfile>;
  readonly agentModelOverrides: Map<string, ModelProfile>;
  readonly agentReasoningEfforts: Map<string, ReasoningEffortLevel>;
  readonly activePeerDepthByAgent: Map<string, number>;
  readonly activePeerAncestorsByAgent: Map<string, ReadonlySet<string>>;
  readonly baseToolsOption?: SandboxedTool[] | ToolSetFactory;
  readonly generalToolsOption?: SandboxedTool[] | ToolSetFactory;
  swarmEngine?: SwarmEngine;
  worktreeManager?: GitWorktreeManager;
  checkpointManager?: WorkspaceCheckpointManager;
  skillsManager?: SkillsManager;
  browserDriver?: BrowserBridgeDriver;
  readonly verificationHooks?: PostToolVerificationHook[];
  readonly kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  readonly projectClearanceOverrides: Map<string, AccessClearanceTier[]>;
  readonly agentClearanceOverrides: Map<string, AccessClearanceTier[]>;
  readonly autoStartOnWakeup: boolean;
  readonly onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;
  readonly onProviderAuthError?: (context: ProviderAuthErrorContext) => void | Promise<void>;
  readonly getPermissionPolicy?: () => ExecutionPermissionPolicy;
  readonly getGeneralPreferences?: () => GeneralUserPreferences;
  readonly getExtraTools?: () => SandboxedTool[];
  readonly sessions: Map<string, AgentSessionState>;
  readonly tokenEstimatorsByModelId: Map<string, DynamicTokenEstimator>;
  readonly interactions: InteractionRegistry;
  readonly pendingDirectoryScopes: Map<string, string>;
  readonly preRegisteredApprovals: Map<string, Promise<ApprovalDecision>>;
  readonly peerDispatchQueues: Map<string, Promise<unknown>>;
  readonly runPromises: Map<string, Promise<AgentRunSummary>>;
  closed: boolean;
}

export function createSessionHostState(options: AgentSessionHostOptions): SessionHostState {
  const nowFn = options.now ?? Date.now;
  const trace = options.trace ?? NOOP_TRACE_RECORDER;
  const modelRegistry = new Map<string, ModelProfile>();
  let externalModelRegistry: ModelProfileLookup | undefined;

  if (options.modelRegistry) {
    if (options.modelRegistry instanceof Map) {
      for (const [id, profile] of options.modelRegistry.entries()) {
        modelRegistry.set(id, profile);
      }
    } else if (isModelProfileLookup(options.modelRegistry)) {
      externalModelRegistry = options.modelRegistry;
    } else {
      for (const [id, profile] of Object.entries(options.modelRegistry)) {
        modelRegistry.set(id, profile);
      }
    }
  }

  const resourceGovernor =
    options.resourceGovernor ??
    new AdaptiveResourceGovernor(options.now ? { now: options.now } : {});
  const totalMemBytes = resourceGovernor.getProfile().totalMemGb * 1024 * 1024 * 1024;
  const acpProcessPool =
    options.acpProcessPool ??
    new AcpProcessPool({
      maxWarmProcesses: computeDefaultAcpPoolMaxProcesses(totalMemBytes),
      now: nowFn
    });
  const mcpMemoryTokens = new McpMemoryTokenRegistry({ now: nowFn });
  const unsubscribePoolEntryRemoved = acpProcessPool.onEntryRemoved((info) => {
    mcpMemoryTokens.revokeForAgent(info.agentId, info.engineType);
  });

  return {
    orchestrator: options.orchestrator,
    fileLease:
      options.fileLease ??
      new InMemoryFileLeaseCoordinator(options.now ? { now: options.now } : {}),
    resourceGovernor,
    knowledge: options.knowledge,
    anchors: options.anchors ?? new InMemoryTier0AnchorStore(),
    trace,
    provider: options.provider,
    staticRuntime: options.runtime,
    runtimeFactory: options.runtimeFactory,
    bridgeRegistry: new SessionBridgeRegistry({
      bridges: options.bridges,
      fallbackModelId: options.fallbackModelId,
      bridgeCooldownMs: options.bridgeCooldownMs ?? 15 * 60 * 1000,
      nowFn
    }),
    acpProcessPool,
    mcpMemoryTokens,
    unsubscribePoolEntryRemoved,
    ...(options.mcpMemoryBridgeScriptPath !== undefined
      ? { mcpMemoryBridgeScriptPath: options.mcpMemoryBridgeScriptPath }
      : {}),
    nowFn,
    enableBridgeFallbackToNative: options.enableBridgeFallbackToNative ?? true,
    resolveModelFn: options.resolveModel,
    externalModelRegistry,
    modelRegistry,
    agentModelOverrides: new Map<string, ModelProfile>(),
    agentReasoningEfforts: new Map<string, ReasoningEffortLevel>(),
    activePeerDepthByAgent: new Map<string, number>(),
    activePeerAncestorsByAgent: new Map<string, ReadonlySet<string>>(),
    baseToolsOption: options.baseTools,
    generalToolsOption: options.generalTools,
    swarmEngine: options.swarmEngine,
    worktreeManager: options.worktreeManager,
    checkpointManager: options.checkpointManager,
    skillsManager: options.skillsManager,
    browserDriver: options.browserDriver,
    verificationHooks: options.verificationHooks,
    kernelOptions: options.kernelOptions,
    projectClearanceOverrides: toTierOverrideMap(options.projectClearanceOverrides),
    agentClearanceOverrides: toTierOverrideMap(options.agentClearanceOverrides),
    autoStartOnWakeup: options.autoStartOnWakeup ?? false,
    onRunError: options.onRunError,
    onProviderAuthError: options.onProviderAuthError,
    getPermissionPolicy: options.getPermissionPolicy,
    getGeneralPreferences: options.getGeneralPreferences,
    getExtraTools: options.getExtraTools,
    sessions: new Map<string, AgentSessionState>(),
    tokenEstimatorsByModelId: new Map<string, DynamicTokenEstimator>(),
    interactions: new InteractionRegistry({
      orchestrator: options.orchestrator,
      trace,
      now: nowFn
    }),
    pendingDirectoryScopes: new Map<string, string>(),
    preRegisteredApprovals: new Map<string, Promise<ApprovalDecision>>(),
    peerDispatchQueues: new Map<string, Promise<unknown>>(),
    runPromises: new Map<string, Promise<AgentRunSummary>>(),
    closed: false
  };
}
