import type {
  CloudCompleteOAuthRpcParams,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudSetHostRelayRpcParams,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams
} from '@fugue/protocol';
import { generateClientId } from '../helpers/interaction-and-utils';
import { defaultCloudConnectionStatus } from '../helpers/provider-defaults';
import { convergeStandaloneAgentsAfterCloudSync } from './acp-scan-ops';
import type { WorkbenchStoreContext } from './context';

export {
  dispatchPromptViaRemoteHost,
  proxyRemoteRpc,
  setRemoteExecutionTarget
} from './cloud-remote-relay';

const PLACEHOLDER_CLOUD_SERVER_URL = defaultCloudConnectionStatus().serverUrl;

function isStaleCloudCall(ctx: WorkbenchStoreContext, wasLive: boolean, client: unknown): boolean {
  return ctx.isDisposed() || (wasLive && ctx.getClient() !== client);
}

export async function refreshCloudStatus(
  ctx: WorkbenchStoreContext
): Promise<CloudConnectionStatus> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.getCloudStatus();
    if (ctx.isDisposed() || ctx.getClient() !== client) return res.status;
    ctx.setState((prev) => ({
      ...prev,
      cloudStatus: res.status
    }));
    return res.status;
  }
  return state.cloudStatus;
}

export async function requestCloudEmailCode(
  ctx: WorkbenchStoreContext,
  params: CloudRequestEmailCodeRpcParams
): Promise<CloudRequestEmailCodeRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.requestCloudEmailCode(params);
  }
  return {
    ok: true,
    expiresInSec: 300,
    devCodeHint: '000000'
  };
}

export async function verifyCloudEmail(
  ctx: WorkbenchStoreContext,
  params: CloudVerifyEmailRpcParams
): Promise<CloudConnectionStatus> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let status: CloudConnectionStatus;
  if (isLive && client) {
    const res = await client.verifyCloudEmail(params);
    status = res.status;
  } else {
    const email = params.email.trim();
    status = {
      ...state.cloudStatus,
      loggedIn: true,
      serverUrl: params.serverUrl?.trim() || state.cloudStatus.serverUrl,
      user: {
        userId: 'demo-user',
        email,
        displayName: params.displayName?.trim() || email.split('@')[0] || 'Fugue User',
        providers: ['email'],
        createdAt: Date.now()
      },
      relayConnected: true,
      error: undefined
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return status;
  ctx.setState((prev) => ({
    ...prev,
    cloudStatus: status
  }));
  return status;
}

export async function startCloudOAuth(
  ctx: WorkbenchStoreContext,
  params: CloudStartOAuthRpcParams
): Promise<CloudStartOAuthRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.startCloudOAuth(params);
  }
  const baseUrl = (params.serverUrl?.trim() || state.cloudStatus.serverUrl).replace(/\/+$/, '');
  const oauthState = generateClientId('oauth');
  return {
    authorizeUrl: `${baseUrl}/v1/auth/oauth/${params.provider}/start?state=${encodeURIComponent(oauthState)}`,
    state: oauthState
  };
}

