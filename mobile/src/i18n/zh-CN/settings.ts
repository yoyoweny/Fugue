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
  settingsManageSkillsMemory: '管理技能与记忆',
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
  diagnosticsExportRedactedRow: '导出脱敏诊断包',
  diagnosticsQuickExportRow: '导出脱敏包',
  diagnosticsAnonymousTelemetryRow: '匿名使用统计与崩溃诊断',
  diagnosticsAnonymousTelemetryFootnote:
    '仅记录匿名功能频次、耗时与脱敏错误指纹；绝不收集对话内容、代码、路径或密钥',
  diagnosticsPreviewSheetTitle: '脱敏诊断包',
  diagnosticsPreviewRedactedBadge: '已脱敏',
  diagnosticsSubmitCta: '提交至诊断服务',
  diagnosticsSubmittingCta: '正在提交…',
  diagnosticsSubmitReceipt: (code) => `参考码 ${code} · 点击复制`,
  diagnosticsSubmitReceiptCopied: (code) => `已复制参考码 ${code}`,
  diagnosticsSubmitFailed: '提交失败，请稍后重试或改用复制/分享',
  diagnosticsCopyJsonCta: '复制 JSON',
  diagnosticsShareFileCta: '分享文件',

  // Phase U5 ACP-First Settings & Cross-Engine Memory
  settingsLocalAgentsSection: '电脑本机智能体（免 API 密钥）',
  settingsDirectApiModelsSection: '直连 API 模型',
  settingsLocalAgentConfigured: '已就绪',
  settingsLocalAgentUnavailable: '需电脑在线',
  settingsShareCrossEngineMemory: '跨引擎共享对话记忆',
  settingsShareCrossEngineMemorySub: '切换智能体或随身直连时自动延续关键进度与近期对话',
  settingsAllowPeerCollaboration: '允许 Agent 之间互相协作',
  settingsAllowPeerCollaborationSub:
    '开启后，支持协作的引擎可主动向其他同伴分派任务并回传结果',
  aboutLegalSection: '隐私与条款',
  aboutPrivacyPolicy: '《隐私政策》',
  aboutTermsOfService: '《服务条款》',
  storageCacheSectionTitle: '存储与缓存',
  storageCacheStatsSummary: (cached, cap, sizeLabel) => `已缓存 ${cached} / ${cap} 个对话 · ${sizeLabel}`,
  storageCacheClearButton: '清理缓存（保留聊天与记忆）',
  storageCacheClearedToast: (count, sizeLabel) =>
    count > 0 ? `已清理 ${count} 个离线缓存（释放 ${sizeLabel}）` : '本地缓存已是最新精简状态',
  storageCacheFootnote:
    '本机默认保留最近 50 个活跃对话的离线文档缓存；清理缓存仅释放历史转录副本，完整聊天记录、密钥与全局记忆不受影响。',

  localAgentsHostHeader: (hostName) => `电脑本机智能体 · ${hostName}`,
  localAgentNotInstalledSub: '未安装 · 点击一键安装',
  localAgentNotInstalledExternalSub: '未安装 · 需在电脑外部安装',
  localAgentExternalSub: (version, enabled) =>
    `${version ? `v${version} · ` : ''}本机已有 · ${enabled ? '已启用' : '未启用'}`,
  localAgentManagedSub: (version, enabled) =>
    `${version ? `v${version} · ` : ''}Fugue 托管 · ${enabled ? '已就绪' : '未启用'}`,
  localAgentUpdateTag: (latestVersion) => `可更新 v${latestVersion}`,
  localAgentAuthNeededTag: '需登录',
  localAgentInstallPill: '安装',
  localAgentExternalTag: '外部',
  localAgentOfflineBanner: '电脑当前离线，联网后即可安装或管理',
  localAgentMirrorOfficial: '官方源',
  localAgentMirrorCn: '国内镜像',
  localAgentInstallOnHostCta: (hostName) => `在 ${hostName} 上一键安装`,
  localAgentExternalInstallNote: '该智能体不支持自动安装，请先在电脑上完成安装，Fugue 将自动识别。',
  localAgentEnableInFugue: '在 Fugue 中启用',
  localAgentExternalHonestNote: '本机已有安装，Fugue 仅按需调用，不会修改或卸载你的原有程序',
  localAgentUpdateToCta: (latestVersion) => `更新到 v${latestVersion}`,
  localAgentCheckUpdatesCta: '检查更新',
  localAgentCheckingUpdates: '检查中…',
  localAgentUninstallAction: (name) => `卸载 ${name}`,
  localAgentViewLogsToggle: (expanded) => (expanded ? '收起详情' : '查看详情'),
  localAgentCancelTask: '取消',
  localAgentPhaseLabel: (operation, phase, percent) => {
    const pct = typeof percent === 'number' ? ` ${Math.round(percent)}%` : '';
    if (phase === 'bootstrapping_runtime') return '准备运行环境…';
    if (phase === 'downloading') return `下载中${pct}…`;
    if (phase === 'installing') return `安装中${pct}…`;
    if (phase === 'verifying') return '校验中…';
    if (phase === 'stopping') return '正在停止…';
    if (phase === 'cleaning') return '正在清理…';
    if (operation === 'update') return `更新中${pct}…`;
    if (operation === 'uninstall') return '卸载中…';
    return `安装中${pct}…`;
  },
  localAgentUninstallTitle: (name) => `卸载 ${name}`,
  localAgentUninstallBullets: (sizeLabel) => [
    '仅移除由 Fugue 托管安装的智能体运行环境',
    sizeLabel ? `预计可释放约 ${sizeLabel} 磁盘空间` : '释放电脑本地磁盘占用空间',
    '所有对话记录、记忆与随身直连配置均完整保留'
  ],
  localAgentPurgeConfigLabel: '同时清除官方登录态与本地配置目录',
  localAgentConfirmUninstallCta: '确认卸载',
  localAgentManagedTag: 'Fugue 托管',
  localAgentExistingTag: '本机已有'
};
