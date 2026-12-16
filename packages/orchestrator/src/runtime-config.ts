import { randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, renameSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getAcpPresetSpec, listAcpPresetSpecs } from '@fugue/bridges';
import {
  buildScopedModelKey,
  clampSwarmMaxWorkers,
  computeDefaultEffectiveContextLimit,
  DEFAULT_EMBEDDING_PROVIDER_CONFIG,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  isAcpEngineType,
  normalizeExecutionPermissionMode,
  normalizeExplicitReasoningEffort,
  normalizeProviderBaseUrl,
  normalizeReasoningEffort,
  type AcpConfigureAgentRpcParams,
  type AcpPresetId,
  type AgentEngineType,
  type EmbeddingProviderConfig,
  type EmbeddingProviderMode,
  type ExecutionPermissionPolicy,
  type ExplicitReasoningEffort,
  type GeneralUserPreferences,
  type KbUpdateEmbeddingConfigRpcParams,
  type McpServerConfigItem,
  type McpServerTransport,
  type McpUpsertServerRpcParams,
  type ModelTrustDomain,
  type PermissionsUpdatePolicyRpcParams,
  type PreferencesUpdateRpcParams,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ThinkingMetadataSource,
  type ThinkingSupportMode,
  type WorkspaceWritePolicy
} from '@fugue/protocol';
import { OrchestratorValidationError } from './orchestrator.js';

export type StoredBridgeEngineType = 'bridge:opencode' | 'bridge:codex';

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

const VALID_BRIDGES: readonly StoredBridgeEngineType[] = ['bridge:codex', 'bridge:opencode'];
const VALID_THINKING_SUPPORT = new Set<ThinkingSupportMode>(['none', 'always_on', 'effort_levels']);
const VALID_THINKING_METADATA_SOURCES = new Set<ThinkingMetadataSource>([
  'remote',
  'catalog',
  'manual'
]);
const VALID_MCP_TRANSPORTS = new Set<McpServerTransport>(['stdio', 'http']);
const VALID_EMBEDDING_MODES = new Set<EmbeddingProviderMode>([
  'auto',
  'openai-compat',
  'gemini',
  'hash'
]);
const MAX_CUSTOM_INSTRUCTIONS_CHARS = 16_000;
const VALID_PROVIDERS = new Set<ProviderFamily>(['openai-compat', 'anthropic', 'gemini']);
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

function clonePermissionPolicy(policy: ExecutionPermissionPolicy): ExecutionPermissionPolicy {
  return {
    mode: policy.mode,
    workspaceWritePolicy: policy.workspaceWritePolicy,
    allowSafeReadOnlyShell: policy.allowSafeReadOnlyShell,
    allowedCommandPrefixes: [...policy.allowedCommandPrefixes],
    deniedCommandPatterns: [...policy.deniedCommandPatterns]
  };
}

function sanitizeAllowedCommandPrefixes(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const cleaned = item.replace(/[\r\n]+/g, ' ').trim();
    if (cleaned.length === 0 || seen.has(cleaned)) {
      continue;
    }
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function sanitizeDeniedCommandPatterns(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const noNewlines = item.replace(/[\r\n]+/g, ' ');
    const trimmed = noNewlines.trim();
    if (trimmed.length === 0) {
      continue;
    }
    // Preserve a meaningful trailing space (e.g. 'sudo ') so token-prefix denylist entries match cleanly.
    const normalized = noNewlines.endsWith(' ') && !noNewlines.startsWith(' ') ? `${trimmed} ` : trimmed;
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function normalizePermissionPolicy(raw: unknown): ExecutionPermissionPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return clonePermissionPolicy(DEFAULT_EXECUTION_PERMISSION_POLICY);
  }
  const obj = raw as Record<string, unknown>;
  const mode =
    normalizeExecutionPermissionMode(obj.mode) ?? DEFAULT_EXECUTION_PERMISSION_POLICY.mode;
  const workspaceWritePolicy: WorkspaceWritePolicy =
    obj.workspaceWritePolicy === 'auto' || obj.workspaceWritePolicy === 'ask'
      ? obj.workspaceWritePolicy
      : DEFAULT_EXECUTION_PERMISSION_POLICY.workspaceWritePolicy;
  const allowSafeReadOnlyShell =
    typeof obj.allowSafeReadOnlyShell === 'boolean'
      ? obj.allowSafeReadOnlyShell
      : DEFAULT_EXECUTION_PERMISSION_POLICY.allowSafeReadOnlyShell;
  const allowedCommandPrefixes = Array.isArray(obj.allowedCommandPrefixes)
    ? sanitizeAllowedCommandPrefixes(obj.allowedCommandPrefixes)
    : [...DEFAULT_EXECUTION_PERMISSION_POLICY.allowedCommandPrefixes];
  const deniedCommandPatterns = Array.isArray(obj.deniedCommandPatterns)
    ? sanitizeDeniedCommandPatterns(obj.deniedCommandPatterns)
    : [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns];

  return {
    mode,
    workspaceWritePolicy,
    allowSafeReadOnlyShell,
    allowedCommandPrefixes,
    deniedCommandPatterns
  };
}

function cloneGeneralPreferences(prefs: GeneralUserPreferences): GeneralUserPreferences {
  return {
    customInstructions: prefs.customInstructions,
    defaultExpandThinking: prefs.defaultExpandThinking,
    desktopNotifications: prefs.desktopNotifications,
    ...(prefs.swarmMaxWorkers !== undefined
      ? { swarmMaxWorkers: clampSwarmMaxWorkers(prefs.swarmMaxWorkers) }
      : {}),
    ...(prefs.updateChannel === 'stable' || prefs.updateChannel === 'beta'
      ? { updateChannel: prefs.updateChannel }
      : {})
  };
}

function sanitizeCustomInstructions(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (normalized.trim().length === 0) {
    return '';
  }
  return normalized.slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS);
}

