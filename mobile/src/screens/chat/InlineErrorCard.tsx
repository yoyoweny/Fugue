import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CloseIcon, ShieldAlertIcon } from '../../components/MobileIcons';
import {
  POCKET_DIRECT_NODE_ID,
  type DirectVendorSlotId,
  type MobileStore,
  type MobileStoreSnapshot,
  type MobileUiError
} from '../../core';
import { resolveMobileUiErrorCopy, type MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { asDirectVendorSlot } from './chat-helpers';

export interface InlineErrorCardProps {
  uiError: MobileUiError;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  isPocket: boolean;
  hasAnyDirectKey: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
  onOpenModelSheet: () => void;
  onOpenSettings: (
    route?:
      | 'home'
      | 'hosts'
      | 'providers'
      | 'provider_detail'
      | 'skills_memory'
      | 'appearance'
      | 'voice_haptics'
      | 'notifications'
      | 'account_sync'
      | 'logged_in_devices'
      | 'diagnostics_about',
    providerSlot?: DirectVendorSlotId
  ) => void;
  onOpenQuickProvider?: () => void;
  onRetryAfterError: () => void;
}

export function InlineErrorCard({
  uiError,
  store,
  snapshot,
  isPocket,
  hasAnyDirectKey,
  palette,
  t,
  onOpenConnectHost,
  onOpenModelSheet,
  onOpenSettings,
  onOpenQuickProvider,
  onRetryAfterError
}: InlineErrorCardProps) {
  const copy = resolveMobileUiErrorCopy(uiError.code, uiError.params, t);
  const vendorSlot = asDirectVendorSlot(
    uiError.params?.provider ?? uiError.params?.vendor
  );
  const targetHostId = uiError.params?.deviceId ?? snapshot.selectedNodeId;

  const handlePrimary = () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    switch (uiError.code) {
      case 'ERR_MISSING_API_KEY':
        store.clearUiError();
        if (!hasAnyDirectKey && onOpenQuickProvider) {
          onOpenQuickProvider();
        } else {
          onOpenSettings('providers', vendorSlot);
        }
        break;
      case 'ERR_HOST_OFFLINE':
      case 'ERR_LAN_UNREACHABLE':
        store.clearUiError();
        if (store.isLanNode(targetHostId)) {
          void store.reconnectLanHost(targetHostId).catch(() => undefined);
        } else if (uiError.code === 'ERR_HOST_OFFLINE') {
          void store.selectNode(targetHostId).catch(() => undefined);
        } else {
          onOpenConnectHost('qr');
        }
        break;
      case 'ERR_AUTH_FAILED':
        store.clearUiError();
        onOpenSettings(isPocket ? 'providers' : 'account_sync', vendorSlot);
        break;
      case 'ERR_E2EE_PASSPHRASE':
        store.clearUiError();
        onOpenSettings('account_sync');
        break;
      default:
        onRetryAfterError();
        break;
    }
  };

  const handleSecondary = () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    switch (uiError.code) {
      case 'ERR_MISSING_API_KEY':
      case 'ERR_RATE_LIMIT':
        store.clearUiError();
        onOpenModelSheet();
        break;
      case 'ERR_HOST_OFFLINE':
        store.clearUiError();
        void store.selectNode(POCKET_DIRECT_NODE_ID);
        break;
      case 'ERR_LAN_UNREACHABLE':
        store.clearUiError();
        onOpenConnectHost('qr');
        break;
      case 'ERR_AUTH_FAILED':
        onRetryAfterError();
        break;
      default:
        store.clearUiError();
        break;
    }
  };

  return (
    <View
      style={[
        styles.errorCard,
        { backgroundColor: palette.roseSoft, borderColor: palette.hairline }
      ]}
    >
      <View style={styles.errorHeaderRow}>
        <View style={styles.errorTitleGroup}>
          <ShieldAlertIcon size={17} color={palette.rose} />
          <Text style={[styles.errorTitle, { color: palette.rose }]}>{copy.title}</Text>
        </View>
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            store.clearUiError();
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t.close}
        >
          <CloseIcon size={16} color={palette.inkSecondary} />
        </Pressable>
      </View>

      <Text style={[styles.errorDetail, { color: palette.inkPrimary }]}>{copy.detail}</Text>

      <View style={styles.errorActionsRow}>
        <Pressable
          onPress={handlePrimary}
          style={({ pressed }) => [
            styles.errorPrimaryBtn,
            { backgroundColor: palette.ctaBg, opacity: pressed ? 0.86 : 1 }
          ]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.errorPrimaryText, { color: palette.ctaFg }]}
          >
            {copy.primaryAction}
          </Text>
        </Pressable>

        {copy.secondaryAction ? (
          <Pressable
            onPress={handleSecondary}
            style={({ pressed }) => [
              styles.errorSecondaryBtn,
              {
                backgroundColor: pressed ? palette.field : palette.elevated,
                borderColor: palette.hairline
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.errorSecondaryText, { color: palette.inkPrimary }]}
            >
              {copy.secondaryAction}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  errorCard: {
    borderRadius: 14,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    padding: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.md
  },
  errorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  errorTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    minWidth: 0
  },
  errorTitle: { fontSize: 14.5, fontWeight: '600', flexShrink: 1 },
  errorDetail: { fontSize: 13.5, lineHeight: 20 },
  errorActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    marginTop: STUDIO_SPACING.xs
  },
  errorPrimaryBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  errorPrimaryText: { fontSize: 13.5, fontWeight: '600' },
  errorSecondaryBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  errorSecondaryText: { fontSize: 13.5, fontWeight: '500' }
});
