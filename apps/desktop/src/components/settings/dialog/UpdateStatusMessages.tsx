import {
  ArrowCircleUp,
  CaretDown,
  CaretRight,
  Check,
  WarningCircle
} from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AppUpdateState } from '../../../services/updater-client';

export interface UpdateStatusReadoutProps {
  locale: EffectiveLocale;
  updateState: AppUpdateState;
  currentVersionBare: string;
  targetVersion: string;
  downloadPercent?: number;
}

export function UpdateStatusReadout({
  locale,
  updateState,
  currentVersionBare,
  targetVersion,
  downloadPercent
}: UpdateStatusReadoutProps) {
  const m = getMessages(locale);

  if (!updateState.supported) {
    return <span className="text-[var(--ink-muted)]">{m.updater.unavailableInWeb}</span>;
  }
  switch (updateState.status) {
    case 'checking':
      return <span className="text-[var(--ink-muted)]">{m.updater.checking}</span>;
    case 'up-to-date':
      return (
        <span className="inline-flex items-center gap-1 text-[var(--tone-emerald)]">
          <Check size={13} weight="bold" aria-hidden="true" />
          <span>{m.updater.upToDate}</span>
        </span>
      );
    case 'available':
      return (
        <span className="font-medium text-[var(--accent-ink)]">
          {m.updater.available(targetVersion)}
        </span>
      );
    case 'downloading':
      return (
        <span className="font-medium text-[var(--accent-ink)] tabular-nums">
          {m.updater.downloading(targetVersion, downloadPercent)}
        </span>
      );
    case 'ready':
      return (
        <span className="inline-flex items-center gap-1 font-medium text-[var(--tone-emerald)]">
          <ArrowCircleUp size={13} weight="fill" aria-hidden="true" />
          <span>{m.updater.readyTitle(targetVersion)}</span>
        </span>
      );
    default:
      return currentVersionBare ? (
        <span className="text-[var(--ink-muted)]">
          {m.updater.currentVersion(currentVersionBare)}
        </span>
      ) : null;
  }
}

export interface UpdateStatusExtrasProps {
  locale: EffectiveLocale;
  updateState: AppUpdateState;
  targetVersion: string;
  latestVersionBare: string;
  releaseNotesText: string;
  downloadPercent?: number;
  showReleaseNotes: boolean;
  onToggleReleaseNotes: () => void;
}

export function UpdateStatusExtras({
  locale,
  updateState,
  targetVersion,
  latestVersionBare,
  releaseNotesText,
  downloadPercent,
  showReleaseNotes,
  onToggleReleaseNotes
}: UpdateStatusExtrasProps) {
  const m = getMessages(locale);
  if (!updateState.supported) {
    return null;
  }

  return (
    <>
      {updateState.status === 'downloading' && (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={downloadPercent}
          aria-label={m.updater.downloading(targetVersion, downloadPercent)}
          className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-field)]"
        >
          {downloadPercent !== undefined ? (
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200 ease-out"
              style={{ width: `${downloadPercent}%` }}
            />
          ) : (
            <div className="h-full w-1/3 rounded-full bg-[var(--accent)] animate-pulse" />
          )}
        </div>
      )}

      {updateState.isReadOnlyVolume && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-amber)]"
        >
          <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{m.updater.readOnlyVolumeHint}</span>
        </div>
      )}

      {updateState.manualInstallRequired && !updateState.isReadOnlyVolume && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-amber)]"
        >
          <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{m.updater.manualInstallHint}</span>
        </div>
      )}

      {updateState.status === 'error' &&
        !updateState.isReadOnlyVolume &&
        !updateState.manualInstallRequired &&
        updateState.error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-rose)]"
        >
          <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{updateState.error}</span>
        </div>
      )}

      {releaseNotesText.length > 0 && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            aria-expanded={showReleaseNotes}
            onClick={onToggleReleaseNotes}
            className="inline-flex w-fit items-center gap-1.5 rounded-md py-0.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {showReleaseNotes ? (
              <CaretDown size={12} weight="bold" aria-hidden="true" />
            ) : (
              <CaretRight size={12} weight="bold" aria-hidden="true" />
            )}
            <span>{m.updater.releaseNotes}</span>
            {latestVersionBare && (
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                v{latestVersionBare}
              </span>
            )}
          </button>
          {showReleaseNotes && (
            <div className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--surface-field)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
              {releaseNotesText}
            </div>
          )}
        </div>
      )}
    </>
  );
}
