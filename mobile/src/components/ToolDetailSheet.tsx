import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from './AndroidSafeModal';
import type { PersistedToolStep } from '../core';
import { translateToolActionVerb, type MobileStrings } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  type StudioPalette,
  type StudioTypographyScale
} from '../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic } from '../utils/native-bridge';
import { tokenizeCodeLines } from '../utils/syntax-highlight';
import { CheckIcon, CloseIcon, ShieldAlertIcon, TerminalIcon } from './MobileIcons';
import { ToolDetailCodeSection } from './tool-detail/ToolCodeBlock';
import { toolDetailStyles as styles } from './tool-detail/tool-detail-styles';

export interface ToolDetailSheetProps {
  visible: boolean;
  step: PersistedToolStep | null;
  palette: StudioPalette;
  typography?: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

function formatDurationBadge(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return null;
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  return `${(durationMs / 1000).toFixed(2)}s`;
}

export function ToolDetailSheet({
  visible,
  step,
  palette,
  typography,
  t,
  hapticsEnabled,
  onClose
}: ToolDetailSheetProps) {
  const insets = useSafeAreaInsets();
  const safeBottomPadding = Math.max(20, insets.bottom + 12);
  const [copiedTarget, setCopiedTarget] = useState<'args' | 'output' | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopiedTarget(null);
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, [step, visible]);

  const formattedArgs = useMemo(() => {
    if (!step) return '{}';
    try {
      return JSON.stringify(step.args ?? {}, null, 2);
    } catch {
      return String(step.args ?? '');
    }
  }, [step]);

  const argsTokenLines = useMemo(
    () => tokenizeCodeLines(formattedArgs, 'json'),
    [formattedArgs]
  );

  const outputText = useMemo(() => {
    if (!step) return '';
    return step.outputPreview || step.diffPreview || '';
  }, [step]);

  const isDiffOutput = Boolean(step && !step.outputPreview && step.diffPreview);

  if (!step) {
    return null;
  }

  const actionVerb = translateToolActionVerb(step.toolName, t);
  const durationLabel = formatDurationBadge(step.durationMs);
  const codeFontSize = typography?.codeSize ?? 12.5;
  const codeLineHeight = typography?.codeLineHeight ?? 19;

  const handleCopy = (kind: 'args' | 'output', content: string) => {
    triggerSelectionHaptic(hapticsEnabled);
    void copyTextToClipboard(content).then((ok) => {
      if (!ok) return;
      setCopiedTarget(kind);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedTarget(null);
      }, 1500);
    });
  };

  return (
    <AndroidSafeModal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.modalRoot}>
        <Pressable
          style={[styles.backdrop, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />

        <View
          style={[
            styles.sheet,
            { backgroundColor: palette.rail, borderTopColor: palette.hairline }
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: palette.hairlineStrong }]} />

          <View style={styles.headerRow}>
            <View style={styles.headerMain}>
              <View style={styles.titleLine}>
                <TerminalIcon size={17} color={palette.inkPrimary} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.titleText, { color: palette.inkPrimary }]}
                >
                  {actionVerb}
                </Text>

                {step.status === 'completed' ? (
                  <CheckIcon size={15} color={palette.emerald} />
                ) : step.status === 'failed' ? (
                  <ShieldAlertIcon size={15} color={palette.rose} />
                ) : (
                  <View style={[styles.runningDot, { backgroundColor: palette.emerald }]} />
                )}

                {durationLabel ? (
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.durationText, { color: palette.inkMuted }]}
                  >
                    {durationLabel}
                  </Text>
                ) : null}
              </View>

              <Text
                numberOfLines={1}
                selectable
                style={[
                  styles.rawToolMeta,
                  { color: palette.inkSecondary, fontFamily: STUDIO_METRICS.monoFont }
                ]}
              >
                {step.filePath ? `${step.toolName} · ${step.filePath}` : step.toolName}
              </Text>
            </View>

            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t.close}
              style={styles.closeBtn}
            >
              <CloseIcon size={18} color={palette.inkSecondary} />
            </Pressable>
          </View>

          <View style={[styles.divider, { backgroundColor: palette.hairline }]} />

          <ScrollView
            style={styles.bodyScroll}
            contentContainerStyle={[styles.bodyContent, { paddingBottom: safeBottomPadding }]}
            showsVerticalScrollIndicator={false}
          >
            <ToolDetailCodeSection
              label={t.toolDetailInputLabel}
              copied={copiedTarget === 'args'}
              t={t}
              palette={palette}
              codeFontSize={codeFontSize}
              codeLineHeight={codeLineHeight}
              tokenLines={argsTokenLines}
              onCopy={() => handleCopy('args', formattedArgs)}
            />

            {outputText ? (
              <ToolDetailCodeSection
                label={t.toolDetailOutputLabel}
                copied={copiedTarget === 'output'}
                t={t}
                palette={palette}
                codeFontSize={codeFontSize}
                codeLineHeight={codeLineHeight}
                diffLines={isDiffOutput ? outputText.split('\n') : undefined}
                plainText={isDiffOutput ? undefined : outputText}
                isFailed={step.status === 'failed'}
                onCopy={() => handleCopy('output', outputText)}
              />
            ) : null}
          </ScrollView>
        </View>
      </View>
    </AndroidSafeModal>
  );
}
