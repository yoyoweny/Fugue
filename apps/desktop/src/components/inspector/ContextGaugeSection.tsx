import { getMessages, type EffectiveLocale } from '../../i18n';
import type { SweetSpotGaugeMetrics } from '../../state/inspector-metrics';

export interface ContextGaugeSectionProps {
  locale: EffectiveLocale;
  gauge: SweetSpotGaugeMetrics;
  calibrationFactor: number;
}

export function ContextGaugeSection({
  locale,
  gauge,
  calibrationFactor
}: ContextGaugeSectionProps) {
  const m = getMessages(locale);

  const gaugeColor =
    gauge.status === 'compacting'
      ? 'bg-[var(--tone-rose)]'
      : gauge.status === 'approaching'
        ? 'bg-[var(--tone-amber)]'
        : 'bg-[var(--accent)]';

  return (
    <section
      data-testid="inspector-smart-context-section"
      className="flex flex-col gap-3"
    >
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
            {calibrationFactor.toFixed(3)}
          </span>
        </div>
      </div>
    </section>
  );
}
