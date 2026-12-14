import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent
} from 'react';
import {
  ArrowRight,
  ArrowUp,
  CaretDown,
  GitBranch,
  WarningCircle
} from '@phosphor-icons/react';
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
  activeAgent: AgentInstanceSummary;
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
    if (command) return { headline: '运行终端命令', preview: command };
    if (path && (toolName.includes('edit') || toolName.includes('write'))) {
      return { headline: `修改文件 ${path}` };
    }
    if (path) return { headline: `${toolName} · ${path}` };
    return { headline: `执行操作 ${toolName}` };
  }

  if (command) return { headline: 'Run terminal command', preview: command };
  if (path && (toolName.includes('edit') || toolName.includes('write'))) {
    return { headline: `Modify file ${path}` };
  }
  if (path) return { headline: `${toolName} · ${path}` };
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
  }, [activeAgent.agentId, messages.length]);

  const hasAnyActiveModel = enabledModels.length > 0 || enabledBridges.length > 0;
  const activeModelProfile = models.find((model) => model.id === activeAgent.modelId);
  const showEffortSelector =
    activeAgent.engineType === 'bridge:codex' || Boolean(activeModelProfile?.capabilities.thinking);

  const isInProject = activeAgent.projectId !== GENERAL_PROJECT_ID;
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
    const sep = encoded.indexOf('::');
    if (sep < 0) {
      return;
    }
    const engineType = encoded.slice(0, sep) as AgentEngineType;
    const modelId = encoded.slice(sep + 2);
    void onUpdateAgentConfig(activeAgent.agentId, { engineType, modelId });
  };

  const currentSelectorValue = buildEngineModelKey(activeAgent.engineType, activeAgent.modelId);

  const currentSelectionIncluded =
    (activeAgent.engineType === 'native' &&
      enabledModels.some((item) => item.modelId === activeAgent.modelId)) ||
    (activeAgent.engineType !== 'native' &&
      enabledBridges.some((b) => b.engineType === activeAgent.engineType));

  const fillPct = latestGauge ? Math.min(100, Math.round(latestGauge.fillPercent)) : 0;
  const horizonColor =
    latestGauge?.status === 'compacting'
      ? 'var(--tone-rose)'
      : latestGauge?.status === 'approaching'
        ? 'var(--tone-amber)'
        : 'var(--accent)';

  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-8">
        <div className="mx-auto max-w-[740px]">
          {messages.length > 0 && (
            <div className="flex flex-col gap-7">
              {messages.map((msg) => {
                if (msg.kind === 'bridge_fallback' || msg.fallbackNotice) {
                  const notice = msg.fallbackNotice;
                  return (
                    <div
                      key={msg.id}
                      role="status"
                      className="flex items-center gap-2.5 rounded-lg bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--tone-amber)]"
                    >
                      <WarningCircle size={15} weight="fill" className="shrink-0" aria-hidden="true" />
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
                    <div key={msg.id} className="flex justify-end">
                      <article className="max-w-[80%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-[var(--surface-user)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--ink-primary)]">
                        {msg.text}
                      </article>
                    </div>
                  );
                }

                return (
                  <article key={msg.id} className="flex flex-col gap-2">
                    <div className="flex items-center gap-2.5 text-[12px] text-[var(--ink-muted)]">
                      <span className="font-medium text-[var(--ink-secondary)]">
                        {activeAgent.displayName}
                      </span>
                      <span>
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                      {msg.streaming && (
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--accent)]">
                          <span className="fg-dot" data-state="WORKING" aria-hidden="true" />
                          <span>{m.chat.streaming}</span>
                        </span>
                      )}
                    </div>

                    {msg.thinking && (
                      <details className="my-0.5 border-l-2 border-[var(--edge-subtle)] pl-3">
                        <summary className="cursor-pointer select-none text-[12.5px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]">
                          {m.chat.thinkingSummary(msg.thinking.length)}
                        </summary>
                        <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                          {msg.thinking}
                        </pre>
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
            <section className="mt-6 flex flex-col gap-3" aria-label={m.approval.title}>
              {pendingApprovals.map((approval) => {
                const feedbackId = `approval-feedback-${approval.callId}`;
                const feedbackValue = feedbackByCallId[approval.callId] ?? '';
                const requester =
                  projectAgents.find((a) => a.agentId === approval.agentId)?.displayName ??
                  approval.agentId;
                const intent = summarizeToolIntent(approval.toolName, approval.args, locale);

                return (
                  <article
                    key={approval.callId}
                    className="flex flex-col gap-3 rounded-xl bg-[var(--surface-elevated)] p-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--ink-primary)]">
                        <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
                        <span>{m.approval.requestedBy(requester)}</span>
                        <span>{intent.headline}</span>
                      </div>

                      {approval.agentId !== activeAgent.agentId && (
                        <button
                          type="button"
                          onClick={() => onSelectAgent(approval.agentId)}
                          className="rounded-md bg-[var(--surface-field)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                        >
                          {m.approval.switchToAgent}
                        </button>
                      )}
                    </div>

                    {intent.preview && (
                      <pre className="overflow-x-auto rounded-lg bg-[var(--surface-code)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)]">
                        {intent.preview}
                      </pre>
                    )}

                    <details className="border-l-2 border-[var(--edge-subtle)] pl-3">
                      <summary className="cursor-pointer select-none text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]">
                        {m.approval.viewArgs}
                      </summary>
                      <pre className="mt-1.5 overflow-x-auto font-mono text-[11.5px] text-[var(--ink-secondary)]">
                        {JSON.stringify(approval.args, null, 2)}
                      </pre>
                    </details>

                    <input
                      id={feedbackId}
                      type="text"
                      aria-label={m.approval.feedbackPlaceholder}
                      placeholder={m.approval.feedbackPlaceholder}
                      value={feedbackValue}
                      onChange={(e) =>
                        setFeedbackByCallId((prev) => ({
                          ...prev,
                          [approval.callId]: e.target.value
                        }))
                      }
                      className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onResolveApproval(approval.callId, true)}
                        className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                      >
                        {m.approval.approve}
                      </button>
                      <button
                        type="button"
                        onClick={() => onResolveApproval(approval.callId, false, feedbackValue)}
                        className="rounded-lg bg-[var(--surface-field)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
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
            <section className="mt-6 flex flex-col gap-2.5" aria-label={m.chat.changesTitle(diffs.length)}>
              <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                {m.chat.changesTitle(diffs.length)}
              </span>
              {diffs.map((diff) => (
                <details
                  key={diff.id}
                  className="overflow-hidden rounded-xl bg-[var(--surface-code)]"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[var(--surface-hover)] transition-colors">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {diff.filePath}
                      </span>
                      <span className="shrink-0 text-[12px] text-[var(--ink-muted)]">
                        {diff.agentLabel}
                      </span>
                      {diff.branchName && (
                        <span className="shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                          {diff.branchName}
                        </span>
                      )}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[12px]">
                      <span className="text-[var(--tone-emerald)]">+{diff.additions}</span>
                      <span className="text-[var(--tone-rose)]">-{diff.deletions}</span>
                    </span>
                  </summary>
                  <div className="overflow-x-auto px-3.5 pb-3 pt-1 font-mono text-[12px] leading-relaxed">
                    {diff.summary && (
                      <p className="mb-2 font-sans text-[12.5px] text-[var(--ink-secondary)]">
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

      {/* Borderless Elevated Bottom Composer */}
      <div className="shrink-0 px-6 pt-2 pb-5">
        <div className="mx-auto max-w-[740px]">
          {!hasAnyActiveModel ? (
            <div className="flex items-center justify-between gap-4 rounded-2xl bg-[var(--surface-elevated)] px-4 py-3.5 shadow-[var(--shadow-composer)]">
              <span className="text-[13px] text-[var(--ink-secondary)]">
                {m.composer.noModelsHint}
              </span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
              >
                <span>{m.composer.goToSettings}</span>
                <ArrowRight size={13} weight="regular" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              className="relative overflow-hidden rounded-2xl bg-[var(--surface-elevated)] px-4 pt-3.5 pb-2.5 shadow-[var(--shadow-composer)]"
            >
              {/* Flush 2px sweet-spot context horizon */}
              {latestGauge && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-[var(--surface-hover)]"
                >
                  <div
                    className="h-full transition-[width] duration-200"
                    style={{ width: `${fillPct}%`, backgroundColor: horizonColor }}
                  />
                </div>
              )}

              {showSlashMenu && (
                <div
                  role="listbox"
                  aria-label="Quick commands"
                  className="mb-2 flex flex-col gap-0.5 rounded-xl bg-[var(--surface-field)] p-1.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(
                        locale === 'zh-CN'
                          ? '请拉上项目内的伙伴组成协作组，分工完成：'
                          : 'Team up with peers in this workspace to: '
                      );
                      composerRef.current?.focus();
                    }}
                    className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {m.composer.slashTeamHint}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft('');
                      onNewStandaloneChat();
                    }}
                    className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {m.composer.slashNewHint}
                  </button>
                </div>
              )}

              <label htmlFor={composerId} className="sr-only">
                {m.composer.placeholderEnter}
              </label>
              <textarea
                ref={composerRef}
                id={composerId}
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
                className="w-full max-h-[180px] min-h-[44px] resize-none bg-transparent text-[14px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
              />

              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <div className="relative inline-flex items-center">
                    <select
                      aria-label={m.composer.modelAndEffort}
                      value={currentSelectorValue}
                      onChange={(e) => handleModelSelectionChange(e.target.value)}
                      className="max-w-[220px] appearance-none truncate rounded-lg bg-[var(--surface-field)] py-1 pl-2.5 pr-7 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                    >
                      {!currentSelectionIncluded && (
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
                    <CaretDown
                      size={11}
                      weight="bold"
                      aria-hidden="true"
                      className="pointer-events-none absolute right-2 text-[var(--ink-muted)]"
                    />
                  </div>

                  {showEffortSelector && (
                    <div className="relative inline-flex items-center">
                      <select
                        aria-label={m.composer.effortPrefix}
                        value={reasoningEffort}
                        onChange={(e) =>
                          void onUpdateAgentConfig(activeAgent.agentId, {
                            reasoningEffort: e.target.value as ReasoningEffortLevel
                          })
                        }
                        className="appearance-none rounded-lg px-2.5 py-1 pr-6 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer bg-transparent"
                      >
                        {EFFORT_LEVELS.map((level) => (
                          <option key={level} value={level}>
                            {m.composer.effortPrefix}: {formatEffortLabel(level, locale)}
                          </option>
                        ))}
                      </select>
                      <CaretDown
                        size={11}
                        weight="bold"
                        aria-hidden="true"
                        className="pointer-events-none absolute right-1.5 text-[var(--ink-muted)]"
                      />
                    </div>
                  )}

                  {isInProject && (
                    <button
                      type="button"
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
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
                        activeAgent.isolationMode === 'git_worktree'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <GitBranch size={13} weight="regular" aria-hidden="true" />
                      <span>{m.composer.worktreeToggle}</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  {latestGauge && (
                    <button
                      type="button"
                      title={m.composer.contextRingTitle(
                        fillPct,
                        latestGauge.estimatedInputTokens.toLocaleString(),
                        latestGauge.triggerThreshold.toLocaleString()
                      )}
                      onClick={onOpenInspector}
                      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: horizonColor }}
                        aria-hidden="true"
                      />
                      <span>{fillPct}%</span>
                    </button>
                  )}

                  <button
                    type="submit"
                    disabled={!draft.trim()}
                    aria-label={m.composer.send}
                    title={m.composer.send}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <ArrowUp size={15} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
