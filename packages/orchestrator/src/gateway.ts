import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  extractDocumentTextFromBuffer,
  type EmbeddingProvider,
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
  validateSweetSpotConfig,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpConfigureAgentRpcResult,
  type AcpListAgentsRpcResult,
  type AcpPresetId,
  type AcpRemoveCustomAgentRpcResult,
  type AgentForkRpcParams,
  type AgentInstanceSummary,
  type BridgeConfigureRpcParams,
  type BridgeListStatusRpcResult,
  type BridgeStatusSummary,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type CloudAuthProvider,
  type CloudCompleteOAuthRpcResult,
  type CloudCreatePairTokenRpcResult,
  type CloudGetStatusRpcResult,
  type CloudLanPairingInfo,
  type CloudLogoutRpcResult,
  type CloudProxyRemoteRpcResult,
  type CloudRequestEmailCodeRpcResult,
  type CloudRevokeDeviceRpcResult,
  type CloudSetHostRelayRpcResult,
  type CloudStartOAuthRpcResult,
  type CloudSyncNowRpcResult,
  type CloudUnlockSyncRpcResult,
  type CloudVerifyEmailRpcResult,
  type DaemonHandshakeBeacon,
  type EventEnvelope,
  type ExplicitReasoningEffort,
  type ExtractedDocumentFormat,
  type ExternalSkillImportSource,
  type ImageAttachmentMimeType,
  type JsonRpcErrorFrame,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcSuccess,
  type KbGetEmbeddingConfigRpcResult,
  type KbUpdateEmbeddingConfigRpcParams,
  type KbUpdateEmbeddingConfigRpcResult,
  type McpListServersRpcResult,
  type McpRemoveServerRpcResult,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type McpServerTransport,
  type McpTestServerRpcResult,
  type McpUpsertServerRpcParams,
  type McpUpsertServerRpcResult,
  type MemoryUpdateRpcResult,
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
  type SessionCompactRpcParams,
  type SessionCompactRpcResult,
  type SessionExtractFileAttachmentRpcResult,
  type SessionGetHistoryRpcResult,
  type SessionRewindToMessageRpcParams,
  type SessionRewindToMessageRpcResult,
  type SessionSearchMessagesRpcResult,
  type SessionSendRpcParams,
  type SessionSendRpcResult,
  type SessionSideChatRpcParams,
  type SessionSideChatRpcResult,
  type SessionSubscribeRpcResult,
  type SideChatMessageItem,
  type SkillScope,
  type SkillsDeleteRpcResult,
  type SkillsGetRpcResult,
  type SkillsImportExternalRpcResult,
  type SkillsListRpcResult,
  type SkillsToggleRpcResult,
  type SkillsUpsertRpcResult,
  type SwarmGetSessionRpcResult,
  type SwarmGetWorkerMessagesRpcResult,
  type SwarmSessionSnapshot,
  type SwarmStopAllRpcResult,
  type ThinkingMetadataSource,
  type ThinkingSupportMode,
  type UpdateChannel,
  type UserChoiceRequest,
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
import { assertPathInSandbox, SandboxViolationError } from '@fugue/tools';
import {
  detectPrimaryLanIpv4,
  isPrivateLanIpv4,
  type CloudConnector
} from './cloud-connector.js';
import {
  CrossProjectIsolationError,
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  StallWatchdog,
  type CreateTaskParams,
  type FormOrUpdateCollabGroupParams,
  type LocalWorkspaceOrchestrator,
  type PostBoardMessageParams,
  type UpdateTaskStatusParams
} from './orchestrator.js';
import { normalizeProviderId, requireProvider, type LocalProviderVault } from './provider-vault.js';
import type { AdaptiveResourceGovernor } from './resource-governor.js';
import { isBlockedSensitiveKbPath, registerKnowledgeBaseRpcMethods } from './rpc/kb-rpc.js';
import { registerProjectAndAgentRpcMethods } from './rpc/project-rpc.js';
import {
  isRecord,
  readRpcOptionalBoolean,
  readRpcOptionalExplicitEffort,
  readRpcOptionalFiniteNumber,
  readRpcOptionalPermissionMode,
  readRpcOptionalReasoningEffort,
  readRpcOptionalString,
  readRpcOptionalStringArray,
  readRpcOptionalStringRecord,
  readRpcOptionalSupportedEfforts,
  readRpcRequiredString,
  VALID_BRIDGED_ENGINES,
  VALID_DIALECTS,
  VALID_MCP_TRANSPORTS,
  VALID_THINKING_METADATA_SOURCES,
  VALID_THINKING_SUPPORT,
  VALID_TRUST_DOMAINS
} from './rpc/rpc-utils.js';
import { registerWorkspaceRpcMethods } from './rpc/workspace-rpc.js';
import {
  sanitizeMcpServerConfigInput,
  type RuntimeSettingsStore,
  type StoredBridgeEngineType
} from './runtime-config.js';
import type { SkillsManager } from './skills-manager.js';
import { GitWorktreeManager } from './worktree-manager.js';

export type RpcMethodHandler = (params: Record<string, unknown>) => unknown | Promise<unknown>;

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
  clearAgentModelProfile?(agentId: string): void;
  cleanupAgentSession?(agentId: string): Promise<void> | void;
  sendPrompt(params: SessionSendRpcParams): Promise<SessionSendRpcResult>;
  resolveToolApproval(params: SessionApproveToolRpcParams): Promise<SessionApproveToolRpcResult>;
  answerUserChoice?(params: SessionAnswerChoiceRpcParams): Promise<SessionAnswerChoiceRpcResult>;
  abortAgent(params: SessionAbortRpcParams): Promise<SessionAbortRpcResult>;
  rewindToMessage?(params: SessionRewindToMessageRpcParams): Promise<SessionRewindToMessageRpcResult>;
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
  getActiveEmbedder(): EmbeddingProvider;
}

export interface GatewayAcpController {
  listAgents(): Promise<AcpAgentDescriptor[]>;
  configureAgent(params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor>;
  removeCustomAgent(id: string): Promise<AcpRemoveCustomAgentRpcResult>;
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

const SYNC_MUTATION_RPC_METHODS = new Set<string>([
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
  'agent.delete'
]);

const VALID_IMAGE_MIME_TYPES = new Set<ImageAttachmentMimeType>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
]);

const VALID_EXTRACTED_DOC_FORMATS = new Set<ExtractedDocumentFormat>([
  'markdown',
  'text',
  'docx',
  'pdf',
  'html'
]);

const MAX_ATTACHMENT_EXTRACT_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
const MAX_ATTACHMENT_TEXT_CHARS = 120_000;

function defaultDialectForProvider(provider: ProviderFamily): ProviderDialect {
  if (provider === 'anthropic') return 'anthropic-messages';
  if (provider === 'gemini') return 'gemini-native';
  return 'openai-standard';
}

