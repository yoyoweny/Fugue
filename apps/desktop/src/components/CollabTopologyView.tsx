import { useId, useState, type FormEvent } from 'react';
import type {
  AgentInstanceSummary,
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember,
  TaskStatus
} from '@consumagent/protocol';

export interface CollabTopologyViewProps {
  projectAgents: AgentInstanceSummary[];
  groups: CollabGroup[];
  members: CollabGroupMember[];
  tasks: BlackboardTask[];
  boardMessages: BoardMessage[];
  onSelectAgent: (agentId: string) => void;
  onPostBoardMessage: (groupId: string, content: string, mentions: string[]) => void;
}

const TASK_COLUMNS: ReadonlyArray<{ status: TaskStatus; label: string; pillClass: string }> = [
  { status: 'pending', label: 'Pending', pillClass: 'pill' },
  { status: 'ready', label: 'Ready', pillClass: 'pill pill-cyan' },
  { status: 'in_progress', label: 'In Progress', pillClass: 'pill pill-violet' },
  { status: 'blocked', label: 'Blocked', pillClass: 'pill pill-amber' },
  { status: 'completed', label: 'Completed', pillClass: 'pill pill-emerald' }
];

function extractAtMentions(text: string): string[] {
  const matches = text.matchAll(/@([A-Za-z0-9._-]+)/g);
  const unique = new Set<string>();
  for (const m of matches) {
    if (m[1]) {
      unique.add(m[1]);
    }
  }
  return Array.from(unique);
}

