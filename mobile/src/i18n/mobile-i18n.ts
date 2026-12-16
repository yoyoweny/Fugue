export type ResolvedMobileLocale = 'zh-CN' | 'en';

export interface MobileStrings {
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
  composerPlaceholderHost: (hostName: string, agentName: string) => string;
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
  thinkingSummary: (expanded: boolean) => string;
  toolStepsSummary: (count: number, expanded: boolean) => string;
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
}

const ZH_CN: MobileStrings = {
  pocketDirect: '随身直连',
  pocketDirectSub: '免电脑 · 离线草稿与四端同步',
  hostOnline: '在线',
  hostOffline: '离线',
  runningTasks: (n) => `${n} 个运行中`,
  nodeSheetTitle: '算力节点与智能体',
  nodeSheetPocketDesc: '不依赖电脑开机，本机直连模型流式对话，登录后自动端到端加密同步回桌面端。',
  nodeSheetHostsSection: '我的桌面母舰',
  nodeSheetNoHosts: '暂未发现在线的桌面电脑。在电脑端开启「允许远程母舰遥控」后将自动出现在此处。',
  nodeSheetConnectHint: '登录账号或扫码连接电脑母舰 →',
  newSession: '新对话',
  newRemoteAgent: '新建远程会话',
  composerPlaceholderPocket: '输入消息，或按住右侧麦克风口述…',
  composerPlaceholderHost: (host, agent) => `发消息给 ${host} · ${agent}…`,
  composerSteerPlaceholder: '运行中随时插话纠偏或补充要求…',
  holdToTalk: '按住说话',
  releaseToInsert: '松开转文字',
  slideLeftToCancel: '左滑取消',
  attachCamera: '拍照',
  attachPhotos: '相册图片',
  attachFile: '代码/文档',
  slashPlan: '/plan 分步规划',
  slashSwarm: '/swarm 蜂群协作',
  slashCompact: '/compact 压缩上下文',
  effortLabel: '思考强度',
  approvalRequired: '待确认工具权限',
  approveOnce: '批准一次',
  approveSession: '本会话始终允许',
  reject: '拒绝',
  rejectReasonPlaceholder: '可选：补充拒绝原因或替代指令…',
  choiceRequired: '需要你的选择',
  submitSelection: '确认选择',
  customAnswerHint: '也可直接在下方输入框打字回答',
  thinkingSummary: (expanded) => (expanded ? '收起思考过程' : '已深度思考 · 点击展开'),
  toolStepsSummary: (count, expanded) =>
    expanded ? `收起 ${count} 步工具调用` : `已执行 ${count} 步工具调用`,
  previewArtifact: (title) => `预览实时画布 · ${title}`,
  planProgress: (done, total) => `执行计划 ${done}/${total}`,
  swarmSheetTabSwarm: '蜂群看板',
  swarmSheetTabDiff: '代码改动',
  stopAllSwarm: '停止全部蜂群',
  noActiveSwarm: '当前会话暂未启动 /swarm 多智能体蜂群。',
  noDiffsYet: '当前会话暂无文件改动记录。',
  artifactPreviewTab: '交互预览',
  artifactSourceTab: '源码',
  copyCode: '复制',
  copied: '已复制',
  drawerSessions: '随身会话',
  drawerProjects: '母舰项目与会话',
  drawerAccountGuest: '账号与四端同步（可选）',
  drawerAccountGuestSub: '未登录 · 当前为本地隐私模式',
  drawerE2eeActive: '端到端加密同步已开启',
  drawerE2eeLocked: '点击输入同步主口令解锁 E2EE',
  settingsTitle: '设置',
  accountTitle: '账号与零知识同步',
  accountZeroWallNote: 'Fugue Go 无需登录即可随身使用。登录账号后可跨公网遥控家里或公司的电脑，并通过零知识端到端加密同步配置与会话。',
  signInWithApple: '通过 Apple 登录',
  continueWithGitHub: '通过 GitHub 继续',
  continueWithGoogle: '通过 Google 继续',
  emailLoginTitle: '邮箱验证码 / 密码登录',
  emailPlaceholder: 'name@example.com',
  sendCode: '获取验证码',
  codeOrPasswordPlaceholder: '6 位验证码或密码',
  signInButton: '登录并连接',
  advancedServerToggle: '高级：自定义私有同步服务器与扫码快连',
  serverUrlLabel: '同步与中继服务器地址',
  scanDesktopQr: '扫描桌面端配对二维码',
  pasteQrLinkPlaceholder: '或粘贴 fugue://pair?... 配对链接',
  connectQrButton: '验证配对',
  e2eeSectionTitle: '零知识端到端加密 (E2EE)',
  e2eeZeroKnowledgeDesc: '主口令仅在本机通过 PBKDF2-SHA-256 (210,000 次迭代) 派生 256-bit AES-GCM 密钥，云端永远无法解密你的 API Keys、SKILL.md、MEMORY.md 与会话。',
  e2eePassphrasePlaceholder: '输入你的同步主口令（至少 4 位）',
  unlockAndSync: '解锁并合并四端数据',
  syncNow: '立即同步',
  keyFingerprintLabel: '密钥指纹 (核对与电脑端一致)',
  signOut: '退出账号',
  directKeysSection: '随身直连 API Keys',
  apiKeyPlaceholder: '粘贴 API Key（本地加密存储）',
  saveKey: '保存',
  clearKey: '清除',
  skillsAndMemorySection: '全局 Skills 与持久记忆',
  globalMemoryLabel: '全局 MEMORY.md 偏好指令',
  globalMemoryPlaceholder: '写下跨项目长期生效的架构偏好、语言风格或工作流习惯…',
  saveMemory: '保存记忆',
  appearanceSection: '外观、语言与推送体验',
  themeSystem: '跟随系统',
  themeDark: '深色',
  themeLight: '浅色',
  langSystem: '跟随系统',
  langZh: '简体中文',
  langEn: 'English',
  hapticsLabel: '精细触感反馈 (Haptics)',
  pushApprovalsLabel: '远程工具审批锁屏推送',
  pushCompletedLabel: '后台长任务完成提醒',
  pushSwarmLabel: '蜂群异常与阻塞提醒',
  emptyPocketTitle: '随时随地，轻量思考',
  emptyPocketSub: '本机直连模型速记灵感、生成可交互 HTML/SVG 画布，回电脑旁无缝同步接力。',
  emptyHostTitle: (host) => `已连接 ${host}`,
  emptyHostSub: '直接调度电脑上的 Claude Code、Codex、Gemini CLI 或 Fugue 原生引擎读写代码库。',
  quickKeyBannerTitle: '配置任一模型 API Key 即可开启随身直连，或登录同步电脑端密钥',
  quickKeyConfigureCta: '前往配置 →',
  reconnectingRelay: '网络波动，正在自动重连母舰中继…',
  close: '关闭',
  back: '返回'
};

