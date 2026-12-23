import {
  clampSwarmMaxWorkers,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  type PermissionsGetPolicyRpcResult,
  type PermissionsUpdatePolicyRpcParams,
  type PermissionsUpdatePolicyRpcResult,
  type PreferencesGetRpcResult,
  type PreferencesUpdateRpcParams,
  type PreferencesUpdateRpcResult,
  type UpdateChannel,
  type WorkspaceWritePolicy
} from '@fugue/protocol';
import type { CloudConnector } from '../cloud-connector.js';
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import {
  readRpcOptionalFiniteNumber,
  readRpcOptionalPermissionMode,
  readRpcOptionalString,
  readRpcOptionalStringArray
} from '../rpc/rpc-utils.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import { registerCloudRpcMethods } from './cloud-rpc.js';
import { registerSkillsAndMemoryRpcMethods } from './skills-memory-rpc.js';
import { registerStorageCacheRpcMethods } from './storage-cache-rpc.js';
import type { GatewaySessionController, RpcMethodHandler } from './types.js';

export interface SystemCloudRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator?: LocalWorkspaceOrchestrator;
  resourceGovernor?: AdaptiveResourceGovernor;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  cloudConnector?: CloudConnector;
  sessionHost?: GatewaySessionController;
  waitPendingShareMemoryInvalidation?: () => Promise<void>;
  syncLanListener: () => Promise<void>;
}

