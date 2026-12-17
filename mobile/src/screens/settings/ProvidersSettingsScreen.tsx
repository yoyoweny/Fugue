import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { FileDocIcon, LockShieldIcon } from '../../components/MobileIcons';
import type { DirectVendorSlotId } from '../../core';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  DIRECT_VENDOR_CATALOG,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsNavRow,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

const VENDOR_MONOGRAM: Record<DirectVendorSlotId, string> = {
  deepseek: 'DS',
  anthropic: 'A',
  openai: 'O',
  gemini: 'G',
  custom: 'API'
};

export interface ProvidersSettingsScreenProps
  extends SettingsSubScreenCommonProps {
  onSelectProvider: (slotId: DirectVendorSlotId) => void;
  onOpenSkillsMemory?: () => void;
}

export function ProvidersSettingsScreen({
  snapshot,
  palette,
  t,
  locale,
  onSelectProvider,
  onOpenSkillsMemory
}: ProvidersSettingsScreenProps) {
  const isRealtimeSynced = Boolean(
    snapshot.authSession && snapshot.e2eeUnlocked
  );

  const enabledSkillsCount = useMemo(
    () => snapshot.globalSkills.filter((sk) => sk.enabled).length,
    [snapshot.globalSkills]
  );

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {isRealtimeSynced ? (
        <View
          style={[
            styles.syncNoteStrip,
            { backgroundColor: palette.emeraldSoft }
          ]}
        >
          <LockShieldIcon size={16} color={palette.emerald} />
          <Text style={[styles.syncNoteText, { color: palette.emerald }]}>
            {t.providerSyncRealtimeNote}
          </Text>
        </View>
      ) : null}

      <SettingsGroupSurface palette={palette}>
        {DIRECT_VENDOR_CATALOG.map((vendor, index) => {
            const cred = snapshot.directCredentials[vendor.slotId];
            const configured = Boolean(cred?.apiKey?.trim());
            const slotModels = snapshot.directModels.filter(
              (m) => m.slotId === vendor.slotId
            );
            const enabledCount = slotModels.filter((m) => m.enabled).length;
            const visibleCount =
              enabledCount > 0 ? enabledCount : slotModels.length;

            const title = locale === 'zh-CN' ? vendor.nameZh : vendor.nameEn;
            const subtitle =
              vendor.slotId === 'custom' && cred?.baseUrl
                ? cred.baseUrl
                : locale === 'zh-CN'
                  ? vendor.modelsHintZh
                  : vendor.modelsHintEn;

            return (
              <React.Fragment key={vendor.slotId}>
                {index > 0 ? (
                  <SettingsHairline palette={palette} insetLeft={60} />
                ) : null}
                <SettingsNavRow
                  icon={
                    <View
                      style={[
                        styles.vendorBadge,
                        {
                          backgroundColor: configured
                            ? palette.accentSoft
                            : palette.field
                        }
                      ]}
                    >
                      <Text
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.vendorBadgeText,
                          vendor.slotId === 'custom'
                            ? styles.vendorBadgeApiText
                            : null,
                          {
                            color: configured
                              ? palette.accentTint
                              : palette.inkSecondary
                          }
                        ]}
                      >
                        {VENDOR_MONOGRAM[vendor.slotId]}
                      </Text>
                    </View>
                  }
                  title={title}
                  subtitle={subtitle}
                  subtitleLines={1}
                  badgeText={
                    configured
                      ? t.providerStatusConfigured(visibleCount)
                      : undefined
                  }
                  badgeBgColor={palette.emeraldSoft}
                  badgeFgColor={palette.emerald}
                  summary={configured ? undefined : t.providerStatusIdle}
                  summaryColor={palette.inkMuted}
                  palette={palette}
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    onSelectProvider(vendor.slotId);
                  }}
                />
              </React.Fragment>
            );
          })}
      </SettingsGroupSurface>

      {/* Secondary Entry Consolidated Inside Models: Skills & Memory */}
      {onOpenSkillsMemory ? (
        <View>
          <SettingsGroupSurface palette={palette}>
            <SettingsNavRow
              icon={<FileDocIcon size={18} color={palette.inkSecondary} />}
              title={t.settingsNavSkillsMemory}
              summary={t.settingsNavSkillsSummary(enabledSkillsCount)}
              palette={palette}
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                onOpenSkillsMemory();
              }}
            />
          </SettingsGroupSurface>
        </View>
      ) : null}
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
  syncNoteStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: STUDIO_SPACING.md
  },
  syncNoteText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18
  },
  vendorBadge: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center'
  },
  vendorBadgeText: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: -0.2
  },
  vendorBadgeApiText: {
    fontSize: 10.5,
    letterSpacing: 0.2
  }
});
