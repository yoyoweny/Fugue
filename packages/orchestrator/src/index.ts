export {
  AUTO_RESUME_PROMPT_PREFIX,
  ATTACHED_FILE_BLOCK_REGEX,
  EngineHandlesRepo,
  INTERRUPTED_TOOL_RESULT_CONTENT,
  OrchestratorStore,
  formatAttachedFileContentBlock,
  healInterruptedToolCalls,
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments,
  type AgentActiveGroupMembership,
  type InterruptedAgentClaim,
  type InterruptedHistoryHealSummary,
  type OrchestratorStoreOptions,
  type StoredMessageCheckpoint,
  type StoredSessionEngineHandle,
  type StoredSessionMessage,
  type TaskUpdatePatch,
  type UpsertSessionEngineHandleInput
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
  updateDeterministicStateCard,
  withStateCardLock,
  type AgentRunSummary,
  type AgentRuntimeFactory,
  type AgentRuntimeFactoryContext,
  type AgentSessionHostOptions,
  type AutoResumeInterruptedAgentsOptions,
  type AutoResumeInterruptedAgentsResult,
  type BridgeRegistrationMetadata,
  type BridgedAgentEngineType,
  type DeterministicStateCardUpdateParams,
  type DeterministicStateCardUpdateResult,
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
  type SwarmAutoResumeOptions,
  type SwarmAutoResumeResult,
  type SwarmEngineOptions,
  type SwarmRunCompletionInfo,
  type SwarmSessionHostBridge
} from './swarm-engine.js';

export {
  MAX_CHECKPOINT_FILES,
  MAX_CHECKPOINT_FILE_BYTES,
  WorkspaceCheckpointManager,
  type CapturedWorkspaceCheckpoint,
  type RestoreWorkspaceCheckpointResult,
  type WorkspaceCheckpointManagerOptions
} from './checkpoint-manager.js';

export {
  SkillsManager,
  parseSkillMarkdown,
  sanitizeSkillSlug,
  type SkillsManagerOptions
} from './skills-manager.js';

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
  type StoredAcpAgentConfig,
  type StoredBridgeConfig,
  type StoredBridgeConfigInput,
  type StoredBridgeEngineType
} from './runtime-config.js';

export {
  CloudConnector,
  DEFAULT_CLOUD_SERVER_URL,
  E2EE_KEY_BYTES,
  E2EE_PBKDF2_ITERATIONS,
  LEGACY_PLACEHOLDER_CLOUD_SERVER_URL,
  REMOTE_SYNC_EVENT_RUN_PREFIX,
  compareLwwTimestamps,
  decryptE2eeEnvelope,
  deriveE2eeKey,
  detectPrimaryLanIpv4,
  encryptE2eeEnvelope,
  isPrivateLanIpv4,
  resolveDefaultCloudServerUrl,
  stripCanonicalMessagesForSync,
  type CloudConnectorOptions,
  type CloudFetchLike,
  type LwwVersionStamp,
  type RelayWebSocketFactory,
  type RelayWebSocketLike,
  type StrippedSyncTranscriptEntry
} from './cloud-connector.js';

export {
  DEFAULT_ALLOWED_ORIGINS,
  LocalDaemonGateway,
  type GatewayAcpController,
  type GatewayKnowledgeEmbeddingController,
  type GatewayMcpController,
  type GatewaySessionController,
  type GatewaySwarmController,
  type LocalDaemonGatewayOptions,
  type RpcMethodHandler,
  type StartedDaemonGateway
} from './gateway.js';

export {
  buildHeuristicCommitMessage,
  commitWorkspaceGitChanges,
  discardWorkspaceGitChanges,
  generateWorkspaceGitCommitMessage,
  inspectWorkspaceGitDiff,
  listWorkspaceTree,
  readWorkspaceFile,
  revertWorkspaceDiffHunk,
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
  MCP_MEMORY_BRIDGE_FLAG,
  MCP_MEMORY_DEFAULT_PROTOCOL_VERSION,
  MCP_MEMORY_HTTP_PATH,
  MCP_MEMORY_SERVER_NAME,
  MCP_MEMORY_TOKEN_PREFIX,
  MCP_MEMORY_TOOL_DEFINITIONS,
  McpMemoryTokenRegistry,
  buildMemoryMcpServerSpec,
  executeMcpMemoryTool,
  handleMcpMemoryHttpRequest,
  handleMcpMemoryJsonRpc,
  resolveDefaultMcpBridgeScriptPath,
  runMcpMemoryStdioBridge,
  type BuildMemoryMcpServerSpecParams,
  type IssueMcpMemoryTokenParams,
  type IssuedMcpMemoryToken,
  type McpMemoryEndpointConfig,
  type McpMemoryHttpHandlerDeps,
  type McpMemoryStdioBridgeOptions,
  type McpMemoryTokenRegistryOptions,
  type McpMemoryTokenScope,
  type McpMemoryToolDeps,
  type McpToolDefinition,
  type McpToolExecutionResult
} from './mcp-memory/index.js';

export {
  createNodeIpcBrowserBridgeDriver,
  resolveConfiguredEmbeddingProvider,
  startLocalDaemonFromEnv,
  type DaemonAcpBridgeFactory,
  type DaemonBridgeFactory,
  type DaemonEnv,
  type ResolvedEmbeddingRuntime,
  type RunningLocalDaemon,
  type StartLocalDaemonOverrides
} from './daemon/index.js';

export {
  ALLOWED_OFFICIAL_CONFIG_PATHS,
  AcpManifestStore,
  AcpUpdateChecker,
  BUILTIN_ACP_MANIFEST,
  MANAGED_AGENTS_DIR_NAME,
  MANAGED_RECEIPT_FILENAME,
  MANAGED_RUNTIME_DIR_NAME,
  ManagedAcpLifecycleService,
  REGISTRY_MIRROR_URLS,
  VALID_REGISTRY_MIRRORS,
  compareSemver,
  computePathSizeBytes,
  detectAgentInstallState,
  ensureNpmRuntime,
  ensurePortableNodeShimDir,
  ensurePortableNpmShim,
  extractTarGzSafe,
  getBuiltinManifestEntry,
  getManagedAgentDir,
  getManagedAgentsRootDir,
  isManifestEntryInstallable,
  isNewerVersion,
  isSafeRemovableHomeDescendant,
  normalizeRegistryMirror,
  parseRemoteManifest,
  prependPathEnv,
  readInstalledNpmPackageMeta,
  readManagedAgentReceipt,
  removeSafeOfficialConfigPaths,
  resolveManagedBinPath,
  resolveManagedJsEntrypoint,
  resolveRegistryMirrorUrl,
  resolveSafeRemovableConfigPaths,
  runManagedAgentUninstall,
  runManagedNpmInstall,
  sanitizeInstallLogLine,
  selectPlatformOfficialConfigRelPaths,
  validateOfficialConfigRelPath,
  verifyTarballIntegrity,
  type AgentUpdateCheckEntry,
  type DetectedAgentInstallInfo,
  type EnsureNpmRuntimeOptions,
  type InstallManagedAgentOutcome,
  type InstallManagedAgentParams,
  type ManagedAcpLaunchResolution,
  type ManagedAcpLifecycleCallbacks,
  type ManagedAcpLifecycleServiceOptions,
  type ManagedAgentReceipt,
  type ResolvedNpmRuntime,
  type UninstallManagedAgentOutcome,
  type UninstallManagedAgentParams
} from './acp-manager/index.js';
