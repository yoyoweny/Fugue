import type { UpdaterClient } from '../../services/updater-client';
import {
  STORAGE_KEYS,
  writeStoredValue,
  type LocalePreference,
  type SendShortcutPreference,
  type ThemePreference
} from '../helpers/preferences-storage';
import { writeWorkspaceSnapshot } from '../snapshot/persistence';
import type { WorkspaceSnapshotV1 } from '../snapshot/types';
import type { WorkbenchStoreContext } from './context';
import { checkForUpdate } from './settings-updater';
import { DEFAULT_STALE_UPDATE_CHECK_MS } from './types';

export {
  checkForUpdate,
  downloadUpdate,
  installAndRestartUpdate,
  resetUpdateStateForChannelSwitch
} from './settings-updater';

export function setStatusBanner(ctx: WorkbenchStoreContext, banner: string | undefined): void {
  ctx.setState((prev) => ({ ...prev, statusBanner: banner }));
}

export function setUpdaterClient(ctx: WorkbenchStoreContext, client: UpdaterClient): void {
  ctx.setUpdaterClientRef(client);
  ctx.setState((prev) => ({
    ...prev,
    updateState: {
      ...prev.updateState,
      supported: client.supported
    }
  }));
}

export function setAutoDownloadUpdates(ctx: WorkbenchStoreContext, enabled: boolean): void {
  writeStoredValue(STORAGE_KEYS.autoDownloadUpdates, enabled ? 'true' : 'false');
  ctx.setState((prev) => ({
    ...prev,
    updateState: {
      ...prev.updateState,
      autoDownload: enabled
    }
  }));
}

export function dismissUpdateNotice(ctx: WorkbenchStoreContext): void {
  if (!ctx.getState().updateNotice) {
    return;
  }
  ctx.setState((prev) => ({
    ...prev,
    updateNotice: null
  }));
}

export function clearUpdateCheckTimers(ctx: WorkbenchStoreContext): void {
  const initialTimer = ctx.getInitialUpdateCheckTimer();
  if (initialTimer !== undefined) {
    clearTimeout(initialTimer);
    ctx.setInitialUpdateCheckTimer(undefined);
  }
  const periodicTimer = ctx.getPeriodicUpdateCheckTimer();
  if (periodicTimer !== undefined) {
    clearInterval(periodicTimer);
    ctx.setPeriodicUpdateCheckTimer(undefined);
  }
}

export function scheduleUpdateChecks(ctx: WorkbenchStoreContext): void {
  clearUpdateCheckTimers(ctx);
  if (!ctx.getUpdaterClient().supported || ctx.isDisposed()) {
    return;
  }
  const initialTimer = setTimeout(() => {
    ctx.setInitialUpdateCheckTimer(undefined);
    if (!ctx.isDisposed()) {
      void checkForUpdate(ctx, { silent: true });
    }
  }, ctx.initialUpdateCheckDelayMs);
  (initialTimer as { unref?: () => void }).unref?.();
  ctx.setInitialUpdateCheckTimer(initialTimer);

  const periodicTimer = setInterval(() => {
    if (!ctx.isDisposed()) {
      void checkForUpdate(ctx, { silent: true });
    }
  }, ctx.periodicUpdateCheckIntervalMs);
  (periodicTimer as { unref?: () => void }).unref?.();
  ctx.setPeriodicUpdateCheckTimer(periodicTimer);
}

export async function initUpdaterOnBootstrap(ctx: WorkbenchStoreContext): Promise<void> {
  const updater = ctx.getUpdaterClient();
  if (!updater.supported || ctx.isDisposed()) {
    return;
  }
  scheduleUpdateChecks(ctx);
  try {
    const [version, channel] = await Promise.all([
      updater.getAppVersion().catch(() => ''),
      typeof updater.getUpdateChannel === 'function'
        ? updater.getUpdateChannel().catch(() => undefined)
        : Promise.resolve(undefined)
    ]);
    if (!ctx.isDisposed() && (version.trim().length > 0 || channel !== undefined)) {
      ctx.setState((prev) => ({
        ...prev,
        updateState: {
          ...prev.updateState,
          supported: ctx.getUpdaterClient().supported,
          ...(version.trim().length > 0 ? { currentVersion: version.trim() } : {}),
          ...(channel !== undefined && prev.updateState.channel === undefined ? { channel } : {})
        }
      }));
    }
  } catch {
    // Ignore startup version lookup failures (e.g. non-updater mocks).
  }
}

