import type { AcpDiagnosticTarget, DiagnoseAcpHealthOptions } from '@fugue/bridges';
import type {
  AcpAgentDescriptor,
  AcpAgentInstallProgress,
  AcpConfigureAgentRpcParams
} from '@fugue/protocol';
import {
  detectAgentInstallState,
  getBuiltinManifestEntry,
  normalizeRegistryMirror,
  type ManagedAcpLifecycleCallbacks,
  type ManagedAcpLifecycleService
} from '../acp-manager/index.js';
import type { GatewayAcpController } from '../gateway.js';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { RuntimeSettingsStore, StoredAcpAgentConfig } from '../runtime-config.js';
import type { AgentSessionHost } from '../session-host.js';
import { mergeProcessEnv } from './acp-metadata-discovery.js';

export async function enrichAcpDescriptor(
  desc: AcpAgentDescriptor,
  runtimeSettings: RuntimeSettingsStore,
  lifecycleService?: ManagedAcpLifecycleService
): Promise<AcpAgentDescriptor> {
  if (lifecycleService) {
    return lifecycleService.enrichDescriptorAsync(desc);
  }
  const manifestEntry = getBuiltinManifestEntry(desc.id);
  const detected = detectAgentInstallState({
    id: desc.id,
    command: desc.command,
    ...(manifestEntry ? { manifestEntry } : {})
  });
  const mirror = normalizeRegistryMirror(
    runtimeSettings.getGeneralPreferences().acpRegistryMirror
  );
  return {
    ...desc,
    installState: detected.installState,
    installable: detected.installable,
    ...(detected.installedVersion !== undefined
      ? { installedVersion: detected.installedVersion }
      : {}),
    updateAvailable: false,
    ...(detected.resolvedBinaryPath !== undefined
      ? { resolvedBinaryPath: detected.resolvedBinaryPath }
      : {}),
    ...(detected.externalBinaryPath !== undefined
      ? { externalBinaryPath: detected.externalBinaryPath }
      : {}),
    removableConfigPaths: detected.removableConfigPaths,
    registryMirror: mirror
  };
}

export function buildAcpDiagnoseInput(
  cfg: StoredAcpAgentConfig,
  lifecycleService?: ManagedAcpLifecycleService
): { target: AcpDiagnosticTarget; options: DiagnoseAcpHealthOptions } {
  const managed = lifecycleService?.resolveManagedLaunch(cfg);
  if (managed) {
    return {
      target: {
        presetId: cfg.presetId,
        displayName: cfg.displayName,
        command: managed.probeCommand,
        ...(managed.probeVersionArgs ? { versionArgs: managed.probeVersionArgs } : {})
      },
      options: {
        probe: true,
        env: mergeProcessEnv(managed.env),
        ...(managed.preserveElectronRunAsNode ? { preserveElectronRunAsNode: true } : {})
      }
    };
  }
  return {
    target: {
      presetId: cfg.presetId,
      displayName: cfg.displayName,
      command: cfg.command
    },
    options: {
      probe: true,
      ...(cfg.env ? { env: mergeProcessEnv(cfg.env) } : {})
    }
  };
}

export function createAcpLifecycleMethods(deps: {
  lifecycleService?: ManagedAcpLifecycleService;
  runtimeSettings: RuntimeSettingsStore;
  sessionHost: AgentSessionHost;
  clearDiagnosticCache: (engineType: StoredAcpAgentConfig['engineType']) => void;
  getDescriptor: (id: string) => Promise<AcpAgentDescriptor>;
  listDescriptors: () => Promise<AcpAgentDescriptor[]>;
  configureAgent: (params: AcpConfigureAgentRpcParams) => Promise<AcpAgentDescriptor>;
  deleteEngineHandles?: (engineType: StoredAcpAgentConfig['engineType']) => void;
  onLifecycleProgress?: (progress: AcpAgentInstallProgress) => void;
  onCapabilitiesChanged: () => void;
}): Pick<
  GatewayAcpController,
  | 'installAgent'
  | 'updateAgent'
  | 'uninstallAgent'
  | 'cancelAgentTask'
  | 'checkAgentUpdates'
  | 'setRegistryMirror'
> {
  const requireService = (): ManagedAcpLifecycleService => {
    if (!deps.lifecycleService) {
      throw new OrchestratorValidationError(
        'Managed ACP agent lifecycle service is not enabled on this daemon instance.'
      );
    }
    return deps.lifecycleService;
  };

  const callbacks: ManagedAcpLifecycleCallbacks = {
    getDescriptor: deps.getDescriptor,
    listDescriptors: deps.listDescriptors,
    evictRunning: async (cfg) => {
      deps.clearDiagnosticCache(cfg.engineType);
      await deps.sessionHost.evictBridgeEngine(cfg.engineType);
    },
    unregisterBridge: async (cfg) => {
      deps.clearDiagnosticCache(cfg.engineType);
      await deps.sessionHost.unregisterBridge(cfg.engineType);
    },
    onInstallCompleteEnable: async (id, enableOnComplete) => {
      const latest = deps.runtimeSettings.getStoredAcpAgent(id);
      if (latest) deps.clearDiagnosticCache(latest.engineType);
      if (!enableOnComplete) {
        return deps.getDescriptor(id);
      }
      return deps.configureAgent({ id, enabled: true, probeNow: true });
    },
    onUpdateCompleteRefresh: async (id, wasEnabled) => {
      const latest = deps.runtimeSettings.getStoredAcpAgent(id);
      if (latest) deps.clearDiagnosticCache(latest.engineType);
      if (!wasEnabled) {
        return deps.getDescriptor(id);
      }
      return deps.configureAgent({ id, enabled: true, probeNow: true });
    },
    ...(deps.deleteEngineHandles ? { deleteEngineHandles: deps.deleteEngineHandles } : {}),
    ...(deps.onLifecycleProgress ? { onProgress: deps.onLifecycleProgress } : {}),
    onCapabilitiesChanged: deps.onCapabilitiesChanged
  };

  return {
    installAgent: (params) => requireService().installAgent(params, callbacks),
    updateAgent: (params) => requireService().updateAgent(params, callbacks),
    uninstallAgent: (params) => requireService().uninstallAgent(params, callbacks),
    cancelAgentTask: async ({ id }) => requireService().cancelAgentTask(id),
    checkAgentUpdates: (params) => requireService().checkAgentUpdates(params, callbacks),
    setRegistryMirror: async ({ mirror }) => ({
      mirror: await requireService().setRegistryMirror(mirror)
    })
  };
}
