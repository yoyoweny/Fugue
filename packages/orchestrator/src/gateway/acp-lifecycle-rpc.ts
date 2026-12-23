import type {
  AcpCancelAgentTaskRpcResult,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpRegistryMirrorId,
  AcpSetRegistryMirrorRpcResult,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  readRpcOptionalBoolean,
  readRpcOptionalString,
  readRpcOptionalStringArray,
  readRpcRequiredString
} from '../rpc/rpc-utils.js';
import type { GatewayAcpController, RpcMethodHandler } from './types.js';

function readOptionalRegistryMirror(
  params: Record<string, unknown>,
  field = 'registryMirror'
): AcpRegistryMirrorId | undefined {
  const raw = readRpcOptionalString(params, field);
  if (raw === undefined) return undefined;
  if (raw !== 'official' && raw !== 'npmmirror') {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be official|npmmirror, got "${raw}".`
    );
  }
  return raw;
}

export function registerAcpLifecycleRpcMethods(
  registerMethod: (method: string, handler: RpcMethodHandler) => void,
  acpController: GatewayAcpController
): void {
  if (acpController.installAgent) {
    registerMethod(
      'acp.installAgent',
      async (params): Promise<AcpInstallAgentRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        const registryMirror = readOptionalRegistryMirror(params, 'registryMirror');
        const enableOnComplete = readRpcOptionalBoolean(params, 'enableOnComplete');
        const req: AcpInstallAgentRpcParams = {
          id,
          ...(registryMirror !== undefined ? { registryMirror } : {}),
          ...(enableOnComplete !== undefined ? { enableOnComplete } : {})
        };
        return acpController.installAgent!(req);
      }
    );
  }

  if (acpController.updateAgent) {
    registerMethod(
      'acp.updateAgent',
      async (params): Promise<AcpUpdateAgentRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        const registryMirror = readOptionalRegistryMirror(params, 'registryMirror');
        const req: AcpUpdateAgentRpcParams = {
          id,
          ...(registryMirror !== undefined ? { registryMirror } : {})
        };
        return acpController.updateAgent!(req);
      }
    );
  }

  if (acpController.uninstallAgent) {
    registerMethod(
      'acp.uninstallAgent',
      async (params): Promise<AcpUninstallAgentRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        const purgeOfficialConfig = readRpcOptionalBoolean(params, 'purgeOfficialConfig');
        const req: AcpUninstallAgentRpcParams = {
          id,
          ...(purgeOfficialConfig !== undefined ? { purgeOfficialConfig } : {})
        };
        return acpController.uninstallAgent!(req);
      }
    );
  }

  if (acpController.cancelAgentTask) {
    registerMethod(
      'acp.cancelAgentTask',
      async (params): Promise<AcpCancelAgentTaskRpcResult> => {
        const id = readRpcRequiredString(params, 'id');
        return acpController.cancelAgentTask!({ id });
      }
    );
  }

  if (acpController.checkAgentUpdates) {
    registerMethod(
      'acp.checkAgentUpdates',
      async (params): Promise<AcpCheckAgentUpdatesRpcResult> => {
        const ids = readRpcOptionalStringArray(params, 'ids');
        const forceRefresh = readRpcOptionalBoolean(params, 'forceRefresh');
        const req: AcpCheckAgentUpdatesRpcParams = {
          ...(ids !== undefined ? { ids } : {}),
          ...(forceRefresh !== undefined ? { forceRefresh } : {})
        };
        return acpController.checkAgentUpdates!(req);
      }
    );
  }

  if (acpController.setRegistryMirror) {
    registerMethod(
      'acp.setRegistryMirror',
      async (params): Promise<AcpSetRegistryMirrorRpcResult> => {
        const raw = readRpcRequiredString(params, 'mirror');
        if (raw !== 'official' && raw !== 'npmmirror') {
          throw new OrchestratorValidationError(
            `RPC parameter "mirror" must be official|npmmirror, got "${raw}".`
          );
        }
        return acpController.setRegistryMirror!({ mirror: raw });
      }
    );
  }
}
