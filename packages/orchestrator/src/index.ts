export {
  AUTO_RESUME_PROMPT_PREFIX,
  INTERRUPTED_TOOL_RESULT_CONTENT,
  OrchestratorStore,
  healInterruptedToolCalls,
  isInternalSystemUserPromptText,
  type AgentActiveGroupMembership,
  type InterruptedAgentClaim,
  type InterruptedHistoryHealSummary,
  type OrchestratorStoreOptions,
  type StoredSessionMessage,
  type TaskUpdatePatch
} from './store.js';

export {
  CrossProjectIsolationError,
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalWorkspaceOrchestrator,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  StallWatchdog,
  type AgentWakeupEvent,
  type AgentWakeupHandler,
  type AgentWakeupReason,
  type CreateAgentParams,
  type CreateTaskParams,
  type EventEnvelopeListener,
  type FormOrUpdateCollabGroupParams,
  type LocalWorkspaceOrchestratorOptions,
  type PostBoardMessageParams,
  type PostBoardMessageResult,
  type StallWatchdogOptions,
  type StallWatchdogPulse,
  type UpdateTaskStatusParams,
  type UpdateTaskStatusResult,
  type WorkspaceOrchestrator
} from './orchestrator.js';

export { createCollaborationTools, type CollaborationToolScope } from './collab-tools.js';

export {
  createPeerTools,
  DEFAULT_PEER_MAX_DEPTH,
  DEFAULT_PEER_REPLY_TIMEOUT_MS,
  type PeerMessageDeliveryParams,
  type PeerMessageDeliveryResult,
  type PeerToolScope,
  type PeerToolsHostBridge
} from './peer-tools.js';

export {
  FileLeaseAbortedError,
  InMemoryFileLeaseCoordinator,
  type ActiveFileLeaseInfo,
  type InMemoryFileLeaseCoordinatorOptions
} from './file-lease.js';

export {
  AgentSessionHost,
  MAX_AUTO_RESUME_AGE_MS,
  createRecallSessionHistoryTool,
  reconcileReasoningEffortForModel,
  type AgentRunSummary,
  type AgentRuntimeFactory,
  type AgentRuntimeFactoryContext,
  type AgentSessionHostOptions,
  type AutoResumeInterruptedAgentsOptions,
  type AutoResumeInterruptedAgentsResult,
  type BridgeRegistrationMetadata,
  type BridgedAgentEngineType,
  type ModelProfileLookup,
  type ModelProfileResolver,
  type ProviderAuthErrorContext,
  type ProviderResolver,
  type SessionBridge,
  type ToolSetFactory
} from './session-host.js';

export {
  AdaptiveResourceGovernor,
  computeHardwareResourceProfile,
  type AdaptiveResourceGovernorOptions,
  type HardwareCapacityTier,
  type HardwareProbeSnapshot,
  type HardwareResourceProfile,
  type HeavySlotLease,
  type ResourceGovernorStatus
} from './resource-governor.js';

export {
  SwarmEngine,
  type SwarmEngineOptions,
  type SwarmRunCompletionInfo,
  type SwarmSessionHostBridge
} from './swarm-engine.js';

export {
  GitWorktreeManager,
  WorktreeGitError,
  WorktreeScopeError,
  assertWithinWorkspaceSandbox,
  buildWorktreeBranchName,
  inspectGitRepository,
  type CreateWorktreeParams,
  type GitRepositoryInspection,
  type GitWorktreeEntry,
  type GitWorktreeManagerOptions,
  type InspectWorktreeSafetyParams,
  type MergeConflictPreview,
  type MergePreviewParams,
  type RemoveWorktreeParams,
  type WorktreeInfo,
  type WorktreeSafetyCheck
} from './worktree-manager.js';

export {
  LocalProviderVault,
  type LocalProviderVaultOptions,
  type ResolvedProviderAuth,
  type SetCredentialOptions
} from './provider-vault.js';

export {
  RuntimeSettingsStore,
  sanitizeMcpServerConfigInput,
  type PersistedRuntimeSettings,
  type RuntimeSettingsStoreOptions,
  type StoredBridgeConfig,
  type StoredBridgeConfigInput,
  type StoredBridgeEngineType
} from './runtime-config.js';

export {
  DEFAULT_ALLOWED_ORIGINS,
  LocalDaemonGateway,
  type GatewayKnowledgeEmbeddingController,
  type GatewayMcpController,
  type GatewaySessionController,
  type GatewaySwarmController,
  type LocalDaemonGatewayOptions,
  type RpcMethodHandler,
  type StartedDaemonGateway
} from './gateway.js';

export {
  inspectWorkspaceGitDiff,
  listWorkspaceTree,
  readWorkspaceFile,
  runWorkspaceTerminalCommand,
  sanitizeChildProcessEnv,
  type ListWorkspaceTreeOptions,
  type ReadWorkspaceFileOptions,
  type RunWorkspaceTerminalCommandOptions
} from './workspace-inspector.js';

export {
  ForkRewindService,
  type ForkRewindServiceDeps,
  type RewindableSessionView
} from './fork-rewind-service.js';

export {
  InteractionRegistry,
  makeInteractionKey,
  type InteractionRegistryDeps,
  type PendingApprovalEntry,
  type PendingChoiceEntry
} from './interaction-registry.js';

export {
  extractLastUserPromptFromRequestSnapshot,
  extractTextFromRequestMessageContent,
  migrateAndPruneLegacyEventDeltas,
  reconstructLegacyChatItemsFromEvents,
  type LegacyDeltaMigrationSummary
} from './legacy-migration.js';

export {
  isBlockedSensitiveKbPath,
  registerKnowledgeBaseRpcMethods,
  type KbRpcRegistrationContext
} from './rpc/kb-rpc.js';

export {
  inspectAgentWorktreeDeleteSafety,
  registerProjectAndAgentRpcMethods,
  type ProjectRpcRegistrationContext
} from './rpc/project-rpc.js';

export {
  registerWorkspaceRpcMethods,
  type WorkspaceRpcRegistrationContext
} from './rpc/workspace-rpc.js';

export {
  resolveConfiguredEmbeddingProvider,
  startLocalDaemonFromEnv,
  type DaemonBridgeFactory,
  type DaemonEnv,
  type ResolvedEmbeddingRuntime,
  type RunningLocalDaemon,
  type StartLocalDaemonOverrides
} from './daemon-main.js';
