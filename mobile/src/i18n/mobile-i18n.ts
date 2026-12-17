export type ResolvedMobileLocale = 'zh-CN' | 'en';

export type MobileErrorCodeKey =
  | 'ERR_MISSING_API_KEY'
  | 'ERR_HOST_OFFLINE'
  | 'ERR_AUTH_FAILED'
  | 'ERR_RATE_LIMIT'
  | 'ERR_NETWORK'
  | 'ERR_E2EE_PASSPHRASE'
  | 'ERR_LAN_UNREACHABLE'
  | 'ERR_RPC_FAILED';

export interface LocalizedUiErrorCopy {
  title: string;
  detail: string;
  primaryAction: string;
  secondaryAction?: string;
}

export interface MobileStrings {
  // Core keys (all rewritten in plain everyday human language)
  pocketDirect: string;
  pocketDirectSub: string;
  hostOnline: string;
  hostOffline: string;
  runningTasks: (count: number) => string;
  nodeSheetTitle: string;
  nodeSheetPocketDesc: string;
  nodeSheetHostsSection: string;
  nodeSheetNoHosts: string;
  nodeSheetConnectHint: string;
  newSession: string;
  newRemoteAgent: string;
  composerPlaceholderPocket: string;
  composerPlaceholderHost: (hostName: string, agentName?: string) => string;
  composerSteerPlaceholder: string;
  holdToTalk: string;
  releaseToInsert: string;
  slideLeftToCancel: string;
  attachCamera: string;
  attachPhotos: string;
  attachFile: string;
  slashPlan: string;
  slashSwarm: string;
  slashCompact: string;
  effortLabel: string;
  approvalRequired: string;
  approveOnce: string;
  approveSession: string;
  reject: string;
  rejectReasonPlaceholder: string;
  choiceRequired: string;
  submitSelection: string;
  customAnswerHint: string;
  thinkingSummary: (expanded: boolean, durationSec?: string) => string;
  toolStepsSummary: (count: number, expanded: boolean, failedCount?: number) => string;
  previewArtifact: (title: string) => string;
  planProgress: (done: number, total: number) => string;
  swarmSheetTabSwarm: string;
  swarmSheetTabDiff: string;
  stopAllSwarm: string;
  noActiveSwarm: string;
  noDiffsYet: string;
  artifactPreviewTab: string;
  artifactSourceTab: string;
  copyCode: string;
  copied: string;
  drawerSessions: string;
  drawerProjects: string;
  drawerAccountGuest: string;
  drawerAccountGuestSub: string;
  drawerE2eeActive: string;
  drawerE2eeLocked: string;
  settingsTitle: string;
  accountTitle: string;
  accountZeroWallNote: string;
  signInWithApple: string;
  continueWithGitHub: string;
  continueWithGoogle: string;
  emailLoginTitle: string;
  emailPlaceholder: string;
  sendCode: string;
  codeOrPasswordPlaceholder: string;
  signInButton: string;
  advancedServerToggle: string;
  serverUrlLabel: string;
  scanDesktopQr: string;
  pasteQrLinkPlaceholder: string;
  connectQrButton: string;
  e2eeSectionTitle: string;
  e2eeZeroKnowledgeDesc: string;
  e2eePassphrasePlaceholder: string;
  unlockAndSync: string;
  syncNow: string;
  keyFingerprintLabel: string;
  signOut: string;
  directKeysSection: string;
  apiKeyPlaceholder: string;
  saveKey: string;
  clearKey: string;
  skillsAndMemorySection: string;
  globalMemoryLabel: string;
  globalMemoryPlaceholder: string;
  saveMemory: string;
  appearanceSection: string;
  themeSystem: string;
  themeDark: string;
  themeLight: string;
  langSystem: string;
  langZh: string;
  langEn: string;
  hapticsLabel: string;
  pushApprovalsLabel: string;
  pushCompletedLabel: string;
  pushSwarmLabel: string;
  emptyPocketTitle: string;
  emptyPocketSub: string;
  emptyHostTitle: (hostName: string) => string;
  emptyHostSub: string;
  quickKeyBannerTitle: string;
  quickKeyConfigureCta: string;
  reconnectingRelay: string;
  close: string;
  back: string;
  cancel: string;
  confirm: string;
  retry: string;

  // General Chat & Multi-Device Sync
  generalChat: string;
  generalChatStatusSynced: string;
  generalChatStatusLocal: string;
  generalChatSyncedCountDesc: (deviceCount: number) => string;
  generalChatSyncedCountShort: (deviceCount: number) => string;
  generalChatGuestDesc: string;
  remoteDeviceGenerating: string;
  switchToGeneralChat: string;
  offlineHostBanner: (hostName: string) => string;

  // Onboarding & Quick Model Setup
  onboardingBrandTitle: string;
  onboardingTagline: string;
  onboardingConnectHostTitle: string;
  onboardingConnectHostDesc: string;
  onboardingDirectModelTitle: string;
  onboardingDirectModelDesc: string;
  onboardingCloudLoginCta: string;
  onboardingSkipBrowseCta: string;
  onboardingReadonlyComposerHint: string;
  quickProviderSheetTitle: string;
  quickProviderCustomVendor: string;
  quickProviderBaseUrlLabel: string;
  quickProviderBaseUrlPlaceholder: string;
  quickProviderVerifyAndStart: string;
  quickProviderVerifying: string;

  // Empty Canvas Greeting & Quick Actions
  emptyChatGreeting: string;
  emptyQuickConnectComputer: string;
  emptyQuickAddModel: string;
  emptyQuickSignInSync: string;
  readyContextHost: (hostName: string, engineLabel: string) => string;
  readyContextGeneral: (modelLabel: string) => string;
  starterPromptsGeneral: readonly [string, string, string];
  starterPromptsHost: readonly [string, string, string];

  // TopBar & Short Reasoning Effort Labels
  topBarStatusGenerating: string;
  topBarStatusAwaitingApproval: string;
  topBarStatusReconnecting: string;
  topBarStatusOffline: string;
  effortShortLow: string;
  effortShortMedium: string;
  effortShortHigh: string;
  effortShortMax: string;

  // Single-Row Composer States
  composerIdleGeneral: string;
  composerIdleHost: (hostName: string) => string;
  composerRunningSteerOrQueue: string;
  composerChoiceCustomPlaceholder: string;
  voiceTapHint: string;
  voiceReleaseAndCancelHint: string;
  voiceReleaseToCancel: string;

  // LiveActivityStrip & Human Tool Verbs
  liveThinking: string;
  thinkingLiveHeader: (durationText: string) => string;
  thinkingCollapsedLabel: (durationText?: string) => string;
  toolVerbReadFile: string;
  toolVerbEditCode: string;
  toolVerbRunTerminal: string;
  toolVerbSearchFiles: string;
  toolVerbBrowseWeb: string;
  toolVerbQueryKnowledge: string;
  toolVerbSwarmDispatch: string;
  toolVerbGeneric: string;
  toolRunningAction: (verb: string, target?: string) => string;
  toolCompletedStepsMicro: (doneCount: number) => string;
  toolCollapsedDone: (totalCount: number) => string;
  toolCollapsedWithErrors: (totalCount: number, failedCount: number) => string;
  toolDetailSheetTitle: string;
  toolDetailInputLabel: string;
  toolDetailOutputLabel: string;
  liveSwarmWorking: (activeCount: number, totalCount: number) => string;
  liveSwarmBoardCta: string;

  // QueuedPromptStrip
  queueBadgeSingle: string;
  queueBadgeMultiple: (index: number, total: number) => string;
  queueSendNow: string;
  queueConvertToSteer: string;
  queueRetract: string;

  // Docked Approval & Choice Tray
  approvalTrayTitle: string;
  approveOnceShort: string;
  approveSessionShort: string;
  rejectShort: string;
  confirmMultiSelection: (count: number) => string;

  // Connect Computer Sheet (2 primary tabs: Scan QR / Local Network)
  connectHostSheetTitle: string;
  connectTabQr: string;
  connectTabLan: string;
  connectTabCloud: string;
  connectQrEnableCameraCta: string;
  connectQrGuide: string;
  connectQrPasteToggle: string;
  connectQrPastePlaceholder: string;
  connectQrOpenCameraSettings: string;
  connectQrFlashlight: string;
  connectLanAddressLabel: string;
  connectLanAddressPlaceholder: string;
  connectLanTokenLabel: string;
  connectLanTokenPlaceholder: string;
  connectLanNameLabel: string;
  connectLanNamePlaceholder: string;
  connectLanTestAndConnect: string;
  connectLanTesting: string;
  connectLanConnectedLatency: (latencyMs: number) => string;
  connectLanHistorySection: string;
  connectCloudRelayDesc: string;
  connectCloudPrivateServerToggle: string;

