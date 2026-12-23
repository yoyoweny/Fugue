import type { PeerCollabCapability } from '@fugue/protocol';
import type React from 'react';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  HapticsIntensity,
  MobileChatMessage,
  MobileReferencedPeerSnapshot,
  QueuedMobilePrompt,
  ReasoningEffortLevel,
  RetractedQueueAssets,
  SwarmSessionSnapshot,
  UserChoiceRequest,
  VoiceEngineMode,
  VoiceLanguageMode,
  VoiceTriggerMode
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import type { StudioPalette } from '../../theme/monochrome-studio';
import type { VoiceSttCredentials } from '../../utils/native-bridge';
import type { PastedTextSnippet, QuotedMessageContext } from './paste-snippet-model';
import type { PeerReferenceCandidate, ReferencedPeerChip } from './peer-mention-model';
import type { WideComposerToolbarModel } from './wide-composer-model';

export type ExternalComposerInsertCommand =
  | { seq: number; kind: 'peer'; candidate: PeerReferenceCandidate }
  | { seq: number; kind: 'file'; filePath: string; fileName: string; textContent?: string };

export interface MobileComposerProps {
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  hapticsIntensity?: HapticsIntensity;
  voiceEngine?: VoiceEngineMode;
  voiceLanguage?: VoiceLanguageMode;
  voiceTriggerMode?: VoiceTriggerMode;
  activeTargetKey?: string;
  draftText: string;
  isRunning: boolean;
  isPocketMode: boolean;
  activeHostName?: string;
  activeMessages: readonly MobileChatMessage[];
  activeSwarm?: SwarmSessionSnapshot | null;
  queuedPrompts: readonly QueuedMobilePrompt[];
  pendingChoice?: UserChoiceRequest;
  readonlySetupMode?: boolean;
  isUnconfigured?: boolean;
  isWideComposer?: boolean;
  wideToolbarModel?: WideComposerToolbarModel;
  sendCommandSeq?: number;
  steerCommandSeq?: number;
  externalInsertCommand?: ExternalComposerInsertCommand | null;
  activeQuote?: QuotedMessageContext | null;
  peerCandidates?: readonly PeerReferenceCandidate[];
  activePeerCapability?: PeerCollabCapability;
  initialPeerChips?: readonly ReferencedPeerChip[];
  initialPastedSnippets?: readonly PastedTextSnippet[];
  onClearQuote?: () => void;
  onConsumeRetractedAssets?: () => RetractedQueueAssets | null;
  contextPillLabel?: string;
  contextPillOnlineDot?: boolean;
  sttCredentials?: VoiceSttCredentials;
  bottomInset: number;
  dockedTray?: React.ReactNode;
  offlinePocketBannerText?: string;
  summaryHandoffNotice?: { id: string; text: string } | null;
  onDismissSummaryHandoff?: (id: string) => void;
  onChangeDraft: (text: string) => void;
  onOpenModelSheet?: () => void;
  onOpenModelSheetSegment?: (segment: 'models' | 'computers') => void;
  onSelectReasoningEffort?: (effort: ReasoningEffortLevel) => void;
  onOpenAddModel?: () => void;
  onSend: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[],
    referencedPeerAgentIds?: string[],
    referencedPeers?: MobileReferencedPeerSnapshot[]
  ) => void;
  onSteerSend?: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[],
    referencedPeerAgentIds?: string[],
    referencedPeers?: MobileReferencedPeerSnapshot[]
  ) => void;
  onSubmitChoiceCustomAnswer?: (choice: UserChoiceRequest, customText: string) => void;
  onStop: () => void;
  onSendQueuedNow: (queueId: string) => void;
  onConvertQueuedToSteer: (queueId: string) => void;
  onRetractQueued: (queueId: string) => void;
  onOpenSwarmBoard?: () => void;
  onPressLiveActivity?: () => void;
  onPressReadonlySetup?: () => void;
  onUnconfiguredSendAttempt?: () => void;
}
