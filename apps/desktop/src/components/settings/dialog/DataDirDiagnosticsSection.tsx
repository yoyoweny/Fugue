import { useState } from 'react';
import { ArrowClockwise, FolderOpen } from '@phosphor-icons/react';
import type { ProviderVaultState } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';

export interface DataDirDiagnosticsSectionProps {
  locale: EffectiveLocale;
  dataDirPath?: string | null;
  vaultState?: ProviderVaultState;
  onRevealDataDir?: () => Promise<void>;
  onRestartDaemon?: () => Promise<void> | void;
  onError: (message: string | null) => void;
}

export function DataDirDiagnosticsSection({
  locale,
  dataDirPath,
  vaultState,
  onRevealDataDir,
  onRestartDaemon,
  onError
}: DataDirDiagnosticsSectionProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const [busyRevealDataDir, setBusyRevealDataDir] = useState(false);
  const [restartingEngine, setRestartingEngine] = useState(false);

  const isVaultBlocked = vaultState === 'locked' || vaultState === 'corrupt';
  const showDataDirRow = Boolean(dataDirPath) || Boolean(onRevealDataDir);
  const showVaultRestartRow = isVaultBlocked && Boolean(onRestartDaemon);

  if (!showDataDirRow && !showVaultRestartRow) {
    return null;
  }

  const handleRevealDataDir = async () => {
    if (!onRevealDataDir || busyRevealDataDir) return;
    onError(null);
    setBusyRevealDataDir(true);
    try {
      await onRevealDataDir();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRevealDataDir(false);
    }
  };

  const handleRestartEngine = async () => {
    if (!onRestartDaemon || restartingEngine) return;
    onError(null);
    setRestartingEngine(true);
    try {
      await onRestartDaemon();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestartingEngine(false);
    }
  };

  return (
    <div className="flex flex-col" data-testid="settings-data-dir-section">
      <div className={FLAT_SECTION_HEADING_CLASS}>
        {zh ? '数据目录与诊断日志' : 'Data Directory & Diagnostics'}
      </div>
      <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
        {showDataDirRow && (
          <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex-1 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.dataDirLabel}
              </span>
              {dataDirPath && (
                <span
                  title={dataDirPath}
                  className="truncate font-mono text-[11.5px] text-[var(--ink-muted)]"
                >
                  {dataDirPath}
                </span>
              )}
            </div>
            {onRevealDataDir && (
              <button
                type="button"
                disabled={busyRevealDataDir}
                onClick={() => void handleRevealDataDir()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <FolderOpen size={13} weight="regular" aria-hidden="true" />
                <span>{m.settings.revealDataDir}</span>
              </button>
            )}
          </div>
        )}

        {showVaultRestartRow && (
          <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex-1 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {vaultState === 'corrupt'
                  ? m.settings.vaultCorruptTitle
                  : m.settings.vaultLockedTitle}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {vaultState === 'corrupt'
                  ? m.settings.vaultCorruptDesc
                  : m.settings.vaultLockedDesc}
              </span>
            </div>
            <button
              type="button"
              disabled={restartingEngine}
              onClick={() => void handleRestartEngine()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <ArrowClockwise
                size={13}
                weight="regular"
                className={restartingEngine ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>{m.settings.vaultRestartDaemon}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
