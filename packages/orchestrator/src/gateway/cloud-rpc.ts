import {
  DIAGNOSTIC_EVENTS,
  DIAGNOSTIC_METRICS,
  emitRuntimeEvent,
  emitRuntimeMetric
} from '@fugue/client-core';
import type {
  CloudAuthProvider,
  CloudCompleteOAuthRpcResult,
  CloudCreatePairTokenRpcResult,
  CloudDeleteAccountRpcResult,
  CloudGetStatusRpcResult,
  CloudLogoutRpcResult,
  CloudProxyRemoteRpcResult,
  CloudRequestEmailCodeRpcResult,
  CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcResult,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcResult
} from '@fugue/protocol';
import type { CloudConnector } from '../cloud-connector.js';
import { OrchestratorValidationError } from '../orchestrator.js';
import { readRpcOptionalString, readRpcRequiredString } from '../rpc/rpc-utils.js';
import type { RpcMethodHandler } from './types.js';

const VALID_OAUTH_PROVIDERS = new Set<Exclude<CloudAuthProvider, 'email'>>([
  'github',
  'google',
  'apple'
]);

export function registerCloudRpcMethods(ctx: {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  cloudConnector?: CloudConnector;
  syncLanListener: () => Promise<void>;
}): void {
  const { registerMethod, cloudConnector: cloud, syncLanListener } = ctx;
  if (!cloud) {
    return;
  }

  registerMethod('cloud.getStatus', async (): Promise<CloudGetStatusRpcResult> => cloud.getStatus());

  registerMethod(
    'cloud.requestEmailCode',
    async (params): Promise<CloudRequestEmailCodeRpcResult> => {
      const email = readRpcRequiredString(params, 'email');
      const serverUrl = readRpcOptionalString(params, 'serverUrl');
      return cloud.requestEmailCode({
        email,
        ...(serverUrl !== undefined ? { serverUrl } : {})
      });
    }
  );

  registerMethod('cloud.verifyEmail', async (params): Promise<CloudVerifyEmailRpcResult> => {
    const email = readRpcRequiredString(params, 'email');
    const serverUrl = readRpcOptionalString(params, 'serverUrl');
    const code = readRpcOptionalString(params, 'code');
    const password = readRpcOptionalString(params, 'password');
    const displayName = readRpcOptionalString(params, 'displayName');
    return cloud.verifyEmail({
      email,
      ...(serverUrl !== undefined ? { serverUrl } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(displayName !== undefined ? { displayName } : {})
    });
  });

  registerMethod('cloud.startOAuth', async (params): Promise<CloudStartOAuthRpcResult> => {
    const rawProvider = readRpcRequiredString(params, 'provider');
    if (!VALID_OAUTH_PROVIDERS.has(rawProvider as Exclude<CloudAuthProvider, 'email'>)) {
      throw new OrchestratorValidationError(
        `RPC parameter "provider" must be github|google|apple, got "${rawProvider}".`
      );
    }
    const serverUrl = readRpcOptionalString(params, 'serverUrl');
    return cloud.startOAuth({
      provider: rawProvider as Exclude<CloudAuthProvider, 'email'>,
      ...(serverUrl !== undefined ? { serverUrl } : {})
    });
  });

  registerMethod(
    'cloud.completeOAuth',
    async (params): Promise<CloudCompleteOAuthRpcResult> => {
      const rawProvider = readRpcRequiredString(params, 'provider');
      if (!VALID_OAUTH_PROVIDERS.has(rawProvider as Exclude<CloudAuthProvider, 'email'>)) {
        throw new OrchestratorValidationError(
          `RPC parameter "provider" must be github|google|apple, got "${rawProvider}".`
        );
      }
      const code = readRpcOptionalString(params, 'code') ?? '';
      const state = readRpcOptionalString(params, 'state');
      const idToken = readRpcOptionalString(params, 'idToken');
      const serverUrl = readRpcOptionalString(params, 'serverUrl');
      return cloud.completeOAuth({
        provider: rawProvider as Exclude<CloudAuthProvider, 'email'>,
        code,
        ...(state !== undefined ? { state } : {}),
        ...(idToken !== undefined ? { idToken } : {}),
        ...(serverUrl !== undefined ? { serverUrl } : {})
      });
    }
  );

  registerMethod('cloud.logout', async (): Promise<CloudLogoutRpcResult> => cloud.logout());

  registerMethod(
    'cloud.deleteAccount',
    async (): Promise<CloudDeleteAccountRpcResult> => cloud.deleteAccount()
  );

  registerMethod('cloud.unlockSync', async (params): Promise<CloudUnlockSyncRpcResult> => {
    const passphrase = readRpcRequiredString(params, 'passphrase');
    const startedAt = Date.now();
    const res = await cloud.unlockSync({ passphrase });
    emitRuntimeEvent(DIAGNOSTIC_EVENTS.SYNC_UNLOCKED, {
      syncedDomains: res.syncedDomains.length
    });
    emitRuntimeMetric(DIAGNOSTIC_METRICS.PERF_E2EE_UNLOCK_MS, Date.now() - startedAt, {
      runtime: 'daemon'
    });
    return res;
  });

  registerMethod('cloud.syncNow', async (): Promise<CloudSyncNowRpcResult> => cloud.syncNow());

  registerMethod('cloud.setHostRelay', async (params): Promise<CloudSetHostRelayRpcResult> => {
    if (typeof params.enabled !== 'boolean') {
      throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
    }
    const deviceName = readRpcOptionalString(params, 'deviceName');
    await cloud.setHostRelay({
      enabled: params.enabled,
      ...(deviceName !== undefined ? { deviceName } : {})
    });
    await syncLanListener();
    return cloud.getStatus();
  });

  registerMethod('cloud.createPairToken', async (): Promise<CloudCreatePairTokenRpcResult> => {
    const res = await cloud.createPairToken();
    emitRuntimeEvent(DIAGNOSTIC_EVENTS.SYNC_PAIRED, { runtime: 'daemon' });
    return res;
  });

  registerMethod('cloud.revokeDevice', async (params): Promise<CloudRevokeDeviceRpcResult> => {
    const targetDeviceId = readRpcRequiredString(params, 'targetDeviceId');
    return cloud.revokeDevice({ targetDeviceId });
  });

  registerMethod('cloud.proxyRemoteRpc', async (params): Promise<CloudProxyRemoteRpcResult> => {
    const targetDeviceId = readRpcRequiredString(params, 'targetDeviceId');
    const method = readRpcRequiredString(params, 'method');
    return cloud.proxyRemoteRpc({
      targetDeviceId,
      method,
      ...(params.params !== undefined ? { params: params.params } : {})
    });
  });
}
