import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ChevronRightIcon,
  CloseIcon,
  LockShieldIcon,
  PlatformDeviceIcon,
  RefreshIcon,
  SearchIcon,
  SmartphoneIcon,
  TrashIcon
} from '../../components/MobileIcons';
import type { CloudDeviceSummary } from '../../core';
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
import {
  formatRelativeTimestamp,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

export interface LoggedInDevicesScreenProps
  extends SettingsSubScreenCommonProps {
  onOpenAccountSync: () => void;
}

export function LoggedInDevicesScreen({
  store,
  snapshot,
  palette,
  t,
  locale,
  onOpenAccountSync
}: LoggedInDevicesScreenProps) {
  const insets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [inspectingDevice, setInspectingDevice] =
    useState<CloudDeviceSummary | null>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const swipeableRefs = useRef<Map<string, Swipeable | null>>(new Map());

  const closeInspectingDevice = () => {
    for (const instance of swipeableRefs.current.values()) {
      instance?.close();
    }
    setInspectingDevice(null);
  };

  useEffect(() => {
    if (snapshot.authSession) {
      void store.refreshAccountDevices().catch(() => undefined);
    }
  }, [snapshot.authSession?.user.userId]);

  const handleRefresh = async () => {
    if (!snapshot.authSession) {
      return;
    }
    setErrorNote(null);
    setRefreshing(true);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      await store.refreshAccountDevices();
    } catch (err) {
      setErrorNote(formatLocalizedErrorMessage(err, locale));
    } finally {
      setRefreshing(false);
    }
  };

  const currentDeviceRecord = useMemo(
    () =>
      snapshot.accountDevices.find((d) => d.deviceId === snapshot.deviceId) ??
      null,
    [snapshot.accountDevices, snapshot.deviceId]
  );

  const sortedOtherDevices = useMemo(() => {
    const others = snapshot.accountDevices.filter(
      (d) => d.deviceId !== snapshot.deviceId
    );
    const sorted = [...others].sort((a, b) => {
      if (a.online !== b.online) {
        return a.online ? -1 : 1;
      }
      return b.lastSeenAt - a.lastSeenAt;
    });

    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return sorted;
    }
    return sorted.filter((dev) => {
      const localizedPlatform = formatDevicePlatformLabel(
        dev.platform,
        t
      ).toLowerCase();
      return (
        dev.name.toLowerCase().includes(query) ||
        dev.platform.toLowerCase().includes(query) ||
        localizedPlatform.includes(query) ||
        dev.deviceId.toLowerCase().includes(query)
      );
    });
  }, [searchQuery, snapshot.accountDevices, snapshot.deviceId, t]);

  const handleConfirmRevoke = async (dev: CloudDeviceSummary) => {
    setErrorNote(null);
    setRevokingDeviceId(dev.deviceId);
    triggerWarningHaptic(snapshot.hapticsEnabled);
    try {
      await store.revokeAccountDevice(dev.deviceId);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      closeInspectingDevice();
    } catch (err) {
      setErrorNote(formatLocalizedErrorMessage(err, locale));
    } finally {
      setRevokingDeviceId(null);
    }
  };

  if (!snapshot.authSession) {
    return (
      <View style={styles.guestWrap}>
        <SmartphoneIcon size={28} color={palette.inkMuted} />
        <Text style={[styles.guestTitle, { color: palette.inkPrimary }]}>
          {t.settingsNavDevicesGuest}
        </Text>
        <Text style={[styles.guestDesc, { color: palette.inkSecondary }]}>
          {t.accountLoginSubtitle}
        </Text>
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            onOpenAccountSync();
          }}
          style={({ pressed }) => [
            styles.guestSignInBtn,
            {
              backgroundColor: palette.ctaBg,
              opacity: pressed ? 0.86 : 1
            }
          ]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.guestSignInText, { color: palette.ctaFg }]}
          >
            {t.settingsAccountCardGuestTitle}
          </Text>
        </Pressable>
      </View>
    );
  }

  const selfPlatform = currentDeviceRecord?.platform ?? snapshot.platform;
  const selfName = currentDeviceRecord?.name || snapshot.deviceName;
  const selfStatusText = snapshot.e2eeUnlocked
    ? t.settingsNavAccountRealtime
    : snapshot.relayState === 'connected'
      ? t.devicesOnlineActiveNow
      : t.topBarStatusOffline;

  return (
    <View style={styles.flexOne}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={palette.inkSecondary}
          />
        }
      >
        {/* Top Search & Refresh Bar */}
        <View style={styles.toolbarRow}>
          <View
            style={[
              styles.searchField,
              { backgroundColor: palette.settingsCardBg }
            ]}
          >
            <SearchIcon size={16} color={palette.inkMuted} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={t.devicesSearchPlaceholder}
              placeholderTextColor={palette.inkMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.searchInput, { color: palette.inkPrimary }]}
            />
            {searchQuery.length > 0 ? (
              <Pressable
                onPress={() => setSearchQuery('')}
                hitSlop={8}
                style={styles.clearBtn}
              >
                <CloseIcon size={15} color={palette.inkMuted} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
            disabled={refreshing}
            onPress={() => void handleRefresh()}
            style={({ pressed }) => [
              styles.refreshBtn,
              {
                backgroundColor: refreshing
                  ? palette.field
                  : palette.settingsCardBg,
                opacity: !refreshing && pressed ? 0.8 : 1
              }
            ]}
            accessibilityLabel={t.retry}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={palette.inkMuted} />
            ) : (
              <RefreshIcon size={17} color={palette.inkPrimary} />
            )}
          </Pressable>
        </View>

        {errorNote ? (
          <View
            style={[styles.errorStrip, { backgroundColor: palette.roseSoft }]}
          >
            <Text style={[styles.errorText, { color: palette.rose }]}>
              {errorNote}
            </Text>
          </View>
        ) : null}

        {/* Section 1: Current Device (Protected — cannot kick self) */}
        <View>
          <SettingsSectionHeader
            title={t.devicesCurrentSection}
            palette={palette}
          />
          <SettingsGroupSurface palette={palette}>
            <View style={styles.deviceRow}>
              <View style={styles.deviceIconWrap}>
                <PlatformDeviceIcon
                  platform={selfPlatform}
                  size={20}
                  color={palette.inkPrimary}
                />
                <View
                  style={[
                    styles.onlineCornerDot,
                    {
                      backgroundColor: palette.emerald,
                      borderColor: palette.settingsCardBg
                    }
                  ]}
                />
              </View>

              <View style={styles.deviceTextCol}>
                <View style={styles.deviceTitleRow}>
                  <Text
                    numberOfLines={1}
                    style={[styles.deviceName, { color: palette.inkPrimary }]}
                  >
                    {selfName}
                  </Text>
                  <View
                    style={[
                      styles.microTag,
                      { backgroundColor: palette.accentSoft }
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.microTagText,
                        { color: palette.accentTint }
                      ]}
                    >
                      {t.devicesCurrentBadge}
                    </Text>
                  </View>
                </View>

                <View style={styles.deviceSubRow}>
                  {snapshot.e2eeUnlocked ? (
                    <LockShieldIcon size={13} color={palette.emerald} />
                  ) : null}
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.deviceSubText,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {formatDevicePlatformLabel(selfPlatform, t)} ·{' '}
                    {selfStatusText}
                  </Text>
                </View>
              </View>
            </View>
          </SettingsGroupSurface>
        </View>

        {/* Section 2: Other Logged-In Devices (7 Platforms, Online-First, Swipe or Tap to Revoke) */}
        <View>
          <SettingsSectionHeader
            title={t.devicesOtherSection(sortedOtherDevices.length)}
            palette={palette}
          />

          {sortedOtherDevices.length === 0 ? (
            <SettingsGroupSurface palette={palette}>
              <View style={styles.emptyOthersStrip}>
                <Text
                  style={[styles.emptyOthersText, { color: palette.inkMuted }]}
                >
                  {searchQuery.trim()
                    ? locale === 'zh-CN'
                      ? '未找到匹配的设备'
                      : 'No matching devices'
                    : locale === 'zh-CN'
                      ? '暂无其他已登录设备'
                      : 'No other devices signed in'}
                </Text>
              </View>
            </SettingsGroupSurface>
          ) : (
            <SettingsGroupSurface palette={palette}>
              {sortedOtherDevices.map((dev, idx) => {
                const statusSummary = dev.online
                  ? t.devicesOnlineActiveNow
                  : t.devicesLastActiveAt(
                      formatRelativeTimestamp(dev.lastSeenAt, locale)
                    );

                return (
                  <React.Fragment key={dev.deviceId}>
                    {idx > 0 ? (
                      <SettingsHairline palette={palette} insetLeft={52} />
                    ) : null}
                    <Swipeable
                      ref={(inst) => {
                        if (inst) {
                          swipeableRefs.current.set(dev.deviceId, inst);
                        } else {
                          swipeableRefs.current.delete(dev.deviceId);
                        }
                      }}
                      onSwipeableWillOpen={() => {
                        for (const [id, inst] of swipeableRefs.current.entries()) {
                          if (id !== dev.deviceId) {
                            inst?.close();
                          }
                        }
                      }}
                      overshootRight={false}
                      renderRightActions={() => (
                        <Pressable
                          onPress={() => {
                            triggerWarningHaptic(snapshot.hapticsEnabled);
                            setInspectingDevice(dev);
                          }}
                          style={[
                            styles.swipeRevokeAction,
                            { backgroundColor: '#BE123C' }
                          ]}
                        >
                          <TrashIcon size={17} color="#FFFFFF" />
                          <Text
                            maxFontSizeMultiplier={
                              STUDIO_METRICS.maxChromeFontMultiplier
                            }
                            style={styles.swipeRevokeText}
                          >
                            {t.devicesSwipeRevoke}
                          </Text>
                        </Pressable>
                      )}
                    >
                      <Pressable
                        onPress={() => {
                          triggerSelectionHaptic(snapshot.hapticsEnabled);
                          setInspectingDevice(dev);
                        }}
                        style={({ pressed }) => [
                          styles.deviceRow,
                          {
                            backgroundColor: pressed
                              ? palette.pressed
                              : palette.settingsCardBg
                          }
                        ]}
                      >
                        <View style={styles.deviceIconWrap}>
                          <PlatformDeviceIcon
                            platform={dev.platform}
                            size={20}
                            color={
                              dev.online
                                ? palette.inkPrimary
                                : palette.inkSecondary
                            }
                          />
                          {dev.online ? (
                            <View
                              style={[
                                styles.onlineCornerDot,
                                {
                                  backgroundColor: palette.emerald,
                                  borderColor: palette.settingsCardBg
                                }
                              ]}
                            />
                          ) : null}
                        </View>

                        <View style={styles.deviceTextCol}>
                          <View style={styles.deviceTitleRow}>
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.deviceName,
                                {
                                  color: dev.online
                                    ? palette.inkPrimary
                                    : palette.inkSecondary
                                }
                              ]}
                            >
                              {dev.name}
                            </Text>

                            {dev.isHostNode ? (
                              <View
                                style={[
                                  styles.microTag,
                                  { backgroundColor: palette.field }
                                ]}
                              >
                                <Text
                                  maxFontSizeMultiplier={
                                    STUDIO_METRICS.maxChromeFontMultiplier
                                  }
                                  style={[
                                    styles.microTagText,
                                    { color: palette.inkSecondary }
                                  ]}
                                >
                                  {t.devicesHostNodeBadge}
                                </Text>
                              </View>
                            ) : null}
                          </View>

                          <Text
                            numberOfLines={1}
                            style={[
                              styles.deviceSubText,
                              {
                                color: dev.online
                                  ? palette.inkSecondary
                                  : palette.inkMuted
                              }
                            ]}
                          >
                            {formatDevicePlatformLabel(dev.platform, t)} ·{' '}
                            {statusSummary}
                          </Text>
                        </View>

                        <ChevronRightIcon size={14} color={palette.inkMuted} />
                      </Pressable>
                    </Swipeable>
                  </React.Fragment>
                );
              })}
            </SettingsGroupSurface>
          )}
        </View>
      </ScrollView>

      {/* Device Detail & Revoke Confirmation Bottom Sheet */}
      <Modal
        visible={inspectingDevice !== null}
        transparent
        statusBarTranslucent={true}
        animationType="fade"
        onRequestClose={closeInspectingDevice}
      >
        <View style={[styles.sheetScrim, { backgroundColor: palette.scrim }]}>
          <Pressable
            style={styles.flexOne}
            onPress={closeInspectingDevice}
          />
          {inspectingDevice ? (
            <View
              style={[
                styles.sheetContainer,
                {
                  backgroundColor: palette.settingsCardBg,
                  paddingBottom: Math.max(
                    STUDIO_SPACING.section,
                    insets.bottom + STUDIO_SPACING.lg
                  )
                }
              ]}
            >
              <View
                style={[
                  styles.sheetHandle,
                  { backgroundColor: palette.hairlineStrong }
                ]}
              />

              <View style={styles.sheetDeviceHeader}>
                <PlatformDeviceIcon
                  platform={inspectingDevice.platform}
                  size={22}
                  color={palette.inkPrimary}
                />
                <View style={styles.sheetHeaderTextCol}>
                  <Text
                    style={[
                      styles.sheetDeviceTitle,
                      { color: palette.inkPrimary }
                    ]}
                  >
                    {inspectingDevice.name}
                  </Text>
                  <Text
                    style={[
                      styles.sheetDeviceMeta,
                      {
                        color: palette.inkMuted,
                        fontFamily: STUDIO_METRICS.monoFont
                      }
                    ]}
                  >
                    {formatDevicePlatformLabel(inspectingDevice.platform, t)} ·{' '}
                    {inspectingDevice.deviceId}
                  </Text>
                  <View style={styles.sheetPresenceRow}>
                    <View
                      style={[
                        styles.sheetPresenceDot,
                        {
                          backgroundColor: inspectingDevice.online
                            ? palette.emerald
                            : palette.inkMuted
                        }
                      ]}
                    />
                    <Text
                      style={[
                        styles.sheetPresenceText,
                        { color: palette.inkSecondary }
                      ]}
                    >
                      {inspectingDevice.online ? t.hostOnline : t.hostOffline}
                      {' · '}
                      {t.devicesLastActiveAt(
                        formatRelativeTimestamp(
                          inspectingDevice.lastSeenAt,
                          locale
                        )
                      )}
                      {inspectingDevice.isHostNode
                        ? ` · ${t.devicesHostNodeBadge}`
                        : ''}
                    </Text>
                  </View>
                </View>
              </View>

              <View
                style={[
                  styles.sheetDivider,
                  { backgroundColor: palette.hairline }
                ]}
              />

              <Text
                style={[
                  styles.revokeConfirmTitle,
                  { color: palette.inkPrimary }
                ]}
              >
                {t.devicesRevokeConfirmTitle}
              </Text>
              <Text
                style={[
                  styles.revokeConfirmDesc,
                  { color: palette.inkSecondary }
                ]}
              >
                {t.devicesRevokeConfirmMessage(inspectingDevice.name)}
              </Text>

              <View style={styles.sheetActionsRow}>
                <Pressable
                  disabled={revokingDeviceId !== null}
                  onPress={closeInspectingDevice}
                  style={({ pressed }) => [
                    styles.sheetCancelBtn,
                    {
                      backgroundColor: palette.field,
                      opacity: pressed ? 0.82 : 1
                    }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.sheetCancelText,
                      { color: palette.inkPrimary }
                    ]}
                  >
                    {t.cancel}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={revokingDeviceId !== null}
                  onPress={() => void handleConfirmRevoke(inspectingDevice)}
                  style={({ pressed }) => [
                    styles.sheetRevokeBtn,
                    {
                      backgroundColor: '#BE123C',
                      opacity: pressed ? 0.85 : 1
                    }
                  ]}
                >
                  {revokingDeviceId === inspectingDevice.deviceId ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <TrashIcon size={17} color="#FFFFFF" />
                  )}
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[styles.sheetRevokeText, { color: '#FFFFFF' }]}
                  >
                    {t.devicesRevokeButton}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flexOne: {
    flex: 1
  },
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  searchField: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  searchInput: {
    flex: 1,
    fontSize: 14.5,
    paddingVertical: STUDIO_SPACING.md
  },
  clearBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  refreshBtn: {
    width: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    height: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  errorStrip: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  errorText: {
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 12
  },
  deviceIconWrap: {
    width: 24,
    height: 24,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  onlineCornerDot: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5
  },
  deviceTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  deviceTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  deviceName: {
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 1
  },
  microTag: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  microTagText: {
    fontSize: 11,
    fontWeight: '600'
  },
  deviceSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  deviceSubText: {
    fontSize: 12.5,
    flexShrink: 1
  },
  swipeRevokeAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.xs
  },
  swipeRevokeText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '600'
  },
  emptyOthersStrip: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.xxl,
    alignItems: 'center'
  },
  emptyOthersText: {
    fontSize: 13.5,
    textAlign: 'center'
  },
  guestWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xxxl,
    gap: STUDIO_SPACING.md
  },
  guestTitle: {
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center'
  },
  guestDesc: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'center'
  },
  guestSignInBtn: {
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    paddingHorizontal: STUDIO_SPACING.xxxl,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: STUDIO_SPACING.xs
  },
  guestSignInText: {
    fontSize: 14.5,
    fontWeight: '600'
  },
  sheetScrim: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  sheetContainer: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.lg
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: STUDIO_SPACING.xs
  },
  sheetDeviceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.lg
  },
  sheetHeaderTextCol: {
    flex: 1,
    minWidth: 0,
    gap: STUDIO_SPACING.xs
  },
  sheetDeviceTitle: {
    fontSize: 16.5,
    fontWeight: '600'
  },
  sheetDeviceMeta: {
    fontSize: 12
  },
  sheetPresenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    marginTop: 2
  },
  sheetPresenceDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  sheetPresenceText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18
  },
  sheetDivider: {
    height: STUDIO_METRICS.hairlineWidth
  },
  revokeConfirmTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  revokeConfirmDesc: {
    fontSize: 13.5,
    lineHeight: 20
  },
  sheetActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    marginTop: STUDIO_SPACING.xs
  },
  sheetCancelBtn: {
    flex: 1,
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  sheetCancelText: {
    fontSize: 14.5,
    fontWeight: '600'
  },
  sheetRevokeBtn: {
    flex: 1.3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    gap: STUDIO_SPACING.md
  },
  sheetRevokeText: {
    fontSize: 14.5,
    fontWeight: '600'
  }
});
