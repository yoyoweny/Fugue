import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, extname, resolve as resolvePath } from 'node:path';
import {
  extractDocumentTextFromBuffer,
  type EmbeddingProvider,
  type ExtractedDocumentResult,
  type KnowledgeIngestionPipeline,
  type SqliteKnowledgeStore,
  type SqliteTemporalKnowledgeEngine
} from '@fugue/knowledge';
import {
  clampSwarmMaxWorkers,
  computeDefaultEffectiveContextLimit,
  computeOutputReserve,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  normalizeExecutionPermissionMode,
  normalizeExplicitReasoningEffort,
  normalizeReasoningEffort,
  validateSweetSpotConfig,
  type AccessClearanceTier,
  type AgentDeleteRpcResult,
  type AgentEngineType,
  type AgentForkRpcParams,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type BridgeConfigureRpcParams,
  type BridgeListStatusRpcResult,
  type BridgeStatusSummary,
  type DaemonHandshakeBeacon,
  type EmbeddingProviderMode,
  type EventEnvelope,
  type ExecutionPermissionMode,
  type ExplicitReasoningEffort,
  type JsonRpcErrorFrame,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcSuccess,
  type KbGetEmbeddingConfigRpcResult,
  type KbIngestFileRpcResult,
  type KbUpdateEmbeddingConfigRpcParams,
  type KbUpdateEmbeddingConfigRpcResult,
  type KnowledgeScope,
  type McpListServersRpcResult,
  type McpRemoveServerRpcResult,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type McpServerTransport,
  type McpTestServerRpcResult,
  type McpUpsertServerRpcParams,
  type McpUpsertServerRpcResult,
  type ModelListConfiguredRpcResult,
  type ModelListProfilesRpcResult,
  type ModelProfile,
  type ModelRemoveConfigRpcResult,
  type ModelTrustDomain,
  type PermissionsGetPolicyRpcResult,
  type PermissionsUpdatePolicyRpcParams,
  type PermissionsUpdatePolicyRpcResult,
  type PersistedPendingApproval,
  type PreferencesGetRpcResult,
  type PreferencesUpdateRpcParams,
  type PreferencesUpdateRpcResult,
  type ProjectDeleteRpcResult,
  type ProjectInspectGitRpcResult,
  type ProjectRenameRpcResult,
  type ProviderCredentialStatus,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchModelsRpcResult,
  type ProviderListCredentialsRpcResult,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type SessionAbortRpcParams,
  type SessionAbortRpcResult,
  type SessionAnswerChoiceRpcParams,
  type SessionAnswerChoiceRpcResult,
  type SessionApproveToolRpcParams,
  type SessionApproveToolRpcResult,
  type SessionGetHistoryRpcResult,
  type SessionRewindToMessageRpcParams,
  type SessionRewindToMessageRpcResult,
  type SessionSendRpcParams,
  type SessionSendRpcResult,
  type SessionSideChatRpcParams,
  type SessionSideChatRpcResult,
  type SessionSubscribeRpcResult,
  type SideChatMessageItem,
  type SwarmGetSessionRpcResult,
  type SwarmGetWorkerMessagesRpcResult,
  type SwarmSessionSnapshot,
  type SwarmStopAllRpcResult,
  type TemporalDocStatus,
  type ThinkingMetadataSource,
  type ThinkingSupportMode,
  type UserChoiceRequest,
  type WorkspaceGitDiffRpcResult,
  type WorkspaceIsolationMode,
  type WorkspaceListTreeRpcResult,
  type WorkspaceReadFileRpcResult,
  type WorkspaceRunCommandRpcResult,
  type WorkspaceWritePolicy
} from '@fugue/protocol';
import {
  fetchProviderModels,
  inferModelThinkingCapabilities,
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl,
  ProviderHttpError,
  redactKeyFragments,
  type ModelRegistry
} from '@fugue/providers';
import { SandboxViolationError } from '@fugue/tools';
import { normalizeProviderId, requireProvider, type LocalProviderVault } from './provider-vault.js';
import {
  sanitizeMcpServerConfigInput,
  type RuntimeSettingsStore,
  type StoredBridgeEngineType
} from './runtime-config.js';
import type { AdaptiveResourceGovernor } from './resource-governor.js';
import {
  inspectWorkspaceGitDiff,
  listWorkspaceTree,
  readWorkspaceFile,
  runWorkspaceTerminalCommand
} from './workspace-inspector.js';
import {
  GitWorktreeManager,
  inspectGitRepository
} from './worktree-manager.js';
import {
  CrossProjectIsolationError,
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  StallWatchdog,
  type CreateAgentParams,
  type CreateTaskParams,
  type FormOrUpdateCollabGroupParams,
  type LocalWorkspaceOrchestrator,
  type PostBoardMessageParams,
  type UpdateTaskStatusParams
} from './orchestrator.js';

export type RpcMethodHandler = (params: Record<string, unknown>) => unknown | Promise<unknown>;

export interface GatewaySessionController {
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
  clearAgentModelProfile?(agentId: string): void;
  cleanupAgentSession?(agentId: string): Promise<void> | void;
  sendPrompt(params: SessionSendRpcParams): Promise<SessionSendRpcResult>;
  resolveToolApproval(params: SessionApproveToolRpcParams): Promise<SessionApproveToolRpcResult>;
  answerUserChoice?(params: SessionAnswerChoiceRpcParams): Promise<SessionAnswerChoiceRpcResult>;
  abortAgent(params: SessionAbortRpcParams): Promise<SessionAbortRpcResult>;
  rewindToMessage?(params: SessionRewindToMessageRpcParams): Promise<SessionRewindToMessageRpcResult>;
  forkAgent?(params: AgentForkRpcParams): Promise<AgentInstanceSummary>;
  runSideChat?(params: SessionSideChatRpcParams): Promise<SessionSideChatRpcResult>;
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
  getActiveEmbedder(): EmbeddingProvider;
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
  /** Maximum JSON-RPC request body size in bytes. Default: 2 MiB. */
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
}

export interface StartedDaemonGateway {
  host: '127.0.0.1';
  port: number;
  baseUrl: string;
  token: string;
  beacon: DaemonHandshakeBeacon;
}

interface SseClient {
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

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'tauri://localhost',
  'https://tauri.localhost',
  'http://tauri.localhost'
];

const JSON_RPC_PARSE_ERROR = -32700;
const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INVALID_PARAMS = -32602;
const JSON_RPC_INTERNAL_ERROR = -32603;
const JSON_RPC_DOMAIN_ERROR = -32000;

const VALID_CLEARANCE_TIERS = new Set<AccessClearanceTier>([
  'public',
  'internal',
  'confidential'
]);
const VALID_KB_SCOPES = new Set<KnowledgeScope>(['global', 'project']);
const VALID_EMBEDDING_MODES = new Set<EmbeddingProviderMode>([
  'auto',
  'openai-compat',
  'gemini',
  'hash'
]);
const MAX_KB_INGEST_FILE_BYTES = 20 * 1024 * 1024;
const VALID_TEMPORAL_STATUSES = new Set<TemporalDocStatus>(['active', 'superseded', 'archived']);
const VALID_THINKING_SUPPORT = new Set<ThinkingSupportMode>(['none', 'always_on', 'effort_levels']);
const VALID_THINKING_METADATA_SOURCES = new Set<ThinkingMetadataSource>([
  'remote',
  'catalog',
  'manual'
]);
const VALID_MCP_TRANSPORTS = new Set<McpServerTransport>(['stdio', 'http']);
const VALID_AGENT_ENGINE_TYPES = new Set<AgentEngineType>([
  'native',
  'bridge:opencode',
  'bridge:codex'
]);
const VALID_ISOLATION_MODES = new Set<WorkspaceIsolationMode>(['shared_tree', 'git_worktree']);
const VALID_BRIDGED_ENGINES = new Set<StoredBridgeEngineType>(['bridge:codex', 'bridge:opencode']);
const VALID_DIALECTS = new Set<ProviderDialect>([
  'openai-standard',
  'deepseek-reasoning',
  'qwen-compatible',
  'glm-compatible',
  'minimax-compatible',
  'anthropic-messages',
  'gemini-native'
]);
const VALID_TRUST_DOMAINS = new Set<ModelTrustDomain>([
  'private_local',
  'enterprise_lan',
  'public_cloud',
  'external_bridge'
]);

function defaultDialectForProvider(provider: ProviderFamily): ProviderDialect {
  if (provider === 'anthropic') return 'anthropic-messages';
  if (provider === 'gemini') return 'gemini-native';
  return 'openai-standard';
}
const ALL_CLEARANCE_TIERS: readonly AccessClearanceTier[] = [
  'public',
  'internal',
  'confidential'
];

function readRpcRequiredString(params: Record<string, unknown>, field: string): string {
  const val = params[field];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a non-empty string.`);
  }
  return val;
}

function readRpcOptionalString(
  params: Record<string, unknown>,
  field: string
): string | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a string.`);
  }
  return val;
}

function readRpcOptionalFiniteNumber(
  params: Record<string, unknown>,
  field: string
): number | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a finite number.`);
  }
  return val;
}

function readRpcOptionalBoolean(
  params: Record<string, unknown>,
  field: string
): boolean | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'boolean') {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a boolean.`);
  }
  return val;
}

function readRpcOptionalClearanceTiers(
  params: Record<string, unknown>,
  field = 'allowedTiers'
): AccessClearanceTier[] | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val) || val.length === 0) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be a non-empty array of clearance tiers.`
    );
  }
  const out: AccessClearanceTier[] = [];
  for (const item of val) {
    if (typeof item !== 'string' || !VALID_CLEARANCE_TIERS.has(item as AccessClearanceTier)) {
      throw new OrchestratorValidationError(
        `Invalid clearance tier in "${field}": ${String(item)}`
      );
    }
    out.push(item as AccessClearanceTier);
  }
  return out;
}

function normalizeModelBaseUrl(
  provider: ProviderFamily,
  rawUrl: string
): string {
  if (provider === 'openai-compat') {
    return normalizeOpenAICompatBaseUrl(rawUrl);
  }
  if (provider === 'gemini') {
    return normalizeGeminiBaseUrl(rawUrl);
  }
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/v1/messages'.length).replace(/\/+$/, '');
  } else if (/\/models$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/models'.length).replace(/\/+$/, '');
  }
  return trimmed;
}

function readRpcOptionalPermissionMode(
  params: Record<string, unknown>,
  field = 'permissionMode'
): ExecutionPermissionMode | undefined {
  const val = readRpcOptionalString(params, field);
  if (val === undefined) {
    return undefined;
  }
  const normalized = normalizeExecutionPermissionMode(val);
  if (!normalized) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be one of auto|ask|full_auto, got "${val}".`
    );
  }
  return normalized;
}

function readRpcOptionalStringArray(
  params: Record<string, unknown>,
  field: string
): string[] | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val) || !val.every((item): item is string => typeof item === 'string')) {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be an array of strings.`);
  }
  return val;
}

function readRpcOptionalStringRecord(
  params: Record<string, unknown>,
  field: string
): Record<string, string> | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!isRecord(val)) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be a string key-value object.`
    );
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(val)) {
    if (typeof entry !== 'string') {
      throw new OrchestratorValidationError(
        `RPC parameter "${field}.${key}" must be a string.`
      );
    }
    out[key] = entry;
  }
  return out;
}

function parseRpcMcpUpsertParams(params: Record<string, unknown>): McpUpsertServerRpcParams {
  const id = readRpcOptionalString(params, 'id');
  const name = readRpcRequiredString(params, 'name');
  const rawTransport = readRpcRequiredString(params, 'transport');
  if (!VALID_MCP_TRANSPORTS.has(rawTransport as McpServerTransport)) {
    throw new OrchestratorValidationError(
      `RPC parameter "transport" must be stdio|http, got "${rawTransport}".`
    );
  }
  let enabled: boolean | undefined;
  if (params.enabled !== undefined && params.enabled !== null) {
    if (typeof params.enabled !== 'boolean') {
      throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
    }
    enabled = params.enabled;
  }
  const command = readRpcOptionalString(params, 'command');
  const args = readRpcOptionalStringArray(params, 'args');
  const url = readRpcOptionalString(params, 'url');
  const headers = readRpcOptionalStringRecord(params, 'headers');

  return {
    ...(id !== undefined ? { id } : {}),
    name,
    transport: rawTransport as McpServerTransport,
    ...(enabled !== undefined ? { enabled } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(headers !== undefined ? { headers } : {})
  };
}

function readRpcOptionalReasoningEffort(
  params: Record<string, unknown>,
  field = 'reasoningEffort'
): ReasoningEffortLevel | undefined {
  const val = readRpcOptionalString(params, field);
  if (val === undefined) {
    return undefined;
  }
  const normalized = normalizeReasoningEffort(val);
  if (!normalized) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be one of default|none|minimal|low|medium|high|xhigh|max, got "${val}".`
    );
  }
  return normalized;
}

function readRpcOptionalSupportedEfforts(
  params: Record<string, unknown>,
  field = 'supportedReasoningEfforts'
): ExplicitReasoningEffort[] | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val)) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be an array of explicit reasoning effort tiers.`
    );
  }
  const out: ExplicitReasoningEffort[] = [];
  for (const item of val) {
    const normalized = normalizeExplicitReasoningEffort(item);
    if (!normalized) {
      throw new OrchestratorValidationError(
        `Invalid reasoning effort tier in "${field}": ${String(item)}`
      );
    }
    if (!out.includes(normalized)) {
      out.push(normalized);
    }
  }
  return out;
}

function readRpcOptionalExplicitEffort(
  params: Record<string, unknown>,
  field = 'defaultReasoningEffort'
): ExplicitReasoningEffort | undefined {
  const val = readRpcOptionalString(params, field);
  if (val === undefined) {
    return undefined;
  }
  const normalized = normalizeExplicitReasoningEffort(val);
  if (!normalized) {
    throw new OrchestratorValidationError(
      `Invalid reasoning effort value in "${field}": "${val}".`
    );
  }
  return normalized;
}

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const a = sha256Buffer(expected);
  const b = sha256Buffer(actual);
  return timingSafeEqual(a, b);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) {
    return undefined;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1];
}

function parseNonNegativeInt(raw: string | null | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function formatSseFrame(envelope: EventEnvelope): string {
  return `id: ${envelope.seq}\nevent: ${envelope.payload.type}\ndata: ${JSON.stringify(envelope)}\n\n`;
}

function writeJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload, 'utf8'),
    ...(extraHeaders ?? {})
  });
  res.end(payload);
}