export async function checkForUpdateIfStale(
  ctx: WorkbenchStoreContext,
  minIntervalMs = DEFAULT_STALE_UPDATE_CHECK_MS
): Promise<void> {
  if (!ctx.getUpdaterClient().supported || ctx.isDisposed()) {
    return;
  }
  const lastCheckedAt = ctx.getState().updateState.lastCheckedAt;
  if (lastCheckedAt !== undefined && Date.now() - lastCheckedAt < minIntervalMs) {
    return;
  }
  await checkForUpdate(ctx, { silent: true });
}

export function setThemePreference(ctx: WorkbenchStoreContext, pref: ThemePreference): void {
  writeStoredValue(STORAGE_KEYS.theme, pref);
  ctx.setState((prev) => ({ ...prev, themePreference: pref }));
}

export function setLocalePreference(ctx: WorkbenchStoreContext, pref: LocalePreference): void {
  writeStoredValue(STORAGE_KEYS.locale, pref);
  ctx.setState((prev) => ({ ...prev, localePreference: pref }));
}

export function setSendShortcut(ctx: WorkbenchStoreContext, pref: SendShortcutPreference): void {
  writeStoredValue(STORAGE_KEYS.sendShortcut, pref);
  ctx.setState((prev) => ({ ...prev, sendShortcut: pref }));
}

export function notifyInBackground(
  ctx: WorkbenchStoreContext,
  title: string,
  body: string
): void {
  if (!ctx.getState().generalPreferences.desktopNotifications) {
    return;
  }
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
    return;
  }
  const NotificationCtor = (globalThis as { Notification?: typeof Notification }).Notification;
  if (!NotificationCtor || NotificationCtor.permission !== 'granted') {
    return;
  }
  try {
    new NotificationCtor(title, { body });
  } catch {
    // Ignore notification construction errors in restricted WebViews.
  }
}

export function flushWorkspaceSnapshot(ctx: WorkbenchStoreContext): boolean {
  const timer = ctx.getSnapshotSaveTimer();
  if (timer !== undefined) {
    clearTimeout(timer);
    ctx.setSnapshotSaveTimer(undefined);
  }
  const s = ctx.getState();
  const snapshot: WorkspaceSnapshotV1 = {
    version: 1,
    savedAt: Date.now(),
    activeProjectId: s.activeProjectId,
    activeAgentId: s.activeAgentId,
    activeMainView: s.activeMainView,
    newChatDraft: s.newChatDraft,
    ...(s.lastSelectedEngine !== undefined ? { lastSelectedEngine: s.lastSelectedEngine } : {}),
    sidebarOpen: s.sidebarOpen,
    collapsedProjects: s.collapsedProjectIds,
    pinnedProjectIds: s.pinnedProjectIds,
    unreadAgentIds: s.unreadAgentIds,
    inspectorOpen: s.inspectorOpen,
    rightPanelTab: s.rightPanelTab,
    workbenchTabsByAgent: s.workbenchTabsByAgent,
    activeWorkbenchTabIdByAgent: s.activeWorkbenchTabIdByAgent,
    draftsByKey: s.draftsByKey,
    unsentAttachmentsByKey: s.unsentAttachmentsByKey,
    scrollTopByAgent: s.scrollTopByAgent
  };
  return writeWorkspaceSnapshot(snapshot, ctx.snapshotStorage);
}

export function scheduleWorkspaceSnapshotPersist(ctx: WorkbenchStoreContext): void {
  if (ctx.isDisposed()) {
    return;
  }
  if (ctx.snapshotDebounceMs === 0) {
    flushWorkspaceSnapshot(ctx);
    return;
  }
  const prevTimer = ctx.getSnapshotSaveTimer();
  if (prevTimer !== undefined) {
    clearTimeout(prevTimer);
  }
  const timer = setTimeout(() => {
    ctx.setSnapshotSaveTimer(undefined);
    if (!ctx.isDisposed()) {
      flushWorkspaceSnapshot(ctx);
    }
  }, ctx.snapshotDebounceMs);
  ctx.setSnapshotSaveTimer(timer);
}
