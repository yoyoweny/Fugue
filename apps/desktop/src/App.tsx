import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties
} from 'react';
import {
  ArrowClockwise,
  ArrowRight,
  CaretDown,
  CaretUp,
  Check,
  CheckCircle,
  Copy,
  FolderPlus,
  FolderSimple,
  GitBranch,
  NotePencil,
  SidebarSimple,
  Sparkle,
  WarningCircle,
  X
} from '@phosphor-icons/react';
import {
  computeTriggerThreshold,
  inferProviderAccountId,
  isAcpEngineType,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type UpdateChannel
} from '@fugue/protocol';
import { ChatStage } from './components/ChatStage';
import {
  ApprovalCardsList,
  sortPendingApprovalsForDock
} from './components/chat/ApprovalChoiceCards';
import { CitationDialog } from './components/CitationDialog';
import { CollabTopologyView } from './components/CollabTopologyView';
import { CommandPalette } from './components/CommandPalette';
import { RightWorkbenchDrawer } from './components/RightWorkbenchDrawer';
import type { SettingsSection } from './components/SettingsDialog';
import { RegisterProjectDialog } from './components/SetupDialogs';
import { Sidebar } from './components/Sidebar';
import { FugueMark } from './components/ui/FugueMark';
import { WindowTitlebarControls } from './components/WindowTitlebarControls';
import { getMessages, modKeyLabel, resolveEffectiveLocale } from './i18n';
import { pickWorkspaceDirectory } from './services/daemon-client';
import { isDesktopShell, isMacDesktopShell, isWindowsDesktopShell } from './services/desktop-bridge';
import {
  browserHideAll,
  findInPage,
  isNativeFindInPageSupported,
  listenBrowserAgentOpened,
  listenFoundInPage,
  stopFindInPage
} from './services/native-workbench-client';
import {
  getDataDirPath,
  getDesktopUpdateChannel,
  listenNativeMenuActions,
  revealDataDir,
  setDesktopUpdateChannel,
  syncNativeMenuLocale
} from './services/updater-client';
import { computeSweetSpotGauge } from './state/inspector-metrics';
import { GENERAL_PROJECT_ID, WorkbenchStore } from './state/workbench-store';

const SettingsDialog = lazy(() =>
  import('./components/SettingsDialog').then((mod) => ({ default: mod.SettingsDialog }))
);
const ProjectSettingsDialog = lazy(() =>
  import('./components/ProjectSettingsDialog').then((mod) => ({
    default: mod.ProjectSettingsDialog
  }))
);
const AccountSyncDialog = lazy(() =>
  import('./components/AccountSyncDialog').then((mod) => ({
    default: mod.AccountSyncDialog
  }))
);

function collectDomFindMatches(container: HTMLElement | null, query: string): HTMLElement[] {
  const needle = query.trim().toLowerCase();
  if (!container || !needle || typeof document === 'undefined') {
    return [];
  }
  const matches: HTMLElement[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !parent.closest('[data-find-bar="true"]')) {
      const text = (node.textContent ?? '').toLowerCase();
      if (text.length > 0) {
        let pos = text.indexOf(needle);
        while (pos !== -1) {
          matches.push(parent);
          pos = text.indexOf(needle, pos + needle.length);
        }
      }
    }
    node = walker.nextNode();
  }
  return matches;
}

