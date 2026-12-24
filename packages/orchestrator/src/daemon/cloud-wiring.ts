import type { CloudDeviceEngineCapability, EventEnvelope } from '@fugue/protocol';
import type { ModelRegistry } from '@fugue/providers';
import { CloudConnector } from '../cloud-connector.js';
import type { CloudKnowledgeClearanceReader } from '../cloud/types.js';
import type {
  GatewayAcpController,
  GatewayKnowledgeEmbeddingController,
  LocalDaemonGateway
} from '../gateway.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { AgentSessionHost } from '../session-host.js';
import type { SkillsManager } from '../skills-manager.js';
import { registerSyncedModelConfigInRegistry } from './model-restorer.js';
import type { DaemonEnv, StartLocalDaemonOverrides } from './types.js';

export function createDaemonCloudConnector(params: {
  dataDir: string;
  appVersion: string;
  safeDaemonEnv: DaemonEnv;
  overrides: StartLocalDaemonOverrides;
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings: RuntimeSettingsStore;
  skillsManager: SkillsManager;
  modelRegistry: ModelRegistry;
  resourceGovernor: AdaptiveResourceGovernor;
  acpController: GatewayAcpController;
  sessionHost: AgentSessionHost;
  knowledge?: CloudKnowledgeClearanceReader;
  kbEmbeddingController?: GatewayKnowledgeEmbeddingController;
  getGateway: () => LocalDaemonGateway | undefined;
}): CloudConnector {
  const defaultCloudUrl =
    params.overrides.cloudServerUrl?.trim() ||
    params.safeDaemonEnv.FUGUE_CLOUD_SERVER_URL?.trim() ||
    params.safeDaemonEnv.FUGUE_CLOUD_URL?.trim();

  return new CloudConnector({
    dataDir: params.dataDir,
    orchestrator: params.orchestrator,
    providerVault: params.providerVault,
    runtimeSettings: params.runtimeSettings,
    skillsManager: params.skillsManager,
    anchors: params.sessionHost.anchors,
    ...(params.knowledge !== undefined ? { knowledge: params.knowledge } : {}),
    appVersion: params.appVersion,
    ...(defaultCloudUrl ? { defaultServerUrl: defaultCloudUrl } : {}),
    getActiveRunCount: () => params.resourceGovernor.getStatus().activeRuns,
    isAgentRunActive: (agentId: string) => params.sessionHost.isAgentRunning(agentId),
    getDeviceEngines: async (): Promise<CloudDeviceEngineCapability[]> => {
      const capabilities: CloudDeviceEngineCapability[] = [];
      const acpAgents = await params.acpController.listAgents({ probeNow: false });
      for (const acp of acpAgents) {
        if (acp.enabled) {
          capabilities.push({
            engineType: acp.engineType,
            displayName: acp.displayName,
            ...(acp.defaultModel !== undefined ? { modelId: acp.defaultModel } : {}),
            available: acp.available && !acp.quotaExhausted
          });
        }
      }
      const configuredModels = params.runtimeSettings
        .listConfiguredModels()
        .filter((m) => m.enabled);
      for (const item of configuredModels) {
        const profile = params.modelRegistry.getScoped({
          modelId: item.modelId,
          providerId: item.providerId,
          provider: item.provider,
          dialect: item.dialect,
          baseUrl: item.baseUrl
        });
        const hasAuth =
          Boolean(params.overrides.provider) ||
          (profile ? Boolean(params.providerVault.resolveAuthForModel(profile)) : false);
        capabilities.push({
          engineType: 'native',
          displayName: item.displayName,
          modelId: item.modelId,
          available: hasAuth
        });
      }
      if (configuredModels.length === 0 && params.overrides.provider) {
        capabilities.push({
          engineType: 'native',
          displayName: 'Fugue Native',
          available: true
        });
      }
      return capabilities;
    },
    onRemoteRelayEvent: (sourceDeviceId: string, envelope: EventEnvelope) => {
      params.overrides.onRemoteRelayEvent?.(sourceDeviceId, envelope);
      params.getGateway()?.broadcastExternalRelayEvent(envelope);
    },
    onStandaloneSessionSynced: (agentId: string, _messages, newlySyncedRemoteMessages) => {
      params.sessionHost.reloadAgentMessagesFromStore(agentId, newlySyncedRemoteMessages);
    },
    onStandaloneAgentDeleted: async (agentId: string) => {
      await params.sessionHost.cleanupAgentSession(agentId);
    },
    onStandaloneAgentConfigSynced: async ({ agentId, prevModelId, nextModelId, reasoningEffort }) => {
      if (prevModelId !== nextModelId) {
        await params.sessionHost.clearAgentModelProfile(agentId);
        await params.sessionHost.onAgentModelChanged(agentId, prevModelId, nextModelId);
      }
      params.sessionHost.setAgentReasoningEffort(
        agentId,
        reasoningEffort === 'default' ? undefined : reasoningEffort
      );
    },
    onModelConfigSynced: async (item, deleted) => {
      if (deleted) {
        const cleanBaseUrl = typeof item.baseUrl === 'string' ? item.baseUrl.trim() : '';
        const hasScope =
          item.providerId !== undefined ||
          item.provider !== undefined ||
          item.dialect !== undefined ||
          cleanBaseUrl.length > 0;
        const scopeObj = hasScope
          ? {
              modelId: item.modelId,
              ...(item.providerId !== undefined ? { providerId: item.providerId } : {}),
              ...(item.provider !== undefined ? { provider: item.provider } : {}),
              ...(item.dialect !== undefined ? { dialect: item.dialect } : {}),
              ...(cleanBaseUrl.length > 0 ? { baseUrl: cleanBaseUrl } : {})
            }
          : undefined;
        params.modelRegistry.remove(item.modelId, scopeObj);
        await params.sessionHost.invalidateModelClearance(item.modelId);
        return;
      }
      registerSyncedModelConfigInRegistry(params.modelRegistry, item);
      await params.sessionHost.invalidateModelClearance(item.modelId);
    },
    onProviderCredentialSynced: () => {
      params.kbEmbeddingController?.refresh?.();
    },
    ...(params.overrides.cloudFetchImpl !== undefined
      ? { fetchImpl: params.overrides.cloudFetchImpl }
      : {}),
    ...(params.overrides.cloudWebSocketFactory !== undefined
      ? { webSocketFactory: params.overrides.cloudWebSocketFactory }
      : {}),
    ...(params.overrides.now !== undefined ? { now: params.overrides.now } : {})
  });
}
