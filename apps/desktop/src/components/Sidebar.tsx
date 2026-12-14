import { useState, type KeyboardEvent } from 'react';
import type {
  AgentInstanceSummary,
  CollabGroup,
  CollabGroupMember,
  ProjectWorkspace
} from '@fugue/protocol';
import { formatLifecycleState, getMessages, type EffectiveLocale } from '../i18n';
import type { EventStreamStatus } from '../services/daemon-client';

export interface SidebarProps {
  locale: EffectiveLocale;
  projects: ProjectWorkspace[];
  standaloneChats: AgentInstanceSummary[];
  getProjectAgents: (projectId: string) => AgentInstanceSummary[];
  activeProjectId: string;
  activeAgentId: string;
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  pendingApprovalAgentIds: ReadonlySet<string>;
  connectionMode: 'connecting' | 'live' | 'demo';
  streamStatus: EventStreamStatus;
  onSelectProject: (projectId: string) => void;
  onSelectAgent: (agentId: string) => void;
  onNewStandaloneChat: () => void;
  onAddProject: () => void;
  onCreateProjectAgent: (projectId: string) => void;
  onOpenProjectSettings: (projectId: string) => void;
  onRenameAgent: (agentId: string, displayName: string) => Promise<void>;
  onDeleteAgent: (agentId: string) => Promise<void>;
  onOpenCollab: (agentId?: string) => void;
  onOpenSettings: () => void;
}

