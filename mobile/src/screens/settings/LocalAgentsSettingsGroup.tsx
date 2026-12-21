import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { EngineBrandIcon } from '../../components/MobileIcons';
import { buildMobileAcpEngineItems } from '../../components/model-engine/acp-switcher-model';
import type { AcpAgentDescriptor, MobileStore, MobileStoreSnapshot } from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { SettingsGroupSurface, SettingsHairline, SettingsSectionHeader } from './SettingsShared';

export interface LocalAgentsSettingsGroupProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
}

/**
 * Settings -> Models top group: Computer Local Agents (`DSH -> Claude Code -> Codex -> Gemini -> OpenCode`).
 */
export function LocalAgentsSettingsGroup({
  store,
  snapshot,
  palette,
  t,
  locale
}: LocalAgentsSettingsGroupProps) {
  const [probedAgents, setProbedAgents] = useState<AcpAgentDescriptor[]>([]);
  const [expandedAuthId, setExpandedAuthId] = useState<string | null>(null);

  const primaryOnlineHost = useMemo(
    () => snapshot.hostDevices.find((h) => h.online) ?? snapshot.hostDevices[0],
    [snapshot.hostDevices]
  );
  const hostOnline = Boolean(primaryOnlineHost && store.isHostReachable(primaryOnlineHost.deviceId));

  useEffect(() => {
    if (!primaryOnlineHost || !hostOnline) {
      setProbedAgents([]);
      return;
    }
    let cancelled = false;
    void store
      .listHostAcpAgents(primaryOnlineHost.deviceId)
      .then((list) => {
        if (!cancelled) setProbedAgents(list);
      })
      .catch(() => {
        if (!cancelled) setProbedAgents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [hostOnline, primaryOnlineHost, store]);

  const items = useMemo(
    () =>
      buildMobileAcpEngineItems({
        acpAgents: probedAgents,
        hostCapabilities: primaryOnlineHost?.engines,
        hostOnline,
        locale
      }),
    [hostOnline, locale, primaryOnlineHost?.engines, probedAgents]
  );

  return (
    <View>
      <SettingsSectionHeader title={t.settingsLocalAgentsSection} palette={palette} />
      <SettingsGroupSurface palette={palette}>
        {items.map((agent, index) => {
          const isAuthHintOpen = expandedAuthId === agent.engineType;
          const subtitle = isAuthHintOpen && agent.authRequired
            ? t.agentGoLoginHint(agent.displayName)
            : agent.defaultModel
              ? agent.models.find((m) => m.modelId === agent.defaultModel)?.label ?? agent.defaultModel
              : primaryOnlineHost
                ? primaryOnlineHost.name
                : t.settingsLocalAgentUnavailable;

          const badgeText = agent.ready
            ? t.settingsLocalAgentConfigured
            : agent.authRequired
              ? t.agentGoLoginBadge
              : t.settingsLocalAgentUnavailable;

          return (
            <React.Fragment key={agent.engineType}>
              {index > 0 ? <SettingsHairline palette={palette} insetLeft={60} /> : null}
              <Pressable
                disabled={!agent.authRequired}
                onPress={() => {
                  if (!agent.authRequired) return;
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setExpandedAuthId((cur) => (cur === agent.engineType ? null : agent.engineType));
                }}
                style={({ pressed }) => [
                  styles.row,
                  { backgroundColor: pressed && agent.authRequired ? palette.pressed : 'transparent' }
                ]}
              >
                <View style={[styles.iconTile, { backgroundColor: agent.ready ? palette.accentSoft : palette.field }]}>
                  <EngineBrandIcon engineType={agent.engineType} size={17} color={agent.ready ? palette.accentTint : palette.inkSecondary} />
                </View>

                <View style={styles.mainCol}>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.title, { color: palette.inkPrimary }]}
                  >
                    {agent.displayName}
                  </Text>
                  <Text
                    numberOfLines={isAuthHintOpen ? 2 : 1}
                    style={[styles.subtitle, { color: isAuthHintOpen ? palette.amber : palette.inkMuted }]}
                  >
                    {subtitle}
                  </Text>
                </View>

                {agent.ready ? (
                  <View style={styles.statusInlineRow}>
                    <View style={[styles.statusDot, { backgroundColor: palette.emerald }]} />
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.statusInlineText, { color: palette.emerald }]}
                    >
                      {badgeText}
                    </Text>
                  </View>
                ) : agent.authRequired ? (
                  <View style={[styles.statusBadge, { backgroundColor: palette.amberSoft }]}>
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.statusBadgeText, { color: palette.amber }]}
                    >
                      {badgeText}
                    </Text>
                  </View>
                ) : (
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.statusInlineText, { color: palette.inkMuted }]}
                  >
                    {badgeText}
                  </Text>
                )}
              </Pressable>
            </React.Fragment>
          );
        })}
      </SettingsGroupSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 11,
    gap: 12
  },
  iconTile: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mainCol: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 15, fontWeight: '500' },
  subtitle: { fontSize: 12.5, lineHeight: 17 },
  statusInlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  statusInlineText: { fontSize: 12.5, fontWeight: '500' },
  statusBadge: {
    minHeight: 26,
    paddingHorizontal: 10,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  statusBadgeText: { fontSize: 11.5, fontWeight: '600' }
});
