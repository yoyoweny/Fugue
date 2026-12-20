import { ACP_BRIDGE_CAPABILITIES } from '@fugue/bridges';
import type {
  AcpAgentDescriptor,
  AcpConfigureAgentRpcParams,
  AcpRemoveCustomAgentRpcResult
} from '@fugue/protocol';
import type { GatewayAcpController } from '../gateway.js';
import type { RuntimeSettingsStore, StoredAcpAgentConfig } from '../runtime-config.js';
import type { AgentSessionHost } from '../session-host.js';
import { toAcpBridgeMetadata } from './bridge-configurator.js';
import type { DaemonAcpBridgeFactory } from './types.js';

export function createDaemonAcpController(deps: {
  runtimeSettings: RuntimeSettingsStore;
  sessionHost: AgentSessionHost;
  acpBridgeFactory: DaemonAcpBridgeFactory;
  onCapabilitiesChanged: () => void;
}): GatewayAcpController {
  const toAcpAgentDescriptor = async (
    cfg: StoredAcpAgentConfig,
    probeNow: boolean
  ): Promise<AcpAgentDescriptor> => {
    const status = await deps.sessionHost.probeBridgeStatus(cfg.engineType, probeNow);
    const effectiveEnabled = cfg.enabled || status.enabled;
    const fallbackModelId = status.fallbackModelId ?? cfg.fallbackModelId;
    const discovered = deps.sessionHost.getBridgeDiscoveredMetadata(cfg.engineType);
    return {
      engineType: cfg.engineType,
      presetId: cfg.presetId,
      id: cfg.id,
      displayName: cfg.displayName,
      ...(cfg.description !== undefined ? { description: cfg.description } : {}),
      enabled: effectiveEnabled,
      available: effectiveEnabled ? status.available : false,
      command: cfg.command,
      args: [...cfg.args],
      ...(cfg.env !== undefined ? { env: { ...cfg.env } } : {}),
      ...(cfg.defaultModel !== undefined ? { defaultModel: cfg.defaultModel } : {}),
      ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
      ...(discovered?.models && discovered.models.length > 0
        ? { discoveredModels: discovered.models }
        : {}),
      ...(discovered?.configOptions && discovered.configOptions.length > 0
        ? { discoveredConfigOptions: discovered.configOptions }
        : {}),
      ...(status.quotaExhausted !== undefined ? { quotaExhausted: status.quotaExhausted } : {}),
      ...(status.detail !== undefined ? { detail: status.detail } : {}),
      capabilities: status.capabilities
        ? { ...status.capabilities }
        : { ...ACP_BRIDGE_CAPABILITIES }
    };
  };

  return {
    listAgents: async (): Promise<AcpAgentDescriptor[]> => {
      const stored = deps.runtimeSettings.listStoredAcpAgents();
      return Promise.all(stored.map((cfg) => toAcpAgentDescriptor(cfg, true)));
    },
    configureAgent: async (params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor> => {
      const saved = await deps.runtimeSettings.upsertStoredAcpAgent(params);
      if (!saved.enabled) {
        await deps.sessionHost.evictBridgeEngine(saved.engineType);
        deps.sessionHost.unregisterBridge(saved.engineType);
        deps.sessionHost.setBridgeFallbackModelId(saved.engineType, null);
        const descriptor = await toAcpAgentDescriptor(saved, false);
        deps.onCapabilitiesChanged();
        return descriptor;
      }

      await deps.sessionHost.evictBridgeEngine(saved.engineType);
      const bridgeInstance = deps.acpBridgeFactory(saved);
      deps.sessionHost.registerBridge(bridgeInstance, toAcpBridgeMetadata(saved));
      deps.sessionHost.setBridgeFallbackModelId(saved.engineType, saved.fallbackModelId ?? null);
      const descriptor = await toAcpAgentDescriptor(saved, params.probeNow !== false);
      deps.onCapabilitiesChanged();
      return descriptor;
    },
    removeCustomAgent: async (id: string): Promise<AcpRemoveCustomAgentRpcResult> => {
      const removed = await deps.runtimeSettings.removeCustomAcpAgent(id);
      if (removed.engineType) {
        await deps.sessionHost.evictBridgeEngine(removed.engineType);
        deps.sessionHost.unregisterBridge(removed.engineType);
        deps.sessionHost.setBridgeFallbackModelId(removed.engineType, null);
      }
      deps.onCapabilitiesChanged();
      return {
        ok: removed.removed,
        id: removed.id
      };
    }
  };
}
