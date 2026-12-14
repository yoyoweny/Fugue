import type { AgentEngineType, WorkspaceIsolationMode } from './collaboration.js';
import type { EventEnvelope } from './events.js';
import type {
  AccessClearanceTier,
  KnowledgeScope,
  TemporalDocStatus
} from './knowledge.js';
import type { ModelProfile, ProviderFamily } from './models.js';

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

export type ReasoningEffortLevel = 'auto' | 'low' | 'medium' | 'high' | 'max';

export interface SessionSendRpcParams {
  projectId: string;
  agentId: string;
  prompt: string;
  runId?: string;
  hardConstraints?: string[];
  activeSubPath?: string;
  compactFocus?: string;
  /** Optional per-turn reasoning effort override (used by CodexBridge / reasoning models). */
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
  configured: boolean;
  source: 'vault' | 'env' | 'none';
  maskedHint?: string;
  baseUrl?: string;
}

export interface ProviderListCredentialsRpcResult {
  credentials: ProviderCredentialStatus[];
}

export interface ProviderSetCredentialRpcParams {
  provider: ProviderFamily;
  apiKey: string;
  baseUrl?: string;
}

export interface ProviderClearCredentialRpcParams {
  provider: ProviderFamily;
}

export interface BridgeStatusSummary {
  engineType: Exclude<AgentEngineType, 'native'>;
  available: boolean;
  binaryOrEndpoint?: string;
  model?: string;
  reasoningEffort?: string;
  quotaExhausted?: boolean;
  detail?: string;
}

export interface BridgeListStatusRpcResult {
  bridges: BridgeStatusSummary[];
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
