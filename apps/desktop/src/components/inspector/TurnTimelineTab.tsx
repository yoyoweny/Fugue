import type { ModelProfile } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import {
  computeTurnEstimatedCost,
  formatUsdCost,
  type SessionEstimatedCost
} from '../../state/inspector-metrics';
import type { InspectorTurnTelemetry } from '../../state/workbench-types';
import { formatTurnTime } from './types';

export interface TurnTimelineTabProps {
  locale: EffectiveLocale;
  sortedTurns: readonly InspectorTurnTelemetry[];
  callSeqById: ReadonlyMap<string, number>;
  selectedTurnId: string;
  activeModel?: ModelProfile;
  sessionCost: SessionEstimatedCost | null;
  onSelectTurn: (turnId: string) => void;
}

export function TurnTimelineTab({
  locale,
  sortedTurns,
  callSeqById,
  selectedTurnId,
  activeModel,
  sessionCost,
  onSelectTurn
}: TurnTimelineTabProps) {
  const m = getMessages(locale);
  const isZh = locale === 'zh-CN';

  return (
    <div className="flex flex-col gap-2">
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
          const isSelected = t.id === selectedTurnId;
          const seq = callSeqById.get(t.id) ?? t.turn;
          const timeStr = formatTurnTime(t.timestamp);
          const rowCost = computeTurnEstimatedCost(t.usage, activeModel?.pricingPerMillion);
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectTurn(t.id)}
              className={`flex flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${
                isSelected ? 'bg-[var(--surface-active)]' : 'hover:bg-[var(--surface-hover)]'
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
    </div>
  );
}
