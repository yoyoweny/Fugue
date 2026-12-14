import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ChatStage } from './components/ChatStage';
import { CitationDialog } from './components/CitationDialog';
import { CollabTopologyView } from './components/CollabTopologyView';
import { HarnessInspectorDrawer } from './components/HarnessInspectorDrawer';
import { KnowledgeManagerView } from './components/KnowledgeManagerView';
import { SettingsDialog } from './components/SettingsDialog';
import { RegisterProjectDialog } from './components/SetupDialogs';
import { Sidebar } from './components/Sidebar';
import { getMessages, resolveEffectiveLocale } from './i18n';
import { pickWorkspaceDirectory } from './services/daemon-client';
import { computeSweetSpotGauge } from './state/inspector-metrics';
import { WorkbenchStore } from './state/workbench-store';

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

  // Global keyboard shortcuts (Cmd/Ctrl+B sidebar, Cmd/Ctrl+I inspector, Cmd/Ctrl+, settings)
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
        event.preventDefault();
        store.toggleInspector();
      } else if (event.key === ',') {
        event.preventDefault();
        setSettingsDialogOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, [store]);

  const handleOpenProjectFlow = useCallback(async () => {
    if (isTauriEnvironment()) {
      const pickedPath = await pickWorkspaceDirectory();
      if (pickedPath) {
        await store.openProjectWithDefaultAgent(pickedPath);
      }
      return;
    }
    setProjectDialogOpen(true);
  }, [store]);

  const activeProject = useMemo(
    () => state.projects.find((p) => p.projectId === state.activeProjectId),
    [state.projects, state.activeProjectId]
  );

  const projectAgents = useMemo(
    () => state.agents.filter((a) => a.projectId === state.activeProjectId),
    [state.agents, state.activeProjectId]
  );

  const activeAgent = useMemo(
    () => projectAgents.find((a) => a.agentId === state.activeAgentId),
    [projectAgents, state.activeAgentId]
  );

  const projectGroups = useMemo(
    () => state.collabGroups.filter((g) => g.projectId === state.activeProjectId),
    [state.collabGroups, state.activeProjectId]
  );

  const activeMembership = useMemo(
    () =>
      state.collabMembers.find(
        (member) =>
          member.agentId === state.activeAgentId &&
          projectGroups.some((g) => g.groupId === member.groupId)
      ),
    [state.collabMembers, state.activeAgentId, projectGroups]
  );

  const activeGroup = useMemo(() => {
    if (activeMembership) {
      return projectGroups.find((g) => g.groupId === activeMembership.groupId);
    }
    return projectGroups[0];
  }, [activeMembership, projectGroups]);

  const activeGroupTasks = useMemo(
    () =>
      activeGroup
        ? state.tasks.filter((t) => t.groupId === activeGroup.groupId)
        : [],
    [state.tasks, activeGroup]
  );

  const agentMessages = useMemo(
    () =>
      state.messages.filter(
        (msg) => msg.projectId === state.activeProjectId && msg.agentId === state.activeAgentId
      ),
    [state.messages, state.activeProjectId, state.activeAgentId]
  );

  const projectDiffs = useMemo(
    () => state.diffs.filter((d) => d.projectId === state.activeProjectId),
    [state.diffs, state.activeProjectId]
  );

  const projectApprovals = useMemo(
    () => state.approvals.filter((a) => a.projectId === state.activeProjectId),
    [state.approvals, state.activeProjectId]
  );

  const pendingApprovals = useMemo(
    () => projectApprovals.filter((a) => a.status === 'pending'),
    [projectApprovals]
  );

  const pendingApprovalAgentIds = useMemo(
    () => new Set(pendingApprovals.map((a) => a.agentId)),
    [pendingApprovals]
  );

  const activeModel = useMemo(
    () => state.models.find((model) => model.id === activeAgent?.modelId),
    [state.models, activeAgent]
  );

  const agentInspectorTurns = useMemo(() => {
    const exact = state.inspectorTurns.filter(
      (t) => t.projectId === state.activeProjectId && t.agentId === state.activeAgentId
    );
    if (exact.length > 0) {
      return exact;
    }
    return state.inspectorTurns.filter((t) => t.projectId === state.activeProjectId);
  }, [state.inspectorTurns, state.activeProjectId, state.activeAgentId]);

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
    const exact = state.compactions.filter(
      (c) => c.projectId === state.activeProjectId && c.agentId === state.activeAgentId
    );
    if (exact.length > 0) {
      return exact;
    }
    return state.compactions.filter((c) => c.projectId === state.activeProjectId);
  }, [state.compactions, state.activeProjectId, state.activeAgentId]);

  const teamCompletedCount = activeGroupTasks.filter((t) => t.status === 'completed').length;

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

          {state.projects.length > 0 ? (
            <div className="fg-project-select-wrap">
              <span aria-hidden="true">/</span>
              <select
                className="fg-project-select"
                aria-label={m.topbar.selectProject}
                value={state.activeProjectId}
                onChange={(e) => {
                  store.selectProject(e.target.value);
                  store.setActiveMainView('chat');
                }}
              >
                {state.projects.map((p) => (
                  <option key={p.projectId} value={p.projectId}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <span className="fg-muted" style={{ fontSize: '12px' }}>
              {m.topbar.noProject}
            </span>
          )}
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

          <button
            type="button"
            className="fg-icon-btn"
            aria-expanded={state.inspectorOpen}
            title={`${m.topbar.inspector} (⌘I)`}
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
            <span>{state.inspectorOpen ? m.topbar.inspectorOpen : m.topbar.inspector}</span>
          </button>

          <button
            type="button"
            className="fg-icon-btn"
            aria-label={m.topbar.settings}
            title={`${m.topbar.settings} (⌘,)`}
            onClick={() => setSettingsDialogOpen(true)}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="2.3" stroke="currentColor" strokeWidth="1.35" />
              <path
                d="M8 1.75V3.1M8 12.9V14.25M14.25 8H12.9M3.1 8H1.75M12.42 3.58L11.46 4.54M4.54 11.46L3.58 12.42M12.42 12.42L11.46 11.46M4.54 4.54L3.58 3.58"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </header>

      <div
        className="fg-body"
        data-sidebar-open={state.sidebarOpen ? 'true' : 'false'}
        data-inspector-open={state.inspectorOpen ? 'true' : 'false'}
      >
        <Sidebar
          locale={locale}
          projects={state.projects}
          activeProjectId={state.activeProjectId}
          agents={state.agents}
          activeAgentId={state.activeAgentId}
          collabGroups={state.collabGroups}
          collabMembers={state.collabMembers}
          pendingApprovalAgentIds={pendingApprovalAgentIds}
          activeMainView={state.activeMainView}
          connectionMode={state.connectionMode}
          streamStatus={state.streamStatus}
          daemonPort={state.daemonInfo?.port}
          onSelectProject={(projectId) => {
            store.selectProject(projectId);
            store.setActiveMainView('chat');
          }}
          onSelectAgent={(agentId) => {
            store.selectAgent(agentId);
            store.setActiveMainView('chat');
          }}
          onNewChat={() => {
            if (state.activeProjectId) {
              void store.createNewChat(state.activeProjectId);
            } else {
              void handleOpenProjectFlow();
            }
          }}
          onOpenProject={() => {
            void handleOpenProjectFlow();
          }}
          onRenameAgent={(agentId, displayName) => store.renameAgent(agentId, displayName)}
          onDeleteAgent={(agentId) => store.deleteAgent(agentId)}
          onOpenCollab={(agentId) => {
            if (agentId) {
              store.selectAgent(agentId);
            }
            store.setActiveMainView('collab');
          }}
          onOpenKnowledge={() => store.setActiveMainView('knowledge')}
        />

        <main className="fg-stage">
          {state.activeMainView === 'knowledge' ? (
            <KnowledgeManagerView
              locale={locale}
              activeProjectId={state.activeProjectId}
              collections={state.kbCollections}
              documents={state.kbDocuments}
              onBackToChat={() => store.setActiveMainView('chat')}
              onInspectDocument={(docId) => {
                const excerpt = state.kbExcerpts[docId];
                const firstLine = excerpt?.lines[0]?.lineNumber ?? 1;
                const lastLine =
                  excerpt?.lines[excerpt.lines.length - 1]?.lineNumber ?? firstLine;
                store.openCitation(docId, firstLine, lastLine);
              }}
            />
          ) : (
            <>
              {activeProject && activeAgent && (
                <div className="fg-stage-bar">
                  <div className="fg-context-left">
                    <span className="fg-context-title">{activeAgent.displayName}</span>
                    <span className="fg-context-meta">· {activeProject.name}</span>
                    {activeAgent.isolationMode === 'git_worktree' && (
                      <span className="fg-subtle-tag mono">
                        {m.chat.isolatedBranch(activeAgent.worktreeBranch ?? 'worktree')}
                      </span>
                    )}
                  </div>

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
                </div>
              )}

              {state.activeMainView === 'collab' && activeProject ? (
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
                  hasProject={Boolean(activeProject)}
                  activeProjectId={state.activeProjectId}
                  activeAgent={activeAgent}
                  projectAgents={projectAgents}
                  models={state.models}
                  bridgeStatuses={state.bridgeStatuses}
                  providerCredentials={state.providerCredentials}
                  sendShortcut={state.sendShortcut}
                  reasoningEffort={
                    activeAgent
                      ? (state.reasoningEffortByAgent[activeAgent.agentId] ?? 'auto')
                      : 'auto'
                  }
                  latestGauge={latestGauge}
                  messages={agentMessages}
                  diffs={projectDiffs}
                  approvals={projectApprovals}
                  onSendPrompt={(prompt) => {
                    void store.sendChatMessage(prompt);
                  }}
                  onOpenCitation={(docId, startLine, endLine) =>
                    store.openCitation(docId, startLine, endLine)
                  }
                  onResolveApproval={(callId, approved, feedback) => {
                    void store.resolveToolApproval(callId, approved, feedback);
                  }}
                  onSelectAgent={(agentId) => store.selectAgent(agentId)}
                  onOpenProject={() => {
                    void handleOpenProjectFlow();
                  }}
                  onOpenPathDialog={() => setProjectDialogOpen(true)}
                  onOpenSettings={() => setSettingsDialogOpen(true)}
                  onOpenInspector={() => store.toggleInspector(true)}
                  onOpenKnowledge={() => store.setActiveMainView('knowledge')}
                  onNewChat={() => {
                    if (state.activeProjectId) {
                      void store.createNewChat(state.activeProjectId);
                    }
                  }}
                  onUpdateAgentConfig={(agentId, patch) => store.updateAgentConfig(agentId, patch)}
                />
              )}
            </>
          )}
        </main>

        {state.inspectorOpen && (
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
                  await store.openProjectWithDefaultAgent(picked);
                  setProjectDialogOpen(false);
                }
              }
            : undefined
        }
        onSubmit={async (name, workspaceRoot) => {
          await store.openProjectWithDefaultAgent(workspaceRoot, name || undefined);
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
        models={state.models}
        connectionMode={state.connectionMode}
        onClose={() => setSettingsDialogOpen(false)}
        onChangeTheme={(pref) => store.setThemePreference(pref)}
        onChangeLocale={(pref) => store.setLocalePreference(pref)}
        onChangeSendShortcut={(pref) => store.setSendShortcut(pref)}
        onSaveCredential={(provider, apiKey, baseUrl) =>
          store.setProviderCredential(provider, apiKey, baseUrl)
        }
        onClearCredential={(provider) => store.clearProviderCredential(provider)}
        onRefreshBridges={() => store.refreshRuntimeSettings()}
        onChangeSweetSpot={(modelId, limit) => store.updateModelSweetSpot(modelId, limit)}
      />
    </div>
  );
}
