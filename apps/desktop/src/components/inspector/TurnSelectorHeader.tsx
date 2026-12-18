import { DownloadSimple, X } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { InspectorTurnTelemetry } from '../../state/workbench-types';
import { SelectMenu } from '../ui/SelectMenu';
import { formatTurnTime } from './types';

export interface TurnSelectorHeaderProps {
  locale: EffectiveLocale;
  embedded: boolean;
  sortedTurns: readonly InspectorTurnTelemetry[];
  callSeqById: ReadonlyMap<string, number>;
  selectedTurn?: InspectorTurnTelemetry;
  selectedTurnSeq: number;
  onSelectTurn: (turnId: string) => void;
  onExportTurn?: () => void;
  onClose: () => void;
}

export function TurnSelectorHeader({
  locale,
  embedded,
  sortedTurns,
  callSeqById,
  selectedTurn,
  selectedTurnSeq,
  onSelectTurn,
  onExportTurn,
  onClose
}: TurnSelectorHeaderProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';

  return (
    <>
      {!embedded && (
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
      )}

      <div
        data-testid="inspector-turn-header"
        className={`flex flex-wrap items-center justify-between gap-2 px-4 pb-2 ${embedded ? 'pt-2.5' : ''}`}
      >
        <p className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--ink-muted)]">
          {m.inspector.subtitle}
        </p>

        {selectedTurn && (
          <div className="flex shrink-0 items-center gap-1.5">
            {sortedTurns.length > 1 ? (
              <SelectMenu
                ariaLabel={m.inspector.turnTimeline}
                value={selectedTurn.id}
                compact
                options={sortedTurns.map((t) => {
                  const seq = callSeqById.get(t.id) ?? t.turn;
                  const ts = formatTurnTime(t.timestamp);
                  return {
                    value: t.id,
                    label: ts ? `${m.inspector.turnLabel(seq)} · ${ts}` : m.inspector.turnLabel(seq)
                  };
                })}
                onChange={onSelectTurn}
              />
            ) : (
              <span className="shrink-0 rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                {m.inspector.inspectingTurnBadge(selectedTurnSeq)}
              </span>
            )}

            {onExportTurn && (
              <button
                type="button"
                onClick={onExportTurn}
                aria-label={isZh ? '导出本轮详情 JSON' : 'Export turn details JSON'}
                title={isZh ? '导出本轮详情 JSON' : 'Export turn details JSON'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <DownloadSimple size={13} weight="regular" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
