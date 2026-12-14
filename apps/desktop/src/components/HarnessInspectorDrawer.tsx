import type { ModelProfile } from '@consumagent/protocol';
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
  turns: InspectorTurnTelemetry[];
  selectedTurnId?: string;
  compactions: InspectorCompactionRecord[];
  activeModel?: ModelProfile;
  onSelectTurn: (turnId: string) => void;
  onClose: () => void;
}

const BREAKPOINT_LABELS: Record<number, string> = {
  0: 'BP-1 Global Static',
  1: 'BP-2 Tier-0 Anchors & KB',
  2: 'BP-3 7-Slot State Card'
};

export function HarnessInspectorDrawer({
  turns,
  selectedTurnId,
  compactions,
  activeModel,
  onSelectTurn,
  onClose
}: HarnessInspectorDrawerProps) {
  const sortedTurns = [...turns].sort((a, b) => b.turn - a.turn);
  const selectedTurn =
    sortedTurns.find((t) => t.id === selectedTurnId) ?? sortedTurns[0];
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

  return (
    <aside className="wb-inspector" aria-label="Harness Runtime Inspector">
      <div className="card-header">
        <div className="stack-sm" style={{ gap: '2px' }}>
          <h2 className="section-title">Harness Runtime Inspector</h2>
          <span className="muted">Zero-black-box telemetry &amp; compaction audit</span>
        </div>
        <button type="button" className="btn" onClick={onClose} aria-label="Close inspector drawer">
          Hide
        </button>
      </div>

      {sortedTurns.length > 0 && (
        <div className="row-wrap">
          {sortedTurns.slice(0, 6).map((t) => (
            <button
              key={t.id}
              type="button"
              className={t.id === selectedTurn?.id ? 'btn btn-primary mono' : 'btn mono'}
              onClick={() => onSelectTurn(t.id)}
            >
              Turn #{t.turn}
            </button>
          ))}
        </div>
      )}

      {!selectedTurn || !gauge ? (
        <div className="card-subtle">
          <p className="secondary">
            No LLM turn telemetry captured for this agent yet. Send a turn or switch to an active
            agent to inspect sweet-spot fill, prefix cache efficiency, and raw redacted payloads.
          </p>
        </div>
      ) : (
        <>
          {/* 1. Live Sweet-Spot Fill Gauge */}
          <section className="card-subtle stack-sm">
            <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
              <h3 className="subsection-title">Sweet-Spot Fill Gauge</h3>
              <span
                className={
                  gauge.status === 'compacting'
                    ? 'pill pill-rose'
                    : gauge.status === 'approaching'
                      ? 'pill pill-amber'
                      : 'pill pill-emerald'
                }
              >
                {gauge.status} · {gauge.fillPercent}%
              </span>
            </div>

            <div
              className="gauge-track"
              role="progressbar"
              aria-label="Sweet-spot context budget fill"
              aria-valuemin={0}
              aria-valuemax={gauge.triggerThreshold}
              aria-valuenow={gauge.estimatedInputTokens}
            >
              <div
                className="gauge-fill"
                data-status={gauge.status}
                style={{ inlineSize: `${gauge.fillPercent}%` }}
              />
            </div>

            <div className="row-wrap mono" style={{ justifyContent: 'space-between', fontSize: '0.76rem' }}>
              <span>{gauge.estimatedInputTokens.toLocaleString()} est. in</span>
              <span>/ {gauge.triggerThreshold.toLocaleString()} trigger</span>
            </div>

            <div className="metric-grid">
              <div className="metric-tile">
                <span className="metric-label">Headroom</span>
                <span className="metric-value mono">
                  {gauge.remainingHeadroom.toLocaleString()}
                </span>
              </div>
              <div className="metric-tile">
                <span className="metric-label">EMA Calibration α</span>
                <span className="metric-value mono">
                  {selectedTurn.calibrationFactor.toFixed(3)}
                </span>
              </div>
            </div>
          </section>

          {/* 2. Prefix Cache Hit Rate & Latency */}
          <section className="card-subtle stack-sm">
            <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
              <h3 className="subsection-title">Prefix Cache &amp; Latency</h3>
              {cacheMetrics && (
                <span
                  className={
                    cacheMetrics.cacheHitPercent >= 75
                      ? 'pill pill-emerald mono'
                      : 'pill pill-amber mono'
                  }
                >
                  {cacheMetrics.cacheHitPercent}% hit
                </span>
              )}
            </div>

            {cacheMetrics ? (
              <>
                <div className="metric-grid">
                  <div className="metric-tile">
                    <span className="metric-label">Cache Read Tokens</span>
                    <span className="metric-value mono" style={{ color: 'var(--accent-emerald)' }}>
                      {cacheMetrics.cacheReadTokens.toLocaleString()}
                    </span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">Cache Write Tokens</span>
                    <span className="metric-value mono">
                      {cacheMetrics.cacheWriteTokens.toLocaleString()}
                    </span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">TTFT</span>
                    <span className="metric-value mono">
                      {cacheMetrics.ttftMs !== null ? `${cacheMetrics.ttftMs} ms` : '—'}
                    </span>
                  </div>
                  <div className="metric-tile">
                    <span className="metric-label">Output Tokens</span>
                    <span className="metric-value mono">
                      {cacheMetrics.outputTokens.toLocaleString()}
                    </span>
                  </div>
                </div>
                <span className="muted mono">{cacheMetrics.latencySummary}</span>
              </>
            ) : (
              <p className="muted">Waiting for turn.llm_response usage metrics...</p>
            )}
          </section>

          {/* 3. Raw Redacted Request Snapshot & Cache Breakpoints */}
          <section className="card-subtle stack-sm">
            <h3 className="subsection-title">Redacted Outbound Request Snapshot</h3>
            <div className="row-wrap">
              {selectedTurn.cacheBreakpoints.map((bp) => (
                <span key={bp} className="pill pill-cyan mono">
                  {BREAKPOINT_LABELS[bp] ?? `BP-${bp + 1}`}
                </span>
              ))}
            </div>
            {selectedTurn.requestSnapshot ? (
              <pre className="json-pre mono" style={{ maxBlockSize: '210px', overflowY: 'auto' }}>
                {JSON.stringify(selectedTurn.requestSnapshot, null, 2)}
              </pre>
            ) : (
              <p className="muted">No raw request snapshot attached to this turn.</p>
            )}
          </section>
        </>
      )}

      {/* 4. 7-Slot AnchoredStateCard Compaction Diff Inspector */}
      <section className="card-subtle stack-sm">
        <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
          <h3 className="subsection-title">7-Slot State Card Compaction Diff</h3>
          {compactionDiff && (
            <span className="pill pill-violet mono">
              Gen {compactionDiff.previousGeneration ?? 0} → {compactionDiff.nextGeneration}
            </span>
          )}
        </div>

        {!latestCompaction || !compactionDiff ? (
          <p className="muted">No Tier-2 compaction events recorded for this agent yet.</p>
        ) : (
          <div className="stack-sm">
            <div className="row-wrap mono" style={{ fontSize: '0.75rem' }}>
              <span className="pill pill-emerald">+{compactionDiff.totalAdded} added</span>
              <span className="pill pill-amber">~{compactionDiff.totalChanged} changed</span>
              <span className="pill pill-rose">-{compactionDiff.totalRemoved} removed</span>
              <span className="muted">
                {latestCompaction.beforeTokens.toLocaleString()} →{' '}
                {latestCompaction.afterTokens.toLocaleString()} tok
              </span>
            </div>

            <div className="slot-diff-block mono">
              <strong>Slot 1 · Goal &amp; Hard Constraints</strong>
              {compactionDiff.slot1_goalAndHardConstraintsRef.added.map((line) => (
                <span key={line} className="slot-diff-add">
                  + {line}
                </span>
              ))}
              {compactionDiff.slot1_goalAndHardConstraintsRef.removed.map((line) => (
                <span key={line} className="slot-diff-rem">
                  - {line}
                </span>
              ))}
              {compactionDiff.slot1_goalAndHardConstraintsRef.added.length === 0 &&
                compactionDiff.slot1_goalAndHardConstraintsRef.removed.length === 0 && (
                  <span className="muted">
                    {compactionDiff.slot1_goalAndHardConstraintsRef.unchangedCount} preserved verbatim
                  </span>
                )}
            </div>

            <div className="slot-diff-block mono">
              <strong>Slot 2 · Architectural Consensus</strong>
              {compactionDiff.slot2_architecturalConsensus.added.map((line) => (
                <span key={line} className="slot-diff-add">
                  + {line}
                </span>
              ))}
              {compactionDiff.slot2_architecturalConsensus.removed.map((line) => (
                <span key={line} className="slot-diff-rem">
                  - {line}
                </span>
              ))}
            </div>

            <div className="slot-diff-block mono">
              <strong>Slot 3 · Modified Files Ledger</strong>
              {compactionDiff.slot3_modifiedFilesLedger.added.map((entry) => (
                <span key={entry.path} className="slot-diff-add">
                  + {entry.path}: {entry.changeSummary}
                </span>
              ))}
              {compactionDiff.slot3_modifiedFilesLedger.changed.map((entry) => (
                <span key={entry.path} className="slot-diff-chg">
                  ~ {entry.path}: {entry.after.changeSummary}
                </span>
              ))}
              {compactionDiff.slot3_modifiedFilesLedger.removed.map((entry) => (
                <span key={entry.path} className="slot-diff-rem">
                  - {entry.path}
                </span>
              ))}
            </div>

            <div className="slot-diff-block mono">
              <strong>Slot 4 · Ruled-Out Hypotheses &amp; Fixes</strong>
              {compactionDiff.slot4_ruledOutHypothesesAndFixes.added.map((entry) => (
                <span key={entry.issue} className="slot-diff-add">
                  + {entry.issue} → {entry.rootCauseOrResolution}
                </span>
              ))}
              {compactionDiff.slot4_ruledOutHypothesesAndFixes.changed.map((entry) => (
                <span key={entry.issue} className="slot-diff-chg">
                  ~ {entry.issue} → {entry.after.rootCauseOrResolution}
                </span>
              ))}
            </div>

            <div className="slot-diff-block mono">
              <strong>Slot 5 · Key User Directives (Verbatim)</strong>
              <span className="muted">
                {compactionDiff.slot5_keyUserDirectivesVerbatim.unchangedCount} anchored verbatim
              </span>
            </div>

            <div className="slot-diff-block mono">
              <strong>Slot 6 · Current Active Focus</strong>
              {compactionDiff.slot6_currentActiveFocus.changed ? (
                <>
                  {compactionDiff.slot6_currentActiveFocus.before && (
                    <span className="slot-diff-rem">
                      - {compactionDiff.slot6_currentActiveFocus.before}
                    </span>
                  )}
                  <span className="slot-diff-add">
                    + {compactionDiff.slot6_currentActiveFocus.after}
                  </span>
                </>
              ) : (
                <span className="muted">{compactionDiff.slot6_currentActiveFocus.after}</span>
              )}
            </div>

            <div className="slot-diff-block mono">
              <strong>Slot 7 · Pending Next Steps</strong>
              {compactionDiff.slot7_pendingNextSteps.added.map((step) => (
                <span key={step} className="slot-diff-add">
                  + {step}
                </span>
              ))}
              {compactionDiff.slot7_pendingNextSteps.removed.map((step) => (
                <span key={step} className="slot-diff-rem">
                  - {step}
                </span>
              ))}
            </div>
          </div>
        )}
      </section>
    </aside>
  );
}
