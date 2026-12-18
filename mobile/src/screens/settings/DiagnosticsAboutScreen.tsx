import React from 'react';
import { AboutUpdatesView } from './diagnostics/AboutUpdatesView';
import { DiagnosticLogsView } from './diagnostics/DiagnosticLogsView';
import type { SettingsSubScreenCommonProps } from './SettingsShared';

export interface DiagnosticsAboutScreenProps
  extends SettingsSubScreenCommonProps {
  mode?: 'about' | 'logs';
  onOpenDiagnosticLogs?: () => void;
}

export function DiagnosticsAboutScreen({
  mode = 'about',
  onOpenDiagnosticLogs,
  ...commonProps
}: DiagnosticsAboutScreenProps) {
  if (mode === 'logs') {
    return <DiagnosticLogsView {...commonProps} />;
  }
  return (
    <AboutUpdatesView
      {...commonProps}
      onOpenDiagnosticLogs={onOpenDiagnosticLogs}
    />
  );
}