function normalizeGeneralPreferences(raw: unknown): GeneralUserPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return cloneGeneralPreferences(DEFAULT_GENERAL_USER_PREFERENCES);
  }
  const obj = raw as Record<string, unknown>;
  const customInstructions =
    typeof obj.customInstructions === 'string'
      ? sanitizeCustomInstructions(obj.customInstructions)
      : DEFAULT_GENERAL_USER_PREFERENCES.customInstructions;
  const defaultExpandThinking =
    typeof obj.defaultExpandThinking === 'boolean'
      ? obj.defaultExpandThinking
      : DEFAULT_GENERAL_USER_PREFERENCES.defaultExpandThinking;
  const desktopNotifications =
    typeof obj.desktopNotifications === 'boolean'
      ? obj.desktopNotifications
      : DEFAULT_GENERAL_USER_PREFERENCES.desktopNotifications;
  const swarmMaxWorkers =
    typeof obj.swarmMaxWorkers === 'number' && Number.isFinite(obj.swarmMaxWorkers)
      ? clampSwarmMaxWorkers(obj.swarmMaxWorkers)
      : undefined;
  const updateChannel =
    obj.updateChannel === 'stable' || obj.updateChannel === 'beta'
      ? obj.updateChannel
      : undefined;
  return {
    customInstructions,
    defaultExpandThinking,
    desktopNotifications,
    ...(swarmMaxWorkers !== undefined ? { swarmMaxWorkers } : {}),
    ...(updateChannel !== undefined ? { updateChannel } : {})
  };
}

function cloneMcpServer(item: McpServerConfigItem): McpServerConfigItem {
  return {
    id: item.id,
    name: item.name,
    transport: item.transport,
    enabled: item.enabled,
    ...(item.command !== undefined ? { command: item.command } : {}),
    ...(item.args !== undefined ? { args: [...item.args] } : {}),
    ...(item.url !== undefined ? { url: item.url } : {}),
    ...(item.headers !== undefined ? { headers: { ...item.headers } } : {})
  };
}

function sanitizeMcpHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      continue;
    }
    const key = k.trim();
    const val = v.replace(/[\r\n]+/g, ' ').trim();
    if (key.length > 0 && val.length > 0) {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function generateMcpServerId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = randomUUID().replace(/-/g, '').slice(0, 8);
  return slug.length > 0 ? `mcp-${slug}-${suffix}` : `mcp-${suffix}`;
}

export function sanitizeMcpServerConfigInput(
  input: McpUpsertServerRpcParams,
  fallbackId?: string
): McpServerConfigItem {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0) {
    throw new OrchestratorValidationError('MCP server "name" must be a non-empty string.');
  }
  if (
    typeof input.transport !== 'string' ||
    !VALID_MCP_TRANSPORTS.has(input.transport as McpServerTransport)
  ) {
    throw new OrchestratorValidationError(
      `MCP server "transport" must be stdio|http, got "${String(input.transport)}".`
    );
  }
  const transport = input.transport as McpServerTransport;
  const rawId =
    typeof input.id === 'string' && input.id.trim().length > 0
      ? input.id.trim()
      : fallbackId?.trim();
  const id = rawId && rawId.length > 0 ? rawId : generateMcpServerId(name);
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) {
    throw new OrchestratorValidationError(
      `MCP server "id" contains unsupported characters: "${id}".`
    );
  }
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : true;

  if (transport === 'stdio') {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (command.length === 0) {
      throw new OrchestratorValidationError(
        'MCP stdio server requires a non-empty "command" string.'
      );
    }
    const args = Array.isArray(input.args)
      ? input.args
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.replace(/[\r\n]+/g, ' '))
          .filter((item) => item.length > 0)
      : undefined;
    return {
      id,
      name,
      transport: 'stdio',
      enabled,
      command,
      ...(args && args.length > 0 ? { args } : {})
    };
  }

  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  if (rawUrl.length === 0) {
    throw new OrchestratorValidationError('MCP http server requires a non-empty "url" string.');
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new OrchestratorValidationError(`Invalid MCP http server URL: "${rawUrl}".`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new OrchestratorValidationError(
      `MCP http server URL must use http:// or https://, got "${parsedUrl.protocol}".`
    );
  }
  const headers = sanitizeMcpHeaders(input.headers);
  return {
    id,
    name,
    transport: 'http',
    enabled,
    url: parsedUrl.toString(),
    ...(headers ? { headers } : {})
  };
}

function normalizeMcpServer(raw: unknown): McpServerConfigItem | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  try {
    return sanitizeMcpServerConfigInput({
      ...(typeof obj.id === 'string' ? { id: obj.id } : {}),
      name: typeof obj.name === 'string' ? obj.name : '',
      transport: obj.transport as McpServerTransport,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
      ...(typeof obj.command === 'string' ? { command: obj.command } : {}),
      ...(Array.isArray(obj.args) ? { args: obj.args as string[] } : {}),
      ...(typeof obj.url === 'string' ? { url: obj.url } : {}),
      ...(obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)
        ? { headers: obj.headers as Record<string, string> }
        : {})
    });
  } catch {
    return undefined;
  }
}

function cloneEmbeddingConfig(cfg: EmbeddingProviderConfig): EmbeddingProviderConfig {
  return {
    mode: cfg.mode,
    ...(cfg.baseUrl !== undefined ? { baseUrl: cfg.baseUrl } : {}),
    ...(cfg.model !== undefined ? { model: cfg.model } : {}),
    ...(cfg.credentialProviderId !== undefined
      ? { credentialProviderId: cfg.credentialProviderId }
      : {}),
    ...(cfg.dimensions !== undefined ? { dimensions: cfg.dimensions } : {})
  };
}

function sanitizeEmbeddingBaseUrl(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new OrchestratorValidationError('Embedding "baseUrl" must be a string.');
  }
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OrchestratorValidationError(`Invalid embedding baseUrl: "${trimmed}".`);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new OrchestratorValidationError(
      'Embedding baseUrl must be an HTTP(S) URL without embedded credentials, query, or fragment.'
    );
  }
  return trimmed;
}

