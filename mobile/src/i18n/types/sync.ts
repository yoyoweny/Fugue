export interface MobileSyncStrings {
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

  // v0.8.4 App Store Compliance: Account Deletion
  deleteAccountCta: string;
  deleteAccountFootnote: string;
  deleteAccountConfirmTitle: string;
  deleteAccountConfirmMessage: (email: string) => string;
  deleteAccountConfirmAction: string;
  deletingAccountStatus: string;
}
