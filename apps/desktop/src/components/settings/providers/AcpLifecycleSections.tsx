import { useState } from 'react';
import { CaretDown, CaretRight, Check, Copy } from '@phosphor-icons/react';
import type { AcpAgentInstallProgress, AcpRegistryMirrorId } from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { formatManagedBytes } from './UninstallManagedAgentModal';

export function formatLifecyclePhaseLabel(
  progress: AcpAgentInstallProgress,
  locale: EffectiveLocale
): string {
  const zh = locale === 'zh-CN';
  switch (progress.phase) {
    case 'bootstrapping_runtime':
      return zh ? '正在准备运行环境…' : 'Preparing runtime environment…';
    case 'downloading':
      return zh ? '正在下载程序包…' : 'Downloading package…';
    case 'installing':
      return zh
        ? progress.operation === 'update'
          ? '正在更新组件…'
          : '正在安装组件…'
        : progress.operation === 'update'
          ? 'Updating components…'
          : 'Installing components…';
    case 'verifying':
      return zh ? '正在校验安装结果…' : 'Verifying installation…';
    case 'stopping':
      return zh ? '正在停止运行中的进程…' : 'Stopping running processes…';
    case 'cleaning':
      return zh ? '正在清理托管文件…' : 'Cleaning managed files…';
    case 'done':
      return zh ? '已完成' : 'Complete';
    case 'cancelled':
      return zh ? '已取消' : 'Cancelled';
    case 'failed':
      return zh
        ? progress.operation === 'update'
          ? '更新未能完成'
          : progress.operation === 'uninstall'
            ? '卸载未能完成'
            : '安装未能完成'
        : progress.operation === 'update'
          ? 'Update failed'
          : progress.operation === 'uninstall'
            ? 'Uninstall failed'
            : 'Installation failed';
  }
}

export interface AcpDownloadSourceRowProps {
  locale: EffectiveLocale;
  mirror: AcpRegistryMirrorId;
  disabled: boolean;
  onChangeMirror: (mirror: AcpRegistryMirrorId) => void;
}

