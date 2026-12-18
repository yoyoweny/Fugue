import { useId, useMemo, type CSSProperties } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import type {
  ExplicitReasoningEffort,
  ModelTrustDomain,
  ProviderModelConfigItem,
  ThinkingMetadataSource,
  ThinkingSupportMode
} from '@fugue/protocol';
import {
  formatEffortLabel,
  formatTrustDomainOption,
  getMessages,
  type EffectiveLocale
} from '../../i18n';
import { SegmentedControl } from '../ui/SegmentedControl';
import { SelectMenu } from '../ui/SelectMenu';
import {
  formatCompactTokens,
  MODAL_EFFORT_TIERS,
  resolveWireProtocolLabel,
  TRUST_DOMAINS
} from './helpers';

export interface AdvancedModelDisclosureProps {
  locale: EffectiveLocale;
  model: ProviderModelConfigItem;
  isInline: boolean;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  safeMaxWindow: number;
  safeOutput: number;
  minContextLimit: number;
  clampedContextLimit: number;
  triggerThreshold: number;
  maxSliderStep: number;
  currentSliderStep: number;
  rangePct: number;
  maxContextDraft: string;
  maxOutputDraft: string;
  trustDomain: ModelTrustDomain;
  thinkingSupport: ThinkingSupportMode;
  supportedEfforts: readonly ExplicitReasoningEffort[];
  thinkingMetadataSource: ThinkingMetadataSource;
  onSliderChange: (stepIndex: number) => void;
  onMaxContextDraftChange: (raw: string) => void;
  onResetMaxContextDraft: () => void;
  onMaxOutputDraftChange: (raw: string) => void;
  onResetMaxOutputDraft: () => void;
  onThinkingSupportChange: (mode: ThinkingSupportMode) => void;
  onToggleEffortTier: (tier: ExplicitReasoningEffort) => void;
  onChangeTrustDomain: (domain: ModelTrustDomain) => void;
}

