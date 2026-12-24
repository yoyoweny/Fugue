import type {
  CloudAuthProvider,
  CloudAuthSession,
  CloudClockSyncResponse,
  CloudDeltaPullResponse,
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudPushTokenRegistration,
  CloudSyncPullResponse,
  CloudSyncPushRequest,
  CloudSyncPushResponse
} from '@fugue/protocol';
import { MOBILE_APP_VERSION, type AndroidReleaseUpdateInfo } from '../mobile-types';
import type { CloudApiClientOptions, MobileFetchLike, MobileFetchResponseLike } from './types';
import { normalizeCloudServerUrl } from './url-pairing';

const GITHUB_LATEST_RELEASE_URL = 'https://api.github.com/repos/yoyoweny/Fugue/releases/latest';

export class CloudApiClient {
  private serverUrl: string;
  private readonly fetchImpl: MobileFetchLike;

  constructor(options?: CloudApiClientOptions) {
    this.serverUrl = normalizeCloudServerUrl(options?.serverUrl);
    this.fetchImpl =
      options?.fetchImpl ?? ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  setServerUrl(serverUrl: string): void {
    this.serverUrl = normalizeCloudServerUrl(serverUrl);
  }

  private async requestJson<T>(
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'DELETE';
      accessToken?: string;
      body?: unknown;
    } = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json'
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.accessToken) {
      headers.Authorization = `Bearer ${options.accessToken}`;
    }

