import { randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, renameSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  computeDefaultEffectiveContextLimit,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  normalizeExecutionPermissionMode,
  normalizeExplicitReasoningEffort,
  normalizeReasoningEffort,
  type AgentEngineType,
  type ExecutionPermissionPolicy,
  type ExplicitReasoningEffort,
  type ModelTrustDomain,
  type PermissionsUpdatePolicyRpcParams,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ThinkingSupportMode,
  type WorkspaceWritePolicy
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
  configuredModels: Record<string, ProviderModelConfigItem>;
  permissionPolicy: ExecutionPermissionPolicy;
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

function defaultSettings(): PersistedRuntimeSettings {
  return {
    version: 1,
    bridgeConfigs: {
      'bridge:codex': { enabled: false },
      'bridge:opencode': { enabled: false }
    },
    configuredModels: {},
    permissionPolicy: clonePermissionPolicy(DEFAULT_EXECUTION_PERMISSION_POLICY)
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
    ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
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

  if (obj.permissionPolicy !== undefined) {
    settings.permissionPolicy = normalizePermissionPolicy(obj.permissionPolicy);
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
        const current = draft.configuredModels[updated.modelId];
        if (
          current &&
          current.effectiveContextLimitCustomized !== true &&
          current.maxContextWindow >= 256_000 &&
          current.effectiveContextLimit <= 96_000
        ) {
          draft.configuredModels[updated.modelId] = updated;
          applied += 1;
        }
      }
    });
    return applied;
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

  getSnapshot(): PersistedRuntimeSettings {
    const configuredModels: Record<string, ProviderModelConfigItem> = {};
    for (const [id, item] of Object.entries(this.settings.configuredModels)) {
      configuredModels[id] = cloneModelConfig(item);
    }
    return {
      version: 1,
      bridgeConfigs: this.getBridgeConfigs(),
      configuredModels,
      permissionPolicy: this.getPermissionPolicy()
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