function sanitizeEmbeddingConfigInput(raw: unknown, strict: boolean): EmbeddingProviderConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) {
      throw new OrchestratorValidationError('Embedding configuration must be an object.');
    }
    return cloneEmbeddingConfig(DEFAULT_EMBEDDING_PROVIDER_CONFIG);
  }
  const obj = raw as Record<string, unknown>;
  const rawMode = obj.mode;
  let mode: EmbeddingProviderMode;
  if (typeof rawMode === 'string' && VALID_EMBEDDING_MODES.has(rawMode as EmbeddingProviderMode)) {
    mode = rawMode as EmbeddingProviderMode;
  } else if (strict) {
    throw new OrchestratorValidationError(
      `Embedding "mode" must be auto|openai-compat|gemini|hash, got "${String(rawMode)}".`
    );
  } else {
    mode = DEFAULT_EMBEDDING_PROVIDER_CONFIG.mode;
  }

  let baseUrl: string | undefined;
  try {
    baseUrl = sanitizeEmbeddingBaseUrl(obj.baseUrl);
  } catch (err) {
    if (strict) {
      throw err;
    }
    baseUrl = undefined;
  }

  const rawModel = obj.model;
  let model: string | undefined;
  if (typeof rawModel === 'string') {
    const trimmed = rawModel.replace(/[\r\n]+/g, ' ').trim();
    if (trimmed.length > 0) {
      model = trimmed.slice(0, 128);
    }
  } else if (strict && rawModel !== undefined && rawModel !== null) {
    throw new OrchestratorValidationError('Embedding "model" must be a string.');
  }

  const rawCredId = obj.credentialProviderId;
  let credentialProviderId: string | undefined;
  if (typeof rawCredId === 'string') {
    const trimmed = rawCredId.trim().toLowerCase();
    if (trimmed.length > 0) {
      if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed)) {
        credentialProviderId = trimmed;
      } else if (strict) {
        throw new OrchestratorValidationError(
          `Invalid embedding "credentialProviderId": "${rawCredId}".`
        );
      }
    }
  } else if (strict && rawCredId !== undefined && rawCredId !== null) {
    throw new OrchestratorValidationError('Embedding "credentialProviderId" must be a string.');
  }

  const rawDims = obj.dimensions;
  let dimensions: number | undefined;
  if (typeof rawDims === 'number' && Number.isFinite(rawDims)) {
    const intDims = Math.floor(rawDims);
    if (intDims >= 16 && intDims <= 8192) {
      dimensions = intDims;
    } else if (strict) {
      throw new OrchestratorValidationError(
        `Embedding "dimensions" must be an integer between 16 and 8192, got ${rawDims}.`
      );
    }
  } else if (strict && rawDims !== undefined && rawDims !== null) {
    throw new OrchestratorValidationError('Embedding "dimensions" must be a positive integer.');
  }

  return {
    mode,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(credentialProviderId !== undefined ? { credentialProviderId } : {}),
    ...(dimensions !== undefined ? { dimensions } : {})
  };
}

function defaultSettings(): PersistedRuntimeSettings {
  return {
    version: 1,
    bridgeConfigs: {
      'bridge:codex': { enabled: false },
      'bridge:opencode': { enabled: false }
    },
    acpAgents: {},
    configuredModels: {},
    permissionPolicy: clonePermissionPolicy(DEFAULT_EXECUTION_PERMISSION_POLICY),
    generalPreferences: cloneGeneralPreferences(DEFAULT_GENERAL_USER_PREFERENCES),
    mcpServers: [],
    embeddingConfig: cloneEmbeddingConfig(DEFAULT_EMBEDDING_PROVIDER_CONFIG)
  };
}

function cloneAcpAgentConfig(item: StoredAcpAgentConfig): StoredAcpAgentConfig {
  return {
    id: item.id,
    presetId: item.presetId,
    engineType: item.engineType,
    displayName: item.displayName,
    ...(item.description !== undefined ? { description: item.description } : {}),
    enabled: item.enabled,
    command: item.command,
    args: [...item.args],
    ...(item.env !== undefined ? { env: { ...item.env } } : {}),
    ...(item.defaultModel !== undefined ? { defaultModel: item.defaultModel } : {}),
    ...(item.fallbackModelId !== undefined ? { fallbackModelId: item.fallbackModelId } : {})
  };
}

function sanitizeAcpCustomId(raw: string): string {
  const stripped = raw
    .trim()
    .replace(/^acp:custom:/i, '')
    .replace(/^acp:/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!stripped || !/^[a-z0-9]/.test(stripped)) {
    throw new OrchestratorValidationError(
      `Invalid custom ACP agent id "${raw}" (expected lowercase letters, numbers, "-" or "_").`
    );
  }
  return stripped;
}

function normalizeStoredAcpAgent(raw: unknown): StoredAcpAgentConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const rawId = typeof obj.id === 'string' ? obj.id.trim() : '';
  const rawEngine = typeof obj.engineType === 'string' ? obj.engineType.trim() : '';
  const preset = getAcpPresetSpec(rawEngine || rawId);

  const id = preset ? preset.id : rawId ? sanitizeAcpCustomId(rawId) : '';
  if (!id) {
    return undefined;
  }
  const engineType: Exclude<AgentEngineType, 'native'> = preset
    ? preset.engineType
    : (`acp:custom:${id}` as Exclude<AgentEngineType, 'native'>);
  if (!isAcpEngineType(engineType)) {
    return undefined;
  }
  const command =
    typeof obj.command === 'string' && obj.command.trim().length > 0
      ? obj.command.trim()
      : (preset?.command ?? '');
  if (!command) {
    return undefined;
  }
  const args = Array.isArray(obj.args)
    ? obj.args.filter((a): a is string => typeof a === 'string')
    : preset
      ? [...preset.args]
      : [];
  const env = sanitizeMcpHeaders(obj.env);
  const displayName =
    typeof obj.displayName === 'string' && obj.displayName.trim().length > 0
      ? obj.displayName.trim()
      : (preset?.displayName ?? id);
  const description =
    typeof obj.description === 'string' && obj.description.trim().length > 0
      ? obj.description.trim()
      : preset?.description;
  const defaultModel =
    typeof obj.defaultModel === 'string' && obj.defaultModel.trim().length > 0
      ? obj.defaultModel.trim()
      : preset?.defaultModel;
  const fallbackModelId =
    typeof obj.fallbackModelId === 'string' && obj.fallbackModelId.trim().length > 0
      ? obj.fallbackModelId.trim()
      : undefined;

  return {
    id,
    presetId: preset ? preset.presetId : 'custom',
    engineType,
    displayName,
    ...(description !== undefined ? { description } : {}),
    enabled: obj.enabled === true,
    command,
    args,
    ...(env !== undefined ? { env } : {}),
    ...(defaultModel !== undefined ? { defaultModel } : {}),
    ...(fallbackModelId !== undefined ? { fallbackModelId } : {})
  };
}

