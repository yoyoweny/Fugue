import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal, useIsInsideModalPortal } from '../../../components/AndroidSafeModal';
import { CheckIcon, CloseIcon, CopyIcon, ShareIcon } from '../../../components/MobileIcons';
import {
  buildMobileRedactedBundle, hasExternalRuntimeObserver, submitRedactedDiagnosticBundle,
  type MobileStoreSnapshot
} from '../../../core';
import type { MobileStrings } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic, triggerSuccessHaptic, triggerWarningHaptic } from '../../../utils/native-bridge';

export interface DiagnosticsPreviewSheetProps {
  visible: boolean;
  onClose: () => void;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
}

export function DiagnosticsPreviewSheet({
  visible, onClose, snapshot, palette, t
}: DiagnosticsPreviewSheetProps) {
  const insets = useSafeAreaInsets();
  const insidePortal = useIsInsideModalPortal();
  const useNativePageSheet = Platform.OS === 'ios' && !insidePortal;
  const [bundleNonce, setBundleNonce] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [receiptCode, setReceiptCode] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const receiptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (visible) {
      setBundleNonce((n) => n + 1);
      setSubmitting(false);
      setReceiptCode(null);
      setSubmitError(null);
      setCopiedJson(false);
      setCopiedReceipt(false);
    }
  }, [visible]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (receiptTimerRef.current) clearTimeout(receiptTimerRef.current);
    };
  }, []);

  const builtBundle = useMemo(
    () => (visible ? buildMobileRedactedBundle(snapshot) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, bundleNonce]
  );

  const canSubmit = hasExternalRuntimeObserver();
  const safeBottomPadding = Math.max(insets.bottom, 0) + 16;

  const handleSubmit = async () => {
    if (!builtBundle || submitting || !canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      const res = await submitRedactedDiagnosticBundle(builtBundle.bundle);
      if (res.submitted && res.bundleId) {
        setReceiptCode(res.bundleId);
        triggerSuccessHaptic(snapshot.hapticsEnabled);
      } else {
        setSubmitError(t.diagnosticsSubmitFailed);
        triggerWarningHaptic(snapshot.hapticsEnabled);
      }
    } catch {
      setSubmitError(t.diagnosticsSubmitFailed);
      triggerWarningHaptic(snapshot.hapticsEnabled);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyReceipt = async () => {
    if (!receiptCode) return;
    if (await copyTextToClipboard(receiptCode)) {
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setCopiedReceipt(true);
      if (receiptTimerRef.current) clearTimeout(receiptTimerRef.current);
      receiptTimerRef.current = setTimeout(() => setCopiedReceipt(false), 1800);
    }
  };

  const handleCopyJson = async () => {
    if (!builtBundle) return;
    if (await copyTextToClipboard(builtBundle.json)) {
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setCopiedJson(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiedJson(false), 1800);
    }
  };

  const handleShare = async () => {
    if (!builtBundle) return;
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      await Share.share({
        title: t.diagnosticsPreviewSheetTitle,
        message: builtBundle.json
      });
    } catch {
      // User dismissed or platform share unavailable; never throw.
    }
  };

  const body = (
    <View
      style={[
        useNativePageSheet ? styles.iosSheet : styles.androidSheet,
        { backgroundColor: palette.elevated, paddingBottom: safeBottomPadding }
      ]}
    >
      <View style={styles.handleRow}>
        <View style={[styles.dragHandle, { backgroundColor: palette.hairlineStrong }]} />
      </View>

      <View style={styles.headerRow}>
        <View style={styles.headerTitleCluster}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.headerTitle, { color: palette.inkPrimary }]}
          >
            {t.diagnosticsPreviewSheetTitle}
          </Text>
          <View style={[styles.redactedBadge, { backgroundColor: palette.emeraldSoft }]}>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.redactedBadgeText, { color: palette.emerald }]}
            >
              {t.diagnosticsPreviewRedactedBadge}
            </Text>
          </View>
        </View>
        <Pressable
          onPress={onClose}
          hitSlop={8}
          accessibilityLabel={t.close}
          style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.65 : 1 }]}
        >
          <CloseIcon size={18} color={palette.inkSecondary} />
        </Pressable>
      </View>

      <View
        style={[
          styles.codeBox,
          useNativePageSheet ? styles.codeBoxNativePageSheet : styles.codeBoxBottomSheet,
          { backgroundColor: palette.codeSurface }
        ]}
      >
        <ScrollView
          style={styles.codeScroll}
          contentContainerStyle={styles.codeScrollContent}
          showsVerticalScrollIndicator={true}
          nestedScrollEnabled={true}
        >
          <Text
            selectable
            style={[
              styles.codeText,
              { color: palette.inkPrimary, fontFamily: STUDIO_METRICS.monoFont }
            ]}
          >
            {builtBundle?.json ?? ''}
          </Text>
        </ScrollView>
      </View>

      {submitError ? (
        <View style={[styles.errorBanner, { backgroundColor: palette.roseSoft }]}>
          <Text style={[styles.errorText, { color: palette.rose }]}>{submitError}</Text>
        </View>
      ) : null}

      <View style={styles.actionsWrap}>
        {canSubmit ? (
          receiptCode ? (
            <Pressable
              onPress={() => void handleCopyReceipt()}
              style={({ pressed }) => [
                styles.primaryCta,
                { backgroundColor: palette.emeraldSoft, opacity: pressed ? 0.85 : 1 }
              ]}
            >
              <CheckIcon size={17} color={palette.emerald} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.primaryCtaText, { color: palette.emerald }]}
              >
                {copiedReceipt
                  ? t.diagnosticsSubmitReceiptCopied(receiptCode)
                  : t.diagnosticsSubmitReceipt(receiptCode)}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              disabled={submitting}
              onPress={() => void handleSubmit()}
              style={({ pressed }) => [
                styles.primaryCta,
                { backgroundColor: palette.ctaBg, opacity: submitting ? 0.72 : pressed ? 0.86 : 1 }
              ]}
            >
              {submitting ? <ActivityIndicator size="small" color={palette.ctaFg} /> : null}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.primaryCtaText, { color: palette.ctaFg }]}
              >
                {submitting ? t.diagnosticsSubmittingCta : t.diagnosticsSubmitCta}
              </Text>
            </Pressable>
          )
        ) : null}

        <View style={styles.secondaryRow}>
          <Pressable
            onPress={() => void handleCopyJson()}
            style={({ pressed }) => [
              styles.secondaryBtn,
              { backgroundColor: palette.field, opacity: pressed ? 0.82 : 1 }
            ]}
          >
            {copiedJson ? (
              <CheckIcon size={16} color={palette.emerald} />
            ) : (
              <CopyIcon size={16} color={palette.inkPrimary} />
            )}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.secondaryBtnText,
                { color: copiedJson ? palette.emerald : palette.inkPrimary }
              ]}
            >
              {copiedJson ? t.diagnosticsReportCopied : t.diagnosticsCopyJsonCta}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleShare()}
            style={({ pressed }) => [
              styles.secondaryBtn,
              { backgroundColor: palette.field, opacity: pressed ? 0.82 : 1 }
            ]}
          >
            <ShareIcon size={16} color={palette.inkPrimary} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.secondaryBtnText, { color: palette.inkPrimary }]}
            >
              {t.diagnosticsShareFileCta}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );

  return (
    <AndroidSafeModal
      visible={visible}
      transparent={!useNativePageSheet}
      animationType={useNativePageSheet ? 'slide' : 'fade'}
      presentationStyle={useNativePageSheet ? 'pageSheet' : undefined}
      onRequestClose={onClose}
    >
      {useNativePageSheet ? (
        body
      ) : (
        <View style={styles.androidModalRoot}>
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={[styles.scrim, { backgroundColor: palette.scrim }]}
          />
          {body}
        </View>
      )}
    </AndroidSafeModal>
  );
}