  // Switch Computer Sheet & Left Drawer
  switchHostSheetTitle: string;
  switchHostFilterPlaceholder: string;
  switchHostComputersSection: string;
  switchHostEmptyTitle: string;
  switchHostEmptyConnectCta: string;
  switchHostTransportLan: (latencyMs?: number) => string;
  switchHostTransportCloud: string;
  switchHostProjectRow: (projectName: string) => string;
  switchHostOfflineCollapsed: (offlineCount: number) => string;
  switchHostAddComputerCta: string;
  drawerSearchPlaceholder: string;
  drawerHostsSection: string;
  drawerAddShort: string;
  drawerConnectShort: string;
  drawerRecentChatsSection: string;
  drawerGeneralSection: string;
  drawerSyncedBadge: string;
  drawerGroupToday: string;
  drawerGroupYesterday: string;
  drawerGroupRecent7Days: string;
  drawerGroupOlder: string;
  drawerRenameTitle: string;
  drawerRenamePlaceholder: string;
  drawerDeleteAction: string;
  drawerFooterAccountDevices: (deviceCount: number) => string;

  // Model & Engine Sheet
  modelEngineTitleDirect: string;
  modelEngineTitleHost: string;
  modelEngineConfigureMoreProviders: string;
  modelCapabilityVision: string;
  modelCapabilityReasoning: string;
  acpContinueCurrentChat: string;
  acpStartNewChat: string;

  // Deliverable Cards, Code Blocks & Turn Footer
  codeBlockLines: (lineCount: number) => string;
  codeBlockExpand: string;
  diffCardTitle: (fileCount: number) => string;
  diffCardMoreFiles: (moreCount: number) => string;
  diffViewerCopyPatch: string;
  artifactCardTitle: (fileCount: number) => string;
  artifactLivePreviewLabel: string;
  artifactDiagramLabel: string;
  swarmCardTitle: (agentCount: number) => string;
  swarmCardCompletedCount: (doneCount: number, totalCount: number) => string;
  swarmWorkerWorkingLabel: string;
  swarmHiveTabMembers: string;
  swarmHiveTabBoard: string;
  turnCopy: string;
  turnCopied: string;
  turnShare: string;
  turnSharePlainText: string;
  turnCopyMarkdown: string;
  turnExportImageCard: string;
  turnRegenerate: string;

  // Localized Inline Error Recovery
  errorMissingApiKeyTitle: (vendorName?: string) => string;
  errorMissingApiKeyDetail: string;
  errorMissingApiKeyPrimary: string;
  errorMissingApiKeySecondary: string;
  errorHostOfflineTitle: (hostName?: string) => string;
  errorHostOfflineDetail: string;
  errorHostOfflinePrimary: string;
  errorHostOfflineSecondary: string;
  errorAuthFailedTitle: string;
  errorAuthFailedDetail: string;
  errorAuthFailedPrimary: string;
  errorRateLimitTitle: string;
  errorRateLimitDetail: string;
  errorRateLimitPrimary: string;
  errorRateLimitSecondary: string;
  errorNetworkTitle: string;
  errorNetworkDetail: string;
  errorNetworkPrimary: string;
  errorE2eePassphraseTitle: string;
  errorE2eePassphraseDetail: string;
  errorE2eePassphrasePrimary: string;
  errorLanUnreachableTitle: (hostAddr?: string) => string;
  errorLanUnreachableDetail: string;
  errorLanUnreachablePrimary: string;
  errorLanUnreachableSecondary: string;
  errorRpcFailedTitle: string;
  errorRpcFailedDetail: string;
  errorRpcFailedPrimary: string;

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

  // v0.8.2 Native 2-Step OTP Login & Unified Cloud Pairing
  authDividerOr: string;
  authEmailInputPlaceholder: string;
  authContinueCta: string;
  authOtpTitle: string;
  authOtpSentSubtitle: (email: string) => string;
  authOtpDevHintPill: (code: string) => string;
  authOtpVerifying: string;
  authOtpResendCountdown: (sec: number) => string;
  authOtpResendCta: string;
  authOtpChangeEmailCta: string;
  connectSignInWithAccountCta: string;
  connectSignedInAutoSyncHint: string;
  connectSyncedComputersSection: string;

  // v0.8.3 Warm Studio Redesign Copy
  authPlatformStrip: string;
  authPrivacyFooter: string;
  authSignedInBadge: string;
  authSyncLockedBadge: string;
  authUnlockSetupCta: string;
  authUnlockSectionAction: string;
  stageWarmHeadline: string;
  stageOnlinePcSubtitle: (hostName: string) => string;
  stagePcApprovalBadge: (count: number) => string;
  stageQuickSignInFourWay: string;
  composerModelSwitchHint: string;
  providerStatusReady: string;
  providerStatusIdle: string;

  // v0.8.4 Hands-Free Voice-to-Text Dictation
  voiceStartDictation: string;
  voiceListeningLive: string;
  voiceRecordingCloud: string;
  voiceTranscribing: string;
  voiceDoneDictation: string;
  voiceCancelDictation: string;
  voicePermissionNeeded: string;
  voiceOpenSettingsCta: string;
  voiceNeedsProviderHint: string;
  voiceAddModelCta: string;
  voiceTranscribeFailed: string;
}

