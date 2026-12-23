import { useCallback, useEffect, useState } from 'react';
import { ArrowClockwise, Broom, CheckCircle } from '@phosphor-icons/react';
import type {
  SystemClearCachesRpcResult,
  SystemStorageStatsRpcResult
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';

export function formatStorageBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface StorageCacheSectionProps {
  locale: EffectiveLocale;
  resetNonce: number;
  onGetStorageStats?: () => Promise<SystemStorageStatsRpcResult>;
  onClearSafeCaches?: () => Promise<SystemClearCachesRpcResult>;
  onError: (message: string | null) => void;
}

export function StorageCacheSection({
  locale,
  resetNonce,
  onGetStorageStats,
  onClearSafeCaches,
  onError
}: StorageCacheSectionProps) {
  const zh = locale === 'zh-CN';
  const [stats, setStats] = useState<SystemStorageStatsRpcResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearedNotice, setClearedNotice] = useState<string | null>(null);

  const refreshStats = useCallback(async () => {
    if (!onGetStorageStats) return;
    setLoading(true);
    try {
      const next = await onGetStorageStats();
      setStats(next);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onError, onGetStorageStats]);

  useEffect(() => {
    setClearedNotice(null);
    void refreshStats();
  }, [refreshStats, resetNonce]);

  if (!onGetStorageStats && !onClearSafeCaches) {
    return null;
  }

  const handleClearCaches = async () => {
    if (!onClearSafeCaches || clearing) return;
    onError(null);
    setClearing(true);
    try {
      const res = await onClearSafeCaches();
      setStats(res.stats);
      const removedCount = res.reclaimedArtifactsCount + res.reclaimedLogFilesCount;
      setClearedNotice(
        zh
          ? `已安全清理 ${formatStorageBytes(res.freedBytes)}（移除 ${removedCount} 个缓存文件并执行增量回收）`
          : `Safely freed ${formatStorageBytes(res.freedBytes)} (${removedCount} cached files removed + incremental vacuum)`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setClearing(false);
    }
  };

  const dbTotalBytes = stats ? stats.dbBytes + stats.walBytes : 0;
  const cacheTotalBytes = stats ? stats.artifactsBytes + stats.logsBytes : 0;

  return (
    <div className="flex flex-col" data-testid="settings-storage-cache-section">
      <div className="flex items-center justify-between gap-2">
        <div className={FLAT_SECTION_HEADING_CLASS}>
          {zh ? '存储与缓存' : 'Storage & Cache'}
        </div>
        {onGetStorageStats && (
          <button
            type="button"
            disabled={loading}
            aria-label={zh ? '刷新存储统计' : 'Refresh storage stats'}
            onClick={() => void refreshStats()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            <ArrowClockwise
              size={13}
              weight="regular"
              className={loading ? 'animate-spin' : ''}
              aria-hidden="true"
            />
          </button>
        )}
      </div>

      <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
        <div className="grid grid-cols-3 gap-4 py-3.5">
          <div className="flex flex-col gap-0.5">
            <span className="text-[11.5px] text-[var(--ink-muted)]">
              {zh ? '本地数据库' : 'Local Database'}
            </span>
            <span
              data-testid="storage-db-bytes"
              className="font-mono text-[13.5px] font-medium tabular-nums text-[var(--ink-primary)]"
            >
              {stats ? formatStorageBytes(dbTotalBytes) : '—'}
            </span>
            <span className="text-[11px] text-[var(--ink-muted)]">
              {stats?.autoVacuumMode === 'INCREMENTAL'
                ? zh
                  ? '增量回收已启用'
                  : 'Incremental vacuum'
                : 'SQLite'}
            </span>
          </div>

          <div className="flex flex-col gap-0.5">
            <span className="text-[11.5px] text-[var(--ink-muted)]">
              {zh ? '缓存与临时日志' : 'Cache & Logs'}
            </span>
            <span
              data-testid="storage-cache-bytes"
              className="font-mono text-[13.5px] font-medium tabular-nums text-[var(--ink-primary)]"
            >
              {stats ? formatStorageBytes(cacheTotalBytes) : '—'}
            </span>
            <span className="text-[11px] text-[var(--ink-muted)]">
              {zh ? '可安全重建' : 'Safe to rebuild'}
            </span>
          </div>

          <div className="flex flex-col gap-0.5">
            <span className="text-[11.5px] text-[var(--ink-muted)]">
              {zh ? '预计可释放' : 'Reclaimable'}
            </span>
            <span
              data-testid="storage-reclaimable-bytes"
              className="font-mono text-[13.5px] font-medium tabular-nums text-[var(--accent-ink)]"
            >
              {stats ? formatStorageBytes(stats.totalReclaimableBytes) : '—'}
            </span>
            <span className="text-[11px] text-[var(--ink-muted)]">
              {zh ? '含空闲数据库页' : 'Includes DB freelist'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {zh ? '一键安全清理缓存' : 'Clear Safe Cache'}
            </span>
            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {zh
                ? '仅清理过期产物快照、诊断日志并执行数据库增量回收；绝不删除任何对话、记忆、技能或凭据。'
                : 'Clears archived trace artifacts, logs, and runs incremental SQLite vacuum. Never deletes chats, memory, skills, or credentials.'}
            </span>
            {clearedNotice && (
              <span
                role="status"
                data-testid="storage-cleared-notice"
                className="mt-1 inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--tone-emerald)]"
              >
                <CheckCircle size={13} weight="fill" aria-hidden="true" />
                <span>{clearedNotice}</span>
              </span>
            )}
          </div>
          {onClearSafeCaches && (
            <button
              type="button"
              data-testid="clear-safe-cache-btn"
              disabled={clearing}
              onClick={() => void handleClearCaches()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <Broom size={13.5} weight="regular" aria-hidden="true" />
              <span>
                {clearing
                  ? zh
                    ? '清理中…'
                    : 'Clearing…'
                  : zh
                    ? '安全清理缓存'
                    : 'Clear Safe Cache'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
