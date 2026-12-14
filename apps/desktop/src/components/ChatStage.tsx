import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { AgentInstanceSummary, CollabGroupMember } from '@consumagent/protocol';
import type {
  ChatTurnMessage,
  MultiAgentDiffCard,
  PendingToolApproval
} from '../state/demo-data';
import { parseCitations } from '../state/inspector-metrics';

export interface ChatStageProps {
  hasProject?: boolean;
  activeAgent?: AgentInstanceSummary;
  activeMembership?: CollabGroupMember;
  messages: ChatTurnMessage[];
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
  onSendPrompt: (prompt: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onResolveApproval: (callId: string, approved: boolean, feedback?: string) => void;
  onSelectAgent: (agentId: string) => void;
  onOpenNewProject: () => void;
  onOpenNewAgent: () => void;
  onOpenSettings: () => void;
}

function renderCitedText(
  text: string,
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void
) {
  const segments = parseCitations(text);
  return segments.map((seg, idx) => {
    if (seg.type === 'text') {
      return <span key={idx}>{seg.text}</span>;
    }
    return (
      <button
        key={`${seg.raw}-${idx}`}
        type="button"
        className="cite-pill"
        onClick={() => onOpenCitation(seg.docId, seg.startLine, seg.endLine)}
        aria-label={`Inspect citation ${seg.label}`}
      >
        <span aria-hidden="true">§</span>
        <span>{seg.label}</span>
      </button>
    );
  });
}

function renderUnifiedDiff(diffText: string) {
  return diffText.split('\n').map((line, idx) => {
    let className = '';
    if (line.startsWith('+') && !line.startsWith('+++')) {
      className = 'diff-line-add';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      className = 'diff-line-del';
    } else if (line.startsWith('@@')) {
      className = 'diff-line-hunk';
    }
    return (
      <span key={idx} className={className}>
        {line}
        {'\n'}
      </span>
    );
  });
}

export function ChatStage({
  hasProject = true,
  activeAgent,
  activeMembership,
  messages,
  diffs,
  approvals,
  onSendPrompt,
  onOpenCitation,
  onResolveApproval,
  onSelectAgent,
  onOpenNewProject,
  onOpenNewAgent,
  onOpenSettings
}: ChatStageProps) {
  const [draft, setDraft] = useState('');
  const [feedbackByCallId, setFeedbackByCallId] = useState<Record<string, string>>({});
  const composerId = useId();

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) {
      return;
    }
    onSendPrompt(trimmed);
    setDraft('');
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      const trimmed = draft.trim();
      if (trimmed) {
        onSendPrompt(trimmed);
        setDraft('');
      }
    }
  };

  return (
    <div className="chat-layout">
      {!activeAgent && (
        <section className="card">
          <div className="stack-sm">
            <h2 className="section-title">Welcome to ConsumAgent Workbench</h2>
            <p className="secondary">
              Attach a local Git repository, configure a native API key or verify your ChatGPT.app
              Codex subscription bridge (<code className="mono">gpt-6.3-astra</code> with automatic
              native fallback), and create your first agent to start coding.
            </p>
            <div className="row-wrap">
              <button type="button" className="btn btn-primary" onClick={onOpenNewProject}>
                + Register Local Project
              </button>
              <button
                type="button"
                className="btn"
                onClick={onOpenNewAgent}
                disabled={!hasProject}
              >
                + Create First Agent
              </button>
              <button type="button" className="btn" onClick={onOpenSettings}>
                Settings: API Keys &amp; Bridges
              </button>
            </div>
          </div>
        </section>
      )}

      {activeAgent && (
        <section className="card">
          <div className="card-header">
            <div className="stack-sm" style={{ gap: '4px' }}>
              <h2 className="section-title">{activeAgent.displayName}</h2>
              <p className="muted">
                {activeMembership
                  ? `Member @${activeMembership.memberAlias} · ${activeMembership.roleDirective}`
                  : 'Ungrouped standalone conversational peer — zero squad board noise injected into Tier-0 context.'}
              </p>
            </div>
            <div className="row-wrap">
              <span className="pill pill-cyan mono">{activeAgent.modelId}</span>
              <span className="pill mono">{activeAgent.engineType}</span>
              <span className="pill">
                <span
                  className="status-dot"
                  data-state={activeAgent.lifecycleState}
                  aria-hidden="true"
                />
                <span>{activeAgent.lifecycleState}</span>
              </span>
              {activeAgent.worktreeBranch && (
                <span className="pill pill-violet mono">{activeAgent.worktreeBranch}</span>
              )}
            </div>
          </div>
        </section>
      )}

      {pendingApprovals.length > 0 && (
        <section className="stack-sm">
          <h2 className="subsection-title">Pending Human Tool Approvals ({pendingApprovals.length})</h2>
          {pendingApprovals.map((approval) => {
            const feedbackId = `feedback-${approval.callId}`;
            const feedbackValue = feedbackByCallId[approval.callId] ?? '';
            return (
              <article key={approval.callId} className="card approval-card">
                <div className="card-header">
                  <div className="stack-sm" style={{ gap: '4px' }}>
                    <div className="row-wrap">
                      <span className="pill pill-amber">ask_user Gate</span>
                      <span className="mono">{approval.toolName}</span>
                      <span className="muted mono">callId: {approval.callId}</span>
                    </div>
                    <p className="secondary">
                      Agent <span className="mono">{approval.agentId}</span> requested sandboxed tool
                      execution.
                    </p>
                  </div>
                  {approval.agentId !== activeAgent?.agentId && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => onSelectAgent(approval.agentId)}
                    >
                      Switch to Agent
                    </button>
                  )}
                </div>

                <pre className="json-pre mono">{JSON.stringify(approval.args, null, 2)}</pre>

                <div className="field-group">
                  <label htmlFor={feedbackId}>Optional steering feedback (sent if rejected)</label>
                  <input
                    id={feedbackId}
                    type="text"
                    className="text-input"
                    value={feedbackValue}
                    onChange={(e) =>
                      setFeedbackByCallId((prev) => ({
                        ...prev,
                        [approval.callId]: e.target.value
                      }))
                    }
                    placeholder="e.g., Run unit tests with --reporter=verbose only on promoCalculator.test.ts"
                  />
                </div>

                <div className="approval-actions">
                  <button
                    type="button"
                    className="btn btn-emerald"
                    onClick={() => onResolveApproval(approval.callId, true)}
                  >
                    Approve Tool Call
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => onResolveApproval(approval.callId, false, feedbackValue)}
                  >
                    Reject with Steering Feedback
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      <section className="stack-sm">
        <h2 className="subsection-title">Conversation Stream</h2>
        <div className="message-list">
          {messages.length === 0 ? (
            <div className="card">
              <p className="secondary">
                No turns recorded for this agent yet. Send a prompt below to start streaming via the
                60fps rAF batch buffer.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              if (msg.kind === 'bridge_fallback' || msg.fallbackNotice) {
                const notice = msg.fallbackNotice;
                return (
                  <article
                    key={msg.id}
                    className="msg-bubble msg-fallback-notice"
                    data-role="system"
                    data-kind="bridge_fallback"
                  >
                    <div className="msg-header">
                      <span className="row-wrap">
                        <span className="pill pill-amber">Bridge Fallback</span>
                        {notice && (
                          <>
                            <span className="mono" style={{ color: 'var(--text-primary)' }}>
                              {notice.fromEngine} → {notice.toModelId}
                            </span>
                            <span className="pill mono">{notice.reason}</span>
                          </>
                        )}
                      </span>
                      <span className="mono">
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                    </div>
                    <p className="secondary">{notice ? notice.detail : msg.text}</p>
                  </article>
                );
              }

              return (
                <article key={msg.id} className="msg-bubble" data-role={msg.role}>
                  <div className="msg-header">
                    <span className="row-wrap">
                      <strong>{msg.role === 'user' ? 'User' : activeAgent?.displayName ?? 'Agent'}</strong>
                      <span className="mono">Turn #{msg.turn}</span>
                      {msg.streaming && <span className="pill pill-emerald">Streaming 60fps</span>}
                    </span>
                    <span className="mono">
                      {new Date(msg.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </span>
                  </div>

                  {msg.thinking && (
                    <details className="thinking-disclosure">
                      <summary>Reasoning &amp; Context Trace ({msg.thinking.length} chars)</summary>
                      <p className="mono">{msg.thinking}</p>
                    </details>
                  )}

                  <div className="msg-body">
                    {msg.role === 'assistant'
                      ? renderCitedText(msg.text, onOpenCitation)
                      : msg.text}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>

      <section className="card">
        <form className="composer-form" onSubmit={handleSubmit}>
          <label htmlFor={composerId} className="subsection-title">
            Send Directive to {activeAgent?.displayName ?? 'Active Agent'}
          </label>
          <textarea
            id={composerId}
            className="composer-textarea"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Describe a task, coordinate peers by natural language, or ask a question (Ctrl/Cmd+Enter to send)..."
          />
          <div className="composer-footer">
            <span className="muted">
              Inline <code className="mono">[[cite:docId#Lstart-Lend]]</code> badges open provenance &amp;
              version lineage.
            </span>
            <button type="submit" className="btn btn-primary" disabled={!draft.trim() || !activeAgent}>
              Send Turn
            </button>
          </div>
        </form>
      </section>

      {diffs.length > 0 && (
        <section className="stack-sm">
          <h2 className="subsection-title">Unified Multi-Agent Diff Review ({diffs.length})</h2>
          {diffs.map((diff) => (
            <article key={diff.id} className="card">
              <div className="card-header">
                <div className="stack-sm" style={{ gap: '4px' }}>
                  <div className="row-wrap">
                    <span className="mono" style={{ fontWeight: 620 }}>
                      {diff.filePath}
                    </span>
                    <span className="pill pill-cyan">{diff.agentLabel}</span>
                    {diff.branchName && (
                      <span className="pill pill-violet mono">{diff.branchName}</span>
                    )}
                  </div>
                  <p className="secondary">{diff.summary}</p>
                </div>
                <div className="row-wrap mono">
                  <span className="pill pill-emerald">+{diff.additions}</span>
                  <span className="pill pill-rose">-{diff.deletions}</span>
                </div>
              </div>

              <pre className="diff-pre mono">{renderUnifiedDiff(diff.diffPreview)}</pre>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
