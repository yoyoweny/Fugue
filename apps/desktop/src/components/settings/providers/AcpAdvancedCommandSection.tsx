import { CaretRight } from '@phosphor-icons/react';
import type { ProviderModelConfigItem } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import { SelectMenu } from '../../ui/SelectMenu';
import { INPUT_FIELD_CLASS } from '../shared';

export interface AcpAdvancedCommandSectionProps {
  locale: EffectiveLocale;
  isCustom: boolean;
  enabled: boolean;
  defaultCommand: string;
  defaultArgs: readonly string[];
  nameValue: string;
  commandValue: string;
  argsValue: string;
  modelValue: string;
  fallbackValue?: string;
  enabledNativeModels?: readonly ProviderModelConfigItem[];
  advancedOpen: boolean;
  busy: boolean;
  canConfigure: boolean;
  onChangeName: (value: string) => void;
  onChangeCommand: (value: string) => void;
  onChangeArgs: (value: string) => void;
  onChangeModel: (value: string) => void;
  onChangeFallback?: (value: string) => void;
  onToggleAdvanced: (open: boolean) => void;
  onConfigure: (
    nextEnabled: boolean,
    probeNow: boolean,
    extra?: { defaultModelOverride?: string; fallbackModelOverride?: string; resetCommandDefaults?: boolean }
  ) => Promise<void>;
}

export function AcpAdvancedCommandSection({
  locale,
  isCustom,
  enabled,
  defaultCommand,
  defaultArgs,
  nameValue,
  commandValue,
  argsValue,
  modelValue,
  fallbackValue = '',
  enabledNativeModels = [],
  advancedOpen,
  busy,
  canConfigure,
  onChangeName,
  onChangeCommand,
  onChangeArgs,
  onChangeModel,
  onChangeFallback,
  onToggleAdvanced,
  onConfigure
}: AcpAdvancedCommandSectionProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  return (
    <details
      open={advancedOpen}
      onToggle={(e) => onToggleAdvanced(e.currentTarget.open)}
      className="group border-t border-[var(--edge-whisper)] pt-4"
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors select-none">
        <CaretRight
          size={12}
          weight="bold"
          className="transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        <span>{zh ? '高级命令配置' : 'Advanced command settings'}</span>
      </summary>

      <div className="mt-4 flex flex-col gap-3.5">
        {isCustom && (
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {zh ? '显示名称' : 'Display name'}
            </label>
            <input
              type="text"
              value={nameValue}
              onChange={(e) => onChangeName(e.target.value)}
              className={`w-full px-3 py-2 text-[12.5px] ${INPUT_FIELD_CLASS}`}
            />
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {zh ? '启动命令' : 'Command'}
          </label>
          <input
            type="text"
            autoComplete="off"
            value={commandValue}
            onChange={(e) => onChangeCommand(e.target.value)}
            placeholder={defaultCommand || 'my-agent'}
            className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {zh ? '启动参数' : 'Arguments'}
          </label>
          <input
            type="text"
            autoComplete="off"
            value={argsValue}
            onChange={(e) => onChangeArgs(e.target.value)}
            placeholder={defaultArgs.join(' ') || '--acp'}
            className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {zh ? '默认模型（可选）' : 'Default model (optional)'}
          </label>
          <input
            type="text"
            autoComplete="off"
            value={modelValue}
            onChange={(e) => onChangeModel(e.target.value)}
            placeholder={zh ? '留空使用引擎默认模型' : 'Leave blank for agent default'}
            className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
          />
        </div>

        {onChangeFallback && (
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
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {!isCustom ? (
            <button
              type="button"
              disabled={busy || !canConfigure}
              onClick={() => void onConfigure(enabled, enabled, { resetCommandDefaults: true })}
              className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {zh ? '恢复默认命令' : 'Reset defaults'}
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            {enabled && (
              <button
                type="button"
                disabled={busy || !canConfigure}
                onClick={() => void onConfigure(true, false)}
                className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                {m.settings.bridgeSaveConfig}
              </button>
            )}
            <button
              type="button"
              disabled={busy || !canConfigure}
              onClick={() => void onConfigure(true, true)}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {busy
                ? m.settings.detecting
                : enabled
                  ? zh
                    ? '保存并重新检测'
                    : 'Save & verify'
                  : zh
                    ? '保存并启用'
                    : 'Save & enable'}
            </button>
          </div>
        </div>
      </div>
    </details>
  );
}
