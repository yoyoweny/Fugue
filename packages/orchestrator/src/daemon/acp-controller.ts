import {
  ACP_BRIDGE_CAPABILITIES,
  diagnoseAcpAgentHealth,
  type AcpHealthDiagnostic
} from '@fugue/bridges';
import type {
  AcpAgentDescriptor,
  AcpConfigureAgentRpcParams,
  AcpListAgentsRpcParams,
  AcpProbeAgentsRpcParams,
  AcpProbeAgentsRpcResult,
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
  diagnoseHealth?: typeof diagnoseAcpAgentHealth;
  now?: () => number;
  onCapabilitiesChanged: () => void;
}): GatewayAcpController {
  const diagnoseHealth = deps.diagnoseHealth ?? diagnoseAcpAgentHealth;
  const cachedDiagnostics = new Map<string, AcpHealthDiagnostic>();

  const toAcpAgentDescriptor = async (
    cfg: StoredAcpAgentConfig,
    probeNow: boolean
  ): Promise<AcpAgentDescriptor> => {
    const status = await deps.sessionHost.probeBridgeStatus(cfg.engineType, probeNow);
    const effectiveEnabled = cfg.enabled || status.enabled;
    const fallbackModelId = status.fallbackModelId ?? cfg.fallbackModelId;
    const discovered = deps.sessionHost.getBridgeDiscoveredMetadata(cfg.engineType);
    const cachedDiag = cachedDiagnostics.get(cfg.engineType);
    const resolvedDetail = status.detail ?? cachedDiag?.detail;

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
      ...(resolvedDetail !== undefined ? { detail: resolvedDetail } : {}),
      capabilities: status.capabilities
        ? { ...status.capabilities }
        : { ...ACP_BRIDGE_CAPABILITIES }
    };
  };

  return {
    listAgents: async (params?: AcpListAgentsRpcParams): Promise<AcpAgentDescriptor[]> => {
      const stored = deps.runtimeSettings.listStoredAcpAgents();
      // Option A zero-unsolicited-probe: only actively probe enabled CLIs when explicitly requested
      // or when user previously authorized `autoProbeLocalAcpOnBoot: true`.
      const autoProbe = deps.runtimeSettings.getGeneralPreferences().autoProbeLocalAcpOnBoot === true;
      const shouldProbe =
        params?.probeNow === true || (params?.probeNow !== false && autoProbe);
      return Promise.all(
        stored.map((cfg) => toAcpAgentDescriptor(cfg, cfg.enabled && shouldProbe))
      );
    },
    probeAgents: async (params?: AcpProbeAgentsRpcParams): Promise<AcpProbeAgentsRpcResult> => {
      const filterSet =
        Array.isArray(params?.presetIds) && params.presetIds.length > 0
          ? new Set<string>(params.presetIds)
          : undefined;
      const enableReady = params?.enableReady !== false;
      const persistAutoProbe = params?.persistAutoProbe !== false;

      const stored = deps.runtimeSettings.listStoredAcpAgents();
      const descriptors: AcpAgentDescriptor[] = [];

      for (const cfg of stored) {
        if (filterSet && !filterSet.has(cfg.presetId) && !filterSet.has(cfg.id)) {
          descriptors.push(await toAcpAgentDescriptor(cfg, false));
          continue;
        }

        const diag = await diagnoseHealth(
          {
            presetId: cfg.presetId,
            displayName: cfg.displayName,
            command: cfg.command
          },
          { probe: true }
        );
        cachedDiagnostics.set(cfg.engineType, diag);

        if (diag.status === 'available' && (enableReady || cfg.enabled)) {
          let activeCfg = cfg;
          if (!cfg.enabled && enableReady) {
            activeCfg = await deps.runtimeSettings.upsertStoredAcpAgent({
              id: cfg.id,
              presetId: cfg.presetId,
              displayName: cfg.displayName,
              enabled: true,
              command: cfg.command,
              args: [...cfg.args],
              ...(cfg.env !== undefined ? { env: { ...cfg.env } } : {}),
              ...(cfg.defaultModel !== undefined ? { defaultModel: cfg.defaultModel } : {}),
              ...(cfg.fallbackModelId !== undefined ? { fallbackModelId: cfg.fallbackModelId } : {})
            });
          }
          const existingStatus = await deps.sessionHost.probeBridgeStatus(
            activeCfg.engineType,
            false
          );
          if (!existingStatus.enabled) {
            const bridgeInstance = deps.acpBridgeFactory(activeCfg);
            deps.sessionHost.registerBridge(bridgeInstance, toAcpBridgeMetadata(activeCfg));
            deps.sessionHost.setBridgeFallbackModelId(
              activeCfg.engineType,
              activeCfg.fallbackModelId ?? null
            );
          }
          const desc = await toAcpAgentDescriptor(activeCfg, true);
          descriptors.push({
            ...desc,
            available: desc.available || diag.status === 'available',
            ...(diag.detail ? { detail: diag.detail } : {})
          });
          continue;
        }

        const desc = await toAcpAgentDescriptor(cfg, cfg.enabled);
        descriptors.push({
          ...desc,
          available: diag.status === 'available' ? desc.available : false,
          detail: diag.detail
        });
      }

      if (persistAutoProbe) {
        await deps.runtimeSettings.updateGeneralPreferences({
          autoProbeLocalAcpOnBoot: true
        });
      }
      deps.onCapabilitiesChanged();
      return {
        agents: descriptors,
        probedAt: (deps.now ?? Date.now)()
      };
    },
    configureAgent: async (params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor> => {
      const saved = await deps.runtimeSettings.upsertStoredAcpAgent(params);
      cachedDiagnostics.delete(saved.engineType);
      if (!saved.enabled) {
        await deps.sessionHost.unregisterBridge(saved.engineType);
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
        cachedDiagnostics.delete(removed.engineType);
        await deps.sessionHost.unregisterBridge(removed.engineType);
      }
      deps.onCapabilitiesChanged();
      return {
        ok: removed.removed,
        id: removed.id
      };
    }
  };
}
