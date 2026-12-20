import { randomUUID } from 'node:crypto';
import type {
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudDeviceSummary,
  CloudLogoutRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudRevokeDeviceRpcParams,
  CloudRevokeDeviceRpcResult,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudVerifyEmailRpcParams,
  CloudVerifyEmailRpcResult
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import { extractCloudAuthSession, type CloudHttpClient } from './http-client.js';
import type { CloudStateStore } from './state-store.js';
import { detectHostPlatform, normalizeServerUrl } from './types.js';

export interface CloudAuthClientDeps {
  providerVault: LocalProviderVault;
  stateStore: CloudStateStore;
  httpClient: CloudHttpClient;
  isClosed?: () => boolean;
  getAuthEpoch?: () => number;
  bumpAuthEpoch?: () => void;
  setLastError: (err: string | undefined) => void;
  resetDeltaSupport: () => void;
  clearOutboxOnLogin?: () => void;
  onAccountSwitched?: () => void;
  refreshRemoteDevicesBestEffort: () => Promise<void>;
  removeRemoteDeviceLocally: (deviceId: string) => void;
  ensureRelayConnected: () => Promise<void>;
  onLogoutReset: () => void;
  buildStatusSnapshot: () => Promise<CloudConnectionStatus>;
}

export class CloudAuthClient {
  private readonly deps: CloudAuthClientDeps;

  constructor(deps: CloudAuthClientDeps) {
    this.deps = deps;
  }

  private assertAuthActive(startEpoch: number): void {
    if (this.deps.isClosed?.()) {
      throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud auth client is closed.');
    }
    if (this.deps.getAuthEpoch && this.deps.getAuthEpoch() !== startEpoch) {
      throw new OrchestratorValidationError(
        'CLOUD_AUTH_ABORTED: Authentication superseded by logout or shutdown.'
      );
    }
  }

  async requestEmailCode(
    params: CloudRequestEmailCodeRpcParams
  ): Promise<CloudRequestEmailCodeRpcResult> {
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new OrchestratorValidationError('A valid email address is required.');
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.deps.stateStore.current.serverUrl);
    await this.deps.stateStore.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    const res = await this.deps.httpClient.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/email/request-code',
      method: 'POST',
      body: { email }
    });
    this.deps.setLastError(undefined);
    return {
      ok: res.ok !== false,
      expiresInSec:
        typeof res.expiresInSec === 'number' && Number.isFinite(res.expiresInSec)
          ? res.expiresInSec
          : 600,
      ...(typeof res.devCodeHint === 'string' ? { devCodeHint: res.devCodeHint } : {})
    };
  }

  private isAuthFlowActive(startEpoch: number): boolean {
    if (this.deps.isClosed?.()) return false;
    return !this.deps.getAuthEpoch || this.deps.getAuthEpoch() === startEpoch;
  }

  private async establishAuthenticatedSession(
    raw: unknown,
    serverUrl: string,
    startEpoch: number
  ): Promise<CloudConnectionStatus> {
    this.assertAuthActive(startEpoch);
    const session = extractCloudAuthSession(raw, serverUrl);
    const prevUserId =
      this.deps.httpClient.safeGetCloudSession()?.user.userId ??
      this.deps.stateStore.current.lastAccountUserId;
    const switchedAccount = prevUserId !== undefined && prevUserId !== session.user.userId;
    const shouldProceed = () => this.isAuthFlowActive(startEpoch);

    await this.deps.providerVault.setCloudSession(session, { shouldProceed });
    this.assertAuthActive(startEpoch);
    this.deps.resetDeltaSupport();
    if (switchedAccount) {
      this.deps.onAccountSwitched?.();
      await this.deps.stateStore.resetAccountSyncState({ shouldProceed });
      this.assertAuthActive(startEpoch);
    } else {
      this.deps.clearOutboxOnLogin?.();
    }
    await this.deps.stateStore.persistMetadata(
      (draft) => {
        draft.serverUrl = serverUrl;
        draft.lastAccountUserId = session.user.userId;
      },
      { shouldProceed }
    );
    this.assertAuthActive(startEpoch);
    this.deps.setLastError(undefined);
    await this.deps.httpClient.calibrateClock(serverUrl);
    this.assertAuthActive(startEpoch);
    await this.deps.refreshRemoteDevicesBestEffort();
    this.assertAuthActive(startEpoch);
    if (this.deps.stateStore.isHostRelayEnabled()) {
      await this.deps.ensureRelayConnected().catch((err) => {
        if (this.isAuthFlowActive(startEpoch)) {
          this.deps.setLastError(err instanceof Error ? err.message : String(err));
        }
      });
      this.assertAuthActive(startEpoch);
    }
    const status = await this.deps.buildStatusSnapshot();
    this.assertAuthActive(startEpoch);
    return status;
  }

  async verifyEmail(params: CloudVerifyEmailRpcParams): Promise<CloudVerifyEmailRpcResult> {
    const startEpoch = this.deps.getAuthEpoch?.() ?? 0;
    this.assertAuthActive(startEpoch);
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new OrchestratorValidationError('A valid email address is required.');
    }
    if (!params.code?.trim() && !params.password?.trim()) {
      throw new OrchestratorValidationError('Verification code or password is required.');
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.deps.stateStore.current.serverUrl);
    const raw = await this.deps.httpClient.requestJson<unknown>({
      serverUrl,
      path: '/v1/auth/email/verify',
      method: 'POST',
      body: {
        email,
        ...(params.code?.trim() ? { code: params.code.trim() } : {}),
        ...(params.password ? { password: params.password } : {}),
        ...(params.displayName?.trim() ? { displayName: params.displayName.trim() } : {}),
        deviceId: this.deps.stateStore.getDeviceId(),
        deviceName: this.deps.stateStore.getDeviceName(),
        platform: detectHostPlatform()
      }
    });
    return { status: await this.establishAuthenticatedSession(raw, serverUrl, startEpoch) };
  }

  async startOAuth(params: CloudStartOAuthRpcParams): Promise<CloudStartOAuthRpcResult> {
    if (
      params.provider !== 'github' &&
      params.provider !== 'google' &&
      params.provider !== 'apple'
    ) {
      throw new OrchestratorValidationError(
        `Unsupported OAuth provider: "${String(params.provider)}".`
      );
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.deps.stateStore.current.serverUrl);
    await this.deps.stateStore.persistMetadata((draft) => {
      draft.serverUrl = serverUrl;
    });
    const res = await this.deps.httpClient.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/oauth/start',
      method: 'POST',
      body: {
        provider: params.provider,
        deviceId: this.deps.stateStore.getDeviceId()
      }
    });
    const authorizeUrl = typeof res.authorizeUrl === 'string' ? res.authorizeUrl.trim() : '';
    const state = typeof res.state === 'string' ? res.state.trim() : randomUUID();
    if (!authorizeUrl) {
      throw new OrchestratorValidationError('Cloud OAuth start response missing authorizeUrl.');
    }
    return { authorizeUrl, state };
  }

  async completeOAuth(params: CloudCompleteOAuthRpcParams): Promise<CloudCompleteOAuthRpcResult> {
    const startEpoch = this.deps.getAuthEpoch?.() ?? 0;
    this.assertAuthActive(startEpoch);
    if (
      params.provider !== 'github' &&
      params.provider !== 'google' &&
      params.provider !== 'apple'
    ) {
      throw new OrchestratorValidationError(
        `Unsupported OAuth provider: "${String(params.provider)}".`
      );
    }
    const code = params.code.trim();
    if (!code && !params.idToken?.trim()) {
      throw new OrchestratorValidationError('OAuth authorization code or idToken is required.');
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.deps.stateStore.current.serverUrl);
    const raw = await this.deps.httpClient.requestJson<unknown>({
      serverUrl,
      path: '/v1/auth/oauth/complete',
      method: 'POST',
      body: {
        provider: params.provider,
        code,
        ...(params.state?.trim() ? { state: params.state.trim() } : {}),
        ...(params.idToken?.trim() ? { idToken: params.idToken.trim() } : {}),
        deviceId: this.deps.stateStore.getDeviceId(),
        deviceName: this.deps.stateStore.getDeviceName(),
        platform: detectHostPlatform()
      }
    });
    return { status: await this.establishAuthenticatedSession(raw, serverUrl, startEpoch) };
  }

  async createPairToken(): Promise<CloudCreatePairTokenRpcResult> {
    const session = this.deps.httpClient.safeGetCloudSession();
    if (!session) {
      throw new OrchestratorValidationError(
        'CLOUD_UNAUTHENTICATED: Sign in to Fugue Cloud before generating a pairing QR code.'
      );
    }
    const serverUrl = normalizeServerUrl(
      session.serverUrl || this.deps.stateStore.current.serverUrl,
      this.deps.stateStore.current.serverUrl
    );
    const deviceId = this.deps.stateStore.getDeviceId();
    const res = await this.deps.httpClient.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/pair/create',
      method: 'POST',
      body: {
        deviceId,
        targetDeviceId: deviceId
      },
      authenticated: true
    });
    const token =
      (typeof res.token === 'string' && res.token.trim()) ||
      (typeof res.pairingToken === 'string' && res.pairingToken.trim()) ||
      '';
    if (!token) {
      throw new OrchestratorValidationError(
        'Cloud server returned an empty pairing token from /v1/auth/pair/create.'
      );
    }
    const expiresAt =
      typeof res.expiresAt === 'string' && res.expiresAt.trim().length > 0
        ? res.expiresAt.trim()
        : typeof res.expiresAt === 'number' && Number.isFinite(res.expiresAt)
          ? new Date(res.expiresAt).toISOString()
          : new Date(this.deps.stateStore.calibratedNowMs() + 300_000).toISOString();
    const qrPayload = `fugue://pair?server=${encodeURIComponent(serverUrl)}&token=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(deviceId)}`;
    this.deps.setLastError(undefined);
    return {
      token,
      qrPayload,
      expiresAt
    };
  }

  async revokeDevice(params: CloudRevokeDeviceRpcParams): Promise<CloudRevokeDeviceRpcResult> {
    const targetDeviceId = params.targetDeviceId.trim();
    if (!targetDeviceId) {
      throw new OrchestratorValidationError('targetDeviceId is required.');
    }
    if (targetDeviceId === this.deps.stateStore.getDeviceId()) {
      throw new OrchestratorValidationError(
        'Cannot revoke the current active device; use cloud.logout instead.'
      );
    }
    await this.deps.httpClient.requestJson<unknown>({
      path: `/v1/devices/${encodeURIComponent(targetDeviceId)}`,
      method: 'DELETE',
      authenticated: true
    });
    this.deps.removeRemoteDeviceLocally(targetDeviceId);
    await this.deps.refreshRemoteDevicesBestEffort();
    this.deps.setLastError(undefined);
    return {
      ok: true,
      status: await this.deps.buildStatusSnapshot()
    };
  }

  async logout(): Promise<CloudLogoutRpcResult> {
    const existing = this.deps.httpClient.safeGetCloudSession();
    this.deps.bumpAuthEpoch?.();
    this.deps.onLogoutReset();
    this.deps.setLastError(undefined);
    await this.deps.providerVault.clearCloudSession().catch(() => undefined);
    await this.deps.stateStore
      .resetAccountSyncState({
        shouldProceed: () => !this.deps.httpClient.safeGetCloudSession()
      })
      .catch(() => undefined);
    if (existing && !this.deps.isClosed?.()) {
      await this.deps.httpClient
        .requestJson<unknown>({
          serverUrl: existing.serverUrl,
          path: '/v1/auth/logout',
          method: 'POST',
          body: { deviceId: this.deps.stateStore.getDeviceId() },
          bearerToken: existing.accessToken
        })
        .catch(() => undefined);
    }
    return {
      status: await this.deps.buildStatusSnapshot()
    };
  }
}

export type CloudRemoteDevicesUpdater = (devices: CloudDeviceSummary[]) => void;
