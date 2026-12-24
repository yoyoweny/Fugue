import type { CloudAuthSession } from '@fugue/protocol';
import { normalizeCloudServerUrl } from '../core/relay';
import type { MobileStoreInternals } from './types';

const PROACTIVE_REFRESH_SKEW_MS = 60_000;
const inFlightAuthRefreshByStore = new WeakMap<
  MobileStoreInternals,
  { epoch: number; promise: Promise<CloudAuthSession> }
>();

/** Returns true when an error reflects an HTTP 401 unauthorized cloud response. */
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

  const startEpoch = store.authEpoch;
  const existing = inFlightAuthRefreshByStore.get(store);
  if (existing && existing.epoch === startEpoch) return existing.promise;

  const startUserId = current.user.userId;
  const isRefreshStale = (): boolean =>
    store.authEpoch !== startEpoch || store.snapshot.authSession?.user?.userId !== startUserId;

  let flight: Promise<CloudAuthSession> | null = null;
  flight = (async (): Promise<CloudAuthSession> => {
    const refreshed = await store.cloudApi.refreshSession(current.refreshToken);
    if (isRefreshStale()) {
      throw new Error('Cloud session changed during token refresh');
    }
    const serverUrl = normalizeCloudServerUrl(refreshed.serverUrl || store.snapshot.serverUrl);
    const nextSession: CloudAuthSession = { ...refreshed, serverUrl };
    store.updateSnapshot({ authSession: nextSession }, false);
    await store.persistToStorage();
    if (isRefreshStale()) {
      throw new Error('Cloud session changed during token refresh');
    }
    store.relayClient.setAccessToken(nextSession.accessToken);
    if (store.relayClient.getState() === 'reconnecting') {
      store.relayClient.connect(serverUrl, nextSession.accessToken);
    }
    store.recordLog('auth', 'info', 'Refreshed cloud access token');
    return nextSession;
  })().finally(() => {
    if (flight && inFlightAuthRefreshByStore.get(store)?.promise === flight) {
      inFlightAuthRefreshByStore.delete(store);
    }
  });
  inFlightAuthRefreshByStore.set(store, { epoch: startEpoch, promise: flight });
  return flight;
}

/** Runs an authenticated cloud API call with proactive refresh and a single-flight 401 retry. */
export async function runWithFreshCloudToken<T>(
  store: MobileStoreInternals,
  task: (accessToken: string) => Promise<T>
): Promise<T> {
  const startEpoch = store.authEpoch;
  const session = await ensureFreshStoreAuthSession(store);
  if (store.authEpoch !== startEpoch) throw new Error('Account session changed');
  try {
    return await task(session.accessToken);
  } catch (err) {
    if (
      store.authEpoch === startEpoch &&
      isCloudUnauthorizedError(err) &&
      store.snapshot.authSession?.refreshToken?.trim()
    ) {
      const refreshed = await ensureFreshStoreAuthSession(store, {
        forceRefresh: true,
        failedAccessToken: session.accessToken
      });
      if (store.authEpoch !== startEpoch) throw new Error('Account session changed');
      return await task(refreshed.accessToken);
    }
    throw err;
  }
}

/** Connects the WebSocket relay after ensuring the current session's token is still valid and fresh. */
export async function connectStoreRelayWithFreshToken(store: MobileStoreInternals): Promise<void> {
  const auth = store.snapshot.authSession;
  if (!auth) return;
  const startEpoch = store.authEpoch;
  const startUserId = auth.user.userId;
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
  const active = await ensureFreshStoreAuthSession(store).catch(() => store.snapshot.authSession);
  if (
    store.authEpoch !== startEpoch ||
    store.snapshot.authSession?.user?.userId !== startUserId ||
    !active
  ) {
    return;
  }
  store.relayClient.connect(store.snapshot.serverUrl, active.accessToken);
}

/** Triggers a quiet best-effort token refresh when the relay enters reconnecting with an expiring token. */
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
