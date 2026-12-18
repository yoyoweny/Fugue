import { CaretRight, GitBranch } from '@phosphor-icons/react';
import type {
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerStatus
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import {
  formatBoardTimestamp,
  formatCompactTokens,
  formatWorkerStateLabel,
  renderMentionHighlightedText,
  renderWorkerStateGlyph,
  summarizeSwarmWorkers
} from './helpers';

export interface SwarmOverviewTabProps {
  locale: EffectiveLocale;
  swarmSession: SwarmSessionSnapshot;
  onSelectWorker: (worker: SwarmWorkerStatus) => void;
  onSwitchToBoard: () => void;
}

export function SwarmOverviewTab({
  locale,
  swarmSession,
  onSelectWorker,
  onSwitchToBoard
}: SwarmOverviewTabProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';
  const metrics = summarizeSwarmWorkers(swarmSession.workers);
  const recentBoardMessages = swarmSession.boardMessages.slice(-5);

  return (
    <div
      data-testid="swarm-overview-tab"
      className="fg-scroll-contain flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      {/* Flat Summary Metrics & Goal */}
      <div className="shrink-0 border-b border-[var(--edge-whisper)] px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px] tabular-nums text-[var(--ink-muted)]">
          <span>
            {m.rightPanel.swarm.statsSummary(
              swarmSession.workers.length,
              swarmSession.maxWorkers,
              metrics.totalTurns,
              formatCompactTokens(metrics.totalTokens)
            )}
          </span>
          <span className="text-[var(--tone-emerald)]">
            {isZh
              ? `${metrics.activeCount} 工作中 · ${metrics.doneCount} 已完成`
              : `${metrics.activeCount} active · ${metrics.doneCount} done`}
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
                  onClick={() => onSelectWorker(worker)}
                  className="group flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {renderWorkerStateGlyph(worker.state, stateLabel)}
                    <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                      {worker.name}
                    </span>
                    {worker.workspaceMode === 'worktree' && (
                      <span
                        title={m.rightPanel.swarm.worktreeBadge}
                        aria-label={m.rightPanel.swarm.worktreeBadge}
                        className="shrink-0 text-[var(--ink-muted)]"
                      >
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
              onClick={onSwitchToBoard}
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
  );
}
