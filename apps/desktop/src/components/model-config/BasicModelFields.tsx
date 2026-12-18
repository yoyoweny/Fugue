import { ArrowLeft } from '@phosphor-icons/react';
import type {
  ModelTrustDomain,
  ProviderModelConfigItem,
  ThinkingMetadataSource,
  ThinkingSupportMode
} from '@fugue/protocol';
import {
  formatTrustDomainOption,
  getMessages,
  type EffectiveLocale
} from '../../i18n';
import { formatCompactTokens, resolveWireProtocolLabel } from './helpers';

export interface BasicModelFieldsProps {
  locale: EffectiveLocale;
  model: ProviderModelConfigItem;
  isInline: boolean;
  providerLabel?: string;
  safeMaxWindow: number;
  safeOutput: number;
  clampedContextLimit: number;
  triggerThreshold: number;
  trustDomain: ModelTrustDomain;
  thinkingSupport: ThinkingSupportMode;
  thinkingMetadataSource: ThinkingMetadataSource;
  onBack: () => void;
}

export function BasicModelFields({
  locale,
  model,
  isInline,
  providerLabel,
  safeMaxWindow,
  safeOutput,
  clampedContextLimit,
  triggerThreshold,
  trustDomain,
  thinkingSupport,
  thinkingMetadataSource,
  onBack
}: BasicModelFieldsProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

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

  const thinkingModeLabel =
    thinkingSupport === 'effort_levels'
      ? m.settings.thinkingEffortLevels
      : thinkingSupport === 'always_on'
        ? m.settings.thinkingAlwaysOn
        : m.settings.thinkingNone;

  const wireProtocolLabel = resolveWireProtocolLabel(
    model,
    thinkingSupport,
    m.settings.wireStandardChat
  );
  const trustLabel = formatTrustDomainOption(trustDomain, locale).label;

  return (
    <div className="flex flex-col gap-5">
      {isInline ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onBack}
              className="-ml-2 inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <ArrowLeft size={14} weight="regular" aria-hidden="true" />
              <span>{m.settings.navModelsEngines}</span>
            </button>
            {providerLabel && (
              <>
                <span className="text-[12.5px] text-[var(--ink-muted)] opacity-60" aria-hidden="true">
                  /
                </span>
                <span className="text-[13px] text-[var(--ink-secondary)]">{providerLabel}</span>
              </>
            )}
            <span className="text-[12.5px] text-[var(--ink-muted)] opacity-60" aria-hidden="true">
              /
            </span>
            <h2 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
              {model.displayName}
            </h2>
          </div>

          <span className="shrink-0 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--ink-secondary)] tabular-nums">
            {model.modelId} · {formatCompactTokens(safeMaxWindow)}
          </span>
        </div>
      ) : (
        <div className="h-px bg-[var(--edge-whisper)]" />
      )}

      {/* Flat Auto-Synced Overview */}
      <div className="flex flex-col">
        {isInline && (
          <div className="border-b border-[var(--edge-whisper)] pb-2.5 text-[12.5px] font-semibold text-[var(--ink-primary)]">
            {zh ? '基础规格' : 'Model Profile'}
          </div>
        )}
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          <div className="flex flex-wrap items-baseline justify-between gap-3 py-3">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                {m.settings.groupContextBudget}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                {m.settings.triggerPreview(formatCompactTokens(triggerThreshold))}
              </span>
            </div>
            <span className="shrink-0 font-mono text-[12.5px] font-medium text-[var(--ink-primary)] tabular-nums">
              {formatCompactTokens(clampedContextLimit)} ·{' '}
              {m.settings.advancedSpecSummary(
                formatCompactTokens(safeMaxWindow),
                formatCompactTokens(safeOutput)
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span className="text-[13px] font-medium text-[var(--ink-primary)]">
              {m.settings.thinkingSupportLabel}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12.5px] text-[var(--ink-secondary)]">{thinkingModeLabel}</span>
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

          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span className="text-[13px] font-medium text-[var(--ink-primary)]">
              {m.settings.trustDomainLabel}
            </span>
            <span className="text-[12.5px] text-[var(--ink-secondary)]">{trustLabel}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
