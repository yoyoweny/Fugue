import type {
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudCreatePairTokenRpcResult,
  CloudDeleteAccountRpcResult,
  CloudGetStatusRpcResult,
  CloudLogoutRpcResult,
  CloudProxyRemoteRpcParams,
  CloudProxyRemoteRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudRevokeDeviceRpcParams,
  CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcParams,
  CloudSetHostRelayRpcResult,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcParams,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams,
  CloudVerifyEmailRpcResult
} from '@fugue/protocol';
import type { DaemonRpcCaller, SystemResourceStatusRpcResult } from './types';

export function createCloudApi(call: DaemonRpcCaller) {
  return {
    ping(signal?: AbortSignal): Promise<{ ok: boolean; status: 'ready'; timestamp: number }> {
      return call('gateway.ping', undefined, signal, 5_000);
    },

    getSystemResourceStatus(signal?: AbortSignal): Promise<SystemResourceStatusRpcResult> {
      return call('system.resourceStatus', {}, signal);
    },

    getCloudStatus(signal?: AbortSignal): Promise<CloudGetStatusRpcResult> {
      return call('cloud.getStatus', undefined, signal);
    },

    requestCloudEmailCode(
      params: CloudRequestEmailCodeRpcParams,
      signal?: AbortSignal
    ): Promise<CloudRequestEmailCodeRpcResult> {
      return call('cloud.requestEmailCode', params, signal);
    },

    verifyCloudEmail(
      params: CloudVerifyEmailRpcParams,
      signal?: AbortSignal
    ): Promise<CloudVerifyEmailRpcResult> {
      return call('cloud.verifyEmail', params, signal);
    },

    startCloudOAuth(
      params: CloudStartOAuthRpcParams,
      signal?: AbortSignal
    ): Promise<CloudStartOAuthRpcResult> {
      return call('cloud.startOAuth', params, signal);
    },

    completeCloudOAuth(
      params: CloudCompleteOAuthRpcParams,
      signal?: AbortSignal
    ): Promise<CloudCompleteOAuthRpcResult> {
      return call('cloud.completeOAuth', params, signal);
    },

    logoutCloud(signal?: AbortSignal): Promise<CloudLogoutRpcResult> {
      return call('cloud.logout', undefined, signal);
    },

    deleteCloudAccount(signal?: AbortSignal): Promise<CloudDeleteAccountRpcResult> {
      return call('cloud.deleteAccount', undefined, signal);
    },

    unlockCloudSync(
      params: CloudUnlockSyncRpcParams,
      signal?: AbortSignal
    ): Promise<CloudUnlockSyncRpcResult> {
      return call('cloud.unlockSync', params, signal, 45_000);
    },

    syncCloudNow(signal?: AbortSignal): Promise<CloudSyncNowRpcResult> {
      return call('cloud.syncNow', undefined, signal, 45_000);
    },

    setCloudHostRelay(
      params: CloudSetHostRelayRpcParams,
      signal?: AbortSignal
    ): Promise<CloudSetHostRelayRpcResult> {
      return call('cloud.setHostRelay', params, signal);
    },

    revokeCloudDevice(
      params: CloudRevokeDeviceRpcParams,
      signal?: AbortSignal
    ): Promise<CloudRevokeDeviceRpcResult> {
      return call('cloud.revokeDevice', params, signal);
    },

    createCloudPairToken(signal?: AbortSignal): Promise<CloudCreatePairTokenRpcResult> {
      return call('cloud.createPairToken', undefined, signal);
    },

    proxyRemoteRpc(
      params: CloudProxyRemoteRpcParams,
      signal?: AbortSignal
    ): Promise<CloudProxyRemoteRpcResult> {
      return call('cloud.proxyRemoteRpc', params, signal, 60_000);
    }
  };
}

export type DaemonCloudApi = ReturnType<typeof createCloudApi>;
