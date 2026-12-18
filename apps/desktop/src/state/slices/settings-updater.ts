import { parseUpdaterError } from '../../services/updater-client';
import type { WorkbenchStoreContext } from './context';
import type { UpdateCheckSource } from './types';

export async function checkForUpdate(
  ctx: WorkbenchStoreContext,
  options?: { silent?: boolean; source?: UpdateCheckSource }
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
    currentStatus === 'ready'
  ) {
    return;
  }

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
    if (ctx.isDisposed()) {
      return;
    }

    const checkedAt = Date.now();
    if (!info) {
      const resolvedVersion =
        ctx.getState().updateState.currentVersion ||
        (await updater.getAppVersion().catch(() => ''));
      if (ctx.isDisposed()) {
        return;
      }
      const effectiveVersion = resolvedVersion || ctx.getState().updateState.currentVersion;
      ctx.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: true,
          currentVersion: resolvedVersion || prev.updateState.currentVersion,
          status: 'up-to-date',
          checkSource: source,
          latestVersion: undefined,
          releaseNotes: undefined,
          pubDate: undefined,
          downloadProgress: undefined,
          error: undefined,
          isReadOnlyVolume: false,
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

    ctx.setState((prev) => ({
      ...prev,
      updateNotice: null,
      updateState: {
        ...prev.updateState,
        supported: true,
        currentVersion: info.currentVersion || prev.updateState.currentVersion,
        status: 'available',
        checkSource: source,
        latestVersion: info.version,
        releaseNotes: info.body,
        pubDate: info.date,
        downloadProgress: undefined,
        error: undefined,
        isReadOnlyVolume: false,
        lastCheckedAt: checkedAt
      }
    }));

    if (ctx.getState().updateState.autoDownload || source === 'menu') {
      await downloadUpdate(ctx, { silent });
    }
  } catch (err) {
    if (ctx.isDisposed()) {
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

  const currentStatus = ctx.getState().updateState.status;
  if (currentStatus === 'downloading' || currentStatus === 'ready') {
    return;
  }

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
      if (ctx.isDisposed()) {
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

    if (ctx.isDisposed()) {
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
    if (ctx.isDisposed()) {
      return;
    }
    if (silent) {
      ctx.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          status: prev.updateState.latestVersion ? 'available' : previousStatus,
          downloadProgress: undefined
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
        downloadProgress: undefined,
        error: parsed.message,
        isReadOnlyVolume: parsed.isReadOnlyVolume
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
        isReadOnlyVolume: parsed.isReadOnlyVolume
      }
    }));
  }
}
