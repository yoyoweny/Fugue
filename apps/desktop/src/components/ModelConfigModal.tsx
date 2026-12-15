import { useEffect, useId, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import {
  computeDefaultEffectiveContextLimit,
  computeOutputReserve,
  computeTriggerThreshold,
  DEFAULT_REASONING_EFFORTS,
  EXPLICIT_REASONING_EFFORTS,
  type ExplicitReasoningEffort,
  type ModelTrustDomain,
  type ModelUpdateConfigRpcParams,
  type ProviderModelConfigItem,
  type ThinkingMetadataSource,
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

const MODAL_EFFORT_TIERS: readonly ExplicitReasoningEffort[] = EXPLICIT_REASONING_EFFORTS;
const SLIDER_STEP_TOKENS = 4_096;

export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Number.isFinite(tokens) ? tokens : 0);
  if (safe >= 1_000_000) {
    const m = (safe / 1_000_000).toFixed(1).replace(/\.0$/, '');
    return `${m}M`;
  }
  return `${Math.round(safe / 1_000)}K`;
}

function parsePositiveIntegerDraft(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return Math.round(parsed);
}

function resolveWireProtocolLabel(
  model: ProviderModelConfigItem,
  mode: ThinkingSupportMode,
  standardChatLabel: string
): string {
  if (mode === 'none') {
    return standardChatLabel;
  }
  if (model.provider === 'gemini') {
    if (mode === 'effort_levels' && /gemini-[34]/i.test(model.modelId)) {
      return 'Gemini thinkingLevel';
    }
    return 'Gemini thinkingBudget';
  }
  if (model.provider === 'anthropic') {
    return mode === 'effort_levels' ? 'Anthropic adaptive effort' : 'Anthropic thinking';
  }
  if (model.dialect === 'deepseek-reasoning') {
    return 'DeepSeek reasoning_effort';
  }
  if (model.dialect === 'qwen-compatible') {
    return 'Qwen enable_thinking';
  }
  if (model.dialect === 'glm-compatible') {
    return 'GLM thinking';
  }
  return 'OpenAI reasoning_effort';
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
  const [maxContextDraft, setMaxContextDraft] = useState('128000');
  const [effectiveContextLimit, setEffectiveContextLimit] = useState(128_000);
  const [sweetSpotTouched, setSweetSpotTouched] = useState(false);
  const [maxOutputTokens, setMaxOutputTokens] = useState(8_192);
  const [maxOutputDraft, setMaxOutputDraft] = useState('8192');
  const [trustDomain, setTrustDomain] = useState<ModelTrustDomain>('public_cloud');
  const [thinkingSupport, setThinkingSupport] = useState<ThinkingSupportMode>('none');
  const [supportedEfforts, setSupportedEfforts] = useState<ExplicitReasoningEffort[]>([
    ...DEFAULT_REASONING_EFFORTS
  ]);
  const [thinkingMetadataSource, setThinkingMetadataSource] =
    useState<ThinkingMetadataSource>('catalog');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (model) {
      setMaxContextWindow(model.maxContextWindow);
      setMaxContextDraft(String(model.maxContextWindow));
      setEffectiveContextLimit(model.effectiveContextLimit);
      setSweetSpotTouched(false);
      setMaxOutputTokens(model.maxOutputTokens);
      setMaxOutputDraft(String(model.maxOutputTokens));
      setTrustDomain(model.trustDomain);
      const nextMode: ThinkingSupportMode = model.thinkingSupport ?? 'none';
      setThinkingSupport(nextMode);
      setSupportedEfforts(
        model.supportedReasoningEfforts && model.supportedReasoningEfforts.length > 0
          ? [...model.supportedReasoningEfforts]
          : [...DEFAULT_REASONING_EFFORTS]
      );
      setThinkingMetadataSource(model.thinkingMetadataSource ?? 'catalog');
      setAdvancedOpen(false);
      setSaveError(null);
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

  const handleThinkingSupportChange = (nextMode: ThinkingSupportMode) => {
    if (nextMode !== thinkingSupport) {
      setThinkingSupport(nextMode);
      setThinkingMetadataSource('manual');
    }
  };

  const toggleEffortTier = (tier: ExplicitReasoningEffort) => {
    if (supportedEfforts.includes(tier)) {
      if (supportedEfforts.length <= 1) {
        return;
      }
      setSupportedEfforts(supportedEfforts.filter((item) => item !== tier));
      setThinkingMetadataSource('manual');
      return;
    }
    setSupportedEfforts(
      EXPLICIT_REASONING_EFFORTS.filter((item) => item === tier || supportedEfforts.includes(item))
    );
    setThinkingMetadataSource('manual');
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

  // Map range to discrete 4K steps with the final step pinned to exact `safeMaxWindow`
  // so ceilings like 200K or 1,048,576 are always reachable.
  const sliderSpan = Math.max(0, safeMaxWindow - minSweetSpot);
  const maxSliderStep = sliderSpan > 0 ? Math.ceil(sliderSpan / SLIDER_STEP_TOKENS) : 0;
  const currentSliderStep =
    maxSliderStep === 0
      ? 0
      : clampedSweetSpot >= safeMaxWindow
        ? maxSliderStep
        : Math.min(
            maxSliderStep,
            Math.max(0, Math.round((clampedSweetSpot - minSweetSpot) / SLIDER_STEP_TOKENS))
          );
  const rangePct =
    maxSliderStep === 0
      ? 100
      : Math.max(0, Math.min(100, Math.round((currentSliderStep / maxSliderStep) * 100)));

  const handleSliderChange = (stepIndex: number) => {
    const nextTokens =
      stepIndex >= maxSliderStep
        ? safeMaxWindow
        : Math.min(safeMaxWindow, minSweetSpot + stepIndex * SLIDER_STEP_TOKENS);
    setEffectiveContextLimit(nextTokens);
    setSweetSpotTouched(true);
  };

  const handleMaxContextDraftChange = (raw: string) => {
    setMaxContextDraft(raw);
    const parsed = parsePositiveIntegerDraft(raw);
    if (parsed !== undefined && parsed >= 8_192) {
      const raised = parsed > safeMaxWindow;
      setMaxContextWindow(parsed);
      if (raised && !sweetSpotTouched && model?.effectiveContextLimitCustomized !== true) {
        const nextSafeOutput = Math.max(1_024, Math.min(parsed - 4_096, maxOutputTokens));
        setEffectiveContextLimit(computeDefaultEffectiveContextLimit(parsed, nextSafeOutput));
      }
    }
  };

  const handleMaxOutputDraftChange = (raw: string) => {
    setMaxOutputDraft(raw);
    const parsed = parsePositiveIntegerDraft(raw);
    if (parsed !== undefined && parsed >= 1_024) {
      setMaxOutputTokens(parsed);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!model) {
      return;
    }
    setSaveError(null);
    setSaving(true);
    try {
      const resolvedCustomized =
        sweetSpotTouched || model.effectiveContextLimitCustomized === true;
      const defaultEffortPatch =
        thinkingSupport === 'effort_levels'
          ? model.defaultReasoningEffort
            ? supportedEfforts.includes(model.defaultReasoningEffort)
              ? { defaultReasoningEffort: model.defaultReasoningEffort }
              : { defaultReasoningEffort: null }
            : {}
          : model.defaultReasoningEffort !== undefined
            ? { defaultReasoningEffort: null }
            : {};

      await onSave({
        modelId: model.modelId,
        enabled: model.enabled,
        displayName: model.displayName,
        provider: model.provider,
        ...(model.providerId ? { providerId: model.providerId } : {}),
        dialect: model.dialect,
        maxContextWindow: safeMaxWindow,
        effectiveContextLimit: clampedSweetSpot,
        ...(resolvedCustomized ? { effectiveContextLimitCustomized: true } : {}),
        maxOutputTokens: safeOutput,
        trustDomain,
        thinkingSupport,
        ...(thinkingSupport === 'effort_levels'
          ? { supportedReasoningEfforts: supportedEfforts }
          : {}),
        ...defaultEffortPatch,
        thinkingMetadataSource,
        ...(model.baseUrl ? { baseUrl: model.baseUrl } : {})
      });
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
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

          {saveError && (
            <div
              role="alert"
              className="rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12px] text-[var(--tone-rose)]"
            >
              {saveError}
            </div>
          )}

          {/* Compaction Sweet-Spot Slider */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={sweetSpotId} className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.sweetSpotLabel}
              </label>
              <span className="font-mono text-[12.5px] font-semibold tabular-nums text-[var(--ink-primary)]">
                {formatCompactTokens(clampedSweetSpot)}
              </span>
            </div>
            <input
              id={sweetSpotId}
              type="range"
              min={0}
              max={maxSliderStep}
              step={1}
              value={currentSliderStep}
              aria-valuemin={minSweetSpot}
              aria-valuemax={safeMaxWindow}
              aria-valuenow={clampedSweetSpot}
              aria-valuetext={formatCompactTokens(clampedSweetSpot)}
              onChange={(e) => handleSliderChange(Number(e.target.value))}
              className="fg-range"
              style={{ '--range-pct': `${rangePct}%` } as CSSProperties}
            />
            <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
              {m.settings.triggerPreview(formatCompactTokens(triggerThreshold))}
            </span>
          </div>

          {/* Reasoning Capability Segmented Control + Provenance & Wire Protocol Strip */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.thinkingSupportLabel}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium ${
                    thinkingMetadataSource === 'remote'
                      ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
                      : thinkingMetadataSource === 'manual'
                        ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
                        : 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  }`}
                >
                  {thinkingMetadataSource === 'remote'
                    ? m.settings.thinkingSourceRemote
                    : thinkingMetadataSource === 'manual'
                      ? m.settings.thinkingSourceManual
                      : m.settings.thinkingSourceCatalog}
                </span>
                <span className="rounded-md bg-[var(--surface-field-nested)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--ink-secondary)]">
                  {resolveWireProtocolLabel(model, thinkingSupport, m.settings.wireStandardChat)}
                </span>
              </div>
            </div>
            <SegmentedControl
              ariaLabel={m.settings.thinkingSupportLabel}
              value={thinkingSupport}
              options={thinkingModeOptions}
              onChange={handleThinkingSupportChange}
              fullWidth
              surface="nested"
            />

            {thinkingSupport === 'effort_levels' && (
              <div className="flex flex-col gap-1.5 pt-0.5">
                <span className="text-[11.5px] text-[var(--ink-muted)]">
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
                        onClick={() => toggleEffortTier(tier)}
                        className={`rounded-lg px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] ring-1 ring-inset ring-[var(--accent-selection)]'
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
                      value={maxContextDraft}
                      onChange={(e) => handleMaxContextDraftChange(e.target.value)}
                      onBlur={() => setMaxContextDraft(String(safeMaxWindow))}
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
                      value={maxOutputDraft}
                      onChange={(e) => handleMaxOutputDraftChange(e.target.value)}
                      onBlur={() => setMaxOutputDraft(String(safeOutput))}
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
