import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View
} from 'react-native';
import {
  CheckIcon, ChevronRightIcon, DownloadIcon, ExternalLinkIcon, FileDocIcon, FugueMark, LockShieldIcon
} from '../../../components/MobileIcons';
import { MOBILE_APP_VERSION } from '../../../core';
import { formatLocalizedErrorMessage } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../../theme/monochrome-studio';
import {
  createApkDownloadCancelHandle, downloadAndInstallAndroidApk, triggerSelectionHaptic,
  triggerSuccessHaptic, triggerWarningHaptic, type ApkDownloadCancelHandle
} from '../../../utils/native-bridge';
import {
  formatApkMegabytes, SettingsGroupSurface, SettingsHairline, SettingsNavRow, SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from '../SettingsShared';
import { AboutDiagnosticsSection } from './AboutDiagnosticsSection';

export interface AboutUpdatesViewProps extends SettingsSubScreenCommonProps {
  onOpenDiagnosticLogs?: () => void;
}

export function AboutUpdatesView({
  store, snapshot, palette, t, locale, onOpenDiagnosticLogs
}: AboutUpdatesViewProps) {
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [downloadingApk, setDownloadingApk] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [browserFallbackShown, setBrowserFallbackShown] = useState(false);
  const cancelHandleRef = useRef<ApkDownloadCancelHandle | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const active = cancelHandleRef.current;
      cancelHandleRef.current = null;
      if (active) {
        void active.cancel();
      }
    };
  }, []);

  const updateInfo = snapshot.latestUpdateInfo;

  const handleCheckUpdate = async () => {
    if (checkingUpdate || downloadingApk) return;
    setUpdateError(null);
    setBrowserFallbackShown(false);
    setCheckingUpdate(true);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      const res = await store.checkAndroidAppUpdate(MOBILE_APP_VERSION);
      if (mountedRef.current && res.hasUpdate) triggerSuccessHaptic(snapshot.hapticsEnabled);
    } catch (err) {
      if (mountedRef.current) {
        triggerWarningHaptic(snapshot.hapticsEnabled);
        setUpdateError(formatLocalizedErrorMessage(err, locale));
      }
    } finally {
      if (mountedRef.current) setCheckingUpdate(false);
    }
  };

  const handleDownloadAndInstallApk = async () => {
    if (!updateInfo || downloadingApk) return;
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
          if (mountedRef.current && cancelHandleRef.current === handle && !handle.cancelled) {
            setDownloadProgress(ratio);
          }
        },
        handle,
        {
          expectedSizeBytes: updateInfo.apkSizeBytes,
          expectedSha256: updateInfo.apkSha256
        }
      );
      if (!mountedRef.current || cancelHandleRef.current !== handle || res.cancelled || handle.cancelled) return;
      if (res.openedBrowserFallback) setBrowserFallbackShown(true);
      else if (!res.ok && res.error) setUpdateError(formatLocalizedErrorMessage(res.error, locale));
      else triggerSuccessHaptic(snapshot.hapticsEnabled);
    } catch (err) {
      if (mountedRef.current && cancelHandleRef.current === handle && !handle.cancelled) {
        triggerWarningHaptic(snapshot.hapticsEnabled);
        setUpdateError(formatLocalizedErrorMessage(err, locale));
      }
    } finally {
      if (mountedRef.current && cancelHandleRef.current === handle) {
        cancelHandleRef.current = null;
        setDownloadingApk(false);
      }
    }
  };

  const handleCancelDownload = async () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    const active = cancelHandleRef.current;
    cancelHandleRef.current = null;
    setDownloadingApk(false);
    if (active) await active.cancel();
  };

  const formattedLatestVersion = updateInfo?.latestVersion
    ? updateInfo.latestVersion.startsWith('v')
      ? updateInfo.latestVersion
      : `v${updateInfo.latestVersion}`
    : '';
  const formattedApkSize = formatApkMegabytes(updateInfo?.apkSizeBytes);
  const progressPercent = Math.max(0, Math.min(100, Math.round(downloadProgress * 100)));

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.brandHero}>
        <FugueMark size={44} color={palette.inkPrimary} />
        <Text style={[styles.brandTitle, { color: palette.inkPrimary }]}>Fugue Go</Text>
        <Text
          style={[
            styles.brandVersionMeta,
            { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
          ]}
        >
          {`v${MOBILE_APP_VERSION}`}
        </Text>
      </View>

      <View>
        <SettingsGroupSurface palette={palette}>
          <Pressable
            disabled={checkingUpdate || downloadingApk}
            onPress={() => void handleCheckUpdate()}
            style={({ pressed }) => [
              styles.updateCheckRow,
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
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
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.inlineLatestText, { color: palette.emerald }]}
                  >
                    {t.updateLatestStatus}
                  </Text>
                </View>
              ) : updateInfo && updateInfo.hasUpdate ? (
                <View style={[styles.updateReadyDot, { backgroundColor: palette.emerald }]} />
              ) : (
                <ChevronRightIcon size={14} color={palette.inkMuted} />
              )}
            </View>
          </Pressable>

          {updateInfo && updateInfo.hasUpdate ? (
            <>
              <SettingsHairline palette={palette} insetLeft={16} />
              <View style={styles.updateExpandedBlock}>
                <View style={styles.updateTitleLine}>
                  <Text style={[styles.updateAvailableTitle, { color: palette.inkPrimary }]}>
                    {t.updateAvailableTitle(formattedLatestVersion)}
                  </Text>
                  {formattedApkSize ? (
                    <Text
                      style={[
                        styles.updateSizeCaption,
                        { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
                      ]}
                    >
                      {t.updateApkSizeLabel(formattedApkSize)}
                    </Text>
                  ) : null}
                </View>

                {updateInfo.releaseNotes ? (
                  <Text
                    numberOfLines={6}
                    style={[styles.releaseNotesText, { color: palette.inkSecondary }]}
                  >
                    {updateInfo.releaseNotes}
                  </Text>
                ) : null}

                {Platform.OS === 'android' && Boolean(updateInfo.apkDownloadUrl?.trim()) ? (
                  downloadingApk ? (
                    <View style={styles.downloadProgressBlock}>
                      <View style={[styles.progressTrack, { backgroundColor: palette.field }]}>
                        <View
                          style={[
                            styles.progressFill,
                            { backgroundColor: palette.ctaBg, width: `${progressPercent}%` }
                          ]}
                        />
                      </View>
                      <View style={styles.progressStatusLine}>
                        <Text
                          style={[
                            styles.progressStatusText,
                            { color: palette.inkPrimary, fontFamily: STUDIO_METRICS.monoFont }
                          ]}
                        >
                          {t.updateDownloadingProgress(progressPercent)}
                        </Text>
                        <Pressable
                          onPress={() => void handleCancelDownload()}
                          hitSlop={8}
                          style={styles.cancelDownloadBtn}
                        >
                          <Text style={[styles.cancelDownloadText, { color: palette.rose }]}>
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
                        { backgroundColor: palette.ctaBg, opacity: pressed ? 0.86 : 1 }
                      ]}
                    >
                      <DownloadIcon size={17} color={palette.ctaFg} />
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.installUpdateText, { color: palette.ctaFg }]}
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
                      { backgroundColor: palette.ctaBg, opacity: pressed ? 0.86 : 1 }
                    ]}
                  >
                    <ExternalLinkIcon size={16} color={palette.ctaFg} />
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.installUpdateText, { color: palette.ctaFg }]}
                    >
                      {Platform.OS === 'android'
                        ? t.updateDownloadAndInstallCta
                        : t.updateIosTestFlightCta}
                    </Text>
                  </Pressable>
                )}

                {browserFallbackShown ? (
                  <Text style={[styles.fallbackHint, { color: palette.inkSecondary }]}>
                    {t.updateInstallFailedFallback}
                  </Text>
                ) : null}
              </View>
            </>
          ) : null}
        </SettingsGroupSurface>

        {updateError ? (
          <View style={[styles.updateErrorStrip, { backgroundColor: palette.roseSoft }]}>
            <Text style={[styles.updateErrorText, { color: palette.rose }]}>{updateError}</Text>
          </View>
        ) : null}
      </View>

      <View>
        <SettingsSectionHeader title={t.aboutLegalSection} palette={palette} />
        <SettingsGroupSurface palette={palette}>
          <SettingsNavRow
            icon={<LockShieldIcon size={18} color={palette.inkSecondary} />}
            title={t.aboutPrivacyPolicy}
            palette={palette}
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              void Linking.openURL('https://fugue.ravokitor.com/privacy.html').catch(() => undefined);
            }}
          />
          <SettingsHairline palette={palette} insetLeft={52} />
          <SettingsNavRow
            icon={<FileDocIcon size={18} color={palette.inkSecondary} />}
            title={t.aboutTermsOfService}
            palette={palette}
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              void Linking.openURL('https://fugue.ravokitor.com/terms.html').catch(() => undefined);
            }}
          />
        </SettingsGroupSurface>
      </View>

      <AboutDiagnosticsSection
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onOpenDiagnosticLogs={onOpenDiagnosticLogs}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl, paddingTop: STUDIO_SPACING.xxl,
    paddingBottom: STUDIO_SPACING.section, gap: STUDIO_SPACING.xxl
  },
  brandHero: { alignItems: 'center', paddingVertical: STUDIO_SPACING.lg, gap: 6 },
  brandTitle: { fontSize: 20, fontWeight: '600', letterSpacing: -0.3, marginTop: 6 },
  brandVersionMeta: { fontSize: 13.5 },
  updateCheckRow: {
    flexDirection: 'row', alignItems: 'center', minHeight: 50, paddingHorizontal: 16, paddingVertical: 12
  },
  actionIconSlot: {
    width: 24, height: 24, marginRight: 12, alignItems: 'center', justifyContent: 'center'
  },
  updateRowLabel: { flex: 1, fontSize: 15.5, fontWeight: '500' },
  updateRightCluster: { flexDirection: 'row', alignItems: 'center', marginLeft: 12, gap: STUDIO_SPACING.sm },
  inlineLatestRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.xs },
  inlineLatestText: { fontSize: 13.5, fontWeight: '600' },
  updateReadyDot: { width: 8, height: 8, borderRadius: 4 },
  updateExpandedBlock: { paddingHorizontal: 16, paddingVertical: STUDIO_SPACING.xl, gap: STUDIO_SPACING.lg },
  updateTitleLine: {
    flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
    flexWrap: 'wrap', gap: STUDIO_SPACING.md
  },
  updateAvailableTitle: { fontSize: 15.5, fontWeight: '600' },
  updateSizeCaption: { fontSize: 12 },
  releaseNotesText: { fontSize: 13.5, lineHeight: 20 },
  installUpdateBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget), borderRadius: 14, gap: STUDIO_SPACING.md
  },
  installUpdateText: { fontSize: 14.5, fontWeight: '600' },
  downloadProgressBlock: { gap: STUDIO_SPACING.md },
  progressTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 3 },
  progressStatusLine: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    minHeight: STUDIO_METRICS.platformTouchTarget
  },
  progressStatusText: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  cancelDownloadBtn: {
    minHeight: STUDIO_METRICS.platformTouchTarget, paddingHorizontal: STUDIO_SPACING.md, justifyContent: 'center'
  },
  cancelDownloadText: { fontSize: 13.5, fontWeight: '600' },
  fallbackHint: { fontSize: 12.5, lineHeight: 18 },
  updateErrorStrip: {
    marginTop: STUDIO_SPACING.md, paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md, borderRadius: STUDIO_METRICS.radiusSm
  },
  updateErrorText: { fontSize: 13, fontWeight: '500', lineHeight: 18 }
});
