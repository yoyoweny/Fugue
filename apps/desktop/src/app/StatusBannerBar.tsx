import { WarningCircle, X } from '@phosphor-icons/react';
import type { EffectiveLocale, Messages } from '../i18n';
import type { DesktopVaultRecoveryNotice } from '../services/desktop-bridge';
import type { SystemAlertItem } from '../state/workbench-store';

export function formatVaultRecoveryNotice(
  notice: Pick<DesktopVaultRecoveryNotice, 'kind' | 'backupFiles'>,
  locale: EffectiveLocale
): string {
  const backupList = notice.backupFiles.filter((f) => f.trim().length > 0).join(', ');
  if (locale === 'zh-CN') {
    if (notice.kind === 'legacy_v2_migrated') {
      const backupPart = backupList ? `（已安全备份：${backupList}）` : '';
      return `升级期间已自动迁移旧版加密 API 凭证${backupPart}。请在「设置 → 模型与供应商」重新填写 API Key，或解锁云同步恢复。`;
    }
    const backupPart = backupList ? `（已安全备份至 ${backupList}）` : '';
    return `未能解锁本地凭证密钥库${backupPart}，原有密钥文件已保留。请检查系统凭证权限，或在「设置 → 模型与供应商」重新填写 API Key / 解锁云同步。`;
  }
  if (notice.kind === 'legacy_v2_migrated') {
    const backupPart = backupList ? ` (${backupList})` : '';
    return `Legacy encrypted API credentials were safely backed up${backupPart} during upgrade. Re-enter your provider API keys in Settings or unlock Cloud Sync to restore them.`;
  }
  const backupPart = backupList ? ` (backup saved to ${backupList})` : '';
  return `Could not unlock the local credential vault key${backupPart}; your existing key file was preserved. Verify OS credential access or re-enter provider API keys in Settings.`;
}

export function formatDaemonRecoveryFailedBanner(
  detail: string,
  locale: EffectiveLocale
): string {
  return locale === 'zh-CN'
    ? `更新安装未完成且本地服务恢复失败：${detail}。请点击重试重启服务。`
    : `Update install did not complete and local daemon recovery failed: ${detail}. Click Retry Restart Service to recover.`;
}

export function formatHistoryErrorBanner(
  detail: string,
  locale: EffectiveLocale
): string {
  return locale === 'zh-CN'
    ? `加载会话历史失败：${detail}`
    : `Failed to load conversation history: ${detail}`;
}

export function formatSystemAlertMessage(
  alert: SystemAlertItem,
  locale: EffectiveLocale
): string {
  if (alert.kind === 'vault-recovery') {
    return formatVaultRecoveryNotice(
      { kind: alert.noticeKind, backupFiles: alert.backupFiles },
      locale
    );
  }
  if (alert.kind === 'daemon-recovery') {
    return formatDaemonRecoveryFailedBanner(alert.detail, locale);
  }
  return formatHistoryErrorBanner(alert.detail, locale);
}

export interface StatusBannerBarProps {
  alerts: readonly SystemAlertItem[];
  locale: EffectiveLocale;
  m: Messages;
  onOpenSettings: () => void;
  onRestartDaemon: () => void;
  onRetryHistory: (projectId: string, agentId: string) => void;
  onDismiss: (id: SystemAlertItem['id']) => void;
}

/**
 * Clean flat single-layer global alert strip (Warm Atelier 2026) dedicated exclusively to
 * high-priority actionable alerts (`vault-recovery`, `daemon-recovery`, `history-error`),
 * completely decoupled from routine transient `statusBanner` notifications.
 */
export function StatusBannerBar({
  alerts,
  locale,
  m,
  onOpenSettings,
  onRestartDaemon,
  onRetryHistory,
  onDismiss
}: StatusBannerBarProps) {
  const activeAlert = alerts[0];
  if (!activeAlert) {
    return null;
  }

  const message = formatSystemAlertMessage(activeAlert, locale);
  const zh = locale === 'zh-CN';

  return (
    <div
      role="alert"
      aria-live="polite"
      data-testid="global-status-banner"
      data-alert-kind={activeAlert.kind}
      className="flex shrink-0 items-center gap-2.5 border-b border-[var(--edge-subtle)] bg-[var(--surface-muted)] px-4 py-2 text-[12.5px] leading-[1.45] text-[var(--ink-primary)]"
    >
      <WarningCircle
        size={15}
        weight="fill"
        className="shrink-0 text-[var(--tone-amber)]"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 break-words">{message}</span>
      <div className="flex shrink-0 items-center gap-1">
        {activeAlert.kind === 'vault-recovery' && (
          <button
            type="button"
            data-testid="alert-action-open-settings"
            onClick={onOpenSettings}
            className="rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
          >
            {zh ? '打开设置' : 'Open Settings'}
          </button>
        )}
        {activeAlert.kind === 'daemon-recovery' && (
          <button
            type="button"
            data-testid="alert-action-restart-daemon"
            onClick={onRestartDaemon}
            className="rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
          >
            {zh ? '重试重启服务' : 'Retry Restart Service'}
          </button>
        )}
        {activeAlert.kind === 'history-error' && (
          <button
            type="button"
            data-testid="alert-action-retry-history"
            onClick={() => onRetryHistory(activeAlert.projectId, activeAlert.agentId)}
            className="rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
          >
            {zh ? '重试加载' : 'Retry Load'}
          </button>
        )}
        <button
          type="button"
          data-testid="alert-action-dismiss"
          aria-label={m.common.close}
          title={m.common.close}
          onClick={() => onDismiss(activeAlert.id)}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <X size={13} weight="bold" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
