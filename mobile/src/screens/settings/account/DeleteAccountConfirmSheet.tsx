import React, { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from '../../../components/AndroidSafeModal';
import { ShieldAlertIcon, TrashIcon } from '../../../components/MobileIcons';
import type { MobileStore } from '../../../core';
import {
  formatLocalizedErrorMessage,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../../theme/monochrome-studio';
import {
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../../utils/native-bridge';
import { SettingsGroupSurface } from '../SettingsShared';

export interface AccountExitActionsProps {
  store: MobileStore;
  email: string;
  hapticsEnabled: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
}

/**
 * Renders Sign Out, App Store 5.1.1(v) Delete Account entry, and its confirmation sheet.
 */
export function AccountExitActions({
  store,
  email,
  hapticsEnabled,
  palette,
  t,
  locale
}: AccountExitActionsProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleConfirmDelete = async () => {
    setErrorMessage(null);
    setDeleting(true);
    triggerWarningHaptic(hapticsEnabled);
    try {
      await store.deleteAccount();
      triggerSuccessHaptic(hapticsEnabled);
      setConfirmOpen(false);
    } catch (err) {
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <SettingsGroupSurface palette={palette}>
        <Pressable
          onPress={() => {
            triggerWarningHaptic(hapticsEnabled);
            void store.logout();
          }}
          style={({ pressed }) => [
            styles.exitRowBtn,
            { backgroundColor: pressed ? palette.pressed : 'transparent' }
          ]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.exitRowText, { color: palette.inkPrimary }]}
          >
            {t.signOut}
          </Text>
        </Pressable>
      </SettingsGroupSurface>

      <View style={styles.deleteSection}>
        <SettingsGroupSurface palette={palette}>
          <Pressable
            onPress={() => {
              setErrorMessage(null);
              triggerWarningHaptic(hapticsEnabled);
              setConfirmOpen(true);
            }}
            style={({ pressed }) => [
              styles.exitRowBtn,
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.exitRowText, { color: palette.rose }]}
            >
              {t.deleteAccountCta}
            </Text>
          </Pressable>
        </SettingsGroupSurface>
        <Text style={[styles.deleteFootnote, { color: palette.inkMuted }]}>
          {t.deleteAccountFootnote}
        </Text>
      </View>

      <DeleteAccountConfirmSheet
        visible={confirmOpen}
        email={email}
        deleting={deleting}
        errorMessage={errorMessage}
        palette={palette}
        t={t}
        onClose={() => {
          setErrorMessage(null);
          setConfirmOpen(false);
        }}
        onConfirmDelete={() => void handleConfirmDelete()}
      />
    </>
  );
}

export interface DeleteAccountConfirmSheetProps {
  visible: boolean;
  email: string;
  deleting: boolean;
  errorMessage: string | null;
  palette: StudioPalette;
  t: MobileStrings;
  onClose: () => void;
  onConfirmDelete: () => void;
}

/**
 * Secondary confirmation sheet for App Store 5.1.1(v) in-app permanent account deletion.
 */
export function DeleteAccountConfirmSheet({
  visible,
  email,
  deleting,
  errorMessage,
  palette,
  t,
  onClose,
  onConfirmDelete
}: DeleteAccountConfirmSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <AndroidSafeModal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="fade"
      onRequestClose={() => {
        if (!deleting) onClose();
      }}
    >
      <View style={[styles.scrim, { backgroundColor: palette.scrim }]}>
        <Pressable
          disabled={deleting}
          style={styles.flexOne}
          onPress={onClose}
        />
        <View
          style={[
            styles.sheetContainer,
            {
              backgroundColor: palette.settingsCardBg,
              borderTopColor: palette.specularTopEdge,
              paddingBottom: Math.max(
                STUDIO_SPACING.section,
                insets.bottom + STUDIO_SPACING.lg
              )
            }
          ]}
        >
          <View style={[styles.sheetHandle, { backgroundColor: palette.hairlineStrong }]} />

          <View style={styles.headerRow}>
            <View style={[styles.alertIconBadge, { backgroundColor: palette.roseSoft }]}>
              <ShieldAlertIcon size={20} color={palette.rose} />
            </View>
            <Text style={[styles.title, { color: palette.inkPrimary }]}>
              {t.deleteAccountConfirmTitle}
            </Text>
          </View>

          <Text style={[styles.message, { color: palette.inkSecondary }]}>
            {t.deleteAccountConfirmMessage(email)}
          </Text>

          {errorMessage ? (
            <View style={[styles.errorBanner, { backgroundColor: palette.roseSoft }]}>
              <Text style={[styles.errorText, { color: palette.rose }]}>
                {errorMessage}
              </Text>
            </View>
          ) : null}

          <View style={styles.actionsRow}>
            <Pressable
              disabled={deleting}
              onPress={onClose}
              style={({ pressed }) => [
                styles.cancelBtn,
                {
                  backgroundColor: palette.field,
                  opacity: deleting ? 0.5 : pressed ? 0.82 : 1
                }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.cancelText, { color: palette.inkPrimary }]}
              >
                {t.cancel}
              </Text>
            </Pressable>

            <Pressable
              disabled={deleting}
              onPress={onConfirmDelete}
              style={({ pressed }) => [
                styles.confirmBtn,
                {
                  backgroundColor: '#BE123C',
                  opacity: pressed ? 0.85 : 1
                }
              ]}
            >
              {deleting ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <TrashIcon size={17} color="#FFFFFF" />
              )}
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.confirmText, { color: '#FFFFFF' }]}
              >
                {deleting ? t.deletingAccountStatus : t.deleteAccountConfirmAction}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </AndroidSafeModal>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  scrim: { flex: 1, justifyContent: 'flex-end' },
  sheetContainer: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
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
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  alertIconBadge: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  title: { flex: 1, fontSize: 17, fontWeight: '600' },
  message: { fontSize: 13.5, lineHeight: 20 },
  errorBanner: {
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.sm
  },
  errorText: { fontSize: 12.5, fontWeight: '500', lineHeight: 18 },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    marginTop: STUDIO_SPACING.xs
  },
  cancelBtn: {
    flex: 1,
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  cancelText: { fontSize: 14.5, fontWeight: '600' },
  confirmBtn: {
    flex: 1.4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.sm
  },
  confirmText: { fontSize: 14, fontWeight: '600' },
  exitRowBtn: { minHeight: 50, alignItems: 'center', justifyContent: 'center' },
  exitRowText: { fontSize: 15.5, fontWeight: '600' },
  deleteSection: { gap: STUDIO_SPACING.sm },
  deleteFootnote: { paddingHorizontal: STUDIO_SPACING.xs, fontSize: 12, lineHeight: 17 }
});
