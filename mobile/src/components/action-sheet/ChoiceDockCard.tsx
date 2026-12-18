import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { UserChoiceRequest } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import {
  triggerSelectionHaptic,
  triggerSuccessHaptic
} from '../../utils/native-bridge';
import { CheckboxCheckedIcon, CheckboxUncheckedIcon } from '../MobileIcons';
import { actionSheetStyles as styles } from './action-sheet-styles';

export interface ChoiceDockCardProps {
  choice: UserChoiceRequest;
  totalQueued: number;
  maxTrayHeight: number;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onRespondChoice: (params: {
    choice: UserChoiceRequest;
    selectedOptionIds: string[];
    customText?: string;
  }) => void;
}

export function ChoiceDockCard({
  choice,
  totalQueued,
  maxTrayHeight,
  palette,
  t,
  hapticsEnabled,
  onRespondChoice
}: ChoiceDockCardProps) {
  const [selectedChoiceIds, setSelectedChoiceIds] = useState<string[]>([]);
  const isMulti = Boolean(choice.allowMultiple);

  useEffect(() => {
    setSelectedChoiceIds([]);
  }, [choice.callId]);

  const handleToggleOption = (optionId: string) => {
    triggerSelectionHaptic(hapticsEnabled);
    if (!isMulti) {
      triggerSuccessHaptic(hapticsEnabled);
      setSelectedChoiceIds([]);
      onRespondChoice({ choice, selectedOptionIds: [optionId] });
      return;
    }
    setSelectedChoiceIds((prev) =>
      prev.includes(optionId) ? prev.filter((id) => id !== optionId) : [...prev, optionId]
    );
  };

  return (
    <View
      style={[
        styles.tray,
        {
          maxHeight: maxTrayHeight,
          backgroundColor: palette.rail,
          borderColor: palette.hairline
        }
      ]}
    >
      <View style={styles.headerRow}>
        <Text
          numberOfLines={2}
          style={[styles.headerTitle, styles.flexOne, { color: palette.inkPrimary }]}
        >
          {choice.question || t.choiceRequired}
        </Text>
        {totalQueued > 1 ? (
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.queueCounter, { color: palette.inkMuted }]}
          >
            1/{totalQueued}
          </Text>
        ) : null}
      </View>

      <ScrollView
        style={styles.optionsScroll}
        contentContainerStyle={styles.optionsScrollContent}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        {choice.options.map((opt, index) => {
          const checked = selectedChoiceIds.includes(opt.id);
          return (
            <Pressable
              key={opt.id}
              onPress={() => handleToggleOption(opt.id)}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.optionRow,
                { backgroundColor: checked || pressed ? palette.elevated : palette.field }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.optionIndex,
                  { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
                ]}
              >
                {index + 1}
              </Text>
              <View style={styles.optionTextCol}>
                <Text style={[styles.optionLabel, { color: palette.inkPrimary }]}>
                  {opt.label}
                </Text>
                {opt.description ? (
                  <Text
                    numberOfLines={2}
                    style={[styles.optionDesc, { color: palette.inkSecondary }]}
                  >
                    {opt.description}
                  </Text>
                ) : null}
              </View>
              {isMulti ? (
                checked ? (
                  <CheckboxCheckedIcon size={17} color={palette.emerald} />
                ) : (
                  <CheckboxUncheckedIcon size={17} color={palette.inkMuted} />
                )
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={styles.choiceFooter}>
        {isMulti ? (
          <Pressable
            disabled={selectedChoiceIds.length === 0}
            onPress={() => {
              triggerSuccessHaptic(hapticsEnabled);
              const picked = [...selectedChoiceIds];
              setSelectedChoiceIds([]);
              onRespondChoice({ choice, selectedOptionIds: picked });
            }}
            accessibilityRole="button"
            style={[
              styles.multiSubmitBtn,
              {
                backgroundColor:
                  selectedChoiceIds.length > 0 ? palette.ctaBg : palette.field
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.primaryBtnText,
                {
                  color:
                    selectedChoiceIds.length > 0 ? palette.ctaFg : palette.inkMuted
                }
              ]}
            >
              {t.confirmMultiSelection(selectedChoiceIds.length)}
            </Text>
          </Pressable>
        ) : null}

        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.customHint, { color: palette.inkMuted }]}
        >
          {t.customAnswerHint}
        </Text>
      </View>
    </View>
  );
}
