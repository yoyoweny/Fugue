import {
  GITHUB_RELEASES_FALLBACK_URL,
  isNewerSemver,
  parseSemver,
  parseUpdaterError,
  type AppUpdateChannel
} from '../../services/updater-client';
import type { WorkbenchStoreContext } from './context';
import type { UpdateCheckSource } from './types';

export function resetUpdateStateForChannelSwitch(
  ctx: WorkbenchStoreContext,
  nextChannel?: AppUpdateChannel
): void {
  ctx.bumpUpdateChannelEpoch();
  ctx.setState((prev) => ({
    ...prev,
    updateNotice: null,
    updateState: {
      ...prev.updateState,
      ...(nextChannel !== undefined ? { channel: nextChannel } : {}),
      status: 'idle',
      latestVersion: undefined,
      releaseNotes: undefined,
      pubDate: undefined,
      downloadProgress: undefined,
      error: undefined,
      isReadOnlyVolume: false,
      manualInstallRequired: false,
      releaseUrl: undefined,
      lastCheckedAt: undefined
    }
  }));
}

export async function checkForUpdate(
  ctx: WorkbenchStoreContext,
  options?: { silent?: boolean; source?: UpdateCheckSource; force?: boolean }
): Promise<void> {
  const source: UpdateCheckSource =
    options?.source ?? (options?.silent === true ? 'auto' : 'settings');
  const silent = options?.silent ?? source === 'auto';
  const updater = ctx.getUpdaterClient();

  if (!updater.supported) {
    if (ctx.getState().updateState.supported || (!silent && source === 'menu')) {
      ctx.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: false,
          checkSource: source
        },
        ...(!silent && source === 'menu'
          ? {
              updateNotice: {
                kind: 'error',
                message: ctx.preferChineseLocale()
                  ? '当前运行环境不支持应用内自动更新。'
                  : 'In-app auto-updates are only available in packaged desktop builds.',
                nonce: ctx.nextUpdateNoticeNonce()
              }
            }
          : {})
      }));
    }
    return;
  }

  const currentStatus = ctx.getState().updateState.status;
  if (
    currentStatus === 'checking' ||
    currentStatus === 'downloading' ||
    (!options?.force && currentStatus === 'ready')
  ) {
    return;
  }

  const startChannelEpoch = ctx.getUpdateChannelEpoch();
  const isStale = () => ctx.isDisposed() || ctx.getUpdateChannelEpoch() !== startChannelEpoch;
  const previousState = ctx.getState().updateState;
  ctx.setState((prev) => ({
    ...prev,
    ...(source === 'menu' ? { updateNotice: null } : {}),
    updateState: {
      ...prev.updateState,
      supported: true,
      status: 'checking',
      checkSource: source,
      ...(silent ? {} : { error: undefined, isReadOnlyVolume: false })
    }
  }));

  try {
    const info = await updater.checkForUpdate();
    if (isStale()) {
      return;
    }

    const checkedAt = Date.now();
    const resolvedCurrentVersion = (
      info?.currentVersion?.trim() ||
      ctx.getState().updateState.currentVersion?.trim() ||
      (await updater.getAppVersion().catch(() => '')).trim()
    );
    if (isStale()) {
      return;
    }

    const candidateVersion = info?.version?.trim() ?? '';
    const effectiveChannel =
      ctx.getState().updateState.channel ??
      ctx.getState().generalPreferences.updateChannel ??
      'stable';
    const parsedCandidate = parseSemver(candidateVersion);
    const isPrereleaseOnStable =
      effectiveChannel === 'stable' &&
      (parsedCandidate ? parsedCandidate.prerelease.length > 0 : candidateVersion.includes('-'));
    const isStrictlyNewer =
      candidateVersion.length > 0 &&
      (resolvedCurrentVersion.length === 0 ||
        isNewerSemver(candidateVersion, resolvedCurrentVersion));

    if (!info || !isStrictlyNewer || isPrereleaseOnStable) {
      const effectiveVersion =
        resolvedCurrentVersion || ctx.getState().updateState.currentVersion;
      ctx.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: true,
          currentVersion: resolvedCurrentVersion || prev.updateState.currentVersion,
          status: 'up-to-date',
          checkSource: source,
          latestVersion: undefined,
          releaseNotes: undefined,
          pubDate: undefined,
          downloadProgress: undefined,
          error: undefined,
          isReadOnlyVolume: false,
          manualInstallRequired: false,
          releaseUrl: undefined,
          lastCheckedAt: checkedAt
        },
        ...(!silent && source === 'menu'
          ? {
              updateNotice: {
                kind: 'up-to-date',
                ...(effectiveVersion ? { version: effectiveVersion } : {}),
                nonce: ctx.nextUpdateNoticeNonce()
              }
            }
          : {})
      }));
      return;
    }

    const manualInstallRequired = info.manualInstallRequired === true;
    const releaseUrl = info.releaseUrl;

    ctx.setState((prev) => ({
      ...prev,
      updateNotice:
        manualInstallRequired && !silent && source === 'menu'
          ? {
              kind: 'manual-update',
              version: candidateVersion,
              releaseUrl: releaseUrl ?? GITHUB_RELEASES_FALLBACK_URL,
              nonce: ctx.nextUpdateNoticeNonce()
            }
          : null,
      updateState: {
        ...prev.updateState,
        supported: true,
        currentVersion: resolvedCurrentVersion || prev.updateState.currentVersion,
        status: 'available',
        checkSource: source,
        latestVersion: candidateVersion,
        releaseNotes: info.body,
        pubDate: info.date,
        downloadProgress: undefined,
        error: undefined,
        isReadOnlyVolume: false,
        manualInstallRequired,
        releaseUrl,
        lastCheckedAt: checkedAt
      }
    }));

    // Unsigned macOS preview builds cannot run Squirrel.Mac in-app download/install;
    // keep status at 'available' so users can open GitHub Releases on demand.
    if (manualInstallRequired) {
      return;
    }

    if (ctx.getState().updateState.autoDownload || source === 'menu') {
      if (isStale()) {
        return;
      }
      await downloadUpdate(ctx, { silent });
    }
  } catch (err) {
    if (isStale()) {
      return;
    }
    if (silent) {
      ctx.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          status: previousState.status === 'checking' ? 'idle' : previousState.status
        }
      }));
      return;
    }
    const parsed = parseUpdaterError(err);
    ctx.setState((prev) => ({
      ...prev,
      updateState: {
        ...prev.updateState,
        supported: true,
        status: 'error',
        checkSource: source,
        error: parsed.message,
        isReadOnlyVolume: parsed.isReadOnlyVolume,
        ...(parsed.isManualInstallRequired ? { manualInstallRequired: true } : {}),
        lastCheckedAt: Date.now()
      },
      ...(source === 'menu'
        ? {
            updateNotice: {
              kind: 'error',
              message: parsed.message,
              nonce: ctx.nextUpdateNoticeNonce()
            }
          }
        : {})
    }));
  }
}