    const res = await this.fetchImpl(`${this.serverUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    });

    if (!res.ok) {
      let detail = `${res.status}`;
      try {
        const errBody = await res.text();
        if (errBody) {
          detail = `${res.status}: ${errBody.slice(0, 240)}`;
        }
      } catch {
        // Ignore secondary text read errors.
      }
      throw Object.assign(new Error(`Cloud request ${path} failed (${detail})`), { status: res.status });
    }
    if (res.status === 204) {
      return undefined as T;
    }
    if (typeof res.text === 'function') {
      const rawText = await res.text();
      if (!rawText.trim()) {
        return undefined as T;
      }
      return JSON.parse(rawText) as T;
    }
    return (await res.json()) as T;
  }

  async getServerTime(
    nowFn: () => number = Date.now
  ): Promise<{ serverTimeMs: number; rttMs: number; midpointLocalMs: number }> {
    const t0 = nowFn();
    const res = await this.requestJson<CloudClockSyncResponse>('/v1/time', { method: 'GET' });
    const t1 = nowFn();
    const rttMs = Math.max(0, t1 - t0);
    return {
      serverTimeMs: res.serverTimeMs,
      rttMs,
      midpointLocalMs: t0 + rttMs / 2
    };
  }

  async pushDelta(
    accessToken: string,
    request: CloudDeltaPushRequest
  ): Promise<CloudDeltaPushResponse> {
    return this.requestJson<CloudDeltaPushResponse>('/v1/delta/push', {
      method: 'POST',
      accessToken,
      body: request
    });
  }

  async pullDelta(
    accessToken: string,
    afterSeq: number,
    limit = 200
  ): Promise<CloudDeltaPullResponse> {
    const safeAfter = Math.max(0, Math.floor(afterSeq));
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    return this.requestJson<CloudDeltaPullResponse>(
      `/v1/delta/pull?afterSeq=${safeAfter}&limit=${safeLimit}`,
      { method: 'GET', accessToken }
    );
  }

  async revokeDevice(
    accessToken: string,
    targetDeviceId: string
  ): Promise<{ ok: boolean; deviceId?: string }> {
    return this.requestJson<{ ok: boolean; deviceId?: string }>(
      `/v1/devices/${encodeURIComponent(targetDeviceId.trim())}`,
      { method: 'DELETE', accessToken }
    );
  }

  async requestEmailCode(
    email: string
  ): Promise<{ ok: boolean; expiresInSec: number; devCodeHint?: string }> {
    return this.requestJson('/v1/auth/email/request-code', {
      method: 'POST',
      body: { email: email.trim() }
    });
  }

  async verifyEmailLogin(params: {
    email: string;
    code?: string;
    password?: string;
    displayName?: string;
    deviceId?: string;
    deviceName?: string;
    platform?: CloudDevicePlatform;
  }): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/email/verify',
      {
        method: 'POST',
        body: {
          email: params.email.trim().toLowerCase(),
          ...(params.code?.trim() ? { code: params.code.trim() } : {}),
          ...(params.password ? { password: params.password } : {}),
          ...(params.displayName?.trim() ? { displayName: params.displayName.trim() } : {}),
          ...(params.deviceId ? { deviceId: params.deviceId } : {}),
          ...(params.deviceName ? { deviceName: params.deviceName } : {}),
          ...(params.platform ? { platform: params.platform } : {})
        }
      }
    );
    const session = 'session' in raw ? raw.session : raw;
    return { ...session, serverUrl: session.serverUrl || this.serverUrl };
  }

  async startOAuth(
    provider: Exclude<CloudAuthProvider, 'email'>
  ): Promise<{ authorizeUrl: string; state: string }> {
    return this.requestJson('/v1/auth/oauth/start', {
      method: 'POST',
      body: { provider }
    });
  }

  async completeOAuth(params: {
    provider: Exclude<CloudAuthProvider, 'email'>;
    code: string;
    state?: string;
    idToken?: string;
    displayName?: string;
    deviceId?: string;
    deviceName?: string;
    platform?: CloudDevicePlatform;
  }): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/oauth/complete',
      { method: 'POST', body: params }
    );
    const session = 'session' in raw ? raw.session : raw;
    return { ...session, serverUrl: session.serverUrl || this.serverUrl };
  }

  async refreshSession(refreshToken: string): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/refresh',
      { method: 'POST', body: { refreshToken } }
    );
    const session = 'session' in raw ? raw.session : raw;
    return { ...session, serverUrl: session.serverUrl || this.serverUrl };
  }

  async logout(accessToken: string, deviceId?: string, refreshToken?: string): Promise<void> {
    await this.requestJson('/v1/auth/logout', {
      method: 'POST',
      accessToken,
      body: {
        ...(deviceId ? { deviceId } : {}),
        ...(refreshToken ? { refreshToken } : {})
      }
    });
  }

  async deleteAccount(accessToken: string): Promise<void> {
    await this.requestJson<unknown>('/v1/account', {
      method: 'DELETE',
      accessToken
    });
  }

  async listDevices(accessToken: string): Promise<CloudDeviceSummary[]> {
    const raw = await this.requestJson<CloudDeviceSummary[] | { devices: CloudDeviceSummary[] }>(
      '/v1/devices',
      { method: 'GET', accessToken }
    );
    return Array.isArray(raw) ? raw : (raw?.devices ?? []);
  }

  async redeemPairingToken(
    pairingToken: string,
    deviceName: string,
    options?: { deviceId?: string; platform?: CloudDevicePlatform }
  ): Promise<CloudAuthSession> {
    const raw = await this.requestJson<CloudAuthSession | { session: CloudAuthSession }>(
      '/v1/auth/pair/redeem',
      {
        method: 'POST',
        body: {
          pairingToken,
          deviceName,
          ...(options?.deviceId ? { deviceId: options.deviceId } : {}),
          ...(options?.platform ? { platform: options.platform } : {})
        }
      }
    );
    const session = 'session' in raw ? raw.session : raw;
    return { ...session, serverUrl: session.serverUrl || this.serverUrl };
  }

  async pullSyncEnvelopes(accessToken: string): Promise<CloudSyncPullResponse> {
    return this.requestJson<CloudSyncPullResponse>('/v1/sync', { method: 'GET', accessToken });
  }

  async pushSyncEnvelope(
    accessToken: string,
    payload: CloudSyncPushRequest
  ): Promise<CloudSyncPushResponse> {
    return this.requestJson<CloudSyncPushResponse>('/v1/sync', {
      method: 'POST',
      accessToken,
      body: payload
    });
  }

  async registerPushToken(
    accessToken: string,
    registration: CloudPushTokenRegistration
  ): Promise<{ ok: boolean }> {
    return this.requestJson<{ ok: boolean }>('/v1/push/register', {
      method: 'POST',
      accessToken,
      body: registration
    });
  }
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver {
  const noBuild = raw.trim().replace(/^v/i, '').split('+')[0] ?? '0.0.0';
  const dashIdx = noBuild.indexOf('-');
  const coreStr = dashIdx >= 0 ? noBuild.slice(0, dashIdx) : noBuild;
  const preStr = dashIdx >= 0 ? noBuild.slice(dashIdx + 1).trim() : '';
  const parts = coreStr.split('.');
  const major = Number.parseInt(parts[0] ?? '0', 10);
  const minor = Number.parseInt(parts[1] ?? '0', 10);
  const patch = Number.parseInt(parts[2] ?? '0', 10);
  return {
    major: Number.isFinite(major) ? major : 0,
    minor: Number.isFinite(minor) ? minor : 0,
    patch: Number.isFinite(patch) ? patch : 0,
    prerelease: preStr ? preStr.split('.').filter(Boolean) : []
  };
}

export function compareSemverVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    const aNum = /^\d+$/.test(idA);
    const bNum = /^\d+$/.test(idB);
    if (aNum && bNum) {
      const nA = Number.parseInt(idA, 10);
      const nB = Number.parseInt(idB, 10);
      if (nA !== nB) return nA > nB ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (idA !== idB) {
      return idA > idB ? 1 : -1;
    }
  }
  return 0;
}

function extractSha256Hex(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/\b([0-9a-f]{64})\b/i);
  return match?.[1]?.toLowerCase();
}

export async function checkGitHubAndroidRelease(
  currentVersion: string = MOBILE_APP_VERSION,
  fetchImpl?: MobileFetchLike
): Promise<AndroidReleaseUpdateInfo> {
  const fetcher: MobileFetchLike =
    fetchImpl ?? ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
  const cleanCurrent = currentVersion.trim().replace(/^v/i, '') || MOBILE_APP_VERSION;

  const res = await fetcher(GITHUB_LATEST_RELEASE_URL, {
    method: 'GET',
    headers: { Accept: 'application/vnd.github+json' }
  });

  if (!res.ok) {
    throw new Error(`GitHub release check failed (${res.status})`);
  }

  const data = (await res.json()) as {
    tag_name?: string;
    html_url?: string;
    body?: string;
    assets?: Array<{
      name?: string;
      browser_download_url?: string;
      size?: number;
      content_type?: string;
      digest?: string;
    }>;
  };

  const latestRaw = (data.tag_name ?? cleanCurrent).trim().replace(/^v/i, '');
  const hasUpdate = compareSemverVersions(latestRaw, cleanCurrent) > 0;
  const assets = data.assets ?? [];
  const apkAsset = assets.find(
    (asset) =>
      typeof asset.browser_download_url === 'string' &&
      asset.browser_download_url.startsWith('https://') &&
      ((asset.name ?? '').toLowerCase().endsWith('.apk') ||
        asset.content_type === 'application/vnd.android.package-archive')
  );

  let apkSha256 = extractSha256Hex(apkAsset?.digest);
  if (!apkSha256 && apkAsset?.name) {
    const expectedShaName = `${apkAsset.name.toLowerCase()}.sha256`;
    const isHttpsShaAsset = (asset: (typeof assets)[number]): boolean =>
      typeof asset.browser_download_url === 'string' &&
      asset.browser_download_url.startsWith('https://');
    const shaAsset =
      assets.find(
        (asset) => isHttpsShaAsset(asset) && (asset.name ?? '').toLowerCase() === expectedShaName
      ) ??
      assets.find(
        (asset) => isHttpsShaAsset(asset) && (asset.name ?? '').toLowerCase().endsWith('.apk.sha256')
      );
    if (shaAsset?.browser_download_url) {
      try {
        const shaRes = await fetcher(shaAsset.browser_download_url, { method: 'GET' });
        if (shaRes.ok) {
          apkSha256 = extractSha256Hex(await shaRes.text());
        }
      } catch {
        // Companion .sha256 fetch failed; handled fail-closed below.
      }
    }
  }

  const verifiedApkReady = Boolean(apkAsset?.browser_download_url && apkSha256);
  const rawReleaseUrl = typeof data.html_url === 'string' ? data.html_url.trim() : '';
  const releaseUrl = /^https:\/\//i.test(rawReleaseUrl)
    ? rawReleaseUrl
    : 'https://github.com/yoyoweny/Fugue/releases';

  return {
    hasUpdate,
    currentVersion: cleanCurrent,
    latestVersion: latestRaw,
    ...(verifiedApkReady && apkAsset?.browser_download_url
      ? { apkDownloadUrl: apkAsset.browser_download_url }
      : {}),
    ...(verifiedApkReady && typeof apkAsset?.size === 'number' && Number.isFinite(apkAsset.size)
      ? { apkSizeBytes: apkAsset.size }
      : {}),
    ...(verifiedApkReady && apkSha256 ? { apkSha256 } : {}),
    releaseUrl,
    ...(typeof data.body === 'string' && data.body.trim()
      ? { releaseNotes: data.body.trim() }
      : {})
  };
}