export function App() {
  const storeRef = useRef<WorkbenchStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new WorkbenchStore();
  }
  const store = storeRef.current;

  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [projectDialogBindToDraft, setProjectDialogBindToDraft] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  const [settingsInitialProviderId, setSettingsInitialProviderId] = useState<string | null>(null);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [activeCollabGroupId, setActiveCollabGroupId] = useState<string | null>(null);
  const [restartingDaemon, setRestartingDaemon] = useState(false);
  const [dataDirPath, setDataDirPath] = useState<string | null>(null);
  const [updateToastHovered, setUpdateToastHovered] = useState(false);
  const [copiedHeaderAgentId, setCopiedHeaderAgentId] = useState<string | null>(null);
  const copiedHeaderTimerRef = useRef<number | null>(null);
  const [findBarOpen, setFindBarOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatches, setFindMatches] = useState<{ active: number; total: number }>({
    active: 0,
    total: 0
  });
  const [topBarPopoverOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [accountSyncDialogOpen, setAccountSyncDialogOpen] = useState(false);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [updateChannel, setUpdateChannel] = useState<UpdateChannel>('stable');
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const topLeftToolbarRef = useRef<HTMLDivElement | null>(null);
  const domMatchIndexRef = useRef(0);

  const macOverlay = useMemo(() => isMacDesktopShell(), []);
  const windowsOverlay = useMemo(() => isWindowsDesktopShell(), []);
  const mod = useMemo(() => modKeyLabel(), []);

  const locale = useMemo(
    () => resolveEffectiveLocale(state.localePreference),
    [state.localePreference]
  );
  const m = useMemo(() => getMessages(locale), [locale]);

  useEffect(() => {
    void store.bootstrap();
    return () => {
      store.dispose();
    };
  }, [store]);

  // Resolve persistent data directory path once for Settings -> Data & Diagnostics
  useEffect(() => {
    let cancelled = false;
    void getDataDirPath()
      .then((dir) => {
        if (!cancelled && dir) {
          setDataDirPath(dir);
        }
      })
      .catch(() => undefined);
    void getDesktopUpdateChannel()
      .then((ch) => {
        if (!cancelled) {
          setUpdateChannel(ch);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync daemon-persisted updateChannel preference if set
  useEffect(() => {
    const prefChannel = state.generalPreferences.updateChannel;
    if (prefChannel === 'stable' || prefChannel === 'beta') {
      setUpdateChannel(prefChannel);
    }
  }, [state.generalPreferences.updateChannel]);

  // Listen for Electron browser_open IPC notifications from autonomous browser agent tools
  useEffect(() => {
    const unlisten = listenBrowserAgentOpened((ev) => {
      const targetAgentId = ev.agentId || store.getSnapshot().activeAgentId;
      if (!targetAgentId) {
        return;
      }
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

  // 30-min throttled foreground update recheck on window focus / visibility restore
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
    if (state.themePreference === 'system') {
      meta?.setAttribute('content', 'light dark');
      delete document.documentElement.dataset.theme;
    } else {
      meta?.setAttribute('content', state.themePreference);
      document.documentElement.dataset.theme = state.themePreference;
    }
  }, [state.themePreference]);

  useEffect(() => {
    return () => {
      if (copiedHeaderTimerRef.current !== null) {
        window.clearTimeout(copiedHeaderTimerRef.current);
      }
    };
  }, []);

  const handleCopyHeaderAgentId = useCallback((agentId: string) => {
    const write = async () => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(agentId);
          return;
        } catch {
          // Fall back to execCommand below
        }
      }
      if (typeof document !== 'undefined') {
        const ta = document.createElement('textarea');
        ta.value = agentId;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
        } catch {
          // Ignore fallback errors
        }
        document.body.removeChild(ta);
      }
    };
    void write().then(() => {
      setCopiedHeaderAgentId(agentId);
      if (copiedHeaderTimerRef.current !== null) {
        window.clearTimeout(copiedHeaderTimerRef.current);
      }
      copiedHeaderTimerRef.current = window.setTimeout(() => {
        copiedHeaderTimerRef.current = null;
        setCopiedHeaderAgentId(null);
      }, 1800);
    });
  }, []);

  // Auto-dismiss transient "up-to-date" update toast after 4.5s (paused on hover)
  useEffect(() => {
    const notice = state.updateNotice;
    if (!notice || notice.kind !== 'up-to-date' || updateToastHovered) {
      return;
    }
    const timer = window.setTimeout(() => {
      store.dismissUpdateNotice();
    }, 4500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [state.updateNotice, updateToastHovered, store]);

  // Sync resolved locale -> <html lang> and native macOS/desktop top menu bar
  useEffect(() => {
    document.documentElement.lang = locale;
    void syncNativeMenuLocale(locale);
  }, [locale]);

  const realProjects = useMemo(
    () => state.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID),
    [state.projects]
  );

  const standaloneChats = store.getStandaloneChats();

  const activeAgent = useMemo(
    () => state.agents.find((a) => a.agentId === state.activeAgentId),
    [state.agents, state.activeAgentId]
  );

  const activeProject = useMemo(
    () =>
      state.projects.find(
        (p) => p.projectId === (activeAgent?.projectId ?? state.activeProjectId)
      ),
    [state.projects, activeAgent, state.activeProjectId]
  );

  const isStandaloneActive =
    !activeAgent || activeAgent.projectId === GENERAL_PROJECT_ID;

  const enabledModels = store.listEnabledModels();
  const enabledBridges = useMemo(
    () => state.bridgeStatuses.filter((b) => b.enabled && b.available),
    [state.bridgeStatuses]
  );
  const enabledAcpAgents = useMemo(
    () => state.acpAgents.filter((a) => a.enabled && a.available),
    [state.acpAgents]
  );
  const hasOnlineRemoteHost = useMemo(
    () =>
      Boolean(
        state.cloudStatus.loggedIn &&
          state.cloudStatus.devices.some(
            (d) =>
              d.online &&
              d.isHostNode &&
              d.deviceId !== state.cloudStatus.deviceId
          )
      ),
    [state.cloudStatus]
  );
  const hasAnyActiveModel =
    enabledModels.length > 0 ||
    enabledAcpAgents.length > 0 ||
    enabledBridges.length > 0 ||
    hasOnlineRemoteHost;

  const settingsProject = useMemo(
    () =>
      state.projectSettingsProjectId
        ? realProjects.find((p) => p.projectId === state.projectSettingsProjectId) ?? null
        : null,
    [realProjects, state.projectSettingsProjectId]
  );

  const anyDialogOpen =
    settingsDialogOpen ||
    projectDialogOpen ||
    commandPaletteOpen ||
    accountSyncDialogOpen ||
    Boolean(settingsProject) ||
    Boolean(state.activeCitation);

  const isDaemonError = state.connectionMode === 'error';

  // P1-06: Apply native `inert` to background shell regions while any modal dialog is open
  // so Tab/Enter keyboard input inside Settings/Dialogs can never bleed into background chat.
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
  }, [anyDialogOpen]);

  const closeFindBar = useCallback(() => {
    setFindBarOpen(false);
    setFindMatches({ active: 0, total: 0 });
    domMatchIndexRef.current = 0;
    if (isNativeFindInPageSupported()) {
      void stopFindInPage('clearSelection').catch(() => undefined);
    }
  }, []);

  const runFindQuery = useCallback(
    (query: string, opts?: { forward?: boolean; findNext?: boolean }) => {
      const trimmed = query.trim();
      if (!trimmed) {
        setFindMatches({ active: 0, total: 0 });
        domMatchIndexRef.current = 0;
        if (isNativeFindInPageSupported()) {
          void stopFindInPage('clearSelection').catch(() => undefined);
        }
        return;
      }
      if (isNativeFindInPageSupported()) {
        void findInPage(trimmed, {
          forward: opts?.forward ?? true,
          findNext: opts?.findNext ?? false
        }).catch(() => undefined);
        return;
      }
      const domMatches = collectDomFindMatches(mainRef.current, trimmed);
      if (domMatches.length === 0) {
        domMatchIndexRef.current = 0;
        setFindMatches({ active: 0, total: 0 });
        return;
      }
      let nextIdx = 0;
      if (opts?.findNext) {
        const step = opts.forward === false ? -1 : 1;
        nextIdx = (domMatchIndexRef.current + step + domMatches.length) % domMatches.length;
      }
      domMatchIndexRef.current = nextIdx;
      setFindMatches({ active: nextIdx + 1, total: domMatches.length });
      domMatches[nextIdx]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    },
    []
  );

  // Subscribe to native Chromium `found-in-page` ordinal counts while Find bar is open
  useEffect(() => {
    if (!findBarOpen || !isNativeFindInPageSupported()) {
      return;
    }
    const unlisten = listenFoundInPage((ev) => {
      setFindMatches({
        active: ev.activeMatchOrdinal,
        total: ev.matches
      });
    });
    return () => {
      unlisten();
    };
  }, [findBarOpen]);

  // Dismiss Find bar cleanly when switching agents or opening a modal dialog
  useEffect(() => {
    if (findBarOpen && anyDialogOpen) {
      closeFindBar();
    }
  }, [anyDialogOpen, closeFindBar, findBarOpen]);

  useEffect(() => {
    if (findBarOpen) {
      setFindMatches({ active: 0, total: 0 });
      domMatchIndexRef.current = 0;
      if (findQuery.trim()) {
        runFindQuery(findQuery, { forward: true, findNext: false });
      }
    }
  }, [state.activeAgentId]); // eslint-disable-line react-hooks/exhaustive-deps

  const openSettings = useCallback(
    (
      section: SettingsSection = 'general',
      notice: string | null = null,
      providerId: string | null = null
    ) => {
      setSettingsSection(section);
      setSettingsNotice(notice);
      setSettingsInitialProviderId(providerId);
      setSettingsDialogOpen(true);
    },
    []
  );

  const handleRestartDaemon = useCallback(async () => {
    if (restartingDaemon) {
      return;
    }
    setRestartingDaemon(true);
    try {
      await store.restartDaemon();
    } finally {
      setRestartingDaemon(false);
    }
  }, [restartingDaemon, store]);

  const handleNewStandaloneChat = useCallback(() => {
    if (!hasAnyActiveModel) {
      openSettings('providers', m.stage.needModelBanner);
      return;
    }
    store.startNewChatDraft(null);
  }, [hasAnyActiveModel, openSettings, m.stage.needModelBanner, store]);

  const handleCreateProjectAgent = useCallback(
    (projectId: string) => {
      if (!hasAnyActiveModel) {
        openSettings('providers', m.stage.needModelBanner);
        return;
      }
      store.startNewChatDraft(projectId);
    },
    [hasAnyActiveModel, openSettings, m.stage.needModelBanner, store]
  );

  // Global keyboard shortcuts (Cmd/Ctrl+B sidebar, Cmd/Ctrl+N new chat, Cmd/Ctrl+I inspector, Cmd/Ctrl+, settings)
  useEffect(() => {
    const handleGlobalKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (isDaemonError) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'k') {
        const otherModalOpen =
          settingsDialogOpen ||
          projectDialogOpen ||
          Boolean(settingsProject) ||
          Boolean(state.activeCitation);
        if (otherModalOpen) {
          return;
        }
        event.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      if (event.key === ',') {
        const otherModalOpen =
          projectDialogOpen || Boolean(settingsProject) || Boolean(state.activeCitation);
        if (otherModalOpen) {
          return;
        }
        event.preventDefault();
        setSettingsDialogOpen((prev) => {
          if (!prev) {
            setSettingsSection('general');
            setSettingsNotice(null);
            setSettingsInitialProviderId(null);
          }
          return !prev;
        });
        return;
      }
      if (anyDialogOpen) {
        return;
      }
      if (key === 'f') {
        event.preventDefault();
        setFindBarOpen(true);
        window.requestAnimationFrame(() => {
          const el = findInputRef.current;
          if (el) {
            el.focus();
            el.select();
          }
        });
      } else if (key === 'b') {
        event.preventDefault();
        store.toggleSidebar();
      } else if (key === 'n') {
        event.preventDefault();
        handleNewStandaloneChat();
      } else if (key === 'i') {
        if (activeAgent) {
          event.preventDefault();
          store.toggleInspector();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, [
    store,
    activeAgent,
    handleNewStandaloneChat,
    anyDialogOpen,
    isDaemonError,
    settingsDialogOpen,
    projectDialogOpen,
    settingsProject,
    state.activeCitation
  ]);

  const handleAddProjectFlow = useCallback(
    async (bindToDraft = false) => {
      if (isDesktopShell()) {
        try {
          const pickedPath = await pickWorkspaceDirectory();
          if (pickedPath) {
            await store.addProjectWorkspace(pickedPath, undefined, { bindToDraft });
          }
          return;
        } catch {
          // Fall back to the manual project registration dialog when native picker/registration fails.
        }
      }
      setProjectDialogBindToDraft(bindToDraft);
      setProjectDialogOpen(true);
    },
    [store]
  );

  const menuHandlersRef = useRef({
    openSettings,
    handleNewStandaloneChat,
    handleAddProjectFlow,
    hasActiveAgent: Boolean(activeAgent)
  });
  menuHandlersRef.current = {
    openSettings,
    handleNewStandaloneChat,
    handleAddProjectFlow,
    hasActiveAgent: Boolean(activeAgent)
  };

  // Native macOS / desktop top menu bar action bridge
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenNativeMenuActions((actionId) => {
      if (disposed) {
        return;
      }
      const current = menuHandlersRef.current;
      switch (actionId) {
        case 'check-updates':
          void store.checkForUpdate({ silent: false, source: 'menu' });
          break;
        case 'open-settings':
          current.openSettings('general');
          break;
        case 'new-chat':
          current.handleNewStandaloneChat();
          break;
        case 'open-project':
          void current.handleAddProjectFlow(false);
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
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [store]);

  const projectAgents = useMemo(() => {
    const targetProjectId = activeAgent?.projectId ?? state.activeProjectId;
    return targetProjectId ? store.getProjectAgents(targetProjectId) : [];
  }, [store, activeAgent, state.activeProjectId, state.agents]);

  const projectGroups = useMemo(() => {
    const targetProjectId =
      activeAgent && activeAgent.projectId !== GENERAL_PROJECT_ID
        ? activeAgent.projectId
        : state.activeProjectId && state.activeProjectId !== GENERAL_PROJECT_ID
          ? state.activeProjectId
          : null;
    if (!targetProjectId) {
      return [];
    }
    return state.collabGroups.filter((g) => g.projectId === targetProjectId);
  }, [state.collabGroups, activeAgent, state.activeProjectId]);

  const activeMembership = useMemo(
    () =>
      activeAgent
        ? state.collabMembers.find(
            (member) =>
              member.agentId === activeAgent.agentId &&
              projectGroups.some((g) => g.groupId === member.groupId)
          )
        : undefined,
    [state.collabMembers, activeAgent, projectGroups]
  );

  const activeGroup = useMemo(() => {
    if (activeCollabGroupId) {
      const explicit = projectGroups.find((g) => g.groupId === activeCollabGroupId);
      if (explicit) {
        return explicit;
      }
    }
    if (activeMembership) {
      return projectGroups.find((g) => g.groupId === activeMembership.groupId);
    }
    return projectGroups[0];
  }, [activeCollabGroupId, activeMembership, projectGroups]);

  const activeGroupTasks = useMemo(
    () => (activeGroup ? state.tasks.filter((t) => t.groupId === activeGroup.groupId) : []),
    [state.tasks, activeGroup]
  );

  const EMPTY_MESSAGES = useMemo(() => [] as typeof state.messages, []);
  const activeAgentRawMessages = activeAgent
    ? state.messagesByAgent[activeAgent.agentId]
    : undefined;
  const agentMessages = useMemo(
    () => {
      if (!activeAgent) {
        return EMPTY_MESSAGES;
      }
      if (!activeAgentRawMessages) {
        return EMPTY_MESSAGES;
      }
      return activeAgentRawMessages.every((msg) => msg.projectId === activeAgent.projectId)
        ? activeAgentRawMessages
        : activeAgentRawMessages.filter((msg) => msg.projectId === activeAgent.projectId);
    },
    [activeAgentRawMessages, activeAgent, EMPTY_MESSAGES]
  );

  const agentDiffs = useMemo(
    () =>
      activeAgent
        ? state.diffs.filter(
            (d) =>
              d.projectId === activeAgent.projectId &&
              d.agentId === activeAgent.agentId
          )
        : [],
    [state.diffs, activeAgent]
  );

  const sortedPendingApprovals = useMemo(
    () => sortPendingApprovalsForDock(state.approvals, activeAgent?.agentId),
    [state.approvals, activeAgent?.agentId]
  );

  const pendingApprovalAgentIds = useMemo(
    () => new Set(sortedPendingApprovals.map((a) => a.agentId)),
    [sortedPendingApprovals]
  );

  const unreadAgentIdSet = useMemo(
    () => new Set(state.unreadAgentIds),
    [state.unreadAgentIds]
  );

  const archivedAgents = useMemo(
    () => state.agents.filter((a) => a.archivedAt !== undefined),
    [state.agents]
  );

  const handleChangeUpdateChannel = useCallback(
    async (channel: UpdateChannel) => {
      const applied = await setDesktopUpdateChannel(channel);
      setUpdateChannel(applied);
      void store.updateGeneralPreferences({ updateChannel: applied }).catch(() => undefined);
    },
    [store]
  );

  const activeModel = useMemo(
    () => state.models.find((model) => model.id === activeAgent?.modelId),
    [state.models, activeAgent]
  );

  const activeConfiguredModel = useMemo(
    () => state.configuredModels.find((item) => item.modelId === activeAgent?.modelId),
    [state.configuredModels, activeAgent?.modelId]
  );

  const resolveActiveProviderTarget = useCallback((): string | null => {
    const engineType = activeAgent?.engineType ?? state.newChatDraft?.engineType;
    if (
      engineType === 'bridge:codex' ||
      engineType === 'bridge:opencode' ||
      (engineType && isAcpEngineType(engineType))
    ) {
      return engineType;
    }
    const modelId = activeAgent?.modelId ?? state.newChatDraft?.modelId;
    if (!modelId) {
      return null;
    }
    const configured = state.configuredModels.find((item) => item.modelId === modelId);
    if (configured) {
      return inferProviderAccountId({
        provider: configured.provider,
        providerId: configured.providerId,
        dialect: configured.dialect,
        baseUrl: configured.baseUrl,
        modelId: configured.modelId
      });
    }
    const profile =
      activeModel?.id === modelId
        ? activeModel
        : state.models.find((item) => item.id === modelId);
    if (profile) {
      return inferProviderAccountId({
        provider: profile.provider,
        providerId: profile.providerId,
        dialect: profile.dialect,
        baseUrl: profile.baseUrl,
        modelId: profile.id
      });
    }
    const lower = modelId.toLowerCase();
    const guessedProvider = lower.includes('claude')
      ? 'anthropic'
      : lower.includes('gemini')
        ? 'gemini'
        : 'openai-compat';
    return inferProviderAccountId({
      provider: guessedProvider,
      modelId
    });
  }, [activeAgent, state.newChatDraft, state.configuredModels, activeModel, state.models]);

  const agentInspectorTurns = useMemo(() => {
    if (!activeAgent) {
      return [];
    }
    return state.inspectorTurns.filter(
      (t) => t.projectId === activeAgent.projectId && t.agentId === activeAgent.agentId
    );
  }, [state.inspectorTurns, activeAgent]);

  const latestTurn = useMemo(
    () =>
      [...agentInspectorTurns].sort(
        (a, b) => b.timestamp - a.timestamp || b.turn - a.turn
      )[0],
    [agentInspectorTurns]
  );

  const { latestGauge, showProjectionHint } = useMemo(() => {
    if (!latestTurn) {
      return { latestGauge: undefined, showProjectionHint: false };
    }
    const isSameModel = activeAgent?.modelId === latestTurn.modelId;
    const effectiveContextLimit =
      activeConfiguredModel?.effectiveContextLimit ??
      activeModel?.effectiveContextLimit ??
      latestTurn.effectiveContextLimit;
    const maxContextWindow =
      activeConfiguredModel?.maxContextWindow ??
      activeModel?.maxContextWindow ??
      Math.max(effectiveContextLimit, latestTurn.effectiveContextLimit);
    const maxOutputTokens =
      activeConfiguredModel?.maxOutputTokens ?? activeModel?.maxOutputTokens ?? 16_384;
    const triggerThreshold = isSameModel
      ? latestTurn.triggerThreshold
      : computeTriggerThreshold({
          maxContextWindow,
          effectiveContextLimit,
          maxOutputTokens
        });
    const gauge = computeSweetSpotGauge(latestTurn.estimatedInputTokens, {
      triggerThreshold,
      effectiveContextLimit,
      maxContextWindow
    });
    const exceedsSelectedModel = Boolean(
      activeAgent &&
        !isSameModel &&
        latestTurn.estimatedInputTokens >= triggerThreshold
    );
    return {
      latestGauge: gauge,
      showProjectionHint: exceedsSelectedModel
    };
  }, [latestTurn, activeAgent, activeConfiguredModel, activeModel]);

  const agentCompactions = useMemo(() => {
    if (!activeAgent) {
      return [];
    }
    return state.compactions.filter(
      (c) => c.projectId === activeAgent.projectId && c.agentId === activeAgent.agentId
    );
  }, [state.compactions, activeAgent]);

  const teamCompletedCount = activeGroupTasks.filter((t) => t.status === 'completed').length;

  const handleSendFromStage = useCallback(
    async (
      prompt: string,
      attachments?: readonly ChatImageAttachment[],
      fileAttachments?: readonly ChatFileAttachment[]
    ) => {
      if (!hasAnyActiveModel) {
        openSettings('providers', m.stage.needModelBanner);
        return;
      }
      if (!activeAgent && state.newChatDraft) {
        await store.submitDraftPrompt(prompt, {
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          ...(fileAttachments && fileAttachments.length > 0 ? { fileAttachments } : {})
        });
        return;
      }
      if (!activeAgent) {
        return;
      }
      await store.sendChatMessage(prompt, {
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(fileAttachments && fileAttachments.length > 0 ? { fileAttachments } : {})
      });
    },
    [hasAnyActiveModel, openSettings, m.stage.needModelBanner, activeAgent, state.newChatDraft, store]
  );

  const draftProjectGit = state.newChatDraft?.projectId
    ? state.projectGitById[state.newChatDraft.projectId]
    : undefined;
  const draftProjectGitLoading = Boolean(
    state.newChatDraft?.projectId && state.projectGitLoadingById[state.newChatDraft.projectId]
  );
  const isDraftMode = !activeAgent && Boolean(state.newChatDraft);
  const activeComposerKey = isDraftMode
    ? state.newChatDraft?.projectId
      ? `draft:project:${state.newChatDraft.projectId}`
      : 'draft:standalone'
    : activeAgent
      ? `agent:${activeAgent.agentId}`
      : 'idle';
  const activeRemoteTarget = state.remoteTargetByKey[activeComposerKey] ?? null;
  const draftProject = useMemo(
    () =>
      state.newChatDraft?.projectId
        ? realProjects.find((p) => p.projectId === state.newChatDraft?.projectId) ?? null
        : null,
    [realProjects, state.newChatDraft?.projectId]
  );
  const draftBranchName =
    state.newChatDraft?.baseBranch ??
    draftProjectGit?.currentBranch ??
    draftProjectGit?.branches[0] ??
    null;
  const isDraftWorktree = Boolean(
    state.newChatDraft?.isolationMode === 'git_worktree' &&
      draftProjectGit?.isGitRepo &&
      draftProjectGit.worktreeSupported !== false
  );

  const showRightWorkbench = Boolean(activeAgent && state.inspectorOpen);
  const activeAgentGitDiff = activeAgent
    ? state.workspaceGitDiffByAgent[activeAgent.agentId]
    : undefined;
  const activeDiffCount = activeAgentGitDiff?.files.length ?? 0;
  const activeDiffTotals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of activeAgentGitDiff?.files ?? []) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { additions, deletions };
  }, [activeAgentGitDiff]);
  const activePendingChoices = activeAgent
    ? (state.pendingChoicesByAgent[activeAgent.agentId] ?? [])
    : [];
  const activeResolvedChoices = useMemo(
    () =>
      activeAgent
        ? Object.values(state.resolvedChoicesByCallId)
            .filter((item) => item.agentId === activeAgent.agentId)
            .sort((a, b) => a.resolvedAt - b.resolvedAt)
        : [],
    [state.resolvedChoicesByCallId, activeAgent]
  );
  const activeSwarmSession = activeAgent
    ? state.swarmSessionsByAgent[activeAgent.agentId]
    : undefined;
  const activeSwarmMode = activeAgent
    ? Boolean(state.swarmModeByAgent[activeAgent.agentId])
    : Boolean(state.newChatDraft?.swarmMode);
  const activeWorkbenchTabs = activeAgent
    ? (state.workbenchTabsByAgent[activeAgent.agentId] ?? [])
    : [];
  const activeWorkbenchTabId = activeAgent
    ? (state.activeWorkbenchTabIdByAgent[activeAgent.agentId] ?? activeWorkbenchTabs[0]?.id ?? '')
    : '';
  const activeSwarmWorkingCount = useMemo(
    () =>
      activeSwarmSession
        ? activeSwarmSession.workers.filter((w) => w.state === 'working').length
        : 0,
    [activeSwarmSession]
  );
  const isSwarmLive = activeSwarmSession?.status === 'active';

  // Occlude native Chromium WebContentsView when a modal dialog or top-bar popover is open
  // (NEVER during live splitter resize and NEVER for transient update toasts!)
  const browserOccluded = anyDialogOpen || topBarPopoverOpen;

  useEffect(() => {
    if (browserOccluded || !showRightWorkbench) {
      void browserHideAll().catch(() => undefined);
    }
  }, [browserOccluded, showRightWorkbench]);
  const stageHeaderLeftPad = state.sidebarOpen
    ? 'pl-7'
    : macOverlay
      ? 'pl-[150px]'
      : 'pl-[84px]';
  const isBootingDesktop = isDesktopShell() && state.connectionMode === 'connecting';
  const hasRealWorktree = Boolean(
    activeAgent &&
      activeAgent.isolationMode === 'git_worktree' &&
      (activeAgent.worktreeBranch || activeAgent.worktreePath)
  );

  if (isBootingDesktop) {
    return (
      <div
        className="fg-drag-region flex h-[100dvh] w-full items-center justify-center bg-[var(--surface-canvas)]"
      >
        <FugueMark size={24} className="pointer-events-none text-[var(--ink-muted)] opacity-50" />
      </div>
    );
  }

  if (isDaemonError) {
    return (
      <div className="flex h-[100dvh] w-full flex-col bg-[var(--surface-canvas)]">
        <WindowTitlebarControls locale={locale} />
        <div className="fg-drag-region h-[40px] w-full shrink-0" />
        <main className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
          <div className="flex max-w-[520px] flex-col items-center gap-4">
            <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]">
              <WarningCircle size={22} weight="fill" aria-hidden="true" />
            </div>
            <h1 className="text-balance text-[19px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
              {m.daemon.daemonErrorTitle}
            </h1>
            <p className="text-balance text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
              {m.daemon.daemonErrorDetail}
            </p>
            {state.connectionNote && (
              <pre
                role="alert"
                className="max-h-[200px] w-full overflow-auto rounded-xl bg-[var(--surface-code)] p-3.5 text-left font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap break-words"
              >
                {state.connectionNote}
              </pre>
            )}
            <button
              type="button"
              disabled={restartingDaemon}
              onClick={() => void handleRestartDaemon()}
              className="mt-1 inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <ArrowClockwise
                size={14}
                weight="bold"
                className={restartingDaemon ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>
                {restartingDaemon ? m.daemon.daemonRetrying : m.daemon.daemonRestart}
              </span>
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div
      className="fg-shell-grid relative"
      style={{ '--right-panel-width': `${state.rightPanelWidth}px` } as CSSProperties}
      data-sidebar-open={state.sidebarOpen ? 'true' : 'false'}
      data-inspector-open={showRightWorkbench ? 'true' : 'false'}
      data-right-panel-open={showRightWorkbench ? 'true' : 'false'}
    >
      {/* Fixed macOS Overlay Top-Left Toolbar (never teleports when sidebar collapses) */}
      <WindowTitlebarControls locale={locale} />
      <div
        ref={topLeftToolbarRef}
        className={`fg-no-drag fixed top-[6px] z-30 flex items-center gap-1 ${
          macOverlay ? 'left-[78px]' : 'left-3'
        }`}
      >
        <button
          type="button"
          aria-pressed={state.sidebarOpen}
          aria-label={m.topbar.toggleSidebar}
          title={`${m.topbar.toggleSidebar} (${mod}B)`}
          onClick={() => store.toggleSidebar()}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <SidebarSimple size={16} weight="regular" aria-hidden="true" />
        </button>

        {!state.sidebarOpen && (
          <button
            type="button"
            aria-label={m.sidebar.newChat}
            title={`${m.sidebar.newChat} (${mod}N)`}
            onClick={handleNewStandaloneChat}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <NotePencil size={16} weight="regular" aria-hidden="true" />
          </button>
        )}
      </div>

      <Sidebar
        locale={locale}
        isOpen={state.sidebarOpen}
        macOverlay={macOverlay}
        projects={realProjects}
        standaloneChats={standaloneChats}
        getProjectAgents={(projectId) => store.getProjectAgents(projectId)}
        activeProjectId={state.activeProjectId}
        activeAgentId={state.activeAgentId}
        draftProjectId={state.newChatDraft?.projectId ?? null}
        isStandaloneDraft={Boolean(state.newChatDraft && !state.newChatDraft.projectId)}
        collabGroups={state.collabGroups}
        collabMembers={state.collabMembers}
        pendingApprovalAgentIds={pendingApprovalAgentIds}
        hasAnyActiveModel={hasAnyActiveModel}
        connectionMode={state.connectionMode}
        streamStatus={state.streamStatus}
        onSelectProject={(projectId) => {
          setActiveCollabGroupId(null);
          store.selectProject(projectId);
          store.setActiveMainView('chat');
        }}
        onSelectAgent={(agentId) => {
          setActiveCollabGroupId(null);
          store.selectAgent(agentId);
          store.setActiveMainView('chat');
        }}
        onNewStandaloneChat={handleNewStandaloneChat}
        onAddProject={() => {
          void handleAddProjectFlow(false);
        }}
        onCreateProjectAgent={handleCreateProjectAgent}
        onOpenProjectSettings={(projectId) => store.openProjectSettings(projectId)}
        onRenameAgent={(agentId, displayName) => store.renameAgent(agentId, displayName)}
        onDeleteAgent={(agentId, worktreeAction) => store.deleteAgent(agentId, worktreeAction)}
        onInspectDeleteAgentSafety={(agentId) => store.inspectDeleteAgentSafety(agentId)}
        pinnedAgentIds={state.pinnedAgentIds}
        onTogglePinAgent={(agentId) => {
          store.togglePinAgent(agentId);
        }}
        pinnedProjectIds={state.pinnedProjectIds}
        onTogglePinProject={(projectId) => {
          store.togglePinProject(projectId);
        }}
        unreadAgentIds={unreadAgentIdSet}
        onMarkAgentUnread={(agentId) => {
          store.markAgentUnread(agentId);
        }}
        archivedAgents={archivedAgents}
        onToggleArchiveAgent={(agentId, archived) => store.archiveAgent(agentId, archived)}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onForkAgent={async (agentId) => {
          await store.forkAgent(agentId);
        }}
        onOpenCollab={(agentId, groupId) => {
          if (groupId) {
            setActiveCollabGroupId(groupId);
          }
          if (agentId) {
            store.selectAgent(agentId);
          }
          store.setActiveMainView('collab');
        }}
        onOpenSettings={() => openSettings('general')}
        onOpenProviders={() => openSettings('providers')}
        onRetryConnection={() => {
          void store.bootstrap();
        }}
        onRestartDaemon={() => {
          void handleRestartDaemon();
        }}
        updateState={state.updateState}
        onDownloadUpdate={() => {
          void store.downloadUpdate({ silent: false });
        }}
        onInstallUpdate={() => {
          void store.installAndRestartUpdate();
        }}
        onOpenUpdateSettings={() => openSettings('general')}
        cloudStatus={state.cloudStatus}
        onOpenAccountSync={() => {
          setAccountSyncDialogOpen(true);
          void store.refreshCloudStatus().catch(() => undefined);
        }}
      />

      <main
        ref={mainRef}
        className={`fg-canvas-contain relative flex min-w-0 min-h-0 flex-col overflow-hidden bg-[var(--surface-canvas)] ${
          state.sidebarOpen ? 'fg-canvas-framed' : ''
        }`}
      >
        {/* Seamless 40px macOS Overlay / Windows Frameless drag & context bar */}
        <header
          className={`fg-drag-region flex h-[40px] shrink-0 items-center justify-between gap-3 ${
            windowsOverlay && !showRightWorkbench ? 'pr-[120px]' : 'pr-5'
          } ${stageHeaderLeftPad}`}
        >
          <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
            {activeAgent ? (
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="min-w-[120px] truncate text-[14.5px] font-semibold tracking-[-0.012em] text-[var(--ink-primary)]">
                  {activeAgent.displayName}
                </h1>
                <span className="hidden sm:inline max-w-[140px] shrink-0 truncate text-[12.5px] text-[var(--ink-muted)]">
                  {isStandaloneActive ? m.chat.standaloneLabel : activeProject?.name}
                </span>
                {hasRealWorktree ? (
                  <span className="inline-flex max-w-[132px] shrink-0 items-center gap-1 rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    <GitBranch size={11} weight="regular" className="shrink-0" aria-hidden="true" />
                    <span className="max-w-[110px] truncate">
                      {m.chat.isolatedBranch(
                        activeAgent.worktreeBranch ?? activeAgent.baseBranch ?? 'worktree'
                      )}
                    </span>
                  </span>
                ) : activeAgent.baseBranch ? (
                  <span className="inline-flex max-w-[132px] shrink-0 items-center gap-1 rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    <GitBranch size={11} weight="regular" className="shrink-0" aria-hidden="true" />
                    <span className="max-w-[110px] truncate">
                      {m.chat.branchBadge(activeAgent.baseBranch)}
                    </span>
                  </span>
                ) : null}
                <button
                  type="button"
                  data-copy-agent-id-btn="true"
                  aria-label={
                    copiedHeaderAgentId === activeAgent.agentId
                      ? m.chat.agentIdCopied
                      : m.chat.copyAgentId
                  }
                  title={
                    copiedHeaderAgentId === activeAgent.agentId
                      ? m.chat.agentIdCopied
                      : `${m.chat.copyAgentId}: ${activeAgent.agentId}`
                  }
                  onClick={() => handleCopyHeaderAgentId(activeAgent.agentId)}
                  className="fg-no-drag pointer-events-auto hidden xl:inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  <span>
                    {activeAgent.agentId.length > 10
                      ? `${activeAgent.agentId.slice(0, 8)}…`
                      : activeAgent.agentId}
                  </span>
                  {copiedHeaderAgentId === activeAgent.agentId ? (
                    <Check
                      size={11}
                      weight="bold"
                      className="shrink-0 text-[var(--tone-emerald)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy size={11} weight="regular" className="shrink-0" aria-hidden="true" />
                  )}
                </button>
              </div>
            ) : isDraftMode && draftProject ? (
              <div className="flex min-w-0 items-center gap-2">
                <FolderSimple
                  size={14}
                  weight="regular"
                  className="shrink-0 text-[var(--ink-secondary)]"
                  aria-hidden="true"
                />
                <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {draftProject.name}
                </span>
                <span className="shrink-0 text-[12.5px] text-[var(--ink-muted)]" aria-hidden="true">
                  /
                </span>
                <span className="shrink-0 text-[12.5px] text-[var(--ink-muted)]">
                  {m.stage.projectDraftBreadcrumb}
                </span>
                {draftProjectGit?.isGitRepo && draftBranchName && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    <GitBranch size={11} weight="regular" aria-hidden="true" />
                    <span>
                      {isDraftWorktree
                        ? m.chat.isolatedBranch(draftBranchName)
                        : m.chat.branchBadge(draftBranchName)}
                    </span>
                  </span>
                )}
              </div>
            ) : isDraftMode ? (
              <span className="truncate text-[13.5px] font-medium text-[var(--ink-secondary)]">
                {m.stage.standaloneDraftBreadcrumb}
              </span>
            ) : null}
          </div>

          <div className="fg-no-drag flex shrink-0 items-center gap-2">
            {sortedPendingApprovals.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const first = sortedPendingApprovals[0];
                  if (first) {
                    store.selectAgent(first.agentId);
                  }
                  store.setActiveMainView('chat');
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--tone-amber-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--tone-amber)] hover:brightness-105 transition cursor-pointer"
              >
                <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
                <span>{m.topbar.pendingApprovalCount(sortedPendingApprovals.length)}</span>
              </button>
            )}

            {activeAgent && projectGroups.length > 0 && (
              <div
                role="tablist"
                aria-label={m.topbar.viewSwitcherLabel}
                className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-rail)] p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.activeMainView === 'chat'}
                  onClick={() => store.setActiveMainView('chat')}
                  className="rounded-md px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors cursor-pointer aria-selected:bg-[var(--surface-elevated)] aria-selected:text-[var(--ink-primary)]"
                >
                  {m.chat.viewChat}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.activeMainView === 'collab'}
                  onClick={() => store.setActiveMainView('collab')}
                  className="rounded-md px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors cursor-pointer aria-selected:bg-[var(--surface-elevated)] aria-selected:text-[var(--ink-primary)]"
                >
                  {m.chat.viewTeam(teamCompletedCount, activeGroupTasks.length)}
                </button>
              </div>
            )}

            {activeAgent && (
              <button
                type="button"
                aria-pressed={showRightWorkbench}
                title={`${!isStandaloneActive ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle} (${mod}I)`}
                onClick={() => {
                  if (isSwarmLive && !showRightWorkbench) {
                    store.openRightPanel('swarm');
                  } else {
                    store.toggleInspector();
                  }
                }}
                className={`inline-flex h-7 items-center gap-2 rounded-lg px-2.5 text-[12px] font-medium transition-colors cursor-pointer ${
                  showRightWorkbench
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'bg-[var(--surface-rail)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {isSwarmLive && activeSwarmSession ? (
                  <>
                    <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
                    <span>
                      {activeSwarmWorkingCount > 0
                        ? m.rightPanel.swarmToggleWorking(activeSwarmWorkingCount)
                        : m.rightPanel.swarmToggleMembers(activeSwarmSession.workers.length)}
                    </span>
                    {!isStandaloneActive && activeDiffCount > 0 && (
                      <>
                        <span aria-hidden="true" className="text-[var(--ink-muted)]">
                          ·
                        </span>
                        <span className="text-[var(--ink-secondary)]">
                          {m.rightPanel.diffToggleBadge(activeDiffCount)}
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <SidebarSimple
                      size={14}
                      weight="regular"
                      className="shrink-0 -scale-x-100"
                      aria-hidden="true"
                    />
                    {!isStandaloneActive && activeDiffCount > 0 ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span>{m.rightPanel.diffToggleBadge(activeDiffCount)}</span>
                        <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                          {activeDiffTotals.additions > 0 && (
                            <span className="text-[var(--tone-emerald)]">
                              +{activeDiffTotals.additions}
                            </span>
                          )}
                          {activeDiffTotals.deletions > 0 && (
                            <span className="text-[var(--tone-rose)]">
                              -{activeDiffTotals.deletions}
                            </span>
                          )}
                        </span>
                      </span>
                    ) : (
                      <span>
                        {!isStandaloneActive ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
                      </span>
                    )}
                  </>
                )}
              </button>
            )}
          </div>
        </header>

        {/* Compact Floating Top-Right In-Conversation Find Bar (Cmd/Ctrl+F, UX-04) */}
        {findBarOpen && (
          <div
            data-find-bar="true"
            role="search"
            aria-label={m.chat.findInChatPlaceholder}
            className="fg-popover-menu absolute top-[46px] right-4 z-30 flex w-[284px] items-center gap-1.5 px-2.5 py-1.5 ring-1 ring-inset ring-[var(--edge-subtle)]"
          >
            <input
              ref={findInputRef}
              type="text"
              value={findQuery}
              placeholder={m.chat.findInChatPlaceholder}
              aria-label={m.chat.findInChatPlaceholder}
              onChange={(e) => {
                const next = e.target.value;
                setFindQuery(next);
                runFindQuery(next, { forward: true, findNext: false });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  closeFindBar();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  runFindQuery(findQuery, { forward: !e.shiftKey, findNext: true });
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
            />
            {findQuery.trim().length > 0 && (
              <span
                data-testid="find-match-counter"
                className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]"
              >
                {findMatches.total > 0 ? `${findMatches.active}/${findMatches.total}` : '0/0'}
              </span>
            )}
            <button
              type="button"
              disabled={!findQuery.trim()}
              aria-label={m.chat.findPrevious}
              title={m.chat.findPrevious}
              onClick={() => runFindQuery(findQuery, { forward: false, findNext: true })}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <CaretUp size={13} weight="bold" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={!findQuery.trim()}
              aria-label={m.chat.findNext}
              title={m.chat.findNext}
              onClick={() => runFindQuery(findQuery, { forward: true, findNext: true })}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <CaretDown size={13} weight="bold" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={m.common.close}
              title={m.common.close}
              onClick={closeFindBar}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <X size={13} weight="bold" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Strict 3-State Stage Machine (+ New-Chat Draft Stage) */}
        {!activeAgent && !state.newChatDraft ? (
          !hasAnyActiveModel ? (
            /* State 1: Unconfigured — zero models enabled (NO chat composer) */
            <section className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
              <div className="flex max-w-[440px] flex-col items-center gap-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-composer)]">
                  <FugueMark size={32} />
                </div>
                <h2 className="text-balance text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
                  {m.stage.setupTitle}
                </h2>
                <p className="text-balance text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
                  {m.stage.setupDesc}
                </p>
                <button
                  type="button"
                  onClick={() => openSettings('providers')}
                  className="mt-2 inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                >
                  <Sparkle size={14} weight="fill" aria-hidden="true" />
                  <span>{m.stage.setupCta}</span>
                  <ArrowRight size={14} weight="regular" aria-hidden="true" />
                </button>
              </div>
            </section>
          ) : (
            /* State 2: Ready & Idle — models exist, no active chat/Agent/draft selected (NO chat composer) */
            <section className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
              <div className="flex max-w-[380px] flex-col items-center gap-5">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-composer)]">
                  <FugueMark size={32} />
                </div>
                <h2 className="text-balance text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
                  {m.stage.startNewWork}
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => store.startNewChatDraft(null)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                  >
                    <NotePencil size={15} weight="regular" aria-hidden="true" />
                    <span>{m.sidebar.newChat}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAddProjectFlow(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                  >
                    <FolderPlus size={15} weight="regular" aria-hidden="true" />
                    <span>{m.stage.idleAddProject}</span>
                  </button>
                </div>
              </div>
            </section>
          )
        ) : activeAgent && state.activeMainView === 'collab' ? (
          /* State 3a: Active Project Team Topology */
          <div className="flex-1 overflow-y-auto px-7 pt-3 pb-10">
            <div className="mx-auto max-w-[980px]">
              <CollabTopologyView
                locale={locale}
                projectAgents={projectAgents}
                groups={projectGroups}
                activeGroupId={activeGroup?.groupId}
                members={state.collabMembers}
                tasks={state.tasks}
                boardMessages={state.boardMessages}
                onSelectGroup={(groupId) => setActiveCollabGroupId(groupId)}
                onSelectAgent={(agentId) => {
                  store.selectAgent(agentId);
                  store.setActiveMainView('chat');
                }}
                onPostBoardMessage={(groupId, content, mentions) =>
                  store.postHumanBoardMessage(groupId, content, mentions)
                }
              />
            </div>
          </div>
        ) : (
          /* State 3b: New-Chat Draft Stage or Active Agent Conversation Stage */
          <ChatStage
            locale={locale}
            activeAgent={activeAgent ?? null}
            newChatDraft={state.newChatDraft}
            projects={realProjects}
            draftProjectGit={draftProjectGit}
            draftProjectGitLoading={draftProjectGitLoading}
            workspaceTree={
              activeAgent && !isStandaloneActive
                ? state.workspaceTreeByAgent[activeAgent.agentId]
                : undefined
            }
            onRequestWorkspaceTree={
              activeAgent && !isStandaloneActive
                ? () => {
                    void store.loadWorkspaceTree(activeAgent.agentId);
                  }
                : undefined
            }
            allAgents={state.agents}
            projectAgents={projectAgents}
            enabledModels={enabledModels}
            enabledBridges={enabledBridges}
            acpAgents={state.acpAgents}
            cloudStatus={state.cloudStatus}
            activeRemoteTarget={activeRemoteTarget}
            onRemoteTargetChange={(key, target) => store.setRemoteExecutionTarget(key, target)}
            models={state.models}
            sendShortcut={state.sendShortcut}
            reasoningEffort={
              activeAgent
                ? (state.reasoningEffortByAgent[activeAgent.agentId] ?? 'default')
                : (state.newChatDraft?.reasoningEffort ?? 'default')
            }
            permissionPolicy={state.permissionPolicy}
            permissionMode={
              activeAgent
                ? (activeAgent.permissionMode ?? state.permissionPolicy.mode)
                : (state.newChatDraft?.permissionMode ?? state.permissionPolicy.mode)
            }
            defaultExpandThinking={state.generalPreferences.defaultExpandThinking}
            showProjectionHint={showProjectionHint}
            pendingComposerInsert={state.pendingComposerInsert}
            composerFocusNonce={state.composerFocusNonce}
            onConsumeComposerInsert={() => store.clearPendingComposerInsert()}
            previousDraft={
              activeAgent ? state.previousDraftByAgent[activeAgent.agentId] : undefined
            }
            onRestorePreviousDraft={
              activeAgent
                ? () => {
                    store.restorePreviousDraft(activeAgent.agentId);
                  }
                : undefined
            }
            onDismissPreviousDraft={
              activeAgent
                ? () => {
                    store.dismissPreviousDraft(activeAgent.agentId);
                  }
                : undefined
            }
            latestGauge={latestGauge}
            messages={agentMessages}
            activeActivity={activeAgent ? state.agentActivityById[activeAgent.agentId] : undefined}
            diffs={agentDiffs}
            approvals={sortedPendingApprovals}
            pendingChoices={activePendingChoices}
            resolvedChoices={activeResolvedChoices}
            activePlan={activeAgent ? (state.activePlanByAgent[activeAgent.agentId] ?? null) : null}
            onApprovePlan={
              activeAgent
                ? () => store.approveAgentPlan(activeAgent.agentId)
                : undefined
            }
            onDismissPlan={
              activeAgent
                ? () => store.dismissAgentPlan(activeAgent.agentId)
                : undefined
            }
            onCompactSession={
              activeAgent
                ? (focus) => {
                    void store.compactSession(activeAgent.agentId, focus);
                  }
                : undefined
            }
            onPreviewArtifact={
              activeAgent
                ? (lang, code) => {
                    store.openArtifactPreview(activeAgent.agentId, { lang, code });
                  }
                : undefined
            }
            onExtractFileAttachment={(params) => store.extractFileAttachment(params)}
            initialScrollTop={
              activeAgent ? state.scrollTopByAgent[activeAgent.agentId] : undefined
            }
            onScrollTopChange={(agentId, scrollTop) => store.setAgentScrollTop(agentId, scrollTop)}
            persistedDraftsByKey={state.draftsByKey}
            persistedAttachmentsByKey={state.unsentAttachmentsByKey}
            onPersistDraft={(key, text) => store.setComposerDraft(key, text)}
            onPersistAttachments={(key, next) => store.setComposerAttachments(key, next)}
            onSubmitChoice={(callId, answer) =>
              activeAgent ? store.submitUserChoice(activeAgent.agentId, callId, answer) : undefined
            }
            swarmMode={activeSwarmMode}
            onToggleSwarmMode={() => store.toggleSwarmMode(activeAgent?.agentId)}
            onSendPrompt={(prompt, attachments, fileAttachments) =>
              handleSendFromStage(prompt, attachments, fileAttachments)
            }
            onForkFromMessage={async (messageId, meta) => {
              if (activeAgent) {
                await store.forkAgent(activeAgent.agentId, {
                  upToMessageId: messageId,
                  ...(meta?.lastMessageId ? { lastMessageId: meta.lastMessageId } : {}),
                  ...(meta?.runId ? { runId: meta.runId } : {})
                });
              }
            }}
            onRewindToMessage={async (messageId, currentUnsentDraft, options) => {
              if (activeAgent) {
                await store.rewindToMessage(
                  activeAgent.agentId,
                  messageId,
                  currentUnsentDraft,
                  options
                );
              }
            }}
            onRetryFailedMessage={(errorMsgId, prompt) =>
              store.retryFailedMessage(errorMsgId, prompt)
            }
            onAbortRun={(agentId) => {
              void store.abortActiveRun(agentId);
            }}
            onOpenCitation={(docId, startLine, endLine) =>
              store.openCitation(docId, startLine, endLine)
            }
            onResolveApproval={(callId, approved, feedback, rememberForSession) => {
              void store.resolveToolApproval(callId, approved, feedback, rememberForSession);
            }}
            onSelectAgent={(agentId) => {
              store.selectAgent(agentId);
              store.setActiveMainView('chat');
            }}
            onOpenSettings={() => openSettings('providers', null, resolveActiveProviderTarget())}
            onOpenPermissionSettings={() => openSettings('permissions')}
            onOpenInspector={() => store.openRightPanel('inspector')}
            onNewStandaloneChat={handleNewStandaloneChat}
            onUpdateAgentConfig={(agentId, patch) => store.updateAgentConfig(agentId, patch)}
            onChangePermissionMode={(mode) => {
              if (state.newChatDraft) {
                store.setDraftPermissionMode(mode);
              } else if (activeAgent) {
                void store.updateAgentConfig(activeAgent.agentId, { permissionMode: mode });
              }
            }}
            onDraftProjectChange={(projectId) => store.setDraftProject(projectId)}
            onDraftAddProject={() => {
              void handleAddProjectFlow(true);
            }}
            onDraftBranchChange={(branch) => store.setDraftBranch(branch)}
            onDraftIsolationChange={(mode) => store.setDraftIsolationMode(mode)}
            onDraftModelChange={(engineType, modelId) => store.setDraftModel(engineType, modelId)}
            onDraftEffortChange={(effort) => store.setDraftReasoningEffort(effort)}
          />
        )}

        {/* Global sticky permission dock when not on ChatStage (Idle or Team Topology view) */}
        {sortedPendingApprovals.length > 0 &&
          (!(activeAgent || state.newChatDraft) ||
            Boolean(activeAgent && state.activeMainView === 'collab')) && (
            <div
              data-testid="composer-action-dock"
              className="shrink-0 px-6 pt-1 pb-5"
            >
              <div className="mx-auto flex max-w-[740px] flex-col gap-2">
                <ApprovalCardsList
                  locale={locale}
                  approvals={sortedPendingApprovals}
                  activeAgent={activeAgent ?? null}
                  allAgents={state.agents}
                  projectAgents={projectAgents}
                  projects={realProjects}
                  resolvedPolicy={state.permissionPolicy}
                  onSelectAgent={(agentId) => {
                    store.selectAgent(agentId);
                    store.setActiveMainView('chat');
                  }}
                  onResolveApproval={(callId, approved, feedback, rememberForSession) => {
                    void store.resolveToolApproval(callId, approved, feedback, rememberForSession);
                  }}
                />
              </div>
            </div>
          )}
      </main>

      {showRightWorkbench && activeAgent ? (
        <>
          <div
            className="fg-workbench-overlay-backdrop"
            aria-hidden="true"
            onClick={() => store.toggleInspector(false)}
          />
          <RightWorkbenchDrawer
          locale={locale}
          agentId={activeAgent.agentId}
          isProjectAgent={!isStandaloneActive}
          projectName={activeProject?.name}
          workspaceRoot={activeAgent.worktreePath ?? activeProject?.workspaceRoot}
          tabs={activeWorkbenchTabs}
          activeTabId={activeWorkbenchTabId}
          onSelectTabId={(tabId) => store.selectWorkbenchTab(activeAgent.agentId, tabId)}
          onOpenTab={(spec) => store.openWorkbenchTab(activeAgent.agentId, spec)}
          onCloseTab={(tabId) => store.closeWorkbenchTab(activeAgent.agentId, tabId)}
          onUpdateTab={(tabId, patch) => store.updateWorkbenchTab(activeAgent.agentId, tabId, patch)}
          width={state.rightPanelWidth}
          sidebarOpen={state.sidebarOpen}
          occluded={browserOccluded}
          onWidthChange={(nextWidth) => store.setRightPanelWidth(nextWidth)}
          onClose={() => store.toggleInspector(false)}
          swarmSession={activeSwarmSession}
          swarmWorkerMessagesByAgent={state.swarmWorkerMessagesByAgent}
          onRefreshSwarm={async () => {
            await store.refreshSwarmSession(activeAgent.agentId);
          }}
          onStopSwarm={async () => {
            await store.stopSwarm(activeAgent.agentId);
          }}
          onLoadSwarmWorkerMessages={(workerAgentId, projectId) =>
            store.loadSwarmWorkerMessages(workerAgentId, projectId)
          }
          gitDiff={activeAgentGitDiff}
          onRefreshDiff={async () => {
            await store.refreshWorkspaceDiff(activeAgent.agentId);
          }}
          onDiscardGitFile={async (filePath) => {
            await store.gitDiscardWorkspace(activeAgent.agentId, undefined, filePath);
          }}
          onCommitGitChanges={async (message, paths) =>
            (await store.gitCommitWorkspace(activeAgent.agentId, message, paths)) ?? undefined
          }
          onGenerateCommitMessage={async (paths) =>
            (await store.gitGenerateCommitMessage(activeAgent.agentId, paths)) ?? undefined
          }
          onSendDiffCommentsToAgent={(formattedPrompt) => handleSendFromStage(formattedPrompt)}
          onRequestArtifactTweak={(formattedPrompt) => handleSendFromStage(formattedPrompt)}
          fileTree={state.workspaceTreeByAgent[activeAgent.agentId]}
          onLoadFileTree={async (subPath) => {
            await store.loadWorkspaceTree(activeAgent.agentId, subPath);
          }}
          onReadFile={(relPath) => store.readWorkspaceFile(activeAgent.agentId, relPath)}
          onRunCommand={(command) => store.runWorkspaceCommand(activeAgent.agentId, command)}
          sideChatMessages={state.sideChatByAgent[activeAgent.agentId] ?? []}
          sideChatBusy={Boolean(state.sideChatBusyByAgent[activeAgent.agentId])}
          onSendSideChat={(prompt) => store.sendSideChatPrompt(activeAgent.agentId, prompt)}
          onClearSideChat={() => store.clearSideChat(activeAgent.agentId)}
          onInsertToMain={(text) => store.insertIntoComposer(activeAgent.agentId, text)}
          onOpenCitation={(docId, startLine, endLine) =>
            store.openCitation(docId, startLine, endLine)
          }
          turns={agentInspectorTurns}
          selectedTurnId={state.selectedInspectorTurnId}
          compactions={agentCompactions}
          activeModel={activeModel}
          onSelectTurn={(turnId) => store.selectInspectorTurn(turnId)}
        />
        </>
      ) : (
        <div aria-hidden="true" className="min-w-0 min-h-0 overflow-hidden" />
      )}

      <CommandPalette
        open={commandPaletteOpen}
        locale={locale}
        projects={realProjects}
        agents={state.agents}
        activeAgent={activeAgent ?? null}
        enabledModels={enabledModels}
        workspaceTree={
          activeAgent && !isStandaloneActive
            ? state.workspaceTreeByAgent[activeAgent.agentId]
            : undefined
        }
        themePreference={state.themePreference}
        onClose={() => setCommandPaletteOpen(false)}
        onSearchMessages={(query) =>
          store.searchSessionMessages({ query, includeArchived: true, limit: 10 })
        }
        onSelectAgent={(agentId) => {
          setActiveCollabGroupId(null);
          store.selectAgent(agentId);
          store.setActiveMainView('chat');
        }}
        onSelectProject={(projectId) => {
          setActiveCollabGroupId(null);
          store.selectProject(projectId);
          store.setActiveMainView('chat');
        }}
        onOpenFile={(filePath) => {
          if (activeAgent) {
            store.openWorkbenchTab(activeAgent.agentId, {
              kind: 'files',
              filePath,
              reuseSingleton: false
            });
          }
        }}
        onSwitchModel={(modelId) => {
          if (state.newChatDraft) {
            store.setDraftModel('native', modelId);
          } else if (activeAgent) {
            void store.updateAgentConfig(activeAgent.agentId, {
              engineType: 'native',
              modelId
            });
          }
        }}
        onNewChat={handleNewStandaloneChat}
        onToggleTheme={() => {
          const next =
            state.themePreference === 'dark'
              ? 'light'
              : state.themePreference === 'light'
                ? 'system'
                : 'dark';
          store.setThemePreference(next);
        }}
        onCheckUpdates={() => {
          void store.checkForUpdate({ silent: false, source: 'menu' });
        }}
        onToggleArchiveActive={() => {
          if (activeAgent) {
            void store.archiveAgent(activeAgent.agentId, activeAgent.archivedAt === undefined);
          }
        }}
        onOpenSkills={() => openSettings('skills')}
        onOpenSettings={() => openSettings('general')}
      />

      <CitationDialog
        locale={locale}
        citation={state.activeCitation}
        documents={state.kbDocuments}
        excerpts={state.kbExcerpts}
        onLoadExcerpt={(docId, startLine, endLine) =>
          store.loadCitationExcerpt(docId, startLine, endLine)
        }
        onClose={() => store.closeCitation()}
      />

      <RegisterProjectDialog
        locale={locale}
        open={projectDialogOpen}
        onClose={() => {
          setProjectDialogOpen(false);
          setProjectDialogBindToDraft(false);
        }}
        onPickNativeFolder={
          isDesktopShell()
            ? async () => {
                const picked = await pickWorkspaceDirectory();
                if (picked) {
                  await store.addProjectWorkspace(picked, undefined, {
                    bindToDraft: projectDialogBindToDraft
                  });
                  setProjectDialogOpen(false);
                  setProjectDialogBindToDraft(false);
                }
              }
            : undefined
        }
        onSubmit={async (name, workspaceRoot) => {
          await store.addProjectWorkspace(workspaceRoot, name || undefined, {
            bindToDraft: projectDialogBindToDraft
          });
          setProjectDialogBindToDraft(false);
        }}
      />

      {settingsProject && (
        <Suspense fallback={null}>
          <ProjectSettingsDialog
            locale={locale}
            project={settingsProject}
            collections={state.kbCollections}
            documents={state.kbDocuments}
            onClose={() => store.openProjectSettings(null)}
            onInspectDocument={(docId) => {
              const excerpt = state.kbExcerpts[docId];
              const firstLine = excerpt?.lines[0]?.lineNumber ?? 1;
              const lastLine = excerpt?.lines[excerpt.lines.length - 1]?.lineNumber ?? firstLine;
              store.openCitation(docId, firstLine, lastLine);
            }}
            onRenameProject={async (projectId, name) => {
              await store.renameProject(projectId, name);
            }}
            onInspectDeleteProjectSafety={(projectId) =>
              store.inspectDeleteProjectSafety(projectId)
            }
            onDeleteProject={(projectId, worktreeAction) =>
              store.deleteProject(projectId, worktreeAction)
            }
            onCreateCollection={async (input) => {
              await store.createKbCollection(input);
            }}
            onIngestDocument={async (input) => {
              await store.ingestKbDocument(input);
            }}
            onIngestFile={(input) => store.ingestKbFile(input)}
            onDeleteDocument={(docId) => store.deleteKbDocument(docId)}
          />
        </Suspense>
      )}

      {accountSyncDialogOpen && (
        <Suspense fallback={null}>
          <AccountSyncDialog
            open={accountSyncDialogOpen}
            onClose={() => setAccountSyncDialogOpen(false)}
            locale={locale}
            status={state.cloudStatus}
            onRequestEmailCode={(params) => store.requestCloudEmailCode(params)}
            onVerifyEmail={(params) => store.verifyCloudEmail(params)}
            onStartOAuth={(params) => store.startCloudOAuth(params)}
            onCompleteOAuth={(params) => store.completeCloudOAuth(params)}
            onLogout={() => store.logoutCloud()}
            onUnlockSync={({ passphrase }) => store.unlockCloudSync(passphrase)}
            onSyncNow={() => store.syncCloudNow()}
            onSetHostRelay={(params) => store.setCloudHostRelay(params)}
            onRevokeDevice={(targetDeviceId) => store.revokeCloudDevice(targetDeviceId)}
            onCreatePairToken={() => store.createCloudPairToken()}
          />
        </Suspense>
      )}

      {settingsDialogOpen && (
        <Suspense fallback={null}>
          <SettingsDialog
            open={settingsDialogOpen}
            macOverlay={macOverlay}
            initialSection={settingsSection}
            initialProviderId={settingsInitialProviderId}
            notice={settingsNotice}
            locale={locale}
            themePreference={state.themePreference}
            localePreference={state.localePreference}
            sendShortcut={state.sendShortcut}
            permissionPolicy={state.permissionPolicy}
            generalPreferences={state.generalPreferences}
            mcpServers={state.mcpServers}
            mcpStatuses={state.mcpStatuses}
            dataDirPath={dataDirPath}
            updateState={state.updateState}
            updateChannel={updateChannel}
            onChangeUpdateChannel={handleChangeUpdateChannel}
            activeProjectId={activeProject?.projectId}
            activeProjectName={activeProject?.name}
            skills={state.skills}
            globalMemory={state.globalMemory}
            projectMemory={
              activeProject
                ? (state.projectMemoryByProjectId[activeProject.projectId] ?? '')
                : undefined
            }
            globalMemoryPath={state.globalMemoryPath}
            projectMemoryPath={
              activeProject
                ? state.projectMemoryPathByProjectId[activeProject.projectId]
                : undefined
            }
            skillsLoading={skillsLoading}
            onRefreshSkills={async (projectId) => {
              setSkillsLoading(true);
              try {
                return (
                  (await store.loadSkills(projectId ?? activeProject?.projectId)) ?? undefined
                );
              } finally {
                setSkillsLoading(false);
              }
            }}
            onGetSkill={(id, projectId) =>
              store.getSkill(id, projectId ?? activeProject?.projectId)
            }
            onUpsertSkill={async (params) => (await store.upsertSkill(params)) ?? undefined}
            onToggleSkill={async (params) => {
              await store.toggleSkill(
                params.id,
                params.enabled,
                params.projectId ?? activeProject?.projectId
              );
            }}
            onDeleteSkill={async (params) => {
              await store.deleteSkill(params.id, params.projectId ?? activeProject?.projectId);
            }}
            onImportExternalSkills={async (params) =>
              (await store.importExternalSkills(params)) ?? undefined
            }
            onUpdateMemory={async (params) => (await store.updateMemory(params)) ?? undefined}
            credentials={state.providerCredentials}
            providerAccounts={state.providerAccounts}
            vaultState={state.vaultState}
            vaultError={state.vaultError}
            onRestartDaemon={() => handleRestartDaemon()}
            bridges={state.bridgeStatuses}
            acpAgents={state.acpAgents}
            models={state.models}
            configuredModels={state.configuredModels}
            fetchedModelsByProvider={state.fetchedModelsByProvider}
            fetchedModelsByAccount={state.fetchedModelsByAccount}
            collections={state.kbCollections}
            documents={state.kbDocuments}
            kbEmbeddingConfig={state.kbEmbeddingConfig}
            kbEmbeddingStatus={state.kbEmbeddingStatus}
            onClose={() => {
              setSettingsDialogOpen(false);
              setSettingsNotice(null);
              setSettingsInitialProviderId(null);
            }}
            onChangeTheme={(pref) => store.setThemePreference(pref)}
            onChangeLocale={(pref) => store.setLocalePreference(pref)}
            onChangeSendShortcut={(pref) => store.setSendShortcut(pref)}
            onUpdatePermissionPolicy={(patch) => store.updatePermissionPolicy(patch)}
            onUpdateGeneralPreferences={(patch) => store.updateGeneralPreferences(patch)}
            onUpsertMcpServer={async (server) => {
              await store.upsertMcpServer(server);
            }}
            onRemoveMcpServer={(id) => store.removeMcpServer(id)}
            onTestMcpServer={async (id) => {
              await store.testMcpServer(id);
            }}
            onRevealDataDir={() => revealDataDir()}
            onCheckForUpdate={() => store.checkForUpdate({ silent: false, source: 'settings' })}
            onDownloadUpdate={() => store.downloadUpdate({ silent: false })}
            onInstallUpdate={() => store.installAndRestartUpdate()}
            onSetAutoDownloadUpdates={(enabled) => store.setAutoDownloadUpdates(enabled)}
            onSaveCredential={(provider, apiKey, baseUrl, providerId) =>
              store.setProviderCredential(provider, apiKey, baseUrl, providerId)
            }
            onUpdateBaseUrl={(provider, baseUrl, providerId) =>
              store.updateProviderBaseUrl(provider, baseUrl, providerId)
            }
            onClearCredential={(provider, providerId) =>
              store.clearProviderCredential(provider, providerId)
            }
            onFetchProviderModels={(provider, apiKey, baseUrl, providerId) =>
              store.fetchProviderModels(provider, apiKey, baseUrl, providerId)
            }
            onUpdateModelConfig={(params) => store.updateModelConfig(params)}
            onRemoveModel={(modelId) => store.removeModelConfig(modelId)}
            onConfigureBridge={(params) => store.configureBridge(params)}
            onConfigureAcpAgent={(params) => store.configureAcpAgent(params)}
            onRemoveCustomAcpAgent={(id) => store.removeCustomAcpAgent(id)}
            onInspectDocument={(docId) => {
              const excerpt = state.kbExcerpts[docId];
              const firstLine = excerpt?.lines[0]?.lineNumber ?? 1;
              const lastLine = excerpt?.lines[excerpt.lines.length - 1]?.lineNumber ?? firstLine;
              store.openCitation(docId, firstLine, lastLine);
            }}
            onCreateKbCollection={async (input) => {
              await store.createKbCollection(input);
            }}
            onIngestKbDocument={async (input) => {
              await store.ingestKbDocument(input);
            }}
            onIngestKbFile={(input) => store.ingestKbFile(input)}
            onUpdateKbEmbeddingConfig={(params) => store.updateKbEmbeddingConfig(params)}
            onDeleteKbDocument={(docId) => store.deleteKbDocument(docId)}
          />
        </Suspense>
      )}

      {/* Codex-Style Floating Top-Right Update Notice Toast (beneath 40px header, never collides with composer) */}
      {state.updateNotice && (
        <div
          role={state.updateNotice.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          data-update-toast={state.updateNotice.kind}
          onMouseEnter={() => setUpdateToastHovered(true)}
          onMouseLeave={() => setUpdateToastHovered(false)}
          className="fg-popover-menu fixed top-[52px] right-4 z-40 flex max-w-[340px] items-center gap-2.5 px-3.5 py-2.5 ring-1 ring-inset ring-[var(--edge-subtle)]"
        >
          {state.updateNotice.kind === 'up-to-date' ? (
            <>
              <CheckCircle
                size={16}
                weight="fill"
                className="shrink-0 text-[var(--tone-emerald)]"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 text-[12.5px] font-medium text-[var(--ink-primary)]">
                {m.updater.upToDateToast(
                  state.updateNotice.version || state.updateState.currentVersion || undefined
                )}
              </span>
              <button
                type="button"
                onClick={() => store.dismissUpdateNotice()}
                className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {m.updater.toastOk}
              </button>
            </>
          ) : (
            <>
              <WarningCircle
                size={16}
                weight="fill"
                className="shrink-0 text-[var(--tone-rose)]"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                  {m.updater.checkFailedToast}
                </p>
                {state.updateNotice.message && (
                  <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--ink-muted)]">
                    {state.updateNotice.message}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  store.dismissUpdateNotice();
                  void store.checkForUpdate({ silent: false, source: 'menu' });
                }}
                className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
              >
                {m.updater.toastRetry}
              </button>
              <button
                type="button"
                aria-label={m.common.close}
                onClick={() => store.dismissUpdateNotice()}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <X size={13} weight="bold" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
