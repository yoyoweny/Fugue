import { useEffect, useMemo, useState } from 'react';
import { ArrowClockwise, Stop, UsersThree } from '@phosphor-icons/react';
import type { SwarmWorkerStatus } from '@fugue/protocol';
import { getMessages } from '../i18n';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import { SwarmHiveGraph } from './SwarmHiveGraph';
import { SwarmBoardTab } from './swarm-cockpit/SwarmBoardTab';
import { SwarmMembersTab } from './swarm-cockpit/SwarmMembersTab';
import { SwarmOverviewTab } from './swarm-cockpit/SwarmOverviewTab';
import type { SwarmCockpitProps, SwarmCockpitTab } from './swarm-cockpit/types';
import { WorkerTranscriptView } from './swarm-cockpit/WorkerTranscriptView';

export type { SwarmCockpitProps };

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

  useEffect(() => {
    setSelectedWorkerId(null);
  }, [swarmSession?.swarmId]);

  const selectedWorker: SwarmWorkerStatus | null = useMemo(() => {
    if (!swarmSession || !selectedWorkerId) {
      return null;
    }
    return swarmSession.workers.find((w) => w.agentId === selectedWorkerId) ?? null;
  }, [swarmSession, selectedWorkerId]);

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
      <div
        data-testid="swarm-cockpit-empty"
        className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center"
      >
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

  if (selectedWorker) {
    return (
      <WorkerTranscriptView
        locale={locale}
        worker={selectedWorker}
        messages={ownRecordGet(workerMessagesByAgent, selectedWorker.agentId) ?? []}
        loading={loadingWorkerId === selectedWorker.agentId}
        onBack={() => setSelectedWorkerId(null)}
        onRefresh={() => void handleOpenWorker(selectedWorker)}
        onOpenCitation={onOpenCitation}
      />
    );
  }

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

  return (
    <div
      data-testid="swarm-cockpit"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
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
            <button
              type="button"
              aria-label={m.rightPanel.refresh}
              title={m.rightPanel.refresh}
              onClick={() => void onRefreshSwarm()}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
            </button>
            {swarmSession.status === 'active' && (
              <button
                type="button"
                disabled={stopping}
                onClick={() => void handleStopAll()}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--tone-rose-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-50 transition cursor-pointer"
              >
                <Stop size={11} weight="fill" aria-hidden="true" />
                <span>{stopping ? m.rightPanel.swarm.stopping : m.rightPanel.swarm.stopAll}</span>
              </button>
            )}
          </div>
        </div>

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

      {activeTab === 'overview' && (
        <SwarmOverviewTab
          locale={locale}
          swarmSession={swarmSession}
          onSelectWorker={(worker) => void handleOpenWorker(worker)}
          onSwitchToBoard={() => setActiveTab('board')}
        />
      )}

      {activeTab === 'board' && (
        <SwarmBoardTab locale={locale} entries={swarmSession.boardMessages} />
      )}

      {activeTab === 'members' && (
        <SwarmMembersTab
          locale={locale}
          workers={swarmSession.workers}
          onSelectWorker={(worker) => void handleOpenWorker(worker)}
        />
      )}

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
