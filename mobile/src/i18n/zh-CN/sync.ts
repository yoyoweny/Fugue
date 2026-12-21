import type { MobileSyncStrings } from '../types/sync';

export const ZH_CN_SYNC: MobileSyncStrings = {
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
  voiceOpenSettingsCta: '前往设置',
  voiceNeedsProviderHint: '系统语音服务暂不可用，添加 OpenAI / Gemini 模型即可云端转文字',
  voiceAddModelCta: '添加模型',
  voiceTranscribeFailed: '未能识别到清晰语音，请重试',

  // v0.8.4 App Store Compliance: Account Deletion
  deleteAccountCta: '永久注销账号',
  deleteAccountFootnote: '注销将从服务器永久删除云端账号与同步记录，并清除本机缓存，操作不可撤销。',
  deleteAccountConfirmTitle: '确认永久注销账号？',
  deleteAccountConfirmMessage: (email) =>
    `账号 ${email} 及全部云端同步对话、密钥与设备绑定将被永久清除，本机缓存也将一并清空，且无法恢复。`,
  deleteAccountConfirmAction: '确认注销账号',
  deletingAccountStatus: '正在注销账号…'
};
