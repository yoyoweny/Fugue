import type { MobileSyncStrings } from '../types/sync';

export const EN_US_SYNC: MobileSyncStrings = {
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
  voiceOpenSettingsCta: 'Open Settings',
  voiceNeedsProviderHint: 'System speech unavailable — add OpenAI or Gemini for cloud transcription',
  voiceAddModelCta: 'Add model',
  voiceTranscribeFailed: 'Could not transcribe audio — try again',

  // v0.8.4 App Store Compliance: Account Deletion
  deleteAccountCta: 'Delete Account',
  deleteAccountFootnote:
    'Permanently deletes your cloud account and synced data, and wipes all local account caches.',
  deleteAccountConfirmTitle: 'Delete account permanently?',
  deleteAccountConfirmMessage: (email) =>
    `Account ${email}, all cloud-synced threads, encrypted secrets, and paired devices will be permanently erased and local caches wiped. This cannot be undone.`,
  deleteAccountConfirmAction: 'Delete Account Permanently',
  deletingAccountStatus: 'Deleting account…'
};
