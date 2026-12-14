import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ChatStage } from './components/ChatStage';
import { CitationDialog } from './components/CitationDialog';
import { CollabTopologyView } from './components/CollabTopologyView';
import { HarnessInspectorDrawer } from './components/HarnessInspectorDrawer';
import { ProjectSettingsDialog } from './components/ProjectSettingsDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { RegisterProjectDialog } from './components/SetupDialogs';
import { Sidebar } from './components/Sidebar';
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

export function App() {
  const storeRef = useRef<WorkbenchStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new WorkbenchStore();
  }
  const store = storeRef.current;

  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);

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

  // Global keyboard shortcuts (Cmd/Ctrl+B sidebar, Cmd/Ctrl+I active-agent inspector, Cmd/Ctrl+, settings)
  useEffect(() => {
    const handleGlobalKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'b') {
        event.preventDefault();
        store.toggleSidebar();
      } else if (key === 'i') {
        if (activeAgent) {
          event.preventDefault();
          store.toggleInspector();
        }
      } else if (event.key === ',') {
        event.preventDefault();
        setSettingsDialogOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, [store, activeAgent]);

  const handleAddProjectFlow = useCallback(async () => {
    if (isTauriEnvironment()) {
      const pickedPath = await pickWorkspaceDirectory();
      if (pickedPath) {
        await store.addProjectWorkspace(pickedPath);
      }
      return;
    }
    setProjectDialogOpen(true);
  }, [store]);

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

  const enabledModels = store.listEnabledModels();
  const enabledBridges = useMemo(
    () => state.bridgeStatuses.filter((b) => b.enabled),
    [state.bridgeStatuses]
  );
  const hasAnyActiveModel = enabledModels.length > 0 || enabledBridges.length > 0;

  const activeModel = useMemo(
    () => state.models.find((model) => model.id === activeAgent?.modelId),
    [state.models, activeAgent]
  );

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
        setSettingsDialogOpen(true);
        return;
      }
      if (!activeAgent) {
        await store.createStandaloneChat();
      }
      await store.sendChatMessage(prompt);
    },
    [hasAnyActiveModel, activeAgent, store]
  );

  const showInspectorDrawer = Boolean(activeAgent && state.inspectorOpen);

  return (
    <div className="fg-shell">
      <header className="fg-topbar">
        <div className="fg-topbar-left">
          <button
            type="button"
            className="fg-icon-btn"
            aria-pressed={state.sidebarOpen}
            aria-label={m.topbar.toggleSidebar}
            title={`${m.topbar.toggleSidebar} (⌘B)`}
            onClick={() => store.toggleSidebar()}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect
                x="1.5"
                y="2.5"
                width="13"
                height="11"
                rx="2"
                stroke="currentColor"
                strokeWidth="1.35"
              />
              <path d="M5.5 2.5V13.5" stroke="currentColor" strokeWidth="1.35" />
            </svg>
          </button>

          <span className="fg-brand-mark">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 7.5H20" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
              <path
                d="M7 12H18.5"
                stroke="var(--accent)"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
              <path d="M4 16.5H15.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
            </svg>
            <span>Fugue</span>
          </span>
        </div>

        <div className="fg-topbar-right">
          {pendingApprovals.length > 0 && (
            <button
              type="button"
              className="fg-approval-pill"
              onClick={() => {
                const first = pendingApprovals[0];
                if (first) {
                  store.selectAgent(first.agentId);
                }
                store.setActiveMainView('chat');
              }}
            >
              <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
              <span>{m.topbar.pendingApprovalCount(pendingApprovals.length)}</span>
            </button>
          )}
        </div>
      </header>

      <div
        className="fg-body"
        data-sidebar-open={state.sidebarOpen ? 'true' : 'false'}
        data-inspector-open={showInspectorDrawer ? 'true' : 'false'}
      >
        <Sidebar
          locale={locale}
          projects={realProjects}
          standaloneChats={standaloneChats}
          getProjectAgents={(projectId) => store.getProjectAgents(projectId)}
          activeProjectId={state.activeProjectId}
          activeAgentId={state.activeAgentId}
          collabGroups={state.collabGroups}
          collabMembers={state.collabMembers}
          pendingApprovalAgentIds={pendingApprovalAgentIds}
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
          onNewStandaloneChat={() => {
            void store.createStandaloneChat();
          }}
          onAddProject={() => {
            void handleAddProjectFlow();
          }}
          onCreateProjectAgent={(projectId) => {
            void store.createProjectAgent(projectId);
          }}
          onOpenProjectSettings={(projectId) => store.openProjectSettings(projectId)}
          onRenameAgent={(agentId, displayName) => store.renameAgent(agentId, displayName)}
          onDeleteAgent={(agentId) => store.deleteAgent(agentId)}
          onOpenCollab={(agentId) => {
            if (agentId) {
              store.selectAgent(agentId);
            }
            store.setActiveMainView('collab');
          }}
          onOpenSettings={() => setSettingsDialogOpen(true)}
        />

        <main className="fg-stage">
          {activeAgent && (
            <div className="fg-stage-bar">
              <div className="fg-context-left">
                <span className="fg-context-title">{activeAgent.displayName}</span>
                <span className="fg-context-meta">
                  · {isStandaloneActive ? m.chat.standaloneLabel : activeProject?.name}
                </span>
                {activeAgent.isolationMode === 'git_worktree' && (
                  <span className="fg-subtle-tag mono">
                    {m.chat.isolatedBranch(activeAgent.worktreeBranch ?? 'worktree')}
                  </span>
                )}
              </div>

              <div className="fg-row" style={{ gap: '8px' }}>
                {projectGroups.length > 0 && (
                  <div
                    className="fg-segmented"
                    role="tablist"
                    aria-label="Conversation or Team View"
                  >
                    <button
                      type="button"
                      role="tab"
                      className="fg-seg-btn"
                      aria-selected={state.activeMainView === 'chat'}
                      onClick={() => store.setActiveMainView('chat')}
                    >
                      {m.chat.viewChat}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className="fg-seg-btn"
                      aria-selected={state.activeMainView === 'collab'}
                      onClick={() => store.setActiveMainView('collab')}
                    >
                      {m.chat.viewTeam(teamCompletedCount, activeGroupTasks.length)}
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className="fg-icon-btn"
                  aria-expanded={state.inspectorOpen}
                  title={`${m.chat.inspectorBtn} (⌘I)`}
                  onClick={() => store.toggleInspector()}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M2.5 11.5L6 7.5L9 9.5L13.5 4.5"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>
                    {state.inspectorOpen ? m.chat.inspectorBtnActive : m.chat.inspectorBtn}
                  </span>
                </button>
              </div>
            </div>
          )}

          {activeAgent && state.activeMainView === 'collab' ? (
            <div className="fg-stage-scroll">
              <div className="fg-column-wide">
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
            <ChatStage
              locale={locale}
              activeAgent={activeAgent}
              projectAgents={projectAgents}
              enabledModels={enabledModels}
              enabledBridges={enabledBridges}
              models={state.models}
              sendShortcut={state.sendShortcut}
              reasoningEffort={
                activeAgent
                  ? (state.reasoningEffortByAgent[activeAgent.agentId] ?? 'auto')
                  : 'auto'
              }
              latestGauge={latestGauge}
              messages={agentMessages}
              diffs={agentDiffs}
              approvals={projectApprovals}
              onSendPrompt={(prompt) => {
                void handleSendFromStage(prompt);
              }}
              onOpenCitation={(docId, startLine, endLine) =>
                store.openCitation(docId, startLine, endLine)
              }
              onResolveApproval={(callId, approved, feedback) => {
                void store.resolveToolApproval(callId, approved, feedback);
              }}
              onSelectAgent={(agentId) => store.selectAgent(agentId)}
              onOpenSettings={() => setSettingsDialogOpen(true)}
              onOpenInspector={() => store.toggleInspector(true)}
              onNewStandaloneChat={() => {
                void store.createStandaloneChat();
              }}
              onUpdateAgentConfig={(agentId, patch) => store.updateAgentConfig(agentId, patch)}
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
      </div>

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
        onClose={() => setProjectDialogOpen(false)}
        onPickNativeFolder={
          isTauriEnvironment()
            ? async () => {
                const picked = await pickWorkspaceDirectory();
                if (picked) {
                  await store.addProjectWorkspace(picked);
                  setProjectDialogOpen(false);
                }
              }
            : undefined
        }
        onSubmit={async (name, workspaceRoot) => {
          await store.addProjectWorkspace(workspaceRoot, name || undefined);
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
        locale={locale}
        themePreference={state.themePreference}
        localePreference={state.localePreference}
        sendShortcut={state.sendShortcut}
        credentials={state.providerCredentials}
        bridges={state.bridgeStatuses}
        configuredModels={state.configuredModels}
        fetchedModelsByProvider={state.fetchedModelsByProvider}
        collections={state.kbCollections}
        documents={state.kbDocuments}
        onClose={() => setSettingsDialogOpen(false)}
        onChangeTheme={(pref) => store.setThemePreference(pref)}
        onChangeLocale={(pref) => store.setLocalePreference(pref)}
        onChangeSendShortcut={(pref) => store.setSendShortcut(pref)}
        onSaveCredential={(provider, apiKey, baseUrl) =>
          store.setProviderCredential(provider, apiKey, baseUrl)
        }
        onClearCredential={(provider) => store.clearProviderCredential(provider)}
        onFetchProviderModels={(provider, apiKey, baseUrl) =>
          store.fetchProviderModels(provider, apiKey, baseUrl)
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
