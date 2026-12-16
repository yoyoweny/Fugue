import { useEffect, useRef, useState } from 'react';
import {
  ArrowCircleUp,
  ArrowClockwise,
  CaretDown,
  CaretRight,
  Check,
  DownloadSimple,
  FolderOpen,
  WarningCircle
} from '@phosphor-icons/react';
import {
  clampSwarmMaxWorkers,
  DEFAULT_GENERAL_USER_PREFERENCES,
  DEFAULT_SWARM_MAX_WORKERS,
  type GeneralUserPreferences,
  type PreferencesUpdateRpcParams,
  type UpdateChannel
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale, type LocalePreference } from '../../i18n';
import {
  setDesktopUpdateChannel,
  type AppUpdateState
} from '../../services/updater-client';
import type { SendShortcutPreference, ThemePreference } from '../../state/workbench-store';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Switch } from '../ui/Switch';
import { FLAT_SECTION_HEADING_CLASS } from './shared';

export interface GeneralSettingsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  generalPreferences?: GeneralUserPreferences;
  dataDirPath?: string | null;
  updateState?: AppUpdateState;
  updateChannel?: UpdateChannel;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeLocale: (pref: LocalePreference) => void;
  onChangeSendShortcut: (pref: SendShortcutPreference) => void;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  onRevealDataDir?: () => Promise<void>;
  onCheckForUpdate?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onSetAutoDownloadUpdates?: (enabled: boolean) => void;
  onChangeUpdateChannel?: (channel: UpdateChannel) => Promise<void> | void;
  onError: (message: string | null) => void;
}