const ZH_CN: MobileStrings = {
  pocketDirect: '通用对话',
  pocketDirectSub: '添加模型即可对话，登录后自动同步',
  hostOnline: '在线',
  hostOffline: '已离线',
  runningTasks: (n) => `${n} 个运行中`,
  nodeSheetTitle: '切换对话方式',
  nodeSheetPocketDesc: '在手机上直接对话，登录后自动同步到其他设备。',
  nodeSheetHostsSection: '电脑',
  nodeSheetNoHosts: '还没有连接电脑。扫码或登录同一账号即可自动同步电脑上的项目。',
  nodeSheetConnectHint: '连接电脑 →',
  newSession: '新对话',
  newRemoteAgent: '新建对话',
  composerPlaceholderPocket: '发消息…',
  composerPlaceholderHost: (host, agent) =>
    agent ? `发消息给 ${host} · ${agent}…` : `发消息给 ${host}…`,
  composerSteerPlaceholder: '生成中 · 可直接插话或排队',
  holdToTalk: '按住说话',
  releaseToInsert: '松开转文字',
  slideLeftToCancel: '左滑取消',
  attachCamera: '拍照',
  attachPhotos: '相册图片',
  attachFile: '代码 / 文档',
  slashPlan: '/plan 分步规划',
  slashSwarm: '/swarm 多智能体协作',
  slashCompact: '/compact 压缩上下文',
  effortLabel: '思考强度',
  approvalRequired: '待确认操作',
  approveOnce: '允许一次',
  approveSession: '本会话允许',
  reject: '拒绝',
  rejectReasonPlaceholder: '可选：补充拒绝原因或替代说明…',
  choiceRequired: '需要你的选择',
  submitSelection: '确认选择',
  customAnswerHint: '也可直接在下方输入框打字回答',
  thinkingSummary: (expanded, sec) =>
    expanded ? '收起思考过程' : sec ? `已思考 ${sec}` : '已思考',
  toolStepsSummary: (count, expanded, failed = 0) =>
    expanded
      ? `收起 ${count} 次工具调用`
      : failed > 0
        ? `${count} 次工具调用（${failed} 项异常）`
        : `已完成 · ${count} 次工具调用`,
  previewArtifact: (title) => `${title} · 预览`,
  planProgress: (done, total) => `执行计划 ${done}/${total}`,
  swarmSheetTabSwarm: '成员与进度',
  swarmSheetTabDiff: '代码改动',
  stopAllSwarm: '全部停止',
  noActiveSwarm: '当前对话暂未启动多智能体协作。',
  noDiffsYet: '当前对话暂无文件改动。',
  artifactPreviewTab: '预览',
  artifactSourceTab: '源码',
  copyCode: '复制',
  copied: '已复制',
  drawerSessions: '近期对话',
  drawerProjects: '电脑',
  drawerAccountGuest: '登录同步',
  drawerAccountGuestSub: '同步模型与对话',
  drawerE2eeActive: '已开启同步',
  drawerE2eeLocked: '输入同步密码以同步数据',
  settingsTitle: '设置',
  accountTitle: '登录 Fugue',
  accountZeroWallNote: '同步你的模型、电脑与对话',
  signInWithApple: '通过 Apple 继续',
  continueWithGitHub: '通过 GitHub 继续',
  continueWithGoogle: '通过 Google 继续',
  emailLoginTitle: '邮箱登录',
  emailPlaceholder: 'name@example.com',
  sendCode: '获取验证码',
  codeOrPasswordPlaceholder: '6 位验证码',
  signInButton: '登录',
  advancedServerToggle: '服务器设置',
  serverUrlLabel: '服务器地址',
  scanDesktopQr: '扫码连接电脑',
  pasteQrLinkPlaceholder: '粘贴配对链接',
  connectQrButton: '连接',
  e2eeSectionTitle: '同步密码',
  e2eeZeroKnowledgeDesc: '仅你本人可见，用于解锁同步数据',
  e2eePassphrasePlaceholder: '输入同步密码（至少 4 位）',
  unlockAndSync: '开启同步',
  syncNow: '立即同步',
  keyFingerprintLabel: '安全校验码',
  signOut: '退出登录',
  directKeysSection: '模型',
  apiKeyPlaceholder: '粘贴 API Key',
  saveKey: '保存',
  clearKey: '清除',
  skillsAndMemorySection: '技能与记忆',
  globalMemoryLabel: 'MEMORY.md 全局记忆',
  globalMemoryPlaceholder: '记录长期生效的偏好、代码风格或常用习惯…',
  saveMemory: '保存记忆',
  appearanceSection: '外观与语言',
  themeSystem: '跟随系统',
  themeDark: '深色',
  themeLight: '浅色',
  langSystem: '跟随系统',
  langZh: '简体中文',
  langEn: 'English',
  hapticsLabel: '触感反馈',
  pushApprovalsLabel: '操作确认提醒',
  pushCompletedLabel: '完成提醒',
  pushSwarmLabel: '异常提醒',
  emptyPocketTitle: '有什么可以帮你？',
  emptyPocketSub: '直接开始对话，或连接电脑协同工作',
  emptyHostTitle: (host) => `已连接 ${host}`,
  emptyHostSub: '有什么可以帮你？',
  quickKeyBannerTitle: '添加模型或连接电脑即可开始对话',
  quickKeyConfigureCta: '添加模型 →',
  reconnectingRelay: '连接中断，正在重连电脑…',
  close: '关闭',
  back: '返回',
  cancel: '取消',
  confirm: '确认',
  retry: '重试',

  // General Chat & Multi-Device Sync
  generalChat: '通用对话',
  generalChatStatusSynced: '已同步',
  generalChatStatusLocal: '本机',
  generalChatSyncedCountDesc: (n) =>
    n > 1 ? `已在 ${n} 台设备间实时同步` : '已开启多设备同步',
  generalChatSyncedCountShort: (n) =>
    n > 1 ? `${n} 台设备同步` : '已同步',
  generalChatGuestDesc: '添加模型即可对话，登录后自动同步',
  remoteDeviceGenerating: '正在其他设备生成回复…',
  switchToGeneralChat: '切到通用对话',
  offlineHostBanner: (host) => `${host} 离线 · 正在重连…`,

  // Onboarding & Quick Model Setup
  onboardingBrandTitle: 'Fugue Go',
  onboardingTagline: '在手机上对话，或随时连接你的电脑',
  onboardingConnectHostTitle: '连接电脑',
  onboardingConnectHostDesc: '扫码或登录同一账号，继续电脑上的项目与对话',
  onboardingDirectModelTitle: '添加模型',
  onboardingDirectModelDesc: '填入 API Key，直接开始日常对话',
  onboardingCloudLoginCta: '登录同步',
  onboardingSkipBrowseCta: '先看看',
  onboardingReadonlyComposerHint: '添加模型或连接电脑后开始对话 →',
  quickProviderSheetTitle: '添加模型',
  quickProviderCustomVendor: '自定义',
  quickProviderBaseUrlLabel: '接口地址 (Base URL)',
  quickProviderBaseUrlPlaceholder: 'https://api.example.com/v1',
  quickProviderVerifyAndStart: '保存并开始',
  quickProviderVerifying: '正在验证…',

  // Empty Canvas Greeting & Quick Actions
  emptyChatGreeting: '有什么可以帮你？',
  emptyQuickConnectComputer: '连接电脑',
  emptyQuickAddModel: '添加模型',
  emptyQuickSignInSync: '登录同步',
  readyContextHost: (host, engine) => `${host} · ${engine}`,
  readyContextGeneral: (model) => model,
  starterPromptsGeneral: [
    '帮我梳理一个想法并列出关键步骤',
    '写一段简洁清晰的技术方案总结',
    '起草一份结构清楚的工作计划'
  ],
  starterPromptsHost: [
    '查看当前项目的未提交改动并总结',
    '运行单元测试并排查潜在问题',
    '梳理当前代码目录与核心模块'
  ],

  // TopBar & Short Effort Labels
  topBarStatusGenerating: '生成中',
  topBarStatusAwaitingApproval: '待确认',
  topBarStatusReconnecting: '重连中…',
  topBarStatusOffline: '已离线',
  effortShortLow: '低',
  effortShortMedium: '中',
  effortShortHigh: '高',
  effortShortMax: '极深',

  // Single-Row Composer States
  composerIdleGeneral: '发消息…',
  composerIdleHost: (host) => `发消息给 ${host}…`,
  composerRunningSteerOrQueue: '生成中 · 可直接插话或排队',
  composerChoiceCustomPlaceholder: '或直接输入你的回答…',
  voiceTapHint: '按住麦克风说话',
  voiceReleaseAndCancelHint: '松开转文字 · 左滑取消',
  voiceReleaseToCancel: '松手取消',

  // LiveActivityStrip & Human Tool Verbs
  liveThinking: '正在思考…',
  thinkingLiveHeader: (sec) => `正在思考 · ${sec}`,
  thinkingCollapsedLabel: (sec) => (sec ? `已思考 ${sec}` : '已思考'),
  toolVerbReadFile: '读取文件',
  toolVerbEditCode: '编辑代码',
  toolVerbRunTerminal: '运行命令',
  toolVerbSearchFiles: '搜索文件',
  toolVerbBrowseWeb: '浏览网页',
  toolVerbQueryKnowledge: '检索资料',
  toolVerbSwarmDispatch: '协作调度',
  toolVerbGeneric: '执行操作',
  toolRunningAction: (verb, target) => (target ? `正在${verb} ${target}…` : `正在${verb}…`),
  toolCompletedStepsMicro: (n) => `已完成 ${n} 步`,
  toolCollapsedDone: (n) => `已完成 · ${n} 次工具调用`,
  toolCollapsedWithErrors: (n, failed) => `${n} 次工具调用（${failed} 项异常）`,
  toolDetailSheetTitle: '调用详情',
  toolDetailInputLabel: '输入参数',
  toolDetailOutputLabel: '输出结果',
  liveSwarmWorking: (active, total) => `协作 ${active}/${total} 进行中`,
  liveSwarmBoardCta: '详情',

  // QueuedPromptStrip
  queueBadgeSingle: '排队中',
  queueBadgeMultiple: (idx, total) => `排队 ${idx}/${total}`,
  queueSendNow: '立即发送',
  queueConvertToSteer: '改为插话',
  queueRetract: '撤回',

  // Docked Approval & Choice Tray
  approvalTrayTitle: '待确认操作',
  approveOnceShort: '允许一次',
  approveSessionShort: '本会话允许',
  rejectShort: '拒绝',
  confirmMultiSelection: (n) => `确认选择 (${n})`,

  // Connect Computer Sheet
  connectHostSheetTitle: '连接电脑',
  connectTabQr: '扫码',
  connectTabLan: '直连',
  connectTabCloud: '登录同步',
  connectQrEnableCameraCta: '开启相机扫码',
  connectQrGuide: '打开电脑 Fugue，扫描连接二维码',
  connectQrPasteToggle: '粘贴链接',
  connectQrPastePlaceholder: '粘贴配对链接',
  connectQrOpenCameraSettings: '前往系统设置',
  connectQrFlashlight: '手电筒',
  connectLanAddressLabel: '电脑地址',
  connectLanAddressPlaceholder: '10.0.0.24:54321 或 host.local:54321',
  connectLanTokenLabel: '访问口令',
  connectLanTokenPlaceholder: '粘贴电脑端访问口令',
  connectLanNameLabel: '备注名称（可选）',
  connectLanNamePlaceholder: '默认使用电脑名称',
  connectLanTestAndConnect: '连接',
  connectLanTesting: '正在连接…',
  connectLanConnectedLatency: (ms) => `已连接 · ${ms}ms`,
  connectLanHistorySection: '最近连接',
  connectCloudRelayDesc: '登录账号后，出门在外也能连接电脑并同步对话。',
  connectCloudPrivateServerToggle: '服务器设置',

  // Switch Computer Sheet & Left Drawer
  switchHostSheetTitle: '切换对话方式',
  switchHostFilterPlaceholder: '搜索电脑或项目…',
  switchHostComputersSection: '电脑',
  switchHostEmptyTitle: '还没有连接电脑',
  switchHostEmptyConnectCta: '连接电脑',
  switchHostTransportLan: (ms) => (ms !== undefined ? `直连 ${ms}ms` : '直连'),
  switchHostTransportCloud: '远程连接',
  switchHostProjectRow: (proj) => `项目：${proj}`,
  switchHostOfflineCollapsed: (n) => `离线电脑 (${n})`,
  switchHostAddComputerCta: '+ 连接电脑',
  drawerSearchPlaceholder: '搜索',
  drawerHostsSection: '电脑',
  drawerAddShort: '+ 添加',
  drawerConnectShort: '连接电脑',
  drawerRecentChatsSection: '近期对话',
  drawerGeneralSection: '近期对话',
  drawerSyncedBadge: '已同步',
  drawerGroupToday: '今天',
  drawerGroupYesterday: '昨天',
  drawerGroupRecent7Days: '近 7 天',
  drawerGroupOlder: '更早',
  drawerRenameTitle: '重命名对话',
  drawerRenamePlaceholder: '输入对话标题',
  drawerDeleteAction: '删除',
  drawerFooterAccountDevices: (n) => (n > 0 ? `${n} 台设备` : '已登录'),

  // Model & Engine Sheet
  modelEngineTitleDirect: '选择模型',
  modelEngineTitleHost: '选择引擎',
  modelEngineConfigureMoreProviders: '+ 添加其他模型',
  modelCapabilityVision: '视觉',
  modelCapabilityReasoning: '推理',
  acpContinueCurrentChat: '在当前对话继续',
  acpStartNewChat: '新建对话',

  // Deliverable Cards, Code Blocks & Turn Footer
  codeBlockLines: (n) => `${n} 行`,
  codeBlockExpand: '展开',
  diffCardTitle: (n) => `改动了 ${n} 个文件`,
  diffCardMoreFiles: (n) => `还有 ${n} 个文件…`,
  diffViewerCopyPatch: '复制改动',
  artifactCardTitle: (n) => `交付了 ${n} 个文件`,
  artifactLivePreviewLabel: '预览',
  artifactDiagramLabel: '图表',
  swarmCardTitle: (n) => `多智能体协作 · ${n} 个成员`,
  swarmCardCompletedCount: (done, total) => `${done}/${total} 已完成`,
  swarmWorkerWorkingLabel: '进行中',
  swarmHiveTabMembers: '成员与进度',
  swarmHiveTabBoard: '协作记录',
  turnCopy: '复制',
  turnCopied: '已复制',
  turnShare: '分享',
  turnSharePlainText: '复制纯文本',
  turnCopyMarkdown: '复制 Markdown',
  turnExportImageCard: '系统分享',
  turnRegenerate: '重新生成',

  // Localized Inline Error Recovery
  errorMissingApiKeyTitle: (vendor) =>
    `还没有设置 ${vendor?.trim() || '当前模型'} 的 API Key`,
  errorMissingApiKeyDetail: '填入密钥即可开始对话，也可以切换到已添加的模型。',
  errorMissingApiKeyPrimary: '添加密钥',
  errorMissingApiKeySecondary: '切换模型',
  errorHostOfflineTitle: (host) => `${host?.trim() || '这台电脑'} 当前不在线`,
  errorHostOfflineDetail: '请确认电脑已打开 Fugue，或先切回通用对话。',
  errorHostOfflinePrimary: '重新连接',
  errorHostOfflineSecondary: '切到通用对话',
  errorAuthFailedTitle: '密钥无效或登录已过期',
  errorAuthFailedDetail: '请检查 API Key 或重新登录账号。',
  errorAuthFailedPrimary: '前往检查',
  errorRateLimitTitle: '请求过于频繁或额度不足',
  errorRateLimitDetail: '请稍后再试，或切换到其他模型。',
  errorRateLimitPrimary: '重试',
  errorRateLimitSecondary: '切换模型',
  errorNetworkTitle: '网络连接中断',
  errorNetworkDetail: '请检查当前网络，你输入的内容已妥善保留。',
  errorNetworkPrimary: '重试',
  errorE2eePassphraseTitle: '同步密码不正确',
  errorE2eePassphraseDetail: '请输入与电脑端一致的同步密码。',
  errorE2eePassphrasePrimary: '重新输入',
  errorLanUnreachableTitle: (addr) =>
    addr ? `无法连接 ${addr}` : '无法连接该电脑',
  errorLanUnreachableDetail: '请确认电脑已在线并打开 Fugue。',
  errorLanUnreachablePrimary: '重试',
  errorLanUnreachableSecondary: '修改地址',
  errorRpcFailedTitle: '电脑未响应操作',
  errorRpcFailedDetail: '连接超时或中断，请重试。',
  errorRpcFailedPrimary: '重试',

  // Distilled Settings Home (Top Account Card + 3 Groups / 5 Primary Rows)
  settingsAccountCardGuestTitle: '登录 Fugue',
  settingsAccountCardGuestSub: '同步模型、电脑与对话',
  settingsGroupWorkspace: '工作区',
  settingsRowModels: '模型',
  settingsRowComputers: '电脑',
  settingsGroupGeneral: '通用',
  settingsRowAppearanceLanguage: '外观与语言',
  settingsRowVoiceNotifications: '语音与通知',
  settingsGroupMore: '其他',
  settingsRowAboutFugue: '关于 Fugue',
  settingsRowDiagnosticLogs: '诊断日志',
  accountLoginSubtitle: '同步你的模型、电脑与对话',
  syncPasswordTitle: '同步密码',
  syncPasswordNote: '仅你本人可见，用于解锁同步数据',

  // Settings Navigator keys (aligned to distilled UX)
  settingsGroupConnections: '工作区',
  settingsGroupExperience: '通用',
  settingsGroupAccountUpdates: '其他',
  settingsNavHosts: '电脑',
  settingsNavHostsOnlineSummary: (n) => `${n} 台在线`,
  settingsNavHostsNoneSummary: '未连接',
  settingsNavProviders: '模型',
  settingsNavProvidersSummary: (n, synced) =>
    n > 0
      ? synced
        ? `已添加 ${n} 个 · 已同步`
        : `已添加 ${n} 个`
      : '未添加',
  settingsNavSkillsMemory: '技能与记忆',
  settingsNavSkillsSummary: (n) => `${n} 个已启用`,
  settingsNavAppearance: '外观与语言',
  settingsNavLanguageVoice: '语音与通知',
  settingsNavNotifications: '语音与通知',
  settingsNavNotificationsOn: '已开启',
  settingsNavNotificationsOff: '已关闭',
  settingsNavAccountSync: '登录 Fugue',
  settingsNavAccountRealtime: '已开启同步',
  settingsNavAccountLocal: '同步模型、电脑与对话',
  settingsNavDevices: '已登录设备',
  settingsNavDevicesSummary: (n) => `${n} 台设备`,
  settingsNavDevicesGuest: '未登录',
  settingsNavDiagnosticsAbout: '关于 Fugue',
  settingsNewVersionDot: '有更新',

  // Settings Sub-Page: Models & Provider Detail
  providerSyncRealtimeNote: '修改会自动加密同步到你登录的所有设备',
  providerStatusConfigured: (n) => `已添加 · ${n} 个模型`,
  providerStatusUnconfigured: '未添加',
  providerApiKeyLabel: 'API Key',
  providerBaseUrlLabel: '接口地址 (Base URL)',
  providerFetchModelsCta: '获取模型列表',
  providerFetchingModels: '正在获取…',
  providerTestConnectionCta: '测试连接',
  providerTestingConnection: '正在测试…',
  providerConnectionVerified: (n) =>
    n !== undefined ? `连接正常 · 共 ${n} 个模型` : '连接正常',
  providerModelsSection: '可用模型',
  providerDefaultEffortLabel: '默认思考强度',
  providerDangerClearKey: '删除密钥',
  providerPasteKey: '粘贴',

  // Settings Sub-Page: Appearance & Language
  appearanceBrightnessSection: '明暗模式',
  appearanceStudioTintsSection: '主题配色',
  themeTintGraphite: '石墨',
  themeTintMist: '雾蓝',
  themeTintPaper: '暖纸',
  themeTintOled: '纯黑',
  appearanceFontScaleSection: '字体大小',
  fontScaleNormal: '标准',
  fontScaleLarge: '稍大',
  compactMessageSpacingLabel: '紧凑消息间距',

  // Settings Sub-Page: Skills & Memory
  skillsSegmentTitle: '技能',
  memorySegmentTitle: '全局记忆',
  skillsSearchPlaceholder: '搜索技能…',
  skillsEmptyState: '暂无匹配的技能',

  // Settings Sub-Page: Voice & Notifications
  languageSectionTitle: '语言',
  voiceDictationSectionTitle: '语音输入与触感',
  voiceWhisperNote: '添加 OpenAI 或兼容模型密钥后，按住麦克风松手即可语音转文字。',

  // Settings Sub-Page: Logged-In Devices
  devicesSearchPlaceholder: '搜索设备…',
  devicesCurrentSection: '当前设备',
  devicesCurrentBadge: '本机',
  devicesOtherSection: (n) => `其他设备 (${n})`,
  devicesHostNodeBadge: '电脑',
  devicesOnlineActiveNow: '在线',
  devicesLastActiveAt: (rel) => `上次活跃 ${rel}`,
  devicesSwipeRevoke: '移除',
  devicesRevokeButton: '移除此设备',
  devicesRevokeConfirmTitle: '移除这台设备？',
  devicesRevokeConfirmMessage: (name) =>
    `移除后，「${name}」将退出登录并停止同步。`,
  platformMacos: 'macOS',
  platformWindows: 'Windows',
  platformLinux: 'Linux',
  platformIos: 'iOS',
  platformAndroid: 'Android',
  platformHarmonyMobile: '鸿蒙手机',
  platformHarmonyDesktop: '鸿蒙电脑',
  platformWeb: '网页版',

  // Settings Sub-Page: About Fugue, Updates & Diagnostic Logs
  aboutVersionSubtitle: (ver, build) => `Fugue Go v${ver} (${build})`,
  updateCheckRowTitle: '检查更新',
  updateCheckingStatus: '正在检查更新…',
  updateLatestStatus: '已是最新版本',
  updateAvailableTitle: (ver) => `新版本 ${ver}`,
  updateApkSizeLabel: (mb) => `约 ${mb}`,
  updateDownloadAndInstallCta: '下载并安装',
  updateDownloadingProgress: (pct) => `下载中 ${pct}%`,
  updateIosTestFlightCta: '前往 App Store / TestFlight 更新',
  updateInstallFailedFallback: '正在打开浏览器下载…',
  diagnosticsLogsSectionTitle: '诊断日志',
  diagnosticsLogsRedactedNote: '密钥与登录令牌已自动隐藏。',
  diagnosticsNoLogs: '暂无日志记录。',
  diagnosticsCopyReportCta: '复制诊断日志',
  diagnosticsReportCopied: '已复制',
  diagnosticsResetCacheCta: '清理本地缓存',
  diagnosticsResetCacheConfirm: '清理本地对话缓存（已保存的 API Key 不受影响），确认继续？',
  diagnosticsSafeModeCta: '恢复默认状态',
  relayStateConnected: '已连接',
  relayStateConnecting: '连接中…',
  relayStateReconnecting: '重连中…',
  relayStateDisconnected: '未连接',

  // v0.8.2 Native 2-Step OTP Login & Unified Cloud Pairing
  authDividerOr: '或',
  authEmailInputPlaceholder: '邮箱地址',
  authContinueCta: '继续',
  authOtpTitle: '输入验证码',
  authOtpSentSubtitle: (email) => `已发送 6 位验证码至 ${email}`,
  authOtpDevHintPill: (code) => `测试验证码：${code} · 一键填入`,
  authOtpVerifying: '正在验证…',
  authOtpResendCountdown: (sec) => `${sec}s 后可重新发送`,
  authOtpResendCta: '重新发送验证码',
  authOtpChangeEmailCta: '更换邮箱',
  connectSignInWithAccountCta: '使用账号登录',
  connectSignedInAutoSyncHint: '在电脑端登录同一账号即可自动连接',
  connectSyncedComputersSection: '已同步的电脑',

  // v0.8.3 Warm Studio Redesign Copy
  authPlatformStrip: 'Mac · Win · iOS · Android',
  authPrivacyFooter: '端到端加密同步 · 仅需邮箱验证码即可登录',
  authSignedInBadge: '云端已同步',
  authSyncLockedBadge: '已登录 · 待输入同步密码',
  authUnlockSetupCta: '设置密码',
  authUnlockSectionAction: '解锁端到端同步',
  stageWarmHeadline: '今天想推进什么？',
  stageOnlinePcSubtitle: (host) => `${host} 在线 · 随时远程接管或直接对话`,
  stagePcApprovalBadge: (count) => `${count} 待审批`,
  stageQuickSignInFourWay: '登录四端同步',
  composerModelSwitchHint: '切换模型或电脑',
  providerStatusReady: '已配置',
  providerStatusIdle: '未添加',

  // v0.8.4 Hands-Free Voice-to-Text Dictation
  voiceStartDictation: '语音转文字',
  voiceListeningLive: '正在听写',
  voiceRecordingCloud: '正在录音',
  voiceTranscribing: '正在转文字…',
  voiceDoneDictation: '完成语音',
  voiceCancelDictation: '取消',
  voicePermissionNeeded: '需要麦克风与语音识别权限',
  voiceOpenSettingsCta: '去设置',
  voiceNeedsProviderHint: '系统语音服务暂不可用，添加 OpenAI / Gemini 模型即可云端转文字',
  voiceAddModelCta: '添加模型',
  voiceTranscribeFailed: '未能识别到清晰语音，请重试'
};

