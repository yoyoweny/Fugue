import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowClockwise,
  ArrowLeft,
  CaretRight,
  Check,
  CircleNotch,
  GitBranch,
  Stop,
  UsersThree
} from '@phosphor-icons/react';
import type {
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerState,
  SwarmWorkerStatus
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import type { ChatTurnMessage } from '../state/demo-data';
import { MarkdownContent, hasRichMarkdownOrMath } from './MarkdownContent';
import { SwarmHiveGraph } from './SwarmHiveGraph';

type SwarmCockpitTab = 'overview' | 'board' | 'members' | 'graph';

export interface SwarmCockpitProps {
  locale: EffectiveLocale;
  swarmSession?: SwarmSessionSnapshot;
  workerMessagesByAgent: Record<string, ChatTurnMessage[]>;
  onRefreshSwarm: () => void | Promise<void>;
  onStopSwarm: () => void | Promise<void>;
  onLoadWorkerMessages: (workerAgentId: string, projectId?: string) => Promise<ChatTurnMessage[]>;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
}

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) {
    return '0';
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}K`;
  }
  return `${Math.round(tokens)}`;
}

function formatBoardTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

function renderMentionHighlightedText(text: string): ReactNode {
  const parts = text.split(/(@[a-zA-Z0-9_-]+)/g);
  return parts.map((part, idx) =>
    part.startsWith('@') && part.length > 1 ? (
      <span key={idx} className="font-medium text-[var(--accent-ink)]">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

function formatWorkerStateLabel(
  state: SwarmWorkerState,
  m: ReturnType<typeof getMessages>
): string {
  switch (state) {
    case 'working':
      return m.rightPanel.swarm.workerStateWorking;
    case 'waiting':
      return m.rightPanel.swarm.workerStateWaiting;
    case 'done':
      return m.rightPanel.swarm.workerStateDone;
    case 'error':
      return m.rightPanel.swarm.workerStateError;
    case 'stopped':
    default:
      return m.rightPanel.swarm.workerStateStopped;
  }
}

function renderWorkerStateGlyph(state: SwarmWorkerState, label: string): ReactNode {
  if (state === 'working') {
    return (
      <span
        className="fg-dot-pulse"
        data-tone="emerald"
        title={label}
        aria-label={label}
      />
    );
  }
  if (state === 'done') {
    return (
      <Check
        size={12}
        weight="bold"
        className="shrink-0 text-[var(--tone-emerald)]"
        aria-label={label}
      />
    );
  }
  if (state === 'stopped' || state === 'error') {
    return (
      <span
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-rose)]"
        title={label}
        aria-label={label}
      />
    );
  }
  return (
    <span
      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ink-muted)] opacity-55"
      title={label}
      aria-label={label}
    />
  );
}

export function SwarmCockpit({
  locale,
  swarmSession,
  workerMessagesByAgent,
  onRefreshSwarm,
  onStopSwarm,
  onLoadWorkerMessages,
  onOpenCitation
}: SwarmCockpitProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';
  const [activeTab, setActiveTab] = useState<SwarmCockpitTab>('overview');
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [loadingWorkerId, setLoadingWorkerId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const boardEndRef = useRef<HTMLDivElement | null>(null);

  // Reset worker drill-in when switching to a different swarm session
  useEffect(() => {
    setSelectedWorkerId(null);
  }, [swarmSession?.swarmId]);

  const selectedWorker: SwarmWorkerStatus | null = useMemo(() => {
    if (!swarmSession || !selectedWorkerId) {
      return null;
    }
    return swarmSession.workers.find((w) => w.agentId === selectedWorkerId) ?? null;
  }, [swarmSession, selectedWorkerId]);

  // Auto-scroll shared board timeline when new messages arrive in Board tab
  const boardCount = swarmSession?.boardMessages.length ?? 0;
  useEffect(() => {
    if (!selectedWorker && activeTab === 'board' && boardCount > 0) {
      boardEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [boardCount, selectedWorker, activeTab]);

  const handleOpenWorker = async (worker: SwarmWorkerStatus) => {
    setSelectedWorkerId(worker.agentId);
    setLoadingWorkerId(worker.agentId);
    try {
      await onLoadWorkerMessages(worker.agentId, swarmSession?.projectId);
    } catch {
      // Errors stay non-fatal inside read-only worker peek
    } finally {
      setLoadingWorkerId((prev) => (prev === worker.agentId ? null : prev));
    }
  };

  const handleStopAll = async () => {
    if (stopping) {
      return;
    }
    setStopping(true);
    try {
      await onStopSwarm();
    } finally {
      setStopping(false);
    }
  };

  if (!swarmSession) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
        <UsersThree size={24} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
        <p className="text-[13.5px] font-medium text-[var(--ink-primary)]">
          {m.rightPanel.swarm.emptySessionTitle}
        </p>
        <p className="max-w-[280px] text-[12px] leading-relaxed text-[var(--ink-muted)]">
          {m.rightPanel.swarm.emptySessionHint}
        </p>
      </div>
    );
  }

  // State 2: Worker Transcript Drill-In (inline 2nd-level view, zero modals)
  if (selectedWorker) {
    const workerMessages = workerMessagesByAgent[selectedWorker.agentId] ?? [];
    const isLoadingTranscript = loadingWorkerId === selectedWorker.agentId;
    const workerStateLabel = formatWorkerStateLabel(selectedWorker.state, m);

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Sticky Drill-In Bar */}
        <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedWorkerId(null)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <ArrowLeft size={13} weight="regular" aria-hidden="true" />
              <span>{m.rightPanel.swarm.backToSwarm}</span>
            </button>
            <span aria-hidden="true" className="text-[11px] text-[var(--ink-muted)] opacity-60">
              /
            </span>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {renderWorkerStateGlyph(selectedWorker.state, workerStateLabel)}
              <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                {selectedWorker.name}
              </span>
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              title={selectedWorker.modelId}
              className="max-w-[116px] truncate rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]"
            >
              {selectedWorker.modelId}
            </span>
            <button
              type="button"
              disabled={isLoadingTranscript}
              aria-label={m.rightPanel.refresh}
              title={m.rightPanel.refresh}
              onClick={() => void handleOpenWorker(selectedWorker)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <ArrowClockwise
                size={13}
                weight="regular"
                className={isLoadingTranscript ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {/* Read-Only Worker Transcript */}
        <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-3.5 py-3 flex flex-col gap-3">
          {selectedWorker.roleDirective && (
            <div className="rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
              <span className="mr-1.5 font-medium text-[var(--ink-primary)]">
                {m.rightPanel.swarm.roleLabel}:
              </span>
              <span>{selectedWorker.roleDirective}</span>
            </div>
          )}

          {isLoadingTranscript && workerMessages.length === 0 ? (
            <div className="flex flex-1 items-center justify-center gap-2 py-8 text-[12.5px] text-[var(--ink-muted)]">
              <CircleNotch
                size={14}
                weight="bold"
                className="animate-spin text-[var(--accent-ink)]"
                aria-hidden="true"
              />
              <span>{m.rightPanel.swarm.loadingTranscript}</span>
            </div>
          ) : workerMessages.length === 0 ? (
            <p className="py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
              {m.rightPanel.swarm.emptyTranscript}
            </p>
          ) : (
            <div className="flex flex-col gap-3.5">
              {workerMessages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[90%] rounded-xl rounded-br-sm bg-[var(--surface-user)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink-primary)]">
                        {hasRichMarkdownOrMath(msg.text) ? (
                          <MarkdownContent
                            compact
                            text={msg.text}
                            onOpenCitation={onOpenCitation}
                            copyLabel={m.common.copy}
                            copiedLabel={m.common.copied}
                          />
                        ) : (
                          <span className="whitespace-pre-wrap break-words">{msg.text}</span>
                        )}
                      </div>
                    </div>
                  );
                }

                return (
                  <article key={msg.id} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                      <span className="font-medium text-[var(--ink-secondary)]">
                        {selectedWorker.name}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatBoardTimestamp(msg.createdAt)}
                      </span>
                    </div>
                    {msg.text.length > 0 && (
                      <MarkdownContent
                        compact
                        text={msg.text}
                        onOpenCitation={onOpenCitation}
                        copyLabel={m.common.copy}
                        copiedLabel={m.common.copied}
                      />
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // State 1: 4-Tab Swarm Cockpit (Overview · Board N · Members M · Graph)
  const totalTokens = swarmSession.workers.reduce((sum, w) => sum + (w.tokensUsed || 0), 0);
  const totalTurns = swarmSession.workers.reduce((sum, w) => sum + (w.turnsCompleted || 0), 0);
  const statusPillClass =
    swarmSession.status === 'active'
      ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
      : swarmSession.status === 'stopped'
        ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
        : 'bg-[var(--surface-field)] text-[var(--ink-muted)]';
  const statusPillLabel =
    swarmSession.status === 'active'
      ? m.rightPanel.swarm.statusActive
      : swarmSession.status === 'stopped'
        ? m.rightPanel.swarm.statusStopped
        : m.rightPanel.swarm.statusCompleted;

  const tabs: ReadonlyArray<{ id: SwarmCockpitTab; label: string; count?: number }> = [
    { id: 'overview', label: isZh ? '概览' : 'Overview' },
    { id: 'board', label: isZh ? '公告板' : 'Board', count: swarmSession.boardMessages.length },
    { id: 'members', label: isZh ? '成员' : 'Members', count: swarmSession.workers.length },
    { id: 'graph', label: isZh ? '蜂巢图' : 'Graph' }
  ];

  const recentBoardMessages = swarmSession.boardMessages.slice(-5);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Flat Header + Underline 4-Tab Bar (Zero Pill Boxes) */}
      <div className="shrink-0 border-b border-[var(--edge-whisper)] px-4 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
              {swarmSession.title}
            </h3>
            <span
              className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${statusPillClass}`}
            >
              {statusPillLabel}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {swarmSession.status === 'active' ? (
              <button
                type="button"
                disabled={stopping}
                onClick={() => void handleStopAll()}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--tone-rose-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-50 transition cursor-pointer"
              >
                <Stop size={11} weight="fill" aria-hidden="true" />
                <span>{stopping ? m.rightPanel.swarm.stopping : m.rightPanel.swarm.stopAll}</span>
              </button>
            ) : (
              <button
                type="button"
                aria-label={m.rightPanel.refresh}
                title={m.rightPanel.refresh}
                onClick={() => void onRefreshSwarm()}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Underline 4-Tab Bar */}
        <div
          role="tablist"
          aria-label={isZh ? '协作视图' : 'Swarm views'}
          className="mt-2.5 flex items-center gap-4"
        >
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-swarm-tab={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 border-b-2 pb-2 text-[12px] transition-colors cursor-pointer ${
                  isActive
                    ? 'border-[var(--ink-primary)] font-medium text-[var(--ink-primary)]'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span className="font-mono text-[11px] tabular-nums opacity-75">{tab.count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab 1: Overview */}
      {activeTab === 'overview' && (
        <div className="fg-scroll-contain flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="shrink-0 border-b border-[var(--edge-whisper)] px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-x-3 font-mono text-[11.5px] tabular-nums text-[var(--ink-muted)]">
              <span>
                {m.rightPanel.swarm.statsSummary(
                  swarmSession.workers.length,
                  swarmSession.maxWorkers,
                  totalTurns,
                  formatCompactTokens(totalTokens)
                )}
              </span>
            </div>
            {swarmSession.goal && (
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                {swarmSession.goal}
              </p>
            )}
          </div>

          {/* Live Roster Summary */}
          <div className="shrink-0 border-b border-[var(--edge-whisper)] px-3 py-2.5">
            <div className="mb-1.5 flex items-center justify-between px-2">
              <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                {m.rightPanel.swarm.rosterTitle}
              </span>
              <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                {swarmSession.workers.length}/{swarmSession.maxWorkers}
              </span>
            </div>

            {swarmSession.workers.length === 0 ? (
              <p className="px-2 py-2 text-[12px] text-[var(--ink-muted)]">
                {m.rightPanel.swarm.noWorkers}
              </p>
            ) : (
              <div className="flex flex-col gap-0.5">
                {swarmSession.workers.map((worker) => {
                  const stateLabel = formatWorkerStateLabel(worker.state, m);
                  return (
                    <button
                      key={worker.agentId}
                      type="button"
                      onClick={() => void handleOpenWorker(worker)}
                      className="group flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {renderWorkerStateGlyph(worker.state, stateLabel)}
                        <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                          {worker.name}
                        </span>
                        {worker.workspaceMode === 'worktree' && (
                          <span title={m.rightPanel.swarm.worktreeBadge} className="shrink-0 text-[var(--ink-muted)]">
                            <GitBranch size={11} weight="regular" aria-hidden="true" />
                          </span>
                        )}
                      </span>

                      <span className="flex shrink-0 items-center gap-1.5">
                        <span
                          title={worker.modelId}
                          className="max-w-[116px] truncate rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]"
                        >
                          {worker.modelId}
                        </span>
                        <span className="font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                          {formatCompactTokens(worker.tokensUsed)}
                        </span>
                        <CaretRight
                          size={11}
                          weight="bold"
                          className="text-[var(--ink-muted)] opacity-50 group-hover:opacity-100 transition-opacity"
                          aria-hidden="true"
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Recent Board Posts */}
          <div className="px-3.5 py-2.5">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                {m.rightPanel.swarm.boardTitle}
              </span>
              {swarmSession.boardMessages.length > recentBoardMessages.length && (
                <button
                  type="button"
                  onClick={() => setActiveTab('board')}
                  className="text-[11px] font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  {isZh
                    ? `查看全部 ${swarmSession.boardMessages.length} 条`
                    : `View all ${swarmSession.boardMessages.length}`}
                </button>
              )}
            </div>

            {recentBoardMessages.length === 0 ? (
              <p className="py-5 text-center text-[12px] text-[var(--ink-muted)]">
                {m.rightPanel.swarm.emptyBoard}
              </p>
            ) : (
              <div className="divide-y divide-[var(--edge-whisper)]">
                {recentBoardMessages.map((entry: SwarmBoardEntry) => (
                  <article key={entry.seq} className="py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                          #{entry.seq}
                        </span>
                        <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                          {entry.authorName}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                        {formatBoardTimestamp(entry.timestamp)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                      {renderMentionHighlightedText(entry.content)}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Full Shared Board Timeline */}
      {activeTab === 'board' && (
        <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-3.5 pb-4 divide-y divide-[var(--edge-whisper)]">
          {swarmSession.boardMessages.length === 0 ? (
            <p className="py-8 text-center text-[12px] text-[var(--ink-muted)]">
              {m.rightPanel.swarm.emptyBoard}
            </p>
          ) : (
            swarmSession.boardMessages.map((entry: SwarmBoardEntry) => (
              <article key={entry.seq} className="py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                      #{entry.seq}
                    </span>
                    <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                      {entry.authorName}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                    {formatBoardTimestamp(entry.timestamp)}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                  {renderMentionHighlightedText(entry.content)}
                </p>
              </article>
            ))
          )}
          <div ref={boardEndRef} />
        </div>
      )}

      {/* Tab 3: Full Members Roster */}
      {activeTab === 'members' && (
        <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
          {swarmSession.workers.length === 0 ? (
            <p className="py-8 text-center text-[12px] text-[var(--ink-muted)]">
              {m.rightPanel.swarm.noWorkers}
            </p>
          ) : (
            <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
              {swarmSession.workers.map((worker) => {
                const stateLabel = formatWorkerStateLabel(worker.state, m);
                return (
                  <button
                    key={worker.agentId}
                    type="button"
                    onClick={() => void handleOpenWorker(worker)}
                    className="group flex w-full flex-col gap-1 py-2.5 px-1.5 text-left hover:bg-[var(--surface-hover)] rounded-lg transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        {renderWorkerStateGlyph(worker.state, stateLabel)}
                        <span className="truncate text-[12.5px] font-semibold text-[var(--ink-primary)]">
                          {worker.name}
                        </span>
                        <span className="text-[11px] text-[var(--ink-muted)]">{stateLabel}</span>
                        {worker.workspaceMode === 'worktree' && (
                          <span title={m.rightPanel.swarm.worktreeBadge} className="shrink-0 text-[var(--ink-muted)]">
                            <GitBranch size={11} weight="regular" aria-hidden="true" />
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span
                          title={worker.modelId}
                          className="max-w-[128px] truncate rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]"
                        >
                          {worker.modelId}
                        </span>
                        <CaretRight
                          size={11}
                          weight="bold"
                          className="text-[var(--ink-muted)] opacity-50 group-hover:opacity-100 transition-opacity"
                          aria-hidden="true"
                        />
                      </span>
                    </div>
                    {worker.roleDirective && (
                      <p className="line-clamp-2 pl-4 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                        {worker.roleDirective}
                      </p>
                    )}
                    <div className="flex items-center gap-3 pl-4 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                      <span>
                        {isZh ? `${worker.turnsCompleted} 轮` : `${worker.turnsCompleted} turns`}
                      </span>
                      <span>{formatCompactTokens(worker.tokensUsed)} tokens</span>
                      {worker.lastBoardSeq !== undefined && <span>#{worker.lastBoardSeq}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Interactive Swarm Hive Visual Graph */}
      {activeTab === 'graph' && (
        <SwarmHiveGraph
          session={swarmSession}
          locale={locale}
          onSelectWorker={(worker) => void handleOpenWorker(worker)}
        />
      )}
    </div>
  );
}
