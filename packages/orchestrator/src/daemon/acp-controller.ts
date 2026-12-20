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

function mergeProcessEnv(overrides?: Record<string, string>): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env };
  if (!overrides) return merged;
  for (const [k, v] of Object.entries(overrides)) {
    if (k.toLowerCase() === 'path') {
      for (const existingKey of Object.keys(merged)) {
        if (existingKey.toLowerCase() === 'path' && existingKey !== k) {
          delete merged[existingKey];
        }
      }
    }
    merged[k] = v;
  }
  return merged;
}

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
    const statusDetail = status.detail?.trim() || undefined;
    const diagDetail = cachedDiag?.detail?.trim() || undefined;
    const cfgDetail = cfg.lastKnownDetail?.trim() || undefined;
    const resolvedDetail = status.quotaExhausted
      ? (statusDetail ?? diagDetail ?? cfgDetail)
      : (diagDetail ?? (!probeNow ? cfgDetail : undefined) ?? statusDetail ?? cfgDetail);
    const knownBlocked = probeNow
      ? cachedDiag !== undefined && cachedDiag.status !== 'available'
      : cachedDiag !== undefined
        ? cachedDiag.status !== 'available'
        : cfg.lastKnownStatus !== undefined && cfg.lastKnownStatus !== 'ready';
    const effectiveAvailable = effectiveEnabled
      ? probeNow
        ? status.available && !knownBlocked
        : !knownBlocked && status.available
      : false;

    return {
      engineType: cfg.engineType,
      presetId: cfg.presetId,
      id: cfg.id,
      displayName: cfg.displayName,
      ...(cfg.description !== undefined ? { description: cfg.description } : {}),
      enabled: effectiveEnabled,
      available: effectiveAvailable,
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

  const withProbeState = (
    cfg: StoredAcpAgentConfig,
    status: StoredAcpAgentConfig['lastKnownStatus'],
    detail?: string
  ): StoredAcpAgentConfig => {
    const { lastKnownDetail: _staleDetail, ...rest } = cfg;
    const cleanDetail = detail?.trim() || undefined;
    return {
      ...rest,
      ...(status !== undefined ? { lastKnownStatus: status } : {}),
      ...(cleanDetail !== undefined ? { lastKnownDetail: cleanDetail } : {})
    };
  };

  const diagnoseAndPersist = async (cfg: StoredAcpAgentConfig): Promise<AcpAgentDescriptor> => {
    const diag = await diagnoseHealth(
      { presetId: cfg.presetId, displayName: cfg.displayName, command: cfg.command },
      { probe: true, ...(cfg.env ? { env: mergeProcessEnv(cfg.env) } : {}) }
    );
    cachedDiagnostics.set(cfg.engineType, diag);
    const persistedStatus = diag.status === 'available' ? 'ready' : diag.status;
    const isReady = diag.status === 'available';
    const cleanDetail = diag.detail?.trim() || undefined;
    await deps.runtimeSettings.recordStoredAcpAgentProbe(cfg.id, persistedStatus, cleanDetail);
    deps.sessionHost.setBridgeKnownAvailability(cfg.engineType, isReady);
    const descriptor = await toAcpAgentDescriptor(
      withProbeState(cfg, persistedStatus, cleanDetail),
      false
    );
    return {
      ...descriptor,
      available: isReady,
      ...(cleanDetail ? { detail: cleanDetail } : {})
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
        stored.map(async (cfg) => {
          if (!cfg.enabled || !shouldProbe) {
            return toAcpAgentDescriptor(cfg, false);
          }
          cachedDiagnostics.delete(cfg.engineType);
          const needsFullDiagnose =
            deps.diagnoseHealth !== undefined ||
            cfg.lastKnownStatus === 'auth_required' ||
            cfg.lastKnownStatus === 'missing_binary' ||
            cfg.lastKnownStatus === 'error';
          if (needsFullDiagnose) {
            return diagnoseAndPersist(cfg);
          }
          return toAcpAgentDescriptor(cfg, true);
        })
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
          {
            probe: true,
            ...(cfg.env ? { env: mergeProcessEnv(cfg.env) } : {})
          }
        );
        cachedDiagnostics.set(cfg.engineType, diag);
        const persistedStatus = diag.status === 'available' ? 'ready' : diag.status;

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
          await deps.runtimeSettings.recordStoredAcpAgentProbe(
            activeCfg.id,
            'ready',
            diag.detail
          );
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
          deps.sessionHost.setBridgeKnownAvailability(activeCfg.engineType, true);
          const cleanDiagDetail = diag.detail?.trim() || undefined;
          const desc = await toAcpAgentDescriptor(
            withProbeState(activeCfg, 'ready', cleanDiagDetail),
            false
          );
          descriptors.push({
            ...desc,
            available: true,
            ...(cleanDiagDetail ? { detail: cleanDiagDetail } : {})
          });
          continue;
        }

        await deps.runtimeSettings.recordStoredAcpAgentProbe(cfg.id, persistedStatus, diag.detail);
        deps.sessionHost.setBridgeKnownAvailability(cfg.engineType, false);
        const desc = await toAcpAgentDescriptor(
          withProbeState(cfg, persistedStatus, diag.detail),
          false
        );
        descriptors.push({
          ...desc,
          available: false,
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
      if (params.probeNow !== false) {
        const liveBridge = await deps.sessionHost.probeBridgeStatus(saved.engineType, true);
        const shouldDiagnose =
          deps.diagnoseHealth !== undefined ||
          !liveBridge.available ||
          saved.lastKnownStatus === 'auth_required';
        if (shouldDiagnose) {
          const descriptor = await diagnoseAndPersist(saved);
          deps.onCapabilitiesChanged();
          return descriptor;
        }
        await deps.runtimeSettings.recordStoredAcpAgentProbe(saved.id, 'ready', liveBridge.detail);
        deps.sessionHost.setBridgeKnownAvailability(saved.engineType, true);
        const descriptor = await toAcpAgentDescriptor(
          withProbeState(saved, 'ready', liveBridge.detail),
          false
        );
        deps.onCapabilitiesChanged();
        return descriptor;
      }
      const descriptor = await toAcpAgentDescriptor(saved, false);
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
