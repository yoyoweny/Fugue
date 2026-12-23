import type {
  AcpConfigureAgentRpcParams,
  AcpConfigureAgentRpcResult,
  AcpListAgentsRpcParams,
  AcpListAgentsRpcResult,
  AcpPresetId,
  AcpProbeAgentsRpcParams,
  AcpProbeAgentsRpcResult,
  AcpRemoveCustomAgentRpcResult,
  BridgeConfigureRpcParams,
  BridgeListStatusRpcResult,
  BridgeStatusSummary,
  McpListServersRpcResult,
  McpRemoveServerRpcResult,
  McpServerConfigItem,
  McpServerTransport,
  McpTestServerRpcResult,
  McpUpsertServerRpcParams,
  McpUpsertServerRpcResult
} from '@fugue/protocol';
import { OrchestratorNotFoundError, OrchestratorValidationError } from '../orchestrator.js';
import {
  isRecord,
  readRpcOptionalBoolean,
  readRpcOptionalReasoningEffort,
  readRpcOptionalString,
  readRpcOptionalStringArray,
  readRpcOptionalStringRecord,
  readRpcRequiredString,
  VALID_BRIDGED_ENGINES,
  VALID_MCP_TRANSPORTS
} from '../rpc/rpc-utils.js';
import {
  sanitizeMcpServerConfigInput,
  type RuntimeSettingsStore,
  type StoredBridgeEngineType
} from '../runtime-config.js';
import { registerAcpLifecycleRpcMethods } from './acp-lifecycle-rpc.js';
import type {
  GatewayAcpController,
  GatewayMcpController,
  GatewaySessionController,
  RpcMethodHandler
} from './types.js';

const VALID_ACP_PRESETS = new Set<AcpPresetId | 'custom'>([
  'claude-code',
  'codex',
  'gemini',
  'dsh',
  'opencode',
  'custom'
]);

function parseRpcMcpUpsertParams(params: Record<string, unknown>): McpUpsertServerRpcParams {
  const id = readRpcOptionalString(params, 'id');
  const name = readRpcRequiredString(params, 'name');
  const rawTransport = readRpcRequiredString(params, 'transport');
  if (!VALID_MCP_TRANSPORTS.has(rawTransport as McpServerTransport)) {
    throw new OrchestratorValidationError(
      `RPC parameter "transport" must be stdio|http, got "${rawTransport}".`
    );
  }
  let enabled: boolean | undefined;
  if (params.enabled !== undefined && params.enabled !== null) {
    if (typeof params.enabled !== 'boolean') {
      throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
    }
    enabled = params.enabled;
  }
  const command = readRpcOptionalString(params, 'command');
  const args = readRpcOptionalStringArray(params, 'args');
  const url = readRpcOptionalString(params, 'url');
  const headers = readRpcOptionalStringRecord(params, 'headers');

  return {
    ...(id !== undefined ? { id } : {}),
    name,
    transport: rawTransport as McpServerTransport,
    ...(enabled !== undefined ? { enabled } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(headers !== undefined ? { headers } : {})
  };
}

export interface BridgeAcpMcpRpcContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  sessionHost?: GatewaySessionController;
  configureBridgeFn?: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  acpController?: GatewayAcpController;
  mcpController?: GatewayMcpController;
  runtimeSettings?: RuntimeSettingsStore;
}

