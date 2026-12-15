import type { AgentEngineType, WorkspaceIsolationMode } from './collaboration.js';
import type { EventEnvelope, RedactedRequestSnapshot } from './events.js';
import type {
  AccessClearanceTier,
  KnowledgeScope,
  ModelTrustDomain,
  TemporalDocStatus
} from './knowledge.js';
import type { TokenUsage } from './messages.js';
import type {
  ExplicitReasoningEffort,
  ModelProfile,
  ProviderDialect,
  ProviderFamily,
  ReasoningEffortLevel,
  ThinkingSupportMode
} from './models.js';
import type {
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  WorkspaceWritePolicy
} from './tools.js';

export type { ExplicitReasoningEffort, ReasoningEffortLevel, ThinkingSupportMode } from './models.js';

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

export interface ProjectDeleteRpcParams {
  projectId: string;
}

export interface ProjectDeleteRpcResult {
  ok: boolean;
  projectId: string;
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
}

export interface SessionSendRpcResult {
  projectId: string;
  agentId: string;
  runId: string;
  accepted: boolean;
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
}

export interface ProviderListCredentialsRpcResult {
  credentials: ProviderCredentialStatus[];
  /** Per-provider-account statuses keeping OpenAI, DeepSeek, Custom, Anthropic, and Gemini isolated. */
  accounts?: ProviderCredentialStatus[];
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
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface AgentDeleteRpcParams {
  agentId: string;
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
