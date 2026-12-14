import { useId, useState, type FormEvent } from 'react';
import type {
  AgentInstanceSummary,
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';

export interface CollabTopologyViewProps {
  locale: EffectiveLocale;
  projectAgents: AgentInstanceSummary[];
  groups: CollabGroup[];
  members: CollabGroupMember[];
  tasks: BlackboardTask[];
  boardMessages: BoardMessage[];
  onSelectAgent: (agentId: string) => void;
  onPostBoardMessage: (groupId: string, content: string, mentions: string[]) => void;
}

function extractAtMentions(text: string): string[] {
  const matches = text.matchAll(/@([A-Za-z0-9._-]+)/g);
  const unique = new Set<string>();
  for (const match of matches) {
    if (match[1]) {
      unique.add(match[1]);
    }
  }
  return Array.from(unique);
}

export function CollabTopologyView({
  locale,
  projectAgents,
  groups,
  members,
  tasks,
  boardMessages,
  onSelectAgent,
  onPostBoardMessage
}: CollabTopologyViewProps) {
  const m = getMessages(locale);
  const [boardDraft, setBoardDraft] = useState('');
  const boardInputId = useId();

  const activeGroup = groups[0];
  const groupMembers = activeGroup
    ? members.filter((mem) => mem.groupId === activeGroup.groupId)
    : [];
  const groupTasks = activeGroup ? tasks.filter((t) => t.groupId === activeGroup.groupId) : [];
  const groupBoard = activeGroup
    ? [...boardMessages]
        .filter((msg) => msg.groupId === activeGroup.groupId)
        .sort((a, b) => a.msgSeq - b.msgSeq)
    : [];

  const aliasByAgentId = new Map<string, string>();
  for (const mem of groupMembers) {
    aliasByAgentId.set(mem.agentId, mem.memberAlias);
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

  if (!activeGroup) {
    return (
      <section className="fg-panel-card" style={{ padding: '24px' }}>
        <h2 style={{ fontSize: '16px', fontWeight: 600 }}>{m.collab.noTeamTitle}</h2>
        <p className="fg-secondary">{m.collab.noTeamBody}</p>
      </section>
    );
  }

  const todoTasks = groupTasks.filter((t) => t.status === 'pending' || t.status === 'ready');
  const doingTasks = groupTasks.filter((t) => t.status === 'in_progress' || t.status === 'blocked');
  const doneTasks = groupTasks.filter((t) => t.status === 'completed');

  const columns = [
    { key: 'todo', label: m.collab.colTodo, items: todoTasks },
    { key: 'doing', label: m.collab.colDoing, items: doingTasks },
    { key: 'done', label: m.collab.colDone, items: doneTasks }
  ];

  return (
    <div className="fg-stack-md" style={{ gap: '18px' }}>
      <section className="fg-panel-card" style={{ padding: '16px' }}>
        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
          <div className="fg-stack-sm" style={{ gap: '4px' }}>
            <h2 style={{ fontSize: '16px', fontWeight: 600 }}>{activeGroup.name}</h2>
            <p className="fg-secondary">{activeGroup.sharedGoal}</p>
          </div>
          {activeGroup.leadAgentId && (
            <span className="fg-subtle-tag mono">
              {m.collab.leadLabel}: @{aliasByAgentId.get(activeGroup.leadAgentId) ?? activeGroup.leadAgentId}
            </span>
          )}
        </div>

        <div className="fg-row" style={{ gap: '6px' }}>
          {groupMembers.map((member) => {
            const agent = projectAgents.find((a) => a.agentId === member.agentId);
            return (
              <button
                key={member.agentId}
                type="button"
                className="fg-btn fg-btn-sm"
                onClick={() => onSelectAgent(member.agentId)}
                title={member.roleDirective}
              >
                <span
                  className="fg-dot"
                  data-state={agent?.lifecycleState ?? 'WAITING'}
                  aria-hidden="true"
                />
                <span className="mono">@{member.memberAlias}</span>
                {member.focusScope && <span className="fg-muted">· {member.focusScope}</span>}
              </button>
            );
          })}
        </div>
      </section>

      <section className="fg-kanban-3">
        {columns.map((col) => (
          <div key={col.key} className="fg-kanban-col">
            <div className="fg-row" style={{ justifyContent: 'space-between' }}>
              <strong style={{ fontSize: '12.5px' }}>{col.label}</strong>
              <span className="fg-muted mono">{col.items.length}</span>
            </div>

            {col.items.length === 0 ? (
              <p className="fg-muted" style={{ fontSize: '12px' }}>
                {m.collab.noTasksInCol}
              </p>
            ) : (
              col.items.map((task) => {
                const assigneeAlias = task.assigneeAgentId
                  ? aliasByAgentId.get(task.assigneeAgentId) ?? task.assigneeAgentId
                  : '—';
                return (
                  <article key={task.taskId} className="fg-task-item">
                    <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                      <strong style={{ fontSize: '13px', fontWeight: 560 }}>{task.title}</strong>
                      <span className="fg-subtle-tag mono">@{assigneeAlias}</span>
                    </div>
                    <p className="fg-muted" style={{ fontSize: '12px' }}>
                      {task.briefContext}
                    </p>
                    <div className="fg-row" style={{ gap: '4px' }}>
                      {task.status === 'blocked' && (
                        <span className="fg-subtle-tag" data-tone="amber">
                          {m.collab.blockedTag}
                        </span>
                      )}
                      {task.dependsOn.map((dep) => (
                        <span key={dep} className="fg-subtle-tag mono">
                          {m.collab.dependsOn}: {dep}
                        </span>
                      ))}
                    </div>
                    {task.deliverableSummary && (
                      <p className="fg-secondary" style={{ fontSize: '12px' }}>
                        {task.deliverableSummary}
                      </p>
                    )}
                  </article>
                );
              })
            )}
          </div>
        ))}
      </section>

      <section className="fg-panel-card" style={{ padding: '16px' }}>
        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
          <strong style={{ fontSize: '13.5px' }}>{m.collab.boardTitle}</strong>
          <span className="fg-muted" style={{ fontSize: '12px' }}>
            {m.collab.boardHint}
          </span>
        </div>

        <div className="fg-stack-sm">
          {groupBoard.map((post) => {
            const authorLabel = post.authorAgentId
              ? `@${aliasByAgentId.get(post.authorAgentId) ?? post.authorAgentId}`
              : m.collab.humanLabel;
            return (
              <article key={post.msgSeq} className="fg-task-item">
                <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                  <span className="mono" style={{ fontSize: '12px', fontWeight: 580 }}>
                    {authorLabel}
                  </span>
                  <div className="fg-row" style={{ gap: '4px' }}>
                    {post.mentions.map((target) => (
                      <span key={target} className="fg-subtle-tag mono">
                        @{target}
                      </span>
                    ))}
                  </div>
                </div>
                <p className="fg-secondary">{post.content}</p>
              </article>
            );
          })}
        </div>

        <form className="fg-row" onSubmit={handleBoardSubmit}>
          <label htmlFor={boardInputId} className="visually-hidden">
            {m.collab.boardPlaceholder}
          </label>
          <input
            id={boardInputId}
            type="text"
            className="fg-input"
            style={{ flex: 1, minInlineSize: '220px' }}
            value={boardDraft}
            onChange={(e) => setBoardDraft(e.target.value)}
            placeholder={m.collab.boardPlaceholder}
          />
          <button type="submit" className="fg-btn fg-btn-primary" disabled={!boardDraft.trim()}>
            {m.collab.post}
          </button>
        </form>
      </section>
    </div>
  );
}