function normalizeModelBaseUrl(provider: ProviderFamily, rawUrl: string): string {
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

function parseRpcImageAttachments(
  params: Record<string, unknown>
): ChatImageAttachment[] | undefined {
  const raw = params.attachments;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new OrchestratorValidationError('RPC parameter "attachments" must be an array.');
  }
  const out: ChatImageAttachment[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const entry = raw[idx];
    if (!isRecord(entry)) {
      throw new OrchestratorValidationError(
        `RPC parameter "attachments[${idx}]" must be an object.`
      );
    }
    const id = typeof entry.id === 'string' && entry.id.trim().length > 0 ? entry.id.trim() : `att_${idx + 1}`;
    const mimeType = typeof entry.mimeType === 'string' ? entry.mimeType.trim() : '';
    if (!VALID_IMAGE_MIME_TYPES.has(mimeType as ImageAttachmentMimeType)) {
      throw new OrchestratorValidationError(
        `RPC parameter "attachments[${idx}].mimeType" must be image/png|image/jpeg|image/webp|image/gif.`
      );
    }
    const dataBase64 = typeof entry.dataBase64 === 'string' ? entry.dataBase64.trim() : '';
    if (dataBase64.length === 0) {
      throw new OrchestratorValidationError(
        `RPC parameter "attachments[${idx}].dataBase64" must be a non-empty base64 string.`
      );
    }
    const fileName =
      typeof entry.fileName === 'string' && entry.fileName.trim().length > 0
        ? entry.fileName.trim()
        : undefined;
    const sizeBytes =
      typeof entry.sizeBytes === 'number' && Number.isFinite(entry.sizeBytes) && entry.sizeBytes >= 0
        ? Math.floor(entry.sizeBytes)
        : undefined;
    const width =
      typeof entry.width === 'number' && Number.isFinite(entry.width) && entry.width > 0
        ? Math.floor(entry.width)
        : undefined;
    const height =
      typeof entry.height === 'number' && Number.isFinite(entry.height) && entry.height > 0
        ? Math.floor(entry.height)
        : undefined;
    out.push({
      id,
      mimeType: mimeType as ImageAttachmentMimeType,
      dataBase64,
      ...(fileName !== undefined ? { fileName } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {})
    });
  }
  return out;
}

function parseRpcFileAttachments(
  params: Record<string, unknown>
): ChatFileAttachment[] | undefined {
  const raw = params.fileAttachments;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new OrchestratorValidationError('RPC parameter "fileAttachments" must be an array.');
  }
  const out: ChatFileAttachment[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const entry = raw[idx];
    if (!isRecord(entry)) {
      throw new OrchestratorValidationError(
        `RPC parameter "fileAttachments[${idx}]" must be an object.`
      );
    }
    const id =
      typeof entry.id === 'string' && entry.id.trim().length > 0
        ? entry.id.trim()
        : `file_att_${idx + 1}`;
    const fileName =
      typeof entry.fileName === 'string' && entry.fileName.trim().length > 0
        ? entry.fileName.trim()
        : '';
    if (!fileName) {
      throw new OrchestratorValidationError(
        `RPC parameter "fileAttachments[${idx}].fileName" must be a non-empty string.`
      );
    }
    const rawFormat = typeof entry.format === 'string' ? entry.format.trim() : 'text';
    const format: ExtractedDocumentFormat = VALID_EXTRACTED_DOC_FORMATS.has(
      rawFormat as ExtractedDocumentFormat
    )
      ? (rawFormat as ExtractedDocumentFormat)
      : 'text';
    if (typeof entry.textContent !== 'string') {
      throw new OrchestratorValidationError(
        `RPC parameter "fileAttachments[${idx}].textContent" must be a string.`
      );
    }
    const wasTruncated =
      entry.truncated === true || entry.textContent.length > MAX_ATTACHMENT_TEXT_CHARS;
    const textContent =
      entry.textContent.length > MAX_ATTACHMENT_TEXT_CHARS
        ? entry.textContent.slice(0, MAX_ATTACHMENT_TEXT_CHARS)
        : entry.textContent;
    const mimeType =
      typeof entry.mimeType === 'string' && entry.mimeType.trim().length > 0
        ? entry.mimeType.trim()
        : undefined;
    const sizeBytes =
      typeof entry.sizeBytes === 'number' &&
      Number.isFinite(entry.sizeBytes) &&
      entry.sizeBytes >= 0
        ? Math.floor(entry.sizeBytes)
        : undefined;
    out.push({
      id,
      fileName,
      ...(mimeType !== undefined ? { mimeType } : {}),
      format,
      textContent,
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(wasTruncated ? { truncated: true } : {})
    });
  }
  return out;
}

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const a = sha256Buffer(expected);
  const b = sha256Buffer(actual);
  return timingSafeEqual(a, b);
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

function parseGlobalProjectCursors(
  rawHeader: string | string[] | undefined,
  rawQuery: string | null
): { provided: false } | { provided: true; cursors: Map<string, number> } | { error: string } {
  const candidate = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) ?? rawQuery ?? undefined;
  if (candidate === undefined) {
    return { provided: false };
  }
  const trimmed = candidate.trim();
  if (trimmed.length === 0) {
    return { provided: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { error: 'Invalid X-Fugue-Project-Cursors JSON payload.' };
  }
  if (!isRecord(parsed)) {
    return { error: 'X-Fugue-Project-Cursors must be a JSON object mapping projectId to seq.' };
  }
  const cursors = new Map<string, number>();
  for (const [projId, rawSeq] of Object.entries(parsed)) {
    const cleanId = projId.trim();
    if (!cleanId) {
      continue;
    }
    if (typeof rawSeq !== 'number' || !Number.isSafeInteger(rawSeq) || rawSeq < 0) {
      return {
        error: `Cursor for project "${cleanId}" must be a non-negative safe integer.`
      };
    }
    cursors.set(cleanId, rawSeq);
  }
  return { provided: true, cursors };
}