function cloneBridgeConfig(cfg: StoredBridgeConfig): StoredBridgeConfig {
  return {
    enabled: cfg.enabled,
    ...(cfg.binaryPath !== undefined ? { binaryPath: cfg.binaryPath } : {}),
    ...(cfg.endpointUrl !== undefined ? { endpointUrl: cfg.endpointUrl } : {}),
    ...(cfg.model !== undefined ? { model: cfg.model } : {}),
    ...(cfg.reasoningEffort !== undefined ? { reasoningEffort: cfg.reasoningEffort } : {}),
    ...(cfg.fallbackModelId !== undefined ? { fallbackModelId: cfg.fallbackModelId } : {})
  };
}

function cloneModelConfig(item: ProviderModelConfigItem): ProviderModelConfigItem {
  const providerId =
    typeof item.providerId === 'string' && item.providerId.trim().length > 0
      ? item.providerId.trim().toLowerCase()
      : undefined;
  return {
    modelId: item.modelId,
    displayName: item.displayName,
    provider: item.provider,
    ...(providerId !== undefined ? { providerId } : {}),
    dialect: item.dialect,
    enabled: item.enabled,
    maxContextWindow: item.maxContextWindow,
    effectiveContextLimit: item.effectiveContextLimit,
    ...(typeof item.effectiveContextLimitCustomized === 'boolean'
      ? { effectiveContextLimitCustomized: item.effectiveContextLimitCustomized }
      : {}),
    maxOutputTokens: item.maxOutputTokens,
    trustDomain: item.trustDomain,
    ...(item.baseUrl !== undefined ? { baseUrl: item.baseUrl } : {}),
    ...(item.thinkingSupport !== undefined ? { thinkingSupport: item.thinkingSupport } : {}),
    ...(item.supportedReasoningEfforts !== undefined
      ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
      : {}),
    ...(item.defaultReasoningEffort !== undefined
      ? { defaultReasoningEffort: item.defaultReasoningEffort }
      : {}),
    ...(item.thinkingMetadataSource !== undefined
      ? { thinkingMetadataSource: item.thinkingMetadataSource }
      : {})
  };
}

function normalizeBridgeConfig(raw: unknown): StoredBridgeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = obj.enabled === true;
  const binaryPath =
    typeof obj.binaryPath === 'string' && obj.binaryPath.trim().length > 0
      ? obj.binaryPath.trim()
      : undefined;
  const endpointUrl =
    typeof obj.endpointUrl === 'string' && obj.endpointUrl.trim().length > 0
      ? obj.endpointUrl.trim()
      : undefined;
  const model =
    typeof obj.model === 'string' && obj.model.trim().length > 0 ? obj.model.trim() : undefined;
  const reasoningEffort = normalizeReasoningEffort(obj.reasoningEffort);
  const fallbackModelId =
    typeof obj.fallbackModelId === 'string' && obj.fallbackModelId.trim().length > 0
      ? obj.fallbackModelId.trim()
      : undefined;

  return {
    enabled,
    ...(binaryPath !== undefined ? { binaryPath } : {}),
    ...(endpointUrl !== undefined ? { endpointUrl } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(fallbackModelId !== undefined ? { fallbackModelId } : {})
  };
}

function normalizeModelConfig(raw: unknown): ProviderModelConfigItem | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.modelId !== 'string' ||
    !obj.modelId.trim() ||
    typeof obj.displayName !== 'string' ||
    !obj.displayName.trim() ||
    typeof obj.provider !== 'string' ||
    !VALID_PROVIDERS.has(obj.provider as ProviderFamily) ||
    typeof obj.dialect !== 'string' ||
    !VALID_DIALECTS.has(obj.dialect as ProviderDialect) ||
    typeof obj.enabled !== 'boolean' ||
    typeof obj.maxContextWindow !== 'number' ||
    !Number.isFinite(obj.maxContextWindow) ||
    typeof obj.effectiveContextLimit !== 'number' ||
    !Number.isFinite(obj.effectiveContextLimit) ||
    typeof obj.maxOutputTokens !== 'number' ||
    !Number.isFinite(obj.maxOutputTokens) ||
    typeof obj.trustDomain !== 'string' ||
    !VALID_TRUST_DOMAINS.has(obj.trustDomain as ModelTrustDomain)
  ) {
    return undefined;
  }
  const providerId =
    typeof obj.providerId === 'string' && obj.providerId.trim().length > 0
      ? obj.providerId.trim().toLowerCase()
      : undefined;
  const baseUrl =
    typeof obj.baseUrl === 'string' && obj.baseUrl.trim().length > 0
      ? obj.baseUrl.trim()
      : undefined;
  const thinkingSupport =
    typeof obj.thinkingSupport === 'string' &&
    VALID_THINKING_SUPPORT.has(obj.thinkingSupport as ThinkingSupportMode)
      ? (obj.thinkingSupport as ThinkingSupportMode)
      : undefined;
  const supportedReasoningEfforts = Array.isArray(obj.supportedReasoningEfforts)
    ? obj.supportedReasoningEfforts
        .map((effort) => normalizeExplicitReasoningEffort(effort))
        .filter((effort): effort is ExplicitReasoningEffort => effort !== undefined)
    : undefined;
  const effectiveContextLimitCustomized =
    typeof obj.effectiveContextLimitCustomized === 'boolean'
      ? obj.effectiveContextLimitCustomized
      : undefined;
  const defaultReasoningEffort = normalizeExplicitReasoningEffort(obj.defaultReasoningEffort);
  const thinkingMetadataSource =
    typeof obj.thinkingMetadataSource === 'string' &&
    VALID_THINKING_METADATA_SOURCES.has(obj.thinkingMetadataSource as ThinkingMetadataSource)
      ? (obj.thinkingMetadataSource as ThinkingMetadataSource)
      : undefined;
  return {
    modelId: obj.modelId.trim(),
    displayName: obj.displayName.trim(),
    provider: obj.provider as ProviderFamily,
    ...(providerId !== undefined ? { providerId } : {}),
    dialect: obj.dialect as ProviderDialect,
    enabled: obj.enabled,
    maxContextWindow: obj.maxContextWindow,
    effectiveContextLimit: obj.effectiveContextLimit,
    ...(effectiveContextLimitCustomized !== undefined ? { effectiveContextLimitCustomized } : {}),
    maxOutputTokens: obj.maxOutputTokens,
    trustDomain: obj.trustDomain as ModelTrustDomain,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(thinkingSupport !== undefined ? { thinkingSupport } : {}),
    ...(supportedReasoningEfforts !== undefined && supportedReasoningEfforts.length > 0
      ? { supportedReasoningEfforts }
      : {}),
    ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {}),
    ...(thinkingMetadataSource !== undefined ? { thinkingMetadataSource } : {})
  };
}

