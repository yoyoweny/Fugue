import { CaretRight, GitBranch } from '@phosphor-icons/react';
import type { SwarmWorkerStatus } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import {
  formatCompactTokens,
  formatWorkerStateLabel,
  renderWorkerStateGlyph
} from './helpers';

export interface SwarmMembersTabProps {
  locale: EffectiveLocale;
  workers: readonly SwarmWorkerStatus[];
  onSelectWorker: (worker: SwarmWorkerStatus) => void;
}

export function SwarmMembersTab({
  locale,
  workers,
  onSelectWorker
}: SwarmMembersTabProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';

  return (
    <div
      data-testid="swarm-members-tab"
      className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-3 py-2.5"
    >
      {workers.length === 0 ? (
        <p className="py-8 text-center text-[12px] text-[var(--ink-muted)]">
          {m.rightPanel.swarm.noWorkers}
        </p>
      ) : (
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          {workers.map((worker) => {
            const stateLabel = formatWorkerStateLabel(worker.state, m);
            return (
              <button
                key={worker.agentId}
                type="button"
                onClick={() => onSelectWorker(worker)}
                className="group flex w-full flex-col gap-1 rounded-lg px-1.5 py-2.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    {renderWorkerStateGlyph(worker.state, stateLabel)}
                    <span className="truncate text-[12.5px] font-semibold text-[var(--ink-primary)]">
                      {worker.name}
                    </span>
                    <span className="text-[11px] text-[var(--ink-muted)]">{stateLabel}</span>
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
  );
}
