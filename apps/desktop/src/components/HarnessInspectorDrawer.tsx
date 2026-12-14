import { useState } from 'react';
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

  return (
    <aside className="fg-inspector" aria-label={m.inspector.title}>
      <div className="fg-inspector-header">
        <div className="fg-stack-sm" style={{ gap: '2px' }}>
          <strong style={{ fontSize: '13.5px', fontWeight: 600 }}>{m.inspector.title}</strong>
          <span className="fg-muted" style={{ fontSize: '11.5px' }}>
            {m.inspector.subtitle}
          </span>
        </div>
        <button
          type="button"
          className="fg-icon-btn"
          aria-label={m.common.close}
          onClick={onClose}
        >
          ✕
        </button>
      </div>

      <div className="fg-inspector-tabs" role="tablist" aria-label={m.inspector.title}>
        <button
          type="button"
          role="tab"
          className="fg-tab-underline"
          aria-selected={activeTab === 'memory'}
          onClick={() => setActiveTab('memory')}
        >
          {m.inspector.tabMemory}
        </button>
        <button
          type="button"
          role="tab"
          className="fg-tab-underline"
          aria-selected={activeTab === 'request'}
          onClick={() => setActiveTab('request')}
        >
          {m.inspector.tabRequest}
        </button>
        <button
          type="button"
          role="tab"
          className="fg-tab-underline"
          aria-selected={activeTab === 'trace'}
          onClick={() => setActiveTab('trace')}
        >
          {m.inspector.tabTrace}
        </button>
      </div>

      <div className="fg-inspector-scroll">
        {!selectedTurn || !gauge ? (
          <div className="fg-panel-card">
            <p className="fg-secondary">{m.inspector.empty}</p>
          </div>
        ) : (
          <>
            {activeTab === 'memory' && (
              <>
                <section className="fg-panel-card">
                  <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: '12.5px' }}>{m.inspector.contextBudget}</strong>
                    <span
                      className="fg-subtle-tag mono"
                      data-tone={
                        gauge.status === 'compacting'
                          ? 'rose'
                          : gauge.status === 'approaching'
                            ? 'amber'
                            : 'emerald'
                      }
                    >
                      {gauge.fillPercent}%
                    </span>
                  </div>

                  <div
                    className="fg-gauge-track"
                    role="progressbar"
                    aria-label={m.inspector.contextBudget}
                    aria-valuemin={0}
                    aria-valuemax={gauge.triggerThreshold}
                    aria-valuenow={gauge.estimatedInputTokens}
                  >
                    <div
                      className="fg-gauge-fill"
                      data-status={gauge.status}
                      style={{ inlineSize: `${gauge.fillPercent}%` }}
                    />
                  </div>

                  <span className="fg-muted mono" style={{ fontSize: '11.5px' }}>
                    {m.inspector.usedOfTrigger(
                      gauge.estimatedInputTokens.toLocaleString(),
                      gauge.triggerThreshold.toLocaleString()
                    )}
                  </span>

                  <div className="fg-kv-grid">
                    <div className="fg-kv-cell">
                      <span className="fg-kv-label">{m.inspector.headroom}</span>
                      <span className="fg-kv-value mono">
                        {gauge.remainingHeadroom.toLocaleString()}
                      </span>
                    </div>
                    <div className="fg-kv-cell">
                      <span className="fg-kv-label">{m.inspector.calibration}</span>
                      <span className="fg-kv-value mono">
                        {selectedTurn.calibrationFactor.toFixed(3)}
                      </span>
                    </div>
                  </div>
                </section>

                <section className="fg-panel-card">
                  <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: '12.5px' }}>{m.inspector.compactionHistory}</strong>
                    {compactionDiff && (
                      <span className="fg-subtle-tag mono">
                        {m.inspector.compactionGen(
                          compactionDiff.previousGeneration,
                          compactionDiff.nextGeneration
                        )}
                      </span>
                    )}
                  </div>

                  {!latestCompaction || !compactionDiff ? (
                    <p className="fg-muted">{m.inspector.noCompactions}</p>
                  ) : (
                    <div className="fg-stack-sm" style={{ gap: '8px' }}>
                      <div className="fg-row mono" style={{ fontSize: '11.5px' }}>
                        <span className="fg-subtle-tag" data-tone="emerald">
                          +{compactionDiff.totalAdded}
                        </span>
                        <span className="fg-subtle-tag" data-tone="amber">
                          ~{compactionDiff.totalChanged}
                        </span>
                        <span className="fg-subtle-tag" data-tone="rose">
                          -{compactionDiff.totalRemoved}
                        </span>
                        <span className="fg-muted">
                          {m.inspector.tokensSaved(
                            latestCompaction.beforeTokens.toLocaleString(),
                            latestCompaction.afterTokens.toLocaleString()
                          )}
                        </span>
                      </div>

                      <div className="fg-stack-sm mono" style={{ fontSize: '11.5px' }}>
                        <span style={{ fontWeight: 600 }}>{m.inspector.slotNames.goal}</span>
                        {compactionDiff.slot1_goalAndHardConstraintsRef.added.map((line) => (
                          <span key={line} className="fg-stat-add">
                            + {line}
                          </span>
                        ))}
                        {compactionDiff.slot1_goalAndHardConstraintsRef.removed.map((line) => (
                          <span key={line} className="fg-stat-del">
                            - {line}
                          </span>
                        ))}
                        {compactionDiff.slot1_goalAndHardConstraintsRef.added.length === 0 &&
                          compactionDiff.slot1_goalAndHardConstraintsRef.removed.length === 0 && (
                            <span className="fg-muted">
                              {m.inspector.preservedCount(
                                compactionDiff.slot1_goalAndHardConstraintsRef.unchangedCount
                              )}
                            </span>
                          )}
                      </div>

                      <div className="fg-stack-sm mono" style={{ fontSize: '11.5px' }}>
                        <span style={{ fontWeight: 600 }}>{m.inspector.slotNames.files}</span>
                        {compactionDiff.slot3_modifiedFilesLedger.added.map((entry) => (
                          <span key={entry.path} className="fg-stat-add">
                            + {entry.path}: {entry.changeSummary}
                          </span>
                        ))}
                        {compactionDiff.slot3_modifiedFilesLedger.changed.map((entry) => (
                          <span key={entry.path} style={{ color: 'var(--tone-amber)' }}>
                            ~ {entry.path}: {entry.after.changeSummary}
                          </span>
                        ))}
                      </div>

                      <div className="fg-stack-sm mono" style={{ fontSize: '11.5px' }}>
                        <span style={{ fontWeight: 600 }}>{m.inspector.slotNames.focus}</span>
                        <span className="fg-secondary">
                          {compactionDiff.slot6_currentActiveFocus.after}
                        </span>
                      </div>

                      <div className="fg-stack-sm mono" style={{ fontSize: '11.5px' }}>
                        <span style={{ fontWeight: 600 }}>{m.inspector.slotNames.nextSteps}</span>
                        {compactionDiff.slot7_pendingNextSteps.added.map((step) => (
                          <span key={step} className="fg-stat-add">
                            + {step}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}

            {activeTab === 'request' && (
              <>
                <section className="fg-panel-card">
                  <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: '12.5px' }}>{m.inspector.cacheHit}</strong>
                    {cacheMetrics && (
                      <span
                        className="fg-subtle-tag mono"
                        data-tone={cacheMetrics.cacheHitPercent >= 75 ? 'emerald' : 'amber'}
                      >
                        {cacheMetrics.cacheHitPercent}%
                      </span>
                    )}
                  </div>

                  {cacheMetrics ? (
                    <div className="fg-kv-grid">
                      <div className="fg-kv-cell">
                        <span className="fg-kv-label">{m.inspector.cacheRead}</span>
                        <span className="fg-kv-value mono">
                          {cacheMetrics.cacheReadTokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="fg-kv-cell">
                        <span className="fg-kv-label">{m.inspector.cacheWrite}</span>
                        <span className="fg-kv-value mono">
                          {cacheMetrics.cacheWriteTokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="fg-kv-cell">
                        <span className="fg-kv-label">{m.inspector.ttft}</span>
                        <span className="fg-kv-value mono">
                          {cacheMetrics.ttftMs !== null ? `${cacheMetrics.ttftMs} ms` : '—'}
                        </span>
                      </div>
                      <div className="fg-kv-cell">
                        <span className="fg-kv-label">{m.inspector.outputTokens}</span>
                        <span className="fg-kv-value mono">
                          {cacheMetrics.outputTokens.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className="fg-muted">—</p>
                  )}

                  {selectedTurn.cacheBreakpoints.length > 0 && (
                    <div className="fg-stack-sm" style={{ gap: '4px' }}>
                      <span className="fg-kv-label">{m.inspector.breakpoints}</span>
                      <div className="fg-row" style={{ gap: '4px' }}>
                        {selectedTurn.cacheBreakpoints.map((bp) => (
                          <span key={bp} className="fg-subtle-tag mono">
                            BP-{bp + 1}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </section>

                <section className="fg-panel-card">
                  <strong style={{ fontSize: '12.5px' }}>{m.inspector.rawRequest}</strong>
                  {selectedTurn.requestSnapshot ? (
                    <pre
                      className="mono"
                      style={{
                        fontSize: '11.5px',
                        lineHeight: 1.45,
                        background: 'var(--bg-inset)',
                        padding: '10px',
                        borderRadius: '6px',
                        maxBlockSize: '280px',
                        overflow: 'auto',
                        color: 'var(--text-secondary)'
                      }}
                    >
                      {JSON.stringify(selectedTurn.requestSnapshot, null, 2)}
                    </pre>
                  ) : (
                    <p className="fg-muted">{m.inspector.noRequestSnapshot}</p>
                  )}
                </section>
              </>
            )}

            {activeTab === 'trace' && (
              <section className="fg-panel-card">
                <strong style={{ fontSize: '12.5px' }}>{m.inspector.turnTimeline}</strong>
                <div className="fg-stack-sm">
                  {sortedTurns.map((t) => {
                    const isSelected = t.id === selectedTurn.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className="fg-task-item"
                        style={{
                          textAlign: 'start',
                          cursor: 'pointer',
                          borderColor: isSelected ? 'var(--accent)' : undefined
                        }}
                        onClick={() => onSelectTurn(t.id)}
                      >
                        <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                          <strong className="mono" style={{ fontSize: '12px' }}>
                            #{t.turn} · {t.modelId}
                          </strong>
                          <span className="fg-muted mono" style={{ fontSize: '11.5px' }}>
                            {t.ttftMs !== undefined ? `${t.ttftMs}ms` : ''}
                          </span>
                        </div>
                        <span className="fg-muted mono" style={{ fontSize: '11.5px' }}>
                          {t.estimatedInputTokens.toLocaleString()} in
                          {t.usage ? ` / ${t.usage.outputTokens.toLocaleString()} out` : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
