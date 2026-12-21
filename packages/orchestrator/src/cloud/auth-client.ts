import { randomUUID } from 'node:crypto';
import type {
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudDeleteAccountRpcResult,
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
  bumpAuthEpoch?: () => number;
  setLastError: (err: string | undefined) => void;
  resetDeltaSupport: () => void;
  clearOutboxOnLogin?: () => void;
  onSameAccountRelogin?: () => void;
  onAccountSwitched?: () => void;
  refreshRemoteDevicesBestEffort: () => Promise<void>;
  removeRemoteDeviceLocally: (deviceId: string) => void;
  ensureRelayConnected: () => Promise<void>;
  onLogoutReset: () => void;
  buildStatusSnapshot: () => Promise<CloudConnectionStatus>;
}

export class CloudAuthClient {
  private readonly deps: CloudAuthClientDeps;
  private loginAttemptSeq = 0;

  constructor(deps: CloudAuthClientDeps) {
    this.deps = deps;
  }

  private assertOpen(): void {
    if (this.deps.isClosed?.()) {
      throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud auth client is closed.');
    }
  }

  private assertAttemptActive(myAttempt: number, expectedEpoch?: number): void {
    this.assertOpen();
    if (this.loginAttemptSeq !== myAttempt) {
      throw new OrchestratorValidationError(
        'CLOUD_AUTH_ABORTED: Authentication superseded by newer login or logout.'
      );
    }
    if (expectedEpoch !== undefined && this.deps.getAuthEpoch && this.deps.getAuthEpoch() !== expectedEpoch) {
      throw new OrchestratorValidationError(
        'CLOUD_AUTH_ABORTED: Authentication superseded by logout or shutdown.'
      );
    }
  }