function backupCorruptSettingsFile(filePath: string): void {
  try {
    const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
    renameSync(filePath, backupPath);
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // Best-effort permission hardening on backup file.
    }
  } catch {
    // Best-effort backup; never crash daemon startup.
  }
}

function loadSettings(filePath: string): PersistedRuntimeSettings {
  let rawText: string;
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaultSettings();
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    backupCorruptSettingsFile(filePath);
    return defaultSettings();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    backupCorruptSettingsFile(filePath);
    return defaultSettings();
  }

  const obj = parsed as Record<string, unknown>;
  const settings = defaultSettings();

  if (obj.bridgeConfigs && typeof obj.bridgeConfigs === 'object' && !Array.isArray(obj.bridgeConfigs)) {
    const rawBridges = obj.bridgeConfigs as Record<string, unknown>;
    for (const engine of VALID_BRIDGES) {
      if (rawBridges[engine] !== undefined) {
        settings.bridgeConfigs[engine] = normalizeBridgeConfig(rawBridges[engine]);
      }
    }
  }

  if (obj.acpAgents && typeof obj.acpAgents === 'object' && !Array.isArray(obj.acpAgents)) {
    const rawAcp = obj.acpAgents as Record<string, unknown>;
    const normalizedAcp: Record<string, StoredAcpAgentConfig> = {};
    for (const entry of Object.values(rawAcp)) {
      const normalized = normalizeStoredAcpAgent(entry);
      if (normalized) {
        normalizedAcp[normalized.id] = normalized;
      }
    }
    settings.acpAgents = normalizedAcp;
  }

  if (
    obj.configuredModels &&
    typeof obj.configuredModels === 'object' &&
    !Array.isArray(obj.configuredModels)
  ) {
    const rawModels = obj.configuredModels as Record<string, unknown>;
    for (const entry of Object.values(rawModels)) {
      const normalized = normalizeModelConfig(entry);
      if (normalized) {
        const scopedKey = buildConfiguredModelStoreKey(normalized);
        settings.configuredModels[scopedKey] = normalized;
      }
    }
  }

  if (obj.permissionPolicy !== undefined) {
    settings.permissionPolicy = normalizePermissionPolicy(obj.permissionPolicy);
  }

  if (obj.generalPreferences !== undefined) {
    settings.generalPreferences = normalizeGeneralPreferences(obj.generalPreferences);
  }

  if (Array.isArray(obj.mcpServers)) {
    const seenIds = new Set<string>();
    for (const entry of obj.mcpServers) {
      const normalized = normalizeMcpServer(entry);
      if (normalized && !seenIds.has(normalized.id)) {
        seenIds.add(normalized.id);
        settings.mcpServers.push(normalized);
      }
    }
  }

  if (obj.embeddingConfig !== undefined) {
    settings.embeddingConfig = sanitizeEmbeddingConfigInput(obj.embeddingConfig, false);
  }

  return settings;
}

/**
 * Atomic, 0o600-protected JSON persistence store for opt-in local CLI bridge
 * configurations and per-model enablement / sweet-spot settings at
 * `<dataDir>/runtime-settings.json`.
 */
export class RuntimeSettingsStore {
  readonly filePath: string;
  private settings: PersistedRuntimeSettings;
  private pending: Promise<void> = Promise.resolve();

  constructor(options: RuntimeSettingsStoreOptions) {
    if (!options.dataDir.trim()) {
      throw new OrchestratorValidationError('RuntimeSettingsStore requires a non-empty dataDir.');
    }
    this.filePath = path.resolve(options.dataDir, options.filePath ?? 'runtime-settings.json');
    this.settings = loadSettings(this.filePath);
  }

  getBridgeConfig(engineType: StoredBridgeEngineType): StoredBridgeConfig {
    return cloneBridgeConfig(this.settings.bridgeConfigs[engineType]);
  }

  getBridgeConfigs(): Record<StoredBridgeEngineType, StoredBridgeConfig> {
    return {
      'bridge:codex': this.getBridgeConfig('bridge:codex'),
      'bridge:opencode': this.getBridgeConfig('bridge:opencode')
    };
  }

  async setBridgeConfig(
    engineType: StoredBridgeEngineType,
    config: StoredBridgeConfig | StoredBridgeConfigInput
  ): Promise<StoredBridgeConfig> {
    const normalized = normalizeBridgeConfig(config);
    await this.mutate((draft) => {
      draft.bridgeConfigs[engineType] = normalized;
    });
    return this.getBridgeConfig(engineType);
  }