export function AcpDownloadSourceRow({
  locale,
  mirror,
  disabled,
  onChangeMirror
}: AcpDownloadSourceRowProps) {
  const zh = locale === 'zh-CN';
  return (
    <div
      data-testid="acp-download-source-row"
      className="flex flex-col gap-1.5 border-t border-[var(--edge-whisper)] pt-4"
    >
      <div className="flex items-center justify-between gap-4">
        <span className="text-[13px] font-medium text-[var(--ink-primary)]">
          {zh ? '下载源' : 'Download source'}
        </span>
        <div
          role="radiogroup"
          aria-label={zh ? '下载源' : 'Download source'}
          className="inline-flex items-center rounded-full bg-[var(--surface-field)] p-0.5 ring-1 ring-inset ring-[var(--edge-whisper)]"
        >
          {(
            [
              { id: 'official', label: zh ? '官方源' : 'Official' },
              { id: 'npmmirror', label: zh ? '国内镜像' : 'China mirror' }
            ] as const
          ).map((item) => {
            const active = mirror === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`acp-mirror-${item.id}`}
                disabled={disabled}
                onClick={() => {
                  if (!active) onChangeMirror(item.id);
                }}
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-[0_1px_2px_var(--shadow-composer-key)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
      {mirror === 'npmmirror' && (
        <p className="text-[12px] text-[var(--ink-muted)]">
          {zh
            ? '加速程序包下载，对话时仍直连官方服务'
            : 'Accelerates package downloads; conversations still connect directly to official services.'}
        </p>
      )}
    </div>
  );
}

export interface AcpLifecycleProgressStripProps {
  locale: EffectiveLocale;
  progress: AcpAgentInstallProgress;
  mirror: AcpRegistryMirrorId;
  onRetry: (overrideMirror?: AcpRegistryMirrorId) => void;
}

export function AcpLifecycleProgressStrip({
  locale,
  progress,
  mirror,
  onRetry
}: AcpLifecycleProgressStripProps) {
  const zh = locale === 'zh-CN';
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const isFailed = progress.phase === 'failed';
  const logLines = progress.logTail ?? [];
  const pct = Math.max(0, Math.min(100, Math.round(progress.percent ?? 0)));

  const copyLogs = () => {
    const text = [...logLines, ...(progress.error ? [progress.error] : [])].join('\n');
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedLogs(true);
    window.setTimeout(() => setCopiedLogs(false), 1_800);
  };

  if (isFailed) {
    return (
      <div
        data-testid="acp-install-error-strip"
        className="flex flex-col gap-2.5 rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-3 text-[12.5px] text-[var(--tone-rose)]"
      >
        <div className="flex flex-col gap-1">
          <span className="font-medium">{formatLifecyclePhaseLabel(progress, locale)}</span>
          {progress.error && (
            <span className="text-[12px] leading-relaxed opacity-90">{progress.error}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mirror === 'official' && progress.operation !== 'uninstall' && (
            <button
              type="button"
              data-testid="acp-retry-mirror-btn"
              onClick={() => onRetry('npmmirror')}
              className="rounded-full bg-[var(--surface-elevated)] px-3 py-1 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--surface-field)] transition-colors cursor-pointer"
            >
              {zh ? '切换国内镜像重试' : 'Retry with China mirror'}
            </button>
          )}
          <button
            type="button"
            data-testid="acp-retry-btn"
            onClick={() => onRetry()}
            className="rounded-full bg-[var(--surface-elevated)] px-3 py-1 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--surface-field)] transition-colors cursor-pointer"
          >
            {zh ? '重试' : 'Retry'}
          </button>
          {(logLines.length > 0 || progress.error) && (
            <button
              type="button"
              data-testid="acp-copy-logs-btn"
              onClick={copyLogs}
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-[var(--tone-rose)] hover:underline cursor-pointer"
            >
              {copiedLogs ? (
                <Check size={12} weight="bold" aria-hidden="true" />
              ) : (
                <Copy size={12} weight="regular" aria-hidden="true" />
              )}
              <span>{copiedLogs ? (zh ? '已复制' : 'Copied') : zh ? '复制日志' : 'Copy logs'}</span>
            </button>
          )}
        </div>
        {logLines.length > 0 && (
          <div className="flex flex-col gap-1.5 pt-0.5">
            <button
              type="button"
              data-testid="acp-toggle-logs-btn"
              onClick={() => setLogsExpanded((prev) => !prev)}
              className="inline-flex w-fit items-center gap-1 text-[11.5px] font-medium text-[var(--tone-rose)] opacity-85 hover:opacity-100 cursor-pointer"
            >
              {logsExpanded ? (
                <CaretDown size={11} weight="bold" aria-hidden="true" />
              ) : (
                <CaretRight size={11} weight="bold" aria-hidden="true" />
              )}
              <span>{zh ? '查看安装详情' : 'View details'}</span>
            </button>
            {logsExpanded && (
              <pre
                data-testid="acp-install-log-tail"
                className="max-h-[160px] overflow-auto rounded-[10px] bg-[var(--surface-code)] px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap break-words"
              >
                {logLines.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div data-testid="acp-install-progress-strip" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3 text-[12.5px]">
        <span className="truncate font-medium text-[var(--ink-primary)]">
          {formatLifecyclePhaseLabel(progress, locale)}
        </span>
        <span className="shrink-0 font-mono text-[12px] text-[var(--ink-muted)]">{pct}%</span>
      </div>
      <div
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--surface-field)]"
      >
        <div
          className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200 ease-out"
          style={{ width: `${Math.max(4, pct)}%` }}
        />
      </div>
      {logLines.length > 0 && (
        <div className="flex flex-col gap-1.5 pt-0.5">
          <button
            type="button"
            data-testid="acp-toggle-logs-btn"
            onClick={() => setLogsExpanded((prev) => !prev)}
            className="inline-flex w-fit items-center gap-1 text-[11.5px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {logsExpanded ? (
              <CaretDown size={11} weight="bold" aria-hidden="true" />
            ) : (
              <CaretRight size={11} weight="bold" aria-hidden="true" />
            )}
            <span>{zh ? '查看安装详情' : 'View details'}</span>
          </button>
          {logsExpanded && (
            <pre
              data-testid="acp-install-log-tail"
              className="max-h-[160px] overflow-auto rounded-[10px] bg-[var(--surface-code)] px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)] whitespace-pre-wrap break-words"
            >
              {logLines.join('\n')}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export interface AcpManagedUninstallFooterProps {
  locale: EffectiveLocale;
  managedSizeBytes?: number;
  disabled: boolean;
  onClickUninstall: () => void;
}

export function AcpManagedUninstallFooter({
  locale,
  managedSizeBytes,
  disabled,
  onClickUninstall
}: AcpManagedUninstallFooterProps) {
  const zh = locale === 'zh-CN';
  const sizeLabel = formatManagedBytes(managedSizeBytes);
  return (
    <div
      data-testid="acp-managed-footer"
      className="flex items-center justify-between gap-4 border-t border-[var(--edge-whisper)] pt-4"
    >
      <span className="text-[12px] text-[var(--ink-muted)]">
        {zh
          ? `由 Fugue 托管安装 · 约占用 ${sizeLabel}`
          : `Installed & managed by Fugue · ~${sizeLabel}`}
      </span>
      <button
        type="button"
        data-testid="acp-uninstall-btn"
        disabled={disabled}
        onClick={onClickUninstall}
        className="rounded-full px-2.5 py-1 text-[12px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
      >
        {zh ? '卸载' : 'Uninstall'}
      </button>
    </div>
  );
}
