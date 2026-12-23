import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getAcpPresetSpec } from '@fugue/bridges';
import { setRuntimeObserverEnabled } from '@fugue/client-core';
import type {
  AcpConfigureAgentRpcParams,
  AgentEngineType,
  EmbeddingProviderConfig,
  ExecutionPermissionPolicy,
  GeneralUserPreferences,
  KbUpdateEmbeddingConfigRpcParams,
  McpServerConfigItem,
  McpUpsertServerRpcParams,
  PermissionsUpdatePolicyRpcParams,
  PreferencesUpdateRpcParams,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  buildUpsertedAcpAgent, cloneAcpAgentConfig, cloneBridgeConfig,
  listMergedAcpAgents, normalizeBridgeConfig, sanitizeAcpCustomId
} from './acp-config.js';
import { applyDiscoveredMetadataToStoredAcpAgent, type StoredAcpProbeMetadataPatch } from './acp-metadata.js';
import {
  cloneEmbeddingConfig,
  cloneMcpServer,
  sanitizeEmbeddingConfigInput,
  sanitizeMcpServerConfigInput
} from './mcp-sanitizer.js';
import {
  cloneModelConfig,
  computeStaleModelLimitUpgrades,
  findConfiguredModel,
  listSortedConfiguredModels
} from './model-config.js';
import {
  applyGeneralPreferencesPatch,
  applyPermissionPolicyPatch,
  cloneGeneralPreferences,
  clonePermissionPolicy
} from './policy-prefs.js';
import { loadSettings } from './settings-io.js';
import {
  buildConfiguredModelStoreKey,
  type ConfiguredModelLookupScope,
  type PersistedRuntimeSettings,
  type RuntimeSettingsStoreOptions,
  type StoredAcpAgentConfig,
  type StoredBridgeConfig,
  type StoredBridgeConfigInput,
  type StoredBridgeEngineType
} from './types.js';

/**
 * Atomic, 0o600-protected JSON persistence store for opt-in local CLI bridge
 * configurations and per-model enablement / sweet-spot settings at
 * `<dataDir>/runtime-settings.json`.
 */
export class RuntimeSettingsStore {
  readonly filePath: string;
  private settings: PersistedRuntimeSettings;
  private pending: Promise<void> = Promise.resolve();
  private readonly preferencesListeners = new Set<(next: GeneralUserPreferences, prev: GeneralUserPreferences) => void>();
  private readonly embeddingListeners = new Set<(next: EmbeddingProviderConfig, prev: EmbeddingProviderConfig) => void>();

  constructor(options: RuntimeSettingsStoreOptions) {
    if (!options.dataDir.trim()) {
      throw new OrchestratorValidationError('RuntimeSettingsStore requires a non-empty dataDir.');
    }
    this.filePath = path.resolve(options.dataDir, options.filePath ?? 'runtime-settings.json');
    this.settings = loadSettings(this.filePath);
    setRuntimeObserverEnabled(this.settings.generalPreferences.anonymousDiagnosticsEnabled ?? true);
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
    return listMergedAcpAgents(this.settings.acpAgents ?? {});
  }

  getStoredAcpAgent(idOrEngineType: string): StoredAcpAgentConfig | undefined {
    const trimmed = idOrEngineType.trim();
    return trimmed ? this.listStoredAcpAgents().find((item) => item.id === trimmed || item.engineType === trimmed) : undefined;
  }

  async upsertStoredAcpAgent(params: AcpConfigureAgentRpcParams): Promise<StoredAcpAgentConfig> {
    let saved!: StoredAcpAgentConfig;
    await this.mutate((draft) => {
      draft.acpAgents = draft.acpAgents ?? {};
      const merged = listMergedAcpAgents(draft.acpAgents);
      saved = buildUpsertedAcpAgent(params, (id) => merged.find((i) => i.id === id || i.engineType === id));
      draft.acpAgents[saved.id] = cloneAcpAgentConfig(saved);
    });
    return cloneAcpAgentConfig(saved);
  }
  async recordStoredAcpAgentProbe(id: string, status: StoredAcpAgentConfig['lastKnownStatus'], detail?: string, discovered?: StoredAcpProbeMetadataPatch): Promise<void> {
    const trimmed = id.trim();
    if (!trimmed) return;
    const cleanDetail = detail?.trim().slice(0, 400) || undefined;
    await this.mutate((draft) => {
      draft.acpAgents = draft.acpAgents ?? {};
      const current = listMergedAcpAgents(draft.acpAgents).find((i) => i.id === trimmed || i.engineType === trimmed);
      if (!current) return;
      const next: StoredAcpAgentConfig = { ...cloneAcpAgentConfig(current), ...(status ? { lastKnownStatus: status } : {}) };
      if (cleanDetail) next.lastKnownDetail = cleanDetail; else delete next.lastKnownDetail;
      applyDiscoveredMetadataToStoredAcpAgent(next, discovered);
      draft.acpAgents[current.id] = next;
    });
  }

  async resetStoredAcpAgent(idOrEngineType: string): Promise<void> {
    const trimmed = idOrEngineType.trim();
    if (!trimmed) return;
    await this.mutate((draft) => {
      draft.acpAgents = draft.acpAgents ?? {};
      const current = listMergedAcpAgents(draft.acpAgents).find(
        (i) => i.id === trimmed || i.engineType === trimmed
      );
      if (!current) return;
      if (current.presetId !== 'custom') {
        delete draft.acpAgents[current.id];
        return;
      }
      const next: StoredAcpAgentConfig = {
        ...cloneAcpAgentConfig(current),
        enabled: false
      };
      delete next.lastKnownStatus;
      delete next.lastKnownDetail;
      delete next.discoveredModels;
      delete next.discoveredConfigOptions;
      delete next.defaultModel;
      draft.acpAgents[current.id] = next;
    });
  }

