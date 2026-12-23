import type { MobileSettingsStrings } from '../types/settings';

export const EN_US_SETTINGS: MobileSettingsStrings = {
  // Distilled Settings Home (Top Account Card + 3 Groups / 5 Primary Rows)
  settingsAccountCardGuestTitle: 'Sign in to Fugue',
  settingsAccountCardGuestSub: 'Sync models, computers, and chats',
  settingsGroupWorkspace: 'Workspace',
  settingsRowModels: 'Models',
  settingsRowComputers: 'Computers',
  settingsGroupGeneral: 'General',
  settingsRowAppearanceLanguage: 'Appearance & Language',
  settingsRowVoiceNotifications: 'Voice & Notifications',
  settingsGroupMore: 'More',
  settingsRowAboutFugue: 'About Fugue',
  settingsRowDiagnosticLogs: 'Diagnostic Logs',
  accountLoginSubtitle: 'Sync your models, computers, and chats',
  syncPasswordTitle: 'Sync Password',
  syncPasswordNote: 'Visible only to you, used to unlock synced data',

  // Settings Navigator keys
  settingsGroupConnections: 'Workspace',
  settingsGroupExperience: 'General',
  settingsGroupAccountUpdates: 'More',
  settingsNavHosts: 'Computers',
  settingsNavHostsOnlineSummary: (n) => `${n} online`,
  settingsNavHostsNoneSummary: 'Not connected',
  settingsNavProviders: 'Models',
  settingsNavProvidersSummary: (n, synced) =>
    n > 0 ? (synced ? `${n} added · Synced` : `${n} added`) : 'None',
  settingsNavSkillsMemory: 'Skills & Memory',
  settingsManageSkillsMemory: 'Manage Skills & Memory',
  settingsNavSkillsSummary: (n) => `${n} enabled`,
  settingsNavAppearance: 'Appearance & Language',
  settingsNavLanguageVoice: 'Voice & Notifications',
  settingsNavNotifications: 'Voice & Notifications',
  settingsNavNotificationsOn: 'On',
  settingsNavNotificationsOff: 'Off',
  settingsNavAccountSync: 'Sign in to Fugue',
  settingsNavAccountRealtime: 'Sync active',
  settingsNavAccountLocal: 'Sync models, computers, and chats',
  settingsNavDevices: 'Signed-in Devices',
  settingsNavDevicesSummary: (n) => `${n} ${n === 1 ? 'device' : 'devices'}`,
  settingsNavDevicesGuest: 'Not signed in',
  settingsNavDiagnosticsAbout: 'About Fugue',
  settingsNewVersionDot: 'Update',

  // Settings Sub-Page: Models & Provider Detail
  providerSyncRealtimeNote: 'Changes sync automatically across your signed-in devices',
  providerStatusConfigured: (n) => `Added · ${n} ${n === 1 ? 'model' : 'models'}`,
  providerStatusUnconfigured: 'Not added',
  providerApiKeyLabel: 'API Key',
  providerBaseUrlLabel: 'Base URL',
  providerFetchModelsCta: 'Fetch Models',
  providerFetchingModels: 'Fetching…',
  providerTestConnectionCta: 'Test Connection',
  providerTestingConnection: 'Testing…',
  providerConnectionVerified: (n) =>
    n !== undefined ? `Connected · ${n} models` : 'Connected',
  providerModelsSection: 'Available Models',
  providerDefaultEffortLabel: 'Default Thinking Effort',
  providerDangerClearKey: 'Remove Key',
  providerPasteKey: 'Paste',

  // Settings Sub-Page: Appearance & Language
  appearanceBrightnessSection: 'Theme Mode',
  appearanceStudioTintsSection: 'Color Palette',
  themeTintGraphite: 'Graphite',
  themeTintMist: 'Mist',
  themeTintPaper: 'Paper',
  themeTintOled: 'OLED',
  appearanceFontScaleSection: 'Text Size',
  fontScaleNormal: 'Default',
  fontScaleLarge: 'Larger',
  compactMessageSpacingLabel: 'Compact Message Spacing',

  // Settings Sub-Page: Skills & Memory
  skillsSegmentTitle: 'Skills',
  memorySegmentTitle: 'Global Memory',
  skillsSearchPlaceholder: 'Search skills…',
  skillsEmptyState: 'No matching skills',

  // Settings Sub-Page: Voice & Notifications
  languageSectionTitle: 'Language',
  voiceDictationSectionTitle: 'Voice Input & Haptics',
  voiceWhisperNote: 'With an OpenAI-compatible key added, hold the mic button and release to dictate.',

  // Settings Sub-Page: Logged-In Devices
  devicesSearchPlaceholder: 'Search devices…',
  devicesCurrentSection: 'This Device',
  devicesCurrentBadge: 'This device',
  devicesOtherSection: (n) => `Other Devices (${n})`,
  devicesHostNodeBadge: 'Computer',
  devicesOnlineActiveNow: 'Online',
  devicesLastActiveAt: (rel) => `Active ${rel}`,
  devicesSwipeRevoke: 'Remove',
  devicesRevokeButton: 'Remove Device',
  devicesRevokeConfirmTitle: 'Remove This Device?',
  devicesRevokeConfirmMessage: (name) =>
    `"${name}" will be signed out and disconnected from sync.`,
  platformMacos: 'macOS',
  platformWindows: 'Windows',
  platformLinux: 'Linux',
  platformIos: 'iOS',
  platformAndroid: 'Android',
  platformHarmonyMobile: 'HarmonyOS Mobile',
  platformHarmonyDesktop: 'HarmonyOS PC',
  platformWeb: 'Web',

  // Settings Sub-Page: About Fugue, Updates & Diagnostic Logs
  aboutVersionSubtitle: (ver, build) => `Fugue Go v${ver} (${build})`,
  updateCheckRowTitle: 'Check for Updates',
  updateCheckingStatus: 'Checking for updates…',
  updateLatestStatus: 'Up to date',
  updateAvailableTitle: (ver) => `Update ${ver}`,
  updateApkSizeLabel: (mb) => `${mb}`,
  updateDownloadAndInstallCta: 'Download & Install',
  updateDownloadingProgress: (pct) => `Downloading ${pct}%`,
  updateIosTestFlightCta: 'Update on App Store / TestFlight',
  updateInstallFailedFallback: 'Opening download in browser…',
  diagnosticsLogsSectionTitle: 'Diagnostic Logs',
  diagnosticsLogsRedactedNote: 'API keys and tokens are automatically hidden.',
  diagnosticsNoLogs: 'No log entries yet.',
  diagnosticsCopyReportCta: 'Copy Diagnostic Logs',
  diagnosticsReportCopied: 'Copied',
  diagnosticsResetCacheCta: 'Clear Local Cache',
  diagnosticsResetCacheConfirm: 'Clear local chat cache while keeping saved API keys?',
  diagnosticsSafeModeCta: 'Reset to Defaults',
  relayStateConnected: 'Connected',
  relayStateConnecting: 'Connecting…',
  relayStateReconnecting: 'Reconnecting…',
  relayStateDisconnected: 'Disconnected',
  diagnosticsExportRedactedRow: 'Export Redacted Diagnostics',
  diagnosticsQuickExportRow: 'Export Redacted Bundle',
  diagnosticsAnonymousTelemetryRow: 'Anonymous Usage & Crash Diagnostics',
  diagnosticsAnonymousTelemetryFootnote:
    'Logs anonymous feature counts, timings, and redacted error fingerprints only; never collects chats, code, paths, or keys',
  diagnosticsPreviewSheetTitle: 'Redacted Diagnostics',
  diagnosticsPreviewRedactedBadge: 'Redacted',
  diagnosticsSubmitCta: 'Submit to Diagnostics',
  diagnosticsSubmittingCta: 'Submitting…',
  diagnosticsSubmitReceipt: (code) => `Ref ${code} · Tap to copy`,
  diagnosticsSubmitReceiptCopied: (code) => `Copied ${code}`,
  diagnosticsSubmitFailed: 'Submission failed. Retry or copy/share instead.',
  diagnosticsCopyJsonCta: 'Copy JSON',
  diagnosticsShareFileCta: 'Share File',

  // Phase U5 ACP-First Settings & Cross-Engine Memory
  settingsLocalAgentsSection: 'Computer Local Agents (No API Key)',
  settingsDirectApiModelsSection: 'Direct API Models',
  settingsLocalAgentConfigured: 'Ready',
  settingsLocalAgentUnavailable: 'Computer offline',
  settingsShareCrossEngineMemory: 'Share conversation memory across engines',
  settingsShareCrossEngineMemorySub: 'Carry key decisions and recent turns across engines and Pocket Direct',
  settingsAllowPeerCollaboration: 'Allow peer agents to collaborate',
  settingsAllowPeerCollaborationSub:
    'Let collaborative engines delegate tasks and exchange results with other agents',
  aboutLegalSection: 'Legal & Privacy',
  aboutPrivacyPolicy: 'Privacy Policy',
  aboutTermsOfService: 'Terms of Service',
  storageCacheSectionTitle: 'Storage & Cache',
  storageCacheStatsSummary: (cached, cap, sizeLabel) => `${cached} / ${cap} chats cached · ${sizeLabel}`,
  storageCacheClearButton: 'Clear Cache (keeps chats & memory)',
  storageCacheClearedToast: (count, sizeLabel) =>
    count > 0 ? `Cleared ${count} cached threads (${sizeLabel})` : 'Cache is already clean',
  storageCacheFootnote:
    'Keeps up to 50 recent conversation transcripts on device. Clearing cache removes older offline transcripts only and keeps all chats, keys, and memory intact.',

  localAgentsHostHeader: (hostName) => `Computer Local Agents · ${hostName}`,
  localAgentNotInstalledSub: 'Not installed · Tap to install',
  localAgentNotInstalledExternalSub: 'Not installed · External setup',
  localAgentExternalSub: (version, enabled) =>
    `${version ? `v${version} · ` : ''}Existing · ${enabled ? 'Enabled' : 'Off'}`,
  localAgentManagedSub: (version, enabled) =>
    `${version ? `v${version} · ` : ''}Managed · ${enabled ? 'Ready' : 'Off'}`,
  localAgentUpdateTag: (latestVersion) => `Update v${latestVersion}`,
  localAgentAuthNeededTag: 'Sign in needed',
  localAgentInstallPill: 'Install',
  localAgentExternalTag: 'External',
  localAgentOfflineBanner: 'Computer is offline. Connect to install or manage.',
  localAgentMirrorOfficial: 'Official',
  localAgentMirrorCn: 'China Mirror',
  localAgentInstallOnHostCta: (hostName) => `One-Click Install on ${hostName}`,
  localAgentExternalInstallNote:
    'This agent requires installation on your computer. Fugue detects it automatically once installed.',
  localAgentEnableInFugue: 'Enable in Fugue',
  localAgentExternalHonestNote:
    'Already installed on this computer. Fugue invokes it on demand and will never modify or remove your existing installation.',
  localAgentUpdateToCta: (latestVersion) => `Update to v${latestVersion}`,
  localAgentCheckUpdatesCta: 'Check for Updates',
  localAgentCheckingUpdates: 'Checking…',
  localAgentUninstallAction: (name) => `Uninstall ${name}`,
  localAgentViewLogsToggle: (expanded) => (expanded ? 'Hide Details' : 'View Details'),
  localAgentCancelTask: 'Cancel',
  localAgentPhaseLabel: (operation, phase, percent) => {
    const pct = typeof percent === 'number' ? ` ${Math.round(percent)}%` : '';
    if (phase === 'bootstrapping_runtime') return 'Preparing runtime…';
    if (phase === 'downloading') return `Downloading${pct}…`;
    if (phase === 'installing') return `Installing${pct}…`;
    if (phase === 'verifying') return 'Verifying…';
    if (phase === 'stopping') return 'Stopping…';
    if (phase === 'cleaning') return 'Cleaning up…';
    if (operation === 'update') return `Updating${pct}…`;
    if (operation === 'uninstall') return 'Uninstalling…';
    return `Installing${pct}…`;
  },
  localAgentUninstallTitle: (name) => `Uninstall ${name}`,
  localAgentUninstallBullets: (sizeLabel) => [
    'Removes the Fugue-managed agent runtime cleanly',
    sizeLabel
      ? `Frees about ${sizeLabel} on your computer`
      : 'Reclaims local disk space on your computer',
    'Keeps all conversations, memory, and settings intact'
  ],
  localAgentPurgeConfigLabel: 'Also remove official login state and local config folders',
  localAgentConfirmUninstallCta: 'Confirm Uninstall',
  localAgentManagedTag: 'Managed',
  localAgentExistingTag: 'Existing'
};