const EN_US: MobileStrings = {
  pocketDirect: 'General Chat',
  pocketDirectSub: 'Add a model to chat · Sign in to sync',
  hostOnline: 'Online',
  hostOffline: 'Offline',
  runningTasks: (n) => `${n} active`,
  nodeSheetTitle: 'Switch Chat Mode',
  nodeSheetPocketDesc: 'Chat directly on your phone and sync across devices when signed in.',
  nodeSheetHostsSection: 'Computers',
  nodeSheetNoHosts: 'No computers connected yet. Scan a QR code or sign in to the same account to sync.',
  nodeSheetConnectHint: 'Connect computer →',
  newSession: 'New Chat',
  newRemoteAgent: 'New Chat',
  composerPlaceholderPocket: 'Message Fugue…',
  composerPlaceholderHost: (host, agent) =>
    agent ? `Message ${host} · ${agent}…` : `Message ${host}…`,
  composerSteerPlaceholder: 'Generating · Steer live or queue follow-up',
  holdToTalk: 'Hold to Talk',
  releaseToInsert: 'Release to transcribe',
  slideLeftToCancel: 'Slide left to cancel',
  attachCamera: 'Camera',
  attachPhotos: 'Photos',
  attachFile: 'Code / Doc',
  slashPlan: '/plan Step-by-step plan',
  slashSwarm: '/swarm Multi-agent team',
  slashCompact: '/compact Compact context',
  effortLabel: 'Thinking Effort',
  approvalRequired: 'Action Approval',
  approveOnce: 'Allow Once',
  approveSession: 'Allow Session',
  reject: 'Reject',
  rejectReasonPlaceholder: 'Optional: reason or alternative…',
  choiceRequired: 'Your Choice Needed',
  submitSelection: 'Confirm',
  customAnswerHint: 'Or type your own answer below',
  thinkingSummary: (expanded, sec) =>
    expanded ? 'Hide thinking' : sec ? `Thought for ${sec}` : 'Thought',
  toolStepsSummary: (count, expanded, failed = 0) =>
    expanded
      ? `Hide ${count} tool calls`
      : failed > 0
        ? `${count} tool calls (${failed} failed)`
        : `Completed · ${count} tool calls`,
  previewArtifact: (title) => `${title} · Preview`,
  planProgress: (done, total) => `Plan ${done}/${total}`,
  swarmSheetTabSwarm: 'Team & Progress',
  swarmSheetTabDiff: 'Changes',
  stopAllSwarm: 'Stop All',
  noActiveSwarm: 'No active multi-agent run in this chat.',
  noDiffsYet: 'No file changes in this chat yet.',
  artifactPreviewTab: 'Preview',
  artifactSourceTab: 'Source',
  copyCode: 'Copy',
  copied: 'Copied',
  drawerSessions: 'Recent',
  drawerProjects: 'Computers',
  drawerAccountGuest: 'Sign in',
  drawerAccountGuestSub: 'Sync models and chats',
  drawerE2eeActive: 'Sync active',
  drawerE2eeLocked: 'Enter sync password to sync',
  settingsTitle: 'Settings',
  accountTitle: 'Sign in to Fugue',
  accountZeroWallNote: 'Sync your models, computers, and chats',
  signInWithApple: 'Continue with Apple',
  continueWithGitHub: 'Continue with GitHub',
  continueWithGoogle: 'Continue with Google',
  emailLoginTitle: 'Email Sign In',
  emailPlaceholder: 'name@example.com',
  sendCode: 'Send Code',
  codeOrPasswordPlaceholder: '6-digit verification code',
  signInButton: 'Sign In',
  advancedServerToggle: 'Server settings',
  serverUrlLabel: 'Server URL',
  scanDesktopQr: 'Scan Computer QR',
  pasteQrLinkPlaceholder: 'Paste pairing link',
  connectQrButton: 'Connect',
  e2eeSectionTitle: 'Sync Password',
  e2eeZeroKnowledgeDesc: 'Visible only to you, used to unlock synced data',
  e2eePassphrasePlaceholder: 'Enter sync password (min 4 characters)',
  unlockAndSync: 'Enable Sync',
  syncNow: 'Sync Now',
  keyFingerprintLabel: 'Verification Code',
  signOut: 'Sign Out',
  directKeysSection: 'Models',
  apiKeyPlaceholder: 'Paste API Key',
  saveKey: 'Save',
  clearKey: 'Clear',
  skillsAndMemorySection: 'Skills & Memory',
  globalMemoryLabel: 'MEMORY.md Global Memory',
  globalMemoryPlaceholder: 'Preferences, coding style, or standing instructions…',
  saveMemory: 'Save Memory',
  appearanceSection: 'Appearance & Language',
  themeSystem: 'System',
  themeDark: 'Dark',
  themeLight: 'Light',
  langSystem: 'System',
  langZh: '简体中文',
  langEn: 'English',
  hapticsLabel: 'Haptics',
  pushApprovalsLabel: 'Approval Alerts',
  pushCompletedLabel: 'Completion Alerts',
  pushSwarmLabel: 'Issue Alerts',
  emptyPocketTitle: 'How can I help?',
  emptyPocketSub: 'Start a chat, or connect your computer',
  emptyHostTitle: (host) => `Connected to ${host}`,
  emptyHostSub: 'How can I help?',
  quickKeyBannerTitle: 'Add a model or connect a computer to start chatting',
  quickKeyConfigureCta: 'Add model →',
  reconnectingRelay: 'Connection interrupted — reconnecting…',
  close: 'Close',
  back: 'Back',
  cancel: 'Cancel',
  confirm: 'Confirm',
  retry: 'Retry',

  // General Chat & Multi-Device Sync
  generalChat: 'General Chat',
  generalChatStatusSynced: 'Synced',
  generalChatStatusLocal: 'On device',
  generalChatSyncedCountDesc: (n) =>
    n > 1 ? `Synced across ${n} devices` : 'Synced across your devices',
  generalChatSyncedCountShort: (n) =>
    n > 1 ? `Synced · ${n} devices` : 'Synced',
  generalChatGuestDesc: 'Add a model to chat · Sign in to sync',
  remoteDeviceGenerating: 'Generating reply on another device…',
  switchToGeneralChat: 'Switch to General Chat',
  offlineHostBanner: (host) => `${host} offline · Reconnecting…`,

  // Onboarding & Quick Model Setup
  onboardingBrandTitle: 'Fugue Go',
  onboardingTagline: 'Chat on your phone, or connect your computer',
  onboardingConnectHostTitle: 'Connect computer',
  onboardingConnectHostDesc: 'Scan a QR code or sign in to the same account',
  onboardingDirectModelTitle: 'Add model',
  onboardingDirectModelDesc: 'Enter an API key to start chatting right away',
  onboardingCloudLoginCta: 'Sign in to sync',
  onboardingSkipBrowseCta: 'Explore first',
  onboardingReadonlyComposerHint: 'Add a model or connect a computer to start →',
  quickProviderSheetTitle: 'Add Model',
  quickProviderCustomVendor: 'Custom',
  quickProviderBaseUrlLabel: 'Base URL',
  quickProviderBaseUrlPlaceholder: 'https://api.example.com/v1',
  quickProviderVerifyAndStart: 'Save & Start',
  quickProviderVerifying: 'Verifying…',

  // Empty Canvas Greeting & Quick Actions
  emptyChatGreeting: 'How can I help?',
  emptyQuickConnectComputer: 'Connect computer',
  emptyQuickAddModel: 'Add model',
  emptyQuickSignInSync: 'Sign in to sync',
  readyContextHost: (host, engine) => `${host} · ${engine}`,
  readyContextGeneral: (model) => model,
  starterPromptsGeneral: [
    'Help me structure an idea into clear steps',
    'Write a concise summary of a technical plan',
    'Draft a clean, actionable project checklist'
  ],
  starterPromptsHost: [
    'Review uncommitted changes and summarize edits',
    'Run unit tests and check for edge cases',
    'Outline the repository layout and key modules'
  ],

  // TopBar & Short Effort Labels
  topBarStatusGenerating: 'Generating',
  topBarStatusAwaitingApproval: 'Needs approval',
  topBarStatusReconnecting: 'Reconnecting…',
  topBarStatusOffline: 'Offline',
  effortShortLow: 'Low',
  effortShortMedium: 'Med',
  effortShortHigh: 'High',
  effortShortMax: 'Max',

  // Single-Row Composer States
  composerIdleGeneral: 'Message Fugue…',
  composerIdleHost: (host) => `Message ${host}…`,
  composerRunningSteerOrQueue: 'Generating · Steer or queue follow-up',
  composerChoiceCustomPlaceholder: 'Or type your own answer…',
  voiceTapHint: 'Hold microphone to talk',
  voiceReleaseAndCancelHint: 'Release to transcribe · Slide left to cancel',
  voiceReleaseToCancel: 'Release to cancel',

  // LiveActivityStrip & Human Tool Verbs
  liveThinking: 'Thinking…',
  thinkingLiveHeader: (sec) => `Thinking · ${sec}`,
  thinkingCollapsedLabel: (sec) => (sec ? `Thought for ${sec}` : 'Thought'),
  toolVerbReadFile: 'Read file',
  toolVerbEditCode: 'Edit code',
  toolVerbRunTerminal: 'Run command',
  toolVerbSearchFiles: 'Search files',
  toolVerbBrowseWeb: 'Browse web',
  toolVerbQueryKnowledge: 'Search docs',
  toolVerbSwarmDispatch: 'Coordinate team',
  toolVerbGeneric: 'Run tool',
  toolRunningAction: (verb, target) => (target ? `${verb} ${target}…` : `${verb}…`),
  toolCompletedStepsMicro: (n) => `${n} steps done`,
  toolCollapsedDone: (n) => `Completed · ${n} tool ${n === 1 ? 'call' : 'calls'}`,
  toolCollapsedWithErrors: (n, failed) =>
    `${n} tool ${n === 1 ? 'call' : 'calls'} (${failed} failed)`,
  toolDetailSheetTitle: 'Call Details',
  toolDetailInputLabel: 'Input',
  toolDetailOutputLabel: 'Output',
  liveSwarmWorking: (active, total) => `Team ${active}/${total} active`,
  liveSwarmBoardCta: 'Details',

  // QueuedPromptStrip
  queueBadgeSingle: 'Queued',
  queueBadgeMultiple: (idx, total) => `Queued ${idx}/${total}`,
  queueSendNow: 'Send Now',
  queueConvertToSteer: 'Steer Live',
  queueRetract: 'Retract',

  // Docked Approval & Choice Tray
  approvalTrayTitle: 'Action Approval',
  approveOnceShort: 'Allow Once',
  approveSessionShort: 'Allow Session',
  rejectShort: 'Reject',
  confirmMultiSelection: (n) => `Confirm (${n})`,

  // Connect Computer Sheet
  connectHostSheetTitle: 'Connect Computer',
  connectTabQr: 'Scan QR',
  connectTabLan: 'Direct',
  connectTabCloud: 'Sign in',
  connectQrEnableCameraCta: 'Enable Camera to Scan',
  connectQrGuide: 'Open Fugue on your computer and scan the QR code',
  connectQrPasteToggle: 'Paste link',
  connectQrPastePlaceholder: 'Paste pairing link',
  connectQrOpenCameraSettings: 'Open Settings',
  connectQrFlashlight: 'Flashlight',
  connectLanAddressLabel: 'Computer Address',
  connectLanAddressPlaceholder: '10.0.0.24:54321 or host.local:54321',
  connectLanTokenLabel: 'Access Token',
  connectLanTokenPlaceholder: 'Paste access token from your computer',
  connectLanNameLabel: 'Name (Optional)',
  connectLanNamePlaceholder: 'Defaults to computer name',
  connectLanTestAndConnect: 'Connect',
  connectLanTesting: 'Connecting…',
  connectLanConnectedLatency: (ms) => `Connected · ${ms}ms`,
  connectLanHistorySection: 'Recent Computers',
  connectCloudRelayDesc: 'Sign in to reach your computer remotely and sync chats.',
  connectCloudPrivateServerToggle: 'Server settings',

  // Switch Computer Sheet & Left Drawer
  switchHostSheetTitle: 'Switch Chat Mode',
  switchHostFilterPlaceholder: 'Search computers or projects…',
  switchHostComputersSection: 'Computers',
  switchHostEmptyTitle: 'No computers connected',
  switchHostEmptyConnectCta: 'Connect computer',
  switchHostTransportLan: (ms) => (ms !== undefined ? `Direct ${ms}ms` : 'Direct'),
  switchHostTransportCloud: 'Remote',
  switchHostProjectRow: (proj) => `Project: ${proj}`,
  switchHostOfflineCollapsed: (n) => `Offline (${n})`,
  switchHostAddComputerCta: '+ Connect computer',
  drawerSearchPlaceholder: 'Search',
  drawerHostsSection: 'Computers',
  drawerAddShort: '+ Add',
  drawerConnectShort: 'Connect computer',
  drawerRecentChatsSection: 'Recent',
  drawerGeneralSection: 'Recent',
  drawerSyncedBadge: 'Synced',
  drawerGroupToday: 'Today',
  drawerGroupYesterday: 'Yesterday',
  drawerGroupRecent7Days: 'Last 7 Days',
  drawerGroupOlder: 'Earlier',
  drawerRenameTitle: 'Rename Chat',
  drawerRenamePlaceholder: 'Chat title',
  drawerDeleteAction: 'Delete',
  drawerFooterAccountDevices: (n) => (n > 0 ? `${n} devices` : 'Signed in'),

  // Model & Engine Sheet
  modelEngineTitleDirect: 'Choose Model',
  modelEngineTitleHost: 'Choose Engine',
  modelEngineConfigureMoreProviders: '+ Add more models',
  modelCapabilityVision: 'Vision',
  modelCapabilityReasoning: 'Reasoning',
  acpContinueCurrentChat: 'Continue in this chat',
  acpStartNewChat: 'Start new chat',

  // Deliverable Cards, Code Blocks & Turn Footer
  codeBlockLines: (n) => `${n} ${n === 1 ? 'line' : 'lines'}`,
  codeBlockExpand: 'Expand',
  diffCardTitle: (n) => `Modified ${n} ${n === 1 ? 'file' : 'files'}`,
  diffCardMoreFiles: (n) => `${n} more ${n === 1 ? 'file' : 'files'}…`,
  diffViewerCopyPatch: 'Copy Diff',
  artifactCardTitle: (n) => `Delivered ${n} ${n === 1 ? 'file' : 'files'}`,
  artifactLivePreviewLabel: 'Preview',
  artifactDiagramLabel: 'Diagram',
  swarmCardTitle: (n) => `Team · ${n} agents`,
  swarmCardCompletedCount: (done, total) => `${done}/${total} done`,
  swarmWorkerWorkingLabel: 'active',
  swarmHiveTabMembers: 'Team & Progress',
  swarmHiveTabBoard: 'Activity',
  turnCopy: 'Copy',
  turnCopied: 'Copied',
  turnShare: 'Share',
  turnSharePlainText: 'Copy Plain Text',
  turnCopyMarkdown: 'Copy Markdown',
  turnExportImageCard: 'Share…',
  turnRegenerate: 'Regenerate',

  // Localized Inline Error Recovery
  errorMissingApiKeyTitle: (vendor) =>
    `No API key added for ${vendor?.trim() || 'this model'}`,
  errorMissingApiKeyDetail: 'Add an API key to chat, or switch to another configured model.',
  errorMissingApiKeyPrimary: 'Add Key',
  errorMissingApiKeySecondary: 'Switch Model',
  errorHostOfflineTitle: (host) => `${host?.trim() || 'This computer'} is offline`,
  errorHostOfflineDetail: 'Make sure Fugue is open on your computer, or switch to General Chat.',
  errorHostOfflinePrimary: 'Reconnect',
  errorHostOfflineSecondary: 'Switch to General Chat',
  errorAuthFailedTitle: 'Invalid key or session expired',
  errorAuthFailedDetail: 'Please check your API key or sign in again.',
  errorAuthFailedPrimary: 'Check Key',
  errorRateLimitTitle: 'Too many requests or quota reached',
  errorRateLimitDetail: 'Wait a moment and retry, or switch models.',
  errorRateLimitPrimary: 'Retry',
  errorRateLimitSecondary: 'Switch Model',
  errorNetworkTitle: 'Connection interrupted',
  errorNetworkDetail: 'Check your Wi-Fi or cellular signal. Your draft is saved.',
  errorNetworkPrimary: 'Retry',
  errorE2eePassphraseTitle: 'Incorrect sync password',
  errorE2eePassphraseDetail: 'Enter the same sync password used on your other devices.',
  errorE2eePassphrasePrimary: 'Try Again',
  errorLanUnreachableTitle: (addr) =>
    addr ? `Cannot reach ${addr}` : 'Cannot reach computer',
  errorLanUnreachableDetail: 'Make sure your computer is online with Fugue open.',
  errorLanUnreachablePrimary: 'Retry',
  errorLanUnreachableSecondary: 'Edit Address',
  errorRpcFailedTitle: 'Computer did not respond',
  errorRpcFailedDetail: 'The request timed out. Please try again.',
  errorRpcFailedPrimary: 'Retry',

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

  // v0.8.2 Native 2-Step OTP Login & Unified Cloud Pairing
  authDividerOr: 'OR',
  authEmailInputPlaceholder: 'Email address',
  authContinueCta: 'Continue',
  authOtpTitle: 'Enter verification code',
  authOtpSentSubtitle: (email) => `We sent a 6-digit code to ${email}`,
  authOtpDevHintPill: (code) => `Test code: ${code} · Tap to fill`,
  authOtpVerifying: 'Verifying…',
  authOtpResendCountdown: (sec) => `Resend in ${sec}s`,
  authOtpResendCta: 'Resend code',
  authOtpChangeEmailCta: 'Change email',
  connectSignInWithAccountCta: 'Sign in with Account',
  connectSignedInAutoSyncHint: 'Sign in to the same account on your computer to connect automatically',
  connectSyncedComputersSection: 'Synced Computers',

  // v0.8.3 Warm Studio Redesign Copy
  authPlatformStrip: 'Mac · Win · iOS · Android',
  authPrivacyFooter: 'End-to-end encrypted sync · Passwordless verification',
  authSignedInBadge: 'Cloud Synced',
  authSyncLockedBadge: 'Signed in · Unlock to sync',
  authUnlockSetupCta: 'Set Password',
  authUnlockSectionAction: 'Unlock End-to-End Sync',
  stageWarmHeadline: 'What should we work on?',
  stageOnlinePcSubtitle: (host) => `${host} is online · Take over remotely or chat here`,
  stagePcApprovalBadge: (count) => (count === 1 ? '1 approval' : `${count} approvals`),
  stageQuickSignInFourWay: 'Sign in to Sync',
  composerModelSwitchHint: 'Switch model or host',
  providerStatusReady: 'Ready',
  providerStatusIdle: 'Not added',

  // v0.8.4 Hands-Free Voice-to-Text Dictation
  voiceStartDictation: 'Voice dictation',
  voiceListeningLive: 'Listening',
  voiceRecordingCloud: 'Recording',
  voiceTranscribing: 'Transcribing…',
  voiceDoneDictation: 'Done',
  voiceCancelDictation: 'Cancel',
  voicePermissionNeeded: 'Microphone & speech permission required',
  voiceOpenSettingsCta: 'Settings',
  voiceNeedsProviderHint: 'System speech unavailable — add OpenAI or Gemini for cloud transcription',
  voiceAddModelCta: 'Add model',
  voiceTranscribeFailed: 'Could not transcribe audio — try again'
};