export function AdvancedModelDisclosure({
  locale,
  model,
  isInline,
  advancedOpen,
  onToggleAdvanced,
  safeMaxWindow,
  safeOutput,
  minContextLimit,
  clampedContextLimit,
  triggerThreshold,
  maxSliderStep,
  currentSliderStep,
  rangePct,
  maxContextDraft,
  maxOutputDraft,
  trustDomain,
  thinkingSupport,
  supportedEfforts,
  thinkingMetadataSource,
  onSliderChange,
  onMaxContextDraftChange,
  onResetMaxContextDraft,
  onMaxOutputDraftChange,
  onResetMaxOutputDraft,
  onThinkingSupportChange,
  onToggleEffortTier,
  onChangeTrustDomain
}: AdvancedModelDisclosureProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const contextLimitId = useId();
  const maxCtxId = useId();
  const maxOutId = useId();
  const trustId = useId();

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

  const inputBg = isInline
    ? 'bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)]'
    : 'bg-[var(--surface-field-nested)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)]';

  const sourceBadgeClass =
    thinkingMetadataSource === 'remote'
      ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
      : thinkingMetadataSource === 'manual'
        ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
        : 'bg-[var(--accent-soft)] text-[var(--accent-ink)]';

  const sourceBadgeLabel =
    thinkingMetadataSource === 'remote'
      ? m.settings.thinkingSourceRemote
      : thinkingMetadataSource === 'manual'
        ? m.settings.thinkingSourceManual
        : m.settings.thinkingSourceCatalog;

  const wireProtocolLabel = resolveWireProtocolLabel(
    model,
    thinkingSupport,
    m.settings.wireStandardChat
  );

  return (
    <div className="flex flex-col border-t border-[var(--edge-whisper)] pt-3.5">
      <button
        type="button"
        aria-expanded={advancedOpen}
        data-testid="model-advanced-disclosure"
        onClick={onToggleAdvanced}
        className="flex w-full items-center justify-between gap-2 text-left text-[12.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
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
          <span>{zh ? '高级参数' : 'Advanced parameters'}</span>
        </span>
        <span className="font-mono text-[11.5px] font-normal text-[var(--ink-muted)] tabular-nums">
          {zh
            ? '上下文阈值 · 思考档位 · 隐私域'
            : 'Context threshold · Thinking tiers · Privacy'}
        </span>
      </button>

      {advancedOpen && (
        <div
          data-testid="model-advanced-fields"
          className="mt-4 flex flex-col divide-y divide-[var(--edge-whisper)] border-t border-[var(--edge-whisper)]"
        >
          {/* Context threshold & manual window/output overrides */}
          <div className="flex flex-col gap-3.5 py-4">
            <div className="flex flex-col gap-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor={contextLimitId}
                  className="text-[13px] font-medium text-[var(--ink-primary)]"
                >
                  {m.settings.sweetSpotLabel}
                </label>
                <span className="font-mono text-[13px] font-semibold tabular-nums text-[var(--ink-primary)]">
                  {formatCompactTokens(clampedContextLimit)}
                </span>
              </div>
              <input
                id={contextLimitId}
                type="range"
                min={0}
                max={maxSliderStep}
                step={1}
                value={currentSliderStep}
                aria-valuemin={minContextLimit}
                aria-valuemax={safeMaxWindow}
                aria-valuenow={clampedContextLimit}
                aria-valuetext={formatCompactTokens(clampedContextLimit)}
                onChange={(e) => onSliderChange(Number(e.target.value))}
                className="fg-range"
                style={{ '--range-pct': `${rangePct}%` } as CSSProperties}
              />
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.settings.triggerPreview(formatCompactTokens(triggerThreshold))}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor={maxCtxId}
                  className="text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  {m.settings.maxContextLabel}
                </label>
                <input
                  id={maxCtxId}
                  type="number"
                  min={8192}
                  step={4096}
                  value={maxContextDraft}
                  onChange={(e) => onMaxContextDraftChange(e.target.value)}
                  onBlur={onResetMaxContextDraft}
                  className={`w-full rounded-lg px-3 py-2 font-mono text-[12.5px] tabular-nums text-[var(--ink-primary)] ${inputBg}`}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor={maxOutId}
                  className="text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  {m.settings.maxOutputLabel}
                </label>
                <input
                  id={maxOutId}
                  type="number"
                  min={1024}
                  step={1024}
                  value={maxOutputDraft}
                  onChange={(e) => onMaxOutputDraftChange(e.target.value)}
                  onBlur={onResetMaxOutputDraft}
                  className={`w-full rounded-lg px-3 py-2 font-mono text-[12.5px] tabular-nums text-[var(--ink-primary)] ${inputBg}`}
                />
              </div>
            </div>
            <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
              {m.settings.advancedParamsHint}
            </span>
          </div>

          {/* Manual reasoning mode & thinking effort tiers */}
          <div className="flex flex-col gap-3 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                {m.settings.thinkingSupportLabel}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${sourceBadgeClass}`}>
                  {sourceBadgeLabel}
                </span>
                <span
                  className={`rounded-md px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)] ${
                    isInline ? 'bg-[var(--surface-field)]' : 'bg-[var(--surface-field-nested)]'
                  }`}
                >
                  {wireProtocolLabel}
                </span>
              </div>
            </div>

            <SegmentedControl
              ariaLabel={m.settings.thinkingSupportLabel}
              value={thinkingSupport}
              options={thinkingModeOptions}
              onChange={onThinkingSupportChange}
              fullWidth
              surface={isInline ? 'default' : 'nested'}
            />

            {thinkingSupport === 'effort_levels' && (
              <div className="flex flex-col gap-2 pt-0.5">
                <span className="text-[12px] text-[var(--ink-muted)]">
                  {m.settings.thinkingTiersLabel}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {MODAL_EFFORT_TIERS.map((tier) => {
                    const active = supportedEfforts.includes(tier);
                    return (
                      <button
                        key={tier}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onToggleEffortTier(tier)}
                        className={`rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                            : isInline
                              ? 'bg-[var(--surface-field)] text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)]'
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

            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {m.settings.thinkingSupportHint}
            </span>
          </div>

          {/* Data Privacy & Knowledge Clearance */}
          <div className="flex flex-col gap-2.5 pt-4">
            <label
              htmlFor={trustId}
              className="text-[13px] font-medium text-[var(--ink-primary)]"
            >
              {m.settings.trustDomainLabel}
            </label>
            <SelectMenu
              id={trustId}
              ariaLabel={m.settings.trustDomainLabel}
              value={trustDomain}
              options={trustOptions}
              onChange={onChangeTrustDomain}
              surface={isInline ? 'default' : 'nested'}
            />
          </div>
        </div>
      )}
    </div>
  );
}
