import { useEffect, useMemo, useRef, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { Check, Copy, X } from '@phosphor-icons/react';
import type { ModelProfile } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import type {
  InspectorCompactionRecord,
  InspectorTurnTelemetry
} from '../state/demo-data';
import {
  computeCacheHitMetrics,
  computeSessionEstimatedCost,
  computeStateCardDiff,
  computeSweetSpotGauge,
  computeTurnEstimatedCost,
  formatUsdCost,
  type StringSlotDiff
} from '../state/inspector-metrics';
import { SelectMenu } from './ui/SelectMenu';

export interface HarnessInspectorDrawerProps {
  locale: EffectiveLocale;
  turns: InspectorTurnTelemetry[];
  selectedTurnId?: string;
  compactions: InspectorCompactionRecord[];
  activeModel?: ModelProfile;
  onSelectTurn: (turnId: string) => void;
  onClose: () => void;
  /** When true, omits outer <aside> and 40px header so it embeds inside RightWorkbenchDrawer. */
  embedded?: boolean;
}

type InspectorTab = 'memory' | 'request' | 'trace';

const REQUEST_JSON_PREVIEW_MAX_CHARS = 64 * 1024;

function formatTurnTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch {
    return '';
  }
}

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
  const isZh = locale === 'zh-CN';
  const [activeTab, setActiveTab] = useState<InspectorTab>('memory');
  const [selectedCompactionId, setSelectedCompactionId] = useState<string>('');
  const [copiedJson, setCopiedJson] = useState(false);
  const [showFullRequestJson, setShowFullRequestJson] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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

  useEffect(() => {
    setShowFullRequestJson(false);
  }, [selectedTurn?.id]);

  // PERF-02: only serialize the raw request snapshot when the Request tab is actually visible.
  const requestJson = useMemo(() => {
    if (activeTab !== 'request' || !selectedTurn?.requestSnapshot) {
      return '';
    }
    return JSON.stringify(selectedTurn.requestSnapshot, null, 2);
  }, [activeTab, selectedTurn?.requestSnapshot]);

  const isRequestTruncated = requestJson.length > REQUEST_JSON_PREVIEW_MAX_CHARS;
  const displayedRequestJson =
    isRequestTruncated && !showFullRequestJson
      ? `${requestJson.slice(0, REQUEST_JSON_PREVIEW_MAX_CHARS)}\n…`
      : requestJson;
  const requestSizeLabel = `${Math.max(1, Math.round(requestJson.length / 1024))} KB`;

  const handleCopyJson = () => {
    if (!requestJson || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(requestJson)
      .then(() => {
        setCopiedJson(true);
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedJson(false);
        }, 1600);
      })
      .catch(() => {
        // Ignore clipboard errors in restricted WebViews.
      });
  };

  const gaugeColor =
    gauge?.status === 'compacting'
      ? 'bg-[var(--tone-rose)]'
      : gauge?.status === 'approaching'
        ? 'bg-[var(--tone-amber)]'
        : 'bg-[var(--accent)]';

  const renderStringSlot = (label: string, diff: StringSlotDiff) => {
    if (diff.added.length === 0 && diff.removed.length === 0 && diff.unchangedCount === 0) {
      return null;
    }
    return (
      <div className="flex flex-col gap-1 font-mono text-[11.5px]">
        <span className="font-sans font-semibold text-[var(--ink-secondary)]">{label}</span>
        {diff.added.map((line, idx) => (
          <span key={`add-${idx}-${line}`} className="text-[var(--tone-emerald)] break-words">
            + {line}
          </span>
        ))}
        {diff.removed.map((line, idx) => (
          <span key={`rem-${idx}-${line}`} className="text-[var(--tone-rose)] break-words">
            - {line}
          </span>
        ))}
        {diff.added.length === 0 && diff.removed.length === 0 && (
          <span className="text-[var(--ink-muted)]">
            {m.inspector.preservedCount(diff.unchangedCount)}
          </span>
        )}
      </div>
    );
  };

  const bodyContent = (
    <>
      <div className={`flex items-center justify-between gap-2 px-4 pb-2 ${embedded ? 'pt-2.5' : ''}`}>
        <p className="text-[11.5px] text-[var(--ink-muted)] truncate">{m.inspector.subtitle}</p>
        {selectedTurn && sortedTurns.length > 1 && (
          <span className="shrink-0 rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
            {m.inspector.inspectingTurnBadge(selectedTurnSeq)}
          </span>
        )}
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
                    {gauge.overflowTokens > 0 ? (
                      <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2">
                        <span className="text-[11px] text-[var(--tone-rose)]">
                          {m.inspector.overflowLabel}
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-[var(--tone-rose)]">
                          +{gauge.overflowTokens.toLocaleString()}
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                        <span className="text-[11px] text-[var(--ink-muted)]">
                          {m.inspector.headroom}
                        </span>
                        <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                          {gauge.remainingHeadroom.toLocaleString()}
                        </span>
                      </div>
                    )}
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

                {/* Complete 7-Slot Compaction Diff + History Selector */}
                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                      {m.inspector.compactionHistory}
                    </span>
                    {compactionDiff && sortedCompactions.length <= 1 && (
                      <span className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                        {m.inspector.compactionGen(
                          compactionDiff.previousGeneration,
                          compactionDiff.nextGeneration
                        )}
                      </span>
                    )}
                  </div>

                  {sortedCompactions.length > 1 && selectedCompaction && (
                    <SelectMenu
                      ariaLabel={m.inspector.compactionHistoryLabel}
                      value={selectedCompaction.id}
                      options={sortedCompactions.map((cmp) => ({
                        value: cmp.id,
                        label: `${m.inspector.compactionGen(
                          cmp.previousStateCard?.compactionGeneration ?? null,
                          cmp.stateCard.compactionGeneration
                        )} · ${formatTurnTime(cmp.timestamp)}`
                      }))}
                      onChange={setSelectedCompactionId}
                    />
                  )}

                  {!selectedCompaction || !compactionDiff ? (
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
                            selectedCompaction.beforeTokens.toLocaleString(),
                            selectedCompaction.afterTokens.toLocaleString()
                          )}
                        </span>
                      </div>

                      {/* Slot 1: Goal & Hard Constraints */}
                      {renderStringSlot(
                        m.inspector.slotNames.goal,
                        compactionDiff.slot1_goalAndHardConstraintsRef
                      )}

                      {/* Slot 2: Architectural Consensus */}
                      {renderStringSlot(
                        m.inspector.slotNames.consensus,
                        compactionDiff.slot2_architecturalConsensus
                      )}

                      {/* Slot 3: Modified Files Ledger */}
                      {(compactionDiff.slot3_modifiedFilesLedger.added.length > 0 ||
                        compactionDiff.slot3_modifiedFilesLedger.changed.length > 0 ||
                        compactionDiff.slot3_modifiedFilesLedger.removed.length > 0 ||
                        compactionDiff.slot3_modifiedFilesLedger.unchangedCount > 0) && (
                        <div className="flex flex-col gap-1 font-mono text-[11.5px]">
                          <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                            {m.inspector.slotNames.files}
                          </span>
                          {compactionDiff.slot3_modifiedFilesLedger.added.map((entry) => (
                            <span key={`add-${entry.path}`} className="text-[var(--tone-emerald)] break-words">
                              + {entry.path}: {entry.changeSummary}
                            </span>
                          ))}
                          {compactionDiff.slot3_modifiedFilesLedger.changed.map((entry) => (
                            <span key={`chg-${entry.path}`} className="text-[var(--tone-amber)] break-words">
                              ~ {entry.path}: {entry.after.changeSummary}
                            </span>
                          ))}
                          {compactionDiff.slot3_modifiedFilesLedger.removed.map((entry) => (
                            <span key={`rem-${entry.path}`} className="text-[var(--tone-rose)] break-words">
                              - {entry.path}: {entry.changeSummary}
                            </span>
                          ))}
                          {compactionDiff.slot3_modifiedFilesLedger.added.length === 0 &&
                            compactionDiff.slot3_modifiedFilesLedger.changed.length === 0 &&
                            compactionDiff.slot3_modifiedFilesLedger.removed.length === 0 && (
                              <span className="text-[var(--ink-muted)]">
                                {m.inspector.preservedCount(
                                  compactionDiff.slot3_modifiedFilesLedger.unchangedCount
                                )}
                              </span>
                            )}
                        </div>
                      )}

                      {/* Slot 4: Ruled-Out Hypotheses & Fixes */}
                      {(compactionDiff.slot4_ruledOutHypothesesAndFixes.added.length > 0 ||
                        compactionDiff.slot4_ruledOutHypothesesAndFixes.changed.length > 0 ||
                        compactionDiff.slot4_ruledOutHypothesesAndFixes.removed.length > 0 ||
                        compactionDiff.slot4_ruledOutHypothesesAndFixes.unchangedCount > 0) && (
                        <div className="flex flex-col gap-1 font-mono text-[11.5px]">
                          <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                            {m.inspector.slotNames.hypotheses}
                          </span>
                          {compactionDiff.slot4_ruledOutHypothesesAndFixes.added.map((entry) => (
                            <span key={`add-${entry.issue}`} className="text-[var(--tone-emerald)] break-words">
                              + {entry.issue}: {entry.rootCauseOrResolution}
                            </span>
                          ))}
                          {compactionDiff.slot4_ruledOutHypothesesAndFixes.changed.map((entry) => (
                            <span key={`chg-${entry.issue}`} className="text-[var(--tone-amber)] break-words">
                              ~ {entry.issue}: {entry.after.rootCauseOrResolution}
                            </span>
                          ))}
                          {compactionDiff.slot4_ruledOutHypothesesAndFixes.removed.map((entry) => (
                            <span key={`rem-${entry.issue}`} className="text-[var(--tone-rose)] break-words">
                              - {entry.issue}: {entry.rootCauseOrResolution}
                            </span>
                          ))}
                          {compactionDiff.slot4_ruledOutHypothesesAndFixes.added.length === 0 &&
                            compactionDiff.slot4_ruledOutHypothesesAndFixes.changed.length === 0 &&
                            compactionDiff.slot4_ruledOutHypothesesAndFixes.removed.length === 0 && (
                              <span className="text-[var(--ink-muted)]">
                                {m.inspector.preservedCount(
                                  compactionDiff.slot4_ruledOutHypothesesAndFixes.unchangedCount
                                )}
                              </span>
                            )}
                        </div>
                      )}

                      {/* Slot 5: Key User Directives Verbatim */}
                      {renderStringSlot(
                        m.inspector.slotNames.directives,
                        compactionDiff.slot5_keyUserDirectivesVerbatim
                      )}

                      {/* Slot 6: Current Active Focus */}
                      <div className="flex flex-col gap-1 font-mono text-[11.5px]">
                        <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                          {m.inspector.slotNames.focus}
                        </span>
                        {compactionDiff.slot6_currentActiveFocus.changed &&
                          compactionDiff.slot6_currentActiveFocus.before && (
                            <span className="text-[var(--tone-rose)] break-words">
                              - {compactionDiff.slot6_currentActiveFocus.before}
                            </span>
                          )}
                        <span
                          className={`break-words ${
                            compactionDiff.slot6_currentActiveFocus.changed
                              ? 'text-[var(--tone-emerald)]'
                              : 'text-[var(--ink-secondary)]'
                          }`}
                        >
                          {compactionDiff.slot6_currentActiveFocus.changed ? '+ ' : ''}
                          {compactionDiff.slot6_currentActiveFocus.after}
                        </span>
                      </div>

                      {/* Slot 7: Pending Next Steps */}
                      {renderStringSlot(
                        m.inspector.slotNames.nextSteps,
                        compactionDiff.slot7_pendingNextSteps
                      )}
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
                      {cacheMetrics.reasoningTokens > 0 && (
                        <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            {m.inspector.reasoningTokensLabel}
                          </span>
                          <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                            {cacheMetrics.reasoningTokens.toLocaleString()}
                          </span>
                        </div>
                      )}
                      {selectedTurn.totalLatencyMs !== undefined && (
                        <div className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2">
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            {m.inspector.latencyLabel}
                          </span>
                          <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                            {Math.round(selectedTurn.totalLatencyMs).toLocaleString()} ms
                          </span>
                        </div>
                      )}
                      {turnCost && (
                        <div
                          data-testid="inspector-turn-cost"
                          className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2"
                        >
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            {isZh ? '本轮估算费用' : 'Est. turn cost'}
                          </span>
                          <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                            {formatUsdCost(turnCost.totalCostUsd)}
                          </span>
                          {turnCost.cacheSavingsUsd > 0 && (
                            <span className="font-mono text-[10.5px] text-[var(--tone-emerald)]">
                              {isZh
                                ? `缓存省 ${formatUsdCost(turnCost.cacheSavingsUsd)}`
                                : `-${formatUsdCost(turnCost.cacheSavingsUsd)} cache`}
                            </span>
                          )}
                        </div>
                      )}
                      {sessionCost && (
                        <div
                          data-testid="inspector-session-cost"
                          className="flex flex-col gap-0.5 rounded-lg bg-[var(--surface-field)] px-3 py-2"
                        >
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            {isZh ? '会话累计估算' : 'Est. session cost'}
                          </span>
                          <span className="font-mono text-[13px] font-semibold text-[var(--ink-primary)]">
                            {formatUsdCost(sessionCost.totalCostUsd)}
                          </span>
                          <span
                            className={`font-mono text-[10.5px] ${
                              sessionCost.cacheSavingsUsd > 0
                                ? 'text-[var(--tone-emerald)]'
                                : 'text-[var(--ink-muted)]'
                            }`}
                          >
                            {sessionCost.cacheSavingsUsd > 0
                              ? isZh
                                ? `累计省 ${formatUsdCost(sessionCost.cacheSavingsUsd)}`
                                : `-${formatUsdCost(sessionCost.cacheSavingsUsd)} saved`
                              : isZh
                                ? `${sessionCost.pricedTurnCount} 轮累计`
                                : `${sessionCost.pricedTurnCount} ${sessionCost.pricedTurnCount === 1 ? 'turn' : 'turns'}`}
                          </span>
                        </div>
                      )}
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
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                      {m.inspector.rawRequest}
                    </span>
                    {requestJson && (
                      <div className="flex items-center gap-1">
                        {isRequestTruncated && (
                          <button
                            type="button"
                            onClick={() => setShowFullRequestJson((prev) => !prev)}
                            className="rounded-md bg-[var(--surface-field)] px-2 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                          >
                            {showFullRequestJson
                              ? m.inspector.collapseJson
                              : m.inspector.expandFullJson(requestSizeLabel)}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleCopyJson}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                        >
                          {copiedJson ? (
                            <Check size={12} weight="bold" aria-hidden="true" />
                          ) : (
                            <Copy size={12} weight="regular" aria-hidden="true" />
                          )}
                          <span>
                            {copiedJson
                              ? m.inspector.copiedJson
                              : isRequestTruncated
                                ? m.inspector.copyFullJson
                                : m.inspector.copyJson}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                  {requestJson ? (
                    <pre className="max-h-[420px] overflow-auto rounded-xl bg-[var(--surface-code)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                      {displayedRequestJson}
                    </pre>
                  ) : (
                    <p className="text-[12.5px] text-[var(--ink-muted)]">
                      {m.inspector.noRequestSnapshot}
                    </p>
                  )}
                </section>
              </Tabs.Content>

              <Tabs.Content value="trace" className="flex flex-col gap-2 outline-none">
                <div className="flex items-center justify-between gap-2 pb-1">
                  <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                    {m.inspector.turnTimeline}
                  </span>
                  {sessionCost && (
                    <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                      {isZh
                        ? `累计估算 ${formatUsdCost(sessionCost.totalCostUsd)}`
                        : `Est. ${formatUsdCost(sessionCost.totalCostUsd)}`}
                    </span>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  {sortedTurns.map((t) => {
                    const isSelected = t.id === selectedTurn.id;
                    const seq = callSeqById.get(t.id) ?? t.turn;
                    const timeStr = formatTurnTime(t.timestamp);
                    const rowCost = computeTurnEstimatedCost(
                      t.usage,
                      activeModel?.pricingPerMillion
                    );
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
                          <span className="truncate font-mono text-[12px] font-medium text-[var(--ink-primary)]">
                            {m.inspector.turnLabel(seq)} · {t.modelId}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)]">
                            {t.ttftMs !== undefined ? `${t.ttftMs}ms` : timeStr}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[var(--ink-muted)]">
                          <span>
                            {t.estimatedInputTokens.toLocaleString()} {m.inspector.tokensIn}
                            {t.usage
                              ? ` / ${t.usage.outputTokens.toLocaleString()} ${m.inspector.tokensOut}`
                              : ''}
                            {rowCost ? ` · ${formatUsdCost(rowCost.totalCostUsd)}` : ''}
                          </span>
                          {t.ttftMs !== undefined && timeStr && <span>{timeStr}</span>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </Tabs.Content>
            </>
          )}
        </div>
      </Tabs.Root>
    </>
  );

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-rail)]">
        {bodyContent}
      </div>
    );
  }

  return (
    <aside
      aria-label={m.inspector.title}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--surface-rail)]"
    >
      {/* Header matching 40px macOS Overlay top chrome height & drag region */}
      <div className="fg-drag-region flex h-[40px] shrink-0 items-center justify-between gap-2 px-4">
        <h2 className="pointer-events-none truncate text-[13px] font-semibold text-[var(--ink-primary)]">
          {m.inspector.title}
        </h2>
        <button
          type="button"
          aria-label={m.common.close}
          onClick={onClose}
          className="fg-no-drag inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <X size={15} weight="regular" aria-hidden="true" />
        </button>
      </div>
      {bodyContent}
    </aside>
  );
}
