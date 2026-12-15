import { useEffect, useId, useState, type FormEvent } from 'react';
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
  formatTrustDomain,
  getMessages,
  type EffectiveLocale
} from '../i18n';
import { DialogShell } from './ui/DialogShell';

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
  const thinkingId = useId();

  const [maxContextWindow, setMaxContextWindow] = useState(128_000);
  const [effectiveContextLimit, setEffectiveContextLimit] = useState(96_000);
  const [maxOutputTokens, setMaxOutputTokens] = useState(8_192);
  const [trustDomain, setTrustDomain] = useState<ModelTrustDomain>('public_cloud');
  const [thinkingSupport, setThinkingSupport] = useState<ThinkingSupportMode>('none');
  const [supportedEfforts, setSupportedEfforts] = useState<ExplicitReasoningEffort[]>([
    ...DEFAULT_REASONING_EFFORTS
  ]);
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
    }
  }, [model]);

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
      description={model?.modelId}
      closeLabel={m.common.close}
      size="sm"
    >
      {model && (
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6">
          <div className="h-px bg-[var(--edge-whisper)]" />

          <div className="flex flex-col gap-1.5">
            <label htmlFor={maxCtxId} className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.maxContextLabel}
            </label>
            <input
              id={maxCtxId}
              type="number"
              min={8192}
              step={4096}
              value={maxContextWindow}
              onChange={(e) => setMaxContextWindow(Number(e.target.value) || 8192)}
              className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)]"
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={sweetSpotId} className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {m.settings.sweetSpotLabel}
              </label>
              <span className="font-mono text-[12px] font-medium text-[var(--ink-primary)]">
                {clampedSweetSpot.toLocaleString()}
              </span>
            </div>
            <input
              id={sweetSpotId}
              type="range"
              min={minSweetSpot}
              max={safeMaxWindow}
              step={4096}
              value={clampedSweetSpot}
              onChange={(e) => setEffectiveContextLimit(Number(e.target.value))}
              className="w-full cursor-pointer accent-[var(--accent)]"
            />
            <span className="text-[11.5px] text-[var(--ink-muted)]">
              {m.settings.triggerPreview(triggerThreshold.toLocaleString())}
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={maxOutId} className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.maxOutputLabel}
            </label>
            <input
              id={maxOutId}
              type="number"
              min={1024}
              step={1024}
              value={maxOutputTokens}
              onChange={(e) => setMaxOutputTokens(Number(e.target.value) || 4096)}
              className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)]"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={trustId} className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {m.settings.trustDomainLabel}
            </label>
            <select
              id={trustId}
              value={trustDomain}
              onChange={(e) => setTrustDomain(e.target.value as ModelTrustDomain)}
              className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
            >
              {TRUST_DOMAINS.map((td) => (
                <option key={td} value={td}>
                  {formatTrustDomain(td, locale)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-2">
            <label
              htmlFor={thinkingId}
              className="text-[12px] font-medium text-[var(--ink-secondary)]"
            >
              {m.settings.thinkingSupportLabel}
            </label>
            <select
              id={thinkingId}
              value={thinkingSupport}
              onChange={(e) => setThinkingSupport(e.target.value as ThinkingSupportMode)}
              className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] cursor-pointer"
            >
              <option value="none">{m.settings.thinkingNone}</option>
              <option value="always_on">{m.settings.thinkingAlwaysOn}</option>
              <option value="effort_levels">{m.settings.thinkingEffortLevels}</option>
            </select>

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
                        className={`rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'bg-[var(--surface-field)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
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

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-lg bg-[var(--surface-field)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {m.common.cancel}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {saving ? m.common.saving : m.common.save}
            </button>
          </div>
        </form>
      )}
    </DialogShell>
  );
}
