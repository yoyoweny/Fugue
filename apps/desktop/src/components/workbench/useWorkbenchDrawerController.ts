import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { getMessages } from '../../i18n';
import {
  isNativeContextMenuSupported,
  popupNativeContextMenu
} from '../../services/desktop-bridge';
import {
  browserTabAction,
  browserTabClose,
  isNativeBrowserSupported,
  ptyKill
} from '../../services/native-workbench-client';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import type {
  OpenWorkbenchTabSpec,
  WorkbenchPaneTab,
  WorkbenchPaneTabKind
} from '../../state/demo-data';
import type {
  CachedFileEntry,
  DynamicWorkbenchTabKind,
  PrimaryWorkbenchTabKind,
  RightWorkbenchDrawerProps
} from './types';
import {
  buildWorkbenchTabContextMenuItems,
  executeWorkbenchTabContextAction,
  type FallbackTabContextMenuState,
  type WorkbenchTabMenuTarget
} from './workbench-tab-menu';
import {
  PROJECT_ONLY_PRIMARY_KINDS,
  makePtySessionId,
  pathBasename
} from './workbench-utils';

export function resolveTerminalPtySessionId(tab: WorkbenchPaneTab): string {
  return tab.ptySessionId?.trim() || `pty-${tab.id}`;
}

export function disposeWorkbenchTabNativeResource(tab: WorkbenchPaneTab): void {
  if (tab.kind === 'browser') {
    void browserTabClose(tab.id).catch(() => undefined);
  } else if (tab.kind === 'terminal') {
    void ptyKill(resolveTerminalPtySessionId(tab)).catch(() => undefined);
  }
}

