import { useEffect, useId, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import {
  computeOutputReserve,
  computeTriggerThreshold,
  DEFAULT_REASONING_EFFORTS,
  EXPLICIT_REASONING_EFFORTS,
  type ExplicitReasoningEffort,
  type ModelTrustDomain,
  type ModelUpdateConfigRpcParams,
  type ProviderModelConfigItem,
  type ThinkingSupportMode
} from '@fugue/protocol';
import {
  formatEffortLabel,
  formatTrustDomainOption,
  getMessages,
  type EffectiveLocale
} from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { SegmentedControl } from './ui/SegmentedControl';
import { SelectMenu } from './ui/SelectMenu';

export interface ModelConfigModalProps {
  locale: EffectiveLocale;
  model: ProviderModelConfigItem | null;
  onClose: () => void;
  onSave: (params: ModelUpdateConfigRpcParams) => Promise<void>;
}

const TRUST_DOMAINS: readonly ModelTrustDomain[] = [
  'public_cloud',
  'enterprise_lan',
  'private_local',
  'external_bridge'
];

const MODAL_EFFORT_TIERS: readonly ExplicitReasoningEffort[] = [
  'none',
  'low',
  'medium',
  'high',
  'max'
];

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1_000)}K`;
}

export function ModelConfigModal({
  locale,
  model,
  onClose,
  onSave
}: ModelConfigModalProps) {
  const m = getMessages(locale);
  const maxCtxId = useId();
  const sweetSpotId = useId();
  const maxOutId = useId();
  const trustId = useId();

  const [maxContextWindow, setMaxContextWindow] = useState(128_000);
  const [effectiveContextLimit, setEffectiveContextLimit] = useState(96_000);
  const [maxOutputTokens, setMaxOutputTokens] = useState(8_192);
  const [trustDomain, setTrustDomain] = useState<ModelTrustDomain>('public_cloud');
  const [thinkingSupport, setThinkingSupport] = useState<ThinkingSupportMode>('none');
  const [supportedEfforts, setSupportedEfforts] = useState<ExplicitReasoningEffort[]>([
    ...DEFAULT_REASONING_EFFORTS
  ]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (model) {
      setMaxContextWindow(model.maxContextWindow);
      setEffectiveContextLimit(model.effectiveContextLimit);
      setMaxOutputTokens(model.maxOutputTokens);
      setTrustDomain(model.trustDomain);
      const nextMode: ThinkingSupportMode = model.thinkingSupport ?? 'none';
      setThinkingSupport(nextMode);
      setSupportedEfforts(
        model.supportedReasoningEfforts && model.supportedReasoningEfforts.length > 0
          ? [...model.supportedReasoningEfforts]
          : [...DEFAULT_REASONING_EFFORTS]
      );
      setAdvancedOpen(false);
    }
  }, [model]);

  const trustOptions = useMemo(
    () =>
      TRUST_DOMAINS.map((domain) => {
        const formatted = formatTrustDomainOption(domain, locale);
        return {
          value: domain,
          label: formatted.label,
          description: formatted.description
        };
      }),
    [locale]
  );

  const thinkingModeOptions = useMemo(
    () =>
      [
        { value: 'none' as const, label: m.settings.thinkingNone },
        { value: 'always_on' as const, label: m.settings.thinkingAlwaysOn },
        { value: 'effort_levels' as const, label: m.settings.thinkingEffortLevels }
      ] as const,
    [m]
  );

  const toggleEffortTier = (tier: ExplicitReasoningEffort) => {
    setSupportedEfforts((prev) => {
      if (prev.includes(tier)) {
        if (prev.length <= 1) {
          return prev;
        }
        return prev.filter((item) => item !== tier);
      }
      return EXPLICIT_REASONING_EFFORTS.filter((item) => item === tier || prev.includes(item));
    });
  };

  const safeMaxWindow = Math.max(8_192, maxContextWindow);
  const safeOutput = Math.max(1_024, Math.min(safeMaxWindow - 4_096, maxOutputTokens));
  const reserve = computeOutputReserve({ maxOutputTokens: safeOutput });
  const minSweetSpot = Math.min(safeMaxWindow, reserve + 4_096);
  const clampedSweetSpot = Math.max(minSweetSpot, Math.min(safeMaxWindow, effectiveContextLimit));
  const triggerThreshold = computeTriggerThreshold({
    maxContextWindow: safeMaxWindow,
    effectiveContextLimit: clampedSweetSpot,
    maxOutputTokens: safeOutput
  });

  const sliderSpan = Math.max(1, safeMaxWindow - minSweetSpot);
  const rangePct = Math.max(
    0,
    Math.min(100, Math.round(((clampedSweetSpot - minSweetSpot) / sliderSpan) * 100))
  );
  const windowUsagePct = Math.round((clampedSweetSpot / safeMaxWindow) * 100);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!model) {
      return;
    }
    setSaving(true);
    try {
      await onSave({
        modelId: model.modelId,
        displayName: model.displayName,
        provider: model.provider,
        ...(model.providerId ? { providerId: model.providerId } : {}),
        dialect: model.dialect,
        maxContextWindow: safeMaxWindow,
        effectiveContextLimit: clampedSweetSpot,
        maxOutputTokens: safeOutput,
        trustDomain,
        thinkingSupport,
        ...(thinkingSupport === 'effort_levels'
          ? {
              supportedReasoningEfforts: supportedEfforts,
              ...(model.defaultReasoningEffort &&
              supportedEfforts.includes(model.defaultReasoningEffort)
                ? { defaultReasoningEffort: model.defaultReasoningEffort }
                : {})
            }
          : {}),
        ...(model.baseUrl ? { baseUrl: model.baseUrl } : {})
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogShell
      open={Boolean(model)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={model ? m.settings.modelSettingsTitle(model.displayName) : ''}
      description={
        model
          ? `${model.modelId} · ${m.settings.contextSpecShort(formatCompactTokens(safeMaxWindow))}`
          : undefined
      }
      closeLabel={m.common.close}
      size="sm"
      layer="nested"
    >
      {model && (
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 pb-5">
          <div className="h-px bg-[var(--edge-whisper)]" />

          {/* Compaction Sweet-Spot Slider */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={sweetSpotId} className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.sweetSpotLabel}
              </label>
              <div className="flex items-baseline gap-1.5 font-mono">
                <span className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {clampedSweetSpot.toLocaleString()}
                </span>
                <span className="text-[11px] text-[var(--ink-muted)]">({windowUsagePct}%)</span>
              </div>
            </div>
            <input
              id={sweetSpotId}
              type="range"
              min={minSweetSpot}
              max={safeMaxWindow}
              step={4096}
              value={clampedSweetSpot}
              onChange={(e) => setEffectiveContextLimit(Number(e.target.value))}
              className="fg-range"
              style={{ '--range-pct': `${rangePct}%` } as CSSProperties}
            />
            <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
              {m.settings.triggerPreview(triggerThreshold.toLocaleString())}
            </span>
          </div>

          {/* Reasoning Capability Segmented Control + Effort Pills */}
          <div className="flex flex-col gap-2.5">
            <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              {m.settings.thinkingSupportLabel}
            </span>
            <SegmentedControl
              ariaLabel={m.settings.thinkingSupportLabel}
              value={thinkingSupport}
              options={thinkingModeOptions}
              onChange={setThinkingSupport}
              fullWidth
              surface="nested"
            />

            {thinkingSupport === 'effort_levels' && (
              <div className="flex flex-col gap-1.5 pt-0.5">
                <span className="text-[11.5px] text-[var(--ink-muted)]">
                  {m.settings.thinkingTiersLabel}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {EXPLICIT_REASONING_EFFORTS.filter(
                    (tier) => MODAL_EFFORT_TIERS.includes(tier) || supportedEfforts.includes(tier)
                  ).map((tier) => {
                    const active = supportedEfforts.includes(tier);
                    return (
                      <button
                        key={tier}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleEffortTier(tier)}
                        className={`rounded-lg px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-inset ring-[color-mix(in_oklab,var(--accent)_38%,transparent)]'
                            : 'bg-[var(--surface-field-nested)] text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-whisper)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {formatEffortLabel(tier, locale)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
              {m.settings.thinkingSupportHint}
            </span>
          </div>

          {/* Data Privacy & Knowledge Access Custom Menu */}
          <div className="flex flex-col gap-2">
            <label htmlFor={trustId} className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              {m.settings.trustDomainLabel}
            </label>
            <SelectMenu
              id={trustId}
              ariaLabel={m.settings.trustDomainLabel}
              value={trustDomain}
              options={trustOptions}
              onChange={setTrustDomain}
              surface="nested"
            />
          </div>

          {/* Collapsible Advanced Hardware Limits (hidden by default to reduce noise) */}
          <div className="flex flex-col gap-2.5 border-t border-[var(--edge-whisper)] pt-3.5">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 text-left text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <CaretRight
                  size={12}
                  weight="bold"
                  aria-hidden="true"
                  className={`text-[var(--ink-muted)] transition-transform duration-150 ${
                    advancedOpen ? 'rotate-90' : ''
                  }`}
                />
                <span>{m.settings.advancedParamsToggle}</span>
              </span>
              <span className="font-mono text-[11px] font-normal text-[var(--ink-muted)]">
                {m.settings.advancedSpecSummary(
                  formatCompactTokens(safeMaxWindow),
                  formatCompactTokens(safeOutput)
                )}
              </span>
            </button>

            {advancedOpen && (
              <div className="flex flex-col gap-2.5 pt-1">
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor={maxCtxId}
                      className="text-[11.5px] font-medium text-[var(--ink-secondary)]"
                    >
                      {m.settings.maxContextLabel}
                    </label>
                    <input
                      id={maxCtxId}
                      type="number"
                      min={8192}
                      step={4096}
                      value={maxContextWindow}
                      onChange={(e) => setMaxContextWindow(Number(e.target.value) || 8192)}
                      className="fg-number-input w-full rounded-lg bg-[var(--surface-field-nested)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] focus:ring-[var(--accent)]"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor={maxOutId}
                      className="text-[11.5px] font-medium text-[var(--ink-secondary)]"
                    >
                      {m.settings.maxOutputLabel}
                    </label>
                    <input
                      id={maxOutId}
                      type="number"
                      min={1024}
                      step={1024}
                      value={maxOutputTokens}
                      onChange={(e) => setMaxOutputTokens(Number(e.target.value) || 4096)}
                      className="fg-number-input w-full rounded-lg bg-[var(--surface-field-nested)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] focus:ring-[var(--accent)]"
                    />
                  </div>
                </div>
                <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                  {m.settings.advancedParamsHint}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg bg-[var(--surface-field-nested)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {m.common.cancel}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {saving ? m.common.saving : m.common.save}
            </button>
          </div>
        </form>
      )}
    </DialogShell>
  );
}