  async requestEmailCode(
    params: CloudRequestEmailCodeRpcParams
  ): Promise<CloudRequestEmailCodeRpcResult> {
    this.assertOpen();
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new OrchestratorValidationError('A valid email address is required.');
    }
    const serverUrl = normalizeServerUrl(params.serverUrl, this.deps.stateStore.current.serverUrl);
    await this.deps.stateStore.persistMetadata(
      (draft) => { draft.serverUrl = serverUrl; },
      { shouldProceed: () => !this.deps.isClosed?.() }
    );
    this.assertOpen();
    const res = await this.deps.httpClient.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/email/request-code',
      method: 'POST',
      body: { email }
    });
    this.assertOpen();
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

  private isAttemptActive(myAttempt: number, expectedEpoch: number): boolean {
    if (this.deps.isClosed?.()) return false;
    if (this.loginAttemptSeq !== myAttempt) return false;
    return !this.deps.getAuthEpoch || this.deps.getAuthEpoch() === expectedEpoch;
  }

  private async establishAuthenticatedSession(
    raw: unknown,
    serverUrl: string,
    myAttempt: number,
    startEpoch: number
  ): Promise<CloudConnectionStatus> {
    this.assertAttemptActive(myAttempt, startEpoch);
    const vaultState = this.deps.providerVault.getVaultState();
    if (vaultState === 'locked' || vaultState === 'corrupt') {
      throw new OrchestratorValidationError(
        `VAULT_${vaultState.toUpperCase()}: Local provider vault is ${vaultState}; cannot persist cloud session.`
      );
    }
    const session = extractCloudAuthSession(raw, serverUrl);
    const commitEpoch = this.deps.bumpAuthEpoch ? this.deps.bumpAuthEpoch() : startEpoch;
    const shouldProceed = () => this.isAttemptActive(myAttempt, commitEpoch);

    const prevSession = this.deps.httpClient.safeGetCloudSession();
    const prevUserId = prevSession?.user.userId ?? this.deps.stateStore.current.lastAccountUserId;
    const needsAccountReset =
      (prevUserId !== undefined && prevUserId !== session.user.userId) ||
      (!prevSession && this.deps.stateStore.hasAccountSyncData());

    this.deps.resetDeltaSupport();
    if (needsAccountReset) {
      this.deps.onAccountSwitched?.();
      await this.deps.stateStore.resetAccountSyncState({ shouldProceed });
      this.assertAttemptActive(myAttempt, commitEpoch);
    } else if (this.deps.onSameAccountRelogin) {
      this.deps.onSameAccountRelogin();
    } else {
      this.deps.clearOutboxOnLogin?.();
    }

    await this.deps.providerVault.setCloudSession(session, { shouldProceed });
    this.assertAttemptActive(myAttempt, commitEpoch);
    await this.deps.stateStore.persistMetadata(
      (draft) => {
        draft.serverUrl = serverUrl;
        draft.lastAccountUserId = session.user.userId;
      },
      { shouldProceed }
    );
    this.assertAttemptActive(myAttempt, commitEpoch);
    this.deps.setLastError(undefined);
    await this.deps.httpClient.calibrateClock(serverUrl);
    this.assertAttemptActive(myAttempt, commitEpoch);
    await this.deps.refreshRemoteDevicesBestEffort();
    this.assertAttemptActive(myAttempt, commitEpoch);
    if (this.deps.stateStore.isHostRelayEnabled()) {
      await this.deps.ensureRelayConnected().catch((err) => {
        if (this.isAttemptActive(myAttempt, commitEpoch)) {
          this.deps.setLastError(err instanceof Error ? err.message : String(err));
        }
      });
      this.assertAttemptActive(myAttempt, commitEpoch);
    }
    const status = await this.deps.buildStatusSnapshot();
    this.assertAttemptActive(myAttempt, commitEpoch);
    return status;
  }

  async verifyEmail(params: CloudVerifyEmailRpcParams): Promise<CloudVerifyEmailRpcResult> {
    const myAttempt = ++this.loginAttemptSeq;
    const startEpoch = this.deps.getAuthEpoch?.() ?? 0;
    this.assertAttemptActive(myAttempt, startEpoch);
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
    return { status: await this.establishAuthenticatedSession(raw, serverUrl, myAttempt, startEpoch) };
  }

  async startOAuth(params: CloudStartOAuthRpcParams): Promise<CloudStartOAuthRpcResult> {
    this.assertOpen();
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
    await this.deps.stateStore.persistMetadata(
      (draft) => { draft.serverUrl = serverUrl; },
      { shouldProceed: () => !this.deps.isClosed?.() }
    );
    this.assertOpen();
    const res = await this.deps.httpClient.requestJson<Record<string, unknown>>({
      serverUrl,
      path: '/v1/auth/oauth/start',
      method: 'POST',
      body: {
        provider: params.provider,
        deviceId: this.deps.stateStore.getDeviceId()
      }
    });
    this.assertOpen();
    const authorizeUrl = typeof res.authorizeUrl === 'string' ? res.authorizeUrl.trim() : '';
    const state = typeof res.state === 'string' ? res.state.trim() : randomUUID();
    if (!authorizeUrl) {
      throw new OrchestratorValidationError('Cloud OAuth start response missing authorizeUrl.');
    }
    return { authorizeUrl, state };
  }

  async completeOAuth(params: CloudCompleteOAuthRpcParams): Promise<CloudCompleteOAuthRpcResult> {
    const myAttempt = ++this.loginAttemptSeq;
    const startEpoch = this.deps.getAuthEpoch?.() ?? 0;
    this.assertAttemptActive(myAttempt, startEpoch);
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
    return { status: await this.establishAuthenticatedSession(raw, serverUrl, myAttempt, startEpoch) };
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
    const startEpoch = this.deps.getAuthEpoch?.() ?? 0;
    const startUserId = this.deps.httpClient.safeGetCloudSession()?.user.userId;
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
    const isSameSession = () =>
      !this.deps.isClosed?.() &&
      (!this.deps.getAuthEpoch || this.deps.getAuthEpoch() === startEpoch) &&
      startUserId !== undefined &&
      this.deps.httpClient.safeGetCloudSession()?.user.userId === startUserId;
    if (isSameSession()) {
      this.deps.removeRemoteDeviceLocally(targetDeviceId);
      await this.deps.refreshRemoteDevicesBestEffort();
      if (isSameSession()) {
        this.deps.setLastError(undefined);
      }
    }
    return {
      ok: true,
      status: await this.deps.buildStatusSnapshot()
    };
  }

  private async clearLocalAccountState(): Promise<void> {
    this.loginAttemptSeq += 1;
    const epoch = this.deps.bumpAuthEpoch
      ? this.deps.bumpAuthEpoch()
      : (this.deps.getAuthEpoch?.() ?? 0);
    this.deps.onLogoutReset();
    this.deps.setLastError(undefined);
    const canCommit = () =>
      !this.deps.isClosed?.() &&
      (!this.deps.getAuthEpoch || this.deps.getAuthEpoch() === epoch);
    await Promise.all([
      this.deps.providerVault.clearCloudSession({ shouldProceed: canCommit }).catch(() => undefined),
      this.deps.stateStore.resetAccountSyncState({ shouldProceed: canCommit }).catch(() => undefined)
    ]);
  }

  async logout(): Promise<CloudLogoutRpcResult> {
    if (this.deps.isClosed?.()) {
      return { status: await this.deps.buildStatusSnapshot() };
    }
    const vaultState = this.deps.providerVault.getVaultState();
    if (vaultState === 'locked' || vaultState === 'corrupt') {
      throw new OrchestratorValidationError(
        `VAULT_${vaultState.toUpperCase()}: Local provider vault is ${vaultState}; cannot clear cloud session.`
      );
    }
    const existing = this.deps.httpClient.safeGetCloudSession();
    await this.clearLocalAccountState();
    if (existing && !this.deps.isClosed?.()) {
      await this.deps.httpClient
        .requestJson<unknown>({
          serverUrl: existing.serverUrl,
          path: '/v1/auth/logout',
          method: 'POST',
          body: {
            deviceId: this.deps.stateStore.getDeviceId(),
            ...(existing.refreshToken ? { refreshToken: existing.refreshToken } : {})
          },
          bearerToken: existing.accessToken
        })
        .catch(() => undefined);
    }
    return { status: await this.deps.buildStatusSnapshot() };
  }

  async deleteAccount(): Promise<CloudDeleteAccountRpcResult> {
    this.assertOpen();
    const vaultState = this.deps.providerVault.getVaultState();
    if (vaultState === 'locked' || vaultState === 'corrupt') {
      throw new OrchestratorValidationError(
        `VAULT_${vaultState.toUpperCase()}: Local provider vault is ${vaultState}; cannot delete cloud account.`
      );
    }
    const existing = this.deps.httpClient.safeGetCloudSession();
    if (!existing) {
      throw new OrchestratorValidationError(
        'CLOUD_UNAUTHENTICATED: Sign in to Fugue Cloud before deleting your account.'
      );
    }
    await this.deps.httpClient.requestJson<unknown>({
      serverUrl: existing.serverUrl,
      path: '/v1/account',
      method: 'DELETE',
      authenticated: true
    });
    await this.clearLocalAccountState();
    return {
      ok: true,
      status: await this.deps.buildStatusSnapshot()
    };
  }
}

export type CloudRemoteDevicesUpdater = (devices: CloudDeviceSummary[]) => void;
