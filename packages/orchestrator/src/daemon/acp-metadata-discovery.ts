import {
  DEFAULT_ACP_METADATA_PROBE_TIMEOUT_MS,
  readCodexLocalModelCatalog,
  type AcpBridgeDiscoveredMetadata
} from '@fugue/bridges';
import { isGenericEngineModelAlias } from '@fugue/client-core';
import type {
  AcpAgentCapabilities,
  AcpSessionConfigOption,
  AcpSessionModelInfo
} from '@fugue/protocol';
import type { StoredAcpAgentConfig, StoredAcpProbeMetadataPatch } from '../runtime-config/index.js';
import type { AgentSessionHost } from '../session-host.js';

export function mergeProcessEnv(overrides?: Record<string, string>): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env };
  if (!overrides) return merged;
  for (const [k, v] of Object.entries(overrides)) {
    if (k.toLowerCase() === 'path') {
      for (const existingKey of Object.keys(merged)) {
        if (existingKey.toLowerCase() === 'path' && existingKey !== k) delete merged[existingKey];
      }
    }
    merged[k] = v;
  }
  return merged;
}

export function resolveDescriptorMetadata(
  cfg: StoredAcpAgentConfig,
  live: AcpBridgeDiscoveredMetadata | undefined
): {
  defaultModel?: string;
  discoveredModels?: AcpSessionModelInfo[];
  discoveredConfigOptions?: AcpSessionConfigOption[];
  promptCapabilities?: AcpAgentCapabilities['promptCapabilities'];
} {
  const discoveredModels =
    live?.models && live.models.length > 0
      ? live.models
      : cfg.discoveredModels && cfg.discoveredModels.length > 0
        ? cfg.discoveredModels
        : undefined;
  const discoveredConfigOptions =
    live?.configOptions && live.configOptions.length > 0
      ? live.configOptions
      : cfg.discoveredConfigOptions && cfg.discoveredConfigOptions.length > 0
        ? cfg.discoveredConfigOptions
        : undefined;
  const configuredDefault = cfg.defaultModel?.trim();
  const hasConcreteConfiguredDefault = Boolean(
    configuredDefault && !isGenericEngineModelAlias(cfg.engineType, configuredDefault)
  );
  const liveDefault = live?.defaultModel?.trim();
  const defaultModel = hasConcreteConfiguredDefault
    ? configuredDefault
    : liveDefault && !isGenericEngineModelAlias(cfg.engineType, liveDefault)
      ? liveDefault
      : configuredDefault || undefined;

  return {
    ...(defaultModel !== undefined ? { defaultModel } : {}),
    ...(discoveredModels !== undefined ? { discoveredModels } : {}),
    ...(discoveredConfigOptions !== undefined ? { discoveredConfigOptions } : {}),
    ...(live?.capabilities?.promptCapabilities !== undefined
      ? { promptCapabilities: { ...live.capabilities.promptCapabilities } }
      : {})
  };
}

export function withProbeAndDiscoveredState(
  cfg: StoredAcpAgentConfig,
  status: StoredAcpAgentConfig['lastKnownStatus'],
  detail?: string,
  discovered?: StoredAcpProbeMetadataPatch
): StoredAcpAgentConfig {
  const { lastKnownDetail: _staleDetail, ...rest } = cfg;
  const cleanDetail = detail?.trim() || undefined;
  const next: StoredAcpAgentConfig = {
    ...rest,
    ...(status !== undefined ? { lastKnownStatus: status } : {}),
    ...(cleanDetail !== undefined ? { lastKnownDetail: cleanDetail } : {})
  };
  if (discovered?.models && discovered.models.length > 0) {
    next.discoveredModels = discovered.models;
  }
  if (discovered?.configOptions && discovered.configOptions.length > 0) {
    next.discoveredConfigOptions = discovered.configOptions;
  }
  const candDefault = discovered?.defaultModel?.trim();
  if (
    candDefault &&
    !isGenericEngineModelAlias(next.engineType, candDefault) &&
    (!next.defaultModel || isGenericEngineModelAlias(next.engineType, next.defaultModel))
  ) {
    next.defaultModel = candDefault;
  }
  return next;
}

/**
 * Discovers real selectable models and config options for a healthy ACP CLI:
 * - For `codex`, immediately reads Codex's non-sensitive local catalog (`models_cache.json` +
 *   top-level `config.toml` `model`), never touching `auth.json`.
 * - For native ACP CLIs whose models are still empty, performs a bounded 5s read-only ACP
 *   handshake probe (`initialize` -> `session/new` -> terminate) via the registered bridge,
 *   failing soft to `undefined` without affecting `ready` health status.
 */
export async function discoverAcpMetadataOnHealthyProbe(
  cfg: StoredAcpAgentConfig,
  sessionHost: AgentSessionHost
): Promise<StoredAcpProbeMetadataPatch | undefined> {
  const live = sessionHost.getBridgeDiscoveredMetadata(cfg.engineType);
  let models = live?.models && live.models.length > 0 ? live.models : undefined;
  let configOptions =
    live?.configOptions && live.configOptions.length > 0 ? live.configOptions : undefined;
  let defaultModel = live?.defaultModel?.trim() || undefined;

  if (cfg.presetId === 'codex') {
    const codexCatalog = readCodexLocalModelCatalog({ env: mergeProcessEnv(cfg.env) });
    if ((!models || models.length === 0) && codexCatalog.models.length > 0) {
      models = codexCatalog.models;
    }
    if (!defaultModel && codexCatalog.defaultModel) {
      defaultModel = codexCatalog.defaultModel;
    }
  }

  if ((!models || models.length === 0) && (!cfg.discoveredModels || cfg.discoveredModels.length === 0)) {
    const probed = await sessionHost.probeBridgeMetadata(cfg.engineType, {
      timeoutMs: DEFAULT_ACP_METADATA_PROBE_TIMEOUT_MS
    });
    if (probed?.models && probed.models.length > 0) {
      models = probed.models;
    }
    if ((!configOptions || configOptions.length === 0) && probed?.configOptions && probed.configOptions.length > 0) {
      configOptions = probed.configOptions;
    }
    if (!defaultModel && probed?.defaultModel?.trim()) {
      defaultModel = probed.defaultModel.trim();
    }
  }

  if ((!models || models.length === 0) && (!configOptions || configOptions.length === 0) && !defaultModel) {
    return undefined;
  }
  return {
    ...(models && models.length > 0 ? { models } : {}),
    ...(configOptions && configOptions.length > 0 ? { configOptions } : {}),
    ...(defaultModel ? { defaultModel } : {})
  };
}