const EN_US: MobileStrings = {
  pocketDirect: 'Pocket Direct',
  pocketDirectSub: 'No computer needed · Offline drafts & E2EE sync',
  hostOnline: 'Online',
  hostOffline: 'Offline',
  runningTasks: (n) => `${n} active`,
  nodeSheetTitle: 'Compute Nodes & Agents',
  nodeSheetPocketDesc: 'Chat directly from your phone without a computer. Automatically E2EE-synced to your desktop once signed in.',
  nodeSheetHostsSection: 'Desktop Host Nodes',
  nodeSheetNoHosts: 'No desktop hosts online yet. Enable Host Relay on your Mac or Windows Fugue desktop to remote-control it here.',
  nodeSheetConnectHint: 'Sign in or scan QR to pair desktop host →',
  newSession: 'New Chat',
  newRemoteAgent: 'New Remote Agent',
  composerPlaceholderPocket: 'Message, or hold mic to dictate…',
  composerPlaceholderHost: (host, agent) => `Message ${host} · ${agent}…`,
  composerSteerPlaceholder: 'Steer active run or add constraints live…',
  holdToTalk: 'Hold to Talk',
  releaseToInsert: 'Release to insert',
  slideLeftToCancel: 'Slide left to cancel',
  attachCamera: 'Camera',
  attachPhotos: 'Photos',
  attachFile: 'Code / Doc',
  slashPlan: '/plan Stepwise Plan',
  slashSwarm: '/swarm Multi-Agent',
  slashCompact: '/compact Compact Context',
  effortLabel: 'Effort',
  approvalRequired: 'Tool Permission Required',
  approveOnce: 'Approve Once',
  approveSession: 'Always in Session',
  reject: 'Reject',
  rejectReasonPlaceholder: 'Optional: reason or alternative instruction…',
  choiceRequired: 'Your Input Requested',
  submitSelection: 'Confirm Choice',
  customAnswerHint: 'Or type a custom answer directly in the composer below',
  thinkingSummary: (expanded) => (expanded ? 'Hide reasoning' : 'Reasoned · Tap to expand'),
  toolStepsSummary: (count, expanded) =>
    expanded ? `Hide ${count} tool steps` : `Executed ${count} tool steps`,
  previewArtifact: (title) => `Open Live Canvas · ${title}`,
  planProgress: (done, total) => `Plan ${done}/${total}`,
  swarmSheetTabSwarm: 'Swarm Board',
  swarmSheetTabDiff: 'Code Diffs',
  stopAllSwarm: 'Stop All Workers',
  noActiveSwarm: 'No active /swarm session on this conversation.',
  noDiffsYet: 'No file diffs recorded in this conversation yet.',
  artifactPreviewTab: 'Live Preview',
  artifactSourceTab: 'Source',
  copyCode: 'Copy',
  copied: 'Copied',
  drawerSessions: 'Pocket Sessions',
  drawerProjects: 'Host Projects & Agents',
  drawerAccountGuest: 'Account & 4-Way Sync (Optional)',
  drawerAccountGuestSub: 'Local-first mode · No login required',
  drawerE2eeActive: 'Zero-Knowledge E2EE Sync Active',
  drawerE2eeLocked: 'Tap to unlock E2EE sync passphrase',
  settingsTitle: 'Settings',
  accountTitle: 'Account & Zero-Knowledge Sync',
  accountZeroWallNote: 'Fugue Go works offline & locally without an account. Sign in anytime to remote-control your Mac/Windows hosts and sync via zero-knowledge E2EE.',
  signInWithApple: 'Sign in with Apple',
  continueWithGitHub: 'Continue with GitHub',
  continueWithGoogle: 'Continue with Google',
  emailLoginTitle: 'Email Code or Password',
  emailPlaceholder: 'name@example.com',
  sendCode: 'Send Code',
  codeOrPasswordPlaceholder: '6-digit code or password',
  signInButton: 'Sign In & Connect',
  advancedServerToggle: 'Advanced: Self-Hosted Server & Desktop QR Pairing',
  serverUrlLabel: 'Sync & Relay Server URL',
  scanDesktopQr: 'Scan Desktop Pairing QR',
  pasteQrLinkPlaceholder: 'Or paste fugue://pair?... pairing link',
  connectQrButton: 'Pair Device',
  e2eeSectionTitle: 'Zero-Knowledge E2EE',
  e2eeZeroKnowledgeDesc: 'Your master passphrase derives a 256-bit AES-GCM key locally via PBKDF2-SHA-256 (210,000 iterations). Cloud servers never see plaintext keys, skills, memory, or chats.',
  e2eePassphrasePlaceholder: 'Enter master sync passphrase (min 4 chars)',
  unlockAndSync: 'Unlock & Merge 4-Way Sync',
  syncNow: 'Sync Now',
  keyFingerprintLabel: 'Key Fingerprint (verify with desktop)',
  signOut: 'Sign Out',
  directKeysSection: 'Pocket Direct API Keys',
  apiKeyPlaceholder: 'Paste API Key (stored in device keystore)',
  saveKey: 'Save',
  clearKey: 'Clear',
  skillsAndMemorySection: 'Global Skills & Persistent Memory',
  globalMemoryLabel: 'Global MEMORY.md Directives',
  globalMemoryPlaceholder: 'Persistent architecture rules, tone preferences, or workflow habits…',
  saveMemory: 'Save Memory',
  appearanceSection: 'Appearance, Language & Push',
  themeSystem: 'System',
  themeDark: 'Dark',
  themeLight: 'Light',
  langSystem: 'System',
  langZh: '简体中文',
  langEn: 'English',
  hapticsLabel: 'Tactile Haptics',
  pushApprovalsLabel: 'Lock-Screen Tool Approval Alerts',
  pushCompletedLabel: 'Background Run Completion Alerts',
  pushSwarmLabel: 'Swarm Blocker Alerts',
  emptyPocketTitle: 'Think anywhere, zero friction',
  emptyPocketSub: 'Stream directly with your own keys, sketch interactive HTML/SVG canvases, and hand off seamlessly to your desktop.',
  emptyHostTitle: (host) => `Connected to ${host}`,
  emptyHostSub: 'Orchestrate Claude Code, Codex, Gemini CLI, or Fugue Native directly against your desktop repositories.',
  quickKeyBannerTitle: 'Add an API key for Pocket Direct, or sign in to sync desktop keys',
  quickKeyConfigureCta: 'Configure →',
  reconnectingRelay: 'Connection interrupted — reconnecting to host relay…',
  close: 'Close',
  back: 'Back'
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
