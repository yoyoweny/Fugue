import type { CloudAuthProvider, CloudAuthSession, CloudDeviceSummary } from '@fugue/protocol';
import { trackSyncPaired } from '../core/mobile-diagnostics';
import {
  MOBILE_APP_VERSION,
  POCKET_DIRECT_NODE_ID,
  type AndroidReleaseUpdateInfo
} from '../core/mobile-types';
import {
  checkGitHubAndroidRelease,
  normalizeCloudServerUrl,
  parseDesktopPairingQr,
  parseLanPairingUri
} from '../core/relay';
import { enqueueAtomicAccountDiskWipe, wipeStoreAccountStateInMemory } from './account-cleanup';
import { sortDevicesOnlineFirst } from './selectors';
import { STORAGE_AUTH_KEY } from './storage-secrets';
import type { MobileStoreInternals } from './types';

export function applyAuthSession(store: MobileStoreInternals, session: CloudAuthSession): void {
  const normalizedServer = normalizeCloudServerUrl(session.serverUrl || store.snapshot.serverUrl);
  const prevUserId = store.snapshot.authSession?.user?.userId ?? store.lastAccountUserId;
  const switchedAccount = Boolean(prevUserId && prevUserId !== session.user.userId);
  let resetPatch = {};
  if (switchedAccount) {
    resetPatch = wipeStoreAccountStateInMemory(store, { mode: 'account_switch' });
    void enqueueAtomicAccountDiskWipe(store, { preserveLastAccountUserId: session.user.userId });
  } else {
    store.authEpoch += 1;
  }
  store.lastAccountUserId = session.user.userId;
  store.cloudApi.setServerUrl(normalizedServer);
  store.recordLog('auth', 'info', `Signed in as ${session.user.email}`);
  store.updateSnapshot({
    ...resetPatch,
    onboardingDismissed: true,
    serverUrl: normalizedServer,
    authSession: {
      ...session,
      serverUrl: normalizedServer
    },
    lastUiError: undefined,
    lastBannerError: undefined
  });
  store.relayClient.connect(normalizedServer, session.accessToken);
}

export async function loginStoreWithEmail(
  store: MobileStoreInternals,
  params: {
    email: string;
    code?: string;
    password?: string;
    displayName?: string;
    serverUrl?: string;
  }
): Promise<CloudAuthSession> {
  if (params.serverUrl) {
    store.setServerUrl(params.serverUrl);
  }
  try {
    const session = await store.cloudApi.verifyEmailLogin({
      email: params.email,
      code: params.code,
      password: params.password,
      displayName: params.displayName,
      deviceId: store.snapshot.deviceId,
      deviceName: store.snapshot.deviceName,
      platform: store.snapshot.platform
    });
    applyAuthSession(store, session);
    return session;
  } catch (err) {
    const code = store.classifyErrorCode(err, 'ERR_AUTH_FAILED');
    store.recordLog(
      'auth',
      'error',
      'Email login failed',
      err instanceof Error ? err.message : String(err)
    );
    store.raiseUiError(code);
    throw err;
  }
}

export async function loginStoreWithOAuth(
  store: MobileStoreInternals,
  params: {
    provider: Exclude<CloudAuthProvider, 'email'>;
    code: string;
    state?: string;
    idToken?: string;
    displayName?: string;
    serverUrl?: string;
  }
): Promise<CloudAuthSession> {
  if (params.serverUrl) {
    store.setServerUrl(params.serverUrl);
  }
  try {
    const session = await store.cloudApi.completeOAuth({
      ...params,
      deviceId: store.snapshot.deviceId,
      deviceName: store.snapshot.deviceName,
      platform: store.snapshot.platform
    });
    applyAuthSession(store, session);
    return session;
  } catch (err) {
    const code = store.classifyErrorCode(err, 'ERR_AUTH_FAILED');
    store.recordLog(
      'auth',
      'error',
      `OAuth (${params.provider}) login failed`,
      err instanceof Error ? err.message : String(err)
    );
    store.raiseUiError(code);
    throw err;
  }
}

export async function pairStoreWithDesktopQr(
  store: MobileStoreInternals,
  rawQr: string
): Promise<CloudAuthSession | null> {
  const trimmed = rawQr.trim();
  const isLanQr =
    trimmed.toLowerCase().startsWith('fugue://lan') ||
    (trimmed.startsWith('{') && (trimmed.includes('"lanUrl"') || trimmed.includes('fugue://lan')));

  if (isLanQr) {
    const lanParsed = parseLanPairingUri(trimmed);
    await store.connectLanHost({
      host: lanParsed.host,
      port: lanParsed.port,
      token: lanParsed.token ?? '',
      name: lanParsed.name,
      deviceId: lanParsed.deviceId
    });
    trackSyncPaired('lan_qr');
    return null;
  }

  const parsed = parseDesktopPairingQr(trimmed);
  store.setServerUrl(parsed.serverUrl);
  if (parsed.pairingToken) {
    const session = await store.cloudApi.redeemPairingToken(
      parsed.pairingToken,
      store.snapshot.deviceName,
      {
        deviceId: store.snapshot.deviceId,
        platform: store.snapshot.platform
      }
    );
    applyAuthSession(store, session);
    trackSyncPaired('cloud_qr');
    if (parsed.targetDeviceId) {
      await store.selectNode(parsed.targetDeviceId);
    }
    return session;
  }
  return null;
}

