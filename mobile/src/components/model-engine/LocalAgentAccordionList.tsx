import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AgentEngineType, ReasoningEffortLevel } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, EngineBrandIcon } from '../MobileIcons';
import type { MobileAcpEngineItem } from './acp-switcher-model';

export interface LocalAgentAccordionListProps {
  agents: readonly MobileAcpEngineItem[];
  activeEngineType?: AgentEngineType;
  activeModelId?: string;
  currentEffort: ReasoningEffortLevel;
  hostName?: string;
  hostOnline: boolean;
  isBusy: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onSelectAgentAndModel: (agent: MobileAcpEngineItem, modelId?: string, effort?: ReasoningEffortLevel) => void;
}

function effortLabel(effort: ReasoningEffortLevel, t: MobileStrings): string {
  switch (effort) {
    case 'low': return t.effortShortLow;
    case 'high': return t.effortShortHigh;
    case 'max': return t.effortShortMax;
    default: return t.effortShortMedium;
  }
}

export function LocalAgentAccordionList({
  agents,
  activeEngineType,
  activeModelId,
  currentEffort,
  hostName,
  hostOnline,
  isBusy,
  palette,
  t,
  hapticsEnabled,
  onSelectAgentAndModel
}: LocalAgentAccordionListProps) {
  const [expandedEngine, setExpandedEngine] = useState<string | null>(
    activeEngineType && activeEngineType !== 'native' ? activeEngineType : null
  );

  if (agents.length === 0) return null;

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.sectionTitle, { color: palette.inkMuted }]}>
          {t.modelEngineLocalAgentsSection}
        </Text>
        {hostName ? (
          <View style={styles.hostTagRow}>
            <View style={[styles.dot, { backgroundColor: hostOnline ? palette.emerald : palette.inkMuted }]} />
            <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.hostTagText, { color: palette.inkMuted }]}>
              {hostName}
            </Text>
          </View>
        ) : null}
      </View>

      {agents.map((agent) => {
        const isCurrent = hostOnline && activeEngineType === agent.engineType;
        const isExpanded = expandedEngine === agent.engineType;

        return (
          <View
            key={agent.engineType}
            style={[
              styles.agentGroup,
              { backgroundColor: isCurrent || isExpanded ? palette.elevated : 'transparent' }
            ]}
          >
            <Pressable
              disabled={isBusy}
              hitSlop={4}
              accessibilityRole="button"
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                if (!hostOnline) return;
                if (agent.authRequired || agent.models.length > 0) {
                  setExpandedEngine((cur) => (cur === agent.engineType ? null : agent.engineType));
                  return;
                }
                if (agent.ready) {
                  onSelectAgentAndModel(agent, agent.defaultModel, currentEffort);
                }
              }}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: pressed ? palette.field : 'transparent',
                  opacity: !hostOnline ? 0.52 : isBusy ? 0.6 : 1
                }
              ]}
            >
              <View
                style={[
                  styles.iconTile,
                  { backgroundColor: isCurrent ? palette.accentSoft : palette.field }
                ]}
              >
                <EngineBrandIcon
                  engineType={agent.engineType}
                  size={16}
                  color={isCurrent ? palette.accentTint : palette.inkSecondary}
                />
              </View>
              <View style={styles.textCol}>
                <Text numberOfLines={1} style={[styles.agentTitle, { color: palette.inkPrimary, fontWeight: isCurrent ? '600' : '500' }]}>
                  {agent.displayName}
                </Text>
                {agent.defaultModel && !agent.authRequired ? (
                  <Text numberOfLines={1} style={[styles.agentSub, { color: palette.inkMuted }]}>
                    {agent.models.find((m) => m.modelId === agent.defaultModel)?.label ?? agent.defaultModel}
                  </Text>
                ) : null}
              </View>

              {agent.authRequired ? (
                <View style={[styles.loginBadge, { backgroundColor: palette.amberSoft }]}>
                  <Text maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.loginBadgeText, { color: palette.amber }]}>
                    {t.agentGoLoginBadge}
                  </Text>
                </View>
              ) : !hostOnline || !agent.ready ? (
                <Text maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.statusMuted, { color: palette.inkMuted }]}>
                  {!hostOnline ? t.topBarStatusOffline : t.settingsLocalAgentUnavailable}
                </Text>
              ) : (
                <View style={styles.trailingIcons}>
                  {isCurrent ? <CheckIcon size={16} color={palette.accentTint} /> : null}
                  {agent.models.length > 0 ? (
                    isExpanded ? <ChevronDownIcon size={14} color={palette.inkMuted} /> : <ChevronRightIcon size={14} color={palette.inkMuted} />
                  ) : null}
                </View>
              )}
            </Pressable>

            {isExpanded && agent.authRequired ? (
              <View style={[styles.accordionBody, { borderTopColor: palette.hairline }]}>
                <Text style={[styles.authHintText, { color: palette.inkSecondary }]}>
                  {t.agentGoLoginHint(agent.displayName)}
                </Text>
              </View>
            ) : null}

            {isExpanded && hostOnline && agent.ready && !agent.authRequired ? (
              <View style={[styles.accordionBody, { borderTopColor: palette.hairline }]}>
                {agent.models.length > 0 ? (
                  <View style={styles.pillWrap}>
                    {agent.models.map((m) => {
                      const activeModel = isCurrent && activeModelId === m.modelId;
                      return (
                        <Pressable
                          key={m.modelId}
                          hitSlop={4}
                          onPress={() => {
                            triggerSelectionHaptic(hapticsEnabled);
                            onSelectAgentAndModel(agent, m.modelId, currentEffort);
                          }}
                          style={[styles.subPill, { backgroundColor: activeModel ? palette.ctaBg : palette.field }]}
                        >
                          <Text maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.subPillText, { color: activeModel ? palette.ctaFg : palette.inkPrimary }]}>
                            {m.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                <View style={styles.pillWrap}>
                  {agent.thoughtLevels.map((eff) => {
                    const selected = isCurrent && (currentEffort === eff || (currentEffort === 'default' && eff === 'medium'));
                    return (
                      <Pressable
                        key={eff}
                        hitSlop={4}
                        onPress={() => {
                          triggerSelectionHaptic(hapticsEnabled);
                          onSelectAgentAndModel(agent, isCurrent && activeModelId ? activeModelId : agent.defaultModel, eff);
                        }}
                        style={[
                          styles.effortPill,
                          {
                            backgroundColor: selected ? palette.accentSoft : palette.field,
                            borderWidth: 1,
                            borderColor: selected
                              ? (palette.isDark ? 'rgba(223, 142, 98, 0.42)' : 'rgba(178, 82, 43, 0.30)')
                              : 'transparent'
                          }
                        ]}
                      >
                        <Text
                          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                          style={[
                            styles.effortPillText,
                            { color: selected ? palette.accentTint : palette.inkSecondary }
                          ]}
                        >
                          {effortLabel(eff, t)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 2 },
  sectionHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.lg, paddingVertical: STUDIO_SPACING.xs
  },
  sectionTitle: { fontSize: 11.5, fontWeight: '600', letterSpacing: 0.3 },
  hostTagRow: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '50%' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  hostTagText: { fontSize: 11.5, fontWeight: '500' },
  row: {
    flexDirection: 'row', alignItems: 'center', minHeight: 46,
    paddingHorizontal: STUDIO_SPACING.lg, gap: STUDIO_SPACING.md
  },
  iconTile: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center'
  },
  agentGroup: { borderRadius: STUDIO_METRICS.radiusSm, overflow: 'hidden' },
  textCol: { flex: 1, minWidth: 0, gap: 1 },
  agentTitle: { fontSize: 14.5 },
  agentSub: { fontSize: 11.5 },
  trailingIcons: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  loginBadge: {
    minHeight: 30, paddingHorizontal: 10, borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center', justifyContent: 'center'
  },
  loginBadgeText: { fontSize: 11.5, fontWeight: '600' },
  statusMuted: { fontSize: 11.5 },
  accordionBody: {
    paddingHorizontal: STUDIO_SPACING.lg, paddingTop: STUDIO_SPACING.sm, paddingBottom: STUDIO_SPACING.md,
    borderTopWidth: StyleSheet.hairlineWidth, gap: STUDIO_SPACING.sm
  },
  authHintText: { fontSize: 12.5, lineHeight: 17 },
  pillWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  subPill: {
    minHeight: 34, paddingHorizontal: 11, borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center', justifyContent: 'center'
  },
  subPillText: { fontSize: 12.5, fontWeight: '600' },
  effortPill: {
    minHeight: 30, paddingHorizontal: 10, borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center', justifyContent: 'center'
  },
  effortPillText: { fontSize: 11.5, fontWeight: '600' }
});
