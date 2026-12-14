import { useState, type KeyboardEvent } from 'react';
import type {
  AgentInstanceSummary,
  CollabGroup,
  CollabGroupMember,
  ProjectWorkspace
} from '@fugue/protocol';
import { formatLifecycleState, getMessages, type EffectiveLocale } from '../i18n';
import type { EventStreamStatus } from '../services/daemon-client';
import type { ActiveMainView } from '../state/workbench-store';

export interface SidebarProps {
  locale: EffectiveLocale;
  projects: ProjectWorkspace[];
  activeProjectId: string;
  agents: AgentInstanceSummary[];
  activeAgentId: string;
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  pendingApprovalAgentIds: ReadonlySet<string>;
  activeMainView: ActiveMainView;
  connectionMode: 'connecting' | 'live' | 'demo';
  streamStatus: EventStreamStatus;
  daemonPort?: number;
  onSelectProject: (projectId: string) => void;
  onSelectAgent: (agentId: string) => void;
  onNewChat: () => void;
  onOpenProject: () => void;
  onRenameAgent: (agentId: string, displayName: string) => Promise<void>;
  onDeleteAgent: (agentId: string) => Promise<void>;
  onOpenCollab: (agentId?: string) => void;
  onOpenKnowledge: () => void;
}

export function Sidebar({
  locale,
  projects,
  activeProjectId,
  agents,
  activeAgentId,
  collabGroups,
  collabMembers,
  pendingApprovalAgentIds,
  activeMainView,
  connectionMode,
  streamStatus,
  daemonPort,
  onSelectProject,
  onSelectAgent,
  onNewChat,
  onOpenProject,
  onRenameAgent,
  onDeleteAgent,
  onOpenCollab,
  onOpenKnowledge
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
    const isActive =
      agent.agentId === activeAgentId && activeMainView !== 'knowledge';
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
    <nav className="fg-sidebar" aria-label={m.sidebar.workspaces}>
      <div className="fg-sidebar-top">
        <button
          type="button"
          className="fg-btn fg-btn-sm fg-sidebar-new-btn"
          onClick={onNewChat}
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

        <button
          type="button"
          className="fg-icon-btn"
          aria-label={m.sidebar.openProject}
          title={m.sidebar.openProject}
          onClick={onOpenProject}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2 4.5C2 3.67 2.67 3 3.5 3H6.2L7.6 4.5H12.5C13.33 4.5 14 5.17 14 6V11.5C14 12.33 13.33 13 12.5 13H3.5C2.67 13 2 12.33 2 11.5V4.5Z"
              stroke="currentColor"
              strokeWidth="1.3"
            />
          </svg>
        </button>
      </div>

      <div className="fg-sidebar-scroll">
        {projects.length === 0 ? (
          <p className="fg-muted" style={{ paddingInline: '8px', lineHeight: 1.5 }}>
            {m.sidebar.noWorkspaces}
          </p>
        ) : (
          projects.map((project) => {
            const isActiveProject = project.projectId === activeProjectId;
            const isCollapsed = collapsedProjects[project.projectId] ?? !isActiveProject;
            const projectAgents = agents.filter((a) => a.projectId === project.projectId);
            const projectGroups = collabGroups.filter((g) => g.projectId === project.projectId);

            const memberByAgentId = new Map<string, CollabGroupMember>();
            for (const member of collabMembers) {
              if (projectGroups.some((g) => g.groupId === member.groupId)) {
                memberByAgentId.set(member.agentId, member);
              }
            }
            const standaloneAgents = projectAgents.filter((a) => !memberByAgentId.has(a.agentId));

            return (
              <section key={project.projectId} className="fg-ws-group">
                <button
                  type="button"
                  className="fg-ws-header"
                  data-active={isActiveProject ? 'true' : 'false'}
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
                  <span className="fg-ws-name">{project.name}</span>
                  <span aria-hidden="true">{isCollapsed ? '›' : '⌄'}</span>
                </button>

                {!isCollapsed && (
                  <>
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
                              {groupExpanded ? '⌄' : '›'}
                            </button>
                          </div>

                          {groupExpanded && (
                            <ul className="fg-thread-list" role="list" style={{ paddingInlineStart: '10px' }}>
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

                    {standaloneAgents.length === 0 && projectGroups.length === 0 ? (
                      <p className="fg-muted" style={{ paddingInline: '8px', fontSize: '12px' }}>
                        {m.sidebar.emptyChats}
                      </p>
                    ) : (
                      <ul className="fg-thread-list" role="list">
                        {standaloneAgents.map((agent) => renderThreadRow(agent))}
                      </ul>
                    )}
                  </>
                )}
              </section>
            );
          })
        )}
      </div>

      <div className="fg-sidebar-footer">
        <button
          type="button"
          className="fg-sidebar-nav-btn"
          aria-current={activeMainView === 'knowledge' ? 'page' : undefined}
          onClick={onOpenKnowledge}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3 3.5C3 2.95 3.45 2.5 4 2.5H12.5V13.5H4C3.45 13.5 3 13.05 3 12.5V3.5Z"
              stroke="currentColor"
              strokeWidth="1.3"
            />
            <path d="M5.5 2.5V13.5" stroke="currentColor" strokeWidth="1.2" />
          </svg>
          <span>{m.sidebar.knowledgeBase}</span>
        </button>

        <div
          className="fg-engine-status"
          title={daemonPort ? `127.0.0.1:${daemonPort}` : undefined}
        >
          <span className="fg-dot" data-state={engineDotState} aria-hidden="true" />
          <span>{engineStatusText}</span>
        </div>
      </div>
    </nav>
  );
}
