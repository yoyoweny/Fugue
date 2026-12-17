import type { BridgeConfigureRpcParams, BridgeStatusSummary } from '@fugue/protocol';
import type { fetchProviderModels, ModelRegistry } from '@fugue/providers';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import { registerBridgeAcpMcpRpcMethods } from './bridge-acp-mcp-rpc.js';
import { registerModelQueryRpcMethods } from './model-rpc.js';
import { registerModelUpdateRpcMethod } from './model-update-rpc.js';
import { registerProviderCredentialsRpcMethods } from './provider-credentials-rpc.js';
import { registerProviderFetchRpcMethod } from './provider-fetch-rpc.js';
import type {
  GatewayAcpController,
  GatewayMcpController,
  GatewaySessionController,
  RpcMethodHandler
} from './types.js';

export interface ProviderBridgeRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  sessionHost?: GatewaySessionController;
  providerVault?: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  modelRegistry?: ModelRegistry;
  fetchProviderModelsImpl: typeof fetchProviderModels;
  configureBridgeFn?: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  acpController?: GatewayAcpController;
  mcpController?: GatewayMcpController;
}

export function registerProviderAndBridgeRpcMethods(
  ctx: ProviderBridgeRpcRegistrationContext
): void {
  registerBridgeAcpMcpRpcMethods(ctx);
  registerProviderFetchRpcMethod(ctx);
  registerProviderCredentialsRpcMethods(ctx);
  registerModelQueryRpcMethods(ctx);
  registerModelUpdateRpcMethod(ctx);
}