export function registerSystemAndCloudRpcMethods(ctx: SystemCloudRpcRegistrationContext): void {
  const { registerMethod, resourceGovernor, runtimeSettings } = ctx;

  registerMethod('gateway.ping', () => ({
    ok: true,
    status: 'ready' as const,
    timestamp: Date.now()
  }));

  registerMethod('system.resourceStatus', () => ({
    status: resourceGovernor ? resourceGovernor.getStatus() : null
  }));

  registerMethod('permissions.getPolicy', (): PermissionsGetPolicyRpcResult => ({
    policy: runtimeSettings
      ? runtimeSettings.getPermissionPolicy()
      : {
          ...DEFAULT_EXECUTION_PERMISSION_POLICY,
          allowedCommandPrefixes: [...DEFAULT_EXECUTION_PERMISSION_POLICY.allowedCommandPrefixes],
          deniedCommandPatterns: [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns]
        }
  }));

  registerMethod(
    'permissions.updatePolicy',
    async (params): Promise<PermissionsUpdatePolicyRpcResult> => {
      if (!runtimeSettings) {
        throw new OrchestratorValidationError(
          'Runtime settings store is not enabled on this local engine.'
        );
      }
      const mode = readRpcOptionalPermissionMode(params, 'mode');
      const rawWorkspaceWrite = readRpcOptionalString(params, 'workspaceWritePolicy');
      if (
        rawWorkspaceWrite !== undefined &&
        rawWorkspaceWrite !== 'auto' &&
        rawWorkspaceWrite !== 'ask'
      ) {
        throw new OrchestratorValidationError(
          `RPC parameter "workspaceWritePolicy" must be auto|ask, got "${rawWorkspaceWrite}".`
        );
      }
      let allowSafeReadOnlyShell: boolean | undefined;
      if (
        params.allowSafeReadOnlyShell !== undefined &&
        params.allowSafeReadOnlyShell !== null
      ) {
        if (typeof params.allowSafeReadOnlyShell !== 'boolean') {
          throw new OrchestratorValidationError(
            'RPC parameter "allowSafeReadOnlyShell" must be a boolean.'
          );
        }
        allowSafeReadOnlyShell = params.allowSafeReadOnlyShell;
      }
      const allowedCommandPrefixes = readRpcOptionalStringArray(
        params,
        'allowedCommandPrefixes'
      );
      const deniedCommandPatterns = readRpcOptionalStringArray(params, 'deniedCommandPatterns');

      const patch: PermissionsUpdatePolicyRpcParams = {
        ...(mode !== undefined ? { mode } : {}),
        ...(rawWorkspaceWrite !== undefined
          ? { workspaceWritePolicy: rawWorkspaceWrite as WorkspaceWritePolicy }
          : {}),
        ...(allowSafeReadOnlyShell !== undefined ? { allowSafeReadOnlyShell } : {}),
        ...(allowedCommandPrefixes !== undefined ? { allowedCommandPrefixes } : {}),
        ...(deniedCommandPatterns !== undefined ? { deniedCommandPatterns } : {})
      };
      const policy = await runtimeSettings.updatePermissionPolicy(patch);
      return { policy };
    }
  );

  registerMethod('preferences.get', (): PreferencesGetRpcResult => ({
    preferences: runtimeSettings
      ? runtimeSettings.getGeneralPreferences()
      : { ...DEFAULT_GENERAL_USER_PREFERENCES }
  }));

  registerMethod('preferences.update', async (params): Promise<PreferencesUpdateRpcResult> => {
    if (!runtimeSettings) {
      throw new OrchestratorValidationError(
        'Runtime settings store is not enabled on this local engine.'
      );
    }
    const customInstructions = readRpcOptionalString(params, 'customInstructions');
    let defaultExpandThinking: boolean | undefined;
    if (params.defaultExpandThinking !== undefined && params.defaultExpandThinking !== null) {
      if (typeof params.defaultExpandThinking !== 'boolean') {
        throw new OrchestratorValidationError(
          'RPC parameter "defaultExpandThinking" must be a boolean.'
        );
      }
      defaultExpandThinking = params.defaultExpandThinking;
    }
    let desktopNotifications: boolean | undefined;
    if (params.desktopNotifications !== undefined && params.desktopNotifications !== null) {
      if (typeof params.desktopNotifications !== 'boolean') {
        throw new OrchestratorValidationError(
          'RPC parameter "desktopNotifications" must be a boolean.'
        );
      }
      desktopNotifications = params.desktopNotifications;
    }
    const rawSwarmMaxWorkers = readRpcOptionalFiniteNumber(params, 'swarmMaxWorkers');
    const swarmMaxWorkers =
      rawSwarmMaxWorkers !== undefined ? clampSwarmMaxWorkers(rawSwarmMaxWorkers) : undefined;
    const rawUpdateChannel = readRpcOptionalString(params, 'updateChannel');
    let updateChannel: UpdateChannel | undefined;
    if (rawUpdateChannel !== undefined) {
      if (rawUpdateChannel !== 'stable' && rawUpdateChannel !== 'beta') {
        throw new OrchestratorValidationError(
          `RPC parameter "updateChannel" must be stable|beta, got "${rawUpdateChannel}".`
        );
      }
      updateChannel = rawUpdateChannel;
    }
    let anonymousDiagnosticsEnabled: boolean | undefined;
    if (
      params.anonymousDiagnosticsEnabled !== undefined &&
      params.anonymousDiagnosticsEnabled !== null
    ) {
      if (typeof params.anonymousDiagnosticsEnabled !== 'boolean') {
        throw new OrchestratorValidationError(
          'RPC parameter "anonymousDiagnosticsEnabled" must be a boolean.'
        );
      }
      anonymousDiagnosticsEnabled = params.anonymousDiagnosticsEnabled;
    }
    let autoProbeLocalAcpOnBoot: boolean | undefined;
    if (
      params.autoProbeLocalAcpOnBoot !== undefined &&
      params.autoProbeLocalAcpOnBoot !== null
    ) {
      if (typeof params.autoProbeLocalAcpOnBoot !== 'boolean') {
        throw new OrchestratorValidationError(
          'RPC parameter "autoProbeLocalAcpOnBoot" must be a boolean.'
        );
      }
      autoProbeLocalAcpOnBoot = params.autoProbeLocalAcpOnBoot;
    }
    let shareCrossEngineMemory: boolean | undefined;
    if (
      params.shareCrossEngineMemory !== undefined &&
      params.shareCrossEngineMemory !== null
    ) {
      if (typeof params.shareCrossEngineMemory !== 'boolean') {
        throw new OrchestratorValidationError(
          'RPC parameter "shareCrossEngineMemory" must be a boolean.'
        );
      }
      shareCrossEngineMemory = params.shareCrossEngineMemory;
    }
    let allowPeerAgentCollaboration: boolean | undefined;
    if (
      params.allowPeerAgentCollaboration !== undefined &&
      params.allowPeerAgentCollaboration !== null
    ) {
      if (typeof params.allowPeerAgentCollaboration !== 'boolean') {
        throw new OrchestratorValidationError(
          'RPC parameter "allowPeerAgentCollaboration" must be a boolean.'
        );
      }
      allowPeerAgentCollaboration = params.allowPeerAgentCollaboration;
    }
    const patch: PreferencesUpdateRpcParams = {
      ...(customInstructions !== undefined ? { customInstructions } : {}),
      ...(defaultExpandThinking !== undefined ? { defaultExpandThinking } : {}),
      ...(desktopNotifications !== undefined ? { desktopNotifications } : {}),
      ...(swarmMaxWorkers !== undefined ? { swarmMaxWorkers } : {}),
      ...(updateChannel !== undefined ? { updateChannel } : {}),
      ...(anonymousDiagnosticsEnabled !== undefined ? { anonymousDiagnosticsEnabled } : {}),
      ...(autoProbeLocalAcpOnBoot !== undefined ? { autoProbeLocalAcpOnBoot } : {}),
      ...(shareCrossEngineMemory !== undefined ? { shareCrossEngineMemory } : {}),
      ...(allowPeerAgentCollaboration !== undefined ? { allowPeerAgentCollaboration } : {})
    };
    let flippedShareOff = false;
    const preferences = await runtimeSettings.updateGeneralPreferences(patch, (next, prev) => {
      flippedShareOff = prev.shareCrossEngineMemory !== false && next.shareCrossEngineMemory === false;
    });
    if (flippedShareOff) {
      if (ctx.waitPendingShareMemoryInvalidation) {
        await ctx.waitPendingShareMemoryInvalidation();
      } else {
        await ctx.sessionHost?.invalidateShareCrossEngineMemory?.();
      }
    }
    return { preferences };
  });

  registerSkillsAndMemoryRpcMethods({
    registerMethod,
    skillsManager: ctx.skillsManager
  });

  registerCloudRpcMethods({
    registerMethod,
    cloudConnector: ctx.cloudConnector,
    syncLanListener: ctx.syncLanListener
  });

  registerStorageCacheRpcMethods({
    registerMethod,
    orchestrator: ctx.orchestrator
  });
}
