import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  normalizeExplicitReasoningEffort,
  normalizeReasoningEffort,
  type AgentEngineType,
  type ExplicitReasoningEffort,
  type ModelTrustDomain,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ThinkingSupportMode
} from '@fugue/protocol';
import { OrchestratorValidationError } from './orchestrator.js';

export type StoredBridgeEngineType = Exclude<AgentEngineType, 'native'>;

export interface StoredBridgeConfig {
  enabled: boolean;
  binaryPath?: string;
  endpointUrl?: string;
  model?: string;
  reasoningEffort?: ReasoningEffortLevel;
  fallbackModelId?: string;
}

export interface PersistedRuntimeSettings {
  version: 1;
  bridgeConfigs: Record<StoredBridgeEngineType, StoredBridgeConfig>;
  configuredModels: Record<string, ProviderModelConfigItem>;
}

export interface RuntimeSettingsStoreOptions {
  /** Private daemon storage directory (`<dataDir>/runtime-settings.json`). */
  dataDir: string;
  filePath?: string;
}

const VALID_BRIDGES: readonly StoredBridgeEngineType[] = ['bridge:codex', 'bridge:opencode'];
const VALID_THINKING_SUPPORT = new Set<ThinkingSupportMode>(['none', 'always_on', 'effort_levels']);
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

function defaultSettings(): PersistedRuntimeSettings {
  return {
    version: 1,
    bridgeConfigs: {
      'bridge:codex': { enabled: false },
      'bridge:opencode': { enabled: false }
    },
    configuredModels: {}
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
    maxOutputTokens: item.maxOutputTokens,
    trustDomain: item.trustDomain,
    ...(item.baseUrl !== undefined ? { baseUrl: item.baseUrl } : {}),
    ...(item.thinkingSupport !== undefined ? { thinkingSupport: item.thinkingSupport } : {}),
    ...(item.supportedReasoningEfforts !== undefined
      ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
      : {}),
    ...(item.defaultReasoningEffort !== undefined
      ? { defaultReasoningEffort: item.defaultReasoningEffort }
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
  const defaultReasoningEffort = normalizeExplicitReasoningEffort(obj.defaultReasoningEffort);
  return {
    modelId: obj.modelId.trim(),
    displayName: obj.displayName.trim(),
    provider: obj.provider as ProviderFamily,
    ...(providerId !== undefined ? { providerId } : {}),
    dialect: obj.dialect as ProviderDialect,
    enabled: obj.enabled,
    maxContextWindow: obj.maxContextWindow,
    effectiveContextLimit: obj.effectiveContextLimit,
    maxOutputTokens: obj.maxOutputTokens,
    trustDomain: obj.trustDomain as ModelTrustDomain,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(thinkingSupport !== undefined ? { thinkingSupport } : {}),
    ...(supportedReasoningEfforts !== undefined && supportedReasoningEfforts.length > 0
      ? { supportedReasoningEfforts }
      : {}),
    ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
  };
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
    throw new OrchestratorValidationError('Invalid runtime settings file.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OrchestratorValidationError('Invalid runtime settings file.');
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

  if (
    obj.configuredModels &&
    typeof obj.configuredModels === 'object' &&
    !Array.isArray(obj.configuredModels)
  ) {
    const rawModels = obj.configuredModels as Record<string, unknown>;
    for (const entry of Object.values(rawModels)) {
      const normalized = normalizeModelConfig(entry);
      if (normalized) {
        settings.configuredModels[normalized.modelId] = normalized;
      }
    }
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
    config: StoredBridgeConfig
  ): Promise<StoredBridgeConfig> {
    const normalized = normalizeBridgeConfig(config);
    await this.mutate((draft) => {
      draft.bridgeConfigs[engineType] = normalized;
    });
    return this.getBridgeConfig(engineType);
  }

  listConfiguredModels(): ProviderModelConfigItem[] {
    return Object.values(this.settings.configuredModels)
      .map(cloneModelConfig)
      .sort((a, b) => a.modelId.localeCompare(b.modelId));
  }

  getConfiguredModel(modelId: string): ProviderModelConfigItem | undefined {
    const found = this.settings.configuredModels[modelId];
    return found ? cloneModelConfig(found) : undefined;
  }

  async upsertConfiguredModel(item: ProviderModelConfigItem): Promise<ProviderModelConfigItem> {
    const cloned = cloneModelConfig(item);
    await this.mutate((draft) => {
      draft.configuredModels[cloned.modelId] = cloned;
    });
    return cloneModelConfig(cloned);
  }

  async removeConfiguredModel(modelId: string): Promise<boolean> {
    let existed = false;
    await this.mutate((draft) => {
      if (modelId in draft.configuredModels) {
        existed = true;
        delete draft.configuredModels[modelId];
      }
    });
    return existed;
  }

  getSnapshot(): PersistedRuntimeSettings {
    const configuredModels: Record<string, ProviderModelConfigItem> = {};
    for (const [id, item] of Object.entries(this.settings.configuredModels)) {
      configuredModels[id] = cloneModelConfig(item);
    }
    return {
      version: 1,
      bridgeConfigs: this.getBridgeConfigs(),
      configuredModels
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
