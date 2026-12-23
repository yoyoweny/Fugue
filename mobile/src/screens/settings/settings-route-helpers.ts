import type { DirectVendorSlotId } from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { getVendorDisplayTitle } from './SettingsShared';

export type SettingsRouteId =
  | 'home'
  | 'hosts'
  | 'providers'
  | 'provider_detail'
  | 'host_agent_detail'
  | 'skills_memory'
  | 'appearance'
  | 'voice_haptics'
  | 'notifications'
  | 'account_sync'
  | 'logged_in_devices'
  | 'diagnostics_about'
  | 'diagnostic_logs';

export function buildInitialRouteStack(initialRoute?: SettingsRouteId): SettingsRouteId[] {
  if (!initialRoute || initialRoute === 'home') return ['home'];
  if (initialRoute === 'account_sync') return ['account_sync'];
  if (initialRoute === 'provider_detail') return ['home', 'providers', 'provider_detail'];
  if (initialRoute === 'host_agent_detail') return ['home', 'providers', 'host_agent_detail'];
  if (initialRoute === 'diagnostic_logs') return ['home', 'diagnostics_about', 'diagnostic_logs'];
  return ['home', initialRoute];
}

export function resolveSettingsHeaderTitle(params: {
  route: SettingsRouteId;
  activeProviderSlot: DirectVendorSlotId;
  activeHostAgentTitle?: string;
  locale: ResolvedMobileLocale;
  hasAuthSession: boolean;
  t: MobileStrings;
}): string {
  const { route, activeProviderSlot, activeHostAgentTitle, locale, hasAuthSession, t } = params;
  switch (route) {
    case 'home': return t.settingsTitle;
    case 'hosts': return t.settingsRowComputers;
    case 'providers': return t.settingsRowModels;
    case 'provider_detail': return getVendorDisplayTitle(activeProviderSlot, locale);
    case 'host_agent_detail': return activeHostAgentTitle || t.settingsLocalAgentsSection;
    case 'skills_memory': return t.settingsNavSkillsMemory;
    case 'appearance': return t.settingsRowAppearanceLanguage;
    case 'voice_haptics':
    case 'notifications': return t.settingsRowVoiceNotifications;
    case 'account_sync':
      return hasAuthSession ? (locale === 'zh-CN' ? '账号与设备' : 'Account & Devices') : '';
    case 'logged_in_devices': return t.settingsNavDevices;
    case 'diagnostics_about': return t.settingsRowAboutFugue;
    case 'diagnostic_logs': return t.settingsRowDiagnosticLogs;
  }
}
