import { useMemo, useState } from 'react';
import { Code } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { StateCardDiff, StringSlotDiff } from '../../state/inspector-metrics';
import type { InspectorCompactionRecord } from '../../state/workbench-types';
import { SelectMenu } from '../ui/SelectMenu';
import { formatTurnTime } from './types';

export interface CompactionHistorySectionProps {
  locale: EffectiveLocale;
  sortedCompactions: readonly InspectorCompactionRecord[];
  selectedCompaction?: InspectorCompactionRecord;
  compactionDiff?: StateCardDiff;
  onSelectCompaction: (id: string) => void;
}

export function CompactionHistorySection({
  locale,
  sortedCompactions,
  selectedCompaction,
  compactionDiff,
  onSelectCompaction
}: CompactionHistorySectionProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';
  const [showRawPayload, setShowRawPayload] = useState(false);

  const rawStateCardJson = useMemo(() => {
    if (!showRawPayload || !selectedCompaction) {
      return '';
    }
    return JSON.stringify(selectedCompaction.stateCard, null, 2);
  }, [showRawPayload, selectedCompaction]);

  const renderStringSlot = (label: string, diff: StringSlotDiff) => {
    if (diff.added.length === 0 && diff.removed.length === 0 && diff.unchangedCount === 0) {
      return null;
    }
    return (
      <div className="flex flex-col gap-1 font-mono text-[11.5px]">
        <span className="font-sans font-semibold text-[var(--ink-secondary)]">{label}</span>
        {diff.added.map((line, idx) => (
          <span key={`add-${idx}-${line}`} className="break-words text-[var(--tone-emerald)]">
            + {line}
          </span>
        ))}
        {diff.removed.map((line, idx) => (
          <span key={`rem-${idx}-${line}`} className="break-words text-[var(--tone-rose)]">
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

  return (
    <section
      data-testid="inspector-compaction-history-section"
      className="flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
          {m.inspector.compactionHistory}
        </span>
        <div className="flex items-center gap-1.5">
          {compactionDiff && sortedCompactions.length <= 1 && (
            <span className="rounded-md bg-[var(--surface-field)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
              {m.inspector.compactionGen(
                compactionDiff.previousGeneration,
                compactionDiff.nextGeneration
              )}
            </span>
          )}
          {selectedCompaction && (
            <button
              type="button"
              aria-expanded={showRawPayload}
              onClick={() => setShowRawPayload((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <Code size={12} weight="regular" aria-hidden="true" />
              <span>{showRawPayload ? (isZh ? '隐藏原文' : 'Hide JSON') : isZh ? '原始 JSON' : 'Raw JSON'}</span>
            </button>
          )}
        </div>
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
          onChange={onSelectCompaction}
        />
      )}

      {!selectedCompaction || !compactionDiff ? (
        <p className="text-[12.5px] text-[var(--ink-muted)]">{m.inspector.noCompactions}</p>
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

          {renderStringSlot(
            m.inspector.slotNames.goal,
            compactionDiff.slot1_goalAndHardConstraintsRef
          )}

          {renderStringSlot(
            m.inspector.slotNames.consensus,
            compactionDiff.slot2_architecturalConsensus
          )}

          {(compactionDiff.slot3_modifiedFilesLedger.added.length > 0 ||
            compactionDiff.slot3_modifiedFilesLedger.changed.length > 0 ||
            compactionDiff.slot3_modifiedFilesLedger.removed.length > 0 ||
            compactionDiff.slot3_modifiedFilesLedger.unchangedCount > 0) && (
            <div className="flex flex-col gap-1 font-mono text-[11.5px]">
              <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                {m.inspector.slotNames.files}
              </span>
              {compactionDiff.slot3_modifiedFilesLedger.added.map((entry) => (
                <span key={`add-${entry.path}`} className="break-words text-[var(--tone-emerald)]">
                  + {entry.path}: {entry.changeSummary}
                </span>
              ))}
              {compactionDiff.slot3_modifiedFilesLedger.changed.map((entry) => (
                <span key={`chg-${entry.path}`} className="break-words text-[var(--tone-amber)]">
                  ~ {entry.path}: {entry.after.changeSummary}
                </span>
              ))}
              {compactionDiff.slot3_modifiedFilesLedger.removed.map((entry) => (
                <span key={`rem-${entry.path}`} className="break-words text-[var(--tone-rose)]">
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

          {(compactionDiff.slot4_ruledOutHypothesesAndFixes.added.length > 0 ||
            compactionDiff.slot4_ruledOutHypothesesAndFixes.changed.length > 0 ||
            compactionDiff.slot4_ruledOutHypothesesAndFixes.removed.length > 0 ||
            compactionDiff.slot4_ruledOutHypothesesAndFixes.unchangedCount > 0) && (
            <div className="flex flex-col gap-1 font-mono text-[11.5px]">
              <span className="font-sans font-semibold text-[var(--ink-secondary)]">
                {m.inspector.slotNames.hypotheses}
              </span>
              {compactionDiff.slot4_ruledOutHypothesesAndFixes.added.map((entry) => (
                <span key={`add-${entry.issue}`} className="break-words text-[var(--tone-emerald)]">
                  + {entry.issue}: {entry.rootCauseOrResolution}
                </span>
              ))}
              {compactionDiff.slot4_ruledOutHypothesesAndFixes.changed.map((entry) => (
                <span key={`chg-${entry.issue}`} className="break-words text-[var(--tone-amber)]">
                  ~ {entry.issue}: {entry.after.rootCauseOrResolution}
                </span>
              ))}
              {compactionDiff.slot4_ruledOutHypothesesAndFixes.removed.map((entry) => (
                <span key={`rem-${entry.issue}`} className="break-words text-[var(--tone-rose)]">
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

          {renderStringSlot(
            m.inspector.slotNames.directives,
            compactionDiff.slot5_keyUserDirectivesVerbatim
          )}

          <div className="flex flex-col gap-1 font-mono text-[11.5px]">
            <span className="font-sans font-semibold text-[var(--ink-secondary)]">
              {m.inspector.slotNames.focus}
            </span>
            {compactionDiff.slot6_currentActiveFocus.changed &&
              compactionDiff.slot6_currentActiveFocus.before && (
                <span className="break-words text-[var(--tone-rose)]">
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

          {renderStringSlot(
            m.inspector.slotNames.nextSteps,
            compactionDiff.slot7_pendingNextSteps
          )}

          {showRawPayload && rawStateCardJson && (
            <pre className="max-h-[300px] overflow-auto rounded-xl bg-[var(--surface-code)] p-3 font-mono text-[11px] leading-relaxed text-[var(--ink-secondary)]">
              {rawStateCardJson}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
