import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent
} from 'react';
import type {
  AgentEngineType,
  AgentInstanceSummary,
  BridgeStatusSummary,
  ModelProfile,
  ProviderModelConfigItem,
  ReasoningEffortLevel,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import { formatEffortLabel, formatEngineLabel, getMessages, type EffectiveLocale } from '../i18n';
import type {
  ChatTurnMessage,
  MultiAgentDiffCard,
  PendingToolApproval
} from '../state/demo-data';
import type { SweetSpotGaugeMetrics } from '../state/inspector-metrics';
import {
  GENERAL_PROJECT_ID,
  type SendShortcutPreference,
  type UpdateAgentConfigPatch
} from '../state/workbench-store';
import { MarkdownContent } from './MarkdownContent';

export interface ChatStageProps {
  locale: EffectiveLocale;
  activeAgent?: AgentInstanceSummary;
  projectAgents: AgentInstanceSummary[];
  enabledModels: ProviderModelConfigItem[];
  enabledBridges: BridgeStatusSummary[];
  models: ModelProfile[];
  sendShortcut: SendShortcutPreference;
  reasoningEffort: ReasoningEffortLevel;
  latestGauge?: SweetSpotGaugeMetrics;
  messages: ChatTurnMessage[];
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
  onSendPrompt: (prompt: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onResolveApproval: (callId: string, approved: boolean, feedback?: string) => void;
  onSelectAgent: (agentId: string) => void;
  onOpenSettings: () => void;
  onOpenInspector: () => void;
  onNewStandaloneChat: () => void;
  onUpdateAgentConfig: (agentId: string, patch: UpdateAgentConfigPatch) => Promise<void>;
}

const EFFORT_LEVELS: readonly ReasoningEffortLevel[] = ['auto', 'low', 'medium', 'high', 'max'];

function summarizeToolIntent(
  toolName: string,
  args: Record<string, unknown>,
  locale: EffectiveLocale
): { headline: string; preview?: string } {
  const command = typeof args.command === 'string' ? args.command : undefined;
  const path =
    typeof args.path === 'string'
      ? args.path
      : typeof args.filePath === 'string'
        ? args.filePath
        : undefined;

  if (locale === 'zh-CN') {
    if (command) {
      return { headline: '运行终端命令', preview: command };
    }
    if (path && (toolName.includes('edit') || toolName.includes('write'))) {
      return { headline: `修改文件 ${path}` };
    }
    if (path) {
      return { headline: `${toolName} · ${path}` };
    }
    return { headline: `执行操作 ${toolName}` };
  }

  if (command) {
    return { headline: 'Run terminal command', preview: command };
  }
  if (path && (toolName.includes('edit') || toolName.includes('write'))) {
    return { headline: `Modify file ${path}` };
  }
  if (path) {
    return { headline: `${toolName} · ${path}` };
  }
  return { headline: `Run ${toolName}` };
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

function buildEngineModelKey(engineType: AgentEngineType, modelId: string): string {
  return `${engineType}::${modelId}`;
}

export function ChatStage({
  locale,
  activeAgent,
  projectAgents,
  enabledModels,
  enabledBridges,
  models,
  sendShortcut,
  reasoningEffort,
  latestGauge,
  messages,
  diffs,
  approvals,
  onSendPrompt,
  onOpenCitation,
  onResolveApproval,
  onSelectAgent,
  onOpenSettings,
  onOpenInspector,
  onNewStandaloneChat,
  onUpdateAgentConfig
}: ChatStageProps) {
  const m = getMessages(locale);
  const [draft, setDraft] = useState('');
  const [feedbackByCallId, setFeedbackByCallId] = useState<Record<string, string>>({});
  const isComposingRef = useRef(false);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerId = useId();

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');

  useEffect(() => {
    if (messages.length > 0) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeAgent?.agentId, messages.length]);

  const hasAnyActiveModel = enabledModels.length > 0 || enabledBridges.length > 0;
  const activeModelProfile = models.find((model) => model.id === activeAgent?.modelId);
  const showEffortSelector =
    Boolean(activeAgent) &&
    (activeAgent?.engineType === 'bridge:codex' ||
      Boolean(activeModelProfile?.capabilities.thinking));

  const isInProject =
    Boolean(activeAgent) && activeAgent?.projectId !== GENERAL_PROJECT_ID;

  const showSlashMenu = draft.startsWith('/') && !draft.includes(' ') && !draft.includes('\n');

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      return;
    }
    if (trimmed === '/new') {
      setDraft('');
      onNewStandaloneChat();
      return;
    }
    if (!hasAnyActiveModel) {
      onOpenSettings();
      return;
    }
    onSendPrompt(trimmed);
    setDraft('');
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submitDraft();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (isComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }

    if (event.key !== 'Enter') {
      return;
    }

    if (sendShortcut === 'enter') {
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        submitDraft();
      }
    } else if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
      event.preventDefault();
      submitDraft();
    }
  };

  const handleModelSelectionChange = (encoded: string) => {
    if (!activeAgent) {
      return;
    }
    const sep = encoded.indexOf('::');
    if (sep < 0) {
      return;
    }
    const engineType = encoded.slice(0, sep) as AgentEngineType;
    const modelId = encoded.slice(sep + 2);
    void onUpdateAgentConfig(activeAgent.agentId, { engineType, modelId });
  };

  const currentSelectorValue = activeAgent
    ? buildEngineModelKey(activeAgent.engineType, activeAgent.modelId)
    : enabledBridges[0]
      ? buildEngineModelKey(
          enabledBridges[0].engineType,
          enabledBridges[0].model ?? enabledModels[0]?.modelId ?? 'gpt-4.1'
        )
      : enabledModels[0]
        ? buildEngineModelKey('native', enabledModels[0].modelId)
        : '';

  const currentSelectionIncluded =
    !activeAgent ||
    (activeAgent.engineType === 'native' &&
      enabledModels.some((item) => item.modelId === activeAgent.modelId)) ||
    (activeAgent.engineType !== 'native' &&
      enabledBridges.some((b) => b.engineType === activeAgent.engineType));

  const fillPct = latestGauge ? Math.round(latestGauge.fillPercent) : 0;
  const ringRadius = 5.5;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - Math.min(100, fillPct) / 100);

  return (
    <>
      <div className="fg-stage-scroll">
        <div className="fg-column">
          {messages.length > 0 && (
            <div className="fg-messages">
              {messages.map((msg) => {
                if (msg.kind === 'bridge_fallback' || msg.fallbackNotice) {
                  const notice = msg.fallbackNotice;
                  return (
                    <div key={msg.id} className="fg-fallback-divider" role="status">
                      <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
                      <span>
                        {notice
                          ? m.chat.fallbackBanner(
                              formatEngineLabel(notice.fromEngine, locale),
                              notice.toModelId,
                              notice.detail
                            )
                          : msg.text}
                      </span>
                    </div>
                  );
                }

                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="fg-msg-user-wrap">
                      <article className="fg-msg-user">{msg.text}</article>
                    </div>
                  );
                }

                return (
                  <article key={msg.id} className="fg-msg-assistant">
                    <div className="fg-msg-meta">
                      <span className="fg-msg-author">
                        {activeAgent?.displayName ?? 'Fugue'}
                      </span>
                      <span>
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                      {msg.streaming && (
                        <span className="fg-streaming-tag">
                          <span className="fg-dot" data-state="WORKING" aria-hidden="true" />
                          <span>{m.chat.streaming}</span>
                        </span>
                      )}
                    </div>

                    {msg.thinking && (
                      <details className="fg-thinking">
                        <summary>{m.chat.thinkingSummary(msg.thinking.length)}</summary>
                        <pre className="mono">{msg.thinking}</pre>
                      </details>
                    )}

                    <MarkdownContent
                      text={msg.text}
                      onOpenCitation={onOpenCitation}
                      copyLabel={m.common.copy}
                      copiedLabel={m.common.copied}
                    />
                  </article>
                );
              })}
            </div>
          )}

          {pendingApprovals.length > 0 && (
            <section className="fg-inline-stack" aria-label={m.approval.title}>
              {pendingApprovals.map((approval) => {
                const feedbackId = `approval-feedback-${approval.callId}`;
                const feedbackValue = feedbackByCallId[approval.callId] ?? '';
                const requester =
                  projectAgents.find((a) => a.agentId === approval.agentId)?.displayName ??
                  approval.agentId;
                const intent = summarizeToolIntent(approval.toolName, approval.args, locale);

                return (
                  <article key={approval.callId} className="fg-approval-card">
                    <div className="fg-approval-head">
                      <div className="fg-approval-title">
                        <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
                        <span>{m.approval.requestedBy(requester)}</span>
                        <span>{intent.headline}</span>
                      </div>

                      {approval.agentId !== activeAgent?.agentId && (
                        <button
                          type="button"
                          className="fg-btn fg-btn-sm"
                          onClick={() => onSelectAgent(approval.agentId)}
                        >
                          {m.approval.switchToAgent}
                        </button>
                      )}
                    </div>

                    {intent.preview && (
                      <pre className="fg-approval-command mono">{intent.preview}</pre>
                    )}

                    <details className="fg-thinking">
                      <summary>{m.approval.viewArgs}</summary>
                      <pre className="mono">{JSON.stringify(approval.args, null, 2)}</pre>
                    </details>

                    <input
                      id={feedbackId}
                      type="text"
                      className="fg-input"
                      aria-label={m.approval.feedbackPlaceholder}
                      placeholder={m.approval.feedbackPlaceholder}
                      value={feedbackValue}
                      onChange={(e) =>
                        setFeedbackByCallId((prev) => ({
                          ...prev,
                          [approval.callId]: e.target.value
                        }))
                      }
                    />

                    <div className="fg-row">
                      <button
                        type="button"
                        className="fg-btn fg-btn-sm fg-btn-primary"
                        onClick={() => onResolveApproval(approval.callId, true)}
                      >
                        {m.approval.approve}
                      </button>
                      <button
                        type="button"
                        className="fg-btn fg-btn-sm"
                        onClick={() => onResolveApproval(approval.callId, false, feedbackValue)}
                      >
                        {m.approval.reject}
                      </button>
                    </div>
                  </article>
                );
              })}
            </section>
          )}

          {diffs.length > 0 && (
            <section className="fg-inline-stack" aria-label={m.chat.changesTitle(diffs.length)}>
              <span className="fg-muted">{m.chat.changesTitle(diffs.length)}</span>
              {diffs.map((diff) => (
                <details key={diff.id} className="fg-diff-card">
                  <summary className="fg-diff-summary">
                    <span className="fg-row" style={{ gap: '8px', minWidth: 0 }}>
                      <span className="mono" style={{ fontSize: '12.5px', fontWeight: 560 }}>
                        {diff.filePath}
                      </span>
                      <span className="fg-muted" style={{ fontSize: '12px' }}>
                        {diff.agentLabel}
                      </span>
                      {diff.branchName && (
                        <span className="fg-subtle-tag mono">{diff.branchName}</span>
                      )}
                    </span>
                    <span className="fg-diff-stats mono">
                      <span className="fg-stat-add">+{diff.additions}</span>
                      <span className="fg-stat-del">-{diff.deletions}</span>
                    </span>
                  </summary>
                  <div className="fg-diff-body mono">
                    {diff.summary && (
                      <p
                        className="fg-muted"
                        style={{ marginBottom: '8px', fontFamily: 'var(--font-sans)' }}
                      >
                        {diff.summary}
                      </p>
                    )}
                    <pre>{renderUnifiedDiff(diff.diffPreview)}</pre>
                  </div>
                </details>
              ))}
            </section>
          )}

          <div ref={scrollEndRef} />
        </div>
      </div>

      {/* Pinned Floating Bottom Composer */}
      <div className="fg-composer-dock">
        <form className="fg-composer-card" onSubmit={handleSubmit}>
          {showSlashMenu && (
            <div className="fg-slash-menu" role="listbox" aria-label="Quick commands">
              <button
                type="button"
                className="fg-slash-item"
                onClick={() => {
                  setDraft(
                    locale === 'zh-CN'
                      ? '请拉上项目内的伙伴组成协作组，分工完成：'
                      : 'Team up with peers in this workspace to: '
                  );
                  composerRef.current?.focus();
                }}
              >
                {m.composer.slashTeamHint}
              </button>
              <button
                type="button"
                className="fg-slash-item"
                onClick={() => {
                  setDraft('');
                  onNewStandaloneChat();
                }}
              >
                {m.composer.slashNewHint}
              </button>
            </div>
          )}

          <label htmlFor={composerId} className="visually-hidden">
            {m.composer.placeholderEnter}
          </label>
          <textarea
            ref={composerRef}
            id={composerId}
            className="fg-composer-textarea"
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              sendShortcut === 'enter'
                ? m.composer.placeholderEnter
                : m.composer.placeholderModEnter
            }
          />

          <div className="fg-composer-bar">
            <div className="fg-composer-controls">
              {hasAnyActiveModel ? (
                <>
                  <select
                    className="fg-compact-select"
                    aria-label={m.composer.modelAndEffort}
                    value={currentSelectorValue}
                    disabled={!activeAgent}
                    onChange={(e) => handleModelSelectionChange(e.target.value)}
                  >
                    {!currentSelectionIncluded && activeAgent && (
                      <option
                        value={buildEngineModelKey(activeAgent.engineType, activeAgent.modelId)}
                      >
                        {activeAgent.modelId}
                      </option>
                    )}
                    {enabledBridges.map((bridge) => {
                      const bridgeModel = bridge.model ?? enabledModels[0]?.modelId ?? 'gpt-4.1';
                      return (
                        <option
                          key={bridge.engineType}
                          value={buildEngineModelKey(bridge.engineType, bridgeModel)}
                        >
                          {formatEngineLabel(bridge.engineType, locale)} · {bridgeModel}
                        </option>
                      );
                    })}
                    {enabledModels.map((model) => (
                      <option
                        key={model.modelId}
                        value={buildEngineModelKey('native', model.modelId)}
                      >
                        {model.displayName}
                      </option>
                    ))}
                  </select>

                  {showEffortSelector && activeAgent && (
                    <select
                      className="fg-compact-select"
                      aria-label={m.composer.effortPrefix}
                      value={reasoningEffort}
                      onChange={(e) =>
                        void onUpdateAgentConfig(activeAgent.agentId, {
                          reasoningEffort: e.target.value as ReasoningEffortLevel
                        })
                      }
                    >
                      {EFFORT_LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {m.composer.effortPrefix}: {formatEffortLabel(level, locale)}
                        </option>
                      ))}
                    </select>
                  )}

                  {isInProject && activeAgent && (
                    <button
                      type="button"
                      className="fg-icon-btn"
                      style={{ minBlockSize: '24px', fontSize: '12px' }}
                      aria-pressed={activeAgent.isolationMode === 'git_worktree'}
                      title={
                        activeAgent.isolationMode === 'git_worktree'
                          ? m.composer.worktreeActive
                          : m.composer.worktreeToggle
                      }
                      onClick={() => {
                        const nextMode: WorkspaceIsolationMode =
                          activeAgent.isolationMode === 'git_worktree'
                            ? 'shared_tree'
                            : 'git_worktree';
                        void onUpdateAgentConfig(activeAgent.agentId, {
                          isolationMode: nextMode
                        });
                      }}
                    >
                      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <circle cx="4.5" cy="4" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                        <circle cx="4.5" cy="12" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                        <circle cx="11.5" cy="6.5" r="1.5" stroke="currentColor" strokeWidth="1.3" />
                        <path
                          d="M4.5 5.5V10.5M4.5 6.5C7 6.5 8 6.5 10 6.5"
                          stroke="currentColor"
                          strokeWidth="1.3"
                        />
                      </svg>
                      <span>{m.composer.worktreeToggle}</span>
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="fg-composer-hint-link"
                  onClick={onOpenSettings}
                >
                  <span>{m.composer.noModelsHint}</span>
                </button>
              )}
            </div>

            <div className="fg-row" style={{ gap: '8px' }}>
              {activeAgent && latestGauge && (
                <button
                  type="button"
                  className="fg-context-ring-btn mono"
                  title={m.composer.contextRingTitle(
                    fillPct,
                    latestGauge.estimatedInputTokens.toLocaleString(),
                    latestGauge.triggerThreshold.toLocaleString()
                  )}
                  onClick={onOpenInspector}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <circle
                      cx="8"
                      cy="8"
                      r={ringRadius}
                      fill="none"
                      stroke="var(--border-strong)"
                      strokeWidth="2"
                    />
                    <circle
                      cx="8"
                      cy="8"
                      r={ringRadius}
                      fill="none"
                      stroke={
                        latestGauge.status === 'compacting'
                          ? 'var(--tone-rose)'
                          : latestGauge.status === 'approaching'
                            ? 'var(--tone-amber)'
                            : 'var(--accent)'
                      }
                      strokeWidth="2"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringDashOffset}
                      strokeLinecap="round"
                      transform="rotate(-90 8 8)"
                    />
                  </svg>
                  <span>{fillPct}%</span>
                </button>
              )}

              <button
                type="submit"
                className="fg-send-btn"
                disabled={!draft.trim()}
              >
                <span>{m.composer.send}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </>
  );
}
