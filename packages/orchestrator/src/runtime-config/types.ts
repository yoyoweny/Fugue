import {
  buildScopedModelKey,
  type AcpPresetId,
  type AcpSessionConfigOption,
  type AcpSessionModelInfo,
  type AgentEngineType,
  type EmbeddingProviderConfig,
  type EmbeddingProviderMode,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type McpServerConfigItem,
  type McpServerTransport,
  type ModelTrustDomain,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ThinkingMetadataSource,
  type ThinkingSupportMode
} from '@fugue/protocol';

export type StoredBridgeEngineType = 'bridge:opencode' | 'bridge:codex';

export type StoredAcpLastKnownStatus = 'ready' | 'auth_required' | 'missing_binary' | 'error';

export interface StoredAcpAgentConfig {
  id: string;
  presetId: AcpPresetId | 'custom';
  engineType: Exclude<AgentEngineType, 'native'>;
  displayName: string;
  description?: string;
  enabled: boolean;
  command: string;
  args: string[];
  env?: Record<string, string>;
  defaultModel?: string;
  fallbackModelId?: string;
  lastKnownStatus?: StoredAcpLastKnownStatus;
  lastKnownDetail?: string;
  discoveredModels?: AcpSessionModelInfo[];
  discoveredConfigOptions?: AcpSessionConfigOption[];
}

export interface ConfiguredModelLookupScope {
  providerId?: string;
  provider?: ProviderFamily;
  dialect?: ProviderDialect;
  baseUrl?: string;
}

export function buildConfiguredModelStoreKey(item: {
  modelId: string;
  providerId?: string;
  provider?: ProviderFamily;
  dialect?: ProviderDialect;
  baseUrl?: string;
}): string {
  return buildScopedModelKey({
    modelId: item.modelId,
    providerId: item.providerId,
    provider: item.provider,
    dialect: item.dialect,
    baseUrl: item.baseUrl
  });
}

export interface StoredBridgeConfig {
  enabled: boolean;
  binaryPath?: string;
  endpointUrl?: string;
  model?: string;
  reasoningEffort?: ReasoningEffortLevel;
  fallbackModelId?: string;
}

export interface StoredBridgeConfigInput {
  enabled: boolean;
  binaryPath?: string | null;
  endpointUrl?: string | null;
  model?: string | null;
  reasoningEffort?: ReasoningEffortLevel;
  fallbackModelId?: string | null;
}

export interface PersistedRuntimeSettings {
  version: 1;
  bridgeConfigs: Record<StoredBridgeEngineType, StoredBridgeConfig>;
  acpAgents?: Record<string, StoredAcpAgentConfig>;
  configuredModels: Record<string, ProviderModelConfigItem>;
  permissionPolicy: ExecutionPermissionPolicy;
  generalPreferences: GeneralUserPreferences;
  mcpServers: McpServerConfigItem[];
  embeddingConfig: EmbeddingProviderConfig;
}

export interface RuntimeSettingsStoreOptions {
  /** Private daemon storage directory (`<dataDir>/runtime-settings.json`). */
  dataDir: string;
  filePath?: string;
}

export const VALID_BRIDGES: readonly StoredBridgeEngineType[] = [
  'bridge:codex',
  'bridge:opencode'
];
export const VALID_THINKING_SUPPORT = new Set<ThinkingSupportMode>([
  'none',
  'always_on',
  'effort_levels'
]);
export const VALID_THINKING_METADATA_SOURCES = new Set<ThinkingMetadataSource>([
  'remote',
  'catalog',
  'manual'
]);
export const VALID_MCP_TRANSPORTS = new Set<McpServerTransport>(['stdio', 'http']);
export const VALID_EMBEDDING_MODES = new Set<EmbeddingProviderMode>([
  'auto',
  'openai-compat',
  'gemini',
  'hash'
]);
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 16_000;
export const VALID_PROVIDERS = new Set<ProviderFamily>([
  'openai-compat',
  'anthropic',
  'gemini'
]);
export const VALID_DIALECTS = new Set<ProviderDialect>([
  'openai-standard',
  'deepseek-reasoning',
  'qwen-compatible',
  'glm-compatible',
  'minimax-compatible',
  'anthropic-messages',
  'gemini-native'
]);
export const VALID_TRUST_DOMAINS = new Set<ModelTrustDomain>([
  'private_local',
  'enterprise_lan',
  'public_cloud',
  'external_bridge'
]);