export function Sidebar({
  locale,
  projects,
  standaloneChats,
  getProjectAgents,
  activeProjectId,
  activeAgentId,
  collabGroups,
  collabMembers,
  pendingApprovalAgentIds,
  connectionMode,
  streamStatus,
  onSelectProject,
  onSelectAgent,
  onNewStandaloneChat,
  onAddProject,
  onCreateProjectAgent,
  onOpenProjectSettings,
  onRenameAgent,
  onDeleteAgent,
  onOpenCollab,
  onOpenSettings
}: SidebarProps) {
  const m = getMessages(locale);

  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [renamingAgentId, setRenamingAgentId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const beginRename = (agent: AgentInstanceSummary) => {
    setConfirmDeleteId(null);
    setRenamingAgentId(agent.agentId);
    setRenameDraft(agent.displayName);
  };

  const commitRename = (agentId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingAgentId(null);
    if (trimmed) {
      void onRenameAgent(agentId, trimmed);
    }
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>, agentId: string) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename(agentId);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setRenamingAgentId(null);
    }
  };

  const renderThreadRow = (agent: AgentInstanceSummary, prefix?: string) => {
    const isActive = agent.agentId === activeAgentId;
    const isRenaming = renamingAgentId === agent.agentId;
    const isConfirmingDelete = confirmDeleteId === agent.agentId;
    const needsApproval = pendingApprovalAgentIds.has(agent.agentId);
    const visualState = needsApproval ? 'AWAITING_APPROVAL' : agent.lifecycleState;

    return (
      <li
        key={agent.agentId}
        className="fg-thread-row"
        data-active={isActive ? 'true' : 'false'}
      >
        {isRenaming ? (
          <input
            type="text"
            className="fg-thread-rename-input"
            aria-label={m.sidebar.renameChat}
            value={renameDraft}
            autoFocus
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => commitRename(agent.agentId)}
            onKeyDown={(e) => handleRenameKeyDown(e, agent.agentId)}
          />
        ) : (
          <>
            <button
              type="button"
              className="fg-thread-btn"
              aria-current={isActive ? 'true' : undefined}
              onClick={() => {
                setConfirmDeleteId(null);
                onSelectAgent(agent.agentId);
              }}
              title={`${agent.displayName} · ${formatLifecycleState(visualState, locale)}`}
            >
              <span className="fg-dot" data-state={visualState} aria-hidden="true" />
              <span className="fg-thread-title">{agent.displayName}</span>
              {prefix && <span className="fg-thread-tag">{prefix}</span>}
            </button>

            <div className="fg-thread-actions">
              {isConfirmingDelete ? (
                <>
                  <button
                    type="button"
                    className="fg-thread-mini-btn"
                    style={{ color: 'var(--tone-rose)' }}
                    aria-label={m.common.delete}
                    title={m.common.delete}
                    onClick={() => {
                      setConfirmDeleteId(null);
                      void onDeleteAgent(agent.agentId);
                    }}
                  >
                    ✓
                  </button>
                  <button
                    type="button"
                    className="fg-thread-mini-btn"
                    aria-label={m.common.cancel}
                    title={m.common.cancel}
                    onClick={() => setConfirmDeleteId(null)}
                  >
                    ✕
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="fg-thread-mini-btn"
                    aria-label={m.sidebar.renameChat}
                    title={m.common.rename}
                    onClick={() => beginRename(agent)}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M11.5 2.5L13.5 4.5L5.5 12.5H3.5V10.5L11.5 2.5Z"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="fg-thread-mini-btn"
                    aria-label={m.sidebar.deleteChat}
                    title={m.common.delete}
                    onClick={() => setConfirmDeleteId(agent.agentId)}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </li>
    );
  };

  const engineStatusText =
    connectionMode === 'live'
      ? m.sidebar.engineReady
      : connectionMode === 'connecting'
        ? m.sidebar.engineConnecting
        : m.sidebar.enginePreview;

  const engineDotState =
    connectionMode === 'live'
      ? streamStatus === 'error'
        ? 'error'
        : 'connected'
      : connectionMode === 'connecting'
        ? 'AWAITING_APPROVAL'
        : 'WAITING';

  return (
    <nav className="fg-sidebar" aria-label={m.sidebar.projectsSection}>
      <div className="fg-sidebar-top">
        <button
          type="button"
          className="fg-btn fg-btn-sm fg-sidebar-new-btn"
          onClick={onNewStandaloneChat}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M8 3V13M3 8H13"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <span>{m.sidebar.newChat}</span>
        </button>
      </div>

      <div className="fg-sidebar-scroll">
        {/* Standalone Chats */}
        <section className="fg-ws-group">
          <div className="fg-sidebar-section-head">
            <span>{m.sidebar.chatsSection}</span>
          </div>
          {standaloneChats.length === 0 ? (
            <p className="fg-muted" style={{ paddingInline: '8px', fontSize: '12px' }}>
              {m.sidebar.emptyChats}
            </p>
          ) : (
            <ul className="fg-thread-list" role="list">
              {standaloneChats.map((agent) => renderThreadRow(agent))}
            </ul>
          )}
        </section>

        {/* Projects */}
        <section className="fg-ws-group">
          <div className="fg-sidebar-section-head">
            <span>{m.sidebar.projectsSection}</span>
            <button
              type="button"
              className="fg-thread-mini-btn"
              aria-label={m.sidebar.addProject}
              title={m.sidebar.addProject}
              onClick={onAddProject}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M8 3.5V12.5M3.5 8H12.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>

          {projects.length === 0 ? (
            <p className="fg-muted" style={{ paddingInline: '8px', fontSize: '12px' }}>
              {m.sidebar.noProjects}
            </p>
          ) : (
            projects.map((project) => {
              const isActiveProject = project.projectId === activeProjectId;
              const isCollapsed = collapsedProjects[project.projectId] ?? !isActiveProject;
              const projectAgents = getProjectAgents(project.projectId);
              const projectGroups = collabGroups.filter((g) => g.projectId === project.projectId);

              const memberByAgentId = new Map<string, CollabGroupMember>();
              for (const member of collabMembers) {
                if (projectGroups.some((g) => g.groupId === member.groupId)) {
                  memberByAgentId.set(member.agentId, member);
                }
              }
              const ungroupedAgents = projectAgents.filter((a) => !memberByAgentId.has(a.agentId));

              return (
                <div key={project.projectId} className="fg-ws-group">
                  <div
                    className="fg-ws-row"
                    data-active={isActiveProject ? 'true' : 'false'}
                  >
                    <button
                      type="button"
                      className="fg-ws-header"
                      aria-expanded={!isCollapsed}
                      title={project.workspaceRoot}
                      onClick={() => {
                        if (!isActiveProject) {
                          onSelectProject(project.projectId);
                          setCollapsedProjects((prev) => ({
                            ...prev,
                            [project.projectId]: false
                          }));
                        } else {
                          setCollapsedProjects((prev) => ({
                            ...prev,
                            [project.projectId]: !isCollapsed
                          }));
                        }
                      }}
                    >
                      <span aria-hidden="true" style={{ fontSize: '11px', opacity: 0.7 }}>
                        {isCollapsed ? '▸' : '▾'}
                      </span>
                      <span className="fg-ws-name">{project.name}</span>
                    </button>

                    <div className="fg-ws-actions">
                      <button
                        type="button"
                        className="fg-thread-mini-btn"
                        aria-label={m.sidebar.newProjectAgent}
                        title={m.sidebar.newProjectAgent}
                        onClick={() => onCreateProjectAgent(project.projectId)}
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M8 3.5V12.5M3.5 8H12.5"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinecap="round"
                          />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="fg-thread-mini-btn"
                        aria-label={m.sidebar.projectSettings}
                        title={m.sidebar.projectSettings}
                        onClick={() => onOpenProjectSettings(project.projectId)}
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
                          <path
                            d="M8 2V3.2M8 12.8V14M14 8H12.8M3.2 8H2M12.24 3.76L11.39 4.61M4.61 11.39L3.76 12.24M12.24 12.24L11.39 11.39M4.61 4.61L3.76 3.76"
                            stroke="currentColor"
                            strokeWidth="1.3"
                            strokeLinecap="round"
                          />
                        </svg>
                      </button>
                    </div>
                  </div>

                  {!isCollapsed && (
                    <div style={{ paddingInlineStart: '10px' }}>
                      {projectGroups.map((group) => {
                        const members = collabMembers.filter((mem) => mem.groupId === group.groupId);
                        const groupExpanded = expandedGroups[group.groupId] ?? false;
                        const anyWorking = members.some((mem) => {
                          const ag = projectAgents.find((a) => a.agentId === mem.agentId);
                          return ag?.lifecycleState === 'WORKING';
                        });
                        return (
                          <div key={group.groupId} className="fg-stack-sm" style={{ gap: '2px' }}>
                            <div className="fg-row" style={{ gap: '4px', flexWrap: 'nowrap' }}>
                              <button
                                type="button"
                                className="fg-team-summary"
                                onClick={() => onOpenCollab(members[0]?.agentId)}
                              >
                                <span
                                  className="fg-row"
                                  style={{ gap: '6px', minWidth: 0, flexWrap: 'nowrap' }}
                                >
                                  <span
                                    className="fg-dot"
                                    data-state={anyWorking ? 'WORKING' : 'WAITING'}
                                    aria-hidden="true"
                                  />
                                  <span className="fg-thread-title">{group.name}</span>
                                </span>
                                <span className="fg-thread-tag">
                                  {m.sidebar.teamBadge(members.length)}
                                </span>
                              </button>
                              <button
                                type="button"
                                className="fg-thread-mini-btn"
                                aria-label={groupExpanded ? m.common.collapse : m.common.expand}
                                aria-expanded={groupExpanded}
                                onClick={() =>
                                  setExpandedGroups((prev) => ({
                                    ...prev,
                                    [group.groupId]: !groupExpanded
                                  }))
                                }
                              >
                                {groupExpanded ? '▾' : '▸'}
                              </button>
                            </div>

                            {groupExpanded && (
                              <ul
                                className="fg-thread-list"
                                role="list"
                                style={{ paddingInlineStart: '8px' }}
                              >
                                {members.map((member) => {
                                  const agent = projectAgents.find(
                                    (a) => a.agentId === member.agentId
                                  );
                                  if (!agent) {
                                    return null;
                                  }
                                  const tag =
                                    group.leadAgentId === agent.agentId
                                      ? m.sidebar.leadRole
                                      : undefined;
                                  return renderThreadRow(agent, tag);
                                })}
                              </ul>
                            )}
                          </div>
                        );
                      })}

                      {ungroupedAgents.length > 0 && (
                        <ul className="fg-thread-list" role="list">
                          {ungroupedAgents.map((agent) => renderThreadRow(agent))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      </div>

      <div className="fg-sidebar-footer">
        <button
          type="button"
          className="fg-sidebar-nav-btn"
          title={`${m.sidebar.settings} (⌘,)`}
          onClick={onOpenSettings}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.35" />
            <path
              d="M8 1.8V3.1M8 12.9V14.2M14.2 8H12.9M3.1 8H1.8M12.38 3.62L11.46 4.54M4.54 11.46L3.62 12.38M12.38 12.38L11.46 11.46M4.54 4.54L3.62 3.62"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
          </svg>
          <span>{m.sidebar.settings}</span>
        </button>

        <div className="fg-engine-status" title={engineStatusText}>
          <span className="fg-dot" data-state={engineDotState} aria-hidden="true" />
          <span>{engineStatusText}</span>
        </div>
      </div>
    </nav>
  );
}
