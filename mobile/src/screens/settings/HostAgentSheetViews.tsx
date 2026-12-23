import React, { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import type { AcpAgentInstallProgress, AcpRegistryMirrorId } from '@fugue/protocol';
import { EngineBrandIcon } from '../../components/MobileIcons';
import type { MobileAcpEngineItem } from '../../components/model-engine/acp-switcher-model';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import { SettingsGroupSurface, SettingsHairline } from './SettingsShared';

export function HostAgentHeaderCard({ agent, headerMeta, palette }: {
  agent: MobileAcpEngineItem; headerMeta: string; palette: StudioPalette;
}) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  return (
    <SettingsGroupSurface palette={palette}>
      <View style={sheetStyles.cardHeaderRow}>
        <EngineBrandIcon engineType={agent.engineType} size={22} color={palette.inkPrimary} />
        <View style={sheetStyles.headerTextCol}>
          <Text numberOfLines={1} maxFontSizeMultiplier={maxMult} style={[sheetStyles.headerTitle, { color: palette.inkPrimary }]}>
            {agent.displayName}
          </Text>
          <Text numberOfLines={1} maxFontSizeMultiplier={maxMult} style={[sheetStyles.headerMeta, { color: palette.inkMuted }]}>
            {headerMeta}
          </Text>
        </View>
        <View style={[sheetStyles.statusDot, { backgroundColor: agent.ready ? palette.emerald : agent.authRequired ? palette.amber : palette.inkMuted }]} />
      </View>
    </SettingsGroupSurface>
  );
}

export function NotInstalledAgentView({
  installable,
  selectedMirror,
  hostOnline,
  canMutate,
  hapticsEnabled,
  hostName,
  palette,
  t,
  onSelectMirror,
  onInstall
}: {
  installable: boolean;
  selectedMirror: AcpRegistryMirrorId;
  hostOnline: boolean;
  canMutate: boolean;
  hapticsEnabled: boolean;
  hostName: string;
  palette: StudioPalette;
  t: MobileStrings;
  onSelectMirror: (mirror: AcpRegistryMirrorId) => void;
  onInstall: () => void;
}) {
  return (
    <View style={sheetStyles.sectionCol}>
      {installable ? (
        <>
          <MirrorSegmentSelector
            selectedMirror={selectedMirror}
            hostOnline={hostOnline}
            hapticsEnabled={hapticsEnabled}
            palette={palette}
            t={t}
            onSelect={onSelectMirror}
          />
          <Pressable
            disabled={!canMutate}
            onPress={() => {
              triggerLightImpactHaptic(hapticsEnabled);
              onInstall();
            }}
            style={[sheetStyles.primaryBtn, { backgroundColor: canMutate ? palette.accentTint : palette.field }]}
          >
            <Text style={[sheetStyles.primaryBtnText, { color: canMutate ? '#FFFFFF' : palette.inkMuted }]}>
              {t.localAgentInstallOnHostCta(hostName)}
            </Text>
          </Pressable>
        </>
      ) : (
        <Text style={[sheetStyles.noteText, { color: palette.inkSecondary }]}>{t.localAgentExternalInstallNote}</Text>
      )}
    </View>
  );
}

