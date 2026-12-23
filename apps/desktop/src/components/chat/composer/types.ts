import type { RefObject } from 'react';
import type {
  AcpAgentDescriptor,
  AcpSessionHandleState,
  AgentEngineType,
  AgentInstanceSummary,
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
  WorkspaceIsolationMode,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import type { SweetSpotGaugeMetrics } from '../../../state/inspector-metrics';
import type {
  AcpPresetHealthView,
  NewChatDraftState,
  RemoteExecutionTarget,
  ResolvedThinkingCapability,
  SendShortcutPreference,
  UpdateAgentConfigPatch
} from '../../../state/workbench-store';
import type { SelectMenuOption } from '../../ui/SelectMenu';
import type {
  ComposerChipState,
  PastedSnippetChipItem,
  PeerDragPayload,
  WorkspaceFileDragPayload
} from './composer-chips-types';

export interface ChatComposerProps {
  locale: EffectiveLocale;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (next: string) => void;
  attachments: readonly ChatImageAttachment[];
  onAttachmentsChange: (
    next:
      | ChatImageAttachment[]
      | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])
  ) => void;
  fileAttachments?: readonly ChatFileAttachment[];
  onFileAttachmentsChange?: (
    next:
      | ChatFileAttachment[]
      | ((prev: ChatFileAttachment[]) => ChatFileAttachment[])
  ) => void;
  onExtractFileAttachment?: (
    params: SessionExtractFileAttachmentRpcParams
  ) => Promise<SessionExtractFileAttachmentRpcResult | null>;
  onPickNativeAttachments?: () => Promise<boolean> | boolean;
  onCompactSession?: () => void | Promise<void>;
  peerAgents?: readonly AgentInstanceSummary[];
  previousDraft?: string;
  onRestorePreviousDraft?: () => void;
  onDismissPreviousDraft?: () => void;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft: NewChatDraftState | null;
  isDraftMode: boolean;
  isInProject: boolean;
  hasAnyActiveModel: boolean;
  activeModelVisionSupported?: boolean;
  projects: readonly ProjectWorkspace[];
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading: boolean;
  workspaceTree?: readonly WorkspaceTreeEntry[];
  onRequestWorkspaceTree?: () => void;
  messagesCount: number;
  sendShortcut: SendShortcutPreference;
  isWorking: boolean;
  isAwaitingApproval: boolean;
  activeAgentPendingApprovalsCount: number;
  pendingChoicesCount: number;
  isSendBlocked: boolean;
  showProjectionHint: boolean;
  summaryHandoffNotice?: { id: string; text: string } | null;
  onDismissSummaryHandoffNotice?: (id: string) => void;
  engineSwitchNotice?: string | null;
  submitError: string | null;
  onSubmitErrorChange: (next: string | null) => void;
  latestGauge?: SweetSpotGaugeMetrics;
  effectiveEngineType: AgentEngineType;
  effectiveModelId: string;
  acpAgents: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  acpHandleState?: AcpSessionHandleState;
  enabledBridges: readonly BridgeStatusSummary[];
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  cloudStatus?: CloudConnectionStatus;
  activeRemoteTarget?: RemoteExecutionTarget | null;
  currentSelectorValue: string;
  modelSelectorOptions: readonly SelectMenuOption<string>[];
  thinkingCapability: ResolvedThinkingCapability;
  validEffortValue: ReasoningEffortLevel;
  availableEffortOptions: readonly ReasoningEffortLevel[];
  effortSelectorOptions: readonly SelectMenuOption<ReasoningEffortLevel>[];
  resolvedPolicy?: ExecutionPermissionPolicy;
  effectivePermissionMode?: ExecutionPermissionMode;
  executionMode?: ExecutionMode;
  onChangeExecutionMode?: (mode: ExecutionMode) => void;
  swarmMode: boolean;
  labsSwarmEnabled?: boolean;
  developerDiagnosticsEnabled?: boolean;
  onToggleSwarmMode?: () => void;
  chips?: ComposerChipState;
  highlightedPeerId?: string | null;
  onAddPeerChip?: (peer: PeerDragPayload) => void;
  onAddFilePathChip?: (file: WorkspaceFileDragPayload) => void;
  onAddPastedSnippet?: (text: string, lineCount: number, charCount: number) => void;
  onRemovePeerChip?: (agentId: string) => void;
  onRemoveFilePathChip?: (path: string) => void;
  onRemoveQuoteChip?: (id: string) => void;
  onRemovePastedSnippet?: (id: string) => void;
  onExpandPastedSnippet?: (snippet: PastedSnippetChipItem) => void;
  onRemoveLastChip?: () => void;
  onSubmit: (options?: { forceSteer?: boolean }) => void;
  onAbortRun?: (agentId: string) => void;
  onOpenSettings: () => void;
  onOpenPermissionSettings?: () => void;
  onOpenInspector: () => void;
  onNewStandaloneChat: () => void;
  onModelSelectionChange: (encoded: string) => void;
  onSelectEngineModel: (
    engineType: AgentEngineType,
    modelId: string,
    providerId?: string
  ) => void;
  onSelectAcpConfigOption?: (
    engineType: AgentEngineType,
    configId: string,
    value: string,
    category?: string,
    targetModelId?: string
  ) => void;
  onEffortChange: (effort: ReasoningEffortLevel) => void;
  onPermissionModeChange?: (mode: ExecutionPermissionMode) => void;
  onUpdateAgentConfig?: (agentId: string, patch: UpdateAgentConfigPatch) => Promise<void>;
  onDraftProjectChange?: (projectId: string | null) => void;
  onDraftAddProject?: () => void;
  onDraftBranchChange?: (branch: string | null) => void;
  onDraftIsolationChange?: (mode: WorkspaceIsolationMode) => void;
}
