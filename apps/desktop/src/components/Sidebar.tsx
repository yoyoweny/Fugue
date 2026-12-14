import type {
  AgentEngineType,
  AgentInstanceSummary,
  BlackboardTask,
  CollabGroup,
  CollabGroupMember,
  ProjectWorkspace
} from '@consumagent/protocol';

export interface SidebarProps {
  projects: ProjectWorkspace[];
  activeProjectId: string;
  agents: AgentInstanceSummary[];
  activeAgentId: string;
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  tasks: BlackboardTask[];
  pendingApprovalAgentIds: ReadonlySet<string>;
  onSelectProject: (projectId: string) => void;
  onSelectAgent: (agentId: string) => void;
  onOpenNewProject: () => void;
  onOpenNewAgent: () => void;
}

function formatEngineBadge(engineType: AgentEngineType): { label: string; className: string } {
  if (engineType === 'bridge:opencode') {
    return { label: 'OpenCode', className: 'pill pill-violet' };
  }
  if (engineType === 'bridge:codex') {
    return { label: 'Codex', className: 'pill pill-amber' };
  }
  return { label: 'Native', className: 'pill pill-cyan' };
}

export function Sidebar({
  projects,
  activeProjectId,
  agents,
  activeAgentId,
  collabGroups,
  collabMembers,
  tasks,
  pendingApprovalAgentIds,
  onSelectProject,
  onSelectAgent,
  onOpenNewProject,
  onOpenNewAgent
}: SidebarProps) {
  const projectAgents = agents.filter((a) => a.projectId === activeProjectId);
  const projectGroups = collabGroups.filter((g) => g.projectId === activeProjectId);

  const memberByAgentId = new Map<string, CollabGroupMember>();
  for (const m of collabMembers) {
    if (projectGroups.some((g) => g.groupId === m.groupId)) {
      memberByAgentId.set(m.agentId, m);
    }
  }

  const standaloneAgents = projectAgents.filter((a) => !memberByAgentId.has(a.agentId));

  return (
    <nav className="wb-sidebar" aria-label="Workspaces and agent topology">
      <section className="sidebar-section">
        <div className="sidebar-heading">
          <h2>
            <span>Project Workspaces</span>
          </h2>
          <div className="row-wrap" style={{ gap: '0.35rem' }}>
            <span className="mono">{projects.length}</span>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              onClick={onOpenNewProject}
              aria-label="Register new project workspace"
            >
              + Project
            </button>
          </div>
        </div>
        {projects.length === 0 ? (
          <p className="muted">
            No workspaces registered yet. Click <strong>+ Project</strong> to attach a local repo.
          </p>
        ) : (
          <ul className="project-list" role="list">
            {projects.map((project) => {
              const count = agents.filter((a) => a.projectId === project.projectId).length;
              const isCurrent = project.projectId === activeProjectId;
              return (
                <li key={project.projectId}>
                  <button
                    type="button"
                    className="project-btn"
                    aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => onSelectProject(project.projectId)}
                  >
                    <span className="project-title-row">
                      <span className="project-name">{project.name}</span>
                      <span className="pill mono">{count}</span>
                    </span>
                    <span className="project-path mono">{project.workspaceRoot}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="sidebar-section">
        <h2 className="sidebar-heading">
          <span>Ad-Hoc CollabGroups</span>
          <span className="mono">{projectGroups.length}</span>
        </h2>

        {projectGroups.length === 0 ? (
          <p className="muted">
            No active CollabGroups in this project. All agents run as isolated standalone peers.
          </p>
        ) : (
          projectGroups.map((group) => {
            const members = collabMembers.filter((m) => m.groupId === group.groupId);
            const groupTasks = tasks.filter((t) => t.groupId === group.groupId);
            const completedCount = groupTasks.filter((t) => t.status === 'completed').length;
            const inProgressCount = groupTasks.filter((t) => t.status === 'in_progress').length;

            return (
              <div key={group.groupId} className="collab-group-card">
                <div className="collab-group-header">
                  <span className="collab-group-title">{group.name}</span>
                  <div className="row-wrap">
                    <span className="pill pill-emerald mono">
                      DAG {completedCount}/{groupTasks.length}
                    </span>
                    {inProgressCount > 0 && (
                      <span className="pill pill-cyan mono">{inProgressCount} active</span>
                    )}
                    <span className="pill mono">{members.length} peers</span>
                  </div>
                </div>

                <ul className="agent-list" role="list">
                  {members.map((member) => {
                    const agent = projectAgents.find((a) => a.agentId === member.agentId);
                    if (!agent) {
                      return null;
                    }
                    const engine = formatEngineBadge(agent.engineType);
                    const isLead = group.leadAgentId === agent.agentId;
                    const needsApproval = pendingApprovalAgentIds.has(agent.agentId);

                    return (
                      <li key={agent.agentId}>
                        <button
                          type="button"
                          className="agent-btn"
                          aria-current={agent.agentId === activeAgentId ? 'true' : undefined}
                          onClick={() => onSelectAgent(agent.agentId)}
                        >
                          <span className="agent-title-row">
                            <span className="row-wrap" style={{ gap: '0.4rem', minWidth: 0 }}>
                              <span
                                className="status-dot"
                                data-state={agent.lifecycleState}
                                aria-hidden="true"
                              />
                              <span className="agent-name">{agent.displayName}</span>
                            </span>
                            <span className="pill mono">@{member.memberAlias}</span>
                          </span>
                          <span className="row-wrap" style={{ gap: '0.35rem' }}>
                            {isLead && <span className="pill pill-emerald">Lead</span>}
                            <span className={engine.className}>{engine.label}</span>
                            {needsApproval && (
                              <span className="pill pill-amber">Approval</span>
                            )}
                            <span className="agent-meta mono">{agent.modelId}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })
        )}
      </section>

      <section className="sidebar-section">
        <div className="sidebar-heading">
          <h2>Standalone Chats</h2>
          <div className="row-wrap" style={{ gap: '0.35rem' }}>
            <span className="pill mono">{standaloneAgents.length} · 0 noise</span>
            <button
              type="button"
              className="btn btn-xs"
              onClick={onOpenNewAgent}
              disabled={!activeProjectId}
              aria-label="Create new agent"
            >
              + Agent
            </button>
          </div>
        </div>

        <ul className="agent-list" role="list">
          {standaloneAgents.map((agent) => {
            const engine = formatEngineBadge(agent.engineType);
            return (
              <li key={agent.agentId}>
                <button
                  type="button"
                  className="agent-btn"
                  aria-current={agent.agentId === activeAgentId ? 'true' : undefined}
                  onClick={() => onSelectAgent(agent.agentId)}
                >
                  <span className="agent-title-row">
                    <span className="row-wrap" style={{ gap: '0.4rem', minWidth: 0 }}>
                      <span
                        className="status-dot"
                        data-state={agent.lifecycleState}
                        aria-hidden="true"
                      />
                      <span className="agent-name">{agent.displayName}</span>
                    </span>
                    <span className={engine.className}>{engine.label}</span>
                  </span>
                  <span className="agent-meta mono">
                    {agent.modelId} · {agent.lifecycleState}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </nav>
  );
}
