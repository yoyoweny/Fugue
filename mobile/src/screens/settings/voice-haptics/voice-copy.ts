import type { ResolvedMobileLocale } from '../../../i18n/mobile-i18n';

export interface VoiceHapticsCopy {
  dictationSectionTitle: string; engineLabel: string; engineAuto: string; engineSystem: string; engineCloud: string;
  engineStatusReady: string; engineStatusKeyNeeded: string; engineSystemFallbackNote: string; engineCloudNote: string;
  languageLabel: string; langSystem: string; langZh: string; langEn: string; langAuto: string;
  triggerLabel: string; triggerHold: string; triggerTap: string;
  micPermissionLabel: string; micStatusGranted: string; micStatusDenied: string; micStatusUndetermined: string;
  micActionEnable: string; micActionOpenSettings: string;
  testBarIdleTitle: string; testBarIdleHint: string; testBarListening: string; testBarTranscribing: string;
  testBarStopCta: string; testBarClearCta: string; testBarNoSpeech: string; testBarCloudKeyMissing: string; testBarFailed: string;
  hapticsSectionTitle: string; hapticsToggleLabel: string; hapticsToggleNote: string; hapticsIntensityLabel: string;
  intensityOff: string; intensityLight: string; intensityMedium: string; intensityStrong: string;
  notificationsSectionTitle: string; notifApprovalsTitle: string; notifApprovalsNote: string;
  notifCompletedTitle: string; notifCompletedNote: string; notifOfflineTitle: string; notifOfflineNote: string;
}

const ZH_COPY: VoiceHapticsCopy = {
  dictationSectionTitle: '语音口述',
  engineLabel: '识别引擎',
  engineAuto: '自动（推荐）',
  engineSystem: '系统语音',
  engineCloud: '云端转写（Whisper / Gemini）',
  engineStatusReady: '已就绪',
  engineStatusKeyNeeded: '需配置 OpenAI 或 Gemini 密钥',
  engineSystemFallbackNote: '当前设备系统语音不可用，已自动无缝回退至云端转写。',
  engineCloudNote: '云端转写使用你在「模型」中配置的 OpenAI Whisper 或 Gemini 密钥。',
  languageLabel: '口述语言',
  langSystem: '跟随应用',
  langZh: '简体中文',
  langEn: 'English',
  langAuto: '自动识别',
  triggerLabel: '触发方式',
  triggerHold: '长按说话（松手结束）',
  triggerTap: '点按切换（再点结束）',
  micPermissionLabel: '麦克风权限',
  micStatusGranted: '已开启',
  micStatusDenied: '已拒绝',
  micStatusUndetermined: '未授权',
  micActionEnable: '开启麦克风',
  micActionOpenSettings: '前往系统设置',
  testBarIdleTitle: '点击测试麦克风与转写',
  testBarIdleHint: '实时检测声压波形与流式识别回显',
  testBarListening: '正在聆听… 再点结束',
  testBarTranscribing: '正在转写…',
  testBarStopCta: '结束',
  testBarClearCta: '清空',
  testBarNoSpeech: '未检测到清晰语音，请靠近麦克风重试。',
  testBarCloudKeyMissing: '请先在「模型」中添加 OpenAI 或 Gemini 密钥。',
  testBarFailed: '语音识别暂时不可用，请稍后重试。',
  hapticsSectionTitle: '触觉反馈',
  hapticsToggleLabel: '触觉反馈',
  hapticsToggleNote: '覆盖审批确认、发送、语音起止与滑动操作',
  hapticsIntensityLabel: '反馈强度',
  intensityOff: '关闭',
  intensityLight: '轻柔',
  intensityMedium: '适中',
  intensityStrong: '强劲',
  notificationsSectionTitle: '通知提醒',
  notifApprovalsTitle: '待审批请求',
  notifApprovalsNote: '高优先级推送唤醒，及时处理敏感操作确认',
  notifCompletedTitle: '长任务完成',
  notifCompletedNote: '后台任务执行完毕时发送完成提醒',
  notifOfflineTitle: '电脑离线提醒',
  notifOfflineNote: '已连接的电脑意外断开连接时提醒'
};

const EN_COPY: VoiceHapticsCopy = {
  dictationSectionTitle: 'Voice Dictation',
  engineLabel: 'Recognition Engine',
  engineAuto: 'Auto (Recommended)',
  engineSystem: 'System Speech',
  engineCloud: 'Cloud STT (Whisper / Gemini)',
  engineStatusReady: 'Ready',
  engineStatusKeyNeeded: 'OpenAI or Gemini key needed',
  engineSystemFallbackNote: 'System speech unavailable; automatically falling back to cloud STT.',
  engineCloudNote: 'Cloud STT uses the OpenAI Whisper or Gemini key configured under Models.',
  languageLabel: 'Dictation Language',
  langSystem: 'Follow App',
  langZh: '简体中文',
  langEn: 'English',
  langAuto: 'Auto Detect',
  triggerLabel: 'Trigger Mode',
  triggerHold: 'Hold to Talk (Release)',
  triggerTap: 'Tap to Toggle',
  micPermissionLabel: 'Microphone Access',
  micStatusGranted: 'Granted',
  micStatusDenied: 'Denied',
  micStatusUndetermined: 'Not Granted',
  micActionEnable: 'Enable Microphone',
  micActionOpenSettings: 'Open Settings',
  testBarIdleTitle: 'Tap to Test Microphone & Dictation',
  testBarIdleHint: 'Verify live input level meter and streaming transcript',
  testBarListening: 'Listening… Tap to finish',
  testBarTranscribing: 'Transcribing…',
  testBarStopCta: 'Stop',
  testBarClearCta: 'Clear',
  testBarNoSpeech: 'No clear speech detected. Speak closer to the mic.',
  testBarCloudKeyMissing: 'Add an OpenAI or Gemini key in Models first.',
  testBarFailed: 'Speech recognition is temporarily unavailable.',
  hapticsSectionTitle: 'Haptics',
  hapticsToggleLabel: 'Haptic Feedback',
  hapticsToggleNote: 'Tactile feedback for approvals, send, dictation, and swipes',
  hapticsIntensityLabel: 'Intensity',
  intensityOff: 'Off',
  intensityLight: 'Light',
  intensityMedium: 'Medium',
  intensityStrong: 'Strong',
  notificationsSectionTitle: 'Notifications',
  notifApprovalsTitle: 'Pending Approvals',
  notifApprovalsNote: 'High-priority alerts when actions await approval',
  notifCompletedTitle: 'Long Task Completed',
  notifCompletedNote: 'Notify when a background run finishes',
  notifOfflineTitle: 'Computer Offline Alert',
  notifOfflineNote: 'Notify when a paired computer disconnects'
};

export const resolveVoiceHapticsCopy = (locale: ResolvedMobileLocale): VoiceHapticsCopy =>
  locale === 'zh-CN' ? ZH_COPY : EN_COPY;