export function CollabTopologyView({
  projectAgents,
  groups,
  members,
  tasks,
  boardMessages,
  onSelectAgent,
  onPostBoardMessage
}: CollabTopologyViewProps) {
  const [boardDraft, setBoardDraft] = useState('');
  const boardInputId = useId();

  const activeGroup = groups[0];
  const groupMembers = activeGroup
    ? members.filter((m) => m.groupId === activeGroup.groupId)
    : [];
  const groupedAgentIds = new Set(groupMembers.map((m) => m.agentId));
  const standaloneAgents = projectAgents.filter((a) => !groupedAgentIds.has(a.agentId));

  const groupTasks = activeGroup ? tasks.filter((t) => t.groupId === activeGroup.groupId) : [];
  const groupBoard = activeGroup
    ? [...boardMessages]
        .filter((m) => m.groupId === activeGroup.groupId)
        .sort((a, b) => a.msgSeq - b.msgSeq)
    : [];

  const aliasByAgentId = new Map<string, string>();
  for (const m of groupMembers) {
    aliasByAgentId.set(m.agentId, m.memberAlias);
  }

  const handleBoardSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!activeGroup || !boardDraft.trim()) {
      return;
    }
    const mentions = extractAtMentions(boardDraft);
    onPostBoardMessage(activeGroup.groupId, boardDraft, mentions);
    setBoardDraft('');
  };

  return (
    <div className="stack-md">
      {!activeGroup ? (
        <section className="card">
          <h2 className="section-title">No Active Ad-Hoc CollabGroup</h2>
          <p className="secondary">
            ConsumAgent follows &ldquo;Standalone by Default, Ad-Hoc Team Formation by Natural-Language
            Intent&rdquo;. All {projectAgents.length} agents in this project are currently running as
            isolated conversational peers with zero group roster overhead.
          </p>
        </section>
      ) : (
        <>
          <section className="card">
            <div className="card-header">
              <div className="stack-sm" style={{ gap: '4px' }}>
                <div className="row-wrap">
                  <h2 className="section-title">{activeGroup.name}</h2>
                  <span className="pill pill-emerald">{activeGroup.status}</span>
                  <span className="pill mono">{groupMembers.length} grouped peers</span>
                </div>
                <p className="secondary">{activeGroup.sharedGoal}</p>
              </div>
              <span className="pill pill-cyan mono">
                Lead: @{activeGroup.leadAgentId ? aliasByAgentId.get(activeGroup.leadAgentId) ?? activeGroup.leadAgentId : 'peer-only'}
              </span>
            </div>

            <div className="row-wrap">
              {groupMembers.map((member) => {
                const agent = projectAgents.find((a) => a.agentId === member.agentId);
                return (
                  <button
                    key={member.agentId}
                    type="button"
                    className="btn"
                    onClick={() => onSelectAgent(member.agentId)}
                  >
                    <span
                      className="status-dot"
                      data-state={agent?.lifecycleState ?? 'WAITING'}
                      aria-hidden="true"
                    />
                    <span className="mono">@{member.memberAlias}</span>
                    {member.focusScope && <span className="muted">({member.focusScope})</span>}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="stack-sm">
            <h2 className="subsection-title">Group-Scoped Task Dependency DAG ({groupTasks.length})</h2>
            <div className="dag-grid">
              {TASK_COLUMNS.map((col) => {
                const colTasks = groupTasks.filter((t) => t.status === col.status);
                return (
                  <div key={col.status} className="dag-column">
                    <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                      <span className={col.pillClass}>{col.label}</span>
                      <span className="muted mono">{colTasks.length}</span>
                    </div>

                    {colTasks.length === 0 ? (
                      <p className="muted">No tasks</p>
                    ) : (
                      colTasks.map((task) => {
                        const assigneeAlias = task.assigneeAgentId
                          ? aliasByAgentId.get(task.assigneeAgentId) ?? task.assigneeAgentId
                          : 'unassigned';
                        return (
                          <article key={task.taskId} className="task-card">
                            <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                              <strong style={{ fontSize: '0.84rem' }}>{task.title}</strong>
                              <span className="pill mono">@{assigneeAlias}</span>
                            </div>
                            <p className="muted">{task.briefContext}</p>
                            {task.dependsOn.length > 0 && (
                              <div className="row-wrap">
                                <span className="muted">Depends on:</span>
                                {task.dependsOn.map((depId) => (
                                  <span key={depId} className="pill mono">
                                    {depId}
                                  </span>
                                ))}
                              </div>
                            )}
                            {task.contractRefs.length > 0 && (
                              <div className="row-wrap">
                                {task.contractRefs.map((ref) => (
                                  <span key={ref} className="pill pill-violet mono">
                                    {ref}
                                  </span>
                                ))}
                              </div>
                            )}
                            {task.deliverableSummary && (
                              <p className="secondary" style={{ fontSize: '0.78rem' }}>
                                {task.deliverableSummary}
                              </p>
                            )}
                          </article>
                        );
                      })
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="card">
            <div className="card-header">
              <h2 className="subsection-title">
                Live Group Board &amp; Targeted @mention Wakeup Stream ({groupBoard.length})
              </h2>
              <span className="muted">
                Only explicitly @mentioned members wake from zero-cost WAITING state.
              </span>
            </div>

            <div className="board-stream">
              {groupBoard.map((post) => {
                const authorLabel = post.authorAgentId
                  ? `@${aliasByAgentId.get(post.authorAgentId) ?? post.authorAgentId}`
                  : 'Human Coordinator';
                return (
                  <article key={post.msgSeq} className="board-post">
                    <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                      <span className="row-wrap">
                        <span className="pill pill-cyan mono">#{post.msgSeq}</span>
                        <strong className="mono" style={{ fontSize: '0.82rem' }}>
                          {authorLabel}
                        </strong>
                        {post.relatedTaskId && (
                          <span className="pill mono">{post.relatedTaskId}</span>
                        )}
                      </span>
                      <span className="row-wrap">
                        {post.mentions.map((target) => (
                          <span key={target} className="pill pill-amber mono">
                            @{target}
                          </span>
                        ))}
                      </span>
                    </div>
                    <p className="secondary">{post.content}</p>
                  </article>
                );
              })}
            </div>

            <form className="row-wrap" onSubmit={handleBoardSubmit}>
              <label htmlFor={boardInputId} className="visually-hidden">
                Post message to group board with @mentions
              </label>
              <input
                id={boardInputId}
                type="text"
                className="text-input"
                style={{ flex: 1, minInlineSize: '240px' }}
                value={boardDraft}
                onChange={(e) => setBoardDraft(e.target.value)}
                placeholder="Post to squad board (e.g., @lead @be-pay ready to merge idempotency guard)..."
              />
              <button type="submit" className="btn btn-primary" disabled={!boardDraft.trim()}>
                Post to Board
              </button>
            </form>
          </section>
        </>
      )}

      <section className="card">
        <div className="card-header">
          <div className="stack-sm" style={{ gap: '4px' }}>
            <h2 className="subsection-title">Standalone Agent Zero-Noise Isolation</h2>
            <p className="secondary">
              Ungrouped peers in this project receive zero CollabGroup roster tokens, zero board
              messages, and zero background stall watchdog pulses.
            </p>
          </div>
          <span className="pill pill-emerald mono">
            {standaloneAgents.length} ungrouped · 0 token overhead
          </span>
        </div>

        <div className="row-wrap">
          {standaloneAgents.map((agent) => (
            <button
              key={agent.agentId}
              type="button"
              className="btn"
              onClick={() => onSelectAgent(agent.agentId)}
            >
              <span className="status-dot" data-state={agent.lifecycleState} aria-hidden="true" />
              <span>{agent.displayName}</span>
              <span className="muted mono">{agent.engineType}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