export function GeneralSettingsPanel({
  locale,
  resetNonce,
  themePreference,
  localePreference,
  sendShortcut,
  generalPreferences,
  dataDirPath,
  updateState,
  updateChannel,
  onChangeTheme,
  onChangeLocale,
  onChangeSendShortcut,
  onUpdateGeneralPreferences,
  onRevealDataDir,
  onCheckForUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onSetAutoDownloadUpdates,
  onChangeUpdateChannel,
  onError
}: GeneralSettingsPanelProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const effectiveGeneralPrefs: GeneralUserPreferences =
    generalPreferences ?? DEFAULT_GENERAL_USER_PREFERENCES;
  const effectiveUpdateState: AppUpdateState = updateState ?? {
    supported: false,
    currentVersion: '',
    status: 'idle',
    autoDownload: true
  };

  const [customInstructionsDraft, setCustomInstructionsDraft] = useState(
    effectiveGeneralPrefs.customInstructions
  );
  const [customInstructionsSaved, setCustomInstructionsSaved] = useState(false);
  const [busyPreferences, setBusyPreferences] = useState(false);
  const [busyRevealDataDir, setBusyRevealDataDir] = useState(false);
  const [startingDownload, setStartingDownload] = useState(false);
  const [restartingUpdate, setRestartingUpdate] = useState(false);
  const [switchingChannel, setSwitchingChannel] = useState(false);
  const [localChannelOverride, setLocalChannelOverride] = useState<UpdateChannel | null>(null);
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);

  const effectiveUpdateChannel: UpdateChannel =
    localChannelOverride ??
    updateChannel ??
    effectiveUpdateState.channel ??
    effectiveGeneralPrefs.updateChannel ??
    'stable';

  const handleChangeUpdateChannel = async (nextChannel: UpdateChannel) => {
    if (switchingChannel || nextChannel === effectiveUpdateChannel) {
      return;
    }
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
  const customInstructionsFocusedRef = useRef(false);
  const savedIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCustomInstructionsDraft(effectiveGeneralPrefs.customInstructions);
    setCustomInstructionsSaved(false);
    setStartingDownload(false);
    setRestartingUpdate(false);
    setLocalChannelOverride(null);
    setShowReleaseNotes(false);
  }, [resetNonce]);

  useEffect(() => {
    if (!customInstructionsFocusedRef.current) {
      setCustomInstructionsDraft(effectiveGeneralPrefs.customInstructions);
    }
  }, [effectiveGeneralPrefs.customInstructions]);

  useEffect(() => {
    return () => {
      if (savedIndicatorTimerRef.current) {
        clearTimeout(savedIndicatorTimerRef.current);
      }
    };
  }, []);

  const applyGeneralPreferencesPatch = async (
    patch: PreferencesUpdateRpcParams,
    options?: { showSavedIndicator?: boolean }
  ) => {
    if (!onUpdateGeneralPreferences) {
      return;
    }
    onError(null);
    setBusyPreferences(true);
    try {
      await onUpdateGeneralPreferences(patch);
      if (options?.showSavedIndicator) {
        setCustomInstructionsSaved(true);
        if (savedIndicatorTimerRef.current) {
          clearTimeout(savedIndicatorTimerRef.current);
        }
        savedIndicatorTimerRef.current = setTimeout(() => {
          setCustomInstructionsSaved(false);
        }, 2_200);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPreferences(false);
    }
  };

  const handleSaveCustomInstructions = async () => {
    if (!onUpdateGeneralPreferences) {
      return;
    }
    if (customInstructionsDraft === effectiveGeneralPrefs.customInstructions) {
      return;
    }
    await applyGeneralPreferencesPatch(
      { customInstructions: customInstructionsDraft },
      { showSavedIndicator: true }
    );
  };

  const handleToggleDesktopNotifications = async (checked: boolean) => {
    if (
      checked &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'default' &&
      typeof Notification.requestPermission === 'function'
    ) {
      void Promise.resolve(Notification.requestPermission()).catch(() => undefined);
    }
    await applyGeneralPreferencesPatch({ desktopNotifications: checked });
  };

  const handleRevealDataDir = async () => {
    if (!onRevealDataDir || busyRevealDataDir) {
      return;
    }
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

  const handleCheckForUpdate = async () => {
    if (!onCheckForUpdate || effectiveUpdateState.status === 'checking') {
      return;
    }
    try {
      await onCheckForUpdate();
    } catch {
      // Updater state machine surfaces errors via updateState.error.
    }
  };

  const handleDownloadUpdate = async () => {
    if (!onDownloadUpdate || startingDownload) {
      return;
    }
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
    if (!onInstallUpdate || restartingUpdate) {
      return;
    }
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

  const swarmMaxWorkersValue = String(
    clampSwarmMaxWorkers(effectiveGeneralPrefs.swarmMaxWorkers, DEFAULT_SWARM_MAX_WORKERS)
  ) as '3' | '4' | '5' | '6' | '7' | '8';

  return (
    <div className="flex flex-col gap-9">
      {/* Group 1: Appearance & Interaction */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>
          {zh ? '外观与交互' : 'Appearance & Interaction'}
        </div>
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.appearanceLabel}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                {m.settings.appearanceHint}
              </span>
            </div>
            <SegmentedControl
              ariaLabel={m.settings.appearanceLabel}
              value={themePreference}
              options={[
                { value: 'system' as const, label: m.settings.themeSystem },
                { value: 'light' as const, label: m.settings.themeLight },
                { value: 'dark' as const, label: m.settings.themeDark }
              ]}
              onChange={onChangeTheme}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.languageLabel}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                {m.settings.languageHint}
              </span>
            </div>
            <SegmentedControl
              ariaLabel={m.settings.languageLabel}
              value={localePreference}
              options={[
                { value: 'system' as const, label: m.settings.langSystem },
                { value: 'zh-CN' as const, label: m.settings.langZh },
                { value: 'en' as const, label: m.settings.langEn }
              ]}
              onChange={onChangeLocale}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.sendKeyLabel}
              </span>
              <span className="text-[12px] text-[var(--ink-muted)]">
                {m.settings.sendKeyHint}
              </span>
            </div>
            <SegmentedControl
              ariaLabel={m.settings.sendKeyLabel}
              value={sendShortcut}
              options={[
                { value: 'enter' as const, label: m.settings.sendEnterShort },
                { value: 'mod-enter' as const, label: m.settings.sendModEnterShort }
              ]}
              onChange={onChangeSendShortcut}
            />
          </div>
        </div>
      </div>

      {/* Group 2: Conversation & Reasoning */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>
          {zh ? '对话与推理' : 'Conversation & Reasoning'}
        </div>
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          {/* Global Custom Instructions */}
          <div className="flex flex-col gap-2.5 py-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {m.settings.customInstructionsLabel}
                </span>
                <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {m.settings.customInstructionsDesc}
                </span>
              </div>
              {customInstructionsSaved && (
                <span
                  role="status"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--tone-emerald-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tone-emerald)]"
                >
                  <Check size={11} weight="bold" aria-hidden="true" />
                  <span>{m.settings.customInstructionsSaved}</span>
                </span>
              )}
            </div>
            <textarea
              rows={3}
              value={customInstructionsDraft}
              disabled={!onUpdateGeneralPreferences}
              onFocus={() => {
                customInstructionsFocusedRef.current = true;
              }}
              onBlur={() => {
                customInstructionsFocusedRef.current = false;
                void handleSaveCustomInstructions();
              }}
              onChange={(e) => {
                setCustomInstructionsDraft(e.target.value);
                if (customInstructionsSaved) {
                  setCustomInstructionsSaved(false);
                }
              }}
              placeholder={m.settings.customInstructionsPlaceholder}
              aria-label={m.settings.customInstructionsLabel}
              className="min-h-[88px] max-h-[180px] w-full resize-none overflow-y-auto rounded-xl bg-[var(--surface-field)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)] disabled:opacity-55"
            />
          </div>

          {/* Swarm Max Workers (3-8) */}
          <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {zh ? '蜂群并行上限' : 'Swarm Max Workers'}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {zh
                  ? '按需派生并行子 Agent 的数量上限，仅在复杂任务需要时启用'
                  : 'Maximum parallel sub-agents spawned on demand for complex tasks.'}
              </span>
            </div>
            <SegmentedControl
              ariaLabel={zh ? '蜂群并行上限' : 'Swarm Max Workers'}
              value={swarmMaxWorkersValue}
              options={[
                { value: '3' as const, label: '3' },
                { value: '4' as const, label: '4' },
                { value: '5' as const, label: '5' },
                { value: '6' as const, label: '6' },
                { value: '7' as const, label: '7' },
                { value: '8' as const, label: '8' }
              ]}
              onChange={(nextVal) =>
                void applyGeneralPreferencesPatch({
                  swarmMaxWorkers: Number(nextVal)
                })
              }
            />
          </div>

          {/* Default Expand Thinking */}
          <div className="flex items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.defaultExpandThinkingLabel}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.settings.defaultExpandThinkingDesc}
              </span>
            </div>
            <Switch
              checked={effectiveGeneralPrefs.defaultExpandThinking}
              disabled={busyPreferences || !onUpdateGeneralPreferences}
              ariaLabel={m.settings.defaultExpandThinkingLabel}
              onCheckedChange={(checked) =>
                void applyGeneralPreferencesPatch({ defaultExpandThinking: checked })
              }
            />
          </div>

          {/* Desktop Notifications */}
          <div className="flex items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.desktopNotificationsLabel}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.settings.desktopNotificationsDesc}
              </span>
            </div>
            <Switch
              checked={effectiveGeneralPrefs.desktopNotifications}
              disabled={busyPreferences || !onUpdateGeneralPreferences}
              ariaLabel={m.settings.desktopNotificationsLabel}
              onCheckedChange={(checked) => void handleToggleDesktopNotifications(checked)}
            />
          </div>
        </div>
      </div>

      {/* Group 3: Data & Updates */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>{zh ? '数据与更新' : 'Data & Updates'}</div>
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          {/* Data & Diagnostics */}
          {(Boolean(dataDirPath) || Boolean(onRevealDataDir)) && (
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

          {/* Software Updates */}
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
                  {!effectiveUpdateState.supported ? (
                    <span className="text-[var(--ink-muted)]">{m.updater.unavailableInWeb}</span>
                  ) : effectiveUpdateState.status === 'checking' ? (
                    <span className="text-[var(--ink-muted)]">{m.updater.checking}</span>
                  ) : effectiveUpdateState.status === 'up-to-date' ? (
                    <span className="inline-flex items-center gap-1 text-[var(--tone-emerald)]">
                      <Check size={13} weight="bold" aria-hidden="true" />
                      <span>{m.updater.upToDate}</span>
                    </span>
                  ) : effectiveUpdateState.status === 'available' ? (
                    <span className="font-medium text-[var(--accent-ink)]">
                      {m.updater.available(latestVersionBare || currentVersionBare)}
                    </span>
                  ) : effectiveUpdateState.status === 'downloading' ? (
                    <span className="font-medium text-[var(--accent-ink)] tabular-nums">
                      {m.updater.downloading(
                        latestVersionBare || currentVersionBare,
                        downloadPercent
                      )}
                    </span>
                  ) : effectiveUpdateState.status === 'ready' ? (
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--tone-emerald)]">
                      <ArrowCircleUp size={13} weight="fill" aria-hidden="true" />
                      <span>{m.updater.readyTitle(latestVersionBare || currentVersionBare)}</span>
                    </span>
                  ) : currentVersionBare ? (
                    <span className="text-[var(--ink-muted)]">
                      {m.updater.currentVersion(currentVersionBare)}
                    </span>
                  ) : null}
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
                      <span>
                        {restartingUpdate ? m.updater.restarting : m.updater.restartToUpdate}
                      </span>
                    </button>
                  ) : effectiveUpdateState.status === 'available' ? (
                    <button
                      type="button"
                      disabled={startingDownload || !onDownloadUpdate}
                      onClick={() => void handleDownloadUpdate()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      <DownloadSimple size={13} weight="bold" aria-hidden="true" />
                      <span>{m.updater.downloadNow}</span>
                    </button>
                  ) : effectiveUpdateState.status === 'downloading' ? (
                    <span className="inline-flex h-7 w-7 items-center justify-center text-[var(--accent-ink)]">
                      <ArrowClockwise
                        size={14}
                        weight="regular"
                        className="animate-spin"
                        aria-hidden="true"
                      />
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

            {effectiveUpdateState.supported && effectiveUpdateState.status === 'downloading' && (
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={downloadPercent}
                aria-label={m.updater.downloading(
                  latestVersionBare || currentVersionBare,
                  downloadPercent
                )}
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

            {effectiveUpdateState.supported && effectiveUpdateState.isReadOnlyVolume && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-amber)]"
              >
                <WarningCircle
                  size={15}
                  weight="fill"
                  className="mt-0.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{m.updater.readOnlyVolumeHint}</span>
              </div>
            )}

            {effectiveUpdateState.supported &&
              effectiveUpdateState.status === 'error' &&
              !effectiveUpdateState.isReadOnlyVolume &&
              effectiveUpdateState.error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-rose)]"
                >
                  <WarningCircle
                    size={15}
                    weight="fill"
                    className="mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words">{effectiveUpdateState.error}</span>
                </div>
              )}

            {effectiveUpdateState.supported && releaseNotesText.length > 0 && (
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  aria-expanded={showReleaseNotes}
                  onClick={() => setShowReleaseNotes((prev) => !prev)}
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
          </section>

          {effectiveUpdateState.supported && (
            <div className="flex flex-wrap items-center justify-between gap-4 py-4">
              <div className="min-w-0 flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {zh ? '更新通道' : 'Update Channel'}
                </span>
                <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {zh
                    ? '稳定版仅推送正式版本；尝鲜版可提前体验 Beta 预发布功能（支持差量更新）'
                    : 'Stable delivers signed releases; Beta opts into prerelease builds with differential updates.'}
                </span>
              </div>
              <SegmentedControl
                ariaLabel={zh ? '更新通道' : 'Update Channel'}
                value={effectiveUpdateChannel}
                options={[
                  { value: 'stable' as const, label: zh ? '稳定版 (Release)' : 'Stable (Release)' },
                  { value: 'beta' as const, label: zh ? '尝鲜版 (Beta)' : 'Beta (Preview)' }
                ]}
                onChange={(nextCh) => void handleChangeUpdateChannel(nextCh)}
              />
            </div>
          )}

          {effectiveUpdateState.supported && (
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
          )}
        </div>
      </div>
    </div>
  );
}
