import {
  ACP_BRIDGE_CAPABILITIES,
  AcpBridge,
  AcpProcessPool,
  CodexBridge,
  computeDefaultAcpPoolMaxProcesses,
  getAcpPresetSpec,
  OpenCodeBridge
} from '@fugue/bridges';
import type { BridgeConfigureRpcParams, BridgeStatusSummary } from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type {
  RuntimeSettingsStore,
  StoredAcpAgentConfig,
  StoredBridgeConfig,
  StoredBridgeConfigInput,
  StoredBridgeEngineType
} from '../runtime-config.js';
import type {
  AgentSessionHost,
  BridgeRegistrationMetadata,
  BridgedAgentEngineType
} from '../session-host.js';
import type { ManagedAcpLaunchResolution } from '../acp-manager/index.js';
import type { DaemonAcpBridgeFactory, DaemonBridgeFactory } from './types.js';

export const defaultBridgeFactory: DaemonBridgeFactory = (engineType, cfg) => {
  if (engineType === 'bridge:codex') {
    return new CodexBridge({
      ...(cfg.binaryPath !== undefined ? { binaryPath: cfg.binaryPath } : {}),
      model: cfg.model ?? 'gpt-6.3-astra',
      reasoningEffort: cfg.reasoningEffort ?? 'default'
    });
  }
  return new OpenCodeBridge({
    ...(cfg.endpointUrl !== undefined ? { baseUrl: cfg.endpointUrl } : {}),
    ...(cfg.model !== undefined ? { modelId: cfg.model } : {}),
    ...(cfg.reasoningEffort !== undefined ? { reasoningEffort: cfg.reasoningEffort } : {})
  });
};

export function toBridgeMetadata(
  engineType: BridgedAgentEngineType,
  cfg: StoredBridgeConfig
): BridgeRegistrationMetadata {
  return {
    ...(engineType === 'bridge:codex' && cfg.binaryPath !== undefined
      ? { binaryOrEndpoint: cfg.binaryPath }
      : {}),
    ...(engineType === 'bridge:opencode'
      ? { binaryOrEndpoint: cfg.endpointUrl ?? 'http://127.0.0.1:4096' }
      : {}),
    ...(cfg.model !== undefined ? { model: cfg.model } : {}),
    ...(cfg.reasoningEffort !== undefined ? { reasoningEffort: cfg.reasoningEffort } : {}),
    fallbackModelId: cfg.fallbackModelId ?? null
  };
}

export function createDaemonAcpProcessPool(
  resourceGovernor: AdaptiveResourceGovernor,
  now?: () => number
): AcpProcessPool {
  const totalMemBytes = resourceGovernor.getProfile().totalMemGb * 1024 * 1024 * 1024;
  return new AcpProcessPool({
    maxWarmProcesses: computeDefaultAcpPoolMaxProcesses(totalMemBytes),
    ...(now !== undefined ? { now } : {})
  });
}

export function createDefaultAcpBridgeFactory(
  processPool?: AcpProcessPool,
  resolveManagedLaunch?: (cfg: StoredAcpAgentConfig) => ManagedAcpLaunchResolution | undefined
): DaemonAcpBridgeFactory {
  return (cfg) => {
    const preset = cfg.presetId !== 'custom' ? getAcpPresetSpec(cfg.presetId) : undefined;
    const isDefaultCommand = preset !== undefined && cfg.command === preset.command;
    const managed = resolveManagedLaunch?.(cfg);
    const initialDiscoveredMetadata =
      (cfg.discoveredModels && cfg.discoveredModels.length > 0) ||
      (cfg.discoveredConfigOptions && cfg.discoveredConfigOptions.length > 0)
        ? {
            ...(cfg.discoveredModels && cfg.discoveredModels.length > 0
              ? { models: cfg.discoveredModels }
              : {}),
            ...(cfg.discoveredConfigOptions && cfg.discoveredConfigOptions.length > 0
              ? { configOptions: cfg.discoveredConfigOptions }
              : {}),
            ...(cfg.defaultModel !== undefined ? { defaultModel: cfg.defaultModel } : {})
          }
        : undefined;
    const effectiveCommand = managed ? managed.command : cfg.command;
    const effectiveArgs = managed ? managed.args : cfg.args;
    const effectiveEnv = managed ? managed.env : cfg.env;
    const effectiveFallbacks = managed?.fallbackLaunchers
      ? managed.fallbackLaunchers
      : isDefaultCommand && preset?.fallbackLaunchers
        ? preset.fallbackLaunchers
        : undefined;
    return new AcpBridge({
      engineType: cfg.engineType,
      presetId: cfg.presetId,
      command: effectiveCommand,
      ...(managed?.commandPrefixArgs ? { commandPrefixArgs: managed.commandPrefixArgs } : {}),
      ...(managed?.preserveElectronRunAsNode ? { preserveElectronRunAsNode: true } : {}),
      args: effectiveArgs,
      ...(effectiveFallbacks ? { fallbackLaunchers: effectiveFallbacks } : {}),
      ...(isDefaultCommand && preset?.fallbackToCodexExec !== undefined
        ? { fallbackToCodexExec: preset.fallbackToCodexExec }
        : {}),
      ...(effectiveEnv !== undefined ? { env: effectiveEnv } : {}),
      ...(cfg.defaultModel !== undefined ? { model: cfg.defaultModel } : {}),
      ...(initialDiscoveredMetadata !== undefined ? { initialDiscoveredMetadata } : {}),
      ...(processPool !== undefined ? { processPool } : {})
    });
  };
}

