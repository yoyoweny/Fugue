import { useEffect, useState } from 'react';
import { ArrowClockwise, ArrowSquareOut, DownloadSimple } from '@phosphor-icons/react';
import type {
  GeneralUserPreferences,
  PreferencesUpdateRpcParams,
  UpdateChannel
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import { setDesktopUpdateChannel, type AppUpdateState } from '../../../services/updater-client';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Switch } from '../../ui/Switch';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';
import { UpdateStatusExtras, UpdateStatusReadout } from './UpdateStatusMessages';

export interface UpdatesSectionProps {
  locale: EffectiveLocale;
  resetNonce: number;
  generalPreferences?: GeneralUserPreferences;
  updateState?: AppUpdateState;
  updateChannel?: UpdateChannel;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  onCheckForUpdate?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onSetAutoDownloadUpdates?: (enabled: boolean) => void;
  onChangeUpdateChannel?: (channel: UpdateChannel) => Promise<void> | void;
  onError: (message: string | null) => void;
}

export function UpdatesSection({
  locale,
  resetNonce,
  generalPreferences,
  updateState,
  updateChannel,
  onUpdateGeneralPreferences,
  onCheckForUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onSetAutoDownloadUpdates,
  onChangeUpdateChannel,
  onError
}: UpdatesSectionProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const effectiveUpdateState: AppUpdateState = updateState ?? {
    supported: false,
    currentVersion: '',
    status: 'idle',
    autoDownload: true
  };

  const [startingDownload, setStartingDownload] = useState(false);
  const [restartingUpdate, setRestartingUpdate] = useState(false);
  const [switchingChannel, setSwitchingChannel] = useState(false);
  const [localChannelOverride, setLocalChannelOverride] = useState<UpdateChannel | null>(null);
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);

  useEffect(() => {
    setStartingDownload(false);
    setRestartingUpdate(false);
    setLocalChannelOverride(null);
    setShowReleaseNotes(false);
  }, [resetNonce]);

  const effectiveUpdateChannel: UpdateChannel =
    localChannelOverride ??
    updateChannel ??
    effectiveUpdateState.channel ??
    generalPreferences?.updateChannel ??
    'stable';

  const handleChangeUpdateChannel = async (nextChannel: UpdateChannel) => {
    if (switchingChannel || nextChannel === effectiveUpdateChannel) return;
    setSwitchingChannel(true);
    setLocalChannelOverride(nextChannel);
    onError(null);
    try {
      if (onChangeUpdateChannel) {
        await Promise.resolve(onChangeUpdateChannel(nextChannel));
      } else {
        await setDesktopUpdateChannel(nextChannel).catch(() => undefined);
        if (onUpdateGeneralPreferences) {
          await onUpdateGeneralPreferences({ updateChannel: nextChannel });
        }
      }
    } catch (err) {
      setLocalChannelOverride(null);
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingChannel(false);
    }
  };

  const handleCheckForUpdate = async () => {
    if (!onCheckForUpdate || effectiveUpdateState.status === 'checking') return;
    try {
      await onCheckForUpdate();
    } catch {
      // Updater state machine surfaces errors via updateState.error.
    }
  };

  const handleDownloadUpdate = async () => {
    if (!onDownloadUpdate || startingDownload) return;
    setStartingDownload(true);
    try {
      await onDownloadUpdate();
    } catch {
      // Updater state machine surfaces errors via updateState.error.
    } finally {
      setStartingDownload(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!onInstallUpdate || restartingUpdate) return;
    setRestartingUpdate(true);
    try {
      await onInstallUpdate();
    } catch {
      // Updater state machine surfaces errors via updateState.error / isReadOnlyVolume.
    } finally {
      setRestartingUpdate(false);
    }
  };

  const currentVersionBare = effectiveUpdateState.currentVersion.trim().replace(/^v/i, '');
  const latestVersionBare = (effectiveUpdateState.latestVersion ?? '').trim().replace(/^v/i, '');
  const targetVersion = latestVersionBare || currentVersionBare;
  const releaseNotesText = effectiveUpdateState.releaseNotes?.trim() ?? '';
  const rawDownloadPercent =
    effectiveUpdateState.downloadProgress?.percent ??
    (effectiveUpdateState.downloadProgress?.total &&
    effectiveUpdateState.downloadProgress.total > 0
      ? (effectiveUpdateState.downloadProgress.downloaded /
          effectiveUpdateState.downloadProgress.total) *
        100
      : undefined);
  const downloadPercent =
    rawDownloadPercent !== undefined && Number.isFinite(rawDownloadPercent)
      ? Math.max(0, Math.min(100, Math.round(rawDownloadPercent)))
      : undefined;

  return (
    <div className="flex flex-col" data-testid="settings-updates-section">
      <div className={FLAT_SECTION_HEADING_CLASS}>
        {zh ? '更新频道与检查' : 'Updates & Channel'}
      </div>
      <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
        <section aria-label={m.updater.sectionTitle} className="flex flex-col gap-3.5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 flex flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {m.updater.sectionTitle}
                </span>
                {currentVersionBare && (
                  <span className="rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
                    v{currentVersionBare}
                  </span>
                )}
              </div>

              <div role="status" aria-live="polite" className="text-[12px] leading-relaxed">
                <UpdateStatusReadout
                  locale={locale}
                  updateState={effectiveUpdateState}
                  currentVersionBare={currentVersionBare}
                  targetVersion={targetVersion}
                  downloadPercent={downloadPercent}
                />
              </div>
            </div>

            {effectiveUpdateState.supported && (
              <div className="shrink-0">
                {effectiveUpdateState.status === 'ready' ? (
                  <button
                    type="button"
                    disabled={restartingUpdate || !onInstallUpdate}
                    onClick={() => void handleInstallUpdate()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <ArrowClockwise
                      size={13}
                      weight="regular"
                      className={restartingUpdate ? 'animate-spin' : ''}
                      aria-hidden="true"
                    />
                    <span>{restartingUpdate ? m.updater.restarting : m.updater.restartToUpdate}</span>
                  </button>
                ) : effectiveUpdateState.status === 'available' ? (
                  <button
                    type="button"
                    disabled={startingDownload || !onDownloadUpdate}
                    onClick={() => void handleDownloadUpdate()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    {effectiveUpdateState.manualInstallRequired ? (
                      <ArrowSquareOut size={13} weight="bold" aria-hidden="true" />
                    ) : (
                      <DownloadSimple size={13} weight="bold" aria-hidden="true" />
                    )}
                    <span>
                      {effectiveUpdateState.manualInstallRequired
                        ? m.updater.downloadFromGithub
                        : m.updater.downloadNow}
                    </span>
                  </button>
                ) : effectiveUpdateState.status === 'downloading' ? (
                  <span className="inline-flex h-7 w-7 items-center justify-center text-[var(--accent-ink)]">
                    <ArrowClockwise size={14} weight="regular" className="animate-spin" aria-hidden="true" />
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={effectiveUpdateState.status === 'checking' || !onCheckForUpdate}
                    onClick={() => void handleCheckForUpdate()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <ArrowClockwise
                      size={13}
                      weight="regular"
                      className={effectiveUpdateState.status === 'checking' ? 'animate-spin' : ''}
                      aria-hidden="true"
                    />
                    <span>
                      {effectiveUpdateState.status === 'checking'
                        ? m.updater.checking
                        : m.updater.checkNow}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>

          <UpdateStatusExtras
            locale={locale}
            updateState={effectiveUpdateState}
            targetVersion={targetVersion}
            latestVersionBare={latestVersionBare}
            releaseNotesText={releaseNotesText}
            downloadPercent={downloadPercent}
            showReleaseNotes={showReleaseNotes}
            onToggleReleaseNotes={() => setShowReleaseNotes((prev) => !prev)}
          />
        </section>

        <div className="flex flex-wrap items-center justify-between gap-4 py-4">
          <div className="min-w-0 flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {zh ? '更新频道' : 'Update Channel'}
            </span>
            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {zh
                ? '稳定版仅推送正式版本；尝鲜版可提前体验 Beta 预发布功能（支持静默后台下载）'
                : 'Stable delivers signed releases; Beta opts into prerelease builds with silent background downloads.'}
            </span>
          </div>
          <SegmentedControl
            ariaLabel={zh ? '更新频道' : 'Update Channel'}
            value={effectiveUpdateChannel}
            options={[
              { value: 'stable' as const, label: zh ? '稳定版 (Stable)' : 'Stable' },
              { value: 'beta' as const, label: zh ? '尝鲜版 (Beta)' : 'Beta' }
            ]}
            onChange={(nextCh) => void handleChangeUpdateChannel(nextCh)}
          />
        </div>

        <div className="flex items-center justify-between gap-4 py-4">
          <div className="min-w-0 flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {m.updater.autoDownloadLabel}
            </span>
            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {m.updater.autoDownloadDesc}
            </span>
          </div>
          <Switch
            checked={effectiveUpdateState.autoDownload}
            disabled={!onSetAutoDownloadUpdates}
            ariaLabel={m.updater.autoDownloadLabel}
            onCheckedChange={(checked) => onSetAutoDownloadUpdates?.(checked)}
          />
        </div>
      </div>
    </div>
  );
}
