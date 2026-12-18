import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  LaptopHostIcon,
  QrCodeIcon,
  SearchIcon,
  UserCircleIcon
} from '../../components/MobileIcons';
import type { HostNodeSummary } from '../../core';
import {
  formatDevicePlatformLabel,
  formatLocalizedErrorMessage
} from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../utils/native-bridge';
import { HostDeviceRow } from './hosts/HostDeviceRow';
import {
  SettingsGroupSurface,
  SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

export interface HostsSettingsScreenProps extends SettingsSubScreenCommonProps {
  onClose: () => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
  onOpenAccountSync?: () => void;
}

export function HostsSettingsScreen({
  store,
  snapshot,
  palette,
  t,
  locale,
  onClose,
  onOpenConnectHost,
  onOpenAccountSync
}: HostsSettingsScreenProps) {
  const [filterText, setFilterText] = useState('');
  const [probingHostId, setProbingHostId] = useState<string | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [errorFeedback, setErrorFeedback] = useState<string | null>(null);
  const [offlineExpanded, setOfflineExpanded] = useState(false);

  const totalHostCount = snapshot.hostDevices.length;

  const filteredHosts = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    if (!query) return snapshot.hostDevices;
    return snapshot.hostDevices.filter((host) => {
      const platformLabel = formatDevicePlatformLabel(host.platform, t).toLowerCase();
      const projects = snapshot.hostWorkspaces[host.deviceId]?.projects ?? [];
      const projectMatch = projects.some((p) =>
        p.name.toLowerCase().includes(query)
      );
      return (
        host.name.toLowerCase().includes(query) ||
        host.platform.toLowerCase().includes(query) ||
        platformLabel.includes(query) ||
        projectMatch
      );
    });
  }, [filterText, snapshot.hostDevices, snapshot.hostWorkspaces, t]);

  const onlineHosts = useMemo(
    () => filteredHosts.filter((h) => h.online),
    [filteredHosts]
  );
  const offlineHosts = useMemo(
    () => filteredHosts.filter((h) => !h.online),
    [filteredHosts]
  );

  const handleProbeHost = async (host: HostNodeSummary) => {
    setErrorFeedback(null);
    setStatusFeedback(null);
    setProbingHostId(host.deviceId);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      if (store.isLanNode(host.deviceId)) {
        const rec = await store.reconnectLanHost(host.deviceId);
        triggerSuccessHaptic(snapshot.hapticsEnabled);
        setStatusFeedback(`${rec.name} · ${t.hostOnline}`);
      } else {
        await store.refreshAccountDevices();
        await store.refreshHostWorkspace(host.deviceId);
        triggerSuccessHaptic(snapshot.hapticsEnabled);
        setStatusFeedback(`${host.name} · ${t.hostOnline}`);
      }
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorFeedback(formatLocalizedErrorMessage(err, locale));
    } finally {
      setProbingHostId(null);
    }
  };

  const handleSelectHost = async (host: HostNodeSummary) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    if (!host.online && store.isLanNode(host.deviceId)) {
      await handleProbeHost(host);
      return;
    }
    await store.selectNode(host.deviceId);
    onClose();
  };

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.connectActionsStack}>
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            onClose();
            onOpenConnectHost('qr');
          }}
          style={({ pressed }) => [
            styles.primaryConnectBtn,
            { backgroundColor: palette.ctaBg, opacity: pressed ? 0.86 : 1 }
          ]}
        >
          <QrCodeIcon size={17} color={palette.ctaFg} />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.primaryConnectText, { color: palette.ctaFg }]}
          >
            {t.emptyQuickConnectComputer}
          </Text>
        </Pressable>

        {!snapshot.authSession && onOpenAccountSync ? (
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              onOpenAccountSync();
            }}
            style={({ pressed }) => [
              styles.secondaryAccountBtn,
              {
                backgroundColor: palette.settingsCardBg,
                opacity: pressed ? 0.82 : 1
              }
            ]}
          >
            <UserCircleIcon size={17} color={palette.inkPrimary} />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.secondaryAccountText, { color: palette.inkPrimary }]}
            >
              {t.connectSignInWithAccountCta}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {statusFeedback ? (
        <View style={[styles.feedbackStrip, { backgroundColor: palette.emeraldSoft }]}>
          <CheckIcon size={15} color={palette.emerald} />
          <Text style={[styles.feedbackText, { color: palette.emerald }]}>
            {statusFeedback}
          </Text>
        </View>
      ) : null}

      {errorFeedback ? (
        <View style={[styles.feedbackStrip, { backgroundColor: palette.roseSoft }]}>
          <Text style={[styles.feedbackText, { color: palette.rose }]}>
            {errorFeedback}
          </Text>
        </View>
      ) : null}

      {totalHostCount >= 5 ? (
        <View style={[styles.filterBar, { backgroundColor: palette.settingsCardBg }]}>
          <SearchIcon size={16} color={palette.inkMuted} />
          <TextInput
            value={filterText}
            onChangeText={setFilterText}
            placeholder={t.switchHostFilterPlaceholder}
            placeholderTextColor={palette.inkMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.filterInput, { color: palette.inkPrimary }]}
          />
          {filterText.length > 0 ? (
            <Pressable
              onPress={() => setFilterText('')}
              hitSlop={10}
              style={styles.clearFilterBtn}
            >
              <CloseIcon size={15} color={palette.inkMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {totalHostCount === 0 ? (
        <View style={styles.emptyBlock}>
          <LaptopHostIcon size={28} color={palette.inkMuted} />
          <Text style={[styles.emptyTitle, { color: palette.inkPrimary }]}>
            {t.switchHostEmptyTitle}
          </Text>
          <Text style={[styles.emptyDesc, { color: palette.inkSecondary }]}>
            {t.connectSignedInAutoSyncHint}
          </Text>
        </View>
      ) : (
        <>
          {onlineHosts.length > 0 ? (
            <View>
              <SettingsSectionHeader
                title={`${t.settingsRowComputers} · ${t.settingsNavHostsOnlineSummary(onlineHosts.length)}`}
                palette={palette}
              />
              <SettingsGroupSurface palette={palette}>
                {onlineHosts.map((host, idx) => (
                  <HostDeviceRow
                    key={host.deviceId}
                    host={host}
                    index={idx}
                    isSelected={snapshot.selectedNodeId === host.deviceId}
                    isProbing={probingHostId === host.deviceId}
                    canRemove={store.isLanNode(host.deviceId)}
                    palette={palette}
                    t={t}
                    locale={locale}
                    onSelect={(h) => void handleSelectHost(h)}
                    onProbe={(h) => void handleProbeHost(h)}
                    onRemove={(h) => {
                      triggerWarningHaptic(snapshot.hapticsEnabled);
                      store.removeLanHost(h.deviceId);
                    }}
                  />
                ))}
              </SettingsGroupSurface>
            </View>
          ) : null}

          {offlineHosts.length > 0 ? (
            <View>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setOfflineExpanded((prev) => !prev);
                }}
                style={styles.offlineToggleHeader}
              >
                {offlineExpanded || filterText.trim().length > 0 ? (
                  <ChevronDownIcon size={14} color={palette.inkMuted} />
                ) : (
                  <ChevronRightIcon size={14} color={palette.inkMuted} />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.offlineToggleText, { color: palette.inkMuted }]}
                >
                  {t.switchHostOfflineCollapsed(offlineHosts.length)}
                </Text>
              </Pressable>

              {offlineExpanded || filterText.trim().length > 0 ? (
                <SettingsGroupSurface palette={palette}>
                  {offlineHosts.map((host, idx) => (
                    <HostDeviceRow
                      key={host.deviceId}
                      host={host}
                      index={idx}
                      isSelected={snapshot.selectedNodeId === host.deviceId}
                      isProbing={probingHostId === host.deviceId}
                      canRemove={store.isLanNode(host.deviceId)}
                      palette={palette}
                      t={t}
                      locale={locale}
                      onSelect={(h) => void handleSelectHost(h)}
                      onProbe={(h) => void handleProbeHost(h)}
                      onRemove={(h) => {
                        triggerWarningHaptic(snapshot.hapticsEnabled);
                        store.removeLanHost(h.deviceId);
                      }}
                    />
                  ))}
                </SettingsGroupSurface>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  connectActionsStack: { gap: 10 },
  primaryConnectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 12,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  primaryConnectText: { fontSize: 15, fontWeight: '600' },
  secondaryAccountBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 12,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  secondaryAccountText: { fontSize: 14.5, fontWeight: '600' },
  feedbackStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  feedbackText: { flex: 1, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  filterInput: { flex: 1, fontSize: 14.5, paddingVertical: STUDIO_SPACING.md },
  clearFilterBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  offlineToggleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.sm
  },
  offlineToggleText: { fontSize: 12.5, fontWeight: '600' },
  emptyBlock: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.section,
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.md
  },
  emptyTitle: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
  emptyDesc: { fontSize: 13.5, lineHeight: 20, textAlign: 'center' }
});
