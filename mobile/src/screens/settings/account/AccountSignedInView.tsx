import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, View
} from 'react-native';
import type { Swipeable } from 'react-native-gesture-handler';
import {
  CheckIcon, PlatformDeviceIcon, RefreshIcon, SearchIcon
} from '../../../components/MobileIcons';
import { isDeltaEndpointUnsupportedError, type CloudDeviceSummary } from '../../../core';
import {
  formatDevicePlatformLabel, formatLocalizedErrorMessage, formatRelayStateLabel
} from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../../theme/monochrome-studio';
import {
  triggerSelectionHaptic, triggerSuccessHaptic, triggerWarningHaptic
} from '../../../utils/native-bridge';
import { DeviceRevokeSheet } from '../devices/DeviceRevokeSheet';
import { SwipeableOtherDeviceRow } from '../devices/SwipeableOtherDeviceRow';
import {
  SettingsGroupSurface, SettingsSectionHeader, type SettingsSubScreenCommonProps
} from '../SettingsShared';
import { SyncDomainList } from './SyncDomainList';

export interface AccountSignedInViewProps extends SettingsSubScreenCommonProps {
  onOpenLoggedInDevices: () => void;
}

export function AccountSignedInView({
  store,
  snapshot,
  palette,
  t,
  locale,
  onOpenLoggedInDevices
}: AccountSignedInViewProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [inspectingDevice, setInspectingDevice] = useState<CloudDeviceSummary | null>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const swipeableRefs = useRef<Map<string, Swipeable | null>>(new Map());

  const closeInspectingDevice = () => {
    for (const instance of swipeableRefs.current.values()) instance?.close();
    setInspectingDevice(null);
  };

  const handleUnlockSync = async (passphrase: string): Promise<boolean> => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('unlock_sync');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      await store.unlockE2eeAndSync(passphrase);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setStatusMessage(t.settingsNavAccountRealtime);
      void store.refreshAccountDevices().catch(() => undefined);
      return true;
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
      return false;
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshSync = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('refresh_sync');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      try {
        await store.pullRemoteDeltas();
        await store.pushOutboxDeltas();
      } catch (deltaErr) {
        if (!isDeltaEndpointUnsupportedError(deltaErr)) throw deltaErr;
        await store.syncAllDomains();
      }
      await store.refreshAccountDevices().catch(() => undefined);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setStatusMessage(locale === 'zh-CN' ? '已完成同步' : 'Synced across devices');
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshDevices = async () => {
    setErrorMessage(null);
    setBusyAction('refresh_devices');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      await store.refreshAccountDevices();
    } catch (err) {
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmRevoke = async (dev: CloudDeviceSummary) => {
    setErrorMessage(null);
    setRevokingDeviceId(dev.deviceId);
    triggerWarningHaptic(snapshot.hapticsEnabled);
    try {
      await store.revokeAccountDevice(dev.deviceId);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      closeInspectingDevice();
    } catch (err) {
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setRevokingDeviceId(null);
    }
  };

  const currentDeviceRecord = useMemo(
    () => snapshot.accountDevices.find((d) => d.deviceId === snapshot.deviceId) ?? null,
    [snapshot.accountDevices, snapshot.deviceId]
  );

  const sortedOtherDevices = useMemo(() => {
    const others = snapshot.accountDevices.filter((d) => d.deviceId !== snapshot.deviceId);
    return [...others].sort((a, b) =>
      a.online !== b.online ? (a.online ? -1 : 1) : b.lastSeenAt - a.lastSeenAt
    );
  }, [snapshot.accountDevices, snapshot.deviceId]);

  if (!snapshot.authSession) return null;

  const loggedInDeviceCount = 1 + sortedOtherDevices.length;
  const selfPlatform = currentDeviceRecord?.platform ?? snapshot.platform;
  const selfName = currentDeviceRecord?.name || snapshot.deviceName;
  const selfStatusText = snapshot.e2eeUnlocked
    ? t.settingsNavAccountRealtime
    : formatRelayStateLabel(snapshot.relayState, t);

  const isSyncLocked = !snapshot.e2eeUnlocked;
  const isSyncHealthy = !isSyncLocked && snapshot.relayState === 'connected';
  const platformLabel = formatDevicePlatformLabel(selfPlatform, t);
  const selfSubText = selfName.toLowerCase().includes(platformLabel.toLowerCase())
    ? selfStatusText
    : `${platformLabel} · ${selfStatusText}`;

  return (
    <>
      {errorMessage ? (
        <View style={[styles.alertStrip, { backgroundColor: palette.roseSoft }]}>
          <Text style={[styles.alertText, { color: palette.rose }]}>{errorMessage}</Text>
        </View>
      ) : null}

      {statusMessage ? (
        <View style={[styles.alertStrip, { backgroundColor: palette.emeraldSoft }]}>
          <CheckIcon size={15} color={palette.emerald} />
          <Text style={[styles.alertText, { color: palette.emerald }]}>{statusMessage}</Text>
        </View>
      ) : null}

      <SettingsGroupSurface palette={palette}>
        <View style={styles.profileRow}>
          <View style={[styles.avatarCircle, { backgroundColor: palette.accentSoft }]}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.avatarInitialText, { color: palette.accentTint }]}
            >
              {(snapshot.authSession.user.displayName || snapshot.authSession.user.email || 'F')
                .trim()
                .charAt(0)
                .toUpperCase()}
            </Text>
          </View>
          <View style={styles.profileTextCol}>
            <Text numberOfLines={1} style={[styles.profileName, { color: palette.inkPrimary }]}>
              {snapshot.authSession.user.displayName || snapshot.authSession.user.email}
            </Text>
            <Text numberOfLines={1} style={[styles.profileEmail, { color: palette.inkSecondary }]}>
              {snapshot.authSession.user.email}
            </Text>
            <View
              style={[
                styles.serverStatusBadge,
                { backgroundColor: isSyncHealthy ? palette.emeraldSoft : palette.amberSoft }
              ]}
            >
              <View
                style={[
                  styles.relayDot,
                  { backgroundColor: isSyncHealthy ? palette.emerald : palette.amber }
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.serverStatusText,
                  { color: isSyncHealthy ? palette.emerald : palette.amber }
                ]}
              >
                {isSyncLocked
                  ? t.authSyncLockedBadge
                  : `${t.authSignedInBadge} · ${formatRelayStateLabel(snapshot.relayState, t)}`}
              </Text>
            </View>
          </View>
        </View>
      </SettingsGroupSurface>

      <SyncDomainList
        snapshot={snapshot}
        busyAction={busyAction}
        palette={palette}
        t={t}
        locale={locale}
        onUnlockSync={handleUnlockSync}
        onRefreshSync={() => void handleRefreshSync()}
      />

      <View>
        <SettingsSectionHeader
          title={`${t.settingsNavDevices} (${loggedInDeviceCount})`}
          palette={palette}
          rightAccessory={
            <View style={styles.devicesHeaderActions}>
              {loggedInDeviceCount >= 4 ? (
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    onOpenLoggedInDevices();
                  }}
                  hitSlop={8}
                  style={styles.headerMiniAction}
                  accessibilityLabel={t.devicesSearchPlaceholder}
                >
                  <SearchIcon size={15} color={palette.inkMuted} />
                </Pressable>
              ) : null}
              <Pressable
                disabled={busyAction === 'refresh_devices'}
                onPress={() => void handleRefreshDevices()}
                hitSlop={8}
                style={styles.headerMiniAction}
                accessibilityLabel={t.retry}
              >
                {busyAction === 'refresh_devices' ? (
                  <ActivityIndicator size="small" color={palette.inkMuted} />
                ) : (
                  <RefreshIcon size={15} color={palette.inkMuted} />
                )}
              </Pressable>
            </View>
          }
        />

        <SettingsGroupSurface palette={palette}>
          <View style={styles.deviceRow}>
            <View style={styles.iconSlot}>
              <PlatformDeviceIcon platform={selfPlatform} size={19} color={palette.inkPrimary} />
              <View
                style={[
                  styles.onlineCornerDot,
                  { backgroundColor: palette.emerald, borderColor: palette.settingsCardBg }
                ]}
              />
            </View>
            <View style={styles.deviceTextCol}>
              <View style={styles.deviceTitleRow}>
                <Text numberOfLines={1} style={[styles.deviceName, { color: palette.inkPrimary }]}>
                  {selfName}
                </Text>
                <View style={[styles.microTag, { backgroundColor: palette.accentSoft }]}>
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.microTagText, { color: palette.accentTint }]}
                  >
                    {t.devicesCurrentBadge}
                  </Text>
                </View>
              </View>
              <Text numberOfLines={1} style={[styles.deviceSubText, { color: palette.inkSecondary }]}>
                {selfSubText}
              </Text>
            </View>
          </View>

          {sortedOtherDevices.map((dev) => (
            <SwipeableOtherDeviceRow
              key={dev.deviceId}
              device={dev}
              index={1}
              palette={palette}
              t={t}
              locale={locale}
              onBindRef={(id, inst) => {
                if (inst) swipeableRefs.current.set(id, inst);
                else swipeableRefs.current.delete(id);
              }}
              onWillOpen={(openId) => {
                for (const [id, inst] of swipeableRefs.current.entries()) {
                  if (id !== openId) inst?.close();
                }
              }}
              onInspect={(target) => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                setInspectingDevice(target);
              }}
              onSwipeRevoke={(target) => {
                triggerWarningHaptic(snapshot.hapticsEnabled);
                setInspectingDevice(target);
              }}
            />
          ))}
        </SettingsGroupSurface>
      </View>

      <SettingsGroupSurface palette={palette}>
        <Pressable
          onPress={() => {
            triggerWarningHaptic(snapshot.hapticsEnabled);
            void store.logout();
          }}
          style={({ pressed }) => [
            styles.signOutBtn,
            { backgroundColor: pressed ? palette.pressed : 'transparent' }
          ]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.signOutText, { color: palette.rose }]}
          >
            {t.signOut}
          </Text>
        </Pressable>
      </SettingsGroupSurface>

      <DeviceRevokeSheet
        device={inspectingDevice}
        revokingDeviceId={revokingDeviceId}
        palette={palette}
        t={t}
        locale={locale}
        onClose={closeInspectingDevice}
        onConfirmRevoke={(dev) => void handleConfirmRevoke(dev)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  alertStrip: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md, borderRadius: STUDIO_METRICS.radiusSm, gap: STUDIO_SPACING.md
  },
  alertText: { flex: 1, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  profileRow: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 16, gap: 12
  },
  avatarCircle: {
    width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center'
  },
  avatarInitialText: { fontSize: 18, fontWeight: '700' },
  profileTextCol: { flex: 1, minWidth: 0, gap: 2 },
  profileName: { fontSize: 16, fontWeight: '600' },
  profileEmail: { fontSize: 13.5 },
  serverStatusBadge: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start',
    marginTop: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, gap: 6
  },
  relayDot: { width: 6, height: 6, borderRadius: 3 },
  serverStatusText: { fontSize: 11.5, fontWeight: '600' },
  devicesHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  headerMiniAction: {
    width: STUDIO_METRICS.platformTouchTarget, height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center', justifyContent: 'center'
  },
  deviceRow: {
    flexDirection: 'row', alignItems: 'center', minHeight: 56,
    paddingHorizontal: 16, paddingVertical: 12, gap: STUDIO_SPACING.md
  },
  iconSlot: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  onlineCornerDot: {
    position: 'absolute', right: -2, bottom: -2, width: 8, height: 8, borderRadius: 4, borderWidth: 1.5
  },
  deviceTextCol: { flex: 1, minWidth: 0, gap: 2 },
  deviceTitleRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.sm },
  deviceName: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  microTag: {
    paddingHorizontal: STUDIO_SPACING.md, paddingVertical: 2, borderRadius: STUDIO_METRICS.radiusPill
  },
  microTagText: { fontSize: 11, fontWeight: '600' },
  deviceSubText: { fontSize: 12.5, flexShrink: 1 },
  signOutBtn: { minHeight: 50, alignItems: 'center', justifyContent: 'center' },
  signOutText: { fontSize: 15.5, fontWeight: '600' }
});
