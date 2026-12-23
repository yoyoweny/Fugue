import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AcpBridgeDiscoveredMetadata } from '@fugue/bridges';
import type {
  EmbeddingProvider,
  KnowledgeIngestionPipeline,
  SqliteKnowledgeStore,
  SqliteTemporalKnowledgeEngine
} from '@fugue/knowledge';
import type {
  AcpAgentDescriptor,
  AcpCancelAgentTaskRpcParams,
  AcpCancelAgentTaskRpcResult,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpConfigureAgentRpcParams,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpListAgentsRpcParams,
  AcpProbeAgentsRpcParams,
  AcpProbeAgentsRpcResult,
  AcpRemoveCustomAgentRpcResult,
  AcpSetRegistryMirrorRpcParams,
  AcpSetRegistryMirrorRpcResult,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult,
  AgentEngineType,
  AgentForkRpcParams,
  AgentInstanceSummary,
  BridgeConfigureRpcParams,
  BridgeStatusSummary,
  DaemonHandshakeBeacon,
  EventEnvelope,
  KbGetEmbeddingConfigRpcResult,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  McpServerConfigItem,
  McpServerRuntimeStatus,
  PersistedPendingApproval,
  ReasoningEffortLevel,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  SessionCompactRpcParams,
  SessionCompactRpcResult,
  SessionRewindToMessageRpcParams,
  SessionRewindToMessageRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SessionSideChatRpcParams,
  SessionSideChatRpcResult,
  SwarmSessionSnapshot,
  UserChoiceRequest
} from '@fugue/protocol';
import type { fetchProviderModels, ModelRegistry } from '@fugue/providers';
import type { CloudConnector } from '../cloud-connector.js';
import type {
  McpMemoryEndpointConfig,
  McpMemoryHttpHandlerDeps
} from '../mcp-memory/index.js';
import {
  OrchestratorValidationError,
  type StallWatchdog
} from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type { RuntimeSettingsStore, StoredBridgeEngineType } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import type { LiveAcpHandleOverlay } from '../store.js';
import type { GitWorktreeManager } from '../worktree-manager.js';

export type RpcMethodHandler = (params: Record<string, unknown>) => unknown | Promise<unknown>;

/**
 * Thrown by RPC handlers when a caller passes malformed or disallowed parameter values
 * that must surface as standard JSON-RPC 2.0 `-32602` (`Invalid params`).
 */
export class RpcInvalidParamsError extends OrchestratorValidationError {
  constructor(message: string) {
    super(message);
    this.name = 'RpcInvalidParamsError';
  }
}

export interface GatewaySessionController {
  isAgentRunning?(agentId: string): boolean;
  listBridgeStatuses?(): Promise<BridgeStatusSummary[]>;
  listPendingApprovals?(filter?: {
    projectId?: string;
    agentId?: string;
  }): ReadonlyArray<Omit<PersistedPendingApproval, 'requestedAt'> & { requestedAt?: number }>;
  listPendingChoices?(filter?: {
    projectId?: string;
    agentId?: string;
  }): ReadonlyArray<UserChoiceRequest>;
  setBridgeFallbackModelId?(
    engineType: StoredBridgeEngineType,
    modelId: string | null | undefined
  ): void;
  setAgentReasoningEffort?(agentId: string, effort: ReasoningEffortLevel | undefined): void;
  clearAgentModelProfile?(agentId: string): Promise<void> | void;
  evictBridgeSessions?(agentId: string): Promise<void> | void;
  getLiveAcpHandleOverlay?(agentId: string): LiveAcpHandleOverlay | undefined;
  getBridgeDiscoveredMetadata?(
    engineType: Exclude<AgentEngineType, 'native'>
  ): AcpBridgeDiscoveredMetadata | undefined;
  attachMcpMemoryEndpoint?(endpoint: McpMemoryEndpointConfig | undefined): void;
  getMcpMemoryHostContext?(serverVersion?: string): McpMemoryHttpHandlerDeps;
  invalidateShareCrossEngineMemory?(): Promise<void> | void;
  invalidateModelClearance?(modelId: string): Promise<void> | void;
  onAgentModelChanged?(agentId: string, prevModelId: string, nextModelId: string): Promise<void> | void;
  cleanupAgentSession?(agentId: string): Promise<void> | void;
  sendPrompt(params: SessionSendRpcParams): Promise<SessionSendRpcResult>;
  resolveToolApproval(params: SessionApproveToolRpcParams): Promise<SessionApproveToolRpcResult>;
  answerUserChoice?(params: SessionAnswerChoiceRpcParams): Promise<SessionAnswerChoiceRpcResult>;
  abortAgent(params: SessionAbortRpcParams): Promise<SessionAbortRpcResult>;
  rewindToMessage?(
    params: SessionRewindToMessageRpcParams
  ): Promise<SessionRewindToMessageRpcResult>;
  compactSession?(params: SessionCompactRpcParams): Promise<SessionCompactRpcResult>;
  forkAgent?(params: AgentForkRpcParams): Promise<AgentInstanceSummary>;
  runSideChat?(params: SessionSideChatRpcParams): Promise<SessionSideChatRpcResult>;
  generateShortTextWithModel?(
    prompt: string,
    options: { projectId: string; agentId?: string; modelId?: string }
  ): Promise<{ message: string; modelId: string } | null>;
}

