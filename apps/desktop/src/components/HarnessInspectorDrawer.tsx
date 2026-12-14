import { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { X } from '@phosphor-icons/react';
import type { ModelProfile } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import type {
  InspectorCompactionRecord,
  InspectorTurnTelemetry
} from '../state/demo-data';
import {
  computeCacheHitMetrics,
  computeStateCardDiff,
  computeSweetSpotGauge
} from '../state/inspector-metrics';

export interface HarnessInspectorDrawerProps {
  locale: EffectiveLocale;
  turns: InspectorTurnTelemetry[];
  selectedTurnId?: string;
  compactions: InspectorCompactionRecord[];
  activeModel?: ModelProfile;
  onSelectTurn: (turnId: string) => void;
  onClose: () => void;
}

type InspectorTab = 'memory' | 'request' | 'trace';

export function HarnessInspectorDrawer({
  locale,
  turns,
  selectedTurnId,
  compactions,
  activeModel,
  onSelectTurn,
  onClose
}: HarnessInspectorDrawerProps) {
  const m = getMessages(locale);
  const [activeTab, setActiveTab] = useState<InspectorTab>('memory');

  const sortedTurns = [...turns].sort((a, b) => b.turn - a.turn);
  const selectedTurn = sortedTurns.find((t) => t.id === selectedTurnId) ?? sortedTurns[0];
  const latestCompaction = compactions[0];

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

  const compactionDiff = latestCompaction
    ? computeStateCardDiff(latestCompaction.previousStateCard, latestCompaction.stateCard)
    : undefined;

  const gaugeColor =
    gauge?.status === 'compacting'
      ? 'bg-[var(--tone-rose)]'
      : gauge?.status === 'approaching'
        ? 'bg-[var(--tone-amber)]'
        : 'bg-[var(--accent)]';

  return (
    <aside
      aria-label={m.inspector.title}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--surface-rail)]"
    >
      {/* Header matching 52px macOS drag chrome height */}
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 px-4">
        <div className="min-w-0 flex flex-col">
          <h2 className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
            {m.inspector.title}
          </h2>
          <span className="truncate text-[11px] text-[var(--ink-muted)]">
            {m.inspector.subtitle}
          </span>
        </div>
        <button
          type="button"
          aria-label={m.common.close}
          onClick={onClose}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <X size={15} weight="regular" aria-hidden="true" />
        </button>
      </div>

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
            className="relative pb-2.5 pt-1 text-[12.5px] font-medium text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] data-[state=active]:text-[var(--ink-primary)] data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[2px] data-[state=active]:after:bg-[var(--accent)] cursor-pointer"
          >
            {m.inspector.tabMemory}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="request"
            className="relative pb-2.5 pt-1 text-[12.5px] font-medium text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] data-[state=active]:text-[var(--ink-primary)] data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[2px] data-[state=active]:after:bg-[var(--accent)] cursor-pointer"
          >
            {m.inspector.tabRequest}
          </Tabs.Trigger>
          <Tabs.Trigger
            value="trace"
            className="relative pb-2.5 pt-1 text-[12.5px] font-medium text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] data-[state=active]:text-[var(--ink-primary)] data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[2px] data-[state=active]:after:bg-[var(--accent)] cursor-pointer"
          >
            {m.inspector.tabTrace}
          </Tabs.Trigger>
        </Tabs.List>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
          {!selectedTurn || !gauge ? (
            <p className="py-4 text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
              {m.inspector.empty}
            </p>
          ) : (
            <>
              <Tabs.Content value="memory" className="flex flex-col gap-5 outline-none">
                {/* Sweet-Spot Gauge (borderless tonal progress + 2-col metrics) */}
                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                      {m.inspector.contextBudget}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 font-mono text-[11.5px] font-medium ${
                        gauge.status === 'compacting'
                          ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
                          : gauge.status === 'approaching'
                            ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
                            : 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
                      }`}
                    >
                      {gauge.fillPercent}%
                    </span>
                  </div>

                  <div
                    role="progressbar"
                    aria-label={m.inspector.contextBudget}
                    aria-valuemin={0}
                    aria-valuemax={gauge.triggerThreshold}
                    aria-valuenow={gauge.estimatedInputTokens}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-field)]"
                  >
                    <div
                      className={`h-full rounded-full transition-[width] duration-200 ${gaugeColor}`}
                      style={{ inlineSize: `${gauge.fillPercent}%` }}
                    />
                  </div>

                  <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                    {m.inspector.usedOfTrigger(
                      gauge.estimatedInputTokens.toLocaleString(),
                      gauge.triggerThreshold.toLocaleString()
                    )}
                  </span>

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        {m.inspector.headroom}
                      </span>
                      <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                        {gauge.remainingHeadroom.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        {m.inspector.calibration}
                      </span>
                      <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                        {selectedTurn.calibrationFactor.toFixed(3)}
                      </span>
                    </div>
                  </div>
                </section>

                <div className="h-px bg-[var(--edge-whisper)]" />

                {/* 7-Slot Compaction Diff */}
                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                      {m.inspector.compactionHistory}
                    </span>
                    {compactionDiff && (
                      <span className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                        {m.inspector.compactionGen(
                          compactionDiff.previousGeneration,
                          compactionDiff.nextGeneration
                        )}
                      </span>
                    )}
                  </div>

                  {!latestCompaction || !compactionDiff ? (
                    <p className="text-[12.5px] text-[var(--ink-muted)]">
                      {m.inspector.noCompactions}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                        <span className="rounded-md bg-[var(--tone-emerald-soft)] px-1.5 py-0.5 text-[var(--tone-emerald)]">
                          +{compactionDiff.totalAdded}
                        </span>
                        <span className="rounded-md bg-[var(--tone-amber-soft)] px-1.5 py-0.5 text-[var(--tone-amber)]">
                          ~{compactionDiff.totalChanged}
                        </span>
                        <span className="rounded-md bg-[var(--tone-rose-soft)] px-1.5 py-0.5 text-[var(--tone-rose)]">
                          -{compactionDiff.totalRemoved}
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          {m.inspector.tokensSaved(
                            latestCompaction.beforeTokens.toLocaleString(),
                            latestCompaction.afterTokens.toLocaleString()
                          )}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1 font-mono text-[11.5px]">
                        <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                          {m.inspector.slotNames.goal}
                        </span>
                        {compactionDiff.slot1_goalAndHardConstraintsRef.added.map((line) => (
                          <span key={line} className="text-[var(--tone-emerald)]">
                            + {line}
                          </span>
                        ))}
                        {compactionDiff.slot1_goalAndHardConstraintsRef.removed.map((line) => (
                          <span key={line} className="text-[var(--tone-rose)]">
                            - {line}
                          </span>
                        ))}
                        {compactionDiff.slot1_goalAndHardConstraintsRef.added.length === 0 &&
                          compactionDiff.slot1_goalAndHardConstraintsRef.removed.length === 0 && (
                            <span className="text-[var(--ink-muted)]">
                              {m.inspector.preservedCount(
                                compactionDiff.slot1_goalAndHardConstraintsRef.unchangedCount
                              )}
                            </span>
                          )}
                      </div>

                      <div className="flex flex-col gap-1 font-mono text-[11.5px]">
                        <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                          {m.inspector.slotNames.files}
                        </span>
                        {compactionDiff.slot3_modifiedFilesLedger.added.map((entry) => (
                          <span key={entry.path} className="text-[var(--tone-emerald)]">
                            + {entry.path}: {entry.changeSummary}
                          </span>
                        ))}
                        {compactionDiff.slot3_modifiedFilesLedger.changed.map((entry) => (
                          <span key={entry.path} className="text-[var(--tone-amber)]">
                            ~ {entry.path}: {entry.after.changeSummary}
                          </span>
                        ))}
                      </div>

                      <div className="flex flex-col gap-1 font-mono text-[11.5px]">
                        <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                          {m.inspector.slotNames.focus}
                        </span>
                        <span className="text-[var(--ink-secondary)]">
                          {compactionDiff.slot6_currentActiveFocus.after}
                        </span>
                      </div>

                      <div className="flex flex-col gap-1 font-mono text-[11.5px]">
                        <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                          {m.inspector.slotNames.nextSteps}
                        </span>
                        {compactionDiff.slot7_pendingNextSteps.added.map((step) => (
                          <span key={step} className="text-[var(--tone-emerald)]">
                            + {step}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </Tabs.Content>

              <Tabs.Content value="request" className="flex flex-col gap-5 outline-none">
                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                      {m.inspector.cacheHit}
                    </span>
                    {cacheMetrics && (
                      <span
                        className={`rounded-md px-2 py-0.5 font-mono text-[11.5px] font-medium ${
                          cacheMetrics.cacheHitPercent >= 75
                            ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
                            : 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
                        }`}
                      >
                        {cacheMetrics.cacheHitPercent}%
                      </span>
                    )}
                  </div>

                  {cacheMetrics ? (
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {m.inspector.cacheRead}
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                          {cacheMetrics.cacheReadTokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {m.inspector.cacheWrite}
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                          {cacheMetrics.cacheWriteTokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {m.inspector.ttft}
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                          {cacheMetrics.ttftMs !== null ? `${cacheMetrics.ttftMs} ms` : '—'}
                        </span>
                      </div>
                      <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {m.inspector.outputTokens}
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                          {cacheMetrics.outputTokens.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <span className="text-[12.5px] text-[var(--ink-muted)]">—</span>
                  )}

                  {selectedTurn.cacheBreakpoints.length > 0 && (
                    <div className="flex flex-col gap-1.5 pt-1">
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        {m.inspector.breakpoints}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedTurn.cacheBreakpoints.map((bp) => (
                          <span
                            key={bp}
                            className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                          >
                            BP-{bp + 1}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </section>

                <div className="h-px bg-[var(--edge-whisper)]" />

                <section className="flex flex-col gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                    {m.inspector.rawRequest}
                  </span>
                  {selectedTurn.requestSnapshot ? (
                    <pre className="max-h-[290px] overflow-auto rounded-xl bg-[var(--surface-code)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                      {JSON.stringify(selectedTurn.requestSnapshot, null, 2)}
                    </pre>
                  ) : (
                    <p className="text-[12.5px] text-[var(--ink-muted)]">
                      {m.inspector.noRequestSnapshot}
                    </p>
                  )}
                </section>
              </Tabs.Content>

              <Tabs.Content value="trace" className="flex flex-col gap-2 outline-none">
                <span className="pb-1 text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {m.inspector.turnTimeline}
                </span>
                <div className="flex flex-col gap-1">
                  {sortedTurns.map((t) => {
                    const isSelected = t.id === selectedTurn.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onSelectTurn(t.id)}
                        className={`flex flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--surface-active)]'
                            : 'hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[12px] font-medium text-[var(--ink-primary)]">
                            #{t.turn} · {t.modelId}
                          </span>
                          {t.ttftMs !== undefined && (
                            <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                              {t.ttftMs}ms
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                          {t.estimatedInputTokens.toLocaleString()} in
                          {t.usage ? ` / ${t.usage.outputTokens.toLocaleString()} out` : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Tabs.Content>
            </>
          )}
        </div>
      </Tabs.Root>
    </aside>
  );
}