const styles = StyleSheet.create({
  androidModalRoot: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFillObject },
  androidSheet: {
    maxHeight: '82%',
    borderTopLeftRadius: STUDIO_METRICS.sheetRadius,
    borderTopRightRadius: STUDIO_METRICS.sheetRadius,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.md
  },
  iosSheet: {
    flex: 1,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.md
  },
  handleRow: { alignItems: 'center', paddingVertical: STUDIO_SPACING.xs },
  dragHandle: { width: 36, height: 4, borderRadius: 2 },
  headerRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    marginBottom: STUDIO_SPACING.md
  },
  headerTitleCluster: {
    flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md, flexShrink: 1
  },
  headerTitle: { fontSize: 17, fontWeight: '600' },
  redactedBadge: {
    paddingHorizontal: STUDIO_SPACING.md, paddingVertical: 2, borderRadius: STUDIO_METRICS.radiusPill
  },
  redactedBadgeText: { fontSize: 11.5, fontWeight: '600' },
  closeBtn: {
    width: STUDIO_METRICS.platformTouchTarget, height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center', justifyContent: 'center'
  },
  codeBox: {
    borderRadius: 12,
    borderWidth: 0,
    minHeight: 160,
    flexShrink: 1
  },
  codeBoxNativePageSheet: {
    flex: 1
  },
  codeBoxBottomSheet: {
    maxHeight: 320
  },
  codeScroll: { flexShrink: 1 },
  codeScrollContent: { padding: STUDIO_SPACING.lg },
  codeText: { fontSize: 11.5, lineHeight: 16.5 },
  errorBanner: {
    marginTop: STUDIO_SPACING.md, paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.sm, borderRadius: STUDIO_METRICS.radiusSm
  },
  errorText: { fontSize: 12.5, lineHeight: 18, fontWeight: '500' },
  actionsWrap: { marginTop: STUDIO_SPACING.lg, gap: 10 },
  primaryCta: {
    minHeight: 48, borderRadius: 14, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: STUDIO_SPACING.md,
    paddingHorizontal: STUDIO_SPACING.xl
  },
  primaryCtaText: { fontSize: 14.5, fontWeight: '600' },
  secondaryRow: { flexDirection: 'row', gap: 10 },
  secondaryBtn: {
    flex: 1, minHeight: 48, borderRadius: 14, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: STUDIO_SPACING.sm,
    paddingHorizontal: STUDIO_SPACING.md
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '600' }
});
