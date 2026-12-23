import type { AgentEngineType, PeerCollabCapability } from '../collaboration.js';
import type { ModelTrustDomain } from '../knowledge.js';
import type {
  ExplicitReasoningEffort,
  ModelProfile,
  ProviderDialect,
  ProviderFamily,
  ReasoningEffortLevel,
  ThinkingMetadataSource,
  ThinkingSupportMode
} from '../models.js';

export interface ModelListProfilesRpcResult {
  models: ModelProfile[];
}

export interface ModelUpdateSweetSpotRpcParams {
  modelId: string;
  effectiveContextLimit: number;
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
  peerCollabCapability?: PeerCollabCapability;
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