export async function downloadUpdate(
  ctx: WorkbenchStoreContext,
  options?: { silent?: boolean }
): Promise<void> {
  const silent = options?.silent === true;
  const updater = ctx.getUpdaterClient();
  if (!updater.supported) {
    return;
  }

  const currentUpdateState = ctx.getState().updateState;
  if (currentUpdateState.manualInstallRequired) {
    if (!silent) {
      const targetUrl = currentUpdateState.releaseUrl ?? GITHUB_RELEASES_FALLBACK_URL;
      await ctx.openExternalUrlImpl(targetUrl);
    }
    return;
  }

  const currentStatus = currentUpdateState.status;
  if (currentStatus === 'downloading' || currentStatus === 'ready') {
    return;
  }

  const startChannelEpoch = ctx.getUpdateChannelEpoch();
  const isStale = () => ctx.isDisposed() || ctx.getUpdateChannelEpoch() !== startChannelEpoch;
  const previousStatus = currentStatus;
  ctx.setState((prev) => ({
    ...prev,
    updateState: {
      ...prev.updateState,
      supported: true,
      status: 'downloading',
      downloadProgress: { downloaded: 0 },
      error: undefined,
      isReadOnlyVolume: false
    }
  }));

  try {
    await updater.downloadUpdate((progress) => {
      if (isStale()) {
        return;
      }
      ctx.setState((prev) => {
        if (prev.updateState.status !== 'downloading') {
          return prev;
        }
        return {
          ...prev,
          updateState: {
            ...prev.updateState,
            downloadProgress: progress
          }
        };
      });
    });

    if (isStale()) {
      return;
    }

    ctx.setState((prev) => {
      const lastProgress = prev.updateState.downloadProgress;
      return {
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: true,
          status: 'ready',
          downloadProgress:
            lastProgress?.total !== undefined
              ? {
                  downloaded: lastProgress.total,
                  total: lastProgress.total,
                  percent: 100
                }
              : {
                  downloaded: lastProgress?.downloaded ?? 0,
                  percent: 100
                },
          error: undefined,
          isReadOnlyVolume: false
        }
      };
    });
  } catch (err) {
    if (isStale()) {
      return;
    }
    const parsed = parseUpdaterError(err);
    if (silent) {
      ctx.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          status: prev.updateState.latestVersion ? 'available' : previousStatus,
          downloadProgress: undefined,
          ...(parsed.isManualInstallRequired ? { manualInstallRequired: true } : {})
        }
      }));
      return;
    }
    ctx.setState((prev) => ({
      ...prev,
      updateState: {
        ...prev.updateState,
        supported: true,
        status: 'error',
        downloadProgress: undefined,
        error: parsed.message,
        isReadOnlyVolume: parsed.isReadOnlyVolume,
        ...(parsed.isManualInstallRequired ? { manualInstallRequired: true } : {})
      }
    }));
  }
}

