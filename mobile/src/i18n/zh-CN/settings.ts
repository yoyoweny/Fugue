import type { MobileSettingsStrings } from '../types/settings';

export const ZH_CN_SETTINGS: MobileSettingsStrings = {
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
  relayStateDisconnected: '未连接'
};
