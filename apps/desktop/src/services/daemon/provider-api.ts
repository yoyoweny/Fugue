import type {
  AcpCancelAgentTaskRpcParams,
  AcpCancelAgentTaskRpcResult,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpConfigureAgentRpcParams,
  AcpConfigureAgentRpcResult,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpListAgentsRpcParams,
  AcpListAgentsRpcResult,
  AcpProbeAgentsRpcParams,
  AcpProbeAgentsRpcResult,
  AcpRemoveCustomAgentRpcParams,
  AcpRemoveCustomAgentRpcResult,
  AcpSetRegistryMirrorRpcParams,
  AcpSetRegistryMirrorRpcResult,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult,
  BridgeConfigureRpcParams,
  BridgeListStatusRpcResult,
  BridgeStatusSummary,
  McpListServersRpcResult,
  McpRemoveServerRpcParams,
  McpRemoveServerRpcResult,
  McpTestServerRpcParams,
  McpTestServerRpcResult,
  McpUpsertServerRpcParams,
  McpUpsertServerRpcResult,
  ModelListConfiguredRpcResult,
  ModelListProfilesRpcResult,
  ModelProfile,
  ModelRemoveConfigRpcParams,
  ModelRemoveConfigRpcResult,
  ModelUpdateConfigRpcParams,
  ModelUpdateSweetSpotRpcParams,
  ProviderClearCredentialRpcParams,
  ProviderCredentialStatus,
  ProviderFetchModelsRpcParams,
  ProviderFetchModelsRpcResult,
  ProviderListCredentialsRpcResult,
  ProviderModelConfigItem,
  ProviderSetCredentialRpcParams
} from '@fugue/protocol';
import type { DaemonRpcCaller } from './types';

export function createProviderApi(call: DaemonRpcCaller) {
  return {
    listProviderCredentials(signal?: AbortSignal): Promise<ProviderListCredentialsRpcResult> {
      return call('provider.listCredentials', undefined, signal);
    },

    setProviderCredential(
      params: ProviderSetCredentialRpcParams,
      signal?: AbortSignal
    ): Promise<ProviderCredentialStatus> {
      return call('provider.setCredential', params, signal);
    },

    clearProviderCredential(
      params: ProviderClearCredentialRpcParams,
      signal?: AbortSignal
    ): Promise<{ ok: boolean }> {
      return call('provider.clearCredential', params, signal);
    },

    async fetchProviderModels(
      params: ProviderFetchModelsRpcParams,
      signal?: AbortSignal
    ): Promise<ProviderFetchModelsRpcResult> {
      return call('provider.fetchModels', params, signal);
    },

    listBridgeStatus(signal?: AbortSignal): Promise<BridgeListStatusRpcResult> {
      return call('bridge.listStatus', undefined, signal);
    },

    async configureBridge(
      params: BridgeConfigureRpcParams,
      signal?: AbortSignal
    ): Promise<BridgeStatusSummary> {
      return call('bridge.configure', params, signal);
    },

    listModelProfiles(signal?: AbortSignal): Promise<ModelListProfilesRpcResult> {
      return call('model.listProfiles', undefined, signal);
    },

    async listConfiguredModels(signal?: AbortSignal): Promise<ModelListConfiguredRpcResult> {
      return call('model.listConfigured', undefined, signal);
    },

    async updateModelConfig(
      params: ModelUpdateConfigRpcParams,
      signal?: AbortSignal
    ): Promise<ProviderModelConfigItem> {
      return call('model.updateConfig', params, signal);
    },

    async removeModelConfig(
      params: ModelRemoveConfigRpcParams,
      signal?: AbortSignal
    ): Promise<ModelRemoveConfigRpcResult> {
      return call('model.removeConfig', params, signal);
    },

    updateModelSweetSpot(
      params: ModelUpdateSweetSpotRpcParams,
      signal?: AbortSignal
    ): Promise<ModelProfile> {
      return call('model.updateSweetSpot', params, signal);
    },

    listMcpServers(signal?: AbortSignal): Promise<McpListServersRpcResult> {
      return call('mcp.listServers', undefined, signal);
    },

    upsertMcpServer(
      params: McpUpsertServerRpcParams,
      signal?: AbortSignal
    ): Promise<McpUpsertServerRpcResult> {
      return call('mcp.upsertServer', params, signal);
    },

    removeMcpServer(
      params: McpRemoveServerRpcParams,
      signal?: AbortSignal
    ): Promise<McpRemoveServerRpcResult> {
      return call('mcp.removeServer', params, signal);
    },

    testMcpServer(
      params: McpTestServerRpcParams,
      signal?: AbortSignal
    ): Promise<McpTestServerRpcResult> {
      return call('mcp.testServer', params, signal);
    },

    listAcpAgents(
      params?: AcpListAgentsRpcParams | AbortSignal,
      signal?: AbortSignal
    ): Promise<AcpListAgentsRpcResult> {
      const isAbort =
        typeof AbortSignal !== 'undefined' && params instanceof AbortSignal;
      const rpcParams = isAbort ? undefined : (params as AcpListAgentsRpcParams | undefined);
      const effectiveSignal = isAbort ? (params as AbortSignal) : signal;
      return call('acp.listAgents', rpcParams, effectiveSignal);
    },

    probeAcpAgents(
      params?: AcpProbeAgentsRpcParams,
      signal?: AbortSignal
    ): Promise<AcpProbeAgentsRpcResult> {
      return call('acp.probeAgents', params, signal, 45_000);
    },

    configureAcpAgent(
      params: AcpConfigureAgentRpcParams,
      signal?: AbortSignal
    ): Promise<AcpConfigureAgentRpcResult> {
      return call('acp.configureAgent', params, signal, 45_000);
    },

    removeCustomAcpAgent(
      params: AcpRemoveCustomAgentRpcParams,
      signal?: AbortSignal
    ): Promise<AcpRemoveCustomAgentRpcResult> {
      return call('acp.removeCustomAgent', params, signal);
    },

    installAcpAgent(
      params: AcpInstallAgentRpcParams,
      signal?: AbortSignal
    ): Promise<AcpInstallAgentRpcResult> {
      return call('acp.installAgent', params, signal, 900_000);
    },

    updateAcpAgent(
      params: AcpUpdateAgentRpcParams,
      signal?: AbortSignal
    ): Promise<AcpUpdateAgentRpcResult> {
      return call('acp.updateAgent', params, signal, 900_000);
    },

    uninstallAcpAgent(
      params: AcpUninstallAgentRpcParams,
      signal?: AbortSignal
    ): Promise<AcpUninstallAgentRpcResult> {
      return call('acp.uninstallAgent', params, signal, 60_000);
    },

    cancelAcpAgentTask(
      params: AcpCancelAgentTaskRpcParams,
      signal?: AbortSignal
    ): Promise<AcpCancelAgentTaskRpcResult> {
      return call('acp.cancelAgentTask', params, signal);
    },

    checkAcpAgentUpdates(
      params?: AcpCheckAgentUpdatesRpcParams,
      signal?: AbortSignal
    ): Promise<AcpCheckAgentUpdatesRpcResult> {
      return call('acp.checkAgentUpdates', params, signal, 20_000);
    },

    setAcpRegistryMirror(
      params: AcpSetRegistryMirrorRpcParams,
      signal?: AbortSignal
    ): Promise<AcpSetRegistryMirrorRpcResult> {
      return call('acp.setRegistryMirror', params, signal);
    }
  };
}

export type DaemonProviderApi = ReturnType<typeof createProviderApi>;