const PROACTIVE_REFRESH_SKEW_MS = 60_000;
const inFlightAuthRefreshByStore = new WeakMap<MobileStoreInternals, Promise<CloudAuthSession>>();

export function isCloudUnauthorizedError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && (err as { status?: unknown }).status === 401) {
    return true;
  }
  return err instanceof Error && /failed\s*\(\s*401\b/i.test(err.message);
}

/** Ensures cloud access token is valid, rotating single-use refresh tokens via a single-flight lock. */
export async function ensureFreshStoreAuthSession(
  store: MobileStoreInternals,
  options?: { forceRefresh?: boolean; failedAccessToken?: string }
): Promise<CloudAuthSession> {
  const current = store.snapshot.authSession;
  if (!current) throw new Error('Sign in to your Fugue account first.');

  if (options?.forceRefresh && options.failedAccessToken && current.accessToken !== options.failedAccessToken) {
    return current;
  }

  const hasFiniteExpiry =
    typeof current.expiresAt === 'number' && Number.isFinite(current.expiresAt) && current.expiresAt > 0;
  const needsProactive = hasFiniteExpiry && current.expiresAt <= store.calibratedNowMs() + PROACTIVE_REFRESH_SKEW_MS;
  if (!options?.forceRefresh && !needsProactive) return current;

  if (!current.refreshToken?.trim()) {
    if (!options?.forceRefresh) return current;
    throw new Error('Cloud refresh token unavailable');
  }

  const existing = inFlightAuthRefreshByStore.get(store);
  if (existing) return existing;

  const flight = (async (): Promise<CloudAuthSession> => {
    const startUserId = current.user.userId;
    const refreshed = await store.cloudApi.refreshSession(current.refreshToken);
    if (store.snapshot.authSession?.user?.userId !== startUserId) {
      throw new Error('Cloud session changed during token refresh');
    }
    const serverUrl = normalizeCloudServerUrl(refreshed.serverUrl || store.snapshot.serverUrl);
    const nextSession: CloudAuthSession = { ...refreshed, serverUrl };
    store.updateSnapshot({ authSession: nextSession });
    await Promise.resolve(store.storage.setItem(STORAGE_AUTH_KEY, JSON.stringify(nextSession))).catch(() => undefined);
    store.relayClient.setAccessToken(nextSession.accessToken);
    if (store.relayClient.getState() === 'reconnecting') {
      store.relayClient.connect(serverUrl, nextSession.accessToken);
    }
    store.recordLog('auth', 'info', 'Refreshed cloud access token');
    return nextSession;
  })().finally(() => {
    if (inFlightAuthRefreshByStore.get(store) === flight) inFlightAuthRefreshByStore.delete(store);
  });
  inFlightAuthRefreshByStore.set(store, flight);
  return flight;
}

/** Runs an authenticated cloud API call with proactive refresh and a single-flight 401 retry. */
export async function runWithFreshCloudToken<T>(
  store: MobileStoreInternals,
  task: (accessToken: string) => Promise<T>
): Promise<T> {
  const session = await ensureFreshStoreAuthSession(store);
  try {
    return await task(session.accessToken);
  } catch (err) {
    if (isCloudUnauthorizedError(err) && store.snapshot.authSession?.refreshToken?.trim()) {
      const refreshed = await ensureFreshStoreAuthSession(store, {
        forceRefresh: true,
        failedAccessToken: session.accessToken
      });
      return await task(refreshed.accessToken);
    }
    throw err;
  }
}

export async function connectStoreRelayWithFreshToken(store: MobileStoreInternals): Promise<void> {
  const auth = store.snapshot.authSession;
  if (!auth) return;
  const needsRefresh =
    typeof auth.expiresAt === 'number' &&
    Number.isFinite(auth.expiresAt) &&
    auth.expiresAt > 0 &&
    auth.expiresAt <= store.calibratedNowMs() + PROACTIVE_REFRESH_SKEW_MS &&
    Boolean(auth.refreshToken?.trim());
  if (!needsRefresh) {
    store.relayClient.connect(store.snapshot.serverUrl, auth.accessToken);
    return;
  }
  const active = await ensureFreshStoreAuthSession(store).catch(() => store.snapshot.authSession ?? auth);
  if (store.snapshot.authSession?.user?.userId !== auth.user.userId) return;
  store.relayClient.connect(store.snapshot.serverUrl, active.accessToken);
}

export async function refreshStoreRelayTokenIfExpiring(store: MobileStoreInternals): Promise<void> {
  const auth = store.snapshot.authSession;
  if (!auth?.refreshToken?.trim()) return;
  if (
    typeof auth.expiresAt === 'number' &&
    Number.isFinite(auth.expiresAt) &&
    auth.expiresAt > 0 &&
    auth.expiresAt <= store.calibratedNowMs() + PROACTIVE_REFRESH_SKEW_MS
  ) {
    await ensureFreshStoreAuthSession(store).catch(() => undefined);
  }
}

