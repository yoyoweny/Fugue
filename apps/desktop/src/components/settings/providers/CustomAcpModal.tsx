import type { FormEvent } from 'react';
import { Plus } from '@phosphor-icons/react';
import type { ProviderModelConfigItem } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import { DialogShell } from '../../ui/DialogShell';
import { SelectMenu } from '../../ui/SelectMenu';
import { INPUT_FIELD_CLASS } from '../shared';

export interface CustomAcpFormProps {
  locale: EffectiveLocale;
  name: string;
  command: string;
  args: string;
  model: string;
  backupModel: string;
  enabledNativeModels: readonly ProviderModelConfigItem[];
  busy: boolean;
  canSubmit: boolean;
  onChangeName: (value: string) => void;
  onChangeCommand: (value: string) => void;
  onChangeArgs: (value: string) => void;
  onChangeModel: (value: string) => void;
  onChangeBackupModel: (value: string) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent) => Promise<void>;
}

export function CustomAcpForm({
  locale,
  name,
  command,
  args,
  model,
  backupModel,
  enabledNativeModels,
  busy,
  canSubmit,
  onChangeName,
  onChangeCommand,
  onChangeArgs,
  onChangeModel,
  onChangeBackupModel,
  onCancel,
  onSubmit
}: CustomAcpFormProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  return (
    <form
      onSubmit={(e) => void onSubmit(e)}
      data-testid="add-custom-native-agent-form"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1 border-b border-[var(--edge-whisper)] pb-3">
        <div className="flex items-center gap-2">
          <Plus size={15} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
            {zh ? '添加自定义本地 CLI 引擎' : 'Add Custom Local CLI Engine'}
          </h3>
        </div>
        <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
          {zh
            ? '接入任意支持本地标准通信的命令行智能体，立即可在对话中统一调度。'
            : 'Connect any local CLI engine supporting standard stdio agent communication.'}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
          {zh ? '名称' : 'Display name'}
        </label>
        <input
          type="text"
          required
          value={name}
          onChange={(e) => onChangeName(e.target.value)}
          placeholder={zh ? '例如：我的本地代码引擎' : 'e.g. My Local CLI'}
          className={`w-full px-3 py-2 text-[12.5px] ${INPUT_FIELD_CLASS}`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
          {zh ? '启动命令' : 'Command'}
        </label>
        <input
          type="text"
          required
          autoComplete="off"
          value={command}
          onChange={(e) => onChangeCommand(e.target.value)}
          placeholder="my-agent"
          className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
          {zh ? '启动参数（可选）' : 'Arguments (optional)'}
        </label>
        <input
          type="text"
          autoComplete="off"
          value={args}
          onChange={(e) => onChangeArgs(e.target.value)}
          placeholder="--acp"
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
          value={model}
          onChange={(e) => onChangeModel(e.target.value)}
          placeholder={zh ? '留空使用默认模型' : 'Leave blank for default'}
          className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
          {m.settings.bridgeFallbackLabel}
        </label>
        <SelectMenu
          ariaLabel={m.settings.bridgeFallbackLabel}
          value={backupModel}
          options={[
            { value: '', label: m.settings.clearFallback },
            ...enabledNativeModels.map((item) => ({
              value: item.modelId,
              label: item.displayName,
              description: item.modelId
            }))
          ]}
          onChange={onChangeBackupModel}
        />
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
        >
          {m.common.cancel}
        </button>
        <button
          type="submit"
          disabled={busy || !canSubmit || !name.trim() || !command.trim()}
          className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 transition-colors cursor-pointer"
        >
          {busy ? m.settings.detecting : zh ? '检测并添加' : 'Detect & add'}
        </button>
      </div>
    </form>
  );
}

export interface CustomAcpModalProps extends CustomAcpFormProps {
  open: boolean;
}

export function CustomAcpModal({ open, onCancel, locale, ...formProps }: CustomAcpModalProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  return (
    <DialogShell
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onCancel();
        }
      }}
      title={zh ? '添加自定义本地 CLI 引擎' : 'Add Custom Local CLI Engine'}
      closeLabel={m.common.close}
      size="sm"
      layer="nested"
    >
      <div className="overflow-y-auto px-6 pb-5">
        <CustomAcpForm locale={locale} onCancel={onCancel} {...formProps} />
      </div>
    </DialogShell>
  );
}