function mergeProjectBacklogQueues(queues: EventEnvelope[][]): EventEnvelope[] {
  const nonEmpty = queues
    .filter((q) => q.length > 0)
    .map((events) => ({ events, index: 0 }));
  if (nonEmpty.length === 0) {
    return [];
  }
  if (nonEmpty.length === 1) {
    return nonEmpty[0]!.events;
  }

  const merged: EventEnvelope[] = [];
  while (true) {
    let bestIdx = -1;
    let bestEnv: EventEnvelope | undefined;
    for (let i = 0; i < nonEmpty.length; i += 1) {
      const slot = nonEmpty[i]!;
      if (slot.index >= slot.events.length) {
        continue;
      }
      const candidate = slot.events[slot.index]!;
      if (
        !bestEnv ||
        candidate.timestamp < bestEnv.timestamp ||
        (candidate.timestamp === bestEnv.timestamp &&
          (candidate.projectId < bestEnv.projectId ||
            (candidate.projectId === bestEnv.projectId && candidate.seq < bestEnv.seq)))
      ) {
        bestEnv = candidate;
        bestIdx = i;
      }
    }
    if (bestIdx === -1 || !bestEnv) {
      break;
    }
    merged.push(bestEnv);
    nonEmpty[bestIdx]!.index += 1;
  }
  return merged;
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
 * - `GET /events?projectId=<id>&lastSeenSeq=<n>` & `GET /events?scope=all` (`X-Fugue-Project-Cursors`):
 *   scoped and global multiplexed SSE event streams with gap-free catch-up replay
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
  private readonly skillsManager?: SkillsManager;
  private readonly acpController?: GatewayAcpController;
  private readonly cloudConnector?: CloudConnector;
  private readonly allowLanAccessOpt?: boolean | (() => boolean);
  private readonly lanHostOverride?: string;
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
  private lanServer: Server | undefined;
  private lanBoundHost: string | undefined;
  private lanBoundPort: number | undefined;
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
    this.skillsManager = options.skillsManager;
    this.acpController = options.acpController;
    this.cloudConnector = options.cloudConnector;
    this.allowLanAccessOpt = options.allowLanAccess;
    this.lanHostOverride = options.lanHostOverride?.trim() || undefined;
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
    this.maxBodyBytes = options.maxBodyBytes ?? 4 * 1024 * 1024;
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

  /**
   * Dispatches a registered JSON-RPC method handler directly in-process (used by
   * `CloudConnector` Host-Node WebSocket relay so remote RPCs avoid HTTP loopback overhead).
   */
  async invokeRpcMethod(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    const handler = this.methods.get(method);
    if (!handler) {
      throw new OrchestratorValidationError(`Method not found: ${method}`);
    }
    const result = await handler(params);
    if (SYNC_MUTATION_RPC_METHODS.has(method)) {
      this.cloudConnector?.notifyLocalMutation();
    }
    return result;
  }

  isLanAccessAllowed(): boolean {
    if (typeof this.allowLanAccessOpt === 'function') {
      return Boolean(this.allowLanAccessOpt());
    }
    return Boolean(this.allowLanAccessOpt);
  }

  getLanPairingInfo(deviceName = 'Fugue Desktop'): CloudLanPairingInfo | undefined {
    if (this.boundPort === undefined || !this.isLanAccessAllowed()) {
      return undefined;
    }
    const host = this.lanBoundHost ?? this.lanHostOverride ?? detectPrimaryLanIpv4();
    if (!host) {
      return undefined;
    }
    const port = this.lanBoundPort ?? this.boundPort;
    const cleanName = deviceName.trim() || 'Fugue Desktop';
    return {
      lanUrl: `http://${host}:${port}`,
      qrPayload: `fugue://lan?host=${encodeURIComponent(host)}&port=${port}&token=${encodeURIComponent(this.daemonToken)}&name=${encodeURIComponent(cleanName)}`,
      host,
      port,
      deviceName: cleanName
    };
  }

  private async closeLanServer(): Promise<void> {
    const lanSrv = this.lanServer;
    this.lanServer = undefined;
    this.lanBoundHost = undefined;
    this.lanBoundPort = undefined;
    if (!lanSrv) {
      return;
    }
    await new Promise<void>((resolveClose) => {
      lanSrv.close(() => {
        resolveClose();
      });
      lanSrv.closeAllConnections();
    });
  }

  async syncLanListener(): Promise<void> {
    if (!this.server || this.boundPort === undefined) {
      return;
    }
    if (!this.isLanAccessAllowed()) {
      await this.closeLanServer();
      return;
    }
    const targetHost = this.lanHostOverride ?? detectPrimaryLanIpv4();
    if (!targetHost) {
      await this.closeLanServer();
      return;
    }
    if (targetHost === '127.0.0.1') {
      await this.closeLanServer();
      this.lanBoundHost = '127.0.0.1';
      this.lanBoundPort = this.boundPort;
      return;
    }
    if (this.lanServer && this.lanBoundHost === targetHost && this.lanBoundPort !== undefined) {
      return;
    }

    await this.closeLanServer();

    const tryBindPort = (portToTry: number): Promise<number> =>
      new Promise<number>((resolvePort, rejectBind) => {
        const candidate = createServer((req, res) => {
          void this.handleRequest(req, res);
        });
        candidate.once('error', (err) => {
          rejectBind(err);
        });
        candidate.listen(portToTry, targetHost, () => {
          candidate.removeAllListeners('error');
          const addr = candidate.address();
          if (!addr || typeof addr === 'string') {
            candidate.close();
            rejectBind(new Error('Unexpected non-TCP LAN server address'));
            return;
          }
          this.lanServer = candidate;
          resolvePort((addr as AddressInfo).port);
        });
      });

    try {
      const bound = await tryBindPort(this.boundPort);
      this.lanBoundHost = targetHost;
      this.lanBoundPort = bound;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE') {
        try {
          const fallbackBound = await tryBindPort(0);
          this.lanBoundHost = targetHost;
          this.lanBoundPort = fallbackBound;
          return;
        } catch {
          // Fall through
        }
      }
      // Synthetic `lanHostOverride` in unit tests or transient Wi-Fi interface transitions:
      // keep loopback server running and expose targetHost + primary boundPort for Host-header validation.
      if (this.lanHostOverride === targetHost) {
        this.lanBoundHost = targetHost;
        this.lanBoundPort = this.boundPort;
      }
    }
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
    await this.syncLanListener();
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

    await this.closeLanServer();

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
    const registerMethod = this.registerMethod.bind(this);

    this.registerMethod('gateway.ping', () => ({
      ok: true,
      status: 'ready' as const,
      timestamp: Date.now()
    }));

    this.registerMethod('system.resourceStatus', () => ({
      status: this.resourceGovernor ? this.resourceGovernor.getStatus() : null
    }));

    registerProjectAndAgentRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      worktreeManager: this.worktreeManager,
      sessionHost: this.sessionHost,
      providerVault: this.providerVault,
      runtimeSettings: this.runtimeSettings,
      modelRegistry: this.modelRegistry,
      generalWorkspaceRoot: this.generalWorkspaceRoot
    });

    registerWorkspaceRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      ...(this.sessionHost?.generateShortTextWithModel
        ? {
            generateCommitMessageWithLlm: this.sessionHost.generateShortTextWithModel.bind(
              this.sessionHost
            )
          }
        : {})
    });

    registerKnowledgeBaseRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      knowledgeEngine: this.knowledgeEngine,
      knowledgeStore: this.knowledgeStore,
      knowledgeIngestion: this.knowledgeIngestion,
      kbEmbeddingController: this.kbEmbeddingController,
      defaultEmbeddingModel: this.defaultEmbeddingModel,
      defaultEmbeddingDim: this.defaultEmbeddingDim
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
      const isRunning = Boolean(this.sessionHost?.isAgentRunning?.(agentId));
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
      // When the agent is actively running in memory, live InteractionRegistry lists are authoritative.
      // When idle (e.g. after daemon restart), fall back to persisted unresolved event_log approvals/choices
      // if no live waiters exist so pre-restart cards remain actionable via session.approveTool/answerChoice.
      const effectiveApprovals =
        isRunning || (livePendingApprovals && livePendingApprovals.length > 0)
          ? livePendingApprovals
          : undefined;
      const effectiveChoices =
        isRunning || (livePendingChoices && livePendingChoices.length > 0)
          ? livePendingChoices
          : undefined;
      return this.orchestrator.getAgentHistory(projectId, agentId, {
        ...(limit !== undefined ? { limit: Math.floor(limit) } : {}),
        ...(effectiveApprovals !== undefined ? { livePendingApprovals: effectiveApprovals } : {}),
        ...(effectiveChoices !== undefined ? { livePendingChoices: effectiveChoices } : {})
      });
    });

    this.registerMethod('session.searchMessages', (params): SessionSearchMessagesRpcResult => {
      const query = typeof params.query === 'string' ? params.query : '';
      const projectId = readRpcOptionalString(params, 'projectId');
      const includeArchived = readRpcOptionalBoolean(params, 'includeArchived');
      const limit = readRpcOptionalFiniteNumber(params, 'limit');
      return this.orchestrator.searchMessages({
        query,
        ...(projectId !== undefined ? { projectId } : {}),
        ...(includeArchived !== undefined ? { includeArchived } : {}),
        ...(limit !== undefined ? { limit } : {})
      });
    });

    this.registerMethod(
      'session.extractFileAttachment',
      async (params): Promise<SessionExtractFileAttachmentRpcResult> => {
        const fileName = readRpcRequiredString(params, 'fileName').trim();
        const mimeType = readRpcOptionalString(params, 'mimeType')?.trim() || undefined;
        const rawContentBase64 = readRpcOptionalString(params, 'contentBase64');
        const rawContentText = readRpcOptionalString(params, 'contentText');
        const rawFilePath = readRpcOptionalString(params, 'filePath');

        if (isBlockedSensitiveKbPath(fileName) || (rawFilePath && isBlockedSensitiveKbPath(rawFilePath))) {
          throw new OrchestratorValidationError(
            `Blocked sensitive file "${fileName}" cannot be attached.`
          );
        }

        let bytes: Uint8Array;
        if (rawContentBase64 !== undefined && rawContentBase64.length > 0) {
          const buf = Buffer.from(rawContentBase64, 'base64');
          if (buf.byteLength > MAX_ATTACHMENT_EXTRACT_FILE_BYTES) {
            throw new OrchestratorValidationError(
              `File "${fileName}" exceeds the 20 MiB chat attachment limit.`
            );
          }
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        } else if (rawContentText !== undefined) {
          const buf = Buffer.from(rawContentText, 'utf8');
          if (buf.byteLength > MAX_ATTACHMENT_EXTRACT_FILE_BYTES) {
            throw new OrchestratorValidationError(
              `File "${fileName}" exceeds the 20 MiB chat attachment limit.`
            );
          }
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        } else if (rawFilePath && rawFilePath.trim().length > 0) {
          const allowedRoots: string[] = [];
          for (const proj of this.orchestrator.store.listProjects()) {
            if (proj.workspaceRoot && proj.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
              allowedRoots.push(proj.workspaceRoot);
              for (const ag of this.orchestrator.store.listProjectAgents(proj.projectId)) {
                if (ag.worktreePath) {
                  allowedRoots.push(ag.worktreePath);
                }
              }
            }
          }
          let resolved: string | undefined;
          for (const root of allowedRoots) {
            try {
              const canonRoot = await realpath(path.resolve(root));
              resolved = await assertPathInSandbox(canonRoot, rawFilePath.trim(), 'read');
              break;
            } catch {
              // Check next registered workspace root
            }
          }
          if (!resolved) {
            throw new OrchestratorValidationError(
              `File path "${fileName}" is outside registered workspaces; pass contentBase64 from the desktop file picker.`
            );
          }
          if (isBlockedSensitiveKbPath(resolved)) {
            throw new OrchestratorValidationError(
              `Blocked sensitive file "${fileName}" cannot be attached.`
            );
          }
          const st = await stat(resolved).catch(() => undefined);
          if (!st || !st.isFile()) {
            throw new OrchestratorNotFoundError(`File not found: ${fileName}`);
          }
          if (st.size > MAX_ATTACHMENT_EXTRACT_FILE_BYTES) {
            throw new OrchestratorValidationError(
              `File "${fileName}" exceeds the 20 MiB chat attachment limit.`
            );
          }
          const buf = await readFile(resolved);
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        } else {
          throw new OrchestratorValidationError(
            'RPC method "session.extractFileAttachment" requires contentBase64, contentText, or a sandboxed filePath.'
          );
        }

        let extracted: ReturnType<typeof extractDocumentTextFromBuffer>;
        try {
          extracted = extractDocumentTextFromBuffer(bytes, fileName);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new OrchestratorValidationError(`Failed to extract "${fileName}": ${detail}`);
        }

        const truncated = extracted.text.length > MAX_ATTACHMENT_TEXT_CHARS;
        const textContent = truncated
          ? extracted.text.slice(0, MAX_ATTACHMENT_TEXT_CHARS)
          : extracted.text;

        return {
          attachment: {
            id: `file_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
            fileName,
            ...(mimeType !== undefined ? { mimeType } : {}),
            format: extracted.format,
            textContent,
            sizeBytes: bytes.byteLength,
            ...(truncated ? { truncated: true } : {})
          },
          ...(extracted.pageCount !== undefined ? { pageCount: extracted.pageCount } : {}),
          ...(extracted.warning !== undefined ? { warning: extracted.warning } : {})
        };
      }
    );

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
        const attachments = parseRpcImageAttachments(params);
        const fileAttachments = parseRpcFileAttachments(params);
        let prompt: string;
        if (
          (attachments && attachments.length > 0) ||
          (fileAttachments && fileAttachments.length > 0)
        ) {
          if (params.prompt === undefined || params.prompt === null) {
            prompt = '';
          } else if (typeof params.prompt === 'string') {
            prompt = params.prompt;
          } else {
            throw new OrchestratorValidationError('RPC parameter "prompt" must be a string.');
          }
        } else {
          prompt = readRpcRequiredString(params, 'prompt');
        }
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
          ...(swarmMode !== undefined ? { swarmMode } : {}),
          ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
          ...(fileAttachments !== undefined && fileAttachments.length > 0
            ? { fileAttachments }
            : {})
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
            const restoreFiles = readRpcOptionalBoolean(params, 'restoreFiles');
            return rewindFn({
              agentId,
              messageId,
              ...(projectId !== undefined ? { projectId } : {}),
              ...(restoreFiles !== undefined ? { restoreFiles } : {})
            });
          }
        );
      }

      if (sessionHost.compactSession) {
        const compactFn = sessionHost.compactSession.bind(sessionHost);
        this.registerMethod(
          'session.compact',
          async (params): Promise<SessionCompactRpcResult> => {
            const projectId = readRpcRequiredString(params, 'projectId');
            const agentId = readRpcRequiredString(params, 'agentId');
            const focus = readRpcOptionalString(params, 'focus');
            return compactFn({
              projectId,
              agentId,
              ...(focus !== undefined ? { focus } : {})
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

    if (this.acpController) {
      const acpController = this.acpController;
      const validPresets = new Set<AcpPresetId | 'custom'>([
        'claude-code',
        'codex',
        'gemini',
        'dsh',
        'opencode',
        'custom'
      ]);

      this.registerMethod('acp.listAgents', async (): Promise<AcpListAgentsRpcResult> => ({
        agents: await acpController.listAgents()
      }));

      this.registerMethod(
        'acp.configureAgent',
        async (params): Promise<AcpConfigureAgentRpcResult> => {
          const id = readRpcRequiredString(params, 'id');
          const rawPresetId = readRpcOptionalString(params, 'presetId');
          if (
            rawPresetId !== undefined &&
            !validPresets.has(rawPresetId as AcpPresetId | 'custom')
          ) {
            throw new OrchestratorValidationError(
              `RPC parameter "presetId" must be claude-code|codex|gemini|dsh|opencode|custom, got "${rawPresetId}".`
            );
          }
          if (typeof params.enabled !== 'boolean') {
            throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
          }
          const displayName = readRpcOptionalString(params, 'displayName');
          const description = readRpcOptionalString(params, 'description');
          const command = readRpcOptionalString(params, 'command');
          const args = readRpcOptionalStringArray(params, 'args');
          const env = readRpcOptionalStringRecord(params, 'env');
          const probeNow = readRpcOptionalBoolean(params, 'probeNow');

          let defaultModel: string | null | undefined;
          if (params.defaultModel !== undefined) {
            if (params.defaultModel === null) {
              defaultModel = null;
            } else if (typeof params.defaultModel === 'string') {
              const trimmed = params.defaultModel.trim();
              defaultModel = trimmed.length > 0 ? trimmed : null;
            } else {
              throw new OrchestratorValidationError(
                'RPC parameter "defaultModel" must be a string or null.'
              );
            }
          }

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

          const configParams: AcpConfigureAgentRpcParams = {
            id,
            enabled: params.enabled,
            ...(rawPresetId !== undefined
              ? { presetId: rawPresetId as AcpPresetId | 'custom' }
              : {}),
            ...(displayName !== undefined ? { displayName } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(command !== undefined ? { command } : {}),
            ...(args !== undefined ? { args } : {}),
            ...(env !== undefined ? { env } : {}),
            ...(defaultModel !== undefined ? { defaultModel } : {}),
            ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
            ...(probeNow !== undefined ? { probeNow } : {})
          };
          return {
            agent: await acpController.configureAgent(configParams)
          };
        }
      );

      this.registerMethod(
        'acp.removeCustomAgent',
        async (params): Promise<AcpRemoveCustomAgentRpcResult> => {
          const id = readRpcRequiredString(params, 'id');
          return acpController.removeCustomAgent(id);
        }
      );
    }

    if (this.cloudConnector) {
      const cloud = this.cloudConnector;
      const validOAuthProviders = new Set<Exclude<CloudAuthProvider, 'email'>>([
        'github',
        'google',
        'apple'
      ]);

      this.registerMethod('cloud.getStatus', async (): Promise<CloudGetStatusRpcResult> =>
        cloud.getStatus()
      );

      this.registerMethod(
        'cloud.requestEmailCode',
        async (params): Promise<CloudRequestEmailCodeRpcResult> => {
          const email = readRpcRequiredString(params, 'email');
          const serverUrl = readRpcOptionalString(params, 'serverUrl');
          return cloud.requestEmailCode({
            email,
            ...(serverUrl !== undefined ? { serverUrl } : {})
          });
        }
      );

      this.registerMethod(
        'cloud.verifyEmail',
        async (params): Promise<CloudVerifyEmailRpcResult> => {
          const email = readRpcRequiredString(params, 'email');
          const serverUrl = readRpcOptionalString(params, 'serverUrl');
          const code = readRpcOptionalString(params, 'code');
          const password = readRpcOptionalString(params, 'password');
          const displayName = readRpcOptionalString(params, 'displayName');
          return cloud.verifyEmail({
            email,
            ...(serverUrl !== undefined ? { serverUrl } : {}),
            ...(code !== undefined ? { code } : {}),
            ...(password !== undefined ? { password } : {}),
            ...(displayName !== undefined ? { displayName } : {})
          });
        }
      );

      this.registerMethod(
        'cloud.startOAuth',
        async (params): Promise<CloudStartOAuthRpcResult> => {
          const rawProvider = readRpcRequiredString(params, 'provider');
          if (!validOAuthProviders.has(rawProvider as Exclude<CloudAuthProvider, 'email'>)) {
            throw new OrchestratorValidationError(
              `RPC parameter "provider" must be github|google|apple, got "${rawProvider}".`
            );
          }
          const serverUrl = readRpcOptionalString(params, 'serverUrl');
          return cloud.startOAuth({
            provider: rawProvider as Exclude<CloudAuthProvider, 'email'>,
            ...(serverUrl !== undefined ? { serverUrl } : {})
          });
        }
      );

      this.registerMethod(
        'cloud.completeOAuth',
        async (params): Promise<CloudCompleteOAuthRpcResult> => {
          const rawProvider = readRpcRequiredString(params, 'provider');
          if (!validOAuthProviders.has(rawProvider as Exclude<CloudAuthProvider, 'email'>)) {
            throw new OrchestratorValidationError(
              `RPC parameter "provider" must be github|google|apple, got "${rawProvider}".`
            );
          }
          const code = readRpcOptionalString(params, 'code') ?? '';
          const state = readRpcOptionalString(params, 'state');
          const idToken = readRpcOptionalString(params, 'idToken');
          const serverUrl = readRpcOptionalString(params, 'serverUrl');
          return cloud.completeOAuth({
            provider: rawProvider as Exclude<CloudAuthProvider, 'email'>,
            code,
            ...(state !== undefined ? { state } : {}),
            ...(idToken !== undefined ? { idToken } : {}),
            ...(serverUrl !== undefined ? { serverUrl } : {})
          });
        }
      );

      this.registerMethod('cloud.logout', async (): Promise<CloudLogoutRpcResult> =>
        cloud.logout()
      );

      this.registerMethod(
        'cloud.unlockSync',
        async (params): Promise<CloudUnlockSyncRpcResult> => {
          const passphrase = readRpcRequiredString(params, 'passphrase');
          return cloud.unlockSync({ passphrase });
        }
      );

      this.registerMethod('cloud.syncNow', async (): Promise<CloudSyncNowRpcResult> =>
        cloud.syncNow()
      );

      this.registerMethod(
        'cloud.setHostRelay',
        async (params): Promise<CloudSetHostRelayRpcResult> => {
          if (typeof params.enabled !== 'boolean') {
            throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
          }
          const deviceName = readRpcOptionalString(params, 'deviceName');
          await cloud.setHostRelay({
            enabled: params.enabled,
            ...(deviceName !== undefined ? { deviceName } : {})
          });
          await this.syncLanListener();
          return cloud.getStatus();
        }
      );

      this.registerMethod(
        'cloud.createPairToken',
        async (): Promise<CloudCreatePairTokenRpcResult> => cloud.createPairToken()
      );

      this.registerMethod(
        'cloud.revokeDevice',
        async (params): Promise<CloudRevokeDeviceRpcResult> => {
          const targetDeviceId = readRpcRequiredString(params, 'targetDeviceId');
          return cloud.revokeDevice({ targetDeviceId });
        }
      );

      this.registerMethod(
        'cloud.proxyRemoteRpc',
        async (params): Promise<CloudProxyRemoteRpcResult> => {
          const targetDeviceId = readRpcRequiredString(params, 'targetDeviceId');
          const method = readRpcRequiredString(params, 'method');
          return cloud.proxyRemoteRpc({
            targetDeviceId,
            method,
            ...(params.params !== undefined ? { params: params.params } : {})
          });
        }
      );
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
        const baseUrl = rawBaseUrl && rawBaseUrl.length > 0 ? rawBaseUrl : fallbackCred?.baseUrl;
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
            // Do not fail model listing if vault is locked/corrupt or outside-workspace check fails.
          }
        }

        if (this.runtimeSettings && this.modelRegistry) {
          for (const fetched of stampedModels) {
            const existingCfg = this.runtimeSettings.getConfiguredModel(fetched.id, {
              providerId: effectiveProviderId,
              provider: fetched.provider,
              dialect: fetched.dialect,
              ...(baseUrl !== undefined ? { baseUrl } : {})
            });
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

            const existingProfile =
              this.modelRegistry.getScoped({
                modelId: fetched.id,
                providerId: existingProviderId,
                provider: refreshedItem.provider,
                dialect: refreshedItem.dialect,
                baseUrl: refreshedItem.baseUrl
              }) ?? this.modelRegistry.get(fetched.id);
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
              const currentPrimary = this.modelRegistry.get(refreshedProfile.id);
              const primaryAccountId = currentPrimary
                ? inferProviderAccountId({
                    provider: currentPrimary.provider,
                    providerId: currentPrimary.providerId,
                    dialect: currentPrimary.dialect,
                    baseUrl: currentPrimary.baseUrl,
                    modelId: currentPrimary.id
                  })
                : undefined;
              if (!currentPrimary || primaryAccountId === existingProviderId) {
                this.modelRegistry.register(refreshedProfile);
              } else {
                this.modelRegistry.registerScoped(refreshedProfile);
              }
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

      const buildVaultStatusResult = (): ProviderListCredentialsRpcResult => {
        const vaultError = vault.getVaultError();
        return {
          credentials: vault.listStatuses(),
          accounts: vault.listAccountStatuses(),
          vaultState: vault.getVaultState(),
          ...(vaultError !== undefined ? { vaultError } : {})
        };
      };

      this.registerMethod('provider.listCredentials', buildVaultStatusResult);
      this.registerMethod('provider.credentialsStatus', buildVaultStatusResult);
      this.registerMethod('provider.accounts', buildVaultStatusResult);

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
              const { baseUrl: prevBaseUrl, ...restCfg } = cfg;
              const nextCfg: ProviderModelConfigItem = {
                ...restCfg,
                providerId: cfgAccountId,
                ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
              };
              await this.runtimeSettings.removeConfiguredModel(cfg.modelId, {
                providerId: cfgAccountId,
                provider: cfg.provider,
                dialect: cfg.dialect,
                ...(prevBaseUrl !== undefined ? { baseUrl: prevBaseUrl } : {})
              });
              await this.runtimeSettings.upsertConfiguredModel(nextCfg);
              const existingProfile =
                this.modelRegistry.getScoped({
                  modelId: cfg.modelId,
                  providerId: cfgAccountId,
                  provider: cfg.provider,
                  dialect: cfg.dialect,
                  baseUrl: prevBaseUrl
                }) ?? this.modelRegistry.get(cfg.modelId);
              if (existingProfile) {
                const { baseUrl: _prevProfileUrl, ...restProfile } = existingProfile;
                try {
                  this.modelRegistry.registerScoped({
                    ...restProfile,
                    providerId: cfgAccountId,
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
                : providerId
                  ? vault.resolveRawCredential(provider, providerId)
                  : vault.resolveRawCredential(provider);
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
        const rawProvider = readRpcOptionalString(params, 'provider');
        const provider = rawProvider ? requireProvider(rawProvider) : undefined;
        const providerId = normalizeProviderId(params.providerId);
        const baseUrl = readRpcOptionalString(params, 'baseUrl')?.trim() || undefined;
        const hasScope =
          providerId !== undefined || baseUrl !== undefined || provider !== undefined;

        const existing = hasScope
          ? modelRegistry.getScoped({
              modelId,
              ...(providerId !== undefined ? { providerId } : {}),
              ...(provider !== undefined ? { provider } : {}),
              ...(baseUrl !== undefined ? { baseUrl } : {})
            })
          : modelRegistry.get(modelId);
        if (!existing) {
          throw new OrchestratorNotFoundError(`Unknown model profile: ${modelId}`);
        }
        validateSweetSpotConfig({
          ...existing,
          effectiveContextLimit
        });
        const updatedProfile = hasScope
          ? modelRegistry.setScopedEffectiveContextLimit(
              {
                modelId,
                ...(providerId !== undefined
                  ? { providerId }
                  : existing.providerId !== undefined
                    ? { providerId: existing.providerId }
                    : {}),
                provider: provider ?? existing.provider,
                dialect: existing.dialect,
                ...(baseUrl !== undefined
                  ? { baseUrl }
                  : existing.baseUrl !== undefined
                    ? { baseUrl: existing.baseUrl }
                    : {})
              },
              effectiveContextLimit
            )
          : modelRegistry.setEffectiveContextLimit(modelId, effectiveContextLimit);

        const existingCfg = hasScope
          ? this.runtimeSettings?.getConfiguredModel(modelId, {
              ...(providerId !== undefined ? { providerId } : {}),
              ...(provider !== undefined ? { provider } : {}),
              ...(baseUrl !== undefined ? { baseUrl } : {})
            })
          : this.runtimeSettings?.getConfiguredModel(modelId);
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
        const rawUpdateChannel = readRpcOptionalString(params, 'updateChannel');
        let updateChannel: UpdateChannel | undefined;
        if (rawUpdateChannel !== undefined) {
          if (rawUpdateChannel !== 'stable' && rawUpdateChannel !== 'beta') {
            throw new OrchestratorValidationError(
              `RPC parameter "updateChannel" must be stable|beta, got "${rawUpdateChannel}".`
            );
          }
          updateChannel = rawUpdateChannel;
        }
        const patch: PreferencesUpdateRpcParams = {
          ...(customInstructions !== undefined ? { customInstructions } : {}),
          ...(defaultExpandThinking !== undefined ? { defaultExpandThinking } : {}),
          ...(desktopNotifications !== undefined ? { desktopNotifications } : {}),
          ...(swarmMaxWorkers !== undefined ? { swarmMaxWorkers } : {}),
          ...(updateChannel !== undefined ? { updateChannel } : {})
        };
        const preferences = await this.runtimeSettings.updateGeneralPreferences(patch);
        return { preferences };
      }
    );

    const skillsManager = this.skillsManager;
    if (skillsManager) {
      this.registerMethod('skills.list', async (params): Promise<SkillsListRpcResult> => {
        const projectId = readRpcOptionalString(params, 'projectId');
        const rawScope = readRpcOptionalString(params, 'scope');
        if (rawScope !== undefined && rawScope !== 'global' && rawScope !== 'project') {
          throw new OrchestratorValidationError(
            `RPC parameter "scope" must be global|project, got "${rawScope}".`
          );
        }
        return skillsManager.listSkills({
          ...(projectId !== undefined ? { projectId } : {}),
          ...(rawScope !== undefined ? { scope: rawScope as SkillScope } : {})
        });
      });

      this.registerMethod('skills.get', async (params): Promise<SkillsGetRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        const projectId = readRpcOptionalString(params, 'projectId');
        return skillsManager.getSkill({
          id,
          ...(projectId !== undefined ? { projectId } : {})
        });
      });

      this.registerMethod('skills.upsert', async (params): Promise<SkillsUpsertRpcResult> => {
        const id = readRpcOptionalString(params, 'id');
        const slug = readRpcOptionalString(params, 'slug');
        const name = readRpcRequiredString(params, 'name');
        const description = readRpcOptionalString(params, 'description');
        const rawScope = readRpcRequiredString(params, 'scope');
        if (rawScope !== 'global' && rawScope !== 'project') {
          throw new OrchestratorValidationError(
            `RPC parameter "scope" must be global|project, got "${rawScope}".`
          );
        }
        const projectId = readRpcOptionalString(params, 'projectId');
        const enabled = readRpcOptionalBoolean(params, 'enabled');
        const content =
          params.content === undefined || params.content === null
            ? ''
            : readRpcRequiredString(params, 'content');
        return skillsManager.upsertSkill({
          ...(id !== undefined ? { id } : {}),
          ...(slug !== undefined ? { slug } : {}),
          name,
          ...(description !== undefined ? { description } : {}),
          scope: rawScope,
          ...(projectId !== undefined ? { projectId } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
          content
        });
      });

      this.registerMethod('skills.toggle', async (params): Promise<SkillsToggleRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        if (typeof params.enabled !== 'boolean') {
          throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
        }
        const projectId = readRpcOptionalString(params, 'projectId');
        return skillsManager.toggleSkill({
          id,
          enabled: params.enabled,
          ...(projectId !== undefined ? { projectId } : {})
        });
      });

      this.registerMethod('skills.delete', async (params): Promise<SkillsDeleteRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        const projectId = readRpcOptionalString(params, 'projectId');
        return skillsManager.deleteSkill({
          id,
          ...(projectId !== undefined ? { projectId } : {})
        });
      });

      this.registerMethod(
        'skills.importExternal',
        async (params): Promise<SkillsImportExternalRpcResult> => {
          const rawSources = readRpcOptionalStringArray(params, 'sources');
          const sources = rawSources?.filter(
            (s): s is ExternalSkillImportSource =>
              s === 'antigravity' || s === 'claude' || s === 'codex' || s === 'cursor'
          );
          const rawTargetScope = readRpcOptionalString(params, 'targetScope');
          if (
            rawTargetScope !== undefined &&
            rawTargetScope !== 'global' &&
            rawTargetScope !== 'project'
          ) {
            throw new OrchestratorValidationError(
              `RPC parameter "targetScope" must be global|project, got "${rawTargetScope}".`
            );
          }
          const projectId = readRpcOptionalString(params, 'projectId');
          const importSkills = readRpcOptionalBoolean(params, 'importSkills');
          const importRules = readRpcOptionalBoolean(params, 'importRules');
          const importMcp = readRpcOptionalBoolean(params, 'importMcp');
          const overwriteExisting = readRpcOptionalBoolean(params, 'overwriteExisting');
          return skillsManager.importExternal({
            ...(sources !== undefined ? { sources } : {}),
            ...(rawTargetScope !== undefined ? { targetScope: rawTargetScope } : {}),
            ...(projectId !== undefined ? { projectId } : {}),
            ...(importSkills !== undefined ? { importSkills } : {}),
            ...(importRules !== undefined ? { importRules } : {}),
            ...(importMcp !== undefined ? { importMcp } : {}),
            ...(overwriteExisting !== undefined ? { overwriteExisting } : {})
          });
        }
      );

      this.registerMethod('memory.update', async (params): Promise<MemoryUpdateRpcResult> => {
        const rawScope = readRpcRequiredString(params, 'scope');
        if (rawScope !== 'global' && rawScope !== 'project') {
          throw new OrchestratorValidationError(
            `RPC parameter "scope" must be global|project, got "${rawScope}".`
          );
        }
        const projectId = readRpcOptionalString(params, 'projectId');
        const content =
          params.content !== undefined && params.content !== null
            ? typeof params.content === 'string'
              ? params.content
              : (() => {
                  throw new OrchestratorValidationError('RPC parameter "content" must be a string.');
                })()
            : undefined;
        const appendRule = readRpcOptionalString(params, 'appendRule');
        return skillsManager.updateMemory({
          scope: rawScope,
          ...(projectId !== undefined ? { projectId } : {}),
          ...(content !== undefined ? { content } : {}),
          ...(appendRule !== undefined ? { appendRule } : {})
        });
      });
    }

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
          const profile =
            modelRegistry?.getScoped({
              modelId: item.modelId,
              providerId,
              provider: item.provider,
              dialect: item.dialect,
              baseUrl: item.baseUrl
            }) ?? modelRegistry?.get(item.modelId);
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
          const providerId = normalizeProviderId(params.providerId);
          const rawProvider = readRpcOptionalString(params, 'provider');
          const provider = rawProvider ? requireProvider(rawProvider) : undefined;
          const baseUrl = readRpcOptionalString(params, 'baseUrl')?.trim() || undefined;
          const hasScope =
            providerId !== undefined || provider !== undefined || baseUrl !== undefined;
          const removed = await runtimeSettings.removeConfiguredModel(
            modelId,
            hasScope
              ? {
                  ...(providerId !== undefined ? { providerId } : {}),
                  ...(provider !== undefined ? { provider } : {}),
                  ...(baseUrl !== undefined ? { baseUrl } : {})
                }
              : undefined
          );
          return { ok: removed, modelId };
        }
      );

      if (modelRegistry) {
        this.registerMethod(
          'model.updateConfig',
          async (params): Promise<ProviderModelConfigItem> => {
            const modelId = readRpcRequiredString(params, 'modelId').trim();
            const rawProvider = readRpcOptionalString(params, 'provider');
            const explicitProviderId = normalizeProviderId(params.providerId);
            let explicitBaseUrl: string | null | undefined;
            if (params.baseUrl !== undefined) {
              if (params.baseUrl === null) {
                explicitBaseUrl = null;
              } else if (typeof params.baseUrl === 'string') {
                explicitBaseUrl = params.baseUrl.trim();
              } else {
                throw new OrchestratorValidationError('RPC parameter "baseUrl" must be a string.');
              }
            }

            const hasExplicitScope =
              explicitProviderId !== undefined ||
              (typeof explicitBaseUrl === 'string' && explicitBaseUrl.length > 0);
            const fallbackUnscopedCfg = runtimeSettings.getConfiguredModel(modelId);
            const builtinProfile = modelRegistry.get(modelId);

            const provider = rawProvider
              ? requireProvider(rawProvider)
              : (fallbackUnscopedCfg?.provider ?? builtinProfile?.provider);
            if (!provider) {
              throw new OrchestratorValidationError(
                `RPC parameter "provider" is required when configuring unknown model "${modelId}".`
              );
            }

            const normalizedExplicitBaseUrl =
              typeof explicitBaseUrl === 'string' && explicitBaseUrl.length > 0
                ? normalizeModelBaseUrl(provider, explicitBaseUrl)
                : undefined;

            const rawDialect = readRpcOptionalString(params, 'dialect');
            if (rawDialect !== undefined && !VALID_DIALECTS.has(rawDialect as ProviderDialect)) {
              throw new OrchestratorValidationError(`Unsupported model dialect: "${rawDialect}".`);
            }

            // P1-16: Look up existing config/profile strictly within the requested (providerId, baseUrl, modelId)
            // scope when explicit scope fields are supplied, preventing trust-domain bleed across endpoints!
            const existingCfg = hasExplicitScope
              ? runtimeSettings.getConfiguredModel(modelId, {
                  provider,
                  ...(explicitProviderId !== undefined ? { providerId: explicitProviderId } : {}),
                  ...(rawDialect !== undefined ? { dialect: rawDialect as ProviderDialect } : {}),
                  ...(normalizedExplicitBaseUrl !== undefined
                    ? { baseUrl: normalizedExplicitBaseUrl }
                    : {})
                })
              : fallbackUnscopedCfg;

            let baseUrl: string | undefined;
            if (explicitBaseUrl === null) {
              baseUrl = undefined;
            } else if (normalizedExplicitBaseUrl !== undefined) {
              baseUrl = normalizedExplicitBaseUrl;
            } else if (existingCfg?.baseUrl !== undefined) {
              baseUrl = existingCfg.baseUrl;
            } else if (!hasExplicitScope) {
              baseUrl = builtinProfile?.baseUrl;
            }

            const dialect: ProviderDialect =
              (rawDialect as ProviderDialect | undefined) ??
              existingCfg?.dialect ??
              builtinProfile?.dialect ??
              defaultDialectForProvider(provider);

            const inheritedProviderId =
              existingCfg?.provider === provider
                ? existingCfg.providerId
                : !hasExplicitScope && builtinProfile?.provider === provider
                  ? builtinProfile.providerId
                  : undefined;
            const resolvedProviderId = inferProviderAccountId({
              provider,
              providerId: explicitProviderId ?? inheritedProviderId,
              dialect,
              baseUrl,
              modelId
            });

            const existingScopedProfile = modelRegistry.getScoped({
              modelId,
              providerId: resolvedProviderId,
              provider,
              dialect,
              ...(baseUrl !== undefined ? { baseUrl } : {})
            });
            const referenceProfile = existingScopedProfile ?? builtinProfile;

            const rawDisplayName = readRpcOptionalString(params, 'displayName');
            const displayName =
              rawDisplayName && rawDisplayName.trim().length > 0
                ? rawDisplayName.trim()
                : (existingCfg?.displayName ?? referenceProfile?.displayName ?? modelId);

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
              referenceProfile?.maxContextWindow ??
              128_000;
            const maxOutputTokens =
              readRpcOptionalFiniteNumber(params, 'maxOutputTokens') ??
              existingCfg?.maxOutputTokens ??
              referenceProfile?.maxOutputTokens ??
              16_384;
            const effectiveContextLimit =
              readRpcOptionalFiniteNumber(params, 'effectiveContextLimit') ??
              existingCfg?.effectiveContextLimit ??
              referenceProfile?.effectiveContextLimit ??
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
            // P1-16: Never inherit trustDomain from a differently-scoped profile — only from exact scoped match!
            const trustDomain: ModelTrustDomain =
              (rawTrustDomain as ModelTrustDomain | undefined) ??
              existingCfg?.trustDomain ??
              existingScopedProfile?.trustDomain ??
              'public_cloud';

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
              referenceProfile?.capabilities.thinkingSupport ??
              inferredThinking.thinkingSupport;

            const supportedReasoningEfforts: ExplicitReasoningEffort[] | undefined =
              thinkingSupport === 'effort_levels'
                ? explicitEfforts && explicitEfforts.length > 0
                  ? explicitEfforts
                  : existingCfg?.supportedReasoningEfforts &&
                      existingCfg.supportedReasoningEfforts.length > 0
                    ? [...existingCfg.supportedReasoningEfforts]
                    : referenceProfile?.capabilities.supportedReasoningEfforts &&
                        referenceProfile.capabilities.supportedReasoningEfforts.length > 0
                      ? [...referenceProfile.capabilities.supportedReasoningEfforts]
                      : inferredThinking.supportedReasoningEfforts ?? [...DEFAULT_REASONING_EFFORTS]
                : undefined;

            const candidateDefaultEffort: ExplicitReasoningEffort | undefined =
              thinkingSupport === 'effort_levels' && !clearingDefaultEffort
                ? (explicitDefaultEffort ??
                  existingCfg?.defaultReasoningEffort ??
                  referenceProfile?.capabilities.defaultReasoningEffort ??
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
                tools: referenceProfile?.capabilities.tools ?? true,
                thinking: thinkingSupport !== 'none',
                vision:
                  referenceProfile?.capabilities.vision ??
                  (provider === 'anthropic' || provider === 'gemini'),
                promptCaching: referenceProfile?.capabilities.promptCaching ?? true,
                thinkingSupport,
                ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
                ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
              },
              ...(existingScopedProfile?.pricingPerMillion
                ? { pricingPerMillion: existingScopedProfile.pricingPerMillion }
                : !hasExplicitScope && builtinProfile?.pricingPerMillion
                  ? { pricingPerMillion: builtinProfile.pricingPerMillion }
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
            if (hasExplicitScope) {
              modelRegistry.registerScoped(nextProfile);
            } else {
              modelRegistry.register(nextProfile);
            }
            return persisted;
          }
        );
      }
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

  private isLoopbackRemoteSocket(req: IncomingMessage): boolean {
    const remote = req.socket?.remoteAddress?.trim();
    if (!remote) {
      return true;
    }
    return (
      remote === '127.0.0.1' ||
      remote === '::1' ||
      remote === '::ffff:127.0.0.1'
    );
  }

  private isPermittedRemoteSocket(req: IncomingMessage): boolean {
    if (this.isLoopbackRemoteSocket(req)) {
      return true;
    }
    if (!this.isLanAccessAllowed()) {
      return false;
    }
    const remote = req.socket?.remoteAddress?.trim() ?? '';
    const ipv4 = remote.startsWith('::ffff:') ? remote.slice('::ffff:'.length) : remote;
    return isPrivateLanIpv4(ipv4);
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

    if (this.isLanAccessAllowed()) {
      // Accept strictly IPv4 private LAN literals (never DNS domain names, preserving anti-DNS-rebinding).
      const colonIdx = host.lastIndexOf(':');
      const hostIp = colonIdx > 0 ? host.slice(0, colonIdx) : host;
      const hostPortRaw = colonIdx > 0 ? host.slice(colonIdx + 1) : undefined;
      if (isPrivateLanIpv4(hostIp)) {
        if (hostPortRaw === undefined) {
          return true;
        }
        const allowedPorts = new Set<string>();
        if (this.boundPort !== undefined) {
          allowedPorts.add(String(this.boundPort));
        }
        if (this.lanBoundPort !== undefined) {
          allowedPorts.add(String(this.lanBoundPort));
        }
        return allowedPorts.has(hostPortRaw);
      }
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
    // 0. Source network interface check (loopback always allowed; private LAN IPv4 allowed only when LAN pairing is enabled)
    if (!this.isPermittedRemoteSocket(req)) {
      writeJson(res, 403, {
        error: 'FORBIDDEN_LAN_DISABLED',
        message: 'LAN remote access is not enabled on this desktop daemon.'
      });
      return;
    }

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
        'Access-Control-Allow-Headers':
          'Authorization, Content-Type, Last-Event-ID, X-Fugue-Project-Cursors',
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
      if (SYNC_MUTATION_RPC_METHODS.has(rpcReq.method)) {
        this.cloudConnector?.notifyLocalMutation();
      }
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

    let globalCursors: Map<string, number> | undefined;
    if (isGlobalScope) {
      const parsedCursors = parseGlobalProjectCursors(
        req.headers['x-fugue-project-cursors'],
        url.searchParams.get('cursors')
      );
      if ('error' in parsedCursors) {
        writeJson(
          res,
          400,
          {
            error: 'INVALID_PROJECT_CURSORS',
            message: parsedCursors.error
          },
          corsHeaders
        );
        return;
      }
      if (parsedCursors.provided) {
        globalCursors = parsedCursors.cursors;
      }
    } else if (projectId) {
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
    // macOS WKWebView / Chromium connection pools release their slot immediately.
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
    } else if (isGlobalScope && globalCursors) {
      for (const [projId, seq] of globalCursors.entries()) {
        highestSentSeqByProject.set(projId, seq);
      }
      // v0.6.2: Projects omitted from X-Fugue-Project-Cursors (e.g. __general__ or non-active
      // projects on cold start) subscribe strictly from their current tail lastEventSeq so
      // historical seq=1..N events (such as stale ui.open_url) are NEVER dumped on app launch!
      for (const project of this.orchestrator.store.listProjects()) {
        if (!globalCursors.has(project.projectId)) {
          highestSentSeqByProject.set(
            project.projectId,
            this.orchestrator.store.getProjectLastEventSeq(project.projectId)
          );
        }
      }
    }

    const shouldReplayGlobal = isGlobalScope && globalCursors !== undefined;

    const client: SseClient = {
      scope: isGlobalScope ? 'all' : 'project',
      ...(!isGlobalScope && projectId ? { projectId } : {}),
      ...(clientId !== undefined ? { clientId } : {}),
      req,
      res,
      highestSentSeqByProject,
      replaying: !isGlobalScope || shouldReplayGlobal,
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
      if (!shouldReplayGlobal) {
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

      // ARCH-01 / P1-13 + v0.6.2: Gap-free per-project cursor catch-up replay strictly for
      // project IDs explicitly present in `globalCursors` while buffering concurrent live events,
      // then draining & deduplicating strictly by (projectId, seq).
      const queues: EventEnvelope[][] = [];
      for (const [pid, afterSeq] of globalCursors!.entries()) {
        if (!this.orchestrator.store.getProject(pid)) {
          continue;
        }
        const events = this.orchestrator.listEventsSince(pid, afterSeq);
        if (events.length > 0) {
          queues.push(events);
        }
      }

      const mergedBacklog = mergeProjectBacklogQueues(queues);
      for (const env of mergedBacklog) {
        if (!this.writeSseEnvelope(client, env)) {
          return;
        }
      }

      client.replaying = false;
      for (const buffered of client.buffer) {
        if (!this.writeSseEnvelope(client, buffered)) {
          return;
        }
      }
      client.buffer.length = 0;

      if (mergedBacklog.length === 0 && !client.closed && !res.writableEnded) {
        try {
          res.write(
            `: subscribed scope=all replayed=0${clientId ? ` clientId=${clientId}` : ''}\n\n`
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

  /**
   * Forwards a live `EventEnvelope` received from a remote Host Node over `/v1/relay`
   * to connected SSE subscribers without mutating local SQLite `highestSentSeqByProject` cursors.
   */
  broadcastExternalRelayEvent(envelope: EventEnvelope): void {
    for (const client of this.sseClients) {
      if (client.scope === 'project' && client.projectId !== envelope.projectId) {
        continue;
      }
      if (client.closed || client.res.writableEnded || client.res.destroyed) {
        this.removeSseClient(client);
        continue;
      }
      try {
        client.res.write(formatSseFrame(envelope));
      } catch {
        this.removeSseClient(client, true);
      }
    }
  }
}
