import type {
  CloudAuthProvider,
  CloudAuthSession,
  CloudClockSyncResponse,
  CloudDeviceEngineCapability,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudUserProfile
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { CloudStateStore } from './state-store.js';
import {
  CloudHttpStatusError,
  isRecord,
  normalizeServerUrl,
  VALID_DEVICE_PLATFORMS,
  type CloudFetchLike
} from './types.js';

export function extractCloudAuthSession(raw: unknown, serverUrl: string): CloudAuthSession {
  const root = isRecord(raw) && isRecord(raw.session) ? raw.session : raw;
  if (!isRecord(root)) {
    throw new OrchestratorValidationError('Cloud server returned an invalid auth session payload.');
  }
  const accessToken = typeof root.accessToken === 'string' ? root.accessToken.trim() : '';
  const refreshToken =
    typeof root.refreshToken === 'string' ? root.refreshToken.trim() : accessToken;
  const expiresAt =
    typeof root.expiresAt === 'number' && Number.isFinite(root.expiresAt)
      ? root.expiresAt
      : Date.now() + 7 * 24 * 60 * 60 * 1000;
  const rawUser = isRecord(root.user) ? root.user : undefined;
  if (!accessToken || !rawUser || typeof rawUser.userId !== 'string') {
    throw new OrchestratorValidationError(
      'Cloud auth response is missing accessToken or user profile.'
    );
  }
  const providers: CloudAuthProvider[] = Array.isArray(rawUser.providers)
    ? rawUser.providers.filter(
        (p): p is CloudAuthProvider =>
          p === 'email' || p === 'github' || p === 'google' || p === 'apple'
      )
    : ['email'];
  const email = typeof rawUser.email === 'string' ? rawUser.email.trim() : '';
  const user: CloudUserProfile = {
    userId: rawUser.userId.trim(),
    email,
    displayName:
      typeof rawUser.displayName === 'string' && rawUser.displayName.trim().length > 0
        ? rawUser.displayName.trim()
        : email || rawUser.userId.trim(),
    ...(typeof rawUser.avatarUrl === 'string' && rawUser.avatarUrl.trim().length > 0
      ? { avatarUrl: rawUser.avatarUrl.trim() }
      : {}),
    providers,
    createdAt:
      typeof rawUser.createdAt === 'number' && Number.isFinite(rawUser.createdAt)
        ? rawUser.createdAt
        : Date.now()
  };
  return {
    accessToken,
    refreshToken,
    expiresAt,
    serverUrl,
    user
  };
}

export function normalizeRemoteDeviceSummary(raw: unknown): CloudDeviceSummary | undefined {
  if (!isRecord(raw) || typeof raw.deviceId !== 'string' || !raw.deviceId.trim()) {
    return undefined;
  }
  const rawPlatform = typeof raw.platform === 'string' ? raw.platform.trim() : 'web';
  const platform: CloudDevicePlatform = VALID_DEVICE_PLATFORMS.has(rawPlatform)
    ? (rawPlatform as CloudDevicePlatform)
    : 'web';
  return {
    deviceId: raw.deviceId.trim(),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.deviceId.trim(),
    platform,
    isHostNode: raw.isHostNode === true,
    online: raw.online === true,
    lastSeenAt:
      typeof raw.lastSeenAt === 'number' && Number.isFinite(raw.lastSeenAt)
        ? raw.lastSeenAt
        : Date.now(),
    activeRunCount:
      typeof raw.activeRunCount === 'number' && Number.isFinite(raw.activeRunCount)
        ? Math.max(0, Math.floor(raw.activeRunCount))
        : 0,
    engines: Array.isArray(raw.engines) ? (raw.engines as CloudDeviceEngineCapability[]) : [],
    ...(typeof raw.appVersion === 'string' && raw.appVersion.trim()
      ? { appVersion: raw.appVersion.trim() }
      : {}),
    ...(typeof raw.e2eeEnabled === 'boolean' ? { e2eeEnabled: raw.e2eeEnabled } : {})
  };
}

export class CloudHttpClient {
  private readonly providerVault: LocalProviderVault;
  private readonly stateStore: CloudStateStore;
  private readonly fetchImpl: CloudFetchLike;
  private readonly nowFn: () => number;
  private readonly isClosedFn?: () => boolean;
  private readonly getAuthEpochFn?: () => number;
  private inFlightRefresh?: {
    epoch: number;
    userId: string;
    refreshToken: string;
    promise: Promise<CloudAuthSession>;
  };

  constructor(options: {
    providerVault: LocalProviderVault;
    stateStore: CloudStateStore;
    fetchImpl: CloudFetchLike;
    nowFn: () => number;
    isClosed?: () => boolean;
    getAuthEpoch?: () => number;
  }) {
    this.providerVault = options.providerVault;
    this.stateStore = options.stateStore;
    this.fetchImpl = options.fetchImpl;
    this.nowFn = options.nowFn;
    this.isClosedFn = options.isClosed;
    this.getAuthEpochFn = options.getAuthEpoch;
  }

  private isRefreshStillValid(session: CloudAuthSession, startEpoch: number): boolean {
    if (this.isClosedFn?.()) return false;
    if (this.getAuthEpochFn && this.getAuthEpochFn() !== startEpoch) return false;
    const live = this.safeGetCloudSession();
    return Boolean(
      live &&
        live.refreshToken === session.refreshToken &&
        live.user.userId === session.user.userId
    );
  }

  safeGetCloudSession(): CloudAuthSession | undefined {
    try {
      return this.providerVault.getCloudSession();
    } catch {
      return undefined;
    }
  }

  private resolveRotatedOrFallback(session: CloudAuthSession, startEpoch: number): CloudAuthSession {
    const live = this.safeGetCloudSession();
    if (
      !this.isClosedFn?.() &&
      (!this.getAuthEpochFn || this.getAuthEpochFn() === startEpoch) &&
      live &&
      live.user?.userId === session.user?.userId &&
      live.refreshToken !== session.refreshToken
    ) {
      return live;
    }
    return session;
  }

  async tryRefreshSession(session: CloudAuthSession): Promise<CloudAuthSession> {
    const startEpoch = this.getAuthEpochFn?.() ?? 0;
    if (!this.isRefreshStillValid(session, startEpoch)) {
      return this.resolveRotatedOrFallback(session, startEpoch);
    }
    const userId = session.user?.userId ?? '';
    const existing = this.inFlightRefresh;
    if (
      existing &&
      existing.epoch === startEpoch &&
      existing.userId === userId &&
      existing.refreshToken === session.refreshToken
    ) {
      return existing.promise;
    }

    const promise = (async (): Promise<CloudAuthSession> => {
      try {
        const res = await this.fetchImpl(`${normalizeServerUrl(session.serverUrl)}/v1/auth/refresh`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Accept-Encoding': 'gzip',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            refreshToken: session.refreshToken,
            deviceId: this.stateStore.getDeviceId()
          })
        });
        if (!res.ok || !this.isRefreshStillValid(session, startEpoch)) {
          return this.resolveRotatedOrFallback(session, startEpoch);
        }
        const next = extractCloudAuthSession(await res.json(), session.serverUrl);
        if (!this.isRefreshStillValid(session, startEpoch)) {
          return this.resolveRotatedOrFallback(session, startEpoch);
        }
        await this.providerVault.setCloudSession(next, {
          shouldProceed: () => this.isRefreshStillValid(session, startEpoch)
        });
        return this.isRefreshStillValid(next, startEpoch)
          ? next
          : this.resolveRotatedOrFallback(session, startEpoch);
      } catch {
        return this.resolveRotatedOrFallback(session, startEpoch);
      }
    })().finally(() => {
      if (this.inFlightRefresh?.promise === promise) {
        this.inFlightRefresh = undefined;
      }
    });

    this.inFlightRefresh = { epoch: startEpoch, userId, refreshToken: session.refreshToken, promise };
    return promise;
  }

  async requestJson<T>(params: {
    serverUrl?: string;
    path: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    authenticated?: boolean;
    bearerToken?: string;
  }): Promise<T> {
    const startEpoch = this.getAuthEpochFn?.() ?? 0;
    const session = this.safeGetCloudSession();
    let activeSession = session;
    let proactivelyRefreshed = false;
    const baseUrl = normalizeServerUrl(
      params.serverUrl ?? session?.serverUrl ?? this.stateStore.current.serverUrl,
      this.stateStore.current.serverUrl
    );
    let accessToken = params.bearerToken ?? session?.accessToken;

    if (params.authenticated) {
      if (this.isClosedFn?.()) throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud HTTP client is closed.');
      if (!activeSession) throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Sign in to Fugue Cloud first.');
      if (this.nowFn() >= activeSession.expiresAt - 60_000 && activeSession.refreshToken) {
        const refreshed = await this.tryRefreshSession(activeSession);
        if (this.isClosedFn?.()) throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud HTTP client is closed.');
        const currentAfterRefresh = this.safeGetCloudSession();
        if (
          (this.getAuthEpochFn && this.getAuthEpochFn() !== startEpoch) ||
          !currentAfterRefresh ||
          currentAfterRefresh.user?.userId !== activeSession.user?.userId
        ) {
          throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Cloud session ended during token refresh.');
        }
        activeSession = refreshed;
        accessToken = refreshed.accessToken;
        proactivelyRefreshed = true;
      }
    }

    const doFetch = async (token?: string) =>
      this.fetchImpl(`${baseUrl}${params.path}`, {
        method: params.method,
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip',
          ...(params.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {})
      });

    const t0 = this.nowFn();
    let res = await doFetch(params.authenticated || params.bearerToken ? accessToken : undefined);
    const canRetry401Refresh =
      Boolean(activeSession?.refreshToken) &&
      (!proactivelyRefreshed || activeSession?.refreshToken !== session?.refreshToken);
    if (res.status === 401 && params.authenticated && activeSession && canRetry401Refresh) {
      if (this.isClosedFn?.()) throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud HTTP client is closed.');
      const currentBefore401Refresh = this.safeGetCloudSession();
      if (
        (this.getAuthEpochFn && this.getAuthEpochFn() !== startEpoch) ||
        !currentBefore401Refresh ||
        currentBefore401Refresh.user?.userId !== activeSession.user?.userId
      ) {
        throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Cloud session changed before 401 token refresh.');
      }
      const refreshed = await this.tryRefreshSession(activeSession);
      if (this.isClosedFn?.()) throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud HTTP client is closed.');
      const currentAfter401Refresh = this.safeGetCloudSession();
      if (
        (this.getAuthEpochFn && this.getAuthEpochFn() !== startEpoch) ||
        !currentAfter401Refresh ||
        currentAfter401Refresh.user?.userId !== activeSession.user?.userId
      ) {
        throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Cloud session ended during token refresh.');
      }
      res = await doFetch(refreshed.accessToken);
    }
    const t1 = this.nowFn();

    if (!res.ok) {
      const rawErrText = await res.text().catch(() => '');
      let errMsg = `Cloud HTTP ${res.status}`;
      let errCode: string | undefined;
      let errMaxBytes: number | undefined;
      if (rawErrText) {
        try {
          const parsedErr = JSON.parse(rawErrText) as {
            error?: unknown;
            code?: unknown;
            message?: unknown;
            maxBytes?: unknown;
          };
          if (isRecord(parsedErr.error)) {
            if (typeof parsedErr.error.code === 'string') errCode = parsedErr.error.code;
            if (typeof parsedErr.error.maxBytes === 'number' && Number.isFinite(parsedErr.error.maxBytes)) {
              errMaxBytes = parsedErr.error.maxBytes;
            }
          } else if (typeof parsedErr.error === 'string') {
            errCode = parsedErr.error;
          }
          if (errCode === undefined && typeof parsedErr.code === 'string') {
            errCode = parsedErr.code;
          }
          if (
            errMaxBytes === undefined &&
            typeof parsedErr.maxBytes === 'number' &&
            Number.isFinite(parsedErr.maxBytes)
          ) {
            errMaxBytes = parsedErr.maxBytes;
          }
          const extracted =
            typeof parsedErr.message === 'string'
              ? parsedErr.message
              : typeof parsedErr.error === 'string'
                ? parsedErr.error
                : isRecord(parsedErr.error) && typeof parsedErr.error.message === 'string'
                  ? parsedErr.error.message
                  : errCode ?? rawErrText.slice(0, 240);
          errMsg = `${errMsg}: ${extracted}`;
        } catch {
          errMsg = `${errMsg}: ${rawErrText.slice(0, 240)}`;
        }
      }
      throw new CloudHttpStatusError(res.status, errMsg, {
        ...(errCode !== undefined ? { code: errCode } : {}),
        ...(errMaxBytes !== undefined ? { maxBytes: errMaxBytes } : {})
      });
    }

    const json = (await res.json()) as T;
    if (
      isRecord(json) &&
      typeof json.serverTimeMs === 'number' &&
      !this.isClosedFn?.() &&
      (!this.getAuthEpochFn || this.getAuthEpochFn() === startEpoch)
    ) {
      this.stateStore.updateClockOffsetFromServerTime(json.serverTimeMs, t0 + (t1 - t0) / 2);
    }
    return json;
  }

  async calibrateClock(serverUrl?: string): Promise<number> {
    const startEpoch = this.getAuthEpochFn?.() ?? 0;
    const isStillCurrent = (): boolean =>
      !this.isClosedFn?.() && (!this.getAuthEpochFn || this.getAuthEpochFn() === startEpoch);
    const t0 = this.nowFn();
    try {
      const res = await this.requestJson<CloudClockSyncResponse>({
        ...(serverUrl ? { serverUrl } : {}),
        path: '/v1/time',
        method: 'GET',
        authenticated: Boolean(this.safeGetCloudSession())
      });
      const t1 = this.nowFn();
      if (isRecord(res) && typeof res.serverTimeMs === 'number' && isStillCurrent()) {
        const midpoint = t0 + (t1 - t0) / 2;
        this.stateStore.updateClockOffsetFromServerTime(res.serverTimeMs, midpoint);
        await this.stateStore.persistMetadata(
          (draft) => {
            if (!isStillCurrent()) return;
            draft.clockOffsetMs = this.stateStore.getClockOffsetMs();
          },
          { shouldProceed: isStillCurrent }
        );
      }
    } catch {
      // Offline or v0.7.0 server without /v1/time: retain last calibrated offset.
    }
    return this.stateStore.getClockOffsetMs();
  }

  async fetchRemoteDevicesBestEffort(): Promise<CloudDeviceSummary[] | undefined> {
    const session = this.safeGetCloudSession();
    if (!session) {
      return undefined;
    }
    try {
      const raw = await this.requestJson<unknown>({
        path: '/v1/devices',
        method: 'GET',
        authenticated: true
      });
      const list = Array.isArray(raw)
        ? raw
        : isRecord(raw) && Array.isArray(raw.devices)
          ? raw.devices
          : undefined;
      if (list) {
        return list
          .map(normalizeRemoteDeviceSummary)
          .filter((d): d is CloudDeviceSummary => d !== undefined);
      }
    } catch {
      // Keep last known presence list when offline or relay-only.
    }
    return undefined;
  }
}
