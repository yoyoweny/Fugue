import { useState } from 'react';
import { ArrowClockwise, Check, Copy, Trash } from '@phosphor-icons/react';
import { isGenericEngineModelAlias } from '@fugue/client-core';
import type { AcpAgentDescriptor, ProviderModelConfigItem } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AcpPresetHealthView } from '../../../state/workbench-store';
import { formatCompactModelLabel } from '../../chat/composer/engine-switcher-model';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import { SelectMenu } from '../../ui/SelectMenu';
import { Switch } from '../../ui/Switch';
import type { NativeAgentPreset } from '../shared';
import { AcpAdvancedCommandSection } from './AcpAdvancedCommandSection';
import {
  getAcpHealthBadgeMeta,
  getActionableAcpHint,
  getPresetNaturalDescription
} from './acp-health';

export interface AcpEngineDetailProps {
  locale: EffectiveLocale;
  engineKey: string;
  preset?: NativeAgentPreset;
  descriptor?: AcpAgentDescriptor;
  health: AcpPresetHealthView;
  enabledNativeModels: readonly ProviderModelConfigItem[];
  nameValue: string;
  commandValue: string;
  argsValue: string;
  modelValue: string;
  fallbackValue: string;
  advancedOpen: boolean;
  busy: boolean;
  removing: boolean;
  canConfigure: boolean;
  canRemove: boolean;
  onChangeName: (value: string) => void;
  onChangeCommand: (value: string) => void;
  onChangeArgs: (value: string) => void;
  onChangeModel: (value: string) => void;
  onChangeFallback: (value: string) => void;
  onToggleAdvanced: (open: boolean) => void;
  onConfigure: (
    nextEnabled: boolean,
    probeNow: boolean,
    extra?: { defaultModelOverride?: string; fallbackModelOverride?: string; resetCommandDefaults?: boolean }
  ) => Promise<void>;
  onRemoveCustom: () => Promise<void>;
}