  listStoredAcpAgents(): StoredAcpAgentConfig[] {
    const storedMap = this.settings.acpAgents ?? {};
    const out: StoredAcpAgentConfig[] = [];
    const seenIds = new Set<string>();

    for (const preset of listAcpPresetSpecs()) {
      seenIds.add(preset.id);
      const saved = storedMap[preset.id];
      if (saved) {
        out.push(cloneAcpAgentConfig(saved));
      } else {
        out.push({
          id: preset.id,
          presetId: preset.presetId,
          engineType: preset.engineType,
          displayName: preset.displayName,
          description: preset.description,
          enabled: false,
          command: preset.command,
          args: [...preset.args],
          ...(preset.defaultModel !== undefined ? { defaultModel: preset.defaultModel } : {})
        });
      }
    }

    const customItems = Object.values(storedMap)
      .filter((item) => !seenIds.has(item.id))
      .sort((a, b) => a.id.localeCompare(b.id));
    for (const item of customItems) {
      out.push(cloneAcpAgentConfig(item));
    }
    return out;
  }

  getStoredAcpAgent(idOrEngineType: string): StoredAcpAgentConfig | undefined {
    const trimmed = idOrEngineType.trim();
    if (!trimmed) {
      return undefined;
    }
    const all = this.listStoredAcpAgents();
    return all.find((item) => item.id === trimmed || item.engineType === trimmed);
  }

  async upsertStoredAcpAgent(params: AcpConfigureAgentRpcParams): Promise<StoredAcpAgentConfig> {
    const rawId = params.id.trim();
    if (!rawId) {
      throw new OrchestratorValidationError('ACP agent "id" must be non-empty.');
    }
    const preset =
      (params.presetId && params.presetId !== 'custom'
        ? getAcpPresetSpec(params.presetId)
        : undefined) ?? getAcpPresetSpec(rawId);
    const id = preset ? preset.id : sanitizeAcpCustomId(rawId);
    const existing = this.getStoredAcpAgent(id);
    const engineType: Exclude<AgentEngineType, 'native'> = preset
      ? preset.engineType
      : (`acp:custom:${id}` as Exclude<AgentEngineType, 'native'>);

    const command =
      params.command !== undefined && params.command.trim().length > 0
        ? params.command.trim()
        : (existing?.command ?? preset?.command ?? '');
    if (!command) {
      throw new OrchestratorValidationError(
        `Custom ACP agent "${id}" requires a non-empty executable "command".`
      );
    }

    const args =
      params.args !== undefined
        ? params.args.filter((a): a is string => typeof a === 'string')
        : existing
          ? [...existing.args]
          : preset
            ? [...preset.args]
            : [];
    const env =
      params.env !== undefined ? sanitizeMcpHeaders(params.env) : existing?.env;
    const displayName =
      params.displayName !== undefined && params.displayName.trim().length > 0
        ? params.displayName.trim()
        : (existing?.displayName ?? preset?.displayName ?? id);
    const description =
      params.description !== undefined
        ? params.description.trim() || undefined
        : (existing?.description ?? preset?.description);
    const defaultModel =
      params.defaultModel === null
        ? undefined
        : params.defaultModel !== undefined
          ? params.defaultModel.trim() || undefined
          : (existing?.defaultModel ?? preset?.defaultModel);
    const fallbackModelId =
      params.fallbackModelId === null
        ? undefined
        : params.fallbackModelId !== undefined
          ? params.fallbackModelId.trim() || undefined
          : existing?.fallbackModelId;

    const next: StoredAcpAgentConfig = {
      id,
      presetId: preset ? preset.presetId : 'custom',
      engineType,
      displayName,
      ...(description !== undefined ? { description } : {}),
      enabled: Boolean(params.enabled),
      command,
      args,
      ...(env !== undefined ? { env } : {}),
      ...(defaultModel !== undefined ? { defaultModel } : {}),
      ...(fallbackModelId !== undefined ? { fallbackModelId } : {})
    };

    await this.mutate((draft) => {
      draft.acpAgents = draft.acpAgents ?? {};
      draft.acpAgents[id] = cloneAcpAgentConfig(next);
    });
    return cloneAcpAgentConfig(next);
  }

  async removeCustomAcpAgent(idOrEngineType: string): Promise<{
    removed: boolean;
    id: string;
    engineType?: Exclude<AgentEngineType, 'native'>;
  }> {
    const trimmed = idOrEngineType.trim();
    if (!trimmed) {
      throw new OrchestratorValidationError('ACP agent "id" must be non-empty.');
    }
    if (getAcpPresetSpec(trimmed)) {
      throw new OrchestratorValidationError(
        `Built-in ACP preset "${trimmed}" cannot be deleted; disable it with acp.configureAgent({ enabled: false }) instead.`
      );
    }
    const id = sanitizeAcpCustomId(trimmed);
    let removedEngine: Exclude<AgentEngineType, 'native'> | undefined;
    await this.mutate((draft) => {
      const map = draft.acpAgents ?? {};
      const found = map[id];
      if (found && found.presetId === 'custom') {
        removedEngine = found.engineType;
        delete map[id];
        draft.acpAgents = map;
      }
    });
    return {
      removed: removedEngine !== undefined,
      id,
      ...(removedEngine !== undefined ? { engineType: removedEngine } : {})
    };
  }

  /**
   * Automatically upgrades persisted high-context models (`maxContextWindow >= 256K`)
   * that were previously stuck at legacy `<= 96K` default `effectiveContextLimit`
   * unless the user explicitly customized `effectiveContextLimitCustomized: true`.
   */
  async healStaleModelContextLimits(): Promise<number> {
    const updates: ProviderModelConfigItem[] = [];
    for (const item of Object.values(this.settings.configuredModels)) {
      if (
        item.effectiveContextLimitCustomized !== true &&
        item.maxContextWindow >= 256_000 &&
        item.effectiveContextLimit <= 96_000
      ) {
        const target = computeDefaultEffectiveContextLimit(
          item.maxContextWindow,
          item.maxOutputTokens
        );
        if (target > item.effectiveContextLimit) {
          updates.push({
            ...cloneModelConfig(item),
            effectiveContextLimit: target
          });
        }
      }
    }

    if (updates.length === 0) {
      return 0;
    }

    let applied = 0;
    await this.mutate((draft) => {
      for (const updated of updates) {
        const scopedKey = buildConfiguredModelStoreKey(updated);
        const current = draft.configuredModels[scopedKey] ?? draft.configuredModels[updated.modelId];
        if (
          current &&
          current.effectiveContextLimitCustomized !== true &&
          current.maxContextWindow >= 256_000 &&
          current.effectiveContextLimit <= 96_000
        ) {
          delete draft.configuredModels[updated.modelId];
          draft.configuredModels[scopedKey] = updated;
          applied += 1;
        }
      }
    });
    return applied;
  }