export async function installAndRestartUpdate(ctx: WorkbenchStoreContext): Promise<void> {
  const updater = ctx.getUpdaterClient();
  if (!updater.supported) {
    return;
  }

  const updateState = ctx.getState().updateState;
  if (updateState.manualInstallRequired) {
    const targetUrl = updateState.releaseUrl ?? GITHUB_RELEASES_FALLBACK_URL;
    await ctx.openExternalUrlImpl(targetUrl);
    return;
  }

  if (updateState.status !== 'ready' && !updateState.isReadOnlyVolume) {
    return;
  }

  try {
    await updater.installAndRestart();
  } catch (err) {
    if (ctx.isDisposed()) {
      return;
    }
    const parsed = parseUpdaterError(err);
    ctx.setState((prev) => ({
      ...prev,
      updateState: {
        ...prev.updateState,
        supported: true,
        status: 'error',
        error: parsed.message,
        isReadOnlyVolume: parsed.isReadOnlyVolume,
        ...(parsed.isManualInstallRequired ? { manualInstallRequired: true } : {})
      }
    }));
    // Fallback check: if update-install recovery restarted the daemon on a new port/token, rebind cleanly.
    await ctx.verifyOrRebindDaemonConnection().catch(() => undefined);
  }
}

export function reportAsyncInstallError(ctx: WorkbenchStoreContext, rawMessage: string): void {
  if (ctx.isDisposed()) return;
  const parsed = parseUpdaterError(new Error(rawMessage));
  ctx.setState((prev) => ({
    ...prev,
    updateState: {
      ...prev.updateState,
      supported: true,
      status: 'error',
      error: parsed.message,
      isReadOnlyVolume: parsed.isReadOnlyVolume,
      ...(parsed.isManualInstallRequired ? { manualInstallRequired: true } : {})
    }
  }));
}
