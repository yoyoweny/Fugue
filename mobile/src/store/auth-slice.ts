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
import {
  enqueueAtomicAccountDiskWipe,
  enqueuePreSessionDiskOwnershipGuard,
  wipeStoreAccountStateInMemory
} from './account-cleanup';
import {
  connectStoreRelayWithFreshToken,
  ensureFreshStoreAuthSession,
  isCloudUnauthorizedError,
  refreshStoreRelayTokenIfExpiring,
  runWithFreshCloudToken
} from './auth-token-refresh';
import { sortDevicesOnlineFirst } from './selectors';
import type { MobileStoreInternals } from './types';

export {
  connectStoreRelayWithFreshToken,
  ensureFreshStoreAuthSession,
  isCloudUnauthorizedError,
  refreshStoreRelayTokenIfExpiring,
  runWithFreshCloudToken
};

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
    store.deltaPushInFlight = null;
    if (!store.snapshot.e2eeUnlocked) {
      store.e2eePassphrase = undefined;
      store.derivedKeyCache.clear();
    }
    if (!prevUserId) {
      void enqueuePreSessionDiskOwnershipGuard(store, session.user.userId);
    }
  }
  store.lastAccountUserId = session.user.userId;
  store.cloudApi.setServerUrl(normalizedServer);
  store.recordLog('auth', 'info', `Signed in as ${session.user.email}`);
  store.updateSnapshot({
    ...resetPatch,
    syncInFlight: false,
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
    if (store.hydrationInFlight) {
      await store.hydrationInFlight.catch(() => undefined);
    }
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
    if (store.hydrationInFlight) {
      await store.hydrationInFlight.catch(() => undefined);
    }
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
    if (store.hydrationInFlight) {
      await store.hydrationInFlight.catch(() => undefined);
    }
    applyAuthSession(store, session);
    trackSyncPaired('cloud_qr');
    if (parsed.targetDeviceId) {
      await store.selectNode(parsed.targetDeviceId);
    }
    return session;
  }
  return null;
}

export async function refreshStoreAccountDevices(
  store: MobileStoreInternals,
  options?: { silent?: boolean }
): Promise<CloudDeviceSummary[]> {
  const auth = store.snapshot.authSession;
  if (!auth) return [];
  const startEpoch = store.authEpoch;
  const startUserId = auth.user.userId;
  const isStale = () =>
    store.authEpoch !== startEpoch || store.snapshot.authSession?.user?.userId !== startUserId;
  try {
    const devices = await runWithFreshCloudToken(store, (token) => store.cloudApi.listDevices(token));
    if (isStale()) return store.snapshot.accountDevices;
    store.cloudRelayDevices = devices;
    const sortedAccountDevices = sortDevicesOnlineFirst(devices);
    const combinedHosts = store.buildCombinedHostDevices(devices, store.snapshot.lanHosts);
    store.updateSnapshot({
      accountDevices: sortedAccountDevices,
      hostDevices: combinedHosts
    });
    return sortedAccountDevices;
  } catch (err) {
    if (isStale()) return store.snapshot.accountDevices;
    if (options?.silent) {
      store.recordLog(
        'auth',
        'warn',
        'Background device refresh failed',
        err instanceof Error ? err.message : String(err)
      );
      return store.snapshot.accountDevices;
    }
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
  const startEpoch = store.authEpoch;
  const startUserId = auth.user.userId;
  await runWithFreshCloudToken(store, (token) => store.cloudApi.revokeDevice(token, trimmedId));
  if (store.authEpoch !== startEpoch || store.snapshot.authSession?.user?.userId !== startUserId) {
    return;
  }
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

async function finalizeStoreAccountReset(
  store: MobileStoreInternals,
  options: { preserveLastAccountUserId?: string; onAfterWipe?: () => void }
): Promise<void> {
  store.authEpoch += 1;
  store.e2eePassphrase = undefined;
  store.lastAccountUserId = options.preserveLastAccountUserId;
  store.relayClient.disconnect();
  const resetPatch = wipeStoreAccountStateInMemory(store, { mode: 'logout' });
  const resetEpoch = store.authEpoch;
  store.updateSnapshot(resetPatch, false);
  options.onAfterWipe?.();
  await enqueueAtomicAccountDiskWipe(
    store,
    options.preserveLastAccountUserId ? { preserveLastAccountUserId: options.preserveLastAccountUserId } : undefined
  );
  if (store.authEpoch === resetEpoch) {
    await store.persistToStorage();
  }
}

export async function logoutStore(store: MobileStoreInternals): Promise<void> {
  const existing = store.snapshot.authSession;
  const deviceId = store.snapshot.deviceId;
  const prevUserId = existing?.user?.userId ?? store.lastAccountUserId;
  await finalizeStoreAccountReset(store, {
    preserveLastAccountUserId: prevUserId,
    onAfterWipe: () => {
      if (existing) {
        void store.cloudApi
          .logout(existing.accessToken, deviceId, existing.refreshToken)
          .catch(() => undefined);
      }
    }
  });
}

export async function deleteStoreAccount(store: MobileStoreInternals): Promise<void> {
  const existing = store.snapshot.authSession;
  if (!existing) {
    store.raiseUiError('ERR_AUTH_FAILED');
    throw new Error('Sign in to your Fugue account first.');
  }
  const startEpoch = store.authEpoch;
  const startUserId = existing.user.userId;
  const isStale = (): boolean =>
    store.authEpoch !== startEpoch || store.snapshot.authSession?.user?.userId !== startUserId;
  try {
    await runWithFreshCloudToken(store, (token) => store.cloudApi.deleteAccount(token));
  } catch (err) {
    if (isStale()) return;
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
  if (isStale()) return;
  await finalizeStoreAccountReset(store, {});
}