export function MirrorSegmentSelector({
  selectedMirror,
  hostOnline,
  hapticsEnabled,
  palette,
  t,
  onSelect
}: {
  selectedMirror: AcpRegistryMirrorId;
  hostOnline: boolean;
  hapticsEnabled: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onSelect: (mirror: AcpRegistryMirrorId) => void;
}) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  return (
    <View style={[sheetStyles.mirrorTrack, { backgroundColor: palette.field }]}>
      {(['official', 'npmmirror'] as const).map((m) => {
        const active = selectedMirror === m;
        return (
          <Pressable
            key={m}
            disabled={!hostOnline}
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onSelect(m);
            }}
            style={[sheetStyles.mirrorBtn, active ? { backgroundColor: palette.elevated } : null]}
          >
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[sheetStyles.mirrorLabel, { color: active ? palette.inkPrimary : palette.inkSecondary }]}
            >
              {m === 'official' ? t.localAgentMirrorOfficial : t.localAgentMirrorCn}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function BusyLifecycleView({
  progress,
  hostOnline,
  palette,
  t,
  onCancel
}: {
  progress?: AcpAgentInstallProgress;
  hostOnline: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onCancel: () => void;
}) {
  const [logsExpanded, setLogsExpanded] = useState(false);
  const pct =
    typeof progress?.percent === 'number'
      ? Math.max(0, Math.min(100, Math.round(progress.percent)))
      : undefined;

  return (
    <View style={sheetStyles.sectionCol}>
      <Text style={[sheetStyles.phaseText, { color: palette.inkPrimary }]}>
        {t.localAgentPhaseLabel(progress?.operation ?? 'install', progress?.phase ?? 'installing', pct)}
      </Text>
      <View style={[sheetStyles.progressTrack, { backgroundColor: palette.field }]}>
        <View style={[sheetStyles.progressFill, { backgroundColor: palette.accentTint, width: `${pct ?? 20}%` }]} />
      </View>
      {progress?.logTail && progress.logTail.length > 0 ? (
        <Pressable onPress={() => setLogsExpanded((v) => !v)} hitSlop={6}>
          <Text style={[sheetStyles.linkText, { color: palette.inkSecondary }]}>
            {t.localAgentViewLogsToggle(logsExpanded)}
          </Text>
        </Pressable>
      ) : null}
      {logsExpanded && progress?.logTail?.length ? (
        <View style={[sheetStyles.codeBlock, { backgroundColor: palette.codeSurface }]}>
          <Text style={[sheetStyles.codeText, { color: palette.inkSecondary, fontFamily: STUDIO_METRICS.monoFont }]}>
            {progress.logTail.join('\n')}
          </Text>
        </View>
      ) : null}
      <Pressable
        disabled={!hostOnline}
        onPress={onCancel}
        style={[sheetStyles.secondaryBtn, { backgroundColor: palette.field }]}
      >
        <Text style={[sheetStyles.secondaryBtnText, { color: palette.inkPrimary }]}>{t.localAgentCancelTask}</Text>
      </Pressable>
    </View>
  );
}

export function UninstallConfirmView({
  agentName,
  sizeLabel,
  removableConfigPaths,
  purgeOfficialConfig,
  canMutate,
  hapticsEnabled,
  palette,
  t,
  onTogglePurge,
  onConfirm,
  onBack
}: {
  agentName: string;
  sizeLabel?: string;
  removableConfigPaths?: readonly string[];
  purgeOfficialConfig: boolean;
  canMutate: boolean;
  hapticsEnabled: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onTogglePurge: (val: boolean) => void;
  onConfirm: () => void;
  onBack: () => void;
}) {
  return (
    <View style={sheetStyles.sectionCol}>
      <Text style={[sheetStyles.confirmTitle, { color: palette.inkPrimary }]}>
        {t.localAgentUninstallTitle(agentName)}
      </Text>
      {t.localAgentUninstallBullets(sizeLabel).map((line, idx) => (
        <Text key={idx} style={[sheetStyles.bulletLine, { color: palette.inkSecondary }]}>
          {`• ${line}`}
        </Text>
      ))}
      <SettingsHairline palette={palette} insetLeft={0} />
      <View style={sheetStyles.switchRow}>
        <Text style={[sheetStyles.switchLabel, { color: palette.inkPrimary }]}>{t.localAgentPurgeConfigLabel}</Text>
        <Switch
          value={purgeOfficialConfig}
          onValueChange={(val) => {
            triggerSelectionHaptic(hapticsEnabled);
            onTogglePurge(val);
          }}
          trackColor={{ false: palette.field, true: palette.accentTint }}
          thumbColor="#FFFFFF"
        />
      </View>
      {purgeOfficialConfig && removableConfigPaths && removableConfigPaths.length > 0 ? (
        <View style={[sheetStyles.codeBlock, { backgroundColor: palette.codeSurface }]}>
          <Text selectable style={[sheetStyles.codeText, { color: palette.inkSecondary, fontFamily: STUDIO_METRICS.monoFont }]}>
            {removableConfigPaths.join('\n')}
          </Text>
        </View>
      ) : null}
      <View style={sheetStyles.confirmBtnRow}>
        <Pressable
          disabled={!canMutate}
          onPress={() => {
            triggerLightImpactHaptic(hapticsEnabled);
            onConfirm();
          }}
          style={[sheetStyles.primaryBtn, { flex: 1, backgroundColor: canMutate ? '#BE123C' : palette.field }]}
        >
          <Text style={[sheetStyles.primaryBtnText, { color: canMutate ? '#FFFFFF' : palette.inkMuted }]}>
            {t.localAgentConfirmUninstallCta}
          </Text>
        </Pressable>
        <Pressable onPress={onBack} style={[sheetStyles.secondaryBtn, { backgroundColor: palette.field }]}>
          <Text style={[sheetStyles.secondaryBtnText, { color: palette.inkPrimary }]}>{t.localAgentCancelTask}</Text>
        </Pressable>
      </View>
    </View>
  );
}

export const sheetStyles = StyleSheet.create({
  cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  headerTextCol: { flex: 1, minWidth: 0, gap: 2 },
  headerTitle: { fontSize: 16.5, fontWeight: '600' },
  headerMeta: { fontSize: 12.5 },
  offlineStrip: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9 },
  offlineText: { fontSize: 12.5, fontWeight: '500' },
  sectionCol: { gap: 12 },
  confirmTitle: { fontSize: 15.5, fontWeight: '600' },
  bulletLine: { fontSize: 13.5, lineHeight: 19 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44 },
  switchLabel: { flex: 1, fontSize: 14, fontWeight: '500' },
  codeBlock: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  codeText: { fontSize: 11.5, lineHeight: 17 },
  confirmBtnRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  mirrorTrack: { flexDirection: 'row', borderRadius: 10, padding: 3, gap: 4 },
  mirrorBtn: { flex: 1, height: 34, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  mirrorLabel: { fontSize: 13, fontWeight: '500' },
  primaryBtn: { height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  primaryBtnText: { fontSize: 14.5, fontWeight: '600' },
  secondaryBtn: { height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  secondaryBtnText: { fontSize: 14, fontWeight: '500' },
  phaseText: { fontSize: 14, fontWeight: '500' },
  progressTrack: { height: 3, borderRadius: 999, overflow: 'hidden' },
  progressFill: { height: 3, borderRadius: 999 },
  linkText: { fontSize: 13, fontWeight: '500' },
  authHintText: { fontSize: 13, lineHeight: 18 },
  noteText: { fontSize: 13, lineHeight: 19 },
  uninstallLinkRow: { paddingVertical: 8, alignItems: 'center' },
  uninstallLinkText: { fontSize: 14.5, fontWeight: '500' },
  errorText: { fontSize: 12.5, lineHeight: 18 }
});