  listConfiguredModels(): ProviderModelConfigItem[] {
    return Object.values(this.settings.configuredModels)
      .map(cloneModelConfig)
      .sort((a, b) => {
        const idCmp = a.modelId.localeCompare(b.modelId);
        if (idCmp !== 0) {
          return idCmp;
        }
        const acctCmp = (a.providerId ?? '').localeCompare(b.providerId ?? '');
        if (acctCmp !== 0) {
          return acctCmp;
        }
        return (a.baseUrl ?? '').localeCompare(b.baseUrl ?? '');
      });
  }

  /**
   * P1-16: Resolves a configured model by composite `(providerId, baseUrl, modelId)` key
   * when `scope` is provided (never leaking trustDomain across distinct endpoints!), while
   * retaining backward-compatible `getConfiguredModel(modelId)` lookup when `scope` is omitted.
   */
  getConfiguredModel(
    modelId: string,
    scope?: ConfiguredModelLookupScope
  ): ProviderModelConfigItem | undefined {
    const trimmedId = modelId.trim();
    if (!trimmedId) {
      return undefined;
    }

    if (
      scope &&
      (scope.providerId !== undefined || scope.baseUrl !== undefined || scope.provider !== undefined)
    ) {
      const exactKey = buildConfiguredModelStoreKey({
        modelId: trimmedId,
        providerId: scope.providerId,
        provider: scope.provider,
        dialect: scope.dialect,
        baseUrl: scope.baseUrl
      });
      const exact = this.settings.configuredModels[exactKey];
      if (exact) {
        return cloneModelConfig(exact);
      }

      const targetUrl = normalizeProviderBaseUrl(scope.baseUrl);
      if (targetUrl.length > 0) {
        return undefined;
      }

      const rawAcct = (scope.providerId ?? '').trim().toLowerCase();
      if (rawAcct.length > 0 && rawAcct !== 'openai-compat') {
        for (const [k, item] of Object.entries(this.settings.configuredModels)) {
          if (item.modelId === trimmedId && k.startsWith(`${rawAcct}::`)) {
            return cloneModelConfig(item);
          }
        }
        return undefined;
      }
    }

    const direct = this.settings.configuredModels[trimmedId];
    if (direct) {
      return cloneModelConfig(direct);
    }

    let fallbackMatch: ProviderModelConfigItem | undefined;
    for (const item of Object.values(this.settings.configuredModels)) {
      if (item.modelId !== trimmedId) {
        continue;
      }
      if (!fallbackMatch) {
        fallbackMatch = item;
      } else if (fallbackMatch.providerId === 'custom' && item.providerId !== 'custom') {
        fallbackMatch = item;
      }
    }
    return fallbackMatch ? cloneModelConfig(fallbackMatch) : undefined;
  }

  async upsertConfiguredModel(item: ProviderModelConfigItem): Promise<ProviderModelConfigItem> {
    const cloned = cloneModelConfig(item);
    const scopedKey = buildConfiguredModelStoreKey(cloned);
    await this.mutate((draft) => {
      if (cloned.modelId in draft.configuredModels) {
        const legacy = draft.configuredModels[cloned.modelId];
        if (legacy && buildConfiguredModelStoreKey(legacy) === scopedKey) {
          delete draft.configuredModels[cloned.modelId];
        }
      }
      draft.configuredModels[scopedKey] = cloned;
    });
    return cloneModelConfig(cloned);
  }

  async removeConfiguredModel(
    modelId: string,
    scope?: ConfiguredModelLookupScope
  ): Promise<boolean> {
    const trimmedId = modelId.trim();
    if (!trimmedId) {
      return false;
    }
    let existed = false;
    await this.mutate((draft) => {
      if (
        scope &&
        (scope.providerId !== undefined || scope.baseUrl !== undefined || scope.provider !== undefined)
      ) {
        const exactKey = buildConfiguredModelStoreKey({
          modelId: trimmedId,
          providerId: scope.providerId,
          provider: scope.provider,
          dialect: scope.dialect,
          baseUrl: scope.baseUrl
        });
        if (exactKey in draft.configuredModels) {
          existed = true;
          delete draft.configuredModels[exactKey];
        }
        return;
      }

      for (const [key, entry] of Object.entries(draft.configuredModels)) {
        if (key === trimmedId || entry.modelId === trimmedId) {
          existed = true;
          delete draft.configuredModels[key];
        }
      }
    });
    return existed;
  }

  getPermissionPolicy(): ExecutionPermissionPolicy {
    return clonePermissionPolicy(this.settings.permissionPolicy);
  }

  async updatePermissionPolicy(
    patch: PermissionsUpdatePolicyRpcParams
  ): Promise<ExecutionPermissionPolicy> {
    await this.mutate((draft) => {
      const current = draft.permissionPolicy;
      const nextMode =
        patch.mode !== undefined
          ? (normalizeExecutionPermissionMode(patch.mode) ?? current.mode)
          : current.mode;
      const nextWorkspaceWrite: WorkspaceWritePolicy =
        patch.workspaceWritePolicy === 'auto' || patch.workspaceWritePolicy === 'ask'
          ? patch.workspaceWritePolicy
          : current.workspaceWritePolicy;
      const nextSafeReadOnly =
        typeof patch.allowSafeReadOnlyShell === 'boolean'
          ? patch.allowSafeReadOnlyShell
          : current.allowSafeReadOnlyShell;
      const nextAllowedPrefixes =
        patch.allowedCommandPrefixes !== undefined
          ? sanitizeAllowedCommandPrefixes(patch.allowedCommandPrefixes)
          : [...current.allowedCommandPrefixes];
      const nextDeniedPatterns =
        patch.deniedCommandPatterns !== undefined
          ? sanitizeDeniedCommandPatterns(patch.deniedCommandPatterns)
          : [...current.deniedCommandPatterns];

      draft.permissionPolicy = {
        mode: nextMode,
        workspaceWritePolicy: nextWorkspaceWrite,
        allowSafeReadOnlyShell: nextSafeReadOnly,
        allowedCommandPrefixes: nextAllowedPrefixes,
        deniedCommandPatterns: nextDeniedPatterns
      };
    });
    return this.getPermissionPolicy();
  }