export function detectSystemMobileLocale(): ResolvedMobileLocale {
  try {
    const sys = Intl.DateTimeFormat().resolvedOptions().locale ?? 'en';
    return sys.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  } catch {
    return 'zh-CN';
  }
}

export function resolveMobileStrings(
  preference: 'system' | 'zh-CN' | 'en'
): { locale: ResolvedMobileLocale; t: MobileStrings } {
  const locale: ResolvedMobileLocale =
    preference === 'system' ? detectSystemMobileLocale() : preference;
  return {
    locale,
    t: locale === 'zh-CN' ? ZH_CN : EN_US
  };
}

/**
 * Maps raw MCP/harness tool identifiers (`read_file`, `edit_file`, `run_command`, etc.)
 * into plain human action verbs for `LiveActivityStrip` and `ToolTimeline`.
 */
export function translateToolActionVerb(rawToolName: string, t: MobileStrings): string {
  const lower = rawToolName.trim().toLowerCase();
  if (
    lower.includes('read') ||
    lower.includes('cat') ||
    lower.includes('view_file') ||
    lower.includes('open_file')
  ) {
    return t.toolVerbReadFile;
  }
  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('patch') ||
    lower.includes('replace') ||
    lower.includes('create_file')
  ) {
    return t.toolVerbEditCode;
  }
  if (
    lower.includes('run') ||
    lower.includes('bash') ||
    lower.includes('shell') ||
    lower.includes('exec') ||
    lower.includes('command') ||
    lower.includes('terminal')
  ) {
    return t.toolVerbRunTerminal;
  }
  if (
    lower.includes('grep') ||
    lower.includes('glob') ||
    lower.includes('find') ||
    lower.includes('list_dir') ||
    lower.includes('search_file')
  ) {
    return t.toolVerbSearchFiles;
  }
  if (
    lower.includes('web') ||
    lower.includes('fetch') ||
    lower.includes('browser') ||
    lower.includes('http') ||
    lower.includes('url')
  ) {
    return t.toolVerbBrowseWeb;
  }
  if (
    lower.includes('rag') ||
    lower.includes('knowledge') ||
    lower.includes('memory') ||
    lower.includes('embed') ||
    lower.includes('vector')
  ) {
    return t.toolVerbQueryKnowledge;
  }
  if (
    lower.includes('swarm') ||
    lower.includes('subagent') ||
    lower.includes('worker') ||
    lower.includes('delegate')
  ) {
    return t.toolVerbSwarmDispatch;
  }
  if (lower === 'search') {
    return t.toolVerbSearchFiles;
  }
  return t.toolVerbGeneric;
}

