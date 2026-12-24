import { useEffect, useRef, useState } from 'react';
import { X } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../../../i18n';

export interface UninstallManagedAgentModalProps {
  open: boolean;
  locale: EffectiveLocale;
  displayName: string;
  managedSizeBytes?: number;
  externalBinaryPath?: string;
  removableConfigPaths?: readonly string[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: (purgeOfficialConfig: boolean) => Promise<void> | void;
}

export function formatManagedBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return '< 0.1 MB';
  }
  const mb = bytes / (1024 * 1024);
  return mb < 0.1 ? '< 0.1 MB' : `${mb.toFixed(1)} MB`;
}

export function invokeUninstallConfirmClick(
  onConfirm: (purgeOfficialConfig: boolean) => Promise<void> | void,
  purgeOfficialConfig: boolean
): void {
  void Promise.resolve(onConfirm(purgeOfficialConfig)).catch(() => undefined);
}

export async function executeUninstallModalConfirm(params: {
  onUninstallAgent?: (purgeOfficialConfig: boolean) => Promise<void> | void;
  purgeOfficialConfig: boolean;
  busy: boolean;
  setBusy: (next: boolean) => void;
  setOpen: (next: boolean) => void;
}): Promise<void> {
  if (!params.onUninstallAgent || params.busy) return;
  params.setBusy(true);
  try {
    await params.onUninstallAgent(params.purgeOfficialConfig);
  } catch {
    // Failure is already surfaced via parent error handler & lifecycle progress strip.
  } finally {
    params.setOpen(false);
    params.setBusy(false);
  }
}

export function UninstallManagedAgentModal({
  open,
  locale,
  displayName,
  managedSizeBytes,
  externalBinaryPath,
  removableConfigPaths = [],
  busy,
  onCancel,
  onConfirm
}: UninstallManagedAgentModalProps) {
  const zh = locale === 'zh-CN';
  const hasExternalCoexistence = Boolean(externalBinaryPath && externalBinaryPath.trim().length > 0);
  // Default-checked (`true`) when no external installation exists so uninstall leaves zero residue;
  // default-unchecked (`false`) when a coexisting external binary is detected to protect its auth/config.
  const [purgeOfficialConfig, setPurgeOfficialConfig] = useState(!hasExternalCoexistence);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setPurgeOfficialConfig(!hasExternalCoexistence);
    }
    prevOpenRef.current = open;
  }, [open, hasExternalCoexistence]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const sizeLabel = formatManagedBytes(managedSizeBytes);

  return (
    <div
      data-testid="uninstall-managed-agent-modal"
      role="dialog"
      aria-modal="true"
      aria-label={zh ? `卸载 ${displayName}` : `Uninstall ${displayName}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div className="flex w-[min(460px,calc(100vw-48px))] flex-col gap-4 rounded-[20px] bg-[var(--surface-elevated)] p-6 text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-dialog)]">
        {/* Title + Close */}
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
            {zh ? `卸载 ${displayName}？` : `Uninstall ${displayName}?`}
          </h3>
          <button
            type="button"
            disabled={busy}
            aria-label={zh ? '关闭' : 'Close'}
            onClick={onCancel}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <X size={15} weight="regular" aria-hidden="true" />
          </button>
        </div>

        {/* 3 Concise Bullets (flat, zero nested cards) */}
        <ul className="flex list-disc flex-col gap-1.5 pl-4 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
          <li>
            {zh
              ? `移除 Fugue 托管的程序副本（预计释放 ${sizeLabel}）`
              : `Remove the Fugue-managed copy (frees ~${sizeLabel})`}
          </li>
          <li>
            {zh
              ? `从对话引擎列表中移除 ${displayName}`
              : `Remove ${displayName} from the conversation engine picker`}
          </li>
          <li>
            {zh
              ? '你的历史对话记录与项目代码完全保留，不受影响'
              : 'Your conversation history and project files remain completely untouched'}
          </li>
        </ul>

        {/* Hairline + Default-Checked Official Config Purge Option */}
        <div className="flex flex-col gap-2.5 border-t border-[var(--edge-whisper)] pt-4">
          <label className="flex cursor-pointer items-start gap-2.5 select-none">
            <input
              type="checkbox"
              data-testid="uninstall-purge-config-checkbox"
              checked={purgeOfficialConfig}
              disabled={busy}
              onChange={(e) => setPurgeOfficialConfig(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded accent-[var(--accent)]"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                {zh
                  ? '同时清除官方登录态与本地配置目录'
                  : 'Also clear official sign-in state and local config directories'}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                {hasExternalCoexistence
                  ? zh
                    ? `检测到本机同时存在外部安装（${externalBinaryPath}），已默认取消勾选以保护其共享登录态与配置`
                    : `Another system installation was detected (${externalBinaryPath}). Unchecked by default so its shared sign-in state and config remain intact.`
                  : zh
                    ? '取消勾选可保留账号登录态，重装后免登'
                    : 'Uncheck to keep your account signed in if you reinstall later'}
              </span>
            </span>
          </label>

          {purgeOfficialConfig && removableConfigPaths.length > 0 && (
            <div
              data-testid="uninstall-purge-paths"
              className="max-h-[120px] overflow-auto rounded-[10px] bg-[var(--surface-code)] px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)] select-text"
            >
              {removableConfigPaths.map((absPath) => (
                <div key={absPath} className="truncate" title={absPath}>
                  {absPath}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="mt-1 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-full bg-[var(--surface-field)] px-4 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            {zh ? '取消' : 'Cancel'}
          </button>
          <button
            type="button"
            data-testid="uninstall-confirm-btn"
            disabled={busy}
            onClick={() => invokeUninstallConfirmClick(onConfirm, purgeOfficialConfig)}
            className="rounded-full bg-[#BE123C] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#9F1239] disabled:opacity-55 transition-colors cursor-pointer"
          >
            {busy
              ? zh
                ? '卸载中…'
                : 'Uninstalling…'
              : zh
                ? '确认卸载'
                : 'Uninstall'}
          </button>
        </div>
      </div>
    </div>
  );
}