export function registerBridgeAcpMcpRpcMethods(ctx: BridgeAcpMcpRpcContext): void {
  const { registerMethod, sessionHost, configureBridgeFn, acpController, mcpController, runtimeSettings } =
    ctx;

  if (sessionHost?.listBridgeStatuses) {
    const listStatuses = sessionHost.listBridgeStatuses.bind(sessionHost);
    registerMethod('bridge.listStatus', async (): Promise<BridgeListStatusRpcResult> => ({
      bridges: await listStatuses()
    }));
  }

  if (configureBridgeFn) {
    registerMethod('bridge.configure', async (params): Promise<BridgeStatusSummary> => {
      const rawEngine = readRpcRequiredString(params, 'engineType');
      if (!VALID_BRIDGED_ENGINES.has(rawEngine as StoredBridgeEngineType)) {
        throw new OrchestratorValidationError(
          `RPC parameter "engineType" must be bridge:codex|bridge:opencode, got "${rawEngine}".`
        );
      }
      if (typeof params.enabled !== 'boolean') {
        throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
      }
      const binaryPath = readRpcOptionalString(params, 'binaryPath');
      const endpointUrl = readRpcOptionalString(params, 'endpointUrl');
      let model: string | null | undefined;
      if (params.model !== undefined) {
        if (params.model === null) {
          model = null;
        } else if (typeof params.model === 'string') {
          const trimmed = params.model.trim();
          model = trimmed.length > 0 ? trimmed : null;
        } else {
          throw new OrchestratorValidationError('RPC parameter "model" must be a string or null.');
        }
      }
      const reasoningEffort = readRpcOptionalReasoningEffort(params);
      let fallbackModelId: string | null | undefined;
      if (params.fallbackModelId !== undefined) {
        if (params.fallbackModelId === null) {
          fallbackModelId = null;
        } else if (typeof params.fallbackModelId === 'string') {
          const trimmed = params.fallbackModelId.trim();
          fallbackModelId = trimmed.length > 0 ? trimmed : null;
        } else {
          throw new OrchestratorValidationError(
            'RPC parameter "fallbackModelId" must be a string or null.'
          );
        }
      }
      let probeNow: boolean | undefined;
      if (params.probeNow !== undefined && params.probeNow !== null) {
        if (typeof params.probeNow !== 'boolean') {
          throw new OrchestratorValidationError('RPC parameter "probeNow" must be a boolean.');
        }
        probeNow = params.probeNow;
      }

      const configParams: BridgeConfigureRpcParams = {
        engineType: rawEngine as StoredBridgeEngineType,
        enabled: params.enabled,
        ...(binaryPath !== undefined && binaryPath.trim().length > 0
          ? { binaryPath: binaryPath.trim() }
          : {}),
        ...(endpointUrl !== undefined && endpointUrl.trim().length > 0
          ? { endpointUrl: endpointUrl.trim() }
          : {}),
        ...(model !== undefined ? { model } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
        ...(probeNow !== undefined ? { probeNow } : {})
      };
      return configureBridgeFn(configParams);
    });
  }

  if (acpController) {
    registerMethod(
      'acp.listAgents',
      async (params): Promise<AcpListAgentsRpcResult> => {
        const probeNow = readRpcOptionalBoolean(params, 'probeNow');
        const listParams: AcpListAgentsRpcParams =
          probeNow !== undefined ? { probeNow } : {};
        return {
          agents: await acpController.listAgents(listParams)
        };
      }
    );

    if (acpController.probeAgents) {
      registerMethod(
        'acp.probeAgents',
        async (params): Promise<AcpProbeAgentsRpcResult> => {
          const rawPresetIds = readRpcOptionalStringArray(params, 'presetIds');
          let presetIds: AcpPresetId[] | undefined;
          if (rawPresetIds !== undefined) {
            presetIds = [];
            for (const item of rawPresetIds) {
              if (!VALID_ACP_PRESETS.has(item as AcpPresetId | 'custom') || item === 'custom') {
                throw new OrchestratorValidationError(
                  `RPC parameter "presetIds" contains invalid preset "${item}".`
                );
              }
              presetIds.push(item as AcpPresetId);
            }
          }
          const enableReady = readRpcOptionalBoolean(params, 'enableReady');
          const persistAutoProbe = readRpcOptionalBoolean(params, 'persistAutoProbe');
          const probeParams: AcpProbeAgentsRpcParams = {
            ...(presetIds !== undefined ? { presetIds } : {}),
            ...(enableReady !== undefined ? { enableReady } : {}),
            ...(persistAutoProbe !== undefined ? { persistAutoProbe } : {})
          };
          return acpController.probeAgents!(probeParams);
        }
      );
    }

    registerMethod(
      'acp.configureAgent',
      async (params): Promise<AcpConfigureAgentRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        const rawPresetId = readRpcOptionalString(params, 'presetId');
        if (
          rawPresetId !== undefined &&
          !VALID_ACP_PRESETS.has(rawPresetId as AcpPresetId | 'custom')
        ) {
          throw new OrchestratorValidationError(
            `RPC parameter "presetId" must be claude-code|codex|gemini|dsh|opencode|custom, got "${rawPresetId}".`
          );
        }
        if (typeof params.enabled !== 'boolean') {
          throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
        }
        const displayName = readRpcOptionalString(params, 'displayName');
        const description = readRpcOptionalString(params, 'description');
        const command = readRpcOptionalString(params, 'command');
        const args = readRpcOptionalStringArray(params, 'args');
        const env = readRpcOptionalStringRecord(params, 'env');
        const probeNow = readRpcOptionalBoolean(params, 'probeNow');

        let defaultModel: string | null | undefined;
        if (params.defaultModel !== undefined) {
          if (params.defaultModel === null) {
            defaultModel = null;
          } else if (typeof params.defaultModel === 'string') {
            const trimmed = params.defaultModel.trim();
            defaultModel = trimmed.length > 0 ? trimmed : null;
          } else {
            throw new OrchestratorValidationError(
              'RPC parameter "defaultModel" must be a string or null.'
            );
          }
        }

        let fallbackModelId: string | null | undefined;
        if (params.fallbackModelId !== undefined) {
          if (params.fallbackModelId === null) {
            fallbackModelId = null;
          } else if (typeof params.fallbackModelId === 'string') {
            const trimmed = params.fallbackModelId.trim();
            fallbackModelId = trimmed.length > 0 ? trimmed : null;
          } else {
            throw new OrchestratorValidationError(
              'RPC parameter "fallbackModelId" must be a string or null.'
            );
          }
        }

        const configParams: AcpConfigureAgentRpcParams = {
          id,
          enabled: params.enabled,
          ...(rawPresetId !== undefined
            ? { presetId: rawPresetId as AcpPresetId | 'custom' }
            : {}),
          ...(displayName !== undefined ? { displayName } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(command !== undefined ? { command } : {}),
          ...(args !== undefined ? { args } : {}),
          ...(env !== undefined ? { env } : {}),
          ...(defaultModel !== undefined ? { defaultModel } : {}),
          ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
          ...(probeNow !== undefined ? { probeNow } : {})
        };
        return {
          agent: await acpController.configureAgent(configParams)
        };
      }
    );

    registerMethod(
      'acp.removeCustomAgent',
      async (params): Promise<AcpRemoveCustomAgentRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        return acpController.removeCustomAgent(id);
      }
    );

    registerAcpLifecycleRpcMethods(registerMethod, acpController);
  }

  registerMethod('mcp.listServers', (): McpListServersRpcResult => ({
    servers: runtimeSettings ? runtimeSettings.listMcpServers() : [],
    statuses: mcpController ? mcpController.listStatuses() : []
  }));

  registerMethod('mcp.upsertServer', async (params): Promise<McpUpsertServerRpcResult> => {
    if (!runtimeSettings) {
      throw new OrchestratorValidationError(
        'Runtime settings store is not enabled on this local engine.'
      );
    }
    const input = parseRpcMcpUpsertParams(params);
    const server = await runtimeSettings.upsertMcpServer(input);
    const status = mcpController ? await mcpController.syncServer(server) : undefined;
    return {
      server,
      ...(status !== undefined ? { status } : {})
    };
  });

  registerMethod('mcp.removeServer', async (params): Promise<McpRemoveServerRpcResult> => {
    if (!runtimeSettings) {
      throw new OrchestratorValidationError(
        'Runtime settings store is not enabled on this local engine.'
      );
    }
    const id = readRpcRequiredString(params, 'id').trim();
    const ok = await runtimeSettings.removeMcpServer(id);
    if (mcpController) {
      await mcpController.removeServer(id);
    }
    return { ok, id };
  });

  registerMethod('mcp.testServer', async (params): Promise<McpTestServerRpcResult> => {
    if (!mcpController) {
      throw new OrchestratorValidationError(
        'Extension (MCP) controller is not enabled on this local engine.'
      );
    }
    const rawServer = params.server;
    let target: McpServerConfigItem;
    let persisted = false;
    if (rawServer !== undefined && rawServer !== null) {
      if (!isRecord(rawServer)) {
        throw new OrchestratorValidationError('RPC parameter "server" must be an object.');
      }
      const parsedInput = parseRpcMcpUpsertParams(rawServer);
      target = sanitizeMcpServerConfigInput(parsedInput, 'mcp-probe');
    } else {
      const id = readRpcRequiredString(params, 'id').trim();
      const found = runtimeSettings?.getMcpServer(id);
      if (!found) {
        throw new OrchestratorNotFoundError(`Extension (MCP) not found: ${id}`);
      }
      target = found;
      persisted = true;
    }
    const status = await mcpController.testServer(target, { persisted });
    return {
      ok: status.connected,
      status
    };
  });
}