function makeRpcSuccess<T>(id: string | number, result: T): JsonRpcSuccess<T> {
  return {
    jsonrpc: '2.0',
    id,
    result
  };
}

function makeRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcErrorFrame {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {})
    }
  };
}

/**
 * Anti-CSWSH local loopback daemon gateway (`127.0.0.1:0`) exposing:
 * - `POST /rpc`: JSON-RPC 2.0 router over Layer 2 orchestration operations
 * - `GET /events?projectId=<id>&lastSeenSeq=<n>`: scoped SSE event stream with gap-free catch-up replay
 *
 * Security boundaries:
 * - Binds exclusively to `127.0.0.1`.
 * - Enforces startup 256-bit Bearer `daemonToken` via constant-time comparison (HTTP 403 on failure).
 * - Enforces strict `Origin` allowlist & loopback `Host` header check (HTTP 403 on unauthorized Origin).
 */
export class LocalDaemonGateway {
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly watchdog: StallWatchdog;
  private readonly sessionHost?: GatewaySessionController;
  private readonly swarmEngine?: GatewaySwarmController;
  private readonly resourceGovernor?: AdaptiveResourceGovernor;
  private readonly providerVault?: LocalProviderVault;
  private readonly runtimeSettings?: RuntimeSettingsStore;
  private readonly configureBridgeFn?: (
    params: BridgeConfigureRpcParams
  ) => Promise<BridgeStatusSummary>;
  private readonly mcpController?: GatewayMcpController;
  private readonly generalWorkspaceRoot?: string;
  private readonly worktreeManager: GitWorktreeManager;
  private readonly fetchProviderModelsImpl: typeof fetchProviderModels;
  private readonly modelRegistry?: ModelRegistry;
  private readonly knowledgeEngine?: SqliteTemporalKnowledgeEngine;
  private readonly knowledgeStore?: SqliteKnowledgeStore;
  private readonly knowledgeIngestion?: KnowledgeIngestionPipeline;
  private readonly kbEmbeddingController?: GatewayKnowledgeEmbeddingController;
  private readonly defaultEmbeddingModel: string;
  private readonly defaultEmbeddingDim: number;
  private readonly daemonToken: string;
  private readonly allowedOrigins: Set<string>;
  private readonly requireOriginHeader: boolean;
  private readonly requestedPort: number;
  private readonly maxBodyBytes: number;
  private readonly sseHeartbeatMs: number;
  private readonly beaconWriter?: (jsonLine: string) => void;
  private readonly emitBeaconToStdout: boolean;

  private readonly methods = new Map<string, RpcMethodHandler>();
  private readonly sseClients = new Set<SseClient>();
  private readonly sseClientsByClientId = new Map<string, SseClient>();
  private server: Server | undefined;
  private boundPort: number | undefined;
  private unsubscribeOrchestratorEvents: (() => void) | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  constructor(orchestrator: LocalWorkspaceOrchestrator, options: LocalDaemonGatewayOptions = {}) {
    this.orchestrator = orchestrator;
    this.watchdog = options.watchdog ?? new StallWatchdog(orchestrator);
    this.sessionHost = options.sessionHost;
    this.swarmEngine = options.swarmEngine;
    this.resourceGovernor = options.resourceGovernor;
    this.providerVault = options.providerVault;
    this.runtimeSettings = options.runtimeSettings;
    this.configureBridgeFn = options.configureBridge;
    this.mcpController = options.mcpController;
    this.generalWorkspaceRoot = options.generalWorkspaceRoot;
    this.worktreeManager = options.worktreeManager ?? new GitWorktreeManager();
    this.fetchProviderModelsImpl = options.fetchProviderModelsImpl ?? fetchProviderModels;
    this.modelRegistry = options.modelRegistry;
    this.knowledgeEngine = options.knowledgeEngine;
    this.knowledgeStore = options.knowledgeStore;
    this.knowledgeIngestion = options.knowledgeIngestion;
    this.kbEmbeddingController = options.kbEmbeddingController;
    this.defaultEmbeddingModel = options.defaultEmbeddingModel ?? 'hash-embed-v1';
    this.defaultEmbeddingDim = options.defaultEmbeddingDim ?? 128;

    if (options.daemonToken !== undefined) {
      if (options.daemonToken.trim().length < 32) {
        throw new OrchestratorValidationError(
          'daemonToken must be at least 32 characters (256-bit entropy recommended).'
        );
      }
      this.daemonToken = options.daemonToken;
    } else {
      this.daemonToken = randomBytes(32).toString('hex');
    }

    const origins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
    this.allowedOrigins = new Set(origins.map((origin) => origin.trim()).filter(Boolean));
    this.requireOriginHeader = options.requireOriginHeader ?? false;
    this.requestedPort = options.port ?? 0;
    this.maxBodyBytes = options.maxBodyBytes ?? 2 * 1024 * 1024;
    this.sseHeartbeatMs = options.sseHeartbeatMs ?? 15_000;
    this.beaconWriter = options.beaconWriter;
    this.emitBeaconToStdout = options.emitBeaconToStdout ?? false;

    this.registerBuiltinMethods();
  }

  get token(): string {
    return this.daemonToken;
  }

  get port(): number | undefined {
    return this.boundPort;
  }

  get activeSseClientCount(): number {
    return this.sseClients.size;
  }

  registerMethod(method: string, handler: RpcMethodHandler): void {
    this.methods.set(method, handler);
  }

