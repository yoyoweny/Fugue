import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FugueMark,
  LockShieldIcon,
  RefreshIcon,
  ShieldAlertIcon,
  TerminalIcon
} from '../../components/MobileIcons';
import {
  MOBILE_APP_VERSION,
  POCKET_DIRECT_NODE_ID,
  type DiagnosticLogCategory
} from '../../core';
import { formatLocalizedErrorMessage } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  copyTextToClipboard,
  createApkDownloadCancelHandle,
  downloadAndInstallAndroidApk,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic,
  type ApkDownloadCancelHandle
} from '../../utils/native-bridge';
import {
  formatApkMegabytes,
  formatClockTimestamp,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsNavRow,
  SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

type LogCategoryFilter = 'all' | DiagnosticLogCategory;

const LOG_CATEGORY_FILTERS: readonly LogCategoryFilter[] = [
  'all',
  'lan',
  'relay',
  'sync',
  'provider',
  'auth'
] as const;

export interface DiagnosticsAboutScreenProps
  extends SettingsSubScreenCommonProps {
  mode?: 'about' | 'logs';
  onOpenDiagnosticLogs?: () => void;
}

export function DiagnosticsAboutScreen({
  store,
  snapshot,
  palette,
  t,
  locale,
  mode = 'about',
  onOpenDiagnosticLogs
}: DiagnosticsAboutScreenProps) {
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [downloadingApk, setDownloadingApk] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [browserFallbackShown, setBrowserFallbackShown] = useState(false);
  const cancelHandleRef = useRef<ApkDownloadCancelHandle | null>(null);

  const [reportCopied, setReportCopied] = useState(false);
  const [confirmingResetMode, setConfirmingResetMode] = useState<
    'cache' | 'safe' | null
  >(null);
  const [resetDoneFlash, setResetDoneFlash] = useState(false);
  const [categoryFilter, setCategoryFilter] =
    useState<LogCategoryFilter>('all');

  const updateInfo = snapshot.latestUpdateInfo;

  const handleCheckUpdate = async () => {
    if (checkingUpdate || downloadingApk) {
      return;
    }
    setUpdateError(null);
    setBrowserFallbackShown(false);
    setCheckingUpdate(true);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      const res = await store.checkAndroidAppUpdate(MOBILE_APP_VERSION);
      if (res.hasUpdate) {
        triggerSuccessHaptic(snapshot.hapticsEnabled);
      }
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setUpdateError(formatLocalizedErrorMessage(err, locale));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleDownloadAndInstallApk = async () => {
    if (!updateInfo) {
      return;
    }
    const apkUrl = updateInfo.apkDownloadUrl?.trim() ?? '';
    if (Platform.OS !== 'android' || !apkUrl) {
      triggerSelectionHaptic(snapshot.hapticsEnabled);
      await Linking.openURL(updateInfo.releaseUrl).catch(() => undefined);
      return;
    }

    setUpdateError(null);
    setBrowserFallbackShown(false);
    const handle = createApkDownloadCancelHandle();
    cancelHandleRef.current = handle;
    setDownloadProgress(0);
    setDownloadingApk(true);
    triggerSelectionHaptic(snapshot.hapticsEnabled);

    try {
      const res = await downloadAndInstallAndroidApk(
        apkUrl,
        (ratio) => {
          setDownloadProgress(ratio);
        },
        handle
      );
      if (res.cancelled) {
        return;
      }
      if (res.openedBrowserFallback) {
        setBrowserFallbackShown(true);
      } else if (!res.ok && res.error) {
        setUpdateError(formatLocalizedErrorMessage(res.error, locale));
      } else {
        triggerSuccessHaptic(snapshot.hapticsEnabled);
      }
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setUpdateError(formatLocalizedErrorMessage(err, locale));
    } finally {
      cancelHandleRef.current = null;
      setDownloadingApk(false);
    }
  };

  const handleCancelDownload = async () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    if (cancelHandleRef.current) {
      await cancelHandleRef.current.cancel();
    }
    setDownloadingApk(false);
  };

  const handleCopyDiagnosticReport = async () => {
    const report = store.exportDiagnosticsReport();
    const ok = await copyTextToClipboard(report);
    if (ok) {
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setReportCopied(true);
      setTimeout(() => setReportCopied(false), 1800);
    }
  };

  const handleExecuteReset = async () => {
    const nextMode = confirmingResetMode;
    setConfirmingResetMode(null);
    triggerWarningHaptic(snapshot.hapticsEnabled);
    await store.resetLocalCache();
    if (nextMode === 'safe') {
      await store.selectNode(POCKET_DIRECT_NODE_ID);
    }
    setResetDoneFlash(true);
    setTimeout(() => setResetDoneFlash(false), 1800);
  };

  const visibleLogs = useMemo(() => {
    const reversed = [...snapshot.diagnosticLogs].reverse();
    if (categoryFilter === 'all') {
      return reversed;
    }
    return reversed.filter((entry) => entry.category === categoryFilter);
  }, [categoryFilter, snapshot.diagnosticLogs]);

  const formattedLatestVersion = updateInfo?.latestVersion
    ? updateInfo.latestVersion.startsWith('v')
      ? updateInfo.latestVersion
      : `v${updateInfo.latestVersion}`
    : '';
  const formattedApkSize = formatApkMegabytes(updateInfo?.apkSizeBytes);
  const progressPercent = Math.max(
    0,
    Math.min(100, Math.round(downloadProgress * 100))
  );

  if (mode === 'logs') {
    return (
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* 1. Export & Cache / Reset Actions */}
        <View style={styles.actionsSection}>
          <SettingsGroupSurface palette={palette}>
            <Pressable
              onPress={() => void handleCopyDiagnosticReport()}
              style={({ pressed }) => [
                styles.actionRow,
                {
                  backgroundColor: pressed ? palette.pressed : 'transparent'
                }
              ]}
            >
              <View style={styles.actionIconSlot}>
                {reportCopied ? (
                  <CheckIcon size={17} color={palette.emerald} />
                ) : (
                  <CopyIcon size={17} color={palette.inkSecondary} />
                )}
              </View>
              <Text
                style={[
                  styles.actionRowText,
                  {
                    color: reportCopied ? palette.emerald : palette.inkPrimary
                  }
                ]}
              >
                {reportCopied
                  ? t.diagnosticsReportCopied
                  : t.diagnosticsCopyReportCta}
              </Text>
            </Pressable>

            <SettingsHairline palette={palette} insetLeft={52} />

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                setConfirmingResetMode('cache');
              }}
              style={({ pressed }) => [
                styles.actionRow,
                {
                  backgroundColor: pressed ? palette.pressed : 'transparent'
                }
              ]}
            >
              <View style={styles.actionIconSlot}>
                {resetDoneFlash ? (
                  <CheckIcon size={17} color={palette.emerald} />
                ) : (
                  <RefreshIcon size={17} color={palette.inkSecondary} />
                )}
              </View>
              <Text
                style={[styles.actionRowText, { color: palette.inkPrimary }]}
              >
                {t.diagnosticsResetCacheCta}
              </Text>
            </Pressable>

            <SettingsHairline palette={palette} insetLeft={52} />

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                setConfirmingResetMode('safe');
              }}
              style={({ pressed }) => [
                styles.actionRow,
                {
                  backgroundColor: pressed ? palette.pressed : 'transparent'
                }
              ]}
            >
              <View style={styles.actionIconSlot}>
                <ShieldAlertIcon size={17} color={palette.amber} />
              </View>
              <Text
                style={[styles.actionRowText, { color: palette.inkPrimary }]}
              >
                {t.diagnosticsSafeModeCta}
              </Text>
            </Pressable>
          </SettingsGroupSurface>

          {confirmingResetMode ? (
            <SettingsGroupSurface palette={palette}>
              <View style={styles.confirmResetBar}>
                <Text
                  style={[
                    styles.confirmResetText,
                    { color: palette.inkSecondary }
                  ]}
                >
                  {t.diagnosticsResetCacheConfirm}
                </Text>
                <View style={styles.confirmButtonsRow}>
                  <Pressable
                    onPress={() => setConfirmingResetMode(null)}
                    style={[
                      styles.confirmSubBtn,
                      { backgroundColor: palette.field }
                    ]}
                  >
                    <Text
                      style={[
                        styles.confirmSubText,
                        { color: palette.inkPrimary }
                      ]}
                    >
                      {t.cancel}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => void handleExecuteReset()}
                    style={[
                      styles.confirmSubBtn,
                      { backgroundColor: '#BE123C' }
                    ]}
                  >
                    <Text
                      style={[styles.confirmSubText, { color: '#FFFFFF' }]}
                    >
                      {t.confirm}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </SettingsGroupSurface>
          ) : null}
        </View>

        {/* 2. 100-Entry Redacted Diagnostic Logs */}
        <View style={styles.logsSection}>
          <SettingsSectionHeader
            title={t.diagnosticsLogsSectionTitle}
            palette={palette}
          />

          <View style={styles.redactedNoteRow}>
            <LockShieldIcon size={14} color={palette.emerald} />
            <Text
              style={[styles.redactedNoteText, { color: palette.inkSecondary }]}
            >
              {t.diagnosticsLogsRedactedNote}
            </Text>
          </View>

          {snapshot.diagnosticLogs.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterPillsRow}
            >
              {LOG_CATEGORY_FILTERS.map((cat) => {
                const active = categoryFilter === cat;
                const label =
                  cat === 'all'
                    ? locale === 'zh-CN'
                      ? '全部'
                      : 'ALL'
                    : cat.toUpperCase();
                return (
                  <Pressable
                    key={cat}
                    onPress={() => {
                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                      setCategoryFilter(cat);
                    }}
                    style={[
                      styles.filterPill,
                      {
                        backgroundColor: active
                          ? palette.ctaBg
                          : palette.settingsCardBg
                      }
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.filterPillText,
                        {
                          color: active ? palette.ctaFg : palette.inkSecondary,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}

          <SettingsGroupSurface palette={palette}>
            {visibleLogs.length === 0 ? (
              <View style={styles.noLogsWrap}>
                <Text style={[styles.noLogsText, { color: palette.inkMuted }]}>
                  {t.diagnosticsNoLogs}
                </Text>
              </View>
            ) : (
              visibleLogs.map((entry, idx) => {
                const levelColor =
                  entry.level === 'error'
                    ? palette.rose
                    : entry.level === 'warn'
                      ? palette.amber
                      : palette.emerald;

                return (
                  <React.Fragment key={entry.id}>
                    {idx > 0 ? (
                      <SettingsHairline palette={palette} insetLeft={16} />
                    ) : null}
                    <View style={styles.logItem}>
                      <View style={styles.logMetaRow}>
                        <View
                          style={[
                            styles.logLevelDot,
                            { backgroundColor: levelColor }
                          ]}
                        />
                        <Text
                          style={[
                            styles.logCategoryTag,
                            {
                              color: palette.inkSecondary,
                              fontFamily: STUDIO_METRICS.monoFont
                            }
                          ]}
                        >
                          {entry.category.toUpperCase()}
                        </Text>
                        <Text
                          style={[
                            styles.logTimestamp,
                            {
                              color: palette.inkMuted,
                              fontFamily: STUDIO_METRICS.monoFont
                            }
                          ]}
                        >
                          {formatClockTimestamp(entry.timestamp)}
                        </Text>
                      </View>

                      <Text
                        selectable
                        style={[
                          styles.logSummaryText,
                          { color: palette.inkPrimary }
                        ]}
                      >
                        {entry.summary}
                      </Text>

                      {entry.detail ? (
                        <Text
                          selectable
                          style={[
                            styles.logDetailText,
                            {
                              color: palette.inkSecondary,
                              fontFamily: STUDIO_METRICS.monoFont
                            }
                          ]}
                        >
                          {entry.detail}
                        </Text>
                      ) : null}
                    </View>
                  </React.Fragment>
                );
              })
            )}
          </SettingsGroupSurface>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {/* 1. Centered Minimal Brand Hero: FugueMark (44pt) + Fugue Go + v0.8.0 */}
      <View style={styles.brandHero}>
        <FugueMark size={44} color={palette.inkPrimary} />
        <Text style={[styles.brandTitle, { color: palette.inkPrimary }]}>
          Fugue Go
        </Text>
        <Text
          style={[
            styles.brandVersionMeta,
            {
              color: palette.inkMuted,
              fontFamily: STUDIO_METRICS.monoFont
            }
          ]}
        >
          {`v${MOBILE_APP_VERSION}`}
        </Text>
      </View>

      {/* 2. Group 1: In-App Check for Updates & Live Progress Installer */}
      <View>
        <SettingsGroupSurface palette={palette}>
          <Pressable
            disabled={checkingUpdate || downloadingApk}
            onPress={() => void handleCheckUpdate()}
            style={({ pressed }) => [
              styles.updateCheckRow,
              {
                backgroundColor: pressed ? palette.pressed : 'transparent'
              }
            ]}
          >
            <View style={styles.actionIconSlot}>
              <DownloadIcon size={18} color={palette.inkSecondary} />
            </View>

            <Text style={[styles.updateRowLabel, { color: palette.inkPrimary }]}>
              {checkingUpdate ? t.updateCheckingStatus : t.updateCheckRowTitle}
            </Text>

            <View style={styles.updateRightCluster}>
              {checkingUpdate ? (
                <ActivityIndicator size="small" color={palette.inkSecondary} />
              ) : updateInfo && !updateInfo.hasUpdate ? (
                <View style={styles.inlineLatestRow}>
                  <CheckIcon size={16} color={palette.emerald} />
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.inlineLatestText,
                      { color: palette.emerald }
                    ]}
                  >
                    {t.updateLatestStatus}
                  </Text>
                </View>
              ) : updateInfo && updateInfo.hasUpdate ? (
                <View
                  style={[
                    styles.updateReadyDot,
                    { backgroundColor: palette.emerald }
                  ]}
                />
              ) : (
                <ChevronRightIcon size={14} color={palette.inkMuted} />
              )}
            </View>
          </Pressable>

          {/* Flat Expandable Update Block when new version is available */}
          {updateInfo && updateInfo.hasUpdate ? (
            <>
              <SettingsHairline palette={palette} insetLeft={16} />
              <View style={styles.updateExpandedBlock}>
                <View style={styles.updateTitleLine}>
                  <Text
                    style={[
                      styles.updateAvailableTitle,
                      { color: palette.inkPrimary }
                    ]}
                  >
                    {t.updateAvailableTitle(formattedLatestVersion)}
                  </Text>
                  {formattedApkSize ? (
                    <Text
                      style={[
                        styles.updateSizeCaption,
                        {
                          color: palette.inkMuted,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
                    >
                      {t.updateApkSizeLabel(formattedApkSize)}
                    </Text>
                  ) : null}
                </View>

                {updateInfo.releaseNotes ? (
                  <Text
                    numberOfLines={6}
                    style={[
                      styles.releaseNotesText,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {updateInfo.releaseNotes}
                  </Text>
                ) : null}

                {Platform.OS === 'android' &&
                Boolean(updateInfo.apkDownloadUrl?.trim()) ? (
                  downloadingApk ? (
                    <View style={styles.downloadProgressBlock}>
                      <View
                        style={[
                          styles.progressTrack,
                          { backgroundColor: palette.field }
                        ]}
                      >
                        <View
                          style={[
                            styles.progressFill,
                            {
                              backgroundColor: palette.ctaBg,
                              width: `${progressPercent}%`
                            }
                          ]}
                        />
                      </View>

                      <View style={styles.progressStatusLine}>
                        <Text
                          style={[
                            styles.progressStatusText,
                            {
                              color: palette.inkPrimary,
                              fontFamily: STUDIO_METRICS.monoFont
                            }
                          ]}
                        >
                          {t.updateDownloadingProgress(progressPercent)}
                        </Text>

                        <Pressable
                          onPress={() => void handleCancelDownload()}
                          hitSlop={8}
                          style={styles.cancelDownloadBtn}
                        >
                          <Text
                            style={[
                              styles.cancelDownloadText,
                              { color: palette.rose }
                            ]}
                          >
                            {t.cancel}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <Pressable
                      onPress={() => void handleDownloadAndInstallApk()}
                      style={({ pressed }) => [
                        styles.installUpdateBtn,
                        {
                          backgroundColor: palette.ctaBg,
                          opacity: pressed ? 0.86 : 1
                        }
                      ]}
                    >
                      <DownloadIcon size={17} color={palette.ctaFg} />
                      <Text
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.installUpdateText,
                          { color: palette.ctaFg }
                        ]}
                      >
                        {t.updateDownloadAndInstallCta}
                      </Text>
                    </Pressable>
                  )
                ) : (
                  <Pressable
                    onPress={() => void handleDownloadAndInstallApk()}
                    style={({ pressed }) => [
                      styles.installUpdateBtn,
                      {
                        backgroundColor: palette.ctaBg,
                        opacity: pressed ? 0.86 : 1
                      }
                    ]}
                  >
                    <ExternalLinkIcon size={16} color={palette.ctaFg} />
                    <Text
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.installUpdateText,
                        { color: palette.ctaFg }
                      ]}
                    >
                      {Platform.OS === 'android'
                        ? t.updateDownloadAndInstallCta
                        : t.updateIosTestFlightCta}
                    </Text>
                  </Pressable>
                )}

                {browserFallbackShown ? (
                  <Text
                    style={[
                      styles.fallbackHint,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {t.updateInstallFailedFallback}
                  </Text>
                ) : null}
              </View>
            </>
          ) : null}
        </SettingsGroupSurface>

        {updateError ? (
          <View
            style={[
              styles.updateErrorStrip,
              { backgroundColor: palette.roseSoft }
            ]}
          >
            <Text style={[styles.updateErrorText, { color: palette.rose }]}>
              {updateError}
            </Text>
          </View>
        ) : null}
      </View>

      {/* 3. Group 2: Secondary Navigation Row to Diagnostic Logs */}
      {onOpenDiagnosticLogs ? (
        <SettingsGroupSurface palette={palette}>
          <SettingsNavRow
            icon={<TerminalIcon size={18} color={palette.inkSecondary} />}
            title={t.settingsRowDiagnosticLogs}
            summary={
              snapshot.diagnosticLogs.length > 0
                ? `${snapshot.diagnosticLogs.length}`
                : undefined
            }
            palette={palette}
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              onOpenDiagnosticLogs();
            }}
          />
        </SettingsGroupSurface>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xxl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  brandHero: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.lg,
    gap: 6
  },
  brandTitle: {
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: -0.3,
    marginTop: 6
  },
  brandVersionMeta: {
    fontSize: 13.5
  },
  updateCheckRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 12
  },
  actionIconSlot: {
    width: 24,
    height: 24,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  updateRowLabel: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: '500'
  },
  updateRightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 12,
    gap: STUDIO_SPACING.sm
  },
  inlineLatestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  inlineLatestText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  updateReadyDot: {
    width: 8,
    height: 8,
    borderRadius: 4
  },
  updateExpandedBlock: {
    paddingHorizontal: 16,
    paddingVertical: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.lg
  },
  updateTitleLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: STUDIO_SPACING.md
  },
  updateAvailableTitle: {
    fontSize: 15.5,
    fontWeight: '600'
  },
  updateSizeCaption: {
    fontSize: 12
  },
  releaseNotesText: {
    fontSize: 13.5,
    lineHeight: 20
  },
  installUpdateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    gap: STUDIO_SPACING.md
  },
  installUpdateText: {
    fontSize: 14.5,
    fontWeight: '600'
  },
  downloadProgressBlock: {
    gap: STUDIO_SPACING.md
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden'
  },
  progressFill: {
    height: '100%',
    borderRadius: 3
  },
  progressStatusLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 36
  },
  progressStatusText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  cancelDownloadBtn: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.md,
    justifyContent: 'center'
  },
  cancelDownloadText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  fallbackHint: {
    fontSize: 12.5,
    lineHeight: 18
  },
  updateErrorStrip: {
    marginTop: STUDIO_SPACING.md,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  updateErrorText: {
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18
  },
  actionsSection: {
    gap: STUDIO_SPACING.md
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 12
  },
  actionRowText: {
    fontSize: 15.5,
    fontWeight: '500',
    flex: 1
  },
  confirmResetBar: {
    paddingHorizontal: 16,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.lg
  },
  confirmResetText: {
    fontSize: 13.5,
    lineHeight: 20
  },
  confirmButtonsRow: {
    flexDirection: 'row',
    gap: STUDIO_SPACING.md
  },
  confirmSubBtn: {
    flex: 1,
    minHeight: STUDIO_METRICS.platformTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  confirmSubText: {
    fontSize: 14,
    fontWeight: '600'
  },
  logsSection: {
    gap: STUDIO_SPACING.md
  },
  redactedNoteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.xs,
    marginTop: -STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.sm
  },
  redactedNoteText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18
  },
  filterPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs
  },
  filterPill: {
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  filterPillText: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  noLogsWrap: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.xxxl,
    alignItems: 'center'
  },
  noLogsText: {
    fontSize: 13.5,
    textAlign: 'center'
  },
  logItem: {
    paddingHorizontal: 16,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.xs
  },
  logMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  logLevelDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  logCategoryTag: {
    fontSize: 11,
    fontWeight: '600'
  },
  logTimestamp: {
    fontSize: 11,
    marginLeft: 'auto',
    fontVariant: ['tabular-nums']
  },
  logSummaryText: {
    fontSize: 13,
    lineHeight: 19
  },
  logDetailText: {
    fontSize: 12,
    lineHeight: 17
  }
});
