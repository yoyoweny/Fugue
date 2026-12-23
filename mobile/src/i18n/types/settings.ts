export interface MobileSettingsStrings {
  // Distilled Settings Home (Top Account Card + 3 Groups / 5 Primary Rows)
  settingsAccountCardGuestTitle: string;
  settingsAccountCardGuestSub: string;
  settingsGroupWorkspace: string;
  settingsRowModels: string;
  settingsRowComputers: string;
  settingsGroupGeneral: string;
  settingsRowAppearanceLanguage: string;
  settingsRowVoiceNotifications: string;
  settingsGroupMore: string;
  settingsRowAboutFugue: string;
  settingsRowDiagnosticLogs: string;
  accountLoginSubtitle: string;
  syncPasswordTitle: string;
  syncPasswordNote: string;

  // Settings Navigator keys (kept 100% compatible & mapped to distilled human labels)
  settingsGroupConnections: string;
  settingsGroupExperience: string;
  settingsGroupAccountUpdates: string;
  settingsNavHosts: string;
  settingsNavHostsOnlineSummary: (onlineCount: number) => string;
  settingsNavHostsNoneSummary: string;
  settingsNavProviders: string;
  settingsNavProvidersSummary: (configuredCount: number, synced: boolean) => string;
  settingsNavSkillsMemory: string;
  settingsManageSkillsMemory: string;
  settingsNavSkillsSummary: (enabledCount: number) => string;
  settingsNavAppearance: string;
  settingsNavLanguageVoice: string;
  settingsNavNotifications: string;
  settingsNavNotificationsOn: string;
  settingsNavNotificationsOff: string;
  settingsNavAccountSync: string;
  settingsNavAccountRealtime: string;
  settingsNavAccountLocal: string;
  settingsNavDevices: string;
  settingsNavDevicesSummary: (deviceCount: number) => string;
  settingsNavDevicesGuest: string;
  settingsNavDiagnosticsAbout: string;
  settingsNewVersionDot: string;

  // Settings Sub-Page: Models & Provider Detail
  providerSyncRealtimeNote: string;
  providerStatusConfigured: (modelCount: number) => string;
  providerStatusUnconfigured: string;
  providerApiKeyLabel: string;
  providerBaseUrlLabel: string;
  providerFetchModelsCta: string;
  providerFetchingModels: string;
  providerTestConnectionCta: string;
  providerTestingConnection: string;
  providerConnectionVerified: (modelCount?: number) => string;
  providerModelsSection: string;
  providerDefaultEffortLabel: string;
  providerDangerClearKey: string;
  providerPasteKey: string;

  // Settings Sub-Page: Appearance & Language
  appearanceBrightnessSection: string;
  appearanceStudioTintsSection: string;
  themeTintGraphite: string;
  themeTintMist: string;
  themeTintPaper: string;
  themeTintOled: string;
  appearanceFontScaleSection: string;
  fontScaleNormal: string;
  fontScaleLarge: string;
  compactMessageSpacingLabel: string;

  // Settings Sub-Page: Skills & Memory
  skillsSegmentTitle: string;
  memorySegmentTitle: string;
  skillsSearchPlaceholder: string;
  skillsEmptyState: string;

  // Settings Sub-Page: Voice & Notifications
  languageSectionTitle: string;
  voiceDictationSectionTitle: string;
  voiceWhisperNote: string;

  // Settings Sub-Page: Logged-In Devices
  devicesSearchPlaceholder: string;
  devicesCurrentSection: string;
  devicesCurrentBadge: string;
  devicesOtherSection: (count: number) => string;
  devicesHostNodeBadge: string;
  devicesOnlineActiveNow: string;
  devicesLastActiveAt: (relativeText: string) => string;
  devicesSwipeRevoke: string;
  devicesRevokeButton: string;
  devicesRevokeConfirmTitle: string;
  devicesRevokeConfirmMessage: (deviceName: string) => string;
  platformMacos: string;
  platformWindows: string;
  platformLinux: string;
  platformIos: string;
  platformAndroid: string;
  platformHarmonyMobile: string;
  platformHarmonyDesktop: string;
  platformWeb: string;

  // Settings Sub-Page: About Fugue, Updates & Diagnostic Logs
  aboutVersionSubtitle: (version: string, buildNumber: string) => string;
  updateCheckRowTitle: string;
  updateCheckingStatus: string;
  updateLatestStatus: string;
  updateAvailableTitle: (latestVersion: string) => string;
  updateApkSizeLabel: (sizeMbText: string) => string;
  updateDownloadAndInstallCta: string;
  updateDownloadingProgress: (percent: number) => string;
  updateIosTestFlightCta: string;
  updateInstallFailedFallback: string;
  diagnosticsLogsSectionTitle: string;
  diagnosticsLogsRedactedNote: string;
  diagnosticsNoLogs: string;
  diagnosticsCopyReportCta: string;
  diagnosticsReportCopied: string;
  diagnosticsResetCacheCta: string;
  diagnosticsResetCacheConfirm: string;
  diagnosticsSafeModeCta: string;
  relayStateConnected: string;
  relayStateConnecting: string;
  relayStateReconnecting: string;
  relayStateDisconnected: string;
  diagnosticsExportRedactedRow: string;
  diagnosticsQuickExportRow: string;
  diagnosticsAnonymousTelemetryRow: string;
  diagnosticsAnonymousTelemetryFootnote: string;
  diagnosticsPreviewSheetTitle: string;
  diagnosticsPreviewRedactedBadge: string;
  diagnosticsSubmitCta: string;
  diagnosticsSubmittingCta: string;
  diagnosticsSubmitReceipt: (code: string) => string;
  diagnosticsSubmitReceiptCopied: (code: string) => string;
  diagnosticsSubmitFailed: string;
  diagnosticsCopyJsonCta: string;
  diagnosticsShareFileCta: string;

  // Phase U5 ACP-First Settings & Cross-Engine Memory
  settingsLocalAgentsSection: string;
  settingsDirectApiModelsSection: string;
  settingsLocalAgentConfigured: string;
  settingsLocalAgentUnavailable: string;
  settingsShareCrossEngineMemory: string;
  settingsShareCrossEngineMemorySub: string;
  settingsAllowPeerCollaboration: string;
  settingsAllowPeerCollaborationSub: string;
  aboutLegalSection: string;
  aboutPrivacyPolicy: string;
  aboutTermsOfService: string;
  storageCacheSectionTitle: string;
  storageCacheStatsSummary: (cachedCount: number, capCount: number, sizeLabel: string) => string;
  storageCacheClearButton: string;
  storageCacheClearedToast: (evictedCount: number, sizeLabel: string) => string;
  storageCacheFootnote: string;

  // v0.10.0 Managed ACP Agent Lifecycle
  localAgentsHostHeader: (hostName: string) => string;
  localAgentNotInstalledSub: string;
  localAgentNotInstalledExternalSub: string;
  localAgentExternalSub: (version: string | undefined, enabled: boolean) => string;
  localAgentManagedSub: (version: string | undefined, enabled: boolean) => string;
  localAgentUpdateTag: (latestVersion: string) => string;
  localAgentAuthNeededTag: string;
  localAgentInstallPill: string;
  localAgentExternalTag: string;
  localAgentOfflineBanner: string;
  localAgentMirrorOfficial: string;
  localAgentMirrorCn: string;
  localAgentInstallOnHostCta: (hostName: string) => string;
  localAgentExternalInstallNote: string;
  localAgentEnableInFugue: string;
  localAgentExternalHonestNote: string;
  localAgentUpdateToCta: (latestVersion: string) => string;
  localAgentCheckUpdatesCta: string;
  localAgentCheckingUpdates: string;
  localAgentUninstallAction: (name: string) => string;
  localAgentViewLogsToggle: (expanded: boolean) => string;
  localAgentCancelTask: string;
  localAgentPhaseLabel: (
    operation: 'install' | 'update' | 'uninstall',
    phase: string,
    percent?: number
  ) => string;
  localAgentUninstallTitle: (name: string) => string;
  localAgentUninstallBullets: (sizeLabel?: string) => string[];
  localAgentPurgeConfigLabel: string;
  localAgentConfirmUninstallCta: string;
  localAgentManagedTag: string;
  localAgentExistingTag: string;
}