export function formatShortReasoningEffort(
  effort: string | undefined,
  t: MobileStrings
): string | null {
  switch (effort) {
    case 'low':
      return t.effortShortLow;
    case 'medium':
      return t.effortShortMedium;
    case 'high':
      return t.effortShortHigh;
    case 'max':
      return t.effortShortMax;
    default:
      return null;
  }
}

export function formatCompactModelShortName(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return 'Model';
  const lower = trimmed.toLowerCase();
  if (lower.includes('deepseek') && lower.includes('r1')) return 'R1';
  if (lower.includes('deepseek') && lower.includes('v3')) return 'V3';
  if (lower.includes('sonnet 4.5') || lower.includes('sonnet-4-5')) return 'Sonnet 4.5';
  if (lower.includes('opus 4') || lower.includes('opus-4')) return 'Opus 4';
  if (lower.includes('haiku')) return 'Haiku';
  if (lower.includes('gpt-4.1')) return 'GPT-4.1';
  if (lower.includes('o4-mini')) return 'o4-mini';
  if (lower.includes('o3')) return 'o3';
  if (lower.includes('gemini 2.5 pro')) return 'Gemini 2.5';
  if (lower.includes('gemini 2.5 flash')) return 'Flash 2.5';
  return trimmed.length > 14 ? `${trimmed.slice(0, 13)}…` : trimmed;
}