  async start(): Promise<StartedDaemonGateway> {
    if (this.server && this.boundPort !== undefined) {
      const beacon: DaemonHandshakeBeacon = { port: this.boundPort, status: 'ready' };
      return {
        host: '127.0.0.1',
        port: this.boundPort,
        baseUrl: `http://127.0.0.1:${this.boundPort}`,
        token: this.daemonToken,
        beacon
      };
    }

    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    this.unsubscribeOrchestratorEvents = this.orchestrator.onEvent((envelope) => {
      this.broadcastEvent(envelope);
    });

    if (this.sseHeartbeatMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        for (const client of this.sseClients) {
          if (
            client.closed ||
            client.res.writableEnded ||
            client.res.destroyed ||
            client.req.socket?.destroyed
          ) {
            this.removeSseClient(client);
            continue;
          }
          try {
            client.res.write(': ping\n\n');
          } catch {
            this.removeSseClient(client, true);
          }
        }
      }, this.sseHeartbeatMs);
      this.heartbeatTimer.unref();
    }

    const port = await new Promise<number>((resolvePort, rejectStart) => {
      const srv = this.server;
      if (!srv) {
        rejectStart(new Error('HTTP server not initialized'));
        return;
      }
      srv.once('error', rejectStart);
      srv.listen(this.requestedPort, '127.0.0.1', () => {
        srv.removeListener('error', rejectStart);
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          rejectStart(new Error('Unexpected non-TCP server address'));
          return;
        }
        resolvePort((addr as AddressInfo).port);
      });
    });

    this.boundPort = port;
    const beacon: DaemonHandshakeBeacon = { port, status: 'ready' };
    const beaconLine = `${JSON.stringify(beacon)}\n`;

    if (this.beaconWriter) {
      this.beaconWriter(beaconLine);
    }
    if (this.emitBeaconToStdout) {
      process.stdout.write(beaconLine);
    }

    return {
      host: '127.0.0.1',
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      token: this.daemonToken,
      beacon
    };
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }

    if (this.unsubscribeOrchestratorEvents) {
      this.unsubscribeOrchestratorEvents();
      this.unsubscribeOrchestratorEvents = undefined;
    }

    for (const client of Array.from(this.sseClients)) {
      this.removeSseClient(client, true);
    }
    this.sseClients.clear();
    this.sseClientsByClientId.clear();

    const srv = this.server;
    this.server = undefined;
    this.boundPort = undefined;

    if (!srv) {
      return;
    }

    await new Promise<void>((resolveClose) => {
      srv.close(() => {
        resolveClose();
      });
      srv.closeAllConnections();
    });
  }

  // ---------------------------------------------------------------------------
  // Built-in JSON-RPC 2.0 Method Table
  // ---------------------------------------------------------------------------

  private registerBuiltinMethods(): void {
    this.registerMethod('gateway.ping', () => ({
      ok: true,
      status: 'ready' as const,
      timestamp: Date.now()
    }));

    this.registerMethod('system.resourceStatus', () => ({
      status: this.resourceGovernor ? this.resourceGovernor.getStatus() : null
    }));

    this.registerMethod('project.register', async (params) => {
      const name = String(params.name ?? '');
      const workspaceRoot = String(params.workspaceRoot ?? '');
      if (workspaceRoot) this.providerVault?.assertOutsideWorkspace(workspaceRoot);
      return this.orchestrator.registerProject(name, workspaceRoot);
    });

    this.registerMethod('project.list', async () => this.orchestrator.listProjects());

    this.registerMethod('project.rename', (params): ProjectRenameRpcResult => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const name = readRpcRequiredString(params, 'name');
      return this.orchestrator.renameProject(projectId, name);
    });

    this.registerMethod('project.delete', async (params): Promise<ProjectDeleteRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      if (projectId.trim() === GENERAL_WORKSPACE_PROJECT_ID) {
        throw new OrchestratorValidationError('Cannot delete the built-in general workspace.');
      }
      const project = this.orchestrator.store.getProject(projectId);
      if (project) {
        const agents = this.orchestrator.store.listProjectAgents(project.projectId);
        for (const agent of agents) {
          await this.sessionHost?.cleanupAgentSession?.(agent.agentId);
          if (agent.worktreePath) {
            try {
              await this.worktreeManager.removeWorktree({
                workspaceRoot: project.workspaceRoot,
                worktreePath: agent.worktreePath,
                ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
                force: true,
                deleteBranch: true
              });
            } catch {
              // Best-effort cleanup so a manually removed worktree never blocks project deletion.
            }
          }
        }
      }
      const deleted = this.orchestrator.deleteProject(projectId);
      return { ok: deleted, projectId };
    });

    this.registerMethod(
      'project.inspectGit',
      async (params): Promise<ProjectInspectGitRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        return this.orchestrator.inspectProjectGit(projectId);
      }
    );

    this.registerMethod('agent.create', async (params) => {
      const createParams: CreateAgentParams = {
        ...(params as unknown as CreateAgentParams)
      };
      const baseBranch = readRpcOptionalString(params, 'baseBranch')?.trim() || undefined;
      const reasoningEffort = readRpcOptionalReasoningEffort(params);
      const permissionMode = readRpcOptionalPermissionMode(params);
      if (baseBranch !== undefined) {
        createParams.baseBranch = baseBranch;
      }
      if (reasoningEffort !== undefined) {
        createParams.reasoningEffort = reasoningEffort;
      }
      if (permissionMode !== undefined) {
        createParams.permissionMode = permissionMode;
      }

      if (
        createParams.isolationMode === 'git_worktree' &&
        (!createParams.worktreePath || !createParams.worktreePath.trim()) &&
        typeof createParams.projectId === 'string' &&
        createParams.projectId.trim().length > 0
      ) {
        const project = await this.orchestrator.getProject(createParams.projectId);
        if (project) {
          const gitInfo = await inspectGitRepository(project.workspaceRoot);
          if (!gitInfo.isGitRepo || gitInfo.worktreeSupported === false || gitInfo.branches.length === 0) {
            throw new OrchestratorValidationError(
              'Cannot enable git_worktree isolation: workspace must be a Git repository root with at least one commit.'
            );
          }
          const rawAlias = `${createParams.displayName ?? 'agent'}-${randomUUID().slice(0, 6)}`;
          const safeAlias = /[a-zA-Z0-9]/.test(rawAlias)
            ? rawAlias
            : `agent-${randomUUID().slice(0, 8)}`;
          try {
            const wt = await this.worktreeManager.createWorktree({
              projectId: project.projectId,
              workspaceRoot: project.workspaceRoot,
              alias: safeAlias,
              baseRef: baseBranch ?? gitInfo.currentBranch
            });
            createParams.worktreePath = wt.worktreePath;
            createParams.worktreeBranch = wt.branchName;
            if (!createParams.baseBranch && gitInfo.currentBranch) {
              createParams.baseBranch = gitInfo.currentBranch;
            }
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new OrchestratorValidationError(
              `Failed to provision git_worktree isolation: ${detail}`
            );
          }
        }
      }

      if (typeof createParams.worktreePath === 'string' && createParams.worktreePath) {
        this.providerVault?.assertOutsideWorkspace(createParams.worktreePath);
      }
      const created = await this.orchestrator.createAgent(createParams);
      if (reasoningEffort !== undefined) {
        this.sessionHost?.setAgentReasoningEffort?.(created.agentId, reasoningEffort);
      }
      return created;
    });

    this.registerMethod('agent.list', async (params) => {
      const projectId = String(params.projectId ?? '');
      return this.orchestrator.listProjectAgents(projectId);
    });

    this.registerMethod('agent.updateState', async (params) => {
      const agentId = String(params.agentId ?? '');
      const lifecycleState = String(params.lifecycleState ?? '') as AgentLifecycleState;
      return this.orchestrator.updateAgentLifecycleState(agentId, lifecycleState);
    });

    this.registerMethod('agent.updateConfig', async (params): Promise<AgentInstanceSummary> => {
      const agentId = readRpcRequiredString(params, 'agentId');
      const displayName = readRpcOptionalString(params, 'displayName');
      const rawEngineType = readRpcOptionalString(params, 'engineType');
      if (
        rawEngineType !== undefined &&
        !VALID_AGENT_ENGINE_TYPES.has(rawEngineType as AgentEngineType)
      ) {
        throw new OrchestratorValidationError(
          `RPC parameter "engineType" must be native|bridge:opencode|bridge:codex, got "${rawEngineType}".`
        );
      }
      const modelId = readRpcOptionalString(params, 'modelId');
      const rawIsolationMode = readRpcOptionalString(params, 'isolationMode');
      if (
        rawIsolationMode !== undefined &&
        !VALID_ISOLATION_MODES.has(rawIsolationMode as WorkspaceIsolationMode)
      ) {
        throw new OrchestratorValidationError(
          `RPC parameter "isolationMode" must be shared_tree|git_worktree, got "${rawIsolationMode}".`
        );
      }
      const reasoningEffort = readRpcOptionalReasoningEffort(params);
      const permissionMode = readRpcOptionalPermissionMode(params);
      const forceWorktreeRemoval = readRpcOptionalBoolean(params, 'forceWorktreeRemoval') ?? false;

      const existing = this.orchestrator.store.getAgent(agentId);
      if (!existing) {
        throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
      }

      let provisionedWorktree: { worktreePath: string; branchName: string } | undefined;
      let shouldClearWorktree = false;

      if (rawIsolationMode === 'git_worktree' && !existing.worktreePath) {
        const project = this.orchestrator.store.getProject(existing.projectId);
        if (!project) {
          throw new OrchestratorNotFoundError(`Project not found: ${existing.projectId}`);
        }
        const gitInfo = await inspectGitRepository(project.workspaceRoot);
        if (!gitInfo.isGitRepo || gitInfo.worktreeSupported === false || gitInfo.branches.length === 0) {
          throw new OrchestratorValidationError(
            'Cannot switch agent to git_worktree isolation: workspace must be a Git repository root with at least one commit.'
          );
        }
        const rawAlias = `${displayName ?? existing.displayName}-${randomUUID().slice(0, 6)}`;
        const safeAlias = /[a-zA-Z0-9]/.test(rawAlias)
          ? rawAlias
          : `agent-${randomUUID().slice(0, 8)}`;
        try {
          const wt = await this.worktreeManager.createWorktree({
            projectId: project.projectId,
            workspaceRoot: project.workspaceRoot,
            alias: safeAlias,
            baseRef: existing.baseBranch ?? gitInfo.currentBranch
          });
          this.providerVault?.assertOutsideWorkspace(wt.worktreePath);
          provisionedWorktree = {
            worktreePath: wt.worktreePath,
            branchName: wt.branchName
          };
        } catch (err) {
          if (err instanceof OrchestratorValidationError) {
            throw err;
          }
          const detail = err instanceof Error ? err.message : String(err);
          throw new OrchestratorValidationError(
            `Failed to provision git_worktree isolation: ${detail}`
          );
        }
      } else if (rawIsolationMode === 'shared_tree' && existing.worktreePath) {
        const project = this.orchestrator.store.getProject(existing.projectId);
        if (project) {
          if (!forceWorktreeRemoval) {
            const safety = await this.worktreeManager.inspectWorktreeSafety({
              workspaceRoot: project.workspaceRoot,
              worktreePath: existing.worktreePath,
              ...(existing.worktreeBranch ? { branchName: existing.worktreeBranch } : {}),
              ...(existing.baseBranch ? { baseRef: existing.baseBranch } : {})
            });
            if (safety.hasUncommittedChanges || safety.unmergedCommitCount > 0) {
              const reasons: string[] = [];
              if (safety.hasUncommittedChanges) {
                const preview = safety.dirtyFiles.slice(0, 5).join(', ');
                const extra =
                  safety.dirtyFiles.length > 5
                    ? ` (+${safety.dirtyFiles.length - 5} more)`
                    : '';
                reasons.push(`${safety.dirtyFiles.length} uncommitted file(s): ${preview}${extra}`);
              }
              if (safety.unmergedCommitCount > 0) {
                const baseLabel = safety.baseRefUsed ?? existing.baseBranch ?? 'HEAD';
                reasons.push(
                  `${safety.unmergedCommitCount} unmerged commit(s) ahead of "${baseLabel}"`
                );
              }
              throw new OrchestratorValidationError(
                `Refusing to remove dirty git worktree "${existing.worktreePath}" when switching to shared_tree (${reasons.join('; ')}). Commit, merge, or stash your changes first, or retry with forceWorktreeRemoval: true to discard them.`
              );
            }
          }
          try {
            await this.worktreeManager.removeWorktree({
              workspaceRoot: project.workspaceRoot,
              worktreePath: existing.worktreePath,
              ...(existing.worktreeBranch ? { branchName: existing.worktreeBranch } : {}),
              force: forceWorktreeRemoval,
              deleteBranch: true
            });
          } catch (err) {
            if (!forceWorktreeRemoval) {
              const detail = err instanceof Error ? err.message : String(err);
              if (!/is not registered under project repo|not a Git repository/i.test(detail)) {
                throw new OrchestratorValidationError(
                  `Failed to safely remove git worktree when switching to shared_tree: ${detail}`
                );
              }
            }
          }
        }
        shouldClearWorktree = true;
      }

      let updated = this.orchestrator.updateAgentConfig({
        agentId,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(rawEngineType !== undefined ? { engineType: rawEngineType as AgentEngineType } : {}),
        ...(modelId !== undefined ? { modelId } : {}),
        ...(rawIsolationMode !== undefined
          ? { isolationMode: rawIsolationMode as WorkspaceIsolationMode }
          : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {})
      });

      if (provisionedWorktree) {
        updated = await this.orchestrator.updateAgentWorktree(agentId, {
          isolationMode: 'git_worktree',
          worktreePath: provisionedWorktree.worktreePath,
          worktreeBranch: provisionedWorktree.branchName
        });
      } else if (shouldClearWorktree) {
        updated = await this.orchestrator.updateAgentWorktree(agentId, {
          isolationMode: 'shared_tree',
          worktreePath: null,
          worktreeBranch: null
        });
      }

      if (modelId !== undefined) {
        this.sessionHost?.clearAgentModelProfile?.(updated.agentId);
      }
      if (reasoningEffort !== undefined) {
        this.sessionHost?.setAgentReasoningEffort?.(updated.agentId, reasoningEffort);
      }
      return updated;
    });

    this.registerMethod('agent.delete', async (params): Promise<AgentDeleteRpcResult> => {
      const agentId = readRpcRequiredString(params, 'agentId');
      const existingAgent = this.orchestrator.store.getAgent(agentId);
      const project = existingAgent
        ? this.orchestrator.store.getProject(existingAgent.projectId)
        : undefined;
      await this.sessionHost?.cleanupAgentSession?.(agentId);
      if (existingAgent?.worktreePath && project) {
        try {
          await this.worktreeManager.removeWorktree({
            workspaceRoot: project.workspaceRoot,
            worktreePath: existingAgent.worktreePath,
            ...(existingAgent.worktreeBranch ? { branchName: existingAgent.worktreeBranch } : {}),
            force: true,
            deleteBranch: true
          });
        } catch {
          // Best-effort cleanup so a manually removed worktree never blocks agent deletion.
        }
      }
      const deleted = this.orchestrator.deleteAgent(agentId);
      return { ok: deleted, agentId };
    });

    this.registerMethod('agent.fork', async (params): Promise<AgentInstanceSummary> => {
      const agentId = readRpcRequiredString(params, 'agentId');
      const upToMessageId = readRpcOptionalString(params, 'upToMessageId');
      const displayName = readRpcOptionalString(params, 'displayName');
      const forkParams: AgentForkRpcParams = {
        agentId,
        ...(upToMessageId !== undefined ? { upToMessageId } : {}),
        ...(displayName !== undefined ? { displayName } : {})
      };
      if (this.sessionHost?.forkAgent) {
        return this.sessionHost.forkAgent(forkParams);
      }
      throw new OrchestratorValidationError('agent.fork requires an active session host.');
    });

    this.registerMethod('agent.snapshot', async (params) => {
      const agentId = String(params.agentId ?? '');
      const snapshot = await this.orchestrator.buildGroupSnapshotForAgent(agentId);
      return { snapshot: snapshot ?? null };
    });

    this.registerMethod('collab.formOrUpdateGroup', async (params) =>
      this.orchestrator.formOrUpdateCollabGroup(params as unknown as FormOrUpdateCollabGroupParams)
    );

    this.registerMethod('collab.listGroups', async (params) => {
      const projectId = String(params.projectId ?? '');
      const status =
        params.status === 'active' || params.status === 'archived' ? params.status : undefined;
      return this.orchestrator.listProjectCollabGroups(projectId, status);
    });

    this.registerMethod('collab.listMembers', async (params) => {
      const groupId = String(params.groupId ?? '');
      return this.orchestrator.listCollabGroupMembers(groupId);
    });

    this.registerMethod('collab.createTask', async (params) =>
      this.orchestrator.createTask(params as unknown as CreateTaskParams)
    );

    this.registerMethod('collab.updateTaskStatus', async (params) =>
      this.orchestrator.updateTaskStatus(params as unknown as UpdateTaskStatusParams)
    );

    this.registerMethod('collab.listTasks', async (params) => {
      const groupId = String(params.groupId ?? '');
      return this.orchestrator.listGroupTasks(groupId);
    });

    this.registerMethod('collab.postBoard', async (params) =>
      this.orchestrator.postBoardMessage(params as unknown as PostBoardMessageParams)
    );

    this.registerMethod('collab.readUnreadBoard', async (params) => {
      const groupId = String(params.groupId ?? '');
      const agentId = String(params.agentId ?? '');
      const advanceCursor = params.advanceCursor !== false;
      return this.orchestrator.readUnreadBoardMessages(groupId, agentId, advanceCursor);
    });

    this.registerMethod('collab.listBoardMessages', (params) => {
      const groupId = readRpcRequiredString(params, 'groupId');
      const afterSeq = readRpcOptionalFiniteNumber(params, 'afterSeq');
      const limit = readRpcOptionalFiniteNumber(params, 'limit');
      return this.orchestrator.listGroupBoardMessages(groupId, {
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(limit !== undefined ? { limit } : {})
      });
    });

    this.registerMethod('collab.checkStalledGroups', async (params) => {
      const projectId = typeof params.projectId === 'string' ? params.projectId : undefined;
      return this.watchdog.checkStalledGroups(projectId);
    });

    this.registerMethod('session.subscribe', (params): SessionSubscribeRpcResult => {
      const projectId = String(params.projectId ?? '');
      const lastSeenSeq = typeof params.lastSeenSeq === 'number' ? params.lastSeenSeq : 0;
      const limit = typeof params.limit === 'number' ? params.limit : undefined;
      const events = this.orchestrator.listEventsSince(projectId, lastSeenSeq, limit);
      const latestSeq = this.orchestrator.getLatestEventSeq(projectId);
      return {
        projectId,
        lastSeenSeq,
        latestSeq,
        events
      };
    });

    this.registerMethod('session.getHistory', (params): SessionGetHistoryRpcResult => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcRequiredString(params, 'agentId');
      const limit = readRpcOptionalFiniteNumber(params, 'limit');
      const rawPending = this.sessionHost?.listPendingApprovals?.({
        projectId,
        agentId
      });
      const livePendingApprovals: PersistedPendingApproval[] | undefined = rawPending?.map(
        (item) => ({
          callId: item.callId,
          projectId: item.projectId,
          agentId: item.agentId,
          runId: item.runId,
          toolName: item.toolName,
          args: { ...item.args },
          requestedAt: item.requestedAt ?? Date.now()
        })
      );
      const livePendingChoices = this.sessionHost?.listPendingChoices?.({
        projectId,
        agentId
      });
      const history = this.orchestrator.getAgentHistory(projectId, agentId, {
        ...(limit !== undefined ? { limit: Math.floor(limit) } : {}),
        ...(livePendingApprovals !== undefined ? { livePendingApprovals } : {})
      });
      return {
        ...history,
        ...(livePendingChoices && livePendingChoices.length > 0
          ? { pendingChoices: [...livePendingChoices] }
          : {})
      };
    });

    this.registerMethod('swarm.getSession', (params): SwarmGetSessionRpcResult => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcRequiredString(params, 'agentId');
      const swarm = this.swarmEngine?.getSessionForAgent(projectId, agentId) ?? null;
      return { swarm };
    });

    this.registerMethod('swarm.stopAll', async (params): Promise<SwarmStopAllRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const coordinatorAgentId = readRpcRequiredString(params, 'coordinatorAgentId');
      if (!this.swarmEngine) {
        return { ok: false, swarm: null };
      }
      const swarm = await this.swarmEngine.stopAll(projectId, coordinatorAgentId);
      return {
        ok: swarm !== null,
        swarm
      };
    });

    this.registerMethod('swarm.getWorkerMessages', (params): SwarmGetWorkerMessagesRpcResult => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const workerAgentId = readRpcRequiredString(params, 'workerAgentId');
      const limit = readRpcOptionalFiniteNumber(params, 'limit');
      const history = this.orchestrator.getAgentHistory(projectId, workerAgentId, {
        ...(limit !== undefined ? { limit: Math.floor(limit) } : {})
      });
      return {
        workerAgentId,
        messages: history.messages
      };
    });

    const sessionHost = this.sessionHost;
    if (sessionHost) {
      this.registerMethod('session.send', async (params): Promise<SessionSendRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcRequiredString(params, 'agentId');
        const prompt = readRpcRequiredString(params, 'prompt');
        const runId = readRpcOptionalString(params, 'runId');
        const clientMessageId = readRpcOptionalString(params, 'clientMessageId');
        const activeSubPath = readRpcOptionalString(params, 'activeSubPath');
        const compactFocus = readRpcOptionalString(params, 'compactFocus');
        const reasoningEffort = readRpcOptionalReasoningEffort(params);
        const permissionMode = readRpcOptionalPermissionMode(params);

        let swarmMode: boolean | undefined;
        if (params.swarmMode !== undefined && params.swarmMode !== null) {
          if (typeof params.swarmMode !== 'boolean') {
            throw new OrchestratorValidationError('RPC parameter "swarmMode" must be a boolean.');
          }
          swarmMode = params.swarmMode;
        }

        let hardConstraints: string[] | undefined;
        if (params.hardConstraints !== undefined && params.hardConstraints !== null) {
          if (
            !Array.isArray(params.hardConstraints) ||
            !params.hardConstraints.every((item): item is string => typeof item === 'string')
          ) {
            throw new OrchestratorValidationError(
              'RPC parameter "hardConstraints" must be an array of strings.'
            );
          }
          hardConstraints = params.hardConstraints;
        }

        const sendParams: SessionSendRpcParams = {
          projectId,
          agentId,
          prompt,
          ...(runId !== undefined ? { runId } : {}),
          ...(clientMessageId !== undefined ? { clientMessageId } : {}),
          ...(hardConstraints !== undefined ? { hardConstraints } : {}),
          ...(activeSubPath !== undefined ? { activeSubPath } : {}),
          ...(compactFocus !== undefined ? { compactFocus } : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          ...(swarmMode !== undefined ? { swarmMode } : {})
        };
        return sessionHost.sendPrompt(sendParams);
      });

      if (sessionHost.rewindToMessage) {
        const rewindFn = sessionHost.rewindToMessage.bind(sessionHost);
        this.registerMethod(
          'session.rewindToMessage',
          async (params): Promise<SessionRewindToMessageRpcResult> => {
            const agentId = readRpcRequiredString(params, 'agentId');
            const messageId = readRpcRequiredString(params, 'messageId');
            const projectId = readRpcOptionalString(params, 'projectId');
            return rewindFn({
              agentId,
              messageId,
              ...(projectId !== undefined ? { projectId } : {})
            });
          }
        );
      }

      if (sessionHost.answerUserChoice) {
        const answerUserChoice = sessionHost.answerUserChoice.bind(sessionHost);
        this.registerMethod(
          'session.answerChoice',
          async (params): Promise<SessionAnswerChoiceRpcResult> => {
            const projectId = readRpcRequiredString(params, 'projectId');
            const agentId = readRpcRequiredString(params, 'agentId');
            const runId = readRpcRequiredString(params, 'runId');
            const callId = readRpcRequiredString(params, 'callId');
            const selectedOptionIds = readRpcOptionalStringArray(params, 'selectedOptionIds') ?? [];
            const customText = readRpcOptionalString(params, 'customText');
            let cancelled: boolean | undefined;
            if (params.cancelled !== undefined && params.cancelled !== null) {
              if (typeof params.cancelled !== 'boolean') {
                throw new OrchestratorValidationError(
                  'RPC parameter "cancelled" must be a boolean.'
                );
              }
              cancelled = params.cancelled;
            }
            const answerParams: SessionAnswerChoiceRpcParams = {
              projectId,
              agentId,
              runId,
              callId,
              selectedOptionIds,
              ...(customText !== undefined ? { customText } : {}),
              ...(cancelled !== undefined ? { cancelled } : {})
            };
            return answerUserChoice(answerParams);
          }
        );
      }

      this.registerMethod(
        'session.approveTool',
        async (params): Promise<SessionApproveToolRpcResult> => {
          const projectId = readRpcRequiredString(params, 'projectId');
          const agentId = readRpcRequiredString(params, 'agentId');
          const runId = readRpcRequiredString(params, 'runId');
          const callId = readRpcRequiredString(params, 'callId');
          if (typeof params.approved !== 'boolean') {
            throw new OrchestratorValidationError('RPC parameter "approved" must be a boolean.');
          }
          const feedback = readRpcOptionalString(params, 'feedback');
          let rememberForSession: boolean | undefined;
          if (params.rememberForSession !== undefined && params.rememberForSession !== null) {
            if (typeof params.rememberForSession !== 'boolean') {
              throw new OrchestratorValidationError(
                'RPC parameter "rememberForSession" must be a boolean.'
              );
            }
            rememberForSession = params.rememberForSession;
          }

          const approveParams: SessionApproveToolRpcParams = {
            projectId,
            agentId,
            runId,
            callId,
            approved: params.approved,
            ...(feedback !== undefined ? { feedback } : {}),
            ...(rememberForSession !== undefined ? { rememberForSession } : {})
          };
          return sessionHost.resolveToolApproval(approveParams);
        }
      );

      this.registerMethod('session.abort', async (params): Promise<SessionAbortRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcRequiredString(params, 'agentId');
        const runId = readRpcOptionalString(params, 'runId');
        const abortParams: SessionAbortRpcParams = {
          projectId,
          agentId,
          ...(runId !== undefined ? { runId } : {})
        };
        return sessionHost.abortAgent(abortParams);
      });

      if (sessionHost.runSideChat) {
        const runSideChat = sessionHost.runSideChat.bind(sessionHost);
        this.registerMethod(
          'session.sideChat',
          async (params): Promise<SessionSideChatRpcResult> => {
            const projectId = readRpcRequiredString(params, 'projectId');
            const parentAgentId = readRpcRequiredString(params, 'parentAgentId');
            const prompt = readRpcRequiredString(params, 'prompt');
            const modelId = readRpcOptionalString(params, 'modelId');
            const reasoningEffort = readRpcOptionalReasoningEffort(params);

            let history: SideChatMessageItem[] | undefined;
            if (params.history !== undefined && params.history !== null) {
              if (!Array.isArray(params.history)) {
                throw new OrchestratorValidationError(
                  'RPC parameter "history" must be an array of { role, text } messages.'
                );
              }
              history = params.history.map((entry, idx) => {
                if (
                  !isRecord(entry) ||
                  (entry.role !== 'user' && entry.role !== 'assistant') ||
                  typeof entry.text !== 'string'
                ) {
                  throw new OrchestratorValidationError(
                    `RPC parameter "history[${idx}]" must have role user|assistant and string text.`
                  );
                }
                return {
                  role: entry.role,
                  text: entry.text
                };
              });
            }

            const sideChatParams: SessionSideChatRpcParams = {
              projectId,
              parentAgentId,
              prompt,
              ...(history !== undefined ? { history } : {}),
              ...(modelId !== undefined && modelId.trim().length > 0
                ? { modelId: modelId.trim() }
                : {}),
              ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
            };
            return runSideChat(sideChatParams);
          }
        );
      }
    }

    const resolveWorkspaceRootForRpc = (projectId: string, agentId?: string): string => {
      const project = this.orchestrator.store.getProject(projectId);
      if (!project) {
        throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
      }
      if (agentId !== undefined && agentId.trim().length > 0) {
        const trimmedAgentId = agentId.trim();
        const agent = this.orchestrator.store.getAgent(trimmedAgentId);
        if (!agent) {
          throw new OrchestratorNotFoundError(`Agent not found: ${trimmedAgentId}`);
        }
        if (agent.projectId !== projectId) {
          throw new CrossProjectIsolationError(
            `Agent "${trimmedAgentId}" belongs to project "${agent.projectId}", not "${projectId}".`
          );
        }
        if (agent.worktreePath && agent.worktreePath.trim().length > 0) {
          return agent.worktreePath;
        }
      }
      return project.workspaceRoot;
    };

    this.registerMethod(
      'workspace.listTree',
      async (params): Promise<WorkspaceListTreeRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcOptionalString(params, 'agentId');
        const subPath = readRpcOptionalString(params, 'subPath');
        const depth = readRpcOptionalFiniteNumber(params, 'depth');
        const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
        return listWorkspaceTree(workspaceRoot, {
          ...(subPath !== undefined ? { subPath } : {}),
          ...(depth !== undefined ? { depth } : {})
        });
      }
    );

    this.registerMethod(
      'workspace.readFile',
      async (params): Promise<WorkspaceReadFileRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcOptionalString(params, 'agentId');
        const filePath = readRpcRequiredString(params, 'path');
        const maxBytes = readRpcOptionalFiniteNumber(params, 'maxBytes');
        const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
        return readWorkspaceFile(workspaceRoot, filePath, {
          ...(maxBytes !== undefined ? { maxBytes } : {})
        });
      }
    );

    this.registerMethod(
      'workspace.gitDiff',
      async (params): Promise<WorkspaceGitDiffRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcOptionalString(params, 'agentId');
        const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
        return inspectWorkspaceGitDiff(workspaceRoot);
      }
    );

    this.registerMethod(
      'workspace.runCommand',
      async (params): Promise<WorkspaceRunCommandRpcResult> => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const agentId = readRpcOptionalString(params, 'agentId');
        const command = readRpcRequiredString(params, 'command');
        const timeoutMs = readRpcOptionalFiniteNumber(params, 'timeoutMs');
        const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
        return runWorkspaceTerminalCommand(workspaceRoot, command, {
          ...(timeoutMs !== undefined ? { timeoutMs } : {})
        });
      }
    );

    if (this.generalWorkspaceRoot) {
      const generalRoot = this.generalWorkspaceRoot;
      this.registerMethod('chat.createStandalone', async (params): Promise<AgentInstanceSummary> => {
        const rawDisplayName = readRpcOptionalString(params, 'displayName');
        const displayName =
          rawDisplayName && rawDisplayName.trim().length > 0 ? rawDisplayName.trim() : 'New Chat';
        const rawEngineType = readRpcOptionalString(params, 'engineType');
        if (
          rawEngineType !== undefined &&
          !VALID_AGENT_ENGINE_TYPES.has(rawEngineType as AgentEngineType)
        ) {
          throw new OrchestratorValidationError(
            `RPC parameter "engineType" must be native|bridge:opencode|bridge:codex, got "${rawEngineType}".`
          );
        }
        const engineType = (rawEngineType as AgentEngineType | undefined) ?? 'native';
        const rawModelId = readRpcOptionalString(params, 'modelId');
        const configuredEnabled = this.runtimeSettings
          ?.listConfiguredModels()
          .find((item) => item.enabled);
        const defaultModelId =
          configuredEnabled?.modelId ?? this.modelRegistry?.list()[0]?.id ?? 'gpt-4.1';
        const modelId =
          rawModelId && rawModelId.trim().length > 0 ? rawModelId.trim() : defaultModelId;
        const reasoningEffort = readRpcOptionalReasoningEffort(params);
        const permissionMode = readRpcOptionalPermissionMode(params);

        const generalProject = await this.orchestrator.ensureGeneralWorkspace(generalRoot);
        const created = await this.orchestrator.createAgent({
          projectId: generalProject.projectId,
          displayName,
          engineType,
          modelId,
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {})
        });
        if (reasoningEffort !== undefined) {
          this.sessionHost?.setAgentReasoningEffort?.(created.agentId, reasoningEffort);
        }
        return created;
      });
    }

    if (sessionHost?.listBridgeStatuses) {
      const listStatuses = sessionHost.listBridgeStatuses.bind(sessionHost);
      this.registerMethod('bridge.listStatus', async (): Promise<BridgeListStatusRpcResult> => ({
        bridges: await listStatuses()
      }));
    }

    if (this.configureBridgeFn) {
      const configureBridge = this.configureBridgeFn;
      this.registerMethod('bridge.configure', async (params): Promise<BridgeStatusSummary> => {
        const rawEngine = readRpcRequiredString(params, 'engineType');
        if (!VALID_BRIDGED_ENGINES.has(rawEngine as StoredBridgeEngineType)) {
          throw new OrchestratorValidationError(
            `RPC parameter "engineType" must be bridge:codex|bridge:opencode, got "${rawEngine}".`
          );
        }
        if (typeof params.enabled !== 'boolean') {
          throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
        }
        const binaryPath = readRpcOptionalString(params, 'binaryPath');
        const endpointUrl = readRpcOptionalString(params, 'endpointUrl');
        let model: string | null | undefined;
        if (params.model !== undefined) {
          if (params.model === null) {
            model = null;
          } else if (typeof params.model === 'string') {
            const trimmed = params.model.trim();
            model = trimmed.length > 0 ? trimmed : null;
          } else {
            throw new OrchestratorValidationError('RPC parameter "model" must be a string or null.');
          }
        }
        const reasoningEffort = readRpcOptionalReasoningEffort(params);
        let fallbackModelId: string | null | undefined;
        if (params.fallbackModelId !== undefined) {
          if (params.fallbackModelId === null) {
            fallbackModelId = null;
          } else if (typeof params.fallbackModelId === 'string') {
            const trimmed = params.fallbackModelId.trim();
            fallbackModelId = trimmed.length > 0 ? trimmed : null;
          } else {
            throw new OrchestratorValidationError(
              'RPC parameter "fallbackModelId" must be a string or null.'
            );
          }
        }
        let probeNow: boolean | undefined;
        if (params.probeNow !== undefined && params.probeNow !== null) {
          if (typeof params.probeNow !== 'boolean') {
            throw new OrchestratorValidationError('RPC parameter "probeNow" must be a boolean.');
          }
          probeNow = params.probeNow;
        }

        const configParams: BridgeConfigureRpcParams = {
          engineType: rawEngine as StoredBridgeEngineType,
          enabled: params.enabled,
          ...(binaryPath !== undefined && binaryPath.trim().length > 0
            ? { binaryPath: binaryPath.trim() }
            : {}),
          ...(endpointUrl !== undefined && endpointUrl.trim().length > 0
            ? { endpointUrl: endpointUrl.trim() }
            : {}),
          ...(model !== undefined ? { model } : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
          ...(probeNow !== undefined ? { probeNow } : {})
        };
        return configureBridge(configParams);
      });
    }

    this.registerMethod(
      'provider.fetchModels',
      async (params): Promise<ProviderFetchModelsRpcResult> => {
        const provider = requireProvider(params.provider);
        const providerId = normalizeProviderId(params.providerId);
        const rawKey = readRpcOptionalString(params, 'apiKey')?.trim();
        const rawBaseUrl = readRpcOptionalString(params, 'baseUrl')?.trim();
        const fallbackCred = providerId
          ? this.providerVault?.resolveRawCredential(provider, providerId)
          : this.providerVault?.resolveRawCredential(provider);
        const apiKey = rawKey && rawKey.length > 0 ? rawKey : fallbackCred?.apiKey;
        if (!apiKey) {
          throw new OrchestratorValidationError(
            `No API key provided or saved for provider "${providerId ?? provider}".`
          );
        }
        const baseUrl =
          rawBaseUrl && rawBaseUrl.length > 0 ? rawBaseUrl : fallbackCred?.baseUrl;
        const effectiveProviderId =
          providerId ??
          inferProviderAccountId({
            provider,
            ...(baseUrl !== undefined ? { baseUrl } : {})
          });

        let fetchedResult: ProviderFetchModelsRpcResult;
        try {
          fetchedResult = await this.fetchProviderModelsImpl({
            provider,
            providerId: effectiveProviderId,
            apiKey,
            ...(baseUrl !== undefined ? { baseUrl } : {})
          });
        } catch (err) {
          const statusCode = err instanceof ProviderHttpError ? err.statusCode : undefined;
          const rawMsg = err instanceof Error ? err.message : String(err);
          const scrubbedMsg = redactKeyFragments(rawMsg);
          if ((statusCode === 401 || statusCode === 403) && this.providerVault) {
            await this.providerVault
              .markAccountInvalid(provider, scrubbedMsg, providerId ?? effectiveProviderId)
              .catch(() => {});
          }
          if (err instanceof Error && scrubbedMsg !== err.message) {
            err.message = scrubbedMsg;
          }
          throw err;
        }

        const stampedModels = fetchedResult.models.map((item) => ({
          ...item,
          providerId: effectiveProviderId
        }));
        const stampedResult: ProviderFetchModelsRpcResult = {
          ...fetchedResult,
          providerId: effectiveProviderId,
          models: stampedModels
        };

        // When live remote `/models` verification succeeds:
        // - If user supplied an explicit API key, auto-persist it as `verified`.
        // - Otherwise mark the saved vault account as `verified`.
        if (fetchedResult.source === 'remote' && this.providerVault) {
          try {
            if (rawKey && rawKey.length > 0) {
              for (const project of this.orchestrator.store.listProjects()) {
                this.providerVault.assertOutsideWorkspace(project.workspaceRoot);
                for (const agent of this.orchestrator.store.listProjectAgents(project.projectId)) {
                  if (agent.worktreePath) {
                    this.providerVault.assertOutsideWorkspace(agent.worktreePath);
                  }
                }
              }
              await this.providerVault.setCredential(
                {
                  provider,
                  ...(providerId ? { providerId } : {}),
                  apiKey: rawKey,
                  ...(baseUrl !== undefined ? { baseUrl } : {})
                },
                { verificationStatus: 'verified' }
              );
            } else {
              await this.providerVault.markAccountVerified(
                provider,
                providerId ?? effectiveProviderId
              );
            }
          } catch {
            // Do not fail model listing if vault persistence encounters a workspace boundary conflict.
          }
        }

        // Automatically refresh server-published capability/window metadata for already-saved models
        // so re-fetching updates existing entries without wiping user enablement or customized sweet spots.
        if (this.runtimeSettings && this.modelRegistry) {
          for (const fetched of stampedModels) {
            const existingCfg = this.runtimeSettings.getConfiguredModel(fetched.id);
            if (!existingCfg || existingCfg.provider !== fetched.provider) {
              continue;
            }
            const existingProviderId = inferProviderAccountId({
              provider: existingCfg.provider,
              providerId: existingCfg.providerId,
              dialect: existingCfg.dialect,
              baseUrl: existingCfg.baseUrl,
              modelId: existingCfg.modelId
            });
            if (existingProviderId !== effectiveProviderId) {
              continue;
            }
            const nextMaxContext = fetched.maxContextWindow;
            const nextMaxOutput = fetched.maxOutputTokens;
            const outputReserve = computeOutputReserve({ maxOutputTokens: nextMaxOutput });
            const minValidEffective = Math.min(nextMaxContext, outputReserve + 4_096);
            const shouldRecomputeEffective =
              nextMaxContext > existingCfg.maxContextWindow ||
              (existingCfg.effectiveContextLimitCustomized !== true &&
                existingCfg.effectiveContextLimit < fetched.effectiveContextLimit);
            const rawNextEffective = shouldRecomputeEffective
              ? computeDefaultEffectiveContextLimit(nextMaxContext, nextMaxOutput)
              : existingCfg.effectiveContextLimit;
            const nextEffective = Math.min(
              nextMaxContext,
              Math.max(minValidEffective, rawNextEffective)
            );
            const preserveManualThinking = existingCfg.thinkingMetadataSource === 'manual';
            const nextThinkingSupport = preserveManualThinking
              ? existingCfg.thinkingSupport
              : (fetched.thinkingSupport ?? existingCfg.thinkingSupport);
            const nextSupportedEfforts = preserveManualThinking
              ? existingCfg.supportedReasoningEfforts
              : nextThinkingSupport === 'effort_levels'
                ? (fetched.supportedReasoningEfforts ?? existingCfg.supportedReasoningEfforts)
                : undefined;
            const nextDefaultEffort = preserveManualThinking
              ? existingCfg.defaultReasoningEffort
              : nextThinkingSupport === 'effort_levels'
                ? (fetched.defaultReasoningEffort ?? existingCfg.defaultReasoningEffort)
                : undefined;
            const nextThinkingMetadataSource: ThinkingMetadataSource | undefined =
              preserveManualThinking
                ? 'manual'
                : (fetched.thinkingMetadataSource ?? existingCfg.thinkingMetadataSource);

            const refreshedItem: ProviderModelConfigItem = {
              ...existingCfg,
              providerId: existingProviderId,
              displayName: fetched.displayName || existingCfg.displayName,
              dialect: fetched.dialect,
              maxContextWindow: nextMaxContext,
              effectiveContextLimit: nextEffective,
              maxOutputTokens: nextMaxOutput,
              ...(nextThinkingSupport !== undefined ? { thinkingSupport: nextThinkingSupport } : {}),
              ...(nextSupportedEfforts !== undefined
                ? { supportedReasoningEfforts: [...nextSupportedEfforts] }
                : { supportedReasoningEfforts: undefined }),
              ...(nextDefaultEffort !== undefined
                ? { defaultReasoningEffort: nextDefaultEffort }
                : { defaultReasoningEffort: undefined }),
              ...(nextThinkingMetadataSource !== undefined
                ? { thinkingMetadataSource: nextThinkingMetadataSource }
                : {})
            };

            const existingProfile = this.modelRegistry.get(fetched.id);
            const refreshedProfile: ModelProfile = {
              id: refreshedItem.modelId,
              displayName: refreshedItem.displayName,
              provider: refreshedItem.provider,
              providerId: existingProviderId,
              dialect: refreshedItem.dialect,
              maxContextWindow: refreshedItem.maxContextWindow,
              effectiveContextLimit: refreshedItem.effectiveContextLimit,
              maxOutputTokens: refreshedItem.maxOutputTokens,
              capabilities: {
                tools: existingProfile?.capabilities.tools ?? true,
                thinking: (nextThinkingSupport ?? 'none') !== 'none',
                vision:
                  existingProfile?.capabilities.vision ??
                  (refreshedItem.provider === 'anthropic' || refreshedItem.provider === 'gemini'),
                promptCaching: existingProfile?.capabilities.promptCaching ?? true,
                ...(nextThinkingSupport !== undefined
                  ? { thinkingSupport: nextThinkingSupport }
                  : {}),
                ...(nextSupportedEfforts !== undefined
                  ? { supportedReasoningEfforts: [...nextSupportedEfforts] }
                  : {}),
                ...(nextDefaultEffort !== undefined
                  ? { defaultReasoningEffort: nextDefaultEffort }
                  : {})
              },
              ...(existingProfile?.pricingPerMillion
                ? { pricingPerMillion: existingProfile.pricingPerMillion }
                : {}),
              trustDomain: refreshedItem.trustDomain,
              ...(refreshedItem.baseUrl !== undefined ? { baseUrl: refreshedItem.baseUrl } : {})
            };

            try {
              validateSweetSpotConfig(refreshedProfile);
              await this.runtimeSettings.upsertConfiguredModel(refreshedItem);
              this.modelRegistry.register(refreshedProfile);
            } catch {
              // Keep existing valid persisted model if newly fetched bounds are inconsistent.
            }
          }
        }

        return stampedResult;
      }
    );

    const vault = this.providerVault;
    if (vault) {
      const checkVaultLocation = () => {
        for (const project of this.orchestrator.store.listProjects()) {
          vault.assertOutsideWorkspace(project.workspaceRoot);
          for (const agent of this.orchestrator.store.listProjectAgents(project.projectId)) {
            if (agent.worktreePath) vault.assertOutsideWorkspace(agent.worktreePath);
          }
        }
      };
      this.registerMethod('provider.listCredentials', (): ProviderListCredentialsRpcResult => ({
        credentials: vault.listStatuses(),
        accounts: vault.listAccountStatuses()
      }));
      this.registerMethod(
        'provider.setCredential',
        async (params): Promise<ProviderCredentialStatus> => {
          const provider = requireProvider(params.provider);
          const providerId = normalizeProviderId(params.providerId);
          const apiKey =
            params.apiKey !== undefined ? readRpcRequiredString(params, 'apiKey') : undefined;
          let baseUrl: string | undefined;
          const hasExplicitBaseUrl = params.baseUrl !== undefined;
          if (params.baseUrl !== undefined && params.baseUrl !== null) {
            if (typeof params.baseUrl !== 'string') {
              throw new OrchestratorValidationError('RPC parameter "baseUrl" must be a string.');
            }
            const trimmed = params.baseUrl.trim();
            if (trimmed.length > 0) {
              baseUrl = trimmed;
            }
          }
          const verify = params.verify === true;
          checkVaultLocation();

          let status: ProviderCredentialStatus;
          if (apiKey === undefined) {
            status = await vault.updateAccountBaseUrl(provider, baseUrl, providerId);
          } else {
            status = await vault.setCredential({
              provider,
              ...(providerId ? { providerId } : {}),
              apiKey,
              ...(baseUrl !== undefined ? { baseUrl } : {})
            });
          }

          const effectiveProviderId =
            providerId ??
            inferProviderAccountId({
              provider,
              ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
            });

          // Propagate updated/normalized Base URL onto already-configured models for this account.
          if (hasExplicitBaseUrl && this.runtimeSettings && this.modelRegistry) {
            for (const cfg of this.runtimeSettings.listConfiguredModels()) {
              if (cfg.provider !== provider) {
                continue;
              }
              const cfgAccountId = inferProviderAccountId({
                provider: cfg.provider,
                providerId: cfg.providerId,
                dialect: cfg.dialect,
                baseUrl: cfg.baseUrl,
                modelId: cfg.modelId
              });
              if (cfgAccountId !== effectiveProviderId) {
                continue;
              }
              if ((cfg.baseUrl ?? undefined) === status.baseUrl) {
                continue;
              }
              const { baseUrl: _prevBaseUrl, ...restCfg } = cfg;
              const nextCfg: ProviderModelConfigItem = {
                ...restCfg,
                ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
              };
              await this.runtimeSettings.upsertConfiguredModel(nextCfg);
              const existingProfile = this.modelRegistry.get(cfg.modelId);
              if (existingProfile) {
                const { baseUrl: _prevProfileUrl, ...restProfile } = existingProfile;
                try {
                  this.modelRegistry.register({
                    ...restProfile,
                    ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
                  });
                } catch {
                  // Keep existing valid profile if bounds cannot be updated.
                }
              }
            }
          }

          if (verify) {
            const resolvedCred =
              apiKey !== undefined
                ? { apiKey, baseUrl: status.baseUrl }
                : (providerId
                    ? vault.resolveRawCredential(provider, providerId)
                    : vault.resolveRawCredential(provider));
            if (resolvedCred?.apiKey) {
              try {
                const check = await this.fetchProviderModelsImpl({
                  provider,
                  providerId: effectiveProviderId,
                  apiKey: resolvedCred.apiKey,
                  ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
                });
                if (check.source === 'remote') {
                  await vault.markAccountVerified(provider, providerId ?? effectiveProviderId);
                }
              } catch (err) {
                const statusCode = err instanceof ProviderHttpError ? err.statusCode : undefined;
                const scrubbed = redactKeyFragments(
                  err instanceof Error ? err.message : String(err)
                );
                if (statusCode === 401 || statusCode === 403) {
                  await vault.markAccountInvalid(
                    provider,
                    scrubbed,
                    providerId ?? effectiveProviderId
                  );
                }
                if (err instanceof Error && scrubbed !== err.message) {
                  err.message = scrubbed;
                }
                throw err;
              }
              const refreshed = providerId
                ? vault.listAccountStatuses().find((entry) => entry.providerId === providerId)
                : vault.listStatuses().find((entry) => entry.provider === provider);
              if (refreshed) {
                status = refreshed;
              }
            }
          }

          return status;
        }
      );
      this.registerMethod('provider.clearCredential', (params) => {
        const provider = requireProvider(params.provider);
        const providerId = normalizeProviderId(params.providerId);
        checkVaultLocation();
        return vault.clearCredential(provider, providerId);
      });
    }

    const modelRegistry = this.modelRegistry;
    if (modelRegistry) {
      this.registerMethod('model.listProfiles', (): ModelListProfilesRpcResult => ({
        models: modelRegistry.list()
      }));

      this.registerMethod('model.updateSweetSpot', async (params): Promise<ModelProfile> => {
        const modelId = readRpcRequiredString(params, 'modelId');
        const effectiveContextLimit = readRpcOptionalFiniteNumber(params, 'effectiveContextLimit');
        if (effectiveContextLimit === undefined) {
          throw new OrchestratorValidationError(
            'RPC parameter "effectiveContextLimit" must be a finite number.'
          );
        }
        const existing = modelRegistry.get(modelId);
        if (!existing) {
          throw new OrchestratorNotFoundError(`Unknown model profile: ${modelId}`);
        }
        validateSweetSpotConfig({
          ...existing,
          effectiveContextLimit
        });
        const updatedProfile = modelRegistry.setEffectiveContextLimit(
          modelId,
          effectiveContextLimit
        );
        const existingCfg = this.runtimeSettings?.getConfiguredModel(modelId);
        if (existingCfg && this.runtimeSettings) {
          await this.runtimeSettings.upsertConfiguredModel({
            ...existingCfg,
            effectiveContextLimit: updatedProfile.effectiveContextLimit,
            effectiveContextLimitCustomized: true
          });
        }
        return updatedProfile;
      });
    }

    this.registerMethod('permissions.getPolicy', (): PermissionsGetPolicyRpcResult => ({
      policy: this.runtimeSettings
        ? this.runtimeSettings.getPermissionPolicy()
        : {
            ...DEFAULT_EXECUTION_PERMISSION_POLICY,
            allowedCommandPrefixes: [...DEFAULT_EXECUTION_PERMISSION_POLICY.allowedCommandPrefixes],
            deniedCommandPatterns: [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns]
          }
    }));

    this.registerMethod(
      'permissions.updatePolicy',
      async (params): Promise<PermissionsUpdatePolicyRpcResult> => {
        if (!this.runtimeSettings) {
          throw new OrchestratorValidationError(
            'Runtime settings store is not enabled on this daemon gateway.'
          );
        }
        const mode = readRpcOptionalPermissionMode(params, 'mode');
        const rawWorkspaceWrite = readRpcOptionalString(params, 'workspaceWritePolicy');
        if (
          rawWorkspaceWrite !== undefined &&
          rawWorkspaceWrite !== 'auto' &&
          rawWorkspaceWrite !== 'ask'
        ) {
          throw new OrchestratorValidationError(
            `RPC parameter "workspaceWritePolicy" must be auto|ask, got "${rawWorkspaceWrite}".`
          );
        }
        let allowSafeReadOnlyShell: boolean | undefined;
        if (
          params.allowSafeReadOnlyShell !== undefined &&
          params.allowSafeReadOnlyShell !== null
        ) {
          if (typeof params.allowSafeReadOnlyShell !== 'boolean') {
            throw new OrchestratorValidationError(
              'RPC parameter "allowSafeReadOnlyShell" must be a boolean.'
            );
          }
          allowSafeReadOnlyShell = params.allowSafeReadOnlyShell;
        }
        const allowedCommandPrefixes = readRpcOptionalStringArray(
          params,
          'allowedCommandPrefixes'
        );
        const deniedCommandPatterns = readRpcOptionalStringArray(params, 'deniedCommandPatterns');

        const patch: PermissionsUpdatePolicyRpcParams = {
          ...(mode !== undefined ? { mode } : {}),
          ...(rawWorkspaceWrite !== undefined
            ? { workspaceWritePolicy: rawWorkspaceWrite as WorkspaceWritePolicy }
            : {}),
          ...(allowSafeReadOnlyShell !== undefined ? { allowSafeReadOnlyShell } : {}),
          ...(allowedCommandPrefixes !== undefined ? { allowedCommandPrefixes } : {}),
          ...(deniedCommandPatterns !== undefined ? { deniedCommandPatterns } : {})
        };
        const policy = await this.runtimeSettings.updatePermissionPolicy(patch);
        return { policy };
      }
    );

    this.registerMethod('preferences.get', (): PreferencesGetRpcResult => ({
      preferences: this.runtimeSettings
        ? this.runtimeSettings.getGeneralPreferences()
        : { ...DEFAULT_GENERAL_USER_PREFERENCES }
    }));

    this.registerMethod(
      'preferences.update',
      async (params): Promise<PreferencesUpdateRpcResult> => {
        if (!this.runtimeSettings) {
          throw new OrchestratorValidationError(
            'Runtime settings store is not enabled on this daemon gateway.'
          );
        }
        const customInstructions = readRpcOptionalString(params, 'customInstructions');
        let defaultExpandThinking: boolean | undefined;
        if (
          params.defaultExpandThinking !== undefined &&
          params.defaultExpandThinking !== null
        ) {
          if (typeof params.defaultExpandThinking !== 'boolean') {
            throw new OrchestratorValidationError(
              'RPC parameter "defaultExpandThinking" must be a boolean.'
            );
          }
          defaultExpandThinking = params.defaultExpandThinking;
        }
        let desktopNotifications: boolean | undefined;
        if (
          params.desktopNotifications !== undefined &&
          params.desktopNotifications !== null
        ) {
          if (typeof params.desktopNotifications !== 'boolean') {
            throw new OrchestratorValidationError(
              'RPC parameter "desktopNotifications" must be a boolean.'
            );
          }
          desktopNotifications = params.desktopNotifications;
        }
        const rawSwarmMaxWorkers = readRpcOptionalFiniteNumber(params, 'swarmMaxWorkers');
        const swarmMaxWorkers =
          rawSwarmMaxWorkers !== undefined ? clampSwarmMaxWorkers(rawSwarmMaxWorkers) : undefined;
        const patch: PreferencesUpdateRpcParams = {
          ...(customInstructions !== undefined ? { customInstructions } : {}),
          ...(defaultExpandThinking !== undefined ? { defaultExpandThinking } : {}),
          ...(desktopNotifications !== undefined ? { desktopNotifications } : {}),
          ...(swarmMaxWorkers !== undefined ? { swarmMaxWorkers } : {})
        };
        const preferences = await this.runtimeSettings.updateGeneralPreferences(patch);
        return { preferences };
      }
    );

    this.registerMethod('mcp.listServers', (): McpListServersRpcResult => ({
      servers: this.runtimeSettings ? this.runtimeSettings.listMcpServers() : [],
      statuses: this.mcpController ? this.mcpController.listStatuses() : []
    }));

    this.registerMethod('mcp.upsertServer', async (params): Promise<McpUpsertServerRpcResult> => {
      if (!this.runtimeSettings) {
        throw new OrchestratorValidationError(
          'Runtime settings store is not enabled on this daemon gateway.'
        );
      }
      const input = parseRpcMcpUpsertParams(params);
      const server = await this.runtimeSettings.upsertMcpServer(input);
      const status = this.mcpController ? await this.mcpController.syncServer(server) : undefined;
      return {
        server,
        ...(status !== undefined ? { status } : {})
      };
    });

    this.registerMethod('mcp.removeServer', async (params): Promise<McpRemoveServerRpcResult> => {
      if (!this.runtimeSettings) {
        throw new OrchestratorValidationError(
          'Runtime settings store is not enabled on this daemon gateway.'
        );
      }
      const id = readRpcRequiredString(params, 'id').trim();
      const ok = await this.runtimeSettings.removeMcpServer(id);
      if (this.mcpController) {
        await this.mcpController.removeServer(id);
      }
      return { ok, id };
    });

    this.registerMethod('mcp.testServer', async (params): Promise<McpTestServerRpcResult> => {
      if (!this.mcpController) {
        throw new OrchestratorValidationError(
          'MCP runtime controller is not enabled on this daemon gateway.'
        );
      }
      const rawServer = params.server;
      let target: McpServerConfigItem;
      let persisted = false;
      if (rawServer !== undefined && rawServer !== null) {
        if (!isRecord(rawServer)) {
          throw new OrchestratorValidationError('RPC parameter "server" must be an object.');
        }
        const parsedInput = parseRpcMcpUpsertParams(rawServer);
        target = sanitizeMcpServerConfigInput(parsedInput, 'mcp-probe');
      } else {
        const id = readRpcRequiredString(params, 'id').trim();
        const found = this.runtimeSettings?.getMcpServer(id);
        if (!found) {
          throw new OrchestratorNotFoundError(`MCP server not found: ${id}`);
        }
        target = found;
        persisted = true;
      }
      const status = await this.mcpController.testServer(target, { persisted });
      return {
        ok: status.connected,
        status
      };
    });

    const runtimeSettings = this.runtimeSettings;
    if (runtimeSettings) {
      this.registerMethod('model.listConfigured', (): ModelListConfiguredRpcResult => ({
        models: runtimeSettings.listConfiguredModels().map((item) => {
          const providerId = inferProviderAccountId({
            provider: item.provider,
            providerId: item.providerId,
            dialect: item.dialect,
            baseUrl: item.baseUrl,
            modelId: item.modelId
          });
          if (item.thinkingSupport !== undefined) {
            return item.providerId === providerId ? item : { ...item, providerId };
          }
          const profile = modelRegistry?.get(item.modelId);
          const inferred = inferModelThinkingCapabilities(item.modelId, item.provider, item.dialect);
          const thinkingSupport =
            profile?.capabilities.thinkingSupport ?? inferred.thinkingSupport;
          const supportedReasoningEfforts =
            thinkingSupport === 'effort_levels'
              ? profile?.capabilities.supportedReasoningEfforts
                ? [...profile.capabilities.supportedReasoningEfforts]
                : inferred.supportedReasoningEfforts
              : undefined;
          const defaultReasoningEffort =
            thinkingSupport === 'effort_levels'
              ? (profile?.capabilities.defaultReasoningEffort ?? inferred.defaultReasoningEffort)
              : undefined;
          return {
            ...item,
            providerId,
            thinkingSupport,
            ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
            ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
          };
        })
      }));

      this.registerMethod(
        'model.removeConfig',
        async (params): Promise<ModelRemoveConfigRpcResult> => {
          const modelId = readRpcRequiredString(params, 'modelId').trim();
          const removed = await runtimeSettings.removeConfiguredModel(modelId);
          return { ok: removed, modelId };
        }
      );

      if (modelRegistry) {
        this.registerMethod(
          'model.updateConfig',
          async (params): Promise<ProviderModelConfigItem> => {
            const modelId = readRpcRequiredString(params, 'modelId').trim();
            const existingCfg = runtimeSettings.getConfiguredModel(modelId);
            const existingProfile = modelRegistry.get(modelId);

            const rawProvider = readRpcOptionalString(params, 'provider');
            const provider = rawProvider
              ? requireProvider(rawProvider)
              : (existingCfg?.provider ?? existingProfile?.provider);
            if (!provider) {
              throw new OrchestratorValidationError(
                `RPC parameter "provider" is required when configuring unknown model "${modelId}".`
              );
            }

            const rawDialect = readRpcOptionalString(params, 'dialect');
            if (rawDialect !== undefined && !VALID_DIALECTS.has(rawDialect as ProviderDialect)) {
              throw new OrchestratorValidationError(`Unsupported model dialect: "${rawDialect}".`);
            }
            const dialect: ProviderDialect =
              (rawDialect as ProviderDialect | undefined) ??
              existingCfg?.dialect ??
              existingProfile?.dialect ??
              defaultDialectForProvider(provider);

            const rawDisplayName = readRpcOptionalString(params, 'displayName');
            const displayName =
              rawDisplayName && rawDisplayName.trim().length > 0
                ? rawDisplayName.trim()
                : (existingCfg?.displayName ?? existingProfile?.displayName ?? modelId);

            let enabled = existingCfg?.enabled ?? false;
            if (params.enabled !== undefined && params.enabled !== null) {
              if (typeof params.enabled !== 'boolean') {
                throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
              }
              enabled = params.enabled;
            }

            const maxContextWindow =
              readRpcOptionalFiniteNumber(params, 'maxContextWindow') ??
              existingCfg?.maxContextWindow ??
              existingProfile?.maxContextWindow ??
              128_000;
            const maxOutputTokens =
              readRpcOptionalFiniteNumber(params, 'maxOutputTokens') ??
              existingCfg?.maxOutputTokens ??
              existingProfile?.maxOutputTokens ??
              16_384;
            const effectiveContextLimit =
              readRpcOptionalFiniteNumber(params, 'effectiveContextLimit') ??
              existingCfg?.effectiveContextLimit ??
              existingProfile?.effectiveContextLimit ??
              computeDefaultEffectiveContextLimit(maxContextWindow, maxOutputTokens);

            let effectiveContextLimitCustomized = existingCfg?.effectiveContextLimitCustomized;
            if (
              params.effectiveContextLimitCustomized !== undefined &&
              params.effectiveContextLimitCustomized !== null
            ) {
              if (typeof params.effectiveContextLimitCustomized !== 'boolean') {
                throw new OrchestratorValidationError(
                  'RPC parameter "effectiveContextLimitCustomized" must be a boolean.'
                );
              }
              effectiveContextLimitCustomized = params.effectiveContextLimitCustomized;
            }

            const rawTrustDomain = readRpcOptionalString(params, 'trustDomain');
            if (
              rawTrustDomain !== undefined &&
              !VALID_TRUST_DOMAINS.has(rawTrustDomain as ModelTrustDomain)
            ) {
              throw new OrchestratorValidationError(
                `Unsupported trustDomain: "${rawTrustDomain}".`
              );
            }
            const trustDomain: ModelTrustDomain =
              (rawTrustDomain as ModelTrustDomain | undefined) ??
              existingCfg?.trustDomain ??
              existingProfile?.trustDomain ??
              'public_cloud';

            let baseUrl: string | undefined = existingCfg?.baseUrl ?? existingProfile?.baseUrl;
            if (params.baseUrl !== undefined) {
              if (params.baseUrl === null) {
                baseUrl = undefined;
              } else if (typeof params.baseUrl === 'string') {
                const trimmed = params.baseUrl.trim();
                baseUrl = trimmed.length > 0 ? normalizeModelBaseUrl(provider, trimmed) : undefined;
              } else {
                throw new OrchestratorValidationError('RPC parameter "baseUrl" must be a string.');
              }
            }

            const explicitProviderId = normalizeProviderId(params.providerId);
            const inheritedProviderId =
              existingCfg?.provider === provider
                ? existingCfg.providerId
                : existingProfile?.provider === provider
                  ? existingProfile.providerId
                  : undefined;
            const resolvedProviderId = inferProviderAccountId({
              provider,
              providerId: explicitProviderId ?? inheritedProviderId,
              dialect,
              baseUrl,
              modelId
            });

            const rawThinkingSupport = readRpcOptionalString(params, 'thinkingSupport');
            if (
              rawThinkingSupport !== undefined &&
              !VALID_THINKING_SUPPORT.has(rawThinkingSupport as ThinkingSupportMode)
            ) {
              throw new OrchestratorValidationError(
                `Unsupported thinkingSupport: "${rawThinkingSupport}".`
              );
            }
            const explicitEfforts = readRpcOptionalSupportedEfforts(params);
            const clearingDefaultEffort = params.defaultReasoningEffort === null;
            const explicitDefaultEffort = clearingDefaultEffort
              ? undefined
              : readRpcOptionalExplicitEffort(params);
            const inferredThinking = inferModelThinkingCapabilities(modelId, provider, dialect);

            const thinkingSupport: ThinkingSupportMode =
              (rawThinkingSupport as ThinkingSupportMode | undefined) ??
              existingCfg?.thinkingSupport ??
              existingProfile?.capabilities.thinkingSupport ??
              inferredThinking.thinkingSupport;

            const supportedReasoningEfforts: ExplicitReasoningEffort[] | undefined =
              thinkingSupport === 'effort_levels'
                ? explicitEfforts && explicitEfforts.length > 0
                  ? explicitEfforts
                  : existingCfg?.supportedReasoningEfforts &&
                      existingCfg.supportedReasoningEfforts.length > 0
                    ? [...existingCfg.supportedReasoningEfforts]
                    : existingProfile?.capabilities.supportedReasoningEfforts &&
                        existingProfile.capabilities.supportedReasoningEfforts.length > 0
                      ? [...existingProfile.capabilities.supportedReasoningEfforts]
                      : inferredThinking.supportedReasoningEfforts ?? [...DEFAULT_REASONING_EFFORTS]
                : undefined;

            const candidateDefaultEffort: ExplicitReasoningEffort | undefined =
              thinkingSupport === 'effort_levels' && !clearingDefaultEffort
                ? (explicitDefaultEffort ??
                  existingCfg?.defaultReasoningEffort ??
                  existingProfile?.capabilities.defaultReasoningEffort ??
                  inferredThinking.defaultReasoningEffort)
                : undefined;
            const defaultReasoningEffort: ExplicitReasoningEffort | undefined =
              candidateDefaultEffort !== undefined &&
              supportedReasoningEfforts?.includes(candidateDefaultEffort)
                ? candidateDefaultEffort
                : undefined;

            const rawThinkingMetadataSource = readRpcOptionalString(
              params,
              'thinkingMetadataSource'
            );
            if (
              rawThinkingMetadataSource !== undefined &&
              !VALID_THINKING_METADATA_SOURCES.has(
                rawThinkingMetadataSource as ThinkingMetadataSource
              )
            ) {
              throw new OrchestratorValidationError(
                `Unsupported thinkingMetadataSource: "${rawThinkingMetadataSource}".`
              );
            }
            const thinkingMetadataSource: ThinkingMetadataSource | undefined =
              (rawThinkingMetadataSource as ThinkingMetadataSource | undefined) ??
              existingCfg?.thinkingMetadataSource;

            const nextProfile: ModelProfile = {
              id: modelId,
              displayName,
              provider,
              providerId: resolvedProviderId,
              dialect,
              maxContextWindow,
              effectiveContextLimit,
              maxOutputTokens,
              capabilities: {
                tools: existingProfile?.capabilities.tools ?? true,
                thinking: thinkingSupport !== 'none',
                vision:
                  existingProfile?.capabilities.vision ??
                  (provider === 'anthropic' || provider === 'gemini'),
                promptCaching: existingProfile?.capabilities.promptCaching ?? true,
                thinkingSupport,
                ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
                ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
              },
              ...(existingProfile?.pricingPerMillion
                ? { pricingPerMillion: existingProfile.pricingPerMillion }
                : {}),
              trustDomain,
              ...(baseUrl !== undefined ? { baseUrl } : {})
            };

            validateSweetSpotConfig(nextProfile);

            const item: ProviderModelConfigItem = {
              modelId,
              displayName,
              provider,
              providerId: resolvedProviderId,
              dialect,
              enabled,
              maxContextWindow,
              effectiveContextLimit,
              ...(typeof effectiveContextLimitCustomized === 'boolean'
                ? { effectiveContextLimitCustomized }
                : {}),
              maxOutputTokens,
              trustDomain,
              ...(baseUrl !== undefined ? { baseUrl } : {}),
              thinkingSupport,
              ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
              ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {}),
              ...(thinkingMetadataSource !== undefined ? { thinkingMetadataSource } : {})
            };

            const persisted = await runtimeSettings.upsertConfiguredModel(item);
            modelRegistry.register(nextProfile);
            return persisted;
          }
        );
      }
    }

    const kbEngine = this.knowledgeEngine;
    const kbStore = this.knowledgeStore;
    const kbIngestion = this.knowledgeIngestion;

    if (kbEngine || kbStore) {
      this.registerMethod('kb.listCollections', async (params) => {
        const rawScope = readRpcOptionalString(params, 'scope');
        if (rawScope !== undefined && !VALID_KB_SCOPES.has(rawScope as KnowledgeScope)) {
          throw new OrchestratorValidationError(
            `RPC parameter "scope" must be "global" or "project", got "${rawScope}".`
          );
        }
        const projectId = readRpcOptionalString(params, 'projectId');
        const filter = {
          ...(rawScope !== undefined ? { scope: rawScope as KnowledgeScope } : {}),
          ...(projectId !== undefined ? { projectId } : {})
        };
        if (kbEngine) {
          return kbEngine.listCollections(filter);
        }
        return kbStore!.listCollections(filter);
      });

      this.registerMethod('kb.listDocuments', async (params) => {
        const collectionId = readRpcRequiredString(params, 'collectionId');
        const rawStatus = readRpcOptionalString(params, 'status');
        if (
          rawStatus !== undefined &&
          !VALID_TEMPORAL_STATUSES.has(rawStatus as TemporalDocStatus)
        ) {
          throw new OrchestratorValidationError(
            `RPC parameter "status" must be "active", "superseded", or "archived", got "${rawStatus}".`
          );
        }
        const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers');
        const options = {
          ...(rawStatus !== undefined ? { status: rawStatus as TemporalDocStatus } : {}),
          ...(allowedTiers !== undefined ? { allowedTiers } : {})
        };
        if (kbEngine) {
          return kbEngine.listDocuments(collectionId, options);
        }
        return kbStore!.listDocuments(collectionId, options);
      });

      this.registerMethod('kb.deleteDocument', async (params) => {
        const docId = readRpcRequiredString(params, 'docId');
        const deleted = kbEngine
          ? await kbEngine.deleteDocument(docId)
          : kbStore!.deleteDocument(docId);
        return { ok: true, docId, deleted };
      });

      this.registerMethod('kb.deleteCollection', async (params) => {
        const collectionId = readRpcRequiredString(params, 'collectionId');
        const deleted = kbEngine
          ? await kbEngine.deleteCollection(collectionId)
          : kbStore!.deleteCollection(collectionId);
        return { ok: true, collectionId, deleted };
      });
    }

    if (kbStore) {
      this.registerMethod('kb.createCollection', (params) => {
        const name = readRpcRequiredString(params, 'name');
        const rawScope = readRpcRequiredString(params, 'scope');
        if (!VALID_KB_SCOPES.has(rawScope as KnowledgeScope)) {
          throw new OrchestratorValidationError(
            `RPC parameter "scope" must be "global" or "project", got "${rawScope}".`
          );
        }
        const scope = rawScope as KnowledgeScope;
        const projectId = readRpcOptionalString(params, 'projectId');
        if (scope === 'project' && (!projectId || projectId.trim().length === 0)) {
          throw new OrchestratorValidationError(
            'RPC parameter "projectId" is required when creating a project-scoped collection.'
          );
        }
        const rawTier = readRpcRequiredString(params, 'defaultTier');
        if (!VALID_CLEARANCE_TIERS.has(rawTier as AccessClearanceTier)) {
          throw new OrchestratorValidationError(
            `RPC parameter "defaultTier" must be "public", "internal", or "confidential", got "${rawTier}".`
          );
        }
        const collectionId =
          readRpcOptionalString(params, 'collectionId')?.trim() ||
          `col_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const activeEmbedder = this.kbEmbeddingController?.getActiveEmbedder();
        const embeddingModel =
          readRpcOptionalString(params, 'embeddingModel')?.trim() ||
          activeEmbedder?.modelId ||
          this.defaultEmbeddingModel;
        const embeddingDim =
          readRpcOptionalFiniteNumber(params, 'embeddingDim') ??
          activeEmbedder?.dimensions ??
          this.defaultEmbeddingDim;

        return kbStore.createCollection({
          collectionId,
          name,
          scope,
          ...(projectId !== undefined ? { projectId } : {}),
          defaultTier: rawTier as AccessClearanceTier,
          embeddingModel,
          embeddingDim: Math.floor(embeddingDim)
        });
      });
    }

    if (kbIngestion) {
      this.registerMethod('kb.ingestDocument', async (params) => {
        const collectionId = readRpcRequiredString(params, 'collectionId');
        const lineageId = readRpcRequiredString(params, 'lineageId');
        const title = readRpcRequiredString(params, 'title');
        const version = readRpcRequiredString(params, 'version');
        const effectiveFrom = readRpcRequiredString(params, 'effectiveFrom');
        const rawTier = readRpcRequiredString(params, 'accessTier');
        if (!VALID_CLEARANCE_TIERS.has(rawTier as AccessClearanceTier)) {
          throw new OrchestratorValidationError(
            `RPC parameter "accessTier" must be "public", "internal", or "confidential", got "${rawTier}".`
          );
        }
        const sourceUri = readRpcRequiredString(params, 'sourceUri');
        const content = readRpcRequiredString(params, 'content');
        const changeSummary = readRpcOptionalString(params, 'changeSummary');

        return kbIngestion.ingestDocument({
          collectionId,
          lineageId,
          title,
          version,
          effectiveFrom,
          accessTier: rawTier as AccessClearanceTier,
          sourceUri,
          content,
          ...(changeSummary !== undefined ? { changeSummary } : {})
        });
      });

      this.registerMethod('kb.ingestFile', async (params): Promise<KbIngestFileRpcResult> => {
        const collectionId = readRpcRequiredString(params, 'collectionId');
        const fileName = readRpcRequiredString(params, 'fileName').trim();
        const rawFilePath = readRpcOptionalString(params, 'filePath')?.trim();
        const rawContentBase64 = readRpcOptionalString(params, 'contentBase64');
        const rawContentText = readRpcOptionalString(params, 'contentText');

        let bytes: Uint8Array;
        let sourceUri: string;

        if (rawFilePath && rawFilePath.length > 0) {
          const resolved = resolvePath(rawFilePath);
          const lowerBase = basename(resolved).toLowerCase();
          if (lowerBase === 'provider-credentials.json' || lowerBase === 'vault-key.bin') {
            throw new OrchestratorValidationError(
              'Refusing to ingest private daemon credential storage files.'
            );
          }
          const fileStat = await stat(resolved).catch(() => undefined);
          if (!fileStat) {
            throw new OrchestratorNotFoundError(`File not found: ${resolved}`);
          }
          if (!fileStat.isFile()) {
            throw new OrchestratorValidationError(`Path is not a readable file: ${resolved}`);
          }
          if (fileStat.size > MAX_KB_INGEST_FILE_BYTES) {
            throw new OrchestratorValidationError(
              `File "${fileName}" exceeds the 20 MiB knowledge ingestion limit (${fileStat.size} bytes).`
            );
          }
          const buf = await readFile(resolved);
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          sourceUri = `file://${resolved}`;
        } else if (rawContentBase64 !== undefined) {
          const buf = Buffer.from(rawContentBase64, 'base64');
          if (buf.byteLength > MAX_KB_INGEST_FILE_BYTES) {
            throw new OrchestratorValidationError(
              `File "${fileName}" exceeds the 20 MiB knowledge ingestion limit.`
            );
          }
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          sourceUri = `upload://${fileName}`;
        } else if (rawContentText !== undefined) {
          const buf = Buffer.from(rawContentText, 'utf8');
          if (buf.byteLength > MAX_KB_INGEST_FILE_BYTES) {
            throw new OrchestratorValidationError(
              `File "${fileName}" exceeds the 20 MiB knowledge ingestion limit.`
            );
          }
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          sourceUri = `upload://${fileName}`;
        } else {
          throw new OrchestratorValidationError(
            'RPC method "kb.ingestFile" requires at least one of "filePath", "contentBase64", or "contentText".'
          );
        }

        let extracted: ExtractedDocumentResult;
        try {
          extracted = extractDocumentTextFromBuffer(bytes, fileName);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new OrchestratorValidationError(
            `Failed to extract text from "${fileName}": ${detail}`
          );
        }

        if (extracted.text.trim().length === 0) {
          throw new OrchestratorValidationError(
            extracted.warning ?? `No extractable text found in "${fileName}".`
          );
        }

        const rawTier = readRpcOptionalString(params, 'accessTier');
        if (rawTier !== undefined && !VALID_CLEARANCE_TIERS.has(rawTier as AccessClearanceTier)) {
          throw new OrchestratorValidationError(
            `RPC parameter "accessTier" must be "public", "internal", or "confidential", got "${rawTier}".`
          );
        }
        const collectionMeta = kbStore?.getCollection(collectionId);
        const accessTier: AccessClearanceTier =
          (rawTier as AccessClearanceTier | undefined) ?? collectionMeta?.defaultTier ?? 'internal';

        const baseTitle = basename(fileName, extname(fileName)).trim() || fileName;
        const title = readRpcOptionalString(params, 'title')?.trim() || baseTitle;
        const version = readRpcOptionalString(params, 'version')?.trim() || 'v1';
        const effectiveFrom =
          readRpcOptionalString(params, 'effectiveFrom')?.trim() ||
          new Date().toISOString().slice(0, 10);
        const explicitLineage = readRpcOptionalString(params, 'lineageId')?.trim();
        const slug = baseTitle
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 36);
        const lineageHash = createHash('sha256').update(fileName).digest('hex').slice(0, 8);
        const lineageId =
          explicitLineage && explicitLineage.length > 0
            ? explicitLineage
            : `file_${slug || 'doc'}_${lineageHash}`;
        const changeSummary = readRpcOptionalString(params, 'changeSummary');

        const ingestResult = await kbIngestion.ingestDocument({
          collectionId,
          lineageId,
          title,
          version,
          effectiveFrom,
          accessTier,
          sourceUri,
          content: extracted.text,
          ...(changeSummary !== undefined ? { changeSummary } : {})
        });

        return {
          ...ingestResult,
          format: extracted.format,
          extractedChars: extracted.text.length,
          ...(extracted.pageCount !== undefined ? { pageCount: extracted.pageCount } : {}),
          ...(extracted.warning !== undefined ? { warning: extracted.warning } : {})
        };
      });
    }

    const kbEmbeddingController = this.kbEmbeddingController;
    if (kbEmbeddingController) {
      this.registerMethod('kb.getEmbeddingConfig', (): KbGetEmbeddingConfigRpcResult => {
        return kbEmbeddingController.getConfig();
      });

      this.registerMethod(
        'kb.updateEmbeddingConfig',
        async (params): Promise<KbUpdateEmbeddingConfigRpcResult> => {
          const rawMode = readRpcRequiredString(params, 'mode');
          if (!VALID_EMBEDDING_MODES.has(rawMode as EmbeddingProviderMode)) {
            throw new OrchestratorValidationError(
              `RPC parameter "mode" must be auto|openai-compat|gemini|hash, got "${rawMode}".`
            );
          }
          const readNullableString = (field: string): string | null | undefined => {
            if (!(field in params)) {
              return undefined;
            }
            const val = params[field];
            if (val === null) {
              return null;
            }
            if (val === undefined) {
              return undefined;
            }
            if (typeof val !== 'string') {
              throw new OrchestratorValidationError(
                `RPC parameter "${field}" must be a string or null.`
              );
            }
            return val;
          };
          const readNullableNumber = (field: string): number | null | undefined => {
            if (!(field in params)) {
              return undefined;
            }
            const val = params[field];
            if (val === null) {
              return null;
            }
            if (val === undefined) {
              return undefined;
            }
            if (typeof val !== 'number' || !Number.isFinite(val)) {
              throw new OrchestratorValidationError(
                `RPC parameter "${field}" must be a finite number or null.`
              );
            }
            return val;
          };

          const baseUrl = readNullableString('baseUrl');
          const model = readNullableString('model');
          const credentialProviderId = readNullableString('credentialProviderId');
          const dimensions = readNullableNumber('dimensions');

          return kbEmbeddingController.updateConfig({
            mode: rawMode as EmbeddingProviderMode,
            ...(baseUrl !== undefined ? { baseUrl } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(credentialProviderId !== undefined ? { credentialProviderId } : {}),
            ...(dimensions !== undefined ? { dimensions } : {})
          });
        }
      );
    }

    if (kbEngine) {
      this.registerMethod('kb.search', async (params) => {
        const projectId = readRpcRequiredString(params, 'projectId');
        const query = readRpcRequiredString(params, 'query');
        const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers') ?? [
          ...ALL_CLEARANCE_TIERS
        ];
        const rawScope = readRpcOptionalString(params, 'scope');
        if (rawScope !== undefined && !VALID_KB_SCOPES.has(rawScope as KnowledgeScope)) {
          throw new OrchestratorValidationError(
            `RPC parameter "scope" must be "global" or "project", got "${rawScope}".`
          );
        }
        const lineageId = readRpcOptionalString(params, 'lineageId');
        const asOfDate = readRpcOptionalString(params, 'asOfDate');
        const topK = readRpcOptionalFiniteNumber(params, 'topK');

        return kbEngine.search({
          projectId,
          query,
          allowedTiers,
          ...(rawScope !== undefined ? { scope: rawScope as KnowledgeScope } : {}),
          ...(lineageId !== undefined ? { lineageId } : {}),
          ...(asOfDate !== undefined ? { asOfDate } : {}),
          ...(topK !== undefined ? { topK } : {})
        });
      });

      this.registerMethod('kb.history', async (params) => {
        const lineageId = readRpcRequiredString(params, 'lineageId');
        const projectId = readRpcOptionalString(params, 'projectId');
        const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers') ?? [
          ...ALL_CLEARANCE_TIERS
        ];
        return kbEngine.getLineageHistory(lineageId, allowedTiers, projectId);
      });

      this.registerMethod('kb.readSection', async (params) => {
        const docId = readRpcRequiredString(params, 'docId');
        const sectionId = readRpcRequiredString(params, 'sectionId');
        const projectId = readRpcOptionalString(params, 'projectId');
        const allowedTiers = readRpcOptionalClearanceTiers(params, 'allowedTiers');
        const section = await kbEngine.readSection(docId, sectionId, {
          ...(projectId !== undefined ? { projectId } : {}),
          ...(allowedTiers !== undefined ? { allowedTiers } : {})
        });
        return section ?? null;
      });
    }
  }

  // ---------------------------------------------------------------------------
  // HTTP Request Pipeline & Anti-Hijack Security Checks
  // ---------------------------------------------------------------------------

  private validateOrigin(req: IncomingMessage): { ok: true; origin?: string } | { ok: false } {
    const rawOrigin = req.headers.origin;
    if (rawOrigin === undefined) {
      if (this.requireOriginHeader) {
        return { ok: false };
      }
      return { ok: true };
    }

    const origin = rawOrigin.trim();
    if (!origin || !this.allowedOrigins.has(origin)) {
      return { ok: false };
    }
    return { ok: true, origin };
  }

  private validateHostHeader(req: IncomingMessage): boolean {
    const rawHost = req.headers.host;
    if (!rawHost) {
      return true;
    }
    const host = rawHost.trim().toLowerCase();
    const portSuffix = this.boundPort !== undefined ? `:${this.boundPort}` : '';
    if (
      host === `127.0.0.1${portSuffix}` ||
      host === `localhost${portSuffix}` ||
      host === `[::1]${portSuffix}` ||
      host === '127.0.0.1' ||
      host === 'localhost'
    ) {
      return true;
    }
    return false;
  }

  private validateAuth(req: IncomingMessage): boolean {
    const candidate = parseBearerToken(req.headers.authorization);
    if (!candidate) {
      return false;
    }
    return constantTimeTokenEquals(this.daemonToken, candidate);
  }

  private buildCorsHeaders(origin?: string): Record<string, string> {
    if (!origin) {
      return {};
    }
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin'
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 1. DNS rebinding host check
    if (!this.validateHostHeader(req)) {
      writeJson(res, 403, { error: 'FORBIDDEN_HOST', message: 'Invalid loopback Host header.' });
      return;
    }

    // 2. Origin allowlist check (anti-CSWSH / anti-CSRF)
    const originCheck = this.validateOrigin(req);
    if (!originCheck.ok) {
      writeJson(res, 403, {
        error: 'FORBIDDEN_ORIGIN',
        message: 'Origin is not permitted by local daemon gateway.'
      });
      return;
    }

    const corsHeaders = this.buildCorsHeaders(originCheck.origin);

    // 3. Handle CORS preflight strictly for allowed Origins
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...corsHeaders,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Last-Event-ID',
        'Access-Control-Max-Age': '600'
      });
      res.end();
      return;
    }

    // 4. Mandatory 256-bit Bearer daemonToken check
    if (!this.validateAuth(req)) {
      writeJson(
        res,
        403,
        {
          error: 'FORBIDDEN_TOKEN',
          message: 'Missing or invalid daemon Bearer token.'
        },
        corsHeaders
      );
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'POST' && parsedUrl.pathname === '/rpc') {
      await this.handleRpcRequest(req, res, corsHeaders);
      return;
    }

    if (req.method === 'GET' && parsedUrl.pathname === '/events') {
      await this.handleSseRequest(req, res, parsedUrl, corsHeaders);
      return;
    }

    writeJson(
      res,
      404,
      {
        error: 'NOT_FOUND',
        message: `Unsupported endpoint: ${req.method ?? 'UNKNOWN'} ${parsedUrl.pathname}`
      },
      corsHeaders
    );
  }

  private async readRequestBody(req: IncomingMessage): Promise<string> {
    return new Promise<string>((resolveBody, rejectBody) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      req.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        totalBytes += buf.byteLength;
        if (totalBytes > this.maxBodyBytes) {
          req.destroy();
          rejectBody(new Error('PAYLOAD_TOO_LARGE'));
          return;
        }
        chunks.push(buf);
      });

      req.on('end', () => {
        resolveBody(Buffer.concat(chunks).toString('utf8'));
      });

      req.on('error', (err) => {
        rejectBody(err);
      });
    });
  }

  private async handleRpcRequest(
    req: IncomingMessage,
    res: ServerResponse,
    corsHeaders: Record<string, string>
  ): Promise<void> {
    let rawBody: string;
    try {
      rawBody = await this.readRequestBody(req);
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        writeJson(
          res,
          413,
          makeRpcError(null, JSON_RPC_INVALID_REQUEST, 'Request body exceeds limit.'),
          corsHeaders
        );
        return;
      }
      writeJson(
        res,
        400,
        makeRpcError(null, JSON_RPC_PARSE_ERROR, 'Failed to read request body.'),
        corsHeaders
      );
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      writeJson(
        res,
        400,
        makeRpcError(null, JSON_RPC_PARSE_ERROR, 'Invalid JSON payload.'),
        corsHeaders
      );
      return;
    }

    if (
      !isRecord(parsed) ||
      parsed.jsonrpc !== '2.0' ||
      typeof parsed.method !== 'string' ||
      (typeof parsed.id !== 'string' && typeof parsed.id !== 'number')
    ) {
      writeJson(
        res,
        400,
        makeRpcError(null, JSON_RPC_INVALID_REQUEST, 'Malformed JSON-RPC 2.0 request.'),
        corsHeaders
      );
      return;
    }

    const rpcReq: JsonRpcRequest = {
      jsonrpc: '2.0',
      id: parsed.id,
      method: parsed.method,
      params: parsed.params
    };

    const handler = this.methods.get(rpcReq.method);
    if (!handler) {
      const response: JsonRpcResponse = makeRpcError(
        rpcReq.id,
        JSON_RPC_METHOD_NOT_FOUND,
        `Method not found: ${rpcReq.method}`
      );
      writeJson(res, 200, response, corsHeaders);
      return;
    }

    const paramsObj: Record<string, unknown> =
      rpcReq.params === undefined ? {} : isRecord(rpcReq.params) ? rpcReq.params : {};
    if (rpcReq.params !== undefined && !isRecord(rpcReq.params)) {
      const response: JsonRpcResponse = makeRpcError(
        rpcReq.id,
        JSON_RPC_INVALID_PARAMS,
        'JSON-RPC params must be an object when provided.'
      );
      writeJson(res, 200, response, corsHeaders);
      return;
    }

    try {
      const result = await handler(paramsObj);
      const response: JsonRpcResponse = makeRpcSuccess(rpcReq.id, result);
      writeJson(res, 200, response, corsHeaders);
    } catch (err) {
      const isDomainErr =
        err instanceof CrossProjectIsolationError ||
        err instanceof OrchestratorValidationError ||
        err instanceof OrchestratorNotFoundError ||
        err instanceof SandboxViolationError ||
        err instanceof RangeError;
      const code = isDomainErr ? JSON_RPC_DOMAIN_ERROR : JSON_RPC_INTERNAL_ERROR;
      const message = redactKeyFragments(err instanceof Error ? err.message : String(err));
      const errorName = err instanceof Error ? err.name : 'Error';
      const response: JsonRpcResponse = makeRpcError(rpcReq.id, code, message, {
        errorType: errorName
      });
      writeJson(res, 200, response, corsHeaders);
    }
  }

  // ---------------------------------------------------------------------------
  // Scoped & Global Multiplexed SSE Streaming with clientId Slot Eviction
  // ---------------------------------------------------------------------------

  private removeSseClient(client: SseClient, forceDestroySocket = false): void {
    client.closed = true;
    this.sseClients.delete(client);
    if (client.clientId && this.sseClientsByClientId.get(client.clientId) === client) {
      this.sseClientsByClientId.delete(client.clientId);
    }
    if (forceDestroySocket) {
      try {
        if (!client.res.writableEnded) {
          client.res.end();
        }
      } catch {
        // Ignore already-closed stream errors.
      }
      try {
        client.req.socket?.destroy();
      } catch {
        // Ignore already-destroyed socket errors.
      }
    }
  }

  private writeSseEnvelope(client: SseClient, envelope: EventEnvelope): boolean {
    if (client.closed || client.res.writableEnded || client.res.destroyed) {
      this.removeSseClient(client);
      return false;
    }
    const prevSeq = client.highestSentSeqByProject.get(envelope.projectId) ?? 0;
    if (envelope.seq <= prevSeq) {
      return true;
    }
    try {
      client.res.write(formatSseFrame(envelope));
      client.highestSentSeqByProject.set(envelope.projectId, envelope.seq);
      return true;
    } catch {
      this.removeSseClient(client, true);
      return false;
    }
  }

  private async handleSseRequest(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    corsHeaders: Record<string, string>
  ): Promise<void> {
    const rawScope = url.searchParams.get('scope')?.trim().toLowerCase();
    const isGlobalScope = rawScope === 'all';
    const rawClientId = url.searchParams.get('clientId')?.trim();
    const clientId = rawClientId && rawClientId.length > 0 ? rawClientId : undefined;
    const projectId = url.searchParams.get('projectId')?.trim();

    if (!isGlobalScope && !projectId) {
      writeJson(
        res,
        400,
        {
          error: 'MISSING_PROJECT_ID',
          message: 'Query parameter "projectId" (or "scope=all") is required.'
        },
        corsHeaders
      );
      return;
    }

    if (!isGlobalScope && projectId) {
      let project = this.orchestrator.store.getProject(projectId);
      if (!project && projectId === GENERAL_WORKSPACE_PROJECT_ID && this.generalWorkspaceRoot) {
        project = await this.orchestrator.ensureGeneralWorkspace(this.generalWorkspaceRoot);
      }
      if (!project) {
        writeJson(
          res,
          404,
          { error: 'PROJECT_NOT_FOUND', message: `Project not found: ${projectId}` },
          corsHeaders
        );
        return;
      }
    }

    // Immediately evict & destroy any previous SSE socket for the same clientId so
    // macOS WKWebView (6-connection HTTP/1.1 pool limit) releases its slot immediately.
    if (clientId) {
      const prior = this.sseClientsByClientId.get(clientId);
      if (prior) {
        this.removeSseClient(prior, true);
      }
    }

    const querySeq = parseNonNegativeInt(url.searchParams.get('lastSeenSeq'));
    const rawHeaderLastEventId = req.headers['last-event-id'];
    const headerSeq = parseNonNegativeInt(
      Array.isArray(rawHeaderLastEventId) ? rawHeaderLastEventId[0] : rawHeaderLastEventId
    );
    const lastSeenSeq = Math.max(querySeq ?? 0, headerSeq ?? 0);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...corsHeaders
    });
    res.flushHeaders();

    const highestSentSeqByProject = new Map<string, number>();
    if (!isGlobalScope && projectId) {
      highestSentSeqByProject.set(projectId, lastSeenSeq);
    }

    const client: SseClient = {
      scope: isGlobalScope ? 'all' : 'project',
      ...(!isGlobalScope && projectId ? { projectId } : {}),
      ...(clientId !== undefined ? { clientId } : {}),
      req,
      res,
      highestSentSeqByProject,
      replaying: !isGlobalScope,
      buffer: [],
      closed: false
    };
    this.sseClients.add(client);
    if (clientId) {
      this.sseClientsByClientId.set(clientId, client);
    }

    const onDisconnect = (): void => {
      this.removeSseClient(client);
    };
    req.once('close', onDisconnect);
    res.once('close', onDisconnect);
    res.once('error', onDisconnect);

    if (isGlobalScope) {
      if (!res.writableEnded) {
        try {
          res.write(
            `: subscribed scope=all${clientId ? ` clientId=${clientId}` : ''}\n\n`
          );
        } catch {
          this.removeSseClient(client, true);
        }
      }
      return;
    }

    // Single-project mode: replay backlog frames strictly > lastSeenSeq without dropping concurrent live events.
    const targetProjectId = projectId!;
    const backlog = this.orchestrator.listEventsSince(targetProjectId, lastSeenSeq);
    for (const env of backlog) {
      if (!this.writeSseEnvelope(client, env)) {
        return;
      }
    }

    // Drain any live events buffered during replay, deduplicating by monotonic seq.
    client.replaying = false;
    for (const buffered of client.buffer) {
      if (!this.writeSseEnvelope(client, buffered)) {
        return;
      }
    }
    client.buffer.length = 0;

    // Emit an SSE comment confirming stream sync when backlog was empty.
    if (backlog.length === 0 && !client.closed && !res.writableEnded) {
      try {
        res.write(`: subscribed project=${targetProjectId} afterSeq=${lastSeenSeq}\n\n`);
      } catch {
        this.removeSseClient(client, true);
      }
    }
  }

  private broadcastEvent(envelope: EventEnvelope): void {
    for (const client of this.sseClients) {
      if (client.scope === 'project' && client.projectId !== envelope.projectId) {
        continue;
      }
      if (client.closed || client.res.writableEnded || client.res.destroyed) {
        this.removeSseClient(client);
        continue;
      }
      if (client.replaying) {
        client.buffer.push(envelope);
        continue;
      }
      this.writeSseEnvelope(client, envelope);
    }
  }
}
