import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { UpdateChannel } from '@fugue/protocol';
import type { SettingsSection } from '../components/SettingsDialog';
import { resolveEffectiveLocale, type EffectiveLocale } from '../i18n';
import { browserHideAll, listenBrowserAgentOpened } from '../services/native-workbench-client';
import type { DesktopVaultRecoveryNotice } from '../services/desktop-bridge';
import {
  getDataDirPath,
  getDesktopUpdateChannel,
  listenNativeMenuActions,
  setDesktopUpdateChannel,
  syncNativeMenuLocale
} from '../services/updater-client';
import type {
  AppUpdateNotice,
  LocalePreference,
  ThemePreference,
  WorkbenchStore
} from '../state/workbench-store';

export interface UseAppLifecycleParams {
  store: WorkbenchStore;
  locale: EffectiveLocale;
  themePreference: ThemePreference;
  updateNotice: AppUpdateNotice | null;
  updateToastHovered: boolean;
  prefUpdateChannel?: UpdateChannel;
  anyDialogOpen: boolean;
  showRightWorkbench: boolean;
  hasActiveAgent: boolean;
  mainRef: RefObject<HTMLElement | null>;
  topLeftToolbarRef: RefObject<HTMLDivElement | null>;
  openSettings: (
    section?: SettingsSection,
    notice?: string | null,
    providerId?: string | null
  ) => void;
  onNewStandaloneChat: () => void;
  onAddProjectFlow: (bindToDraft?: boolean) => Promise<void>;
}