export function formatRelayStateLabel(
  state: 'disconnected' | 'connecting' | 'connected' | 'reconnecting',
  t: MobileStrings
): string {
  switch (state) {
    case 'connected':
      return t.relayStateConnected;
    case 'connecting':
      return t.relayStateConnecting;
    case 'reconnecting':
      return t.relayStateReconnecting;
    case 'disconnected':
    default:
      return t.relayStateDisconnected;
  }
}

function redactInlineSecrets(raw: string): string {
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9_-]{12,}\b/g, 'AIza[REDACTED]')
    .replace(/\bghp_[A-Za-z0-9]{12,}\b/g, 'ghp_[REDACTED]')
    .replace(/([?&](?:token|access_token|api_key|key)=)[^&\s]+/gi, '$1[REDACTED]');
}

/**
 * Redacts credentials and maps raw English transport/crypto/HTTP exceptions into
 * natural localized messages so raw English error strings never leak into Chinese UI.
 */
export function formatLocalizedErrorMessage(
  error: unknown,
  locale: ResolvedMobileLocale
): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? String((error as { message?: unknown }).message ?? '')
          : String(error ?? '');

  const redacted = redactInlineSecrets(raw).trim();
  const lower = redacted.toLowerCase();
  const isZh = locale === 'zh-CN';

  if (!redacted) {
    return isZh
      ? '操作未完成，请稍后重试'
      : 'Request could not be completed. Please try again.';
  }

  if (
    /\b(?:401|403)\b/.test(lower) ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('forbidden_token') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('invalid_api_key') ||
    lower.includes('authentication')
  ) {
    return isZh
      ? '验证未通过，请检查 API Key、访问口令或登录状态'
      : 'Authentication failed — check your API key, access token, or sign-in status.';
  }

  if (
    /\b429\b/.test(lower) ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('insufficient_quota') ||
    lower.includes('quota')
  ) {
    return isZh
      ? '请求过于频繁或额度不足，请稍后重试'
      : 'Too many requests or quota reached — please try again shortly.';
  }

  if (
    lower.includes('unable to decrypt') ||
    lower.includes('decrypt') ||
    lower.includes('passphrase') ||
    lower.includes('aes-gcm') ||
    lower.includes('operationerror') ||
    lower.includes('tag mismatch')
  ) {
    return isZh
      ? '同步密码不正确，请重新输入'
      : 'Incorrect sync password — please try again.';
  }

  if (
    lower.includes('invalid qr') ||
    lower.includes('unrecognized') ||
    lower.includes('pairing uri') ||
    lower.includes('pairing link') ||
    lower.includes('pairing code')
  ) {
    return isZh
      ? '无法识别该二维码，请扫描电脑端 Fugue 顶栏的二维码'
      : 'Unrecognized QR code — scan the pairing code shown in Fugue desktop.';
  }

  if (
    lower.includes('apk') ||
    lower.includes('magic header') ||
    lower.includes('package-archive')
  ) {
    return isZh
      ? '安装包校验未通过，请通过浏览器重新下载'
      : 'Downloaded update failed verification — please download it in your browser.';
  }

  if (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('etimedout')
  ) {
    return isZh
      ? '连接超时，请确认网络畅通且电脑在线'
      : 'Connection timed out — check your network and verify the computer is online.';
  }

  if (
    lower.includes('abort') ||
    lower.includes('cancelled') ||
    lower.includes('canceled')
  ) {
    return isZh ? '已取消' : 'Cancelled.';
  }

  if (
    lower.includes('relay') ||
    lower.includes('target device') ||
    lower.includes('host offline')
  ) {
    return isZh
      ? '电脑当前未连接，请确认电脑端已打开 Fugue'
      : 'Computer is unavailable — make sure Fugue is open on your computer.';
  }

  if (
    /\b(?:500|502|503|504)\b/.test(lower) ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('internal server error')
  ) {
    return isZh
      ? '服务暂时繁忙，请稍后重试'
      : 'Service temporarily busy — please try again shortly.';
  }

  if (
    lower.includes('network request failed') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('ehostunreach') ||
    lower.includes('unreachable') ||
    lower.includes('socket') ||
    lower.includes('websocket')
  ) {
    return isZh
      ? '网络连接失败，请检查当前网络或电脑地址'
      : 'Network connection failed — check your Wi-Fi or computer address.';
  }

  if (isZh) {
    if (/[\u4e00-\u9fff]/.test(redacted)) {
      return redacted;
    }
    return '操作未完成，请检查网络或配置后重试';
  }

  return redacted;
}

