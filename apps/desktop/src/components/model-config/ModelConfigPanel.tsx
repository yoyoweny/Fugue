import { useEffect, useState, type FormEvent } from 'react';
import {
  computeDefaultEffectiveContextLimit,
  DEFAULT_REASONING_EFFORTS,
  EXPLICIT_REASONING_EFFORTS,
  type ExplicitReasoningEffort,
  type ModelTrustDomain,
  type ModelUpdateConfigRpcParams,
  type ProviderModelConfigItem,
  type ThinkingMetadataSource,
  type ThinkingSupportMode
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { AdvancedModelDisclosure } from './AdvancedModelDisclosure';
import { BasicModelFields } from './BasicModelFields';
import {
  computeContextSliderMetrics,
  parsePositiveIntegerDraft,
  SLIDER_STEP_TOKENS
} from './helpers';

export interface ModelConfigPanelProps {
  locale: EffectiveLocale;
  model: ProviderModelConfigItem;
  providerLabel?: string;
  defaultAdvancedOpen?: boolean;
  onBack: () => void;
  onSave: (params: ModelUpdateConfigRpcParams) => Promise<void>;
}

export interface ModelConfigFormBodyProps {
  locale: EffectiveLocale;
  model: ProviderModelConfigItem;
  layout: 'inline' | 'modal';
  providerLabel?: string;
  defaultAdvancedOpen?: boolean;
  onCancel: () => void;
  onSave: (params: ModelUpdateConfigRpcParams) => Promise<void>;
}

export function ModelConfigFormBody({
  locale,
  model,
  layout,
  providerLabel,
  defaultAdvancedOpen = false,
  onCancel,
  onSave
}: ModelConfigFormBodyProps) {
  const m = getMessages(locale);

  const [maxContextWindow, setMaxContextWindow] = useState(model.maxContextWindow);
  const [maxContextDraft, setMaxContextDraft] = useState(String(model.maxContextWindow));
  const [effectiveContextLimit, setEffectiveContextLimit] = useState(model.effectiveContextLimit);
  const [contextLimitTouched, setContextLimitTouched] = useState(false);
  const [maxOutputTokens, setMaxOutputTokens] = useState(model.maxOutputTokens);
  const [maxOutputDraft, setMaxOutputDraft] = useState(String(model.maxOutputTokens));
  const [trustDomain, setTrustDomain] = useState<ModelTrustDomain>(model.trustDomain);
  const [thinkingSupport, setThinkingSupport] = useState<ThinkingSupportMode>(
    model.thinkingSupport ?? 'none'
  );
  const [supportedEfforts, setSupportedEfforts] = useState<ExplicitReasoningEffort[]>(
    model.supportedReasoningEfforts && model.supportedReasoningEfforts.length > 0
      ? [...model.supportedReasoningEfforts]
      : [...DEFAULT_REASONING_EFFORTS]
  );
  const [thinkingMetadataSource, setThinkingMetadataSource] = useState<ThinkingMetadataSource>(
    model.thinkingMetadataSource ?? 'catalog'
  );
  const [advancedOpen, setAdvancedOpen] = useState(defaultAdvancedOpen);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setMaxContextWindow(model.maxContextWindow);
    setMaxContextDraft(String(model.maxContextWindow));
    setEffectiveContextLimit(model.effectiveContextLimit);
    setContextLimitTouched(false);
    setMaxOutputTokens(model.maxOutputTokens);
    setMaxOutputDraft(String(model.maxOutputTokens));
    setTrustDomain(model.trustDomain);
    setThinkingSupport(model.thinkingSupport ?? 'none');
    setSupportedEfforts(
      model.supportedReasoningEfforts && model.supportedReasoningEfforts.length > 0
        ? [...model.supportedReasoningEfforts]
        : [...DEFAULT_REASONING_EFFORTS]
    );
    setThinkingMetadataSource(model.thinkingMetadataSource ?? 'catalog');
    setAdvancedOpen(defaultAdvancedOpen);
    setSaveError(null);
  }, [model, defaultAdvancedOpen]);

  const metrics = computeContextSliderMetrics(
    maxContextWindow,
    effectiveContextLimit,
    maxOutputTokens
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

  const handleSliderChange = (stepIndex: number) => {
    const nextTokens =
      stepIndex >= metrics.maxSliderStep
        ? metrics.safeMaxWindow
        : Math.min(metrics.safeMaxWindow, metrics.minContextLimit + stepIndex * SLIDER_STEP_TOKENS);
    setEffectiveContextLimit(nextTokens);
    setContextLimitTouched(true);
  };

  const handleMaxContextDraftChange = (raw: string) => {
    setMaxContextDraft(raw);
    const parsed = parsePositiveIntegerDraft(raw);
    if (parsed !== undefined && parsed >= 8_192) {
      const raised = parsed > metrics.safeMaxWindow;
      setMaxContextWindow(parsed);
      if (raised && !contextLimitTouched && model.effectiveContextLimitCustomized !== true) {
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
    setSaveError(null);
    setSaving(true);
    try {
      const resolvedCustomized =
        contextLimitTouched || model.effectiveContextLimitCustomized === true;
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
        maxContextWindow: metrics.safeMaxWindow,
        effectiveContextLimit: metrics.clampedContextLimit,
        ...(resolvedCustomized ? { effectiveContextLimitCustomized: true } : {}),
        maxOutputTokens: metrics.safeOutput,
        trustDomain,
        thinkingSupport,
        ...(thinkingSupport === 'effort_levels'
          ? { supportedReasoningEfforts: supportedEfforts }
          : {}),
        ...defaultEffortPatch,
        thinkingMetadataSource,
        ...(model.baseUrl ? { baseUrl: model.baseUrl } : {})
      });
      onCancel();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const isInline = layout === 'inline';

  return (
    <form
      onSubmit={handleSubmit}
      className={
        isInline
          ? 'mx-auto flex w-full max-w-[680px] flex-col gap-7'
          : 'flex flex-1 flex-col gap-5 overflow-y-auto px-6 pb-5'
      }
    >
      <BasicModelFields
        locale={locale}
        model={model}
        isInline={isInline}
        providerLabel={providerLabel}
        safeMaxWindow={metrics.safeMaxWindow}
        safeOutput={metrics.safeOutput}
        clampedContextLimit={metrics.clampedContextLimit}
        triggerThreshold={metrics.triggerThreshold}
        trustDomain={trustDomain}
        thinkingSupport={thinkingSupport}
        thinkingMetadataSource={thinkingMetadataSource}
        onBack={onCancel}
      />

      {saveError && (
        <div
          role="alert"
          className="rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--tone-rose)]"
        >
          {saveError}
        </div>
      )}

      <AdvancedModelDisclosure
        locale={locale}
        model={model}
        isInline={isInline}
        advancedOpen={advancedOpen}
        onToggleAdvanced={() => setAdvancedOpen((prev) => !prev)}
        safeMaxWindow={metrics.safeMaxWindow}
        safeOutput={metrics.safeOutput}
        minContextLimit={metrics.minContextLimit}
        clampedContextLimit={metrics.clampedContextLimit}
        triggerThreshold={metrics.triggerThreshold}
        maxSliderStep={metrics.maxSliderStep}
        currentSliderStep={metrics.currentSliderStep}
        rangePct={metrics.rangePct}
        maxContextDraft={maxContextDraft}
        maxOutputDraft={maxOutputDraft}
        trustDomain={trustDomain}
        thinkingSupport={thinkingSupport}
        supportedEfforts={supportedEfforts}
        thinkingMetadataSource={thinkingMetadataSource}
        onSliderChange={handleSliderChange}
        onMaxContextDraftChange={handleMaxContextDraftChange}
        onResetMaxContextDraft={() => setMaxContextDraft(String(metrics.safeMaxWindow))}
        onMaxOutputDraftChange={handleMaxOutputDraftChange}
        onResetMaxOutputDraft={() => setMaxOutputDraft(String(metrics.safeOutput))}
        onThinkingSupportChange={handleThinkingSupportChange}
        onToggleEffortTier={toggleEffortTier}
        onChangeTrustDomain={setTrustDomain}
      />

      <div className="flex items-center justify-end gap-2.5 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-3.5 py-2 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          {m.common.cancel}
        </button>
        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
        >
          {saving ? m.common.saving : m.common.save}
        </button>
      </div>
    </form>
  );
}

/**
 * Inline 2nd-level model configuration detail page rendered directly inside
 * the full-canvas Settings workspace (zero modal-on-modal stacking).
 */
export function ModelConfigPanel({
  locale,
  model,
  providerLabel,
  defaultAdvancedOpen,
  onBack,
  onSave
}: ModelConfigPanelProps) {
  return (
    <ModelConfigFormBody
      locale={locale}
      model={model}
      layout="inline"
      providerLabel={providerLabel}
      defaultAdvancedOpen={defaultAdvancedOpen}
      onCancel={onBack}
      onSave={onSave}
    />
  );
}
