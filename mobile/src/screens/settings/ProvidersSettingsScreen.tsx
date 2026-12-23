import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { EngineBrandIcon, FileDocIcon, LockShieldIcon } from '../../components/MobileIcons';
import type { DirectVendorSlotId } from '../../core';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { LocalAgentsSettingsGroup } from './LocalAgentsSettingsGroup';
import {
  DIRECT_VENDOR_CATALOG,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsNavRow,
  SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

const VENDOR_ENGINE_ICON: Record<DirectVendorSlotId, string> = {
  deepseek: 'direct',
  anthropic: 'acp:claude-code',
  openai: 'acp:codex',
  gemini: 'acp:gemini',
  custom: 'direct'
};

export interface ProvidersSettingsScreenProps
  extends SettingsSubScreenCommonProps {
  onSelectProvider: (slotId: DirectVendorSlotId) => void;
  onSelectHostAgent?: (agent: { engineType: string; displayName: string }) => void;
  onOpenSkillsMemory?: () => void;
}

export function ProvidersSettingsScreen({
  store,
  snapshot,
  palette,
  t,
  locale,
  onSelectProvider,
  onSelectHostAgent,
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
            { backgroundColor: palette.settingsCardBg }
          ]}
        >
          <LockShieldIcon size={15} color={palette.emerald} />
          <Text style={[styles.syncNoteText, { color: palette.inkSecondary }]}>
            {t.providerSyncRealtimeNote}
          </Text>
        </View>
      ) : null}

      <LocalAgentsSettingsGroup
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onSelectAgent={onSelectHostAgent}
      />

      <View>
        <SettingsSectionHeader title={t.settingsDirectApiModelsSection} palette={palette} />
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
                      <EngineBrandIcon
                        engineType={VENDOR_ENGINE_ICON[vendor.slotId]}
                        size={17}
                        color={configured ? palette.accentTint : palette.inkSecondary}
                      />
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
      </View>

      <View>
        <SettingsSectionHeader title={t.settingsNavSkillsMemory} palette={palette} />
        <SettingsGroupSurface palette={palette}>
          <View style={styles.switchRow}>
            <View style={styles.switchTextCol}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.switchTitle, { color: palette.inkPrimary }]}
              >
                {t.settingsShareCrossEngineMemory}
              </Text>
              <Text style={[styles.switchSub, { color: palette.inkMuted }]}>
                {t.settingsShareCrossEngineMemorySub}
              </Text>
            </View>
            <Switch
              value={snapshot.shareCrossEngineMemory}
              onValueChange={(next) => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                store.setPreferences({ shareCrossEngineMemory: next });
              }}
              trackColor={{ false: palette.settingsCard, true: palette.ctaBg }}
              thumbColor="#FFFFFF"
            />
          </View>
          <SettingsHairline palette={palette} insetLeft={16} />
          <View style={styles.switchRow}>
            <View style={styles.switchTextCol}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.switchTitle, { color: palette.inkPrimary }]}
              >
                {t.settingsAllowPeerCollaboration}
              </Text>
              <Text style={[styles.switchSub, { color: palette.inkMuted }]}>
                {t.settingsAllowPeerCollaborationSub}
              </Text>
            </View>
            <Switch
              value={snapshot.allowPeerAgentCollaboration}
              onValueChange={(next) => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                store.setPreferences({ allowPeerAgentCollaboration: next });
              }}
              trackColor={{ false: palette.settingsCard, true: palette.accentTint }}
              thumbColor="#FFFFFF"
            />
          </View>
          {onOpenSkillsMemory ? (
            <>
              <SettingsHairline palette={palette} insetLeft={52} />
              <SettingsNavRow
                icon={<FileDocIcon size={18} color={palette.inkSecondary} />}
                title={t.settingsManageSkillsMemory}
                summary={t.settingsNavSkillsSummary(enabledSkillsCount)}
                palette={palette}
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  onOpenSkillsMemory();
                }}
              />
            </>
          ) : null}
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
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 11,
    gap: 12
  },
  switchTextCol: { flex: 1, minWidth: 0, gap: 2 },
  switchTitle: { fontSize: 15, fontWeight: '500' },
  switchSub: { fontSize: 12.5, lineHeight: 17 }
});
