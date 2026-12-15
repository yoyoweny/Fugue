import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowRight,
  FolderPlus,
  GitBranch,
  NotePencil,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle
} from '@phosphor-icons/react';
import { inferProviderAccountId } from '@fugue/protocol';
import { ChatStage } from './components/ChatStage';
import { CitationDialog } from './components/CitationDialog';
import { CollabTopologyView } from './components/CollabTopologyView';
import { HarnessInspectorDrawer } from './components/HarnessInspectorDrawer';
import { ProjectSettingsDialog } from './components/ProjectSettingsDialog';
import { SettingsDialog, type SettingsSection } from './components/SettingsDialog';
import { RegisterProjectDialog } from './components/SetupDialogs';
import { Sidebar } from './components/Sidebar';
import { FugueMark } from './components/ui/FugueMark';
import { getMessages, resolveEffectiveLocale } from './i18n';
import { pickWorkspaceDirectory } from './services/daemon-client';
import { computeSweetSpotGauge } from './state/inspector-metrics';
import { GENERAL_PROJECT_ID, WorkbenchStore } from './state/workbench-store';

function isTauriEnvironment(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

function isMacOverlayWindow(): boolean {
  return (
    isTauriEnvironment() &&
    typeof navigator !== 'undefined' &&
    /Mac/i.test(navigator.userAgent)
  );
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

  const macOverlay = useMemo(() => isMacOverlayWindow(), []);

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

  // Sync resolved locale -> <html lang>
  useEffect(() => {
    document.documentElement.lang = locale;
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
    () => state.projects.find((p) => p.projectId === (activeAgent?.projectId ?? state.activeProjectId)),
    [state.projects, activeAgent, state.activeProjectId]
  );

  const isStandaloneActive =
    !activeAgent || activeAgent.projectId === GENERAL_PROJECT_ID;

  const enabledModels = store.listEnabledModels();
  const enabledBridges = useMemo(
    () => state.bridgeStatuses.filter((b) => b.enabled),
    [state.bridgeStatuses]
  );
  const hasAnyActiveModel = enabledModels.length > 0 || enabledBridges.length > 0;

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
      if (!(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'b') {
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
      } else if (event.key === ',') {
        event.preventDefault();
        setSettingsDialogOpen((prev) => {
          if (!prev) {
            setSettingsSection('general');
            setSettingsNotice(null);
            setSettingsInitialProviderId(null);
          }
          return !prev;
        });
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, [store, activeAgent, handleNewStandaloneChat]);

  const handleAddProjectFlow = useCallback(
    async (bindToDraft = false) => {
      if (isTauriEnvironment()) {
        const pickedPath = await pickWorkspaceDirectory();
        if (pickedPath) {
          const added = await store.addProjectWorkspace(pickedPath);
          if (bindToDraft && added) {
            store.setDraftProject(added.projectId);
          }
        }
        return;
      }
      setProjectDialogBindToDraft(bindToDraft);
      setProjectDialogOpen(true);
    },
    [store]
  );

  const projectAgents = useMemo(() => {
    const targetProjectId = activeAgent?.projectId ?? state.activeProjectId;
    return targetProjectId ? store.getProjectAgents(targetProjectId) : [];
  }, [store, activeAgent, state.activeProjectId, state.agents]);

  const projectGroups = useMemo(() => {
    if (!activeAgent || activeAgent.projectId === GENERAL_PROJECT_ID) {
      return [];
    }
    return state.collabGroups.filter((g) => g.projectId === activeAgent.projectId);
  }, [state.collabGroups, activeAgent]);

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
    if (activeMembership) {
      return projectGroups.find((g) => g.groupId === activeMembership.groupId);
    }
    return projectGroups[0];
  }, [activeMembership, projectGroups]);

  const activeGroupTasks = useMemo(
    () => (activeGroup ? state.tasks.filter((t) => t.groupId === activeGroup.groupId) : []),
    [state.tasks, activeGroup]
  );

  const agentMessages = useMemo(
    () =>
      activeAgent
        ? state.messages.filter(
            (msg) =>
              msg.projectId === activeAgent.projectId && msg.agentId === activeAgent.agentId
          )
        : [],
    [state.messages, activeAgent]
  );

  const agentDiffs = useMemo(
    () =>
      activeAgent
        ? state.diffs.filter(
            (d) =>
              d.projectId === activeAgent.projectId &&
              (activeAgent.projectId !== GENERAL_PROJECT_ID || d.agentId === activeAgent.agentId)
          )
        : [],
    [state.diffs, activeAgent]
  );

  const projectApprovals = useMemo(
    () =>
      activeAgent
        ? state.approvals.filter((a) => a.projectId === activeAgent.projectId)
        : [],
    [state.approvals, activeAgent]
  );

  const pendingApprovals = useMemo(
    () => state.approvals.filter((a) => a.status === 'pending'),
    [state.approvals]
  );

  const pendingApprovalAgentIds = useMemo(
    () => new Set(pendingApprovals.map((a) => a.agentId)),
    [pendingApprovals]
  );

  const activeModel = useMemo(
    () => state.models.find((model) => model.id === activeAgent?.modelId),
    [state.models, activeAgent]
  );

  const resolveActiveProviderTarget = useCallback((): string | null => {
    const engineType = activeAgent?.engineType ?? state.newChatDraft?.engineType;
    if (engineType === 'bridge:codex' || engineType === 'bridge:opencode') {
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
    () => [...agentInspectorTurns].sort((a, b) => b.turn - a.turn)[0],
    [agentInspectorTurns]
  );

  const latestGauge = useMemo(() => {
    if (!latestTurn) {
      return undefined;
    }
    return computeSweetSpotGauge(latestTurn.estimatedInputTokens, {
      triggerThreshold: latestTurn.triggerThreshold,
      effectiveContextLimit: latestTurn.effectiveContextLimit,
      maxContextWindow: activeModel?.maxContextWindow ?? latestTurn.effectiveContextLimit
    });
  }, [latestTurn, activeModel]);

  const agentCompactions = useMemo(() => {
    if (!activeAgent) {
      return [];
    }
    return state.compactions.filter(
      (c) => c.projectId === activeAgent.projectId && c.agentId === activeAgent.agentId
    );
  }, [state.compactions, activeAgent]);

  const teamCompletedCount = activeGroupTasks.filter((t) => t.status === 'completed').length;

  const settingsProject = useMemo(
    () =>
      state.projectSettingsProjectId
        ? realProjects.find((p) => p.projectId === state.projectSettingsProjectId) ?? null
        : null,
    [realProjects, state.projectSettingsProjectId]
  );

  const handleSendFromStage = useCallback(
    async (prompt: string) => {
      if (!hasAnyActiveModel) {
        openSettings('providers', m.stage.needModelBanner);
        return;
      }
      if (!activeAgent && state.newChatDraft) {
        await store.submitDraftPrompt(prompt);
        return;
      }
      if (!activeAgent) {
        return;
      }
      await store.sendChatMessage(prompt);
    },
    [hasAnyActiveModel, openSettings, m.stage.needModelBanner, activeAgent, state.newChatDraft, store]
  );

  const draftProjectGit = state.newChatDraft?.projectId
    ? state.projectGitById[state.newChatDraft.projectId]
    : undefined;
  const draftProjectGitLoading = Boolean(
    state.newChatDraft?.projectId && state.projectGitLoadingById[state.newChatDraft.projectId]
  );

  const showInspectorDrawer = Boolean(activeAgent && state.inspectorOpen);
  const stageHeaderLeftPad = state.sidebarOpen
    ? 'pl-7'
    : macOverlay
      ? 'pl-[150px]'
      : 'pl-[84px]';
  const isBootingDesktop = isTauriEnvironment() && state.connectionMode === 'connecting';

  if (isBootingDesktop) {
    return (
      <div
        data-tauri-drag-region
        className="fg-drag-region flex h-[100dvh] w-full items-center justify-center bg-[var(--surface-canvas)]"
      >
        <FugueMark size={24} className="text-[var(--ink-muted)] opacity-50" />
      </div>
    );
  }

  return (
    <div
      className="fg-shell-grid relative"
      data-sidebar-open={state.sidebarOpen ? 'true' : 'false'}
      data-inspector-open={showInspectorDrawer ? 'true' : 'false'}
    >
      {/* Fixed macOS Overlay Top-Left Toolbar (never teleports when sidebar collapses) */}
      <div
        className={`fg-no-drag fixed top-[6px] z-30 flex items-center gap-1 ${
          macOverlay ? 'left-[78px]' : 'left-3'
        }`}
      >
        <button
          type="button"
          aria-pressed={state.sidebarOpen}
          aria-label={m.topbar.toggleSidebar}
          title={`${m.topbar.toggleSidebar} (⌘B)`}
          onClick={() => store.toggleSidebar()}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <SidebarSimple size={16} weight="regular" aria-hidden="true" />
        </button>

        {!state.sidebarOpen && (
          <button
            type="button"
            aria-label={m.sidebar.newChat}
            title={`${m.sidebar.newChat} (⌘N)`}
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
        collabGroups={state.collabGroups}
        collabMembers={state.collabMembers}
        pendingApprovalAgentIds={pendingApprovalAgentIds}
        hasAnyActiveModel={hasAnyActiveModel}
        connectionMode={state.connectionMode}
        streamStatus={state.streamStatus}
        onSelectProject={(projectId) => {
          store.selectProject(projectId);
          store.setActiveMainView('chat');
        }}
        onSelectAgent={(agentId) => {
          store.selectAgent(agentId);
          store.setActiveMainView('chat');
        }}
        onNewStandaloneChat={handleNewStandaloneChat}
        onAddProject={() => {
          void handleAddProjectFlow();
        }}
        onCreateProjectAgent={handleCreateProjectAgent}
        onOpenProjectSettings={(projectId) => store.openProjectSettings(projectId)}
        onRenameAgent={(agentId, displayName) => store.renameAgent(agentId, displayName)}
        onDeleteAgent={(agentId) => store.deleteAgent(agentId)}
        onOpenCollab={(agentId) => {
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
      />

      <main className="relative flex min-w-0 min-h-0 flex-col overflow-hidden bg-[var(--surface-canvas)]">
        {/* Seamless 40px macOS Overlay drag & context bar (exact traffic-light centerline) */}
        <header
          data-tauri-drag-region
          className={`fg-drag-region flex h-[40px] shrink-0 items-center justify-between gap-3 pr-5 ${stageHeaderLeftPad}`}
        >
          <div className="fg-no-drag flex min-w-0 items-center gap-2.5">
            {activeAgent && (
              <div className="flex min-w-0 items-baseline gap-2.5">
                <h1 className="truncate text-[14.5px] font-semibold tracking-[-0.012em] text-[var(--ink-primary)]">
                  {activeAgent.displayName}
                </h1>
                <span className="shrink-0 text-[12.5px] text-[var(--ink-muted)]">
                  {isStandaloneActive ? m.chat.standaloneLabel : activeProject?.name}
                </span>
                {activeAgent.isolationMode === 'git_worktree' ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    <GitBranch size={11} weight="regular" aria-hidden="true" />
                    <span>{m.chat.isolatedBranch(activeAgent.worktreeBranch ?? 'worktree')}</span>
                  </span>
                ) : activeAgent.baseBranch ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    <GitBranch size={11} weight="regular" aria-hidden="true" />
                    <span>{m.chat.branchBadge(activeAgent.baseBranch)}</span>
                  </span>
                ) : null}
              </div>
            )}
          </div>

          <div className="fg-no-drag flex shrink-0 items-center gap-2">
            {pendingApprovals.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const first = pendingApprovals[0];
                  if (first) {
                    store.selectAgent(first.agentId);
                  }
                  store.setActiveMainView('chat');
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--tone-amber-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--tone-amber)] hover:brightness-105 transition cursor-pointer"
              >
                <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
                <span>{m.topbar.pendingApprovalCount(pendingApprovals.length)}</span>
              </button>
            )}

            {activeAgent && projectGroups.length > 0 && (
              <div
                role="tablist"
                aria-label="Conversation or Team View"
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
                aria-expanded={state.inspectorOpen}
                title={`${m.chat.inspectorBtn} (⌘I)`}
                onClick={() => store.toggleInspector()}
                className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                  state.inspectorOpen
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <SlidersHorizontal size={14} weight="regular" aria-hidden="true" />
                <span>{state.inspectorOpen ? m.chat.inspectorBtnActive : m.chat.inspectorBtn}</span>
              </button>
            )}
          </div>
        </header>

        {/* Strict 3-State Stage Machine (+ New-Chat Draft Stage) */}
        {!activeAgent && !state.newChatDraft ? (
          !hasAnyActiveModel ? (
            /* State 1: Unconfigured — zero models enabled (NO chat composer) */
            <section className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
              <div className="flex max-w-[440px] flex-col items-center gap-4">
                <FugueMark size={26} className="text-[var(--ink-muted)]" />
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
            /* State 2: Ready & Idle — models exist, no active chat/Agent selected (NO chat composer) */
            <section className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
              <div className="flex max-w-[380px] flex-col items-center gap-5">
                <FugueMark size={24} className="text-[var(--ink-muted)] opacity-60" />
                <p className="text-[14px] text-[var(--ink-secondary)]">{m.stage.idleTitle}</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleNewStandaloneChat}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                  >
                    <NotePencil size={15} weight="regular" aria-hidden="true" />
                    <span>{m.stage.idleNewChat}</span>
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
                members={state.collabMembers}
                tasks={state.tasks}
                boardMessages={state.boardMessages}
                onSelectAgent={(agentId) => {
                  store.selectAgent(agentId);
                  store.setActiveMainView('chat');
                }}
                onPostBoardMessage={(groupId, content, mentions) => {
                  void store.postHumanBoardMessage(groupId, content, mentions);
                }}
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
            projectAgents={projectAgents}
            enabledModels={enabledModels}
            enabledBridges={enabledBridges}
            models={state.models}
            sendShortcut={state.sendShortcut}
            reasoningEffort={
              activeAgent
                ? (state.reasoningEffortByAgent[activeAgent.agentId] ?? 'default')
                : (state.newChatDraft?.reasoningEffort ?? 'default')
            }
            latestGauge={latestGauge}
            messages={agentMessages}
            activeActivity={activeAgent ? state.agentActivityById[activeAgent.agentId] : undefined}
            diffs={agentDiffs}
            approvals={projectApprovals}
            onSendPrompt={(prompt) => {
              void handleSendFromStage(prompt);
            }}
            onAbortRun={(agentId) => {
              void store.abortActiveRun(agentId);
            }}
            onOpenCitation={(docId, startLine, endLine) =>
              store.openCitation(docId, startLine, endLine)
            }
            onResolveApproval={(callId, approved, feedback) => {
              void store.resolveToolApproval(callId, approved, feedback);
            }}
            onSelectAgent={(agentId) => store.selectAgent(agentId)}
            onOpenSettings={() => openSettings('providers', null, resolveActiveProviderTarget())}
            onOpenInspector={() => store.toggleInspector(true)}
            onNewStandaloneChat={handleNewStandaloneChat}
            onUpdateAgentConfig={(agentId, patch) => store.updateAgentConfig(agentId, patch)}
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
      </main>

      {showInspectorDrawer && (
        <HarnessInspectorDrawer
          locale={locale}
          turns={agentInspectorTurns}
          selectedTurnId={state.selectedInspectorTurnId}
          compactions={agentCompactions}
          activeModel={activeModel}
          onSelectTurn={(turnId) => store.selectInspectorTurn(turnId)}
          onClose={() => store.toggleInspector(false)}
        />
      )}

      <CitationDialog
        locale={locale}
        citation={state.activeCitation}
        documents={state.kbDocuments}
        excerpts={state.kbExcerpts}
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
          isTauriEnvironment()
            ? async () => {
                const picked = await pickWorkspaceDirectory();
                if (picked) {
                  const added = await store.addProjectWorkspace(picked);
                  if (projectDialogBindToDraft && added) {
                    store.setDraftProject(added.projectId);
                  }
                  setProjectDialogOpen(false);
                  setProjectDialogBindToDraft(false);
                }
              }
            : undefined
        }
        onSubmit={async (name, workspaceRoot) => {
          const added = await store.addProjectWorkspace(workspaceRoot, name || undefined);
          if (projectDialogBindToDraft && added) {
            store.setDraftProject(added.projectId);
          }
          setProjectDialogBindToDraft(false);
        }}
      />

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
      />

      <SettingsDialog
        open={settingsDialogOpen}
        initialSection={settingsSection}
        initialProviderId={settingsInitialProviderId}
        notice={settingsNotice}
        locale={locale}
        themePreference={state.themePreference}
        localePreference={state.localePreference}
        sendShortcut={state.sendShortcut}
        credentials={state.providerCredentials}
        providerAccounts={state.providerAccounts}
        bridges={state.bridgeStatuses}
        configuredModels={state.configuredModels}
        fetchedModelsByProvider={state.fetchedModelsByProvider}
        fetchedModelsByAccount={state.fetchedModelsByAccount}
        collections={state.kbCollections}
        documents={state.kbDocuments}
        onClose={() => {
          setSettingsDialogOpen(false);
          setSettingsNotice(null);
          setSettingsInitialProviderId(null);
        }}
        onChangeTheme={(pref) => store.setThemePreference(pref)}
        onChangeLocale={(pref) => store.setLocalePreference(pref)}
        onChangeSendShortcut={(pref) => store.setSendShortcut(pref)}
        onSaveCredential={(provider, apiKey, baseUrl, providerId) =>
          store.setProviderCredential(provider, apiKey, baseUrl, providerId)
        }
        onClearCredential={(provider, providerId) =>
          store.clearProviderCredential(provider, providerId)
        }
        onFetchProviderModels={(provider, apiKey, baseUrl, providerId) =>
          store.fetchProviderModels(provider, apiKey, baseUrl, providerId)
        }
        onUpdateModelConfig={(params) => store.updateModelConfig(params)}
        onConfigureBridge={(params) => store.configureBridge(params)}
        onInspectDocument={(docId) => {
          const excerpt = state.kbExcerpts[docId];
          const firstLine = excerpt?.lines[0]?.lineNumber ?? 1;
          const lastLine = excerpt?.lines[excerpt.lines.length - 1]?.lineNumber ?? firstLine;
          store.openCitation(docId, firstLine, lastLine);
        }}
      />
    </div>
  );
}
