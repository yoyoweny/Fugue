import type {
  AcpAgentDescriptor,
  AcpSessionHandleState,
  AgentEngineType,
  AgentInstanceSummary,
  AgentPlanSnapshot,
  BridgeStatusSummary,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudConnectionStatus,
  ExecutionMode,
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  ModelProfile,
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  ProviderModelConfigItem,
  ReasoningEffortLevel,
  SessionExtractFileAttachmentRpcParams,
  SessionExtractFileAttachmentRpcResult,
  UserChoiceAnswer,
  WorkspaceIsolationMode,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type { SweetSpotGaugeMetrics } from '../../state/inspector-metrics';
import type {
  AgentHistoryPaginationState,
  ArtifactPreviewLanguage,
  ChatTurnMessage,
  MultiAgentDiffCard,
  PendingToolApproval,
  PendingUserChoice,
  QueuedFollowupItem,
  ResolvedUserChoice,
  TurnVersionGroup
} from '../../state/workbench-types';
import type {
  AcpPresetHealthView,
  AcpScanSummary,
  AgentRunActivity,
  NewChatDraftState,
  PersistedUnsentAttachments,
  RemoteExecutionTarget,
  SendShortcutPreference,
  UpdateAgentConfigPatch
} from '../../state/workbench-store';
import type { ComposerChipState } from '../chat/composer/composer-chips-types';

export const DEFAULT_VISIBLE_MESSAGE_WINDOW = 80;

export type StageViewState = 'cold-empty' | 'ready-draft' | 'active-thread';

/**
 * Resolves the strict 3-state main stage machine per `desktop-v1-spec.zh-CN.md` §3.2:
 * - State 1 (Cold Empty): zero enabled models/engines and zero messages
 * - State 2 (Ready Draft): ready to chat, 0 messages (draft or fresh conversation)
 * - State 3 (Active Thread): 1+ messages in the conversation
 */
export function resolveStageViewState(params: {
  hasAnyActiveModel: boolean;
  messagesCount: number;
  isDraftMode: boolean;
}): StageViewState {
  if (params.messagesCount > 0) {
    return 'active-thread';
  }
  if (!params.hasAnyActiveModel) {
    return 'cold-empty';
  }
  return 'ready-draft';
}

export interface ChatStageProps {
  locale: EffectiveLocale;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft?: NewChatDraftState | null;
  projects?: readonly ProjectWorkspace[];
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading?: boolean;
  workspaceTree?: readonly WorkspaceTreeEntry[];
  onRequestWorkspaceTree?: () => void;
  allAgents?: readonly AgentInstanceSummary[];
  projectAgents: readonly AgentInstanceSummary[];
  enabledModels: readonly ProviderModelConfigItem[];
  enabledBridges: readonly BridgeStatusSummary[];
  acpAgents?: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  acpHandleState?: AcpSessionHandleState;
  acpScanning?: boolean;
  acpScanSummary?: AcpScanSummary | null;
  onScanLocalAgents?: () => void;
  onConfigureAcpAgent?: (id: string) => void;
  cloudStatus?: CloudConnectionStatus;
  activeRemoteTarget?: RemoteExecutionTarget | null;
  onRemoteTargetChange?: (composerKey: string, target: RemoteExecutionTarget | null) => void;
  models: readonly ModelProfile[];
  sendShortcut: SendShortcutPreference;
  reasoningEffort: ReasoningEffortLevel;
  permissionPolicy?: ExecutionPermissionPolicy;
  permissionMode?: ExecutionPermissionMode;
  executionMode?: ExecutionMode;
  onChangeExecutionMode?: (mode: ExecutionMode) => void;
  defaultDirectoryScope?: string;
  defaultExpandThinking?: boolean;
  showProjectionHint?: boolean;
  labsSwarmEnabled?: boolean;
  developerDiagnosticsEnabled?: boolean;
  pendingComposerInsert?: {
    agentId: string;
    text: string;
    nonce: number;
    mode?: 'append' | 'replace' | 'chip';
    images?: ChatImageAttachment[];
    fileAttachments?: ChatFileAttachment[];
    referencedPeerAgentIds?: string[];
    peerAgentId?: string;
    workspaceFilePath?: string;
    quoteText?: string;
  } | null;
  onConsumeComposerInsert?: () => void;
  previousDraft?: string;
  onRestorePreviousDraft?: () => void;
  onDismissPreviousDraft?: () => void;
  composerFocusNonce?: number;
  latestGauge?: SweetSpotGaugeMetrics;
  messages: readonly ChatTurnMessage[];
  activeActivity?: AgentRunActivity;
  diffs: readonly MultiAgentDiffCard[];
  approvals: readonly PendingToolApproval[];
  pendingChoices?: readonly PendingUserChoice[];
  resolvedChoices?: readonly ResolvedUserChoice[];
  activePlan?: AgentPlanSnapshot | null;
  onApprovePlan?: () => void | Promise<void>;
  onRevisePlan?: () => void;
  onDismissPlan?: () => void;
  onCompactSession?: (focus?: string) => void | Promise<void>;
  onPreviewArtifact?: (lang: ArtifactPreviewLanguage, code: string) => void;
  onExtractFileAttachment?: (
    params: SessionExtractFileAttachmentRpcParams
  ) => Promise<SessionExtractFileAttachmentRpcResult | null>;
  initialScrollTop?: number;
  onScrollTopChange?: (agentId: string, scrollTop: number) => void;
  persistedDraftsByKey?: Readonly<Record<string, string>>;
  persistedAttachmentsByKey?: Readonly<Record<string, PersistedUnsentAttachments>>;
  persistedChipsByKey?: Readonly<Record<string, ComposerChipState>>;
  onPersistDraft?: (composerKey: string, text: string) => void;
  onPersistAttachments?: (composerKey: string, next: PersistedUnsentAttachments) => void;
  onPersistChips?: (composerKey: string, next: ComposerChipState | null) => void;
  onSubmitChoice?: (callIdOrScopedKey: string, answer: UserChoiceAnswer) => void | Promise<void>;
  swarmMode?: boolean;
  onToggleSwarmMode?: () => void;
  onSendPrompt: (
    prompt: string,
    attachments?: readonly ChatImageAttachment[],
    fileAttachments?: readonly ChatFileAttachment[],
    referencedPeerAgentIds?: readonly string[]
  ) => void | Promise<void>;
  historyPagination?: AgentHistoryPaginationState;
  onLoadOlderMessages?: () => Promise<number> | void;
  queuedFollowups?: readonly QueuedFollowupItem[];
  onEnqueueMidRunFollowup?: (input: {
    text: string;
    attachments?: readonly ChatImageAttachment[];
    fileAttachments?: readonly ChatFileAttachment[];
    referencedPeerAgentIds?: readonly string[];
  }) => void;
  onSteerQueuedFollowup?: (itemId: string) => void;
  onEditQueuedFollowup?: (itemId: string) => void;
  turnVersionsByKey?: Readonly<Record<string, TurnVersionGroup>>;
  onRetryWithEngine?: (
    assistantMessageId: string,
    targetEngineType: AgentEngineType,
    targetModelId: string,
    targetProviderId?: string
  ) => void;
  onSelectTurnVersion?: (versionKey: string, nextIndex: number) => void;
  lastPeerJumpBack?: { fromAgentId: string; fromDisplayName: string; toAgentId: string } | null;
  onJumpToPeerAgent?: (peerAgentId: string) => void;
  onDismissPeerJumpBack?: () => void;
  onRetryFailedMessage?: (errorMsgId: string, prompt: string) => void | Promise<void>;
  onAbortRun?: (agentId: string) => void;
  onForkFromMessage?: (
    messageId: string,
    meta?: { lastMessageId?: string; runId?: string }
  ) => void | Promise<void>;
  onRewindToMessage?: (
    messageId: string,
    currentUnsentDraft?: string,
    options?: { restoreFiles?: boolean }
  ) => void | Promise<void>;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onResolveApproval: (
    callIdOrScopedKey: string,
    approved: boolean,
    feedback?: string,
    rememberForSession?: boolean,
    allowDirectoryScope?: string
  ) => void;
  onSelectAgent: (agentId: string) => void;
  onOpenSettings: () => void;
  onOpenAccountSync?: () => void;
  onOpenPermissionSettings?: () => void;
  onOpenInspector: () => void;
  onNewStandaloneChat: () => void;
  onUpdateAgentConfig: (agentId: string, patch: UpdateAgentConfigPatch) => Promise<void>;
  onChangePermissionMode?: (mode: ExecutionPermissionMode) => void;
  onDraftProjectChange?: (projectId: string | null) => void;
  onDraftAddProject?: () => void;
  onDraftBranchChange?: (branch: string | null) => void;
  onDraftIsolationChange?: (mode: WorkspaceIsolationMode) => void;
  onDraftModelChange?: (
    engineType: AgentEngineType,
    modelId: string,
    providerId?: string
  ) => void;
  onDraftEffortChange?: (effort: ReasoningEffortLevel) => void;
  onDraftAcpConfigOptionChange?: (
    engineType: AgentEngineType,
    configId: string,
    value: string,
    targetModelId?: string,
    maybeEffort?: ReasoningEffortLevel
  ) => void;
}

export interface BuildGroupedModelSelectorOptionsInput {
  locale: EffectiveLocale;
  acpAgents?: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  enabledBridges: readonly BridgeStatusSummary[];
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  cloudStatus?: CloudConnectionStatus;
  effectiveEngineType: AgentEngineType;
  effectiveModelId: string;
  activeRemoteTarget?: RemoteExecutionTarget | null;
}
