import { useState } from 'react';
import {
  ArrowClockwise,
  Check,
  CheckCircle,
  Copy,
  Key,
  MinusCircle,
  Terminal,
  Trash,
  WarningCircle
} from '@phosphor-icons/react';
import type { AcpAgentDescriptor, ProviderModelConfigItem } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AcpPresetHealthView } from '../../../state/workbench-store';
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
    extra?: { fallbackModelOverride?: string; resetCommandDefaults?: boolean }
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
  const displayName =
    preset?.id === 'dsh' ? 'DSH' : (descriptor?.displayName ?? preset?.displayName ?? agentId);
  const defaultCommand = preset?.defaultCommand ?? descriptor?.command ?? '';
  const defaultArgs = preset?.defaultArgs ?? descriptor?.args ?? [];
  const loginCommand = `${defaultCommand || descriptor?.command || agentId} login`;
  const description = preset
    ? getPresetNaturalDescription(preset.id, locale)
    : descriptor?.description ||
      (zh
        ? '本机自定义命令行引擎，可在对话与多智能体任务中统一调度。'
        : 'Custom local CLI engine available across chat and multi-agent tasks.');
  const enabled = Boolean(descriptor?.enabled) || health.status !== 'disabled';
  const badge = getAcpHealthBadgeMeta(health, locale);
  const actionableHint = getActionableAcpHint(health, locale);

  const renderStatusIcon = () => {
    if (health.status === 'available' && !health.quotaExhausted) {
      return <CheckCircle size={13} weight="fill" aria-hidden="true" />;
    }
    if (health.status === 'auth_required') {
      return <Key size={13} weight="regular" aria-hidden="true" />;
    }
    if (health.status === 'disabled') {
      return <MinusCircle size={13} weight="regular" aria-hidden="true" />;
    }
    return <WarningCircle size={13} weight="fill" aria-hidden="true" />;
  };

  return (
    <section
      key={engineKey}
      data-testid={`native-agent-panel-${agentId}`}
      className="flex flex-col gap-5"
    >
      {/* Header + Structured Health Badge */}
      <div className="flex items-start justify-between gap-4 border-b border-[var(--edge-whisper)] pb-3.5">
        <div className="min-w-0 flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Terminal
              size={15}
              weight="regular"
              className="shrink-0 text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <h3 className="truncate text-[14px] font-semibold text-[var(--ink-primary)]">
              {displayName}
            </h3>
          </div>
          <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">{description}</p>
        </div>

        <span
          data-testid="acp-health-badge"
          data-acp-health={health.status}
          className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium ${badge.pillClass}`}
        >
          {renderStatusIcon()}
          <span>{badge.label}</span>
        </span>
      </div>

      {/* Actionable Install / Auth / Diagnostic Strip */}
      {(actionableHint || health.detail) && (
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

      {/* 1-Click Opt-In or Enabled Control Strip */}
      {!enabled ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[12.5px] text-[var(--ink-secondary)]">
            {zh
              ? '默认静默，不会在启动时扫描本机环境。点击下方按钮立即检测并启用。'
              : 'Opt-in only — Fugue never probes your environment on startup. Click to detect and enable.'}
          </p>
          <button
            type="button"
            disabled={busy || !canConfigure}
            onClick={() => void onConfigure(true, true)}
            className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            {busy ? m.settings.detecting : m.settings.detectAndEnable}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Switch
              checked={enabled}
              disabled={busy || !canConfigure}
              onCheckedChange={(checked) => void onConfigure(checked, false)}
              ariaLabel={`${displayName} ${enabled ? m.common.enabled : m.common.disabled}`}
            />
            <span className="text-[13px] font-medium text-[var(--ink-primary)]">
              {zh ? '已在工作台中启用' : 'Enabled in workbench'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || !canConfigure}
              onClick={() => void onConfigure(true, true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <ArrowClockwise
                size={13}
                weight="regular"
                className={busy ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>{busy ? m.settings.detecting : m.settings.recheckBridge}</span>
            </button>

            {isCustom && canRemove && (
              <button
                type="button"
                disabled={removing}
                onClick={() => void onRemoveCustom()}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <Trash size={13} weight="regular" aria-hidden="true" />
                <span>{zh ? '移除' : 'Remove'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Quota Backup Model */}
      <div className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
        <div className="flex flex-col gap-1.5">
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
          <p className="text-[11.5px] text-[var(--ink-muted)]">
            {zh
              ? '当本机订阅额度达到上限或限流时，自动接力上下文切换至所选 API 模型继续执行。'
              : 'When your local subscription hits quota or rate limits, Fugue switches to this API model seamlessly.'}
          </p>
        </div>
      </div>

      {/* Collapsed-by-Default Advanced Command Settings */}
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
        advancedOpen={advancedOpen}
        busy={busy}
        canConfigure={canConfigure}
        onChangeName={onChangeName}
        onChangeCommand={onChangeCommand}
        onChangeArgs={onChangeArgs}
        onChangeModel={onChangeModel}
        onToggleAdvanced={onToggleAdvanced}
        onConfigure={onConfigure}
      />
    </section>
  );
}
