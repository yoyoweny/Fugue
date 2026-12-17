import type { AgentEngineType, WorkspaceIsolationMode } from './collaboration.js';
import type {
  ContextProjectionTelemetry,
  EventEnvelope,
  RedactedRequestSnapshot
} from './events.js';
import type {
  AccessClearanceTier,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  ModelTrustDomain,
  TemporalDocStatus
} from './knowledge.js';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  ExtractedDocumentFormat,
  TokenUsage
} from './messages.js';
import type {
  ExplicitReasoningEffort,
  ModelProfile,
  ProviderDialect,
  ProviderFamily,
  ReasoningEffortLevel,
  ThinkingMetadataSource,
  ThinkingSupportMode
} from './models.js';
import type { SwarmSessionSnapshot } from './swarm.js';
import type {
  AgentPlanSnapshot,
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  UserChoiceRequest,
  WorkspaceWritePolicy
} from './tools.js';

export type {
  ExplicitReasoningEffort,
  ReasoningEffortLevel,
  ThinkingMetadataSource,
  ThinkingSupportMode
} from './models.js';
export type {
  AcpConfigureAgentRpcParams,
  AcpConfigureAgentRpcResult,
  AcpListAgentsRpcResult,
  AcpRemoveCustomAgentRpcParams,
  AcpRemoveCustomAgentRpcResult
} from './acp.js';
export type {
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudGetStatusRpcResult,
  CloudLanPairingInfo,
  CloudLogoutRpcResult,
  CloudProxyRemoteRpcParams,
  CloudProxyRemoteRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudRevokeDeviceRpcParams,
  CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcParams,
  CloudSetHostRelayRpcResult,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcParams,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams,
  CloudVerifyEmailRpcResult
} from './cloud.js';

export interface DaemonHandshakeBeacon {
  port: number;
  status: 'ready';
}

export interface JsonRpcRequest<TParams = unknown> {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: TParams;
}

export interface JsonRpcSuccess<TResult = unknown> {
  jsonrpc: '2.0';
  id: string | number;
  result: TResult;
}