  getGeneralPreferences(): GeneralUserPreferences {
    return cloneGeneralPreferences(this.settings.generalPreferences);
  }

  async updateGeneralPreferences(
    patch: PreferencesUpdateRpcParams
  ): Promise<GeneralUserPreferences> {
    await this.mutate((draft) => {
      const current = draft.generalPreferences;
      const nextSwarmMaxWorkers =
        typeof patch.swarmMaxWorkers === 'number' && Number.isFinite(patch.swarmMaxWorkers)
          ? clampSwarmMaxWorkers(patch.swarmMaxWorkers)
          : current.swarmMaxWorkers;
      const nextUpdateChannel =
        patch.updateChannel === 'stable' || patch.updateChannel === 'beta'
          ? patch.updateChannel
          : current.updateChannel;
      draft.generalPreferences = {
        customInstructions:
          typeof patch.customInstructions === 'string'
            ? sanitizeCustomInstructions(patch.customInstructions)
            : current.customInstructions,
        defaultExpandThinking:
          typeof patch.defaultExpandThinking === 'boolean'
            ? patch.defaultExpandThinking
            : current.defaultExpandThinking,
        desktopNotifications:
          typeof patch.desktopNotifications === 'boolean'
            ? patch.desktopNotifications
            : current.desktopNotifications,
        ...(nextSwarmMaxWorkers !== undefined ? { swarmMaxWorkers: nextSwarmMaxWorkers } : {}),
        ...(nextUpdateChannel !== undefined ? { updateChannel: nextUpdateChannel } : {})
      };
    });
    return this.getGeneralPreferences();
  }

  listMcpServers(): McpServerConfigItem[] {
    return this.settings.mcpServers.map(cloneMcpServer);
  }

  getMcpServer(id: string): McpServerConfigItem | undefined {
    const found = this.settings.mcpServers.find((entry) => entry.id === id);
    return found ? cloneMcpServer(found) : undefined;
  }

  async upsertMcpServer(input: McpUpsertServerRpcParams): Promise<McpServerConfigItem> {
    const sanitized = sanitizeMcpServerConfigInput(input);
    await this.mutate((draft) => {
      const idx = draft.mcpServers.findIndex((entry) => entry.id === sanitized.id);
      if (idx >= 0) {
        draft.mcpServers[idx] = cloneMcpServer(sanitized);
      } else {
        draft.mcpServers.push(cloneMcpServer(sanitized));
      }
    });
    return cloneMcpServer(sanitized);
  }

  async removeMcpServer(id: string): Promise<boolean> {
    const trimmed = id.trim();
    if (trimmed.length === 0) {
      return false;
    }
    let existed = false;
    await this.mutate((draft) => {
      const next = draft.mcpServers.filter((entry) => entry.id !== trimmed);
      if (next.length !== draft.mcpServers.length) {
        existed = true;
        draft.mcpServers = next;
      }
    });
    return existed;
  }

  getEmbeddingConfig(): EmbeddingProviderConfig {
    return cloneEmbeddingConfig(this.settings.embeddingConfig);
  }

  async updateEmbeddingConfig(
    patch: KbUpdateEmbeddingConfigRpcParams
  ): Promise<EmbeddingProviderConfig> {
    const current = this.settings.embeddingConfig;
    const merged: Record<string, unknown> = {
      mode: patch.mode,
      baseUrl: patch.baseUrl === undefined ? current.baseUrl : patch.baseUrl,
      model: patch.model === undefined ? current.model : patch.model,
      credentialProviderId:
        patch.credentialProviderId === undefined
          ? current.credentialProviderId
          : patch.credentialProviderId,
      dimensions: patch.dimensions === undefined ? current.dimensions : patch.dimensions
    };
    const sanitized = sanitizeEmbeddingConfigInput(merged, true);
    await this.mutate((draft) => {
      draft.embeddingConfig = cloneEmbeddingConfig(sanitized);
    });
    return this.getEmbeddingConfig();
  }

  getSnapshot(): PersistedRuntimeSettings {
    const configuredModels: Record<string, ProviderModelConfigItem> = {};
    for (const [id, item] of Object.entries(this.settings.configuredModels)) {
      configuredModels[id] = cloneModelConfig(item);
    }
    const acpAgents: Record<string, StoredAcpAgentConfig> = {};
    for (const [id, item] of Object.entries(this.settings.acpAgents ?? {})) {
      acpAgents[id] = cloneAcpAgentConfig(item);
    }
    return {
      version: 1,
      bridgeConfigs: this.getBridgeConfigs(),
      acpAgents,
      configuredModels,
      permissionPolicy: this.getPermissionPolicy(),
      generalPreferences: this.getGeneralPreferences(),
      mcpServers: this.listMcpServers(),
      embeddingConfig: this.getEmbeddingConfig()
    };
  }

  private mutate(updater: (draft: PersistedRuntimeSettings) => void): Promise<void> {
    const write = this.pending.then(async () => {
      const next = this.getSnapshot();
      updater(next);

      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const temp = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
        await chmod(temp, 0o600);
        await rename(temp, this.filePath);
        this.settings = next;
        await chmod(this.filePath, 0o600);
      } finally {
        await rm(temp, { force: true });
      }
    });
    this.pending = write.catch(() => {});
    return write;
  }
}