export async function refreshStoreAccountDevices(
  store: MobileStoreInternals
): Promise<CloudDeviceSummary[]> {
  const auth = store.snapshot.authSession;
  if (!auth) return [];
  try {
    const devices = await runWithFreshCloudToken(store, (token) => store.cloudApi.listDevices(token));
    store.cloudRelayDevices = devices;
    const sortedAccountDevices = sortDevicesOnlineFirst(devices);
    const combinedHosts = store.buildCombinedHostDevices(devices, store.snapshot.lanHosts);
    store.updateSnapshot({
      accountDevices: sortedAccountDevices,
      hostDevices: combinedHosts
    });
    return sortedAccountDevices;
  } catch (err) {
    const code = store.classifyErrorCode(err, 'ERR_NETWORK');
    store.raiseUiError(code);
    throw err;
  }
}

export async function revokeStoreAccountDevice(
  store: MobileStoreInternals,
  targetDeviceId: string
): Promise<void> {
  const trimmedId = targetDeviceId.trim();
  if (!trimmedId || trimmedId === store.snapshot.deviceId) {
    throw new Error('Cannot revoke the current active mobile device');
  }
  const auth = store.snapshot.authSession;
  if (!auth) {
    store.raiseUiError('ERR_AUTH_FAILED');
    throw new Error('Sign in before managing account devices');
  }
  await runWithFreshCloudToken(store, (token) => store.cloudApi.revokeDevice(token, trimmedId));
  store.cloudRelayDevices = store.cloudRelayDevices.filter((d) => d.deviceId !== trimmedId);
  const nextAccountDevices = store.snapshot.accountDevices.filter((d) => d.deviceId !== trimmedId);
  const nextHosts = store.buildCombinedHostDevices(store.cloudRelayDevices, store.snapshot.lanHosts);
  const nextSelected =
    store.snapshot.selectedNodeId === trimmedId
      ? POCKET_DIRECT_NODE_ID
      : store.snapshot.selectedNodeId;

  store.recordLog('auth', 'info', `Revoked logged-in device ${trimmedId}`);
  store.updateSnapshot({
    accountDevices: nextAccountDevices,
    hostDevices: nextHosts,
    selectedNodeId: nextSelected
  });
}

export async function checkStoreAndroidAppUpdate(
  store: MobileStoreInternals,
  currentVersion: string = MOBILE_APP_VERSION
): Promise<AndroidReleaseUpdateInfo> {
  try {
    const info = await checkGitHubAndroidRelease(currentVersion, store.fetchImpl);
    store.recordLog(
      'sync',
      'info',
      info.hasUpdate
        ? `New Android release available: v${info.latestVersion}`
        : `Android app is up to date (v${info.currentVersion})`
    );
    store.updateSnapshot({ latestUpdateInfo: info }, false);
    return info;
  } catch (err) {
    const code = store.classifyErrorCode(err, 'ERR_NETWORK');
    store.recordLog(
      'sync',
      'warn',
      'Android update check failed',
      err instanceof Error ? err.message : String(err)
    );
    store.raiseUiError(code);
    throw err;
  }
}

export async function logoutStore(store: MobileStoreInternals): Promise<void> {
  store.authEpoch += 1;
  store.e2eePassphrase = undefined;
  const existing = store.snapshot.authSession;
  if (existing) {
    await store.cloudApi
      .logout(existing.accessToken, store.snapshot.deviceId, existing.refreshToken)
      .catch(() => undefined);
  }
  store.relayClient.disconnect();
  const prevUserId = existing?.user?.userId ?? store.lastAccountUserId;
  store.lastAccountUserId = prevUserId;
  const resetPatch = wipeStoreAccountStateInMemory(store, { mode: 'logout' });
  await enqueueAtomicAccountDiskWipe(store, { preserveLastAccountUserId: prevUserId });
  store.updateSnapshot(resetPatch, false);
  await store.persistToStorage();
}

export async function deleteStoreAccount(store: MobileStoreInternals): Promise<void> {
  const existing = store.snapshot.authSession;
  if (!existing) {
    store.raiseUiError('ERR_AUTH_FAILED');
    throw new Error('Sign in to your Fugue account first.');
  }
  try {
    await runWithFreshCloudToken(store, (token) => store.cloudApi.deleteAccount(token));
  } catch (err) {
    const code = store.classifyErrorCode(err, 'ERR_NETWORK');
    store.recordLog(
      'auth',
      'error',
      'Account deletion failed',
      err instanceof Error ? err.message : String(err)
    );
    store.raiseUiError(code);
    throw err;
  }
  store.authEpoch += 1;
  store.e2eePassphrase = undefined;
  store.relayClient.disconnect();
  store.lastAccountUserId = undefined;
  const resetPatch = wipeStoreAccountStateInMemory(store, { mode: 'logout' });
  await enqueueAtomicAccountDiskWipe(store);
  store.updateSnapshot(resetPatch, false);
  await store.persistToStorage();
}
