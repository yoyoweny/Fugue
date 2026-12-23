import React from 'react';
import type {
  DirectVendorSlotId,
  MobileStore,
  MobileStoreSnapshot
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import type { StudioPalette } from '../../theme/monochrome-studio';
import { AccountSyncScreen } from './AccountSyncScreen';
import { AppearanceSettingsScreen } from './AppearanceSettingsScreen';
import { DiagnosticsAboutScreen } from './DiagnosticsAboutScreen';
import { HostAgentDetailScreen } from './HostAgentActionSheet';
import { HostsSettingsScreen } from './HostsSettingsScreen';
import { LoggedInDevicesScreen } from './LoggedInDevicesScreen';
import { ProviderDetailScreen } from './ProviderDetailScreen';
import { ProvidersSettingsScreen } from './ProvidersSettingsScreen';
import type { SettingsRouteId } from './settings-route-helpers';
import { SettingsHomeView } from './SettingsHomeView';
import { SkillsMemoryScreen } from './SkillsMemoryScreen';
import { VoiceHapticsScreen } from './VoiceHapticsScreen';

export interface SettingsRouteStageProps {
  currentRoute: SettingsRouteId;
  activeProviderSlot: DirectVendorSlotId;
  activeHostAgentEngine: string | null;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onPushRoute: (
    route: SettingsRouteId,
    providerSlot?: DirectVendorSlotId,
    hostAgent?: { engineType: string; displayName: string }
  ) => void;
  onClose: () => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
  onRegisterBackInterceptor: (handler: (() => boolean) | null) => void;
}

export function SettingsRouteStage({
  currentRoute,
  activeProviderSlot,
  activeHostAgentEngine,
  store,
  snapshot,
  palette,
  t,
  locale,
  onPushRoute,
  onClose,
  onOpenConnectHost,
  onRegisterBackInterceptor
}: SettingsRouteStageProps) {
  const commonSubProps = { store, snapshot, palette, t, locale };

  switch (currentRoute) {
    case 'home':
      return (
        <SettingsHomeView
          snapshot={snapshot}
          palette={palette}
          t={t}
          locale={locale}
          onNavigate={(route) => onPushRoute(route)}
        />
      );
    case 'hosts':
      return (
        <HostsSettingsScreen
          {...commonSubProps}
          onClose={onClose}
          onOpenConnectHost={onOpenConnectHost}
          onOpenAccountSync={() => onPushRoute('account_sync')}
        />
      );
    case 'providers':
      return (
        <ProvidersSettingsScreen
          {...commonSubProps}
          onSelectProvider={(slotId) => onPushRoute('provider_detail', slotId)}
          onSelectHostAgent={(agent) => onPushRoute('host_agent_detail', undefined, agent)}
          onOpenSkillsMemory={() => onPushRoute('skills_memory')}
        />
      );
    case 'provider_detail':
      return <ProviderDetailScreen {...commonSubProps} slotId={activeProviderSlot} />;
    case 'host_agent_detail':
      return <HostAgentDetailScreen {...commonSubProps} engineType={activeHostAgentEngine} />;
    case 'skills_memory':
      return <SkillsMemoryScreen {...commonSubProps} />;
    case 'appearance':
      return <AppearanceSettingsScreen {...commonSubProps} />;
    case 'voice_haptics':
    case 'notifications':
      return <VoiceHapticsScreen {...commonSubProps} />;
    case 'account_sync':
      return (
        <AccountSyncScreen
          {...commonSubProps}
          onOpenLoggedInDevices={() => onPushRoute('logged_in_devices')}
          onRegisterBackInterceptor={onRegisterBackInterceptor}
        />
      );
    case 'logged_in_devices':
      return (
        <LoggedInDevicesScreen
          {...commonSubProps}
          onOpenAccountSync={() => onPushRoute('account_sync')}
        />
      );
    case 'diagnostic_logs':
      return <DiagnosticsAboutScreen {...commonSubProps} mode="logs" />;
    case 'diagnostics_about':
    default:
      return (
        <DiagnosticsAboutScreen
          {...commonSubProps}
          mode="about"
          onOpenDiagnosticLogs={() => onPushRoute('diagnostic_logs')}
        />
      );
  }
}
