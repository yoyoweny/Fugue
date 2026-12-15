import type { AgentEngineType, WorkspaceIsolationMode } from './collaboration.js';
import type { EventEnvelope } from './events.js';
import type {
  AccessClearanceTier,
  KnowledgeScope,
  ModelTrustDomain,
  TemporalDocStatus
} from './knowledge.js';
import type {
  ExplicitReasoningEffort,
  ModelProfile,
  ProviderDialect,
  ProviderFamily,
  ReasoningEffortLevel,
  ThinkingSupportMode
} from './models.js';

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
  currentBranch?: string;
  branches: string[];
  hasChanges?: boolean;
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
}

export interface SessionSendRpcParams {
  projectId: string;
  agentId: string;
  prompt: string;
  runId?: string;
  hardConstraints?: string[];
  activeSubPath?: string;
  compactFocus?: string;
  /** Optional per-turn reasoning effort override (used by native reasoning models and external bridges). */
  reasoningEffort?: ReasoningEffortLevel;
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

export interface ProviderCredentialStatus {
  provider: ProviderFamily;
  /** Logical provider account / preset slot (e.g. `'openai'`, `'deepseek'`, `'anthropic'`, `'gemini'`, `'custom'`). */
  providerId?: string;
  configured: boolean;
  source: 'vault' | 'env' | 'none';
  maskedHint?: string;
  baseUrl?: string;
}

export interface ProviderListCredentialsRpcResult {
  credentials: ProviderCredentialStatus[];
  /** Per-provider-account statuses keeping OpenAI, DeepSeek, Custom, Anthropic, and Gemini isolated. */
  accounts?: ProviderCredentialStatus[];
}

export interface ProviderSetCredentialRpcParams {
  provider: ProviderFamily;
  providerId?: string;
  apiKey: string;
  baseUrl?: string;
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
  model?: string;
  reasoningEffort?: ReasoningEffortLevel;
  fallbackModelId?: string;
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
  maxOutputTokens?: number;
  trustDomain?: ModelTrustDomain;
  baseUrl?: string;
  thinkingSupport?: ThinkingSupportMode;
  supportedReasoningEfforts?: ExplicitReasoningEffort[];
  defaultReasoningEffort?: ExplicitReasoningEffort;
}

export interface AgentUpdateConfigRpcParams {
  agentId: string;
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  isolationMode?: WorkspaceIsolationMode;
  reasoningEffort?: ReasoningEffortLevel;
}

export interface AgentDeleteRpcParams {
  agentId: string;
}

export interface AgentDeleteRpcResult {
  ok: boolean;
  agentId: string;
}