export async function completeCloudOAuth(
  ctx: WorkbenchStoreContext,
  params: CloudCompleteOAuthRpcParams
): Promise<CloudConnectionStatus> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let status: CloudConnectionStatus;
  if (isLive && client) {
    const res = await client.completeCloudOAuth(params);
    status = res.status;
  } else {
    status = {
      ...state.cloudStatus,
      loggedIn: true,
      serverUrl: params.serverUrl?.trim() || state.cloudStatus.serverUrl,
      user: {
        userId: `demo-${params.provider}`,
        email: `${params.provider}@example.invalid`,
        displayName: `${params.provider} User`,
        providers: [params.provider],
        createdAt: Date.now()
      },
      relayConnected: true,
      error: undefined
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return status;
  ctx.setState((prev) => ({
    ...prev,
    cloudStatus: status
  }));
  return status;
}

export async function logoutCloud(ctx: WorkbenchStoreContext): Promise<CloudConnectionStatus> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let status: CloudConnectionStatus;
  if (isLive && client) {
    const res = await client.logoutCloud();
    status = res.status;
  } else {
    status = {
      ...defaultCloudConnectionStatus(),
      serverUrl: state.cloudStatus.serverUrl,
      deviceId: state.cloudStatus.deviceId,
      deviceName: state.cloudStatus.deviceName
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return status;
  ctx.remoteAgentIdByTargetKey.clear();
  ctx.setState((prev) => ({
    ...prev,
    cloudStatus: status,
    remoteTargetByKey: {}
  }));
  return status;
}

export async function deleteCloudAccount(
  ctx: WorkbenchStoreContext
): Promise<CloudConnectionStatus> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let status: CloudConnectionStatus;
  if (isLive && client) {
    const res = await client.deleteCloudAccount();
    status = res.status;
  } else {
    status = {
      ...defaultCloudConnectionStatus(),
      serverUrl: state.cloudStatus.serverUrl,
      deviceId: state.cloudStatus.deviceId,
      deviceName: state.cloudStatus.deviceName
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return status;
  ctx.remoteAgentIdByTargetKey.clear();
  ctx.setState((prev) => ({
    ...prev,
    cloudStatus: status,
    remoteTargetByKey: {}
  }));
  return status;
}

export async function unlockCloudSync(
  ctx: WorkbenchStoreContext,
  passphrase: string
): Promise<CloudUnlockSyncRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let result: CloudUnlockSyncRpcResult;
  if (isLive && client) {
    result = await client.unlockCloudSync({ passphrase });
  } else {
    result = {
      status: {
        ...state.cloudStatus,
        e2eeUnlocked: true,
        keyFingerprint: 'demo-e2ee-fp01',
        lastSyncedAt: Date.now(),
        error: undefined
      },
      syncedDomains: ['providers_and_models', 'skills_and_memory', 'preferences', 'standalone_sessions']
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return result;
  ctx.setState((prev) => ({
    ...prev,
    ...(result?.status ? { cloudStatus: result.status } : {})
  }));
  if (ctx.getState().connectionMode === 'live' && ctx.getClient()) {
    void ctx.refreshRuntimeSettings().catch(() => undefined);
    void convergeStandaloneAgentsAfterCloudSync(ctx).catch(() => undefined);
  }
  return result;
}

export async function syncCloudNow(ctx: WorkbenchStoreContext): Promise<CloudSyncNowRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let result: CloudSyncNowRpcResult;
  if (isLive && client) {
    result = await client.syncCloudNow();
  } else {
    result = {
      status: {
        ...state.cloudStatus,
        lastSyncedAt: Date.now(),
        error: undefined
      },
      syncedDomains: ['providers_and_models', 'skills_and_memory', 'preferences', 'standalone_sessions']
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return result;
  ctx.setState((prev) => ({
    ...prev,
    ...(result?.status ? { cloudStatus: result.status } : {})
  }));
  if (ctx.getState().connectionMode === 'live' && ctx.getClient()) {
    void ctx.refreshRuntimeSettings().catch(() => undefined);
    await convergeStandaloneAgentsAfterCloudSync(ctx).catch(() => undefined);
  }
  return result;
}

export async function setCloudHostRelay(
  ctx: WorkbenchStoreContext,
  params: CloudSetHostRelayRpcParams
): Promise<CloudConnectionStatus> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let status: CloudConnectionStatus;
  if (isLive && client) {
    const res = await client.setCloudHostRelay(params);
    status = res.status;
  } else {
    status = {
      ...state.cloudStatus,
      hostRelayEnabled: params.enabled,
      ...(params.deviceName?.trim() ? { deviceName: params.deviceName.trim() } : {})
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return status;
  ctx.setState((prev) => ({
    ...prev,
    cloudStatus: status
  }));
  return status;
}

export async function revokeCloudDevice(
  ctx: WorkbenchStoreContext,
  targetDeviceId: string
): Promise<CloudConnectionStatus> {
  const cleanId = targetDeviceId.trim();
  const state = ctx.getState();
  if (!cleanId) {
    return state.cloudStatus;
  }
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let status: CloudConnectionStatus;
  if (isLive && client) {
    const res = await client.revokeCloudDevice({ targetDeviceId: cleanId });
    status = res.status;
  } else {
    status = {
      ...state.cloudStatus,
      devices: state.cloudStatus.devices.filter((device) => device.deviceId !== cleanId)
    };
  }
  if (isStaleCloudCall(ctx, isLive, client)) return status;
  ctx.setState((prev) => {
    const nextRemoteTargets = { ...prev.remoteTargetByKey };
    let remoteChanged = false;
    for (const [key, target] of Object.entries(nextRemoteTargets)) {
      if (target?.deviceId === cleanId) {
        delete nextRemoteTargets[key];
        remoteChanged = true;
      }
    }
    return {
      ...prev,
      cloudStatus: status,
      ...(remoteChanged ? { remoteTargetByKey: nextRemoteTargets } : {})
    };
  });
  return status;
}

export async function createCloudPairToken(
  ctx: WorkbenchStoreContext
): Promise<CloudCreatePairTokenRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.createCloudPairToken();
  }
  const server = (state.cloudStatus.serverUrl || PLACEHOLDER_CLOUD_SERVER_URL).replace(/\/+$/, '');
  const token = generateClientId('pair');
  const deviceId = state.cloudStatus.deviceId;
  return {
    token,
    qrPayload: `fugue://pair?server=${encodeURIComponent(server)}&token=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(deviceId)}`,
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString()
  };
}