export interface GatewaySwarmController {
  getSessionForAgent(projectId: string, agentId: string): SwarmSessionSnapshot | null;
  stopAll(projectId: string, coordinatorAgentId: string): Promise<SwarmSessionSnapshot | null>;
}

export interface GatewayMcpController {
  listStatuses(): McpServerRuntimeStatus[];
  syncServer(server: McpServerConfigItem): Promise<McpServerRuntimeStatus>;
  removeServer(id: string): Promise<void>;
  testServer(
    server: McpServerConfigItem,
    options?: { persisted?: boolean }
  ): Promise<McpServerRuntimeStatus>;
}

export interface GatewayKnowledgeEmbeddingController {
  getConfig(): KbGetEmbeddingConfigRpcResult;
  updateConfig(
    params: KbUpdateEmbeddingConfigRpcParams
  ): Promise<KbUpdateEmbeddingConfigRpcResult>;
  refresh?(): KbGetEmbeddingConfigRpcResult;
  getActiveEmbedder(): EmbeddingProvider;
}

export interface GatewayAcpController {
  listAgents(params?: AcpListAgentsRpcParams): Promise<AcpAgentDescriptor[]>;
  probeAgents?(params?: AcpProbeAgentsRpcParams): Promise<AcpProbeAgentsRpcResult>;
  configureAgent(params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor>;
  removeCustomAgent(id: string): Promise<AcpRemoveCustomAgentRpcResult>;
  installAgent?(params: AcpInstallAgentRpcParams): Promise<AcpInstallAgentRpcResult>;
  updateAgent?(params: AcpUpdateAgentRpcParams): Promise<AcpUpdateAgentRpcResult>;
  uninstallAgent?(params: AcpUninstallAgentRpcParams): Promise<AcpUninstallAgentRpcResult>;
  cancelAgentTask?(params: AcpCancelAgentTaskRpcParams): Promise<AcpCancelAgentTaskRpcResult>;
  checkAgentUpdates?(params?: AcpCheckAgentUpdatesRpcParams): Promise<AcpCheckAgentUpdatesRpcResult>;
  setRegistryMirror?(params: AcpSetRegistryMirrorRpcParams): Promise<AcpSetRegistryMirrorRpcResult>;
}

export interface LocalDaemonGatewayOptions {
  /** Pre-generated 256-bit (or >= 32-char) token; randomly generated if omitted. */
  daemonToken?: string;
  /** Allowed browser/WebView Origin values. Rejects any other Origin with HTTP 403. */
  allowedOrigins?: readonly string[];
  /** When true, requests without an Origin header are also rejected with HTTP 403. Default: false. */
  requireOriginHeader?: boolean;
  /** Port to bind on 127.0.0.1. Default: 0 (OS-assigned random free port). */
  port?: number;
  /** Maximum JSON-RPC request body size in bytes. Default: 4 MiB. */
  maxBodyBytes?: number;
  /** SSE keep-alive comment interval in ms. Default: 15_000 (0 disables heartbeat timer). */
  sseHeartbeatMs?: number;
  /** Optional custom writer receiving the single-line JSON DaemonHandshakeBeacon on ready. */
  beaconWriter?: (jsonLine: string) => void;
  /** When true, writes the single-line DaemonHandshakeBeacon JSON to process.stdout on ready. */
  emitBeaconToStdout?: boolean;
  /** Optional StallWatchdog instance used by `collab.checkStalledGroups`. */
  watchdog?: StallWatchdog;
  /** Optional Layer-2/3 session host enabling `session.send`, `session.approveTool`, `session.answerChoice`, and `session.abort` RPCs. */
  sessionHost?: GatewaySessionController;
  /** Optional Native SwarmEngine enabling `swarm.getSession`, `swarm.stopAll`, and live swarm supervision. */
  swarmEngine?: GatewaySwarmController;
  /** Optional hardware-adaptive resource governor exposed via `system.resourceStatus`. */
  resourceGovernor?: AdaptiveResourceGovernor;
  providerVault?: LocalProviderVault;
  /** Optional persistent runtime settings store for opt-in bridges and per-model configuration. */
  runtimeSettings?: RuntimeSettingsStore;
  /** Optional bridge lifecycle configurator enabling `bridge.configure` RPC. */
  configureBridge?: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  /** Optional MCP runtime lifecycle controller enabling live `mcp.*` status and testing RPCs. */
  mcpController?: GatewayMcpController;
  /** Optional hidden directory backing standalone zero-friction chats (`projectId = '__general__'`). */
  generalWorkspaceRoot?: string;
  /** Optional GitWorktreeManager used to auto-provision isolated worktrees when requested on agent.create. */
  worktreeManager?: GitWorktreeManager;
  /** Optional override for `fetchProviderModels` used by `provider.fetchModels` RPC in offline tests. */
  fetchProviderModelsImpl?: typeof fetchProviderModels;
  /** Optional ModelRegistry enabling `model.listProfiles` and `model.updateSweetSpot` RPCs. */
  modelRegistry?: ModelRegistry;
  /** Optional SqliteTemporalKnowledgeEngine enabling `kb.search`, `kb.history`, `kb.readSection`, and KB management RPCs. */
  knowledgeEngine?: SqliteTemporalKnowledgeEngine;
  /** Optional SqliteKnowledgeStore enabling `kb.createCollection` and fallback KB metadata management RPCs. */
  knowledgeStore?: SqliteKnowledgeStore;
  /** Optional KnowledgeIngestionPipeline enabling `kb.ingestDocument` & `kb.ingestFile` RPCs. */
  knowledgeIngestion?: KnowledgeIngestionPipeline;
  /** Optional live Knowledge Embedding controller enabling `kb.getEmbeddingConfig` & `kb.updateEmbeddingConfig` hot-swap RPCs. */
  kbEmbeddingController?: GatewayKnowledgeEmbeddingController;
  /** Default embedding model ID used by `kb.createCollection` when omitted by caller. Default: `'hash-embed-v1'`. */
  defaultEmbeddingModel?: string;
  /** Default embedding dimension used by `kb.createCollection` when omitted by caller. Default: `128`. */
  defaultEmbeddingDim?: number;
  /** Optional Skills & persistent MEMORY.md manager enabling `skills.*` and `memory.update` RPCs (`v0.6.0`). */
  skillsManager?: SkillsManager;
  /** Optional Universal ACP lifecycle controller enabling `acp.listAgents`, `acp.configureAgent`, and `acp.removeCustomAgent` RPCs (`v0.7.0`). */
  acpController?: GatewayAcpController;
  /** Optional Cloud E2EE Sync & Host-Node Relay connector enabling `cloud.*` RPCs (`v0.7.0+`). */
  cloudConnector?: CloudConnector;
  /**
   * When true (or returning true), binds a companion LAN listener on the primary RFC-1918 IPv4
   * interface and permits authenticated 256-bit Bearer-token requests from LAN mobile clients (`v0.8.0`).
   * Default: `false` (strict loopback-only `127.0.0.1`).
   */
  allowLanAccess?: boolean | (() => boolean);
  /** Optional LAN IPv4 host override used for deterministic LAN pairing tests. */
  lanHostOverride?: string;
  /** Optional app version string reported in redacted diagnostics bundles. */
  appVersion?: string;
  /** Optional explicit JS/MJS daemon script path backing `--mcp-memory-bridge` stdio fallback. */
  mcpMemoryBridgeScriptPath?: string;
}

export interface StartedDaemonGateway {
  host: '127.0.0.1';
  port: number;
  baseUrl: string;
  token: string;
  beacon: DaemonHandshakeBeacon;
}

export interface SseClient {
  scope: 'all' | 'project';
  projectId?: string;
  clientId?: string;
  req: IncomingMessage;
  res: ServerResponse;
  highestSentSeqByProject: Map<string, number>;
  replaying: boolean;
  buffer: EventEnvelope[];
  closed: boolean;
}

export const JSON_RPC_PARSE_ERROR = -32700;
export const JSON_RPC_INVALID_REQUEST = -32600;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INVALID_PARAMS = -32602;
export const JSON_RPC_INTERNAL_ERROR = -32603;
export const JSON_RPC_DOMAIN_ERROR = -32000;

export const SYNC_MUTATION_RPC_METHODS = new Set<string>([
  'provider.setCredential',
  'provider.clearCredential',
  'model.updateConfig',
  'model.removeConfig',
  'preferences.update',
  'permissions.updatePolicy',
  'kb.updateEmbeddingConfig',
  'skills.upsert',
  'skills.toggle',
  'skills.delete',
  'skills.importExternal',
  'memory.update',
  'chat.createStandalone',
  'agent.updateConfig',
  'agent.delete',
  'session.rewindToMessage'
]);