export function AcpEngineDetail({
  locale,
  engineKey,
  preset,
  descriptor,
  health,
  enabledNativeModels,
  nameValue,
  commandValue,
  argsValue,
  modelValue,
  fallbackValue,
  advancedOpen,
  busy,
  removing,
  canConfigure,
  canRemove,
  onChangeName,
  onChangeCommand,
  onChangeArgs,
  onChangeModel,
  onChangeFallback,
  onToggleAdvanced,
  onConfigure,
  onRemoveCustom
}: AcpEngineDetailProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const isCustom = !preset;
  const [copiedLoginCmd, setCopiedLoginCmd] = useState(false);
  const agentId = descriptor?.id ?? preset?.id ?? '';
  const rawDisplayName =
    preset?.id === 'dsh' ? 'DSH' : (descriptor?.displayName ?? preset?.displayName ?? agentId);
  const displayName =
    preset?.id === 'gemini' && /^gemini\s+cli$/i.test(rawDisplayName.trim())
      ? 'Gemini'
      : rawDisplayName;
  const defaultCommand = preset?.defaultCommand ?? descriptor?.command ?? '';
  const defaultArgs = preset?.defaultArgs ?? descriptor?.args ?? [];
  const loginCommand = preset?.authHint ?? `${defaultCommand || descriptor?.command || agentId} login`;
  const description = preset
    ? getPresetNaturalDescription(preset.id, locale)
    : descriptor?.description ||
      (zh
        ? '本机自定义智能体，可在对话与多智能体任务中统一调度。'
        : 'Custom local agent available across chat and multi-agent tasks.');
  const enabled = Boolean(descriptor?.enabled);
  const badge = getAcpHealthBadgeMeta(health, locale);
  const actionableHint = getActionableAcpHint(health, locale);
  const showDiagnosticStrip = Boolean(
    actionableHint ||
      (health.status !== 'available' && health.status !== 'disabled' && health.detail)
  );
  const discoveredModels = (descriptor?.discoveredModels ?? []).filter(
    (item) => item.modelId.trim().length > 0 && !isGenericEngineModelAlias(health.engineType, item.modelId)
  );
  const activeDefaultModel = modelValue.trim() || descriptor?.defaultModel?.trim() || discoveredModels[0]?.modelId || '';
  const chipModels =
    discoveredModels.length > 0
      ? discoveredModels
      : activeDefaultModel && !isGenericEngineModelAlias(health.engineType, activeDefaultModel)
        ? [{ modelId: activeDefaultModel, name: formatCompactModelLabel(activeDefaultModel) }]
        : [];
  const statusDotClass =
    health.status === 'available' && !health.quotaExhausted
      ? 'bg-[var(--tone-emerald)]'
      : health.status === 'error'
        ? 'bg-[var(--tone-rose)]'
        : health.status === 'disabled'
          ? 'bg-[var(--ink-muted)] opacity-50'
          : 'bg-[var(--tone-amber)]';

  return (
    <section
      key={engineKey}
      data-testid={`native-agent-panel-${agentId}`}
      className="flex flex-col gap-5"
    >
      {/* Header + Brand Emblem + Calm Status Dot + Recheck Button (Warm Atelier Settings) */}
      <div className="flex items-start justify-between gap-4 border-b border-[var(--edge-whisper)] pb-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[0_1px_3px_var(--shadow-composer-key)]">
            <EngineBrandIcon engine={engineKey} size={20} />
          </span>
          <div className="min-w-0 flex flex-col gap-0.5">
            <h3 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
              {displayName}
            </h3>
            <span
              data-testid="acp-health-badge"
              data-acp-health={health.status}
              className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${badge.textClass}`}
            >
              <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 rounded-full ${statusDotClass}`} />
              <span>{badge.label}</span>
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {enabled && (
            <button
              type="button"
              disabled={busy || !canConfigure}
              onClick={() => void onConfigure(true, true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[0_1px_2px_var(--shadow-composer-key)] hover:bg-[var(--surface-field)] disabled:opacity-45 transition-colors duration-150 cursor-pointer"
            >
              <ArrowClockwise size={13} weight="regular" className={busy ? 'animate-spin' : ''} aria-hidden="true" />
              <span>{busy ? m.settings.detecting : m.settings.recheckBridge}</span>
            </button>
          )}
          {enabled && isCustom && canRemove && (
            <button
              type="button"
              disabled={removing}
              onClick={() => void onRemoveCustom()}
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <Trash size={13} weight="regular" aria-hidden="true" />
              <span>{zh ? '移除' : 'Remove'}</span>
            </button>
          )}
        </div>
      </div>

      <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">{description}</p>

      {/* Actionable Install / Auth / Diagnostic Strip (strictly hidden when healthy & ready) */}
      {showDiagnosticStrip && (
        <div
          data-testid="acp-health-guidance"
          className={`flex flex-col gap-1 rounded-xl px-3.5 py-2.5 text-[12px] leading-relaxed ${
            health.status === 'error'
              ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
              : health.status === 'missing_binary' ||
                  health.status === 'auth_required' ||
                  health.quotaExhausted
                ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
                : 'bg-[var(--surface-field)] text-[var(--ink-secondary)]'
          }`}
        >
          {actionableHint && <span className="font-medium">{actionableHint}</span>}
          {health.detail && (
            <span className="font-mono text-[11.5px] opacity-90">{health.detail}</span>
          )}
          {health.status === 'auth_required' && (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <code className="rounded bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--ink-primary)]">
                {loginCommand}
              </code>
              <button
                type="button"
                data-testid="acp-copy-login-cmd-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(loginCommand).catch(() => undefined);
                  setCopiedLoginCmd(true);
                  window.setTimeout(() => setCopiedLoginCmd(false), 1_800);
                }}
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
              >
                {copiedLoginCmd ? (
                  <Check size={12} weight="bold" aria-hidden="true" />
                ) : (
                  <Copy size={12} weight="regular" aria-hidden="true" />
                )}
                <span>
                  {copiedLoginCmd
                    ? m.common.copied
                    : zh
                      ? '复制登录命令'
                      : 'Copy login command'}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Tactile Selectable Model Chips (Warm Atelier Settings) */}
      {chipModels.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="acp-available-models-section">
          <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
            {m.settings.modelsListTitle}
          </div>
          <p className="text-[12px] text-[var(--ink-muted)]">
            {zh
              ? '选择该引擎默认调度的模型，对话中随时可在底部级联切换器热切。'
              : 'Pick the default model for this engine. You can switch anytime from the composer.'}
          </p>
          <div className="mt-0.5 flex flex-wrap gap-2">
            {chipModels.map((item) => {
              const selected = activeDefaultModel === item.modelId;
              return (
                <button
                  key={item.modelId}
                  type="button"
                  data-testid={`acp-model-chip-${item.modelId}`}
                  aria-pressed={selected}
                  disabled={busy}
                  onClick={() => {
                    onChangeModel(item.modelId);
                    if (enabled && canConfigure) {
                      void onConfigure(true, false, { defaultModelOverride: item.modelId });
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[12.5px] font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                    selected
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] ring-1 ring-inset ring-[var(--accent-focus-ring)]'
                      : 'bg-[var(--surface-field)] text-[var(--ink-secondary)] hover:bg-[var(--surface-field-nested)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {selected && <Check size={12.5} weight="bold" aria-hidden="true" />}
                  <span>{item.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 1-Click Opt-In or Enabled Control Strip */}
      {!enabled ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--edge-whisper)] pt-4">
          <p className="text-[12.5px] text-[var(--ink-secondary)]">
            {zh
              ? '默认静默，不会在启动时扫描本机环境。点击下方按钮立即检测并启用。'
              : 'Opt-in only — Fugue never probes your environment on startup. Click to detect and enable.'}
          </p>
          <button
            type="button"
            disabled={busy || !canConfigure}
            onClick={() => void onConfigure(true, true)}
            className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors duration-150 cursor-pointer"
          >
            {busy ? m.settings.detecting : m.settings.detectAndEnable}
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-4 border-t border-[var(--edge-whisper)] pt-4">
          <span className="text-[13px] font-medium text-[var(--ink-primary)]">
            {zh ? '已在工作台中启用' : 'Enabled in workbench'}
          </span>
          <Switch
            checked={enabled}
            disabled={busy || !canConfigure}
            onCheckedChange={(checked) => void onConfigure(checked, false)}
            ariaLabel={`${displayName} ${enabled ? m.common.enabled : m.common.disabled}`}
          />
        </div>
      )}

      {/* Quota Backup Model inline ONLY when quota exhausted; otherwise tucked inside collapsed Advanced section */}
      {health.quotaExhausted && (
        <div className="flex flex-col gap-2 border-t border-[var(--edge-whisper)] pt-4">
          <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {m.settings.bridgeFallbackLabel}
          </label>
          <SelectMenu
            ariaLabel={m.settings.bridgeFallbackLabel}
            value={fallbackValue}
            options={[
              { value: '', label: m.settings.clearFallback },
              ...enabledNativeModels.map((item) => ({
                value: item.modelId,
                label: item.displayName,
                description: item.modelId
              }))
            ]}
            onChange={(nextBackup) => {
              onChangeFallback(nextBackup);
              if (enabled && canConfigure) {
                void onConfigure(true, false, { fallbackModelOverride: nextBackup });
              }
            }}
          />
        </div>
      )}

      {/* Collapsed-by-Default Advanced Command & Fallback Settings */}
      <AcpAdvancedCommandSection
        locale={locale}
        isCustom={isCustom}
        enabled={enabled}
        defaultCommand={defaultCommand}
        defaultArgs={defaultArgs}
        nameValue={nameValue}
        commandValue={commandValue}
        argsValue={argsValue}
        modelValue={modelValue}
        fallbackValue={fallbackValue}
        enabledNativeModels={enabledNativeModels}
        advancedOpen={advancedOpen}
        busy={busy}
        canConfigure={canConfigure}
        onChangeName={onChangeName}
        onChangeCommand={onChangeCommand}
        onChangeArgs={onChangeArgs}
        onChangeModel={onChangeModel}
        onChangeFallback={onChangeFallback}
        onToggleAdvanced={onToggleAdvanced}
        onConfigure={onConfigure}
      />
    </section>
  );
}