export function formatDevicePlatformLabel(platform: string, t: MobileStrings): string {
  switch (platform.toLowerCase()) {
    case 'macos':
      return t.platformMacos;
    case 'windows':
      return t.platformWindows;
    case 'linux':
      return t.platformLinux;
    case 'ios':
      return t.platformIos;
    case 'android':
      return t.platformAndroid;
    case 'harmonyos':
    case 'harmonyos_mobile':
      return t.platformHarmonyMobile;
    case 'harmonyos-pc':
    case 'harmonyos_desktop':
      return t.platformHarmonyDesktop;
    case 'web':
    default:
      return t.platformWeb;
  }
}

/**
 * Resolves structured `MobileUiError` codes into localized recovery card copy.
 */
export function resolveMobileUiErrorCopy(
  code: MobileErrorCodeKey | (string & {}),
  params: Record<string, string> | undefined,
  t: MobileStrings
): LocalizedUiErrorCopy {
  switch (code) {
    case 'ERR_MISSING_API_KEY':
      return {
        title: t.errorMissingApiKeyTitle(params?.vendor ?? params?.provider ?? params?.model),
        detail: t.errorMissingApiKeyDetail,
        primaryAction: t.errorMissingApiKeyPrimary,
        secondaryAction: t.errorMissingApiKeySecondary
      };
    case 'ERR_HOST_OFFLINE':
      return {
        title: t.errorHostOfflineTitle(params?.host ?? params?.deviceName),
        detail: t.errorHostOfflineDetail,
        primaryAction: t.errorHostOfflinePrimary,
        secondaryAction: t.errorHostOfflineSecondary
      };
    case 'ERR_AUTH_FAILED':
      return {
        title: t.errorAuthFailedTitle,
        detail: t.errorAuthFailedDetail,
        primaryAction: t.errorAuthFailedPrimary,
        secondaryAction: t.retry
      };
    case 'ERR_RATE_LIMIT':
      return {
        title: t.errorRateLimitTitle,
        detail: t.errorRateLimitDetail,
        primaryAction: t.errorRateLimitPrimary,
        secondaryAction: t.errorRateLimitSecondary
      };
    case 'ERR_NETWORK':
      return {
        title: t.errorNetworkTitle,
        detail: t.errorNetworkDetail,
        primaryAction: t.errorNetworkPrimary
      };
    case 'ERR_E2EE_PASSPHRASE':
      return {
        title: t.errorE2eePassphraseTitle,
        detail: t.errorE2eePassphraseDetail,
        primaryAction: t.errorE2eePassphrasePrimary
      };
    case 'ERR_LAN_UNREACHABLE':
      return {
        title: t.errorLanUnreachableTitle(params?.host ?? params?.address),
        detail: t.errorLanUnreachableDetail,
        primaryAction: t.errorLanUnreachablePrimary,
        secondaryAction: t.errorLanUnreachableSecondary
      };
    case 'ERR_RPC_FAILED':
    default:
      return {
        title: t.errorRpcFailedTitle,
        detail: params?.detail || t.errorRpcFailedDetail,
        primaryAction: t.errorRpcFailedPrimary
      };
  }
}