  async removeCustomAcpAgent(idOrEngineType: string): Promise<{ removed: boolean; id: string; engineType?: Exclude<AgentEngineType, 'native'> }> {
    const trimmed = idOrEngineType.trim();
    if (!trimmed) throw new OrchestratorValidationError('ACP agent "id" must be non-empty.');
    const id = sanitizeAcpCustomId(trimmed);
    if (getAcpPresetSpec(trimmed) || getAcpPresetSpec(id)) {
      throw new OrchestratorValidationError(
        `Built-in ACP preset "${id}" cannot be deleted; disable it with acp.configureAgent({ enabled: false }) instead.`
      );
    }
    let removedEngine: Exclude<AgentEngineType, 'native'> | undefined;
    await this.mutate((draft) => {
      const map = draft.acpAgents ?? {};
      const found = Object.hasOwn(map, id) ? map[id] : undefined;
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

  async healStaleModelContextLimits(): Promise<number> {
    const updates = computeStaleModelLimitUpgrades(this.settings.configuredModels);
    if (updates.length === 0) {
      return 0;
    }

    let applied = 0;
    await this.mutate((draft) => {
      for (const updated of updates) {
        const scopedKey = buildConfiguredModelStoreKey(updated);
        const current = (Object.hasOwn(draft.configuredModels, scopedKey) ? draft.configuredModels[scopedKey] : undefined) ?? (Object.hasOwn(draft.configuredModels, updated.modelId) ? draft.configuredModels[updated.modelId] : undefined);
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
    return listSortedConfiguredModels(this.settings.configuredModels);
  }

  getConfiguredModel(
    modelId: string,
    scope?: ConfiguredModelLookupScope
  ): ProviderModelConfigItem | undefined {
    return findConfiguredModel(this.settings.configuredModels, modelId, scope);
  }

  async upsertConfiguredModel(item: ProviderModelConfigItem): Promise<ProviderModelConfigItem> {
    const cloned = cloneModelConfig(item);
    const scopedKey = buildConfiguredModelStoreKey(cloned);
    await this.mutate((draft) => {
      if (Object.hasOwn(draft.configuredModels, cloned.modelId)) {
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
        if (Object.hasOwn(draft.configuredModels, exactKey)) {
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
      draft.permissionPolicy = applyPermissionPolicyPatch(draft.permissionPolicy, patch);
    });
    return this.getPermissionPolicy();
  }

  getGeneralPreferences(): GeneralUserPreferences {
    return cloneGeneralPreferences(this.settings.generalPreferences);
  }

  onPreferencesChanged(listener: (next: GeneralUserPreferences, prev: GeneralUserPreferences) => void): () => void {
    this.preferencesListeners.add(listener);
    return () => { this.preferencesListeners.delete(listener); };
  }

  async updateGeneralPreferences(
    patch: PreferencesUpdateRpcParams,
    onApplied?: (next: GeneralUserPreferences, prev: GeneralUserPreferences) => void
  ): Promise<GeneralUserPreferences> {
    let prev!: GeneralUserPreferences;
    let next!: GeneralUserPreferences;
    await this.mutate((draft) => {
      prev = cloneGeneralPreferences(draft.generalPreferences);
      draft.generalPreferences = applyGeneralPreferencesPatch(draft.generalPreferences, patch);
      next = cloneGeneralPreferences(draft.generalPreferences);
    });
    setRuntimeObserverEnabled(next.anonymousDiagnosticsEnabled ?? true);
    onApplied?.(next, prev);
    for (const listener of this.preferencesListeners) {
      try { listener(next, prev); } catch { /* Ignore preference listener errors. */ }
    }
    return next;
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

  onEmbeddingConfigChanged(listener: (next: EmbeddingProviderConfig, prev: EmbeddingProviderConfig) => void): () => void {
    this.embeddingListeners.add(listener);
    return () => { this.embeddingListeners.delete(listener); };
  }

  async updateEmbeddingConfig(patch: KbUpdateEmbeddingConfigRpcParams): Promise<EmbeddingProviderConfig> {
    let prev!: EmbeddingProviderConfig;
    let next!: EmbeddingProviderConfig;
    await this.mutate((draft) => {
      prev = cloneEmbeddingConfig(draft.embeddingConfig);
      const merged: Record<string, unknown> = {
        mode: patch.mode,
        baseUrl: patch.baseUrl === undefined ? prev.baseUrl : patch.baseUrl,
        model: patch.model === undefined ? prev.model : patch.model,
        credentialProviderId: patch.credentialProviderId === undefined ? prev.credentialProviderId : patch.credentialProviderId,
        dimensions: patch.dimensions === undefined ? prev.dimensions : patch.dimensions
      };
      draft.embeddingConfig = cloneEmbeddingConfig(sanitizeEmbeddingConfigInput(merged, true));
      next = cloneEmbeddingConfig(draft.embeddingConfig);
    });
    for (const listener of this.embeddingListeners) {
      try { listener(next, prev); } catch { /* Ignore embedding listener errors. */ }
    }
    return next;
  }

  getSnapshot(): PersistedRuntimeSettings {
    const configuredModels: Record<string, ProviderModelConfigItem> = {};
    for (const [id, item] of Object.entries(this.settings.configuredModels)) configuredModels[id] = cloneModelConfig(item);
    const acpAgents: Record<string, StoredAcpAgentConfig> = {};
    for (const [id, item] of Object.entries(this.settings.acpAgents ?? {})) acpAgents[id] = cloneAcpAgentConfig(item);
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