export const defaultAcpBridgeFactory: DaemonAcpBridgeFactory = createDefaultAcpBridgeFactory();

export function toAcpBridgeMetadata(cfg: StoredAcpAgentConfig): BridgeRegistrationMetadata {
  return {
    binaryOrEndpoint: cfg.command,
    ...(cfg.defaultModel !== undefined ? { model: cfg.defaultModel } : {}),
    fallbackModelId: cfg.fallbackModelId ?? null,
    capabilities: { ...ACP_BRIDGE_CAPABILITIES }
  };
}

/**
 * Zero cold-start probing: ONLY instantiate and register bridges / Universal ACP agents
 * that were explicitly opted-in (`enabled: true`) in persisted settings.
 */
export function restorePersistedBridges(params: {
  runtimeSettings: RuntimeSettingsStore;
  sessionHost: AgentSessionHost;
  bridgeFactory: DaemonBridgeFactory;
  acpBridgeFactory: DaemonAcpBridgeFactory;
}): void {
  const persistedBridges = params.runtimeSettings.getBridgeConfigs();
  for (const engineType of ['bridge:codex', 'bridge:opencode'] as const) {
    const cfg = persistedBridges[engineType];
    if (cfg.enabled) {
      const instance = params.bridgeFactory(engineType, cfg);
      params.sessionHost.registerBridge(instance, toBridgeMetadata(engineType, cfg));
      params.sessionHost.setBridgeFallbackModelId(engineType, cfg.fallbackModelId ?? null);
    }
  }
  for (const acpCfg of params.runtimeSettings.listStoredAcpAgents()) {
    if (acpCfg.enabled) {
      const acpInstance = params.acpBridgeFactory(acpCfg);
      params.sessionHost.registerBridge(acpInstance, toAcpBridgeMetadata(acpCfg));
      params.sessionHost.setBridgeFallbackModelId(acpCfg.engineType, acpCfg.fallbackModelId ?? null);
      const knownAvailable =
        acpCfg.lastKnownStatus !== undefined ? acpCfg.lastKnownStatus === 'ready' : true;
      params.sessionHost.setBridgeKnownAvailability(acpCfg.engineType, knownAvailable);
    }
  }
}

export function createLegacyBridgeConfigurator(deps: {
  runtimeSettings: RuntimeSettingsStore;
  sessionHost: AgentSessionHost;
  bridgeFactory: DaemonBridgeFactory;
  onCapabilitiesChanged: () => void;
}): (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary> {
  return async (params: BridgeConfigureRpcParams): Promise<BridgeStatusSummary> => {
    if (params.engineType !== 'bridge:codex' && params.engineType !== 'bridge:opencode') {
      throw new OrchestratorValidationError(
        `bridge.configure only supports bridge:codex|bridge:opencode, got "${params.engineType}". Use acp.configureAgent for ACP agents.`
      );
    }
    const legacyEngine: StoredBridgeEngineType = params.engineType;
    const existing = deps.runtimeSettings.getBridgeConfig(legacyEngine);
    if (!params.enabled) {
      await deps.runtimeSettings.setBridgeConfig(legacyEngine, {
        ...existing,
        enabled: false
      });
      await deps.sessionHost.unregisterBridge(legacyEngine);
      return {
        engineType: legacyEngine,
        enabled: false,
        available: false
      };
    }

    const nextConfig: StoredBridgeConfigInput = {
      ...existing,
      enabled: true,
      ...(params.binaryPath !== undefined ? { binaryPath: params.binaryPath } : {}),
      ...(params.endpointUrl !== undefined ? { endpointUrl: params.endpointUrl } : {}),
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
      ...(params.fallbackModelId !== undefined ? { fallbackModelId: params.fallbackModelId } : {})
    };
    const saved = await deps.runtimeSettings.setBridgeConfig(legacyEngine, nextConfig);
    const bridgeInstance = deps.bridgeFactory(legacyEngine, saved);
    deps.sessionHost.registerBridge(bridgeInstance, toBridgeMetadata(legacyEngine, saved));
    deps.sessionHost.setBridgeFallbackModelId(legacyEngine, saved.fallbackModelId ?? null);
    const status = await deps.sessionHost.probeBridgeStatus(
      legacyEngine,
      params.probeNow !== false
    );
    deps.onCapabilitiesChanged();
    return status;
  };
}
