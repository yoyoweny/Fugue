import React, { useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { FileDocIcon, LockShieldIcon, TerminalIcon } from '../../../components/MobileIcons';
import { hasExternalRuntimeObserver } from '../../../core';
import { triggerSelectionHaptic } from '../../../utils/native-bridge';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsNavRow,
  type SettingsSubScreenCommonProps
} from '../SettingsShared';
import { DiagnosticsPreviewSheet } from './DiagnosticsPreviewSheet';

export interface AboutDiagnosticsSectionProps extends SettingsSubScreenCommonProps {
  onOpenDiagnosticLogs?: () => void;
}

export function AboutDiagnosticsSection({
  store,
  snapshot,
  palette,
  t,
  onOpenDiagnosticLogs
}: AboutDiagnosticsSectionProps) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const showOverlayToggle = hasExternalRuntimeObserver();

  return (
    <View>
      <SettingsGroupSurface palette={palette}>
        {onOpenDiagnosticLogs ? (
          <>
            <SettingsNavRow
              icon={<TerminalIcon size={18} color={palette.inkSecondary} />}
              title={t.settingsRowDiagnosticLogs}
              summary={
                snapshot.diagnosticLogs.length > 0 ? `${snapshot.diagnosticLogs.length}` : undefined
              }
              palette={palette}
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                onOpenDiagnosticLogs();
              }}
            />
            <SettingsHairline palette={palette} insetLeft={52} />
          </>
        ) : null}

        <SettingsNavRow
          icon={<FileDocIcon size={18} color={palette.inkSecondary} />}
          title={t.diagnosticsExportRedactedRow}
          palette={palette}
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setPreviewOpen(true);
          }}
        />

        {showOverlayToggle ? (
          <>
            <SettingsHairline palette={palette} insetLeft={52} />
            <View style={styles.toggleRow}>
              <View style={styles.iconSlot}>
                <LockShieldIcon size={18} color={palette.inkSecondary} />
              </View>
              <Text numberOfLines={2} style={[styles.toggleLabel, { color: palette.inkPrimary }]}>
                {t.diagnosticsAnonymousTelemetryRow}
              </Text>
              <Switch
                value={snapshot.anonymousDiagnosticsEnabled}
                onValueChange={(nextEnabled) => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  store.setPreferences({ anonymousDiagnosticsEnabled: nextEnabled });
                }}
                trackColor={{ false: palette.hairlineStrong, true: palette.emerald }}
                thumbColor="#FFFFFF"
              />
            </View>
          </>
        ) : null}
      </SettingsGroupSurface>

      {showOverlayToggle ? (
        <Text style={[styles.footnote, { color: palette.inkMuted }]}>
          {t.diagnosticsAnonymousTelemetryFootnote}
        </Text>
      ) : null}

      <DiagnosticsPreviewSheet
        visible={previewOpen}
        onClose={() => setPreviewOpen(false)}
        snapshot={snapshot}
        palette={palette}
        t={t}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 10
  },
  iconSlot: {
    minWidth: 28,
    height: 32,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  toggleLabel: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: '500',
    marginRight: 10
  },
  footnote: {
    paddingHorizontal: 16,
    marginTop: 8,
    fontSize: 12,
    lineHeight: 17
  }
});
