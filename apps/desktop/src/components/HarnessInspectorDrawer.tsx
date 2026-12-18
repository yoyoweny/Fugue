import { useMemo, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { getMessages } from '../i18n';
import {
  computeCacheHitMetrics,
  computeSessionEstimatedCost,
  computeStateCardDiff,
  computeSweetSpotGauge,
  computeTurnEstimatedCost
} from '../state/inspector-metrics';
import { CompactionHistorySection } from './inspector/CompactionHistorySection';
import { ContextGaugeSection } from './inspector/ContextGaugeSection';
import { TokenUsageAndCostSection } from './inspector/TokenUsageAndCostSection';
import { TurnSelectorHeader } from './inspector/TurnSelectorHeader';
import { TurnTimelineTab } from './inspector/TurnTimelineTab';
import type { HarnessInspectorDrawerProps, InspectorTab } from './inspector/types';

export type { HarnessInspectorDrawerProps };

export function HarnessInspectorDrawer({
  locale,
  turns,
  selectedTurnId,
  compactions,
  activeModel,
  onSelectTurn,
  onClose,
  embedded = false
}: HarnessInspectorDrawerProps) {
  const m = getMessages(locale);
  const [activeTab, setActiveTab] = useState<InspectorTab>('memory');
  const [selectedCompactionId, setSelectedCompactionId] = useState<string>('');

  const { sortedTurns, callSeqById } = useMemo(() => {
    const chronological = [...turns].sort(
      (a, b) => a.timestamp - b.timestamp || a.turn - b.turn
    );
    const seqMap = new Map<string, number>();
    chronological.forEach((item, idx) => {
      seqMap.set(item.id, idx + 1);
    });
    return {
      sortedTurns: [...chronological].reverse(),
      callSeqById: seqMap
    };
  }, [turns]);

  const sortedCompactions = useMemo(
    () =>
      [...compactions].sort(
        (a, b) =>
          b.timestamp - a.timestamp ||
          b.stateCard.compactionGeneration - a.stateCard.compactionGeneration
      ),
    [compactions]
  );

  const selectedTurn = sortedTurns.find((t) => t.id === selectedTurnId) ?? sortedTurns[0];
  const selectedTurnSeq = selectedTurn ? (callSeqById.get(selectedTurn.id) ?? 1) : 0;
  const selectedCompaction =
    sortedCompactions.find((c) => c.id === selectedCompactionId) ?? sortedCompactions[0];

  const gauge = selectedTurn
    ? computeSweetSpotGauge(selectedTurn.estimatedInputTokens, {
        triggerThreshold: selectedTurn.triggerThreshold,
        effectiveContextLimit: selectedTurn.effectiveContextLimit,
        maxContextWindow: activeModel?.maxContextWindow ?? selectedTurn.effectiveContextLimit
      })
    : undefined;

  const cacheMetrics = selectedTurn?.usage
    ? computeCacheHitMetrics(selectedTurn.usage, selectedTurn.ttftMs)
    : undefined;

  const turnCost = useMemo(
    () => computeTurnEstimatedCost(selectedTurn?.usage, activeModel?.pricingPerMillion),
    [selectedTurn?.usage, activeModel?.pricingPerMillion]
  );

  const sessionCost = useMemo(
    () => computeSessionEstimatedCost(turns, activeModel),
    [turns, activeModel]
  );

  const compactionDiff = selectedCompaction
    ? computeStateCardDiff(selectedCompaction.previousStateCard, selectedCompaction.stateCard)
    : undefined;

  const handleExportTurn = selectedTurn
    ? () => {
        if (typeof document === 'undefined' || typeof Blob === 'undefined') {
          return;
        }
        const payload = JSON.stringify(
          {
            turn: selectedTurn,
            compaction: selectedCompaction ?? null
          },
          null,
          2
        );
        const blob = new Blob([payload], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `run-details-turn-${selectedTurnSeq}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
      }
    : undefined;

  const bodyContent = (
    <>
      <TurnSelectorHeader
        locale={locale}
        embedded={embedded}
        sortedTurns={sortedTurns}
        callSeqById={callSeqById}
        selectedTurn={selectedTurn}
        selectedTurnSeq={selectedTurnSeq}
        onSelectTurn={onSelectTurn}
        onExportTurn={handleExportTurn}
        onClose={onClose}
      />

      <Tabs.Root
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as InspectorTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List
          aria-label={m.inspector.title}
          className="flex shrink-0 items-center gap-4 border-b border-[var(--edge-whisper)] px-4"
        >
          <Tabs.Trigger
            value="memory"
            className="relative pb-2.5 pt-1 text-[12.5px] font-medium text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] data-[state=active]:text-[var(--ink-primary)] data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[2px] data-[state=active]:after:bg-[var(--accent-ink)] cursor-pointer"
          >
            {m.inspector.tabMemory}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="request"
            className="relative pb-2.5 pt-1 text-[12.5px] font-medium text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] data-[state=active]:text-[var(--ink-primary)] data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[2px] data-[state=active]:after:bg-[var(--accent-ink)] cursor-pointer"
          >
            {m.inspector.tabRequest}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="trace"
            className="relative pb-2.5 pt-1 text-[12.5px] font-medium text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] data-[state=active]:text-[var(--ink-primary)] data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[2px] data-[state=active]:after:bg-[var(--accent-ink)] cursor-pointer"
          >
            {m.inspector.tabTrace}
          </Tabs.Trigger>
        </Tabs.List>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {!selectedTurn || !gauge ? (
            <p className="py-4 text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
              {m.inspector.empty}
            </p>
          ) : (
            <>
              <Tabs.Content value="memory" className="flex flex-col gap-5 outline-none">
                <ContextGaugeSection
                  locale={locale}
                  gauge={gauge}
                  calibrationFactor={selectedTurn.calibrationFactor}
                />
                <div className="h-px bg-[var(--edge-whisper)]" />
                <CompactionHistorySection
                  locale={locale}
                  sortedCompactions={sortedCompactions}
                  selectedCompaction={selectedCompaction}
                  compactionDiff={compactionDiff}
                  onSelectCompaction={setSelectedCompactionId}
                />
              </Tabs.Content>

              <Tabs.Content value="request" className="outline-none">
                <TokenUsageAndCostSection
                  locale={locale}
                  selectedTurn={selectedTurn}
                  cacheMetrics={cacheMetrics}
                  turnCost={turnCost}
                  sessionCost={sessionCost}
                  isVisible={activeTab === 'request'}
                />
              </Tabs.Content>

              <Tabs.Content value="trace" className="outline-none">
                <TurnTimelineTab
                  locale={locale}
                  sortedTurns={sortedTurns}
                  callSeqById={callSeqById}
                  selectedTurnId={selectedTurn.id}
                  activeModel={activeModel}
                  sessionCost={sessionCost}
                  onSelectTurn={onSelectTurn}
                />
              </Tabs.Content>
            </>
          )}
        </div>
      </Tabs.Root>
    </>
  );

  if (embedded) {
    return (
      <div
        data-testid="run-details-drawer"
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-rail)]"
      >
        {bodyContent}
      </div>
    );
  }

  return (
    <aside
      data-testid="run-details-drawer"
      aria-label={m.inspector.title}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--surface-rail)]"
    >
      {bodyContent}
    </aside>
  );
}
