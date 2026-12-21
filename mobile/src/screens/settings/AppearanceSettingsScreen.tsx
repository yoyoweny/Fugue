import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  useWindowDimensions,
  View
} from 'react-native';
import { CheckIcon } from '../../components/MobileIcons';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  THEME_TINT_SWATCHES,
  type FontScalePreset,
  type ThemeModePreference,
  type ThemeTint
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  SettingsSegmentedControl,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

type LocaleOptionId = 'system' | 'zh-CN' | 'en';

export function AppearanceSettingsScreen({
  store,
  snapshot,
  palette,
  t
}: SettingsSubScreenCommonProps) {
  const { width } = useWindowDimensions();
  const isCompactNarrow = width < 352;

  const resolveTintLabel = (id: ThemeTint): string => {
    switch (id) {
      case 'graphite':
        return t.themeTintGraphite;
      case 'mist':
        return t.themeTintMist;
      case 'paper':
        return t.themeTintPaper;
      case 'oled':
        return t.themeTintOled;
    }
  };

  const localeOptions: ReadonlyArray<{ id: LocaleOptionId; label: string }> = [
    { id: 'system', label: t.langSystem },
    { id: 'zh-CN', label: t.langZh },
    { id: 'en', label: t.langEn }
  ];

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {/* 1. Brightness Mode: System / Light / Dark */}
      <View style={styles.sectionBlock}>
        <SettingsSectionHeader
          title={t.appearanceBrightnessSection}
          palette={palette}
        />
        <SettingsSegmentedControl<ThemeModePreference>
          options={[
            { id: 'system', label: t.themeSystem },
            { id: 'light', label: t.themeLight },
            { id: 'dark', label: t.themeDark }
          ]}
          value={snapshot.themePreference}
          palette={palette}
          onChange={(nextMode) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            store.setPreferences({ themePreference: nextMode });
          }}
        />
      </View>

      {/* 2. 4 Studio Theme Swatch Cards (Graphite / Mist / Paper / OLED) */}
      <View style={styles.sectionBlock}>
        <SettingsSectionHeader
          title={t.appearanceStudioTintsSection}
          palette={palette}
        />
        <View
          style={[
            styles.swatchGrid,
            isCompactNarrow ? styles.swatchGridWrap : styles.swatchGridFourCol
          ]}
        >
          {THEME_TINT_SWATCHES.map((swatch) => {
            const active = snapshot.themeTint === swatch.id;
            const preview =
              swatch.id === 'oled' || palette.isDark
                ? swatch.dark
                : swatch.light;

            return (
              <Pressable
                key={swatch.id}
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  store.setPreferences({ themeTint: swatch.id });
                }}
                style={({ pressed }) => [
                  styles.swatchTile,
                  isCompactNarrow
                    ? styles.swatchTileHalf
                    : styles.swatchTileQuarter,
                  {
                    backgroundColor: palette.settingsCardBg,
                    borderColor: active ? palette.inkPrimary : palette.hairline,
                    borderWidth: active ? 1.5 : STUDIO_METRICS.hairlineWidth,
                    opacity: pressed ? 0.88 : 1
                  }
                ]}
              >
                <View style={styles.previewTriStrip}>
                  <View
                    style={[
                      styles.previewToneCanvas,
                      { backgroundColor: preview.canvas }
                    ]}
                  />
                  <View
                    style={[
                      styles.previewToneRail,
                      { backgroundColor: preview.rail }
                    ]}
                  />
                  <View
                    style={[
                      styles.previewToneCta,
                      { backgroundColor: preview.ctaBg }
                    ]}
                  />
                </View>

                <View
                  style={[
                    styles.swatchLabelBar,
                    { borderTopColor: palette.hairline }
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[
                      styles.swatchLabel,
                      {
                        color: active ? palette.inkPrimary : palette.inkSecondary,
                        fontWeight: active ? '600' : '500'
                      }
                    ]}
                  >
                    {resolveTintLabel(swatch.id)}
                  </Text>
                  {active ? (
                    <CheckIcon size={14} color={palette.inkPrimary} />
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* 3. Language Selector (System / 简体中文 / English) */}
      <View style={styles.sectionBlock}>
        <SettingsSectionHeader
          title={t.languageSectionTitle}
          palette={palette}
        />
        <SettingsGroupSurface palette={palette}>
          {localeOptions.map((opt, idx) => {
            const selected = snapshot.localePreference === opt.id;
            return (
              <React.Fragment key={opt.id}>
                {idx > 0 ? (
                  <SettingsHairline palette={palette} insetLeft={16} />
                ) : null}
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    store.setPreferences({ localePreference: opt.id });
                  }}
                  style={({ pressed }) => [
                    styles.languageRow,
                    {
                      backgroundColor: pressed ? palette.pressed : 'transparent'
                    }
                  ]}
                >
                  <Text
                    style={[
                      styles.languageLabel,
                      {
                        color: palette.inkPrimary,
                        fontWeight: selected ? '600' : '500'
                      }
                    ]}
                  >
                    {opt.label}
                  </Text>
                  {selected ? (
                    <CheckIcon size={17} color={palette.accentTint} />
                  ) : null}
                </Pressable>
              </React.Fragment>
            );
          })}
        </SettingsGroupSurface>
      </View>

      {/* 4. Reading Font Scale & Compact Message Spacing */}
      <View style={styles.sectionBlock}>
        <SettingsSectionHeader
          title={t.appearanceFontScaleSection}
          palette={palette}
        />
        <SettingsSegmentedControl<FontScalePreset>
          options={[
            { id: 'normal', label: t.fontScaleNormal },
            { id: 'large', label: t.fontScaleLarge }
          ]}
          value={snapshot.fontScalePreset}
          palette={palette}
          onChange={(preset) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            store.setPreferences({ fontScalePreset: preset });
          }}
        />
      </View>

      <View style={styles.sectionBlock}>
        <SettingsGroupSurface palette={palette}>
          <View style={styles.switchRow}>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.compactMessageSpacingLabel}
            </Text>
            <Switch
              value={snapshot.compactMode}
              onValueChange={(nextVal) => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                store.setPreferences({ compactMode: nextVal });
              }}
              trackColor={{ false: palette.settingsCard, true: palette.ctaBg }}
              thumbColor="#FFFFFF"
            />
          </View>
        </SettingsGroupSurface>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  sectionBlock: {
    gap: 0
  },
  swatchGrid: {
    flexDirection: 'row',
    gap: STUDIO_SPACING.md
  },
  swatchGridFourCol: {
    flexWrap: 'nowrap'
  },
  swatchGridWrap: {
    flexWrap: 'wrap'
  },
  swatchTile: {
    borderRadius: 14,
    overflow: 'hidden',
    minHeight: 88
  },
  swatchTileQuarter: {
    flex: 1,
    minWidth: 0
  },
  swatchTileHalf: {
    width: '48%'
  },
  previewTriStrip: {
    flexDirection: 'row',
    height: 48
  },
  previewToneCanvas: {
    flex: 5
  },
  previewToneRail: {
    flex: 3
  },
  previewToneCta: {
    flex: 2
  },
  swatchLabelBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.sm,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.xs
  },
  swatchLabel: {
    fontSize: 13,
    flexShrink: 1
  },
  languageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: STUDIO_SPACING.lg
  },
  languageLabel: {
    fontSize: 15.5,
    flex: 1
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.lg
  },
  switchLabel: {
    fontSize: 15.5,
    fontWeight: '500',
    flex: 1
  }
});