export function useWorkbenchDrawerController(props: RightWorkbenchDrawerProps) {
  const {
    locale,
    agentId,
    isProjectAgent,
    projectName,
    tabs,
    activeTabId,
    onSelectTabId,
    onOpenTab,
    onCloseTab,
    onUpdateTab,
    onClose,
    gitDiff,
    onRefreshDiff,
    fileTree,
    onLoadFileTree,
    onReadFile
  } = props;
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  const [omniboxQuery, setOmniboxQuery] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [fallbackContextMenu, setFallbackContextMenu] =
    useState<FallbackTabContextMenuState | null>(null);
  const [browserReloadNonceById, setBrowserReloadNonceById] = useState<Record<string, number>>({});
  const [treeLoading, setTreeLoading] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [fileCache, setFileCache] = useState<Record<string, CachedFileEntry>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const treeAutoLoadedAgentRef = useRef<string | null>(null);
  const diffAutoLoadedAgentRef = useRef<string | null>(null);

  const activeTab: WorkbenchPaneTab | undefined =
    tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const activeKind: WorkbenchPaneTabKind = activeTab?.kind ?? 'new-tab';
  const activeFilePath = activeTab?.kind === 'files' ? (activeTab.filePath ?? null) : null;
  const activeFileCacheKey = activeFilePath ? `${agentId}::${activeFilePath}` : null;
  const activeFileEntry = activeFileCacheKey ? ownRecordGet(fileCache, activeFileCacheKey) : undefined;

  useEffect(() => {
    setOmniboxQuery('');
    setMoreMenuOpen(false);
    setFallbackContextMenu(null);
    diffAutoLoadedAgentRef.current = null;
    treeAutoLoadedAgentRef.current = null;
  }, [agentId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyWithFeedback = useCallback((key: string, text: string) => {
    if (!text || !navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedKey(key);
        if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedKey(null);
        }, 1600);
      })
      .catch(() => undefined);
  }, []);

  const handleRefreshDiff = useCallback(async () => {
    setDiffLoading(true);
    try {
      await onRefreshDiff();
    } finally {
      setDiffLoading(false);
    }
  }, [onRefreshDiff]);

  const handleRefreshTree = useCallback(async () => {
    setTreeLoading(true);
    try {
      await onLoadFileTree();
    } finally {
      setTreeLoading(false);
    }
  }, [onLoadFileTree]);

  const loadFileIntoCache = useCallback(
    async (relPath: string, forceReload = false) => {
      const cacheKey = `${agentId}::${relPath}`;
      const existing = ownRecordGet(fileCache, cacheKey);
      if (!forceReload && (existing?.data || existing?.loading)) return;
      setFileCache((prev) =>
        withOwnRecordValue(prev, cacheKey, { ...ownRecordGet(prev, cacheKey), loading: true, error: undefined })
      );
      try {
        const res = await onReadFile(relPath);
        setFileCache((prev) => withOwnRecordValue(prev, cacheKey, { data: res, loading: false }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setFileCache((prev) => withOwnRecordValue(prev, cacheKey, { loading: false, error: message }));
      }
    },
    [agentId, fileCache, onReadFile]
  );

  useEffect(() => {
    if (activeKind === 'files' && activeFilePath && isProjectAgent) {
      void loadFileIntoCache(activeFilePath);
    }
  }, [activeKind, activeFilePath, isProjectAgent, loadFileIntoCache]);

  useEffect(() => {
    if (
      (activeKind === 'diff' || activeKind === 'files') &&
      isProjectAgent &&
      gitDiff === undefined &&
      diffAutoLoadedAgentRef.current !== agentId
    ) {
      diffAutoLoadedAgentRef.current = agentId;
      void handleRefreshDiff();
    }
  }, [activeKind, isProjectAgent, gitDiff, agentId, handleRefreshDiff]);

  useEffect(() => {
    if (
      (activeKind === 'files' || (activeKind === 'new-tab' && omniboxQuery.trim().length > 0)) &&
      isProjectAgent &&
      fileTree === undefined &&
      treeAutoLoadedAgentRef.current !== agentId
    ) {
      treeAutoLoadedAgentRef.current = agentId;
      void handleRefreshTree();
    }
  }, [activeKind, omniboxQuery, isProjectAgent, fileTree, agentId, handleRefreshTree]);

  useEffect(() => {
    for (const tab of tabs) {
      if (tab.kind === 'terminal' && !tab.ptySessionId) {
        onUpdateTab(tab.id, {
          ptySessionId: makePtySessionId(agentId),
          title: tab.title || projectName || m.rightPanel.tabs.terminal
        });
      }
    }
  }, [tabs, agentId, projectName, m.rightPanel.tabs.terminal, onUpdateTab]);

  const handleCloseTabInstance = (tab: WorkbenchPaneTab) => {
    disposeWorkbenchTabNativeResource(tab);
    onCloseTab(tab.id);
  };

  const handleCloseOtherTabInstances = (keepTab: WorkbenchPaneTab) => {
    const others = tabs.filter((tab) => tab.id !== keepTab.id);
    if (others.length === 0) {
      return;
    }
    onSelectTabId(keepTab.id);
    for (const other of others) {
      handleCloseTabInstance(other);
    }
  };

  const handleRefreshBrowserTab = (tab: WorkbenchPaneTab) => {
    if (isNativeBrowserSupported()) {
      void browserTabAction({ tabId: tab.id, action: 'reload' }).catch(() => undefined);
      return;
    }
    setBrowserReloadNonceById((prev) =>
      withOwnRecordValue(prev, tab.id, (ownRecordGet(prev, tab.id) ?? 0) + 1)
    );
  };

  const handleCreateTerminalTab = () => {
    if (!isProjectAgent) {
      return;
    }
    onOpenTab({
      kind: 'terminal',
      title: projectName || m.rightPanel.tabs.terminal,
      ptySessionId: makePtySessionId(agentId),
      reuseSingleton: false
    });
  };

  const handleCreateBrowserTab = () => {
    onOpenTab({ kind: 'browser', title: m.rightPanel.tabs.browser, reuseSingleton: false });
  };

  const morphOrOpenTab = (spec: OpenWorkbenchTabSpec) => {
    const ptySessionId =
      spec.kind === 'terminal'
        ? (spec.ptySessionId ?? makePtySessionId(agentId))
        : spec.ptySessionId;
    if (activeTab && activeTab.kind === 'new-tab') {
      onUpdateTab(activeTab.id, {
        kind: spec.kind,
        title: spec.title,
        filePath: spec.filePath,
        url: spec.url,
        ptySessionId
      });
      return;
    }
    onOpenTab({ ...spec, ptySessionId });
  };

  const handleSelectPrimaryKind = (kind: PrimaryWorkbenchTabKind) => {
    if (!isProjectAgent && PROJECT_ONLY_PRIMARY_KINDS.has(kind)) return;
    if (activeTab?.kind === kind) return;
    const existing = [...tabs].reverse().find((t) => t.kind === kind);
    if (existing) {
      onSelectTabId(existing.id);
      return;
    }
    const title =
      kind === 'diff'
        ? m.rightPanel.tabs.diff
        : kind === 'files'
          ? m.rightPanel.tabs.files
          : kind === 'terminal'
            ? projectName || m.rightPanel.tabs.terminal
            : m.rightPanel.tabs.browser;
    onOpenTab({
      kind,
      title,
      reuseSingleton: true,
      ...(kind === 'terminal' ? { ptySessionId: makePtySessionId(agentId) } : {})
    });
  };

  const handleSelectDynamicKind = (kind: DynamicWorkbenchTabKind) => {
    const existing = [...tabs].reverse().find((t) => t.kind === kind);
    if (existing) {
      onSelectTabId(existing.id);
      return;
    }
    const title =
      kind === 'artifact'
        ? zh
          ? '画布预览'
          : 'Artifact'
        : kind === 'swarm'
          ? m.rightPanel.tabs.swarm
          : kind === 'inspector'
            ? m.rightPanel.tabs.inspector
            : m.rightPanel.tabs.sideChat;
    onOpenTab({ kind, title, reuseSingleton: true });
  };

  const handleCreateNewTabForContext = () => {
    if (activeKind === 'terminal' && isProjectAgent) {
      handleCreateTerminalTab();
    } else if (activeKind === 'browser') {
      handleCreateBrowserTab();
    } else {
      onOpenTab({ kind: 'new-tab', title: m.rightPanel.tabs.newTab });
    }
  };

  const runTabContextAction = (
    actionId: string | null | undefined,
    target: WorkbenchTabMenuTarget
  ) => {
    executeWorkbenchTabContextAction(actionId, target, {
      onNewTerminalTab: handleCreateTerminalTab,
      onNewBrowserTab: handleCreateBrowserTab,
      onRefreshDiff: () => {
        void handleRefreshDiff();
      },
      onRefreshFiles: (tab) => {
        void handleRefreshTree();
        if (tab?.filePath) {
          void loadFileIntoCache(tab.filePath, true);
        }
      },
      onRefreshBrowser: handleRefreshBrowserTab,
      onCloseTabInstance: handleCloseTabInstance,
      onCloseOtherTabInstances: handleCloseOtherTabInstances,
      onCloseWorkbench: onClose
    });
  };

  const handleTabContextMenu = (
    event: ReactMouseEvent<HTMLElement>,
    target: WorkbenchTabMenuTarget
  ) => {
    const items = buildWorkbenchTabContextMenuItems({
      locale,
      isProjectAgent,
      tabs,
      target
    });
    if (isNativeContextMenuSupported()) {
      setFallbackContextMenu(null);
      void popupNativeContextMenu({ items }).then((selectedId) => {
        if (selectedId) {
          runTabContextAction(selectedId, target);
        }
      });
      return;
    }
    setFallbackContextMenu({
      x: event.clientX,
      y: event.clientY,
      target,
      items
    });
  };

  const closeFallbackContextMenu = useCallback(() => {
    setFallbackContextMenu(null);
  }, []);

  const handleSelectFallbackContextMenu = (actionId: string) => {
    const current = fallbackContextMenu;
    setFallbackContextMenu(null);
    if (current) {
      runTabContextAction(actionId, current.target);
    }
  };

  const handleOpenFileFromTree = (relPath: string) => {
    const base = pathBasename(relPath);
    if (activeTab && activeTab.kind === 'files') {
      onUpdateTab(activeTab.id, { filePath: relPath, title: base, scrollLine: undefined });
    } else {
      onOpenTab({ kind: 'files', filePath: relPath, title: base });
    }
    void loadFileIntoCache(relPath);
  };

  return {
    omniboxQuery,
    setOmniboxQuery,
    moreMenuOpen,
    setMoreMenuOpen,
    fallbackContextMenu,
    closeFallbackContextMenu,
    handleSelectFallbackContextMenu,
    handleTabContextMenu,
    browserReloadNonceById,
    treeLoading,
    diffLoading,
    copiedKey,
    activeTab,
    activeKind,
    activeFilePath,
    activeFileEntry,
    copyWithFeedback,
    handleRefreshDiff,
    handleRefreshTree,
    handleRefreshBrowserTab,
    loadFileIntoCache,
    handleCloseTabInstance,
    handleCloseOtherTabInstances,
    morphOrOpenTab,
    handleSelectPrimaryKind,
    handleSelectDynamicKind,
    handleCreateNewTabForContext,
    handleOpenFileFromTree
  };
}
