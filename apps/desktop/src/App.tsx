import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent
} from 'react';
import { ChatStage } from './components/ChatStage';
import { CitationDialog } from './components/CitationDialog';
import { CollabTopologyView } from './components/CollabTopologyView';
import { HarnessInspectorDrawer } from './components/HarnessInspectorDrawer';
import { KnowledgeManagerView } from './components/KnowledgeManagerView';
import { ModelsSweetSpotView } from './components/ModelsSweetSpotView';
import {
  CreateAgentDialog,
  RegisterProjectDialog,
  RuntimeSettingsDialog
} from './components/SetupDialogs';
import { Sidebar } from './components/Sidebar';
import type { WorkbenchTabId } from './state/demo-data';
import { WorkbenchStore } from './state/workbench-store';

const TABS: ReadonlyArray<{ id: WorkbenchTabId; label: string }> = [
  { id: 'chat', label: 'Chat & Approvals' },
  { id: 'collab', label: 'Collab Topology & DAG' },
  { id: 'knowledge', label: 'Knowledge Base' },
  { id: 'models', label: 'Models & Sweet-Spots' }
];

export function App() {
  const storeRef = useRef<WorkbenchStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new WorkbenchStore();
  }
  const store = storeRef.current;

  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [agentDialogOpen, setAgentDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);

  useEffect(() => {
    void store.bootstrap();
    return () => {
      store.dispose();
    };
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
        (m) =>
          m.agentId === state.activeAgentId &&
          projectGroups.some((g) => g.groupId === m.groupId)
      ),
    [state.collabMembers, state.activeAgentId, projectGroups]
  );

  const agentMessages = useMemo(
    () =>
      state.messages.filter(
        (m) => m.projectId === state.activeProjectId && m.agentId === state.activeAgentId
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

  const pendingApprovalAgentIds = useMemo(
    () => new Set(projectApprovals.filter((a) => a.status === 'pending').map((a) => a.agentId)),
    [projectApprovals]
  );

  const activeModel = useMemo(
    () => state.models.find((m) => m.id === activeAgent?.modelId),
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

  const agentCompactions = useMemo(() => {
    const exact = state.compactions.filter(
      (c) => c.projectId === state.activeProjectId && c.agentId === state.activeAgentId
    );
    if (exact.length > 0) {
      return exact;
    }
    return state.compactions.filter((c) => c.projectId === state.activeProjectId);
  }, [state.compactions, state.activeProjectId, state.activeAgentId]);

  const tabRefs = useRef<Record<WorkbenchTabId, HTMLButtonElement | null>>({
    chat: null,
    collab: null,
    knowledge: null,
    models: null
  });

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | undefined;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = TABS.length - 1;
    }

    if (nextIndex !== undefined) {
      event.preventDefault();
      const targetTab = TABS[nextIndex];
      if (targetTab) {
        store.setActiveTab(targetTab.id);
        tabRefs.current[targetTab.id]?.focus();
      }
    }
  };

  return (
    <div className="wb-shell">
      <header className="wb-topbar">
        <div className="wb-brand">
          <div className="wb-logo-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 7.5H20" stroke="#38d9e8" strokeWidth="2.1" strokeLinecap="round" />
              <path d="M7 12H18.5" stroke="#e2e8f0" strokeWidth="2.1" strokeLinecap="round" />
              <path d="M4 16.5H15.5" stroke="#fbbf24" strokeWidth="2.1" strokeLinecap="round" />
            </svg>
          </div>
          <div className="stack-sm" style={{ gap: '0px' }}>
            <span className="wb-brand-title">Fugue</span>
            <span className="wb-brand-sub">{state.connectionNote}</span>
          </div>
        </div>

        <div className="wb-topbar-actions">
          {state.connectionMode === 'live' && state.daemonInfo ? (
            <span className="pill pill-emerald mono">
              <span className="status-dot" data-state={state.streamStatus} aria-hidden="true" />
              <span>127.0.0.1:{state.daemonInfo.port}</span>
            </span>
          ) : (
            <span className="pill pill-cyan">Interactive Demo Mode</span>
          )}

          {pendingApprovalAgentIds.size > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() => store.setActiveTab('chat')}
            >
              <span className="status-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
              <span>{pendingApprovalAgentIds.size} Pending Approval</span>
            </button>
          )}

          <button
            type="button"
            className="btn"
            onClick={() => setSettingsDialogOpen(true)}
          >
            API Keys &amp; Bridges
          </button>

          <button
            type="button"
            className={state.inspectorOpen ? 'btn btn-primary' : 'btn'}
            aria-expanded={state.inspectorOpen}
            onClick={() => store.toggleInspector()}
          >
            {state.inspectorOpen ? 'Inspector Open' : 'Open Inspector'}
          </button>
        </div>
      </header>

      <div className="wb-body" data-inspector-open={state.inspectorOpen ? 'true' : 'false'}>
        <Sidebar
          projects={state.projects}
          activeProjectId={state.activeProjectId}
          agents={state.agents}
          activeAgentId={state.activeAgentId}
          collabGroups={state.collabGroups}
          collabMembers={state.collabMembers}
          tasks={state.tasks}
          pendingApprovalAgentIds={pendingApprovalAgentIds}
          onSelectProject={(projectId) => store.selectProject(projectId)}
          onSelectAgent={(agentId) => store.selectAgent(agentId)}
          onOpenNewProject={() => setProjectDialogOpen(true)}
          onOpenNewAgent={() => setAgentDialogOpen(true)}
        />

        <main className="wb-stage">
          <div className="wb-stage-header">
            <div className="row-wrap">
              <h1 className="section-title">{activeProject?.name ?? 'Workspace'}</h1>
              {activeProject && (
                <span className="pill mono">{activeProject.workspaceRoot}</span>
              )}
            </div>

            <div className="tablist" role="tablist" aria-label="Workbench Views">
              {TABS.map((tab, index) => {
                const selected = state.activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[tab.id] = el;
                    }}
                    id={`tab-${tab.id}`}
                    type="button"
                    role="tab"
                    className="tab-btn"
                    aria-selected={selected}
                    aria-controls={`panel-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => store.setActiveTab(tab.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, index)}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            role="tabpanel"
            id={`panel-${state.activeTab}`}
            aria-labelledby={`tab-${state.activeTab}`}
            className="wb-stage-content"
          >
            <div aria-live="polite" className={state.statusBanner ? 'card-subtle' : 'visually-hidden'} style={state.statusBanner ? { marginBlockEnd: '1rem' } : undefined}>
              {state.statusBanner ?? ''}
            </div>

            {state.activeTab === 'chat' && (
              <ChatStage
                hasProject={Boolean(activeProject)}
                activeAgent={activeAgent}
                activeMembership={activeMembership}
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
                onOpenNewProject={() => setProjectDialogOpen(true)}
                onOpenNewAgent={() => setAgentDialogOpen(true)}
                onOpenSettings={() => setSettingsDialogOpen(true)}
              />
            )}

            {state.activeTab === 'collab' && (
              <CollabTopologyView
                projectAgents={projectAgents}
                groups={projectGroups}
                members={state.collabMembers}
                tasks={state.tasks}
                boardMessages={state.boardMessages}
                onSelectAgent={(agentId) => {
                  store.selectAgent(agentId);
                  store.setActiveTab('chat');
                }}
                onPostBoardMessage={(groupId, content, mentions) => {
                  void store.postHumanBoardMessage(groupId, content, mentions);
                }}
              />
            )}

            {state.activeTab === 'knowledge' && (
              <KnowledgeManagerView
                activeProjectId={state.activeProjectId}
                collections={state.kbCollections}
                documents={state.kbDocuments}
                onInspectDocument={(docId) => {
                  const excerpt = state.kbExcerpts[docId];
                  const firstLine = excerpt?.lines[0]?.lineNumber ?? 1;
                  const lastLine =
                    excerpt?.lines[excerpt.lines.length - 1]?.lineNumber ?? firstLine;
                  store.openCitation(docId, firstLine, lastLine);
                }}
              />
            )}

            {state.activeTab === 'models' && (
              <ModelsSweetSpotView
                models={state.models}
                onChangeSweetSpot={(modelId, limit) => {
                  void store.updateModelSweetSpot(modelId, limit);
                }}
                onOpenSettings={() => setSettingsDialogOpen(true)}
              />
            )}
          </div>
        </main>

        {state.inspectorOpen && (
          <HarnessInspectorDrawer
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
        citation={state.activeCitation}
        documents={state.kbDocuments}
        excerpts={state.kbExcerpts}
        onClose={() => store.closeCitation()}
      />

      <RegisterProjectDialog
        open={projectDialogOpen}
        onClose={() => setProjectDialogOpen(false)}
        onSubmit={async (name, workspaceRoot) => {
          await store.registerProject(name, workspaceRoot);
        }}
      />

      <CreateAgentDialog
        open={agentDialogOpen}
        projectName={activeProject?.name}
        models={state.models}
        bridgeStatuses={state.bridgeStatuses}
        onClose={() => setAgentDialogOpen(false)}
        onSubmit={async (input) => {
          await store.createAgent(input);
        }}
      />

      <RuntimeSettingsDialog
        open={settingsDialogOpen}
        credentials={state.providerCredentials}
        bridges={state.bridgeStatuses}
        connectionMode={state.connectionMode}
        onClose={() => setSettingsDialogOpen(false)}
        onSaveCredential={(provider, apiKey, baseUrl) =>
          store.setProviderCredential(provider, apiKey, baseUrl)
        }
        onClearCredential={(provider) => store.clearProviderCredential(provider)}
        onRefresh={() => store.refreshRuntimeSettings()}
      />
    </div>
  );
}