export interface JsonRpcErrorFrame {
  jsonrpc: '2.0';
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse<TResult = unknown> = JsonRpcSuccess<TResult> | JsonRpcErrorFrame;

export interface SessionSubscribeRpcParams {
  projectId: string;
  lastSeenSeq?: number;
}

export interface SessionSubscribeRpcResult {
  projectId: string;
  lastSeenSeq: number;
  latestSeq: number;
  events: EventEnvelope[];
}

export interface ProjectInspectGitRpcParams {
  projectId: string;
}

export interface ProjectInspectGitRpcResult {
  projectId: string;
  isGitRepo: boolean;
  /** True iff `workspaceRoot` is the repository top-level root where managed Git worktrees are supported. */
  worktreeSupported?: boolean;
  currentBranch?: string;
  branches: string[];
  hasChanges?: boolean;
}

export type WorktreeDeleteAction = 'prompt' | 'keep' | 'discard';

export interface ProjectDeleteRpcParams {
  projectId: string;
  /** How to handle dirty or unmerged managed Git worktrees belonging to agents in this project. */
  worktreeAction?: WorktreeDeleteAction;
}

export interface ProjectDeleteRpcResult {
  ok: boolean;
  projectId: string;
}

export interface AgentInspectDeleteSafetyRpcParams {
  agentId: string;
  projectId?: string;
}

export interface AgentInspectDeleteSafetyRpcResult {
  agentId: string;
  hasWorktree: boolean;
  safeToDelete: boolean;
  dirtyFiles: string[];
  untrackedFiles: string[];
  unmergedCommitCount: number;
  uninspectable?: boolean;
  worktreePath?: string;
  branchName?: string;
}

export interface ProjectInspectDeleteSafetyRpcParams {
  projectId: string;
}

export interface ProjectInspectDeleteSafetyRpcResult {
  projectId: string;
  safeToDelete: boolean;
  unsafeAgents: AgentInspectDeleteSafetyRpcResult[];
}

export interface ProjectRenameRpcParams {
  projectId: string;
  name: string;
}

export interface ProjectRenameRpcResult {
  projectId: string;
  name: string;
  workspaceRoot: string;
  createdAt: number;
}

export interface AgentCreateRpcParams {
  projectId: string;
  displayName: string;
  engineType: AgentEngineType;
  modelId: string;
  isolationMode: WorkspaceIsolationMode;
  baseBranch?: string;
  worktreeBranch?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface SessionSendRpcParams {
  projectId: string;
  agentId: string;
  prompt: string;
  runId?: string;
  /** Optional client-generated message ID for deterministic optimistic UI deduplication against `message.user`. */
  clientMessageId?: string;
  hardConstraints?: string[];
  activeSubPath?: string;
  compactFocus?: string;
  /** Optional per-turn reasoning effort override (used by native reasoning models and external bridges). */
  reasoningEffort?: ReasoningEffortLevel;
  /** Optional per-turn execution permission mode override. */
  permissionMode?: ExecutionPermissionMode;
  /** When true, activates autonomous multi-agent Swarm tools for this turn/session. */
  swarmMode?: boolean;
  /** Optional multimodal image attachments submitted with this user turn. */
  attachments?: readonly ChatImageAttachment[];
  /** Optional extracted text/code/document attachments submitted with this user turn. */
  fileAttachments?: readonly ChatFileAttachment[];
}

export interface PersistedToolStep {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'completed' | 'failed';
  ok?: boolean;
  outputPreview?: string;
  diffPreview?: string;
  filePath?: string;
  durationMs?: number;
  startedAt: number;
  finishedAt?: number;
}

export interface PersistedChatItem {
  id: string;
  projectId: string;
  agentId: string;
  runId: string;
  role: 'user' | 'assistant' | 'system';
  kind?: 'chat' | 'bridge_fallback' | 'error' | 'aborted';
  turn: number;
  thinking?: string;
  text: string;
  /** Optional multimodal image attachments persisted on user turns. */
  attachments?: ChatImageAttachment[];
  /** Optional extracted text/code/document attachments persisted on user turns. */
  fileAttachments?: readonly ChatFileAttachment[];
  /** True when a pre-turn shadow Git workspace checkpoint exists for file restoration on rewind. */
  hasCheckpoint?: boolean;
  toolSteps?: PersistedToolStep[];
  modelId?: string;
  errorDetail?: string;
  fallbackNotice?: {
    fromEngine: Exclude<AgentEngineType, 'native'>;
    toModelId: string;
    reason: 'quota_exhausted' | 'rate_limited' | 'unavailable' | 'error';
    detail: string;
  };
  createdAt: number;
}

export interface PersistedInspectorTurn {
  id: string;
  projectId: string;
  agentId: string;
  runId: string;
  turn: number;
  modelId: string;
  estimatedInputTokens: number;
  calibrationFactor: number;
  effectiveContextLimit: number;
  triggerThreshold: number;
  cacheBreakpoints: number[];
  requestSnapshot?: RedactedRequestSnapshot;
  projection?: ContextProjectionTelemetry;
  usage?: TokenUsage;
  stopReason?: string;
  ttftMs?: number;
  totalLatencyMs?: number;
  timestamp: number;
}

export interface PersistedPendingApproval {
  callId: string;
  projectId: string;
  agentId: string;
  runId: string;
  toolName: string;
  args: Record<string, unknown>;
  requestedAt: number;
}

export type PersistedChatMessage = PersistedChatItem;

export interface SessionGetHistoryRpcParams {
  projectId: string;
  agentId: string;
  limit?: number;
}

export interface SessionGetHistoryRpcResult {
  projectId: string;
  agentId: string;
  latestSeq: number;
  messages: PersistedChatItem[];
  inspectorTurns: PersistedInspectorTurn[];
  pendingApprovals: PersistedPendingApproval[];
  pendingChoices?: UserChoiceRequest[];
  /** Optional latest persisted execution plan snapshot for this agent session. */
  activePlan?: AgentPlanSnapshot;
}

export interface SessionSendRpcResult {
  projectId: string;
  agentId: string;
  runId: string;
  accepted: boolean;
  /** True when the prompt was enqueued into an active run for live mid-run steering / follow-up. */
  queued?: boolean;
}

export interface SessionApproveToolRpcParams {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  approved: boolean;
  feedback?: string;
  /** When true, remembers the approved rule for the rest of this agent session. */
  rememberForSession?: boolean;
}

export interface SessionApproveToolRpcResult {
  ok: boolean;
  callId: string;
  approved: boolean;
}

export interface SessionAbortRpcParams {
  projectId: string;
  agentId: string;
  runId?: string;
}

export interface SessionAbortRpcResult {
  ok: boolean;
  aborted: boolean;
}

export interface SessionRewindToMessageRpcParams {
  agentId: string;
  messageId: string;
  /** Optional projectId for explicit cross-project validation (inferred from agentId when omitted). */
  projectId?: string;
  /** When true and a pre-turn workspace checkpoint exists, restores tracked workspace files to that checkpoint. */
  restoreFiles?: boolean;
}

export interface SessionRewindToMessageRpcResult {
  agentId: string;
  projectId: string;
  removedCount: number;
  rewoundText: string;
  remainingMessages: PersistedChatItem[];
  filesRestored?: boolean;
  restoredFileCount?: number;
}

export interface SessionCompactRpcParams {
  projectId: string;
  agentId: string;
  focus?: string;
}

export interface SessionCompactRpcResult {
  ok: boolean;
  compacted: boolean;
  beforeTokens: number;
  afterTokens: number;
  detail?: string;
}

export interface SessionSearchMessagesRpcParams {
  query: string;
  projectId?: string;
  includeArchived?: boolean;
  limit?: number;
}

export interface SessionSearchHit {
  messageId: string;
  projectId: string;
  projectName: string;
  agentId: string;
  agentName: string;
  role: 'user' | 'assistant' | 'system';
  snippet: string;
  createdAt: number;
}

export interface SessionSearchMessagesRpcResult {
  hits: SessionSearchHit[];
}

export interface SessionExtractFileAttachmentRpcParams {
  fileName: string;
  mimeType?: string;
  /** Optional local file path read directly by daemon (up to 20 MiB). */
  filePath?: string;
  /** Optional base64-encoded file bytes when transferring file contents over RPC. */
  contentBase64?: string;
  /** Optional UTF-8 text shortcut for plain-text/code/Markdown files. */
  contentText?: string;
}

export interface SessionExtractFileAttachmentRpcResult {
  attachment: ChatFileAttachment;
  pageCount?: number;
  warning?: string;
}

export interface AgentForkRpcParams {
  agentId: string;
  /** Optional message ID (canonical `session_messages.message_id` or live `stream-<agentId>-<runId>-<turn>`) to clone up to and including; clones full history when omitted. */
  upToMessageId?: string;
  /** Optional last canonical message ID for merged multi-turn assistant bubbles (takes precedence when `upToMessageId` targets an earlier chunk). */
  lastMessageId?: string;
  /** Optional run ID boundary to resolve merged assistant turn groups deterministically. */
  runId?: string;
  /** Optional workspace isolation override for the forked agent. */
  isolationMode?: WorkspaceIsolationMode;
  displayName?: string;
}

export interface CollabListBoardMessagesRpcParams {
  groupId: string;
  afterSeq?: number;
  limit?: number;
}

export interface ModelListProfilesRpcResult {
  models: ModelProfile[];
}

export interface ModelUpdateSweetSpotRpcParams {
  modelId: string;
  effectiveContextLimit: number;
}

export interface KbListCollectionsRpcParams {
  scope?: KnowledgeScope;
  projectId?: string;
}

export interface KbCreateCollectionRpcParams {
  collectionId?: string;
  name: string;
  scope: KnowledgeScope;
  projectId?: string;
  defaultTier: AccessClearanceTier;
  embeddingModel?: string;
  embeddingDim?: number;
}

export interface KbListDocumentsRpcParams {
  collectionId: string;
  status?: TemporalDocStatus;
  allowedTiers?: AccessClearanceTier[];
}

export interface KbIngestDocumentRpcParams {
  collectionId: string;
  lineageId: string;
  title: string;
  version: string;
  effectiveFrom: string;
  accessTier: AccessClearanceTier;
  sourceUri: string;
  content: string;
  changeSummary?: string;
}

export interface KbIngestFileRpcParams {
  collectionId: string;
  /** Optional local filesystem path read directly by the daemon (up to 20 MiB). */
  filePath?: string;
  /** Original file name including extension (e.g. `spec.pdf`, `handbook.docx`). */
  fileName: string;
  /** Optional base64-encoded file bytes when transferring file contents over RPC. */
  contentBase64?: string;
  /** Optional UTF-8 text content shortcut for plain-text/Markdown files. */
  contentText?: string;
  title?: string;
  version?: string;
  accessTier?: AccessClearanceTier;
  effectiveFrom?: string;
  lineageId?: string;
  changeSummary?: string;
}

export interface KbIngestFileRpcResult {
  status: 'ingested' | 'skipped_unchanged';
  doc: KnowledgeDocumentMeta;
  supersededDocId?: string;
  chunkCount: number;
  sectionCount: number;
  format: ExtractedDocumentFormat;
  extractedChars: number;
  pageCount?: number;
  warning?: string;
}

export type EmbeddingProviderMode = 'auto' | 'openai-compat' | 'gemini' | 'hash';

export interface EmbeddingProviderConfig {
  mode: EmbeddingProviderMode;
  baseUrl?: string;
  model?: string;
  /** Logical provider account ID in ProviderVault (e.g. `'openai'`, `'gemini'`, `'custom'`) whose credential is reused. */
  credentialProviderId?: string;
  /** Optional explicit vector dimensions override (defaults per provider/model). */
  dimensions?: number;
}

export const DEFAULT_EMBEDDING_PROVIDER_CONFIG: EmbeddingProviderConfig = {
  mode: 'auto'
};

export interface KbEmbeddingActiveStatus {
  activeMode: Exclude<EmbeddingProviderMode, 'auto'>;
  modelId: string;
  dimensions: number;
  configured: boolean;
  baseUrl?: string;
  credentialProviderId?: string;
  detail?: string;
}

export interface KbGetEmbeddingConfigRpcResult {
  config: EmbeddingProviderConfig;
  status: KbEmbeddingActiveStatus;
}

export interface KbUpdateEmbeddingConfigRpcParams {
  mode: EmbeddingProviderMode;
  baseUrl?: string | null;
  model?: string | null;
  credentialProviderId?: string | null;
  dimensions?: number | null;
}

export interface KbUpdateEmbeddingConfigRpcResult {
  config: EmbeddingProviderConfig;
  status: KbEmbeddingActiveStatus;
}

export interface KbDeleteDocumentRpcParams {
  docId: string;
}

export interface KbSearchRpcParams {
  projectId: string;
  query: string;
  allowedTiers?: AccessClearanceTier[];
  scope?: KnowledgeScope;
  lineageId?: string;
  asOfDate?: string;
  topK?: number;
}

export interface KbHistoryRpcParams {
  lineageId: string;
  projectId?: string;
  allowedTiers?: AccessClearanceTier[];
}

export interface KbReadSectionRpcParams {
  docId: string;
  sectionId: string;
  projectId?: string;
  allowedTiers?: AccessClearanceTier[];
}

export type CredentialVerificationStatus = 'verified' | 'unverified' | 'invalid';

export type ProviderVaultState = 'ready' | 'uninitialized' | 'locked' | 'corrupt';

export interface ProviderCredentialStatus {
  provider: ProviderFamily;
  /** Logical provider account / preset slot (e.g. `'openai'`, `'deepseek'`, `'anthropic'`, `'gemini'`, `'custom'`). */
  providerId?: string;
  configured: boolean;
  source: 'vault' | 'env' | 'none';
  maskedHint?: string;
  baseUrl?: string;
  verificationStatus?: CredentialVerificationStatus;
  verifiedAt?: number;
  lastError?: string;
  isLegacy?: boolean;
  /** Current encrypted vault readiness state (`'ready' | 'uninitialized' | 'locked' | 'corrupt'`). */
  vaultState?: ProviderVaultState;
}

export interface ProviderListCredentialsRpcResult {
  credentials: ProviderCredentialStatus[];
  /** Per-provider-account statuses keeping OpenAI, DeepSeek, Custom, Anthropic, and Gemini isolated. */
  accounts?: ProviderCredentialStatus[];
  /** Overall encrypted vault state surfaced explicitly so locked/corrupt vaults are never silently misreported as empty. */
  vaultState?: ProviderVaultState;
  /** Human-readable diagnostic when `vaultState` is `'locked'` or `'corrupt'`. */
  vaultError?: string;
}

export interface ProviderSetCredentialRpcParams {
  provider: ProviderFamily;
  providerId?: string;
  /** Optional when updating only `baseUrl` on an existing saved credential. */
  apiKey?: string;
  baseUrl?: string;
  /** When true, verify the credential against the upstream provider before marking it verified. */
  verify?: boolean;
}

export interface ProviderClearCredentialRpcParams {
  provider: ProviderFamily;
  providerId?: string;
}

export interface BridgeRuntimeCapabilities {
  supportsInteractiveApproval: boolean;
  supportsSessionHistory: boolean;
  supportsMidRunModelSwitch: boolean;
  supportsTokenUsage: boolean;
}

export interface BridgeStatusSummary {
  engineType: Exclude<AgentEngineType, 'native'>;
  /** Bridges are strictly opt-in (false by default); zero local probing happens while disabled. */
  enabled: boolean;
  available: boolean;
  binaryOrEndpoint?: string;
  model?: string;
  reasoningEffort?: string;
  fallbackModelId?: string;
  quotaExhausted?: boolean;
  detail?: string;
  /** Explicit runtime capability matrix declared by the bridge implementation. */
  capabilities?: BridgeRuntimeCapabilities;
}

export interface BridgeListStatusRpcResult {
  bridges: BridgeStatusSummary[];
}

export interface BridgeConfigureRpcParams {
  engineType: Exclude<AgentEngineType, 'native'>;
  enabled: boolean;
  binaryPath?: string;
  endpointUrl?: string;
  model?: string | null;
  reasoningEffort?: ReasoningEffortLevel;
  fallbackModelId?: string | null;
  /** When enabling, optionally probe local availability immediately (default: true). */
  probeNow?: boolean;
}

export interface ProviderFetchModelsRpcParams {
  provider: ProviderFamily;
  providerId?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface ProviderFetchedModelItem {
  id: string;
  displayName: string;
  provider: ProviderFamily;
  providerId?: string;
  dialect: ProviderDialect;
  maxContextWindow: number;
  effectiveContextLimit: number;
  maxOutputTokens: number;
  thinkingSupport?: ThinkingSupportMode;
  supportedReasoningEfforts?: ExplicitReasoningEffort[];
  defaultReasoningEffort?: ExplicitReasoningEffort;
  thinkingMetadataSource?: ThinkingMetadataSource;
}

export interface ProviderFetchModelsRpcResult {
  provider: ProviderFamily;
  providerId?: string;
  models: ProviderFetchedModelItem[];
  source: 'remote' | 'catalog';
  warning?: string;
}

export interface ProviderModelConfigItem {
  modelId: string;
  displayName: string;
  provider: ProviderFamily;
  providerId?: string;
  dialect: ProviderDialect;
  enabled: boolean;
  maxContextWindow: number;
  effectiveContextLimit: number;
  /** True when the user explicitly customized `effectiveContextLimit` so automatic backfills preserve it. */
  effectiveContextLimitCustomized?: boolean;
  maxOutputTokens: number;
  trustDomain: ModelTrustDomain;
  baseUrl?: string;
  thinkingSupport?: ThinkingSupportMode;
  supportedReasoningEfforts?: ExplicitReasoningEffort[];
  defaultReasoningEffort?: ExplicitReasoningEffort;
  thinkingMetadataSource?: ThinkingMetadataSource;
}

export interface ModelListConfiguredRpcResult {
  models: ProviderModelConfigItem[];
}

export interface ModelUpdateConfigRpcParams {
  modelId: string;
  enabled?: boolean;
  displayName?: string;
  provider?: ProviderFamily;
  providerId?: string;
  dialect?: ProviderDialect;
  maxContextWindow?: number;
  effectiveContextLimit?: number;
  effectiveContextLimitCustomized?: boolean;
  maxOutputTokens?: number;
  trustDomain?: ModelTrustDomain;
  baseUrl?: string;
  thinkingSupport?: ThinkingSupportMode;
  supportedReasoningEfforts?: ExplicitReasoningEffort[];
  defaultReasoningEffort?: ExplicitReasoningEffort | null;
  thinkingMetadataSource?: ThinkingMetadataSource;
}

export interface ModelRemoveConfigRpcParams {
  modelId: string;
}

export interface ModelRemoveConfigRpcResult {
  ok: boolean;
  modelId: string;
}

export interface AgentUpdateConfigRpcParams {
  agentId: string;
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  isolationMode?: WorkspaceIsolationMode;
  /** When true, allows removing a git_worktree with uncommitted changes or unmerged commits when switching back to shared_tree. */
  forceWorktreeRemoval?: boolean;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  /** Archive (`true`) or unarchive (`false`) the conversation. */
  archived?: boolean;
}

export interface AgentDeleteRpcParams {
  agentId: string;
  /** How to handle dirty or unmerged managed Git worktrees (`'prompt'` blocks and reports unsafe status by default). */
  worktreeAction?: WorktreeDeleteAction;
}

export interface AgentDeleteRpcResult {
  ok: boolean;
  agentId: string;
}

export interface PermissionsGetPolicyRpcResult {
  policy: ExecutionPermissionPolicy;
}

export interface PermissionsUpdatePolicyRpcParams {
  mode?: ExecutionPermissionMode;
  workspaceWritePolicy?: WorkspaceWritePolicy;
  allowSafeReadOnlyShell?: boolean;
  allowedCommandPrefixes?: string[];
  deniedCommandPatterns?: string[];
}

export interface PermissionsUpdatePolicyRpcResult {
  policy: ExecutionPermissionPolicy;
}

export const MIN_SWARM_MAX_WORKERS = 3;
export const MAX_SWARM_MAX_WORKERS = 8;
export const DEFAULT_SWARM_MAX_WORKERS = 5;

export function clampSwarmMaxWorkers(
  value: unknown,
  fallback = DEFAULT_SWARM_MAX_WORKERS
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(MAX_SWARM_MAX_WORKERS, Math.max(MIN_SWARM_MAX_WORKERS, Math.round(value)));
}

export type UpdateChannel = 'stable' | 'beta';

export interface GeneralUserPreferences {
  customInstructions: string;
  defaultExpandThinking: boolean;
  desktopNotifications: boolean;
  /** Maximum concurrent Swarm workers (clamped 3..8, default 5; spawned strictly on demand). */
  swarmMaxWorkers?: number;
  /** Auto-update release channel (`'stable'` by default; `'beta'` opts into prerelease builds). */
  updateChannel?: UpdateChannel;
}

export const DEFAULT_GENERAL_USER_PREFERENCES: Readonly<GeneralUserPreferences> = {
  customInstructions: '',
  defaultExpandThinking: false,
  desktopNotifications: true
};

export interface PreferencesGetRpcResult {
  preferences: GeneralUserPreferences;
}

export type PreferencesUpdateRpcParams = Partial<GeneralUserPreferences>;

export interface PreferencesUpdateRpcResult {
  preferences: GeneralUserPreferences;
}

export type McpServerTransport = 'stdio' | 'http';

export interface McpServerConfigItem {
  id: string;
  name: string;
  transport: McpServerTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
}

export interface McpServerRuntimeStatus {
  id: string;
  connected: boolean;
  toolCount: number;
  toolNames: string[];
  lastError?: string;
}

export interface McpListServersRpcResult {
  servers: McpServerConfigItem[];
  statuses: McpServerRuntimeStatus[];
}

export interface McpUpsertServerRpcParams {
  id?: string;
  name: string;
  transport: McpServerTransport;
  enabled?: boolean;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
}

export interface McpUpsertServerRpcResult {
  server: McpServerConfigItem;
  status?: McpServerRuntimeStatus;
}

export interface McpRemoveServerRpcParams {
  id: string;
}

export interface McpRemoveServerRpcResult {
  ok: boolean;
  id: string;
}

export interface McpTestServerRpcParams {
  id?: string;
  server?: McpUpsertServerRpcParams;
}

export interface McpTestServerRpcResult {
  ok: boolean;
  status: McpServerRuntimeStatus;
}

export interface WorkspaceTreeEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  children?: WorkspaceTreeEntry[];
}

export interface WorkspaceListTreeRpcParams {
  projectId: string;
  agentId?: string;
  subPath?: string;
  depth?: number;
}

export interface WorkspaceListTreeRpcResult {
  rootPath: string;
  entries: WorkspaceTreeEntry[];
}

export interface WorkspaceReadFileRpcParams {
  projectId: string;
  agentId?: string;
  path: string;
  maxBytes?: number;
}

export interface WorkspaceReadFileRpcResult {
  path: string;
  content: string;
  lineCount: number;
  truncated: boolean;
  binary: boolean;
}

export type WorkspaceGitFileStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked';

export interface WorkspaceGitFileChange {
  path: string;
  status: WorkspaceGitFileStatus;
  staged: boolean;
  additions: number;
  deletions: number;
  diff: string;
}

export interface WorkspaceGitDiffRpcParams {
  projectId: string;
  agentId?: string;
}

export interface WorkspaceGitDiffRpcResult {
  isGitRepo: boolean;
  branch?: string;
  files: WorkspaceGitFileChange[];
}

export interface WorkspaceGitDiscardRpcParams {
  projectId: string;
  agentId?: string;
  /** Relative file paths within the workspace/worktree to discard. */
  paths?: string[];
  /** Optional single relative path shorthand for discarding one changed/untracked file. */
  filePath?: string;
}

export interface WorkspaceGitDiscardRpcResult {
  ok: boolean;
  discardedPaths: string[];
  detail?: string;
}

export interface WorkspaceGitCommitRpcParams {
  projectId: string;
  agentId?: string;
  message: string;
  /** Optional subset of relative paths to stage & commit; commits all current changes when omitted/empty. */
  paths?: string[];
}

export interface WorkspaceGitCommitRpcResult {
  ok: boolean;
  commitHash?: string;
  branch?: string;
  summary?: string;
  detail?: string;
}

export interface WorkspaceGitGenerateCommitMessageRpcParams {
  projectId: string;
  agentId?: string;
  /** Optional subset of relative paths to summarize; defaults to all current diff hunks. */
  paths?: string[];
  /** Optional model ID override for AI commit message generation. */
  modelId?: string;
}

export interface WorkspaceGitGenerateCommitMessageRpcResult {
  message: string;
  modelId?: string;
  source: 'llm' | 'heuristic';
}

export interface WorkspaceRunCommandRpcParams {
  projectId: string;
  agentId?: string;
  command: string;
  timeoutMs?: number;
}

export interface WorkspaceRunCommandRpcResult {
  cwd: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface SideChatMessageItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface SessionSideChatRpcParams {
  projectId: string;
  parentAgentId: string;
  prompt: string;
  history?: SideChatMessageItem[];
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
}

export interface SessionSideChatRpcResult {
  text: string;
  thinking?: string;
  modelId: string;
  usage?: TokenUsage;
}

export interface SessionAnswerChoiceRpcParams {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  selectedOptionIds: string[];
  customText?: string;
  cancelled?: boolean;
}

export interface SessionAnswerChoiceRpcResult {
  ok: boolean;
  callId: string;
  cancelled?: boolean;
}

export interface SwarmGetSessionRpcParams {
  projectId: string;
  agentId: string;
}

export interface SwarmGetSessionRpcResult {
  swarm: SwarmSessionSnapshot | null;
}

export interface SwarmStopAllRpcParams {
  projectId: string;
  coordinatorAgentId: string;
}

export interface SwarmStopAllRpcResult {
  ok: boolean;
  swarm: SwarmSessionSnapshot | null;
}

export interface SwarmGetWorkerMessagesRpcParams {
  projectId: string;
  workerAgentId: string;
  limit?: number;
}

export interface SwarmGetWorkerMessagesRpcResult {
  workerAgentId: string;
  messages: PersistedChatItem[];
}
