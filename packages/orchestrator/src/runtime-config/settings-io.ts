import { chmodSync, readFileSync, renameSync } from 'node:fs';
import {
  DEFAULT_EMBEDDING_PROVIDER_CONFIG,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES
} from '@fugue/protocol';
import { normalizeBridgeConfig, normalizeStoredAcpAgent } from './acp-config.js';
import {
  cloneEmbeddingConfig,
  normalizeMcpServer,
  sanitizeEmbeddingConfigInput
} from './mcp-sanitizer.js';
import { normalizeModelConfig } from './model-config.js';
import {
  cloneGeneralPreferences,
  clonePermissionPolicy,
  normalizeGeneralPreferences,
  normalizePermissionPolicy
} from './policy-prefs.js';
import {
  buildConfiguredModelStoreKey,
  VALID_BRIDGES,
  type PersistedRuntimeSettings,
  type StoredAcpAgentConfig
} from './types.js';

export function defaultSettings(): PersistedRuntimeSettings {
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

export function loadSettings(filePath: string): PersistedRuntimeSettings {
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

  if (
    obj.bridgeConfigs &&
    typeof obj.bridgeConfigs === 'object' &&
    !Array.isArray(obj.bridgeConfigs)
  ) {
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
    for (const [entryKey, entry] of Object.entries(rawAcp)) {
      const normalized = normalizeStoredAcpAgent(entry, entryKey);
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
