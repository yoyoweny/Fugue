import { useId, useState, type FormEvent } from 'react';
import { ChatText, PaperPlaneRight, UsersThree } from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import { SelectMenu } from './ui/SelectMenu';

export interface CollabTopologyViewProps {
  locale: EffectiveLocale;
  projectAgents: AgentInstanceSummary[];
  groups: CollabGroup[];
  activeGroupId?: string;
  members: CollabGroupMember[];
  tasks: BlackboardTask[];
  boardMessages: BoardMessage[];
  onSelectGroup?: (groupId: string) => void;
  onSelectAgent: (agentId: string) => void;
  onPostBoardMessage: (
    groupId: string,
    content: string,
    mentions: string[]
  ) => void | Promise<void>;
}

const INLINE_MENTION_RE = /(?:^|[\s(（【,，;；:：])@([A-Za-z0-9_.-]+)/g;

function extractAtMentions(text: string): string[] {
  const unique = new Set<string>();
  INLINE_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_MENTION_RE.exec(text)) !== null) {
    if (match[1]) {
      unique.add(match[1]);
    }
  }
  return Array.from(unique);
}

function formatMessageTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '';
  }
}

export function CollabTopologyView({
  locale,
  projectAgents,
  groups,
  activeGroupId,
  members,
  tasks,
  boardMessages,
  onSelectGroup,
  onSelectAgent,
  onPostBoardMessage
}: CollabTopologyViewProps) {
  const m = getMessages(locale);
  const [localGroupId, setLocalGroupId] = useState<string>('');
  const [boardDraft, setBoardDraft] = useState('');
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const boardInputId = useId();

  const resolvedGroupId = activeGroupId ?? localGroupId;
  const activeGroup =
    groups.find((g) => g.groupId === resolvedGroupId) ?? groups[0];

  const handleGroupChange = (nextGroupId: string) => {
    setPostError(null);
    if (onSelectGroup) {
      onSelectGroup(nextGroupId);
    } else {
      setLocalGroupId(nextGroupId);
    }
  };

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

  const handleBoardSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = boardDraft.trim();
    if (!activeGroup || !trimmed || posting) {
      return;
    }
    const mentions = extractAtMentions(trimmed);
    setPosting(true);
    setPostError(null);
    try {
      await onPostBoardMessage(activeGroup.groupId, trimmed, mentions);
      setBoardDraft('');
    } catch (err) {
      setPostError(err instanceof Error && err.message ? err.message : m.collab.postFailed);
    } finally {
      setPosting(false);
    }
  };

  if (!activeGroup) {
    return (
      <div className="flex flex-col gap-2 py-8">
        <h2 className="text-[16px] font-semibold text-[var(--ink-primary)]">
          {m.collab.noTeamTitle}
        </h2>
        <p className="max-w-[520px] text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
          {m.collab.noTeamBody}
        </p>
      </div>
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
    <div className="flex flex-col gap-7">
      {/* Group Overview & Member Switcher */}
      <section className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <UsersThree size={16} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                <h2 className="truncate text-[16px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                  {activeGroup.name}
                </h2>
              </div>
              {groups.length > 1 && (
                <SelectMenu
                  ariaLabel={m.collab.selectGroup}
                  value={activeGroup.groupId}
                  options={groups.map((grp) => ({
                    value: grp.groupId,
                    label: grp.name
                  }))}
                  onChange={handleGroupChange}
                  compact
                />
              )}
            </div>
            <p className="text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
              {activeGroup.sharedGoal}
            </p>
          </div>
          {activeGroup.leadAgentId && (
            <span className="shrink-0 rounded-md bg-[var(--surface-field)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--ink-secondary)]">
              {m.collab.leadLabel}: @{aliasByAgentId.get(activeGroup.leadAgentId) ?? activeGroup.leadAgentId}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {groupMembers.map((member) => {
            const agent = projectAgents.find((a) => a.agentId === member.agentId);
            return (
              <button
                key={member.agentId}
                type="button"
                title={member.roleDirective}
                onClick={() => onSelectAgent(member.agentId)}
                className="inline-flex items-center gap-2 rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
              >
                <span
                  className="fg-dot"
                  data-state={agent?.lifecycleState ?? 'WAITING'}
                  aria-hidden="true"
                />
                <span className="font-mono font-medium">@{member.memberAlias}</span>
                {member.focusScope && (
                  <span className="text-[var(--ink-muted)]">· {member.focusScope}</span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      <div className="h-px bg-[var(--edge-whisper)]" />

      {/* Flat Three-Column Tonal Kanban (zero 1px borders) */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {columns.map((col) => (
          <div key={col.key} className="flex flex-col gap-2.5 rounded-xl bg-[var(--surface-rail)] p-3.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                {col.label}
              </span>
              <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                {col.items.length}
              </span>
            </div>

            {col.items.length === 0 ? (
              <p className="px-1 py-2 text-[12px] text-[var(--ink-muted)]">
                {m.collab.noTasksInCol}
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {col.items.map((task) => {
                  const assigneeAlias = task.assigneeAgentId
                    ? aliasByAgentId.get(task.assigneeAgentId) ?? task.assigneeAgentId
                    : '—';
                  return (
                    <article
                      key={task.taskId}
                      className="flex flex-col gap-1.5 rounded-lg bg-[var(--surface-elevated)] px-3 py-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <strong className="text-[12.5px] font-semibold leading-snug text-[var(--ink-primary)]">
                          {task.title}
                        </strong>
                        <span className="shrink-0 rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                          @{assigneeAlias}
                        </span>
                      </div>
                      <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                        {task.briefContext}
                      </p>
                      {(task.status === 'blocked' || task.dependsOn.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          {task.status === 'blocked' && (
                            <span className="rounded-md bg-[var(--tone-amber-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tone-amber)]">
                              {m.collab.blockedTag}
                            </span>
                          )}
                          {task.dependsOn.map((dep) => (
                            <span
                              key={dep}
                              className="rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-muted)]"
                            >
                              {m.collab.dependsOn}: {dep}
                            </span>
                          ))}
                        </div>
                      )}
                      {task.deliverableSummary && (
                        <p className="text-[12px] text-[var(--ink-secondary)]">
                          {task.deliverableSummary}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </section>

      <div className="h-px bg-[var(--edge-whisper)]" />

      {/* Team Feed */}
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2">
            <ChatText size={15} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
            <h3 className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
              {m.collab.boardTitle}
            </h3>
          </div>
          <span className="text-[12px] text-[var(--ink-muted)]">{m.collab.boardHint}</span>
        </div>

        {groupBoard.length === 0 ? (
          <p className="py-2 text-[12.5px] text-[var(--ink-muted)]">{m.collab.emptyBoard}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {groupBoard.map((post) => {
              const authorLabel = post.authorAgentId
                ? `@${aliasByAgentId.get(post.authorAgentId) ?? post.authorAgentId}`
                : m.collab.humanLabel;
              const timeStr = formatMessageTime(post.createdAt);
              return (
                <article
                  key={post.msgSeq}
                  className="flex flex-col gap-1 rounded-lg bg-[var(--surface-rail)] px-3.5 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] font-semibold text-[var(--ink-primary)]">
                        {authorLabel}
                      </span>
                      {timeStr && (
                        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                          {timeStr}
                        </span>
                      )}
                    </div>
                    {post.mentions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        {post.mentions.map((target) => (
                          <span
                            key={target}
                            className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-ink)]"
                          >
                            @{target}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                    {post.content}
                  </p>
                </article>
              );
            })}
          </div>
        )}

        {postError && (
          <div
            role="alert"
            className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12.5px] text-[var(--tone-rose)]"
          >
            {postError}
          </div>
        )}

        <form onSubmit={(e) => void handleBoardSubmit(e)} className="flex items-center gap-2">
          <label htmlFor={boardInputId} className="sr-only">
            {m.collab.boardPlaceholder}
          </label>
          <input
            id={boardInputId}
            type="text"
            value={boardDraft}
            disabled={posting}
            onChange={(e) => {
              setBoardDraft(e.target.value);
              if (postError) setPostError(null);
            }}
            placeholder={m.collab.boardPlaceholder}
            className="flex-1 min-w-[200px] rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] disabled:opacity-55"
          />
          <button
            type="submit"
            disabled={posting || !boardDraft.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <PaperPlaneRight size={13} weight="fill" aria-hidden="true" />
            <span>{m.collab.post}</span>
          </button>
        </form>
      </section>
    </div>
  );
}