export function useAppLifecycle({
  store,
  locale,
  themePreference,
  updateNotice,
  updateToastHovered,
  prefUpdateChannel,
  anyDialogOpen,
  showRightWorkbench,
  hasActiveAgent,
  mainRef,
  topLeftToolbarRef,
  openSettings,
  onNewStandaloneChat,
  onAddProjectFlow
}: UseAppLifecycleParams) {
  const [dataDirPath, setDataDirPath] = useState<string | null>(null);
  const [updateChannel, setUpdateChannel] = useState<UpdateChannel>('stable');
  const channelSwitchSeqRef = useRef(0);
  const channelPersistChainRef = useRef<Promise<void>>(Promise.resolve());
  const desktopChannelRef = useRef<UpdateChannel | null>(null);

  // Bootstrap and dispose WorkbenchStore once
  useEffect(() => {
    void store.bootstrap();
    return () => {
      store.dispose();
    };
  }, [store]);

  // Resolve persistent data dir and update channel once
  useEffect(() => {
    let cancelled = false;
    void getDataDirPath()
      .then((dir) => {
        if (!cancelled && dir) setDataDirPath(dir);
      })
      .catch(() => undefined);
    void getDesktopUpdateChannel()
      .then((ch) => {
        if (!cancelled && channelSwitchSeqRef.current === 0 && desktopChannelRef.current === null) {
          desktopChannelRef.current = ch;
          setUpdateChannel(ch);
        }
      })
      .catch(() => undefined);
    const bridge = typeof window !== 'undefined' ? window.fugueDesktop : undefined;
    const applyVaultNotice = (notice: DesktopVaultRecoveryNotice) => {
      store.upsertSystemAlert({
        id: 'vault-recovery',
        kind: 'vault-recovery',
        noticeKind: notice.kind,
        backupFiles: notice.backupFiles,
        createdAt: notice.detectedAt
      });
    };
    void bridge?.getVaultRecoveryNotice?.()
      .then((notice) => {
        if (!cancelled && notice) applyVaultNotice(notice);
      })
      .catch(() => undefined);
    const unlistenVaultNotice = bridge?.onVaultRecoveryNotice?.((notice) => {
      if (!cancelled && notice) applyVaultNotice(notice);
    });
    const unlistenDaemonConnection = bridge?.onDaemonConnectionChanged?.((conn) => {
      if (!cancelled && conn?.baseUrl && conn?.daemonToken) {
        void store.rebindDaemonConnection(conn);
      }
    });
    const unlistenRecoveryFailed = bridge?.onDaemonRecoveryFailed?.((payload) => {
      if (!cancelled && payload?.message) {
        store.upsertSystemAlert({
          id: 'daemon-recovery',
          kind: 'daemon-recovery',
          detail: payload.message,
          createdAt: Date.now()
        });
      }
    });
    const unlistenInstallFailed = bridge?.onUpdaterInstallFailed?.((payload) => {
      if (!cancelled && payload?.message) {
        store.reportAsyncInstallError(payload.message);
      }
    });
    return () => {
      cancelled = true;
      unlistenVaultNotice?.();
      unlistenDaemonConnection?.();
      unlistenRecoveryFailed?.();
      unlistenInstallFailed?.();
    };
  }, [store]);

  useEffect(() => {
    if (
      channelSwitchSeqRef.current !== 0 ||
      (prefUpdateChannel !== 'stable' && prefUpdateChannel !== 'beta')
    ) {
      return;
    }
    let cancelled = false;
    setUpdateChannel(prefUpdateChannel);
    void (async () => {
      const mainChannel =
        desktopChannelRef.current ?? (await getDesktopUpdateChannel().catch(() => null));
      if (cancelled || channelSwitchSeqRef.current !== 0 || mainChannel === null) return;
      desktopChannelRef.current = mainChannel;
      if (mainChannel === prefUpdateChannel) return;
      store.resetUpdateStateForChannelSwitch(prefUpdateChannel);
      const applied = await setDesktopUpdateChannel(prefUpdateChannel).catch(() => mainChannel);
      desktopChannelRef.current = applied;
      if (!cancelled && channelSwitchSeqRef.current === 0) {
        setUpdateChannel(applied);
        if (applied !== prefUpdateChannel) store.resetUpdateStateForChannelSwitch(applied);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prefUpdateChannel, store]);

  // Listen for autonomous browser agent open events
  useEffect(() => {
    const unlisten = listenBrowserAgentOpened((ev) => {
      const targetAgentId = ev.agentId || store.getSnapshot().activeAgentId;
      if (!targetAgentId) return;
      store.openWorkbenchTab(targetAgentId, {
        kind: 'browser',
        id: ev.tabId,
        url: ev.url,
        ...(ev.title ? { title: ev.title } : {}),
        reuseSingleton: false
      });
    });
    return () => {
      unlisten();
    };
  }, [store]);

  // 30-min throttled silent foreground update check (never pops modal or navigates to Settings)
  useEffect(() => {
    const handleForegroundCheck = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void store.checkForUpdateIfStale(30 * 60 * 1000);
    };
    window.addEventListener('focus', handleForegroundCheck);
    document.addEventListener('visibilitychange', handleForegroundCheck);
    return () => {
      window.removeEventListener('focus', handleForegroundCheck);
      document.removeEventListener('visibilitychange', handleForegroundCheck);
    };
  }, [store]);

  // Sync themePreference -> <meta name="color-scheme"> and <html data-theme>
  useEffect(() => {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (themePreference === 'system') {
      meta?.setAttribute('content', 'light dark');
      delete document.documentElement.dataset.theme;
    } else {
      meta?.setAttribute('content', themePreference);
      document.documentElement.dataset.theme = themePreference;
    }
  }, [themePreference]);

  // Sync resolved locale -> <html lang> and native OS top menu bar immediately (< 200ms)
  useEffect(() => {
    document.documentElement.lang = locale;
    void syncNativeMenuLocale(locale);
  }, [locale]);

  // Auto-dismiss transient manual-menu "up-to-date" toast after 4.5s
  useEffect(() => {
    if (!updateNotice || updateNotice.kind !== 'up-to-date' || updateToastHovered) {
      return;
    }
    const timer = window.setTimeout(() => {
      store.dismissUpdateNotice();
    }, 4500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [updateNotice, updateToastHovered, store]);

  // Apply native `inert` to background shell regions while any modal dialog is open
  useEffect(() => {
    const targets = [mainRef.current, topLeftToolbarRef.current];
    for (const el of targets) {
      if (el) {
        (el as HTMLElement & { inert: boolean }).inert = anyDialogOpen;
      }
    }
    if (anyDialogOpen && typeof document !== 'undefined') {
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        (mainRef.current?.contains(activeEl) || topLeftToolbarRef.current?.contains(activeEl))
      ) {
        activeEl.blur();
      }
    }
  }, [anyDialogOpen, mainRef, topLeftToolbarRef]);

  // Hide native Chromium WebContentsView while any dialog is open or right drawer is closed
  useEffect(() => {
    if (anyDialogOpen || !showRightWorkbench) {
      void browserHideAll().catch(() => undefined);
    }
  }, [anyDialogOpen, showRightWorkbench]);

  const menuHandlersRef = useRef({
    openSettings,
    onNewStandaloneChat,
    onAddProjectFlow,
    hasActiveAgent,
    anyDialogOpen
  });
  menuHandlersRef.current = {
    openSettings,
    onNewStandaloneChat,
    onAddProjectFlow,
    hasActiveAgent,
    anyDialogOpen
  };

  // Native macOS / desktop top menu bar action bridge
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenNativeMenuActions((actionId) => {
      if (disposed) return;
      const current = menuHandlersRef.current;
      if (current.anyDialogOpen) {
        return;
      }
      switch (actionId) {
        case 'check-updates':
          void store.checkForUpdate({ silent: false, source: 'menu' });
          break;
        case 'open-settings':
          current.openSettings('general');
          break;
        case 'new-chat':
          current.onNewStandaloneChat();
          break;
        case 'open-project':
          void current.onAddProjectFlow(false);
          break;
        case 'toggle-sidebar':
          store.toggleSidebar();
          break;
        case 'toggle-right-panel':
          if (current.hasActiveAgent) {
            store.toggleInspector();
          }
          break;
        default:
          break;
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [store]);

  const handleChangeLocale = useCallback(
    (pref: LocalePreference) => {
      store.setLocalePreference(pref);
      const effective = resolveEffectiveLocale(pref);
      if (typeof document !== 'undefined') {
        document.documentElement.lang = effective;
      }
      void syncNativeMenuLocale(effective);
    },
    [store]
  );

  const handleChangeUpdateChannel = useCallback(
    async (channel: UpdateChannel) => {
      const seq = ++channelSwitchSeqRef.current;
      store.resetUpdateStateForChannelSwitch(channel);
      const applied = await setDesktopUpdateChannel(channel);
      desktopChannelRef.current = applied;
      if (channelSwitchSeqRef.current !== seq) {
        return;
      }
      if (applied !== channel) store.resetUpdateStateForChannelSwitch(applied);
      setUpdateChannel(applied);
      channelPersistChainRef.current = channelPersistChainRef.current
        .then(async () => {
          if (channelSwitchSeqRef.current !== seq) return;
          await store.updateGeneralPreferences({ updateChannel: applied });
        })
        .catch(() => undefined);
    },
    [store]
  );

  return {
    dataDirPath,
    updateChannel,
    handleChangeLocale,
    handleChangeUpdateChannel
  };
}
