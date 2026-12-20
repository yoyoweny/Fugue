import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  CheckIcon, CopyIcon, FileDocIcon, LockShieldIcon, RefreshIcon, ShieldAlertIcon
} from '../../../components/MobileIcons';
import { POCKET_DIRECT_NODE_ID, type DiagnosticLogCategory } from '../../../core';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../../theme/monochrome-studio';
import {
  copyTextToClipboard, triggerSelectionHaptic, triggerSuccessHaptic, triggerWarningHaptic
} from '../../../utils/native-bridge';
import {
  formatClockTimestamp, SettingsGroupSurface, SettingsHairline, SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from '../SettingsShared';
import { DiagnosticsPreviewSheet } from './DiagnosticsPreviewSheet';

type LogCategoryFilter = 'all' | DiagnosticLogCategory;
const LOG_CATEGORY_FILTERS: readonly LogCategoryFilter[] = [
  'all', 'lan', 'relay', 'sync', 'provider', 'auth'
] as const;

export function DiagnosticLogsView({
  store, snapshot, palette, t, locale
}: SettingsSubScreenCommonProps) {
  const [reportCopied, setReportCopied] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmingResetMode, setConfirmingResetMode] = useState<'cache' | 'safe' | null>(null);
  const [resetDoneFlash, setResetDoneFlash] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<LogCategoryFilter>('all');

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    };
  }, []);

  const handleCopyDiagnosticReport = async () => {
    const ok = await copyTextToClipboard(store.exportDiagnosticsReport());
    if (ok) {
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setReportCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setReportCopied(false), 1800);
    }
  };

  const handleExecuteReset = async () => {
    const nextMode = confirmingResetMode;
    setConfirmingResetMode(null);
    triggerWarningHaptic(snapshot.hapticsEnabled);
    await store.resetLocalCache();
    if (nextMode === 'safe') await store.selectNode(POCKET_DIRECT_NODE_ID);
    setResetDoneFlash(true);
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => setResetDoneFlash(false), 1800);
  };

  const visibleLogs = useMemo(() => {
    const reversed = [...snapshot.diagnosticLogs].reverse();
    return categoryFilter === 'all'
      ? reversed
      : reversed.filter((entry) => entry.category === categoryFilter);
  }, [categoryFilter, snapshot.diagnosticLogs]);

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.actionsSection}>
        <SettingsGroupSurface palette={palette}>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              setPreviewOpen(true);
            }}
            style={({ pressed }) => [
              styles.actionRow,
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
            ]}
          >
            <View style={styles.actionIconSlot}>
              <FileDocIcon size={17} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.actionRowText, { color: palette.inkPrimary }]}>
              {t.diagnosticsQuickExportRow}
            </Text>
          </Pressable>

          <SettingsHairline palette={palette} insetLeft={52} />

          <Pressable
            onPress={() => void handleCopyDiagnosticReport()}
            style={({ pressed }) => [
              styles.actionRow,
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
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
                { color: reportCopied ? palette.emerald : palette.inkPrimary }
              ]}
            >
              {reportCopied ? t.diagnosticsReportCopied : t.diagnosticsCopyReportCta}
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
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
            ]}
          >
            <View style={styles.actionIconSlot}>
              {resetDoneFlash ? (
                <CheckIcon size={17} color={palette.emerald} />
              ) : (
                <RefreshIcon size={17} color={palette.inkSecondary} />
              )}
            </View>
            <Text style={[styles.actionRowText, { color: palette.inkPrimary }]}>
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
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
            ]}
          >
            <View style={styles.actionIconSlot}>
              <ShieldAlertIcon size={17} color={palette.amber} />
            </View>
            <Text style={[styles.actionRowText, { color: palette.inkPrimary }]}>
              {t.diagnosticsSafeModeCta}
            </Text>
          </Pressable>
        </SettingsGroupSurface>

        {confirmingResetMode ? (
          <SettingsGroupSurface palette={palette}>
            <View style={styles.confirmResetBar}>
              <Text style={[styles.confirmResetText, { color: palette.inkSecondary }]}>
                {t.diagnosticsResetCacheConfirm}
              </Text>
              <View style={styles.confirmButtonsRow}>
                <Pressable
                  onPress={() => setConfirmingResetMode(null)}
                  style={[styles.confirmSubBtn, { backgroundColor: palette.field }]}
                >
                  <Text style={[styles.confirmSubText, { color: palette.inkPrimary }]}>
                    {t.cancel}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleExecuteReset()}
                  style={[styles.confirmSubBtn, { backgroundColor: '#BE123C' }]}
                >
                  <Text style={[styles.confirmSubText, { color: '#FFFFFF' }]}>{t.confirm}</Text>
                </Pressable>
              </View>
            </View>
          </SettingsGroupSurface>
        ) : null}
      </View>

      <View style={styles.logsSection}>
        <SettingsSectionHeader title={t.diagnosticsLogsSectionTitle} palette={palette} />
        <View style={styles.redactedNoteRow}>
          <LockShieldIcon size={14} color={palette.emerald} />
          <Text style={[styles.redactedNoteText, { color: palette.inkSecondary }]}>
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
                cat === 'all' ? (locale === 'zh-CN' ? '全部' : 'ALL') : cat.toUpperCase();
              return (
                <Pressable
                  key={cat}
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    setCategoryFilter(cat);
                  }}
                  hitSlop={6}
                  style={[
                    styles.filterPill,
                    { backgroundColor: active ? palette.ctaBg : palette.settingsCardBg }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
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
                  {idx > 0 ? <SettingsHairline palette={palette} insetLeft={16} /> : null}
                  <View style={styles.logItem}>
                    <View style={styles.logMetaRow}>
                      <View style={[styles.logLevelDot, { backgroundColor: levelColor }]} />
                      <Text
                        style={[
                          styles.logCategoryTag,
                          { color: palette.inkSecondary, fontFamily: STUDIO_METRICS.monoFont }
                        ]}
                      >
                        {entry.category.toUpperCase()}
                      </Text>
                      <Text
                        style={[
                          styles.logTimestamp,
                          { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
                        ]}
                      >
                        {formatClockTimestamp(entry.timestamp)}
                      </Text>
                    </View>
                    <Text selectable style={[styles.logSummaryText, { color: palette.inkPrimary }]}>
                      {entry.summary}
                    </Text>
                    {entry.detail ? (
                      <Text
                        selectable
                        style={[
                          styles.logDetailText,
                          { color: palette.inkSecondary, fontFamily: STUDIO_METRICS.monoFont }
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
      <DiagnosticsPreviewSheet
        visible={previewOpen}
        onClose={() => setPreviewOpen(false)}
        snapshot={snapshot}
        palette={palette}
        t={t}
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
  actionsSection: { gap: STUDIO_SPACING.md },
  actionRow: {
    flexDirection: 'row', alignItems: 'center', minHeight: 50, paddingHorizontal: 16, paddingVertical: 12
  },
  actionIconSlot: {
    width: 24, height: 24, marginRight: 12, alignItems: 'center', justifyContent: 'center'
  },
  actionRowText: { fontSize: 15.5, fontWeight: '500', flex: 1 },
  confirmResetBar: {
    paddingHorizontal: 16, paddingVertical: STUDIO_SPACING.lg, gap: STUDIO_SPACING.lg
  },
  confirmResetText: { fontSize: 13.5, lineHeight: 20 },
  confirmButtonsRow: { flexDirection: 'row', gap: STUDIO_SPACING.md },
  confirmSubBtn: {
    flex: 1, minHeight: STUDIO_METRICS.platformTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm, alignItems: 'center', justifyContent: 'center'
  },
  confirmSubText: { fontSize: 14, fontWeight: '600' },
  logsSection: { gap: STUDIO_SPACING.md },
  redactedNoteRow: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: STUDIO_SPACING.xs,
    marginTop: -STUDIO_SPACING.xs, gap: STUDIO_SPACING.sm
  },
  redactedNoteText: { flex: 1, fontSize: 12.5, lineHeight: 18 },
  filterPillsRow: {
    flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md, paddingVertical: STUDIO_SPACING.xs
  },
  filterPill: {
    minHeight: 36, paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill, alignItems: 'center', justifyContent: 'center'
  },
  filterPillText: { fontSize: 11.5, fontWeight: '600' },
  noLogsWrap: {
    paddingHorizontal: STUDIO_SPACING.xl, paddingVertical: STUDIO_SPACING.xxxl, alignItems: 'center'
  },
  noLogsText: { fontSize: 13.5, textAlign: 'center' },
  logItem: { paddingHorizontal: 16, paddingVertical: STUDIO_SPACING.lg, gap: STUDIO_SPACING.xs },
  logMetaRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.sm },
  logLevelDot: { width: 6, height: 6, borderRadius: 3 },
  logCategoryTag: { fontSize: 11, fontWeight: '600' },
  logTimestamp: { fontSize: 11, marginLeft: 'auto', fontVariant: ['tabular-nums'] },
  logSummaryText: { fontSize: 13, lineHeight: 19 },
  logDetailText: { fontSize: 12, lineHeight: 17 }
});
