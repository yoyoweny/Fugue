import type {
  AgentEngineType,
  AgentInstanceSummary,
  AnchoredStateCard,
  BlackboardTask,
  BoardMessage,
  BridgeStatusSummary,
  ChatFileAttachment,
  ChatImageAttachment,
  CollabGroup,
  CollabGroupMember,
  ContextProjectionTelemetry,
  ExecutionPermissionPolicy,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  MessageOriginEngineType,
  ModelProfile,
  PeerHandoffMetadata,
  PeerOriginMetadata,
  PersistedHandoffSummary,
  PersistedToolStep,
  ProjectWorkspace,
  ProviderCredentialStatus,
  ProviderModelConfigItem,
  RedactedRequestSnapshot,
  ReferencedPeerSnapshot,
  TokenUsage,
  UserChoiceOption
} from '@fugue/protocol';

export type WorkbenchTabId = 'chat' | 'collab' | 'knowledge' | 'models';

export type RightPanelTabId =
  | 'diff'
  | 'files'
  | 'terminal'
  | 'side-chat'
  | 'preview'
  | 'artifact'
  | 'inspector'
  | 'swarm';

export type WorkbenchPaneTabKind =
  | 'new-tab'
  | 'files'
  | 'terminal'
  | 'diff'
  | 'browser'
  | 'artifact'
  | 'subchat'
  | 'swarm'
  | 'inspector';

export type ArtifactPreviewLanguage = 'html' | 'svg' | 'mermaid';

export interface WorkbenchPaneTab {
  id: string;
  kind: WorkbenchPaneTabKind;
  title: string;
  filePath?: string;
  scrollLine?: number;
  url?: string;
  ptySessionId?: string;
  artifactLang?: ArtifactPreviewLanguage;
  artifactCode?: string;
  createdAt: number;
}

export interface OpenWorkbenchTabSpec {
  kind: WorkbenchPaneTabKind;
  title?: string;
  filePath?: string;
  scrollLine?: number;
  url?: string;
  ptySessionId?: string;
  artifactLang?: ArtifactPreviewLanguage;
  artifactCode?: string;
  id?: string;
  reuseSingleton?: boolean;
}

export interface PendingUserChoice {
  callId: string;
  /** Scoped composite key (`${projectId}:${agentId}:${runId}:${callId}`) preventing cross-turn/agent collisions. */
  scopedKey?: string;
  projectId: string;
  agentId: string;
  runId: string;
  question: string;
  options: UserChoiceOption[];
  allowMultiple: boolean;
  allowCustomInput: boolean;
  requestedAt: number;
}

export interface ResolvedUserChoice {
  callId: string;
  /** Scoped composite key (`${projectId}:${agentId}:${runId}:${callId}`) preventing cross-turn/agent collisions. */
  scopedKey?: string;
  runId?: string;
  projectId: string;
  agentId: string;
  question: string;
  options: UserChoiceOption[];
  selectedOptionIds: string[];
  selectedLabels: string[];
  customText?: string;
  cancelled?: boolean;
  resolvedAt: number;
}

export interface SideChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  modelId?: string;
  createdAt: number;
}

export interface BridgeFallbackNotice {
  fromEngine: Exclude<AgentEngineType, 'native'>;
  toModelId: string;
  reason: 'quota_exhausted' | 'rate_limited' | 'unavailable' | 'error';
  detail: string;
}

export interface ChatTurnMessage {
  id: string;
  /** Final message/turn ID when multiple turns of one run merged into a single bubble (used as fork cutoff). */
  lastMessageId?: string;
  agentId: string;
  projectId: string;
  runId?: string;
  modelId?: string;
  /** Engine that produced this reply (`acp:dsh`, `acp:codex`, `native`, etc.). */
  originEngineType?: MessageOriginEngineType;
  /** Persisted cross-engine/model handoff metadata for inline dividers & summary strips. */
  handoffSummary?: PersistedHandoffSummary;
  /** Optional structured peer-agent collaboration handoff metadata (outgoing or incoming). */
  peerHandoff?: PeerHandoffMetadata;
  /** Optional structured peer origin header metadata when this user message arrived from another agent. */
  peerOrigin?: PeerOriginMetadata;
  /** Optional snapshots of peer agents explicitly referenced via drag-drop or `@` mention on this user turn. */
  referencedPeers?: ReferencedPeerSnapshot[];
  role: 'user' | 'assistant' | 'system';
  kind?: 'chat' | 'bridge_fallback' | 'error' | 'aborted';
  turn: number;
  thinking?: string;
  text: string;
  /** Optional multimodal image attachments submitted with user turns. */
  attachments?: ChatImageAttachment[];
  /** Optional extracted text/code/document attachments submitted with user turns. */
  fileAttachments?: ChatFileAttachment[];
  /** True when a pre-turn workspace file checkpoint exists for file restoration on rewind. */
  hasCheckpoint?: boolean;
  toolSteps?: PersistedToolStep[];
  streaming?: boolean;
  fallbackNotice?: BridgeFallbackNotice;
  errorDetail?: string;
  isCredentialError?: boolean;
  errorCode?: 'missing_key' | 'auth_rejected' | 'generic';
  failedPrompt?: string;
  /** Subtle muted note when a user-aborted engine retry smoothly restored the prior reply. */
  retryCancelNote?: boolean;
  /** Optional target engine/model metadata when an engine retry failed before emitting output. */
  retryFailedTarget?: {
    engineType: AgentEngineType;
    modelId: string;
    providerId?: string;
  };
  createdAt: number;
}

export interface MultiAgentDiffCard {
  id: string;
  projectId: string;
  agentId: string;
  agentLabel: string;
  branchName?: string;
  filePath: string;
  toolName: string;
  summary: string;
  diffPreview: string;
  additions: number;
  deletions: number;
  timestamp: number;
}

export interface PendingToolApproval {
  callId: string;
  /** Scoped composite key (`${projectId}:${agentId}:${runId}:${callId}`) preventing cross-turn/agent collisions. */
  scopedKey?: string;
  projectId: string;
  agentId: string;
  runId: string;
  toolName: string;
  args: Record<string, unknown>;
  requestedAt: number;
  status: 'pending' | 'approved' | 'rejected';
  feedback?: string;
  allowDirectoryScope?: string;
}

export interface InspectorTurnTelemetry {
  id: string;
  projectId: string;
  agentId: string;
  runId?: string;
  turn: number;
  modelId: string;
  estimatedInputTokens: number;
  calibrationFactor: number;
  effectiveContextLimit: number;
  triggerThreshold: number;
  cacheBreakpoints: number[];
  requestSnapshot?: RedactedRequestSnapshot;
  projection?: ContextProjectionTelemetry;
  usage?: TokenUsage;
  stopReason?: string;
  ttftMs?: number;
  totalLatencyMs?: number;
  timestamp: number;
}

export interface InspectorCompactionRecord {
  id: string;
  projectId: string;
  agentId: string;
  beforeTokens: number;
  afterTokens: number;
  previousStateCard?: AnchoredStateCard;
  stateCard: AnchoredStateCard;
  timestamp: number;
}

export interface KnowledgeDocumentExcerpt {
  docId: string;
  sectionId: string;
  sectionPath: string;
  lines: Array<{ lineNumber: number; content: string }>;
}

export interface AgentHistoryPaginationState {
  hasMore: boolean;
  loadingMore?: boolean;
  totalMessageCount?: number;
  oldestMessageId?: string;
}

export interface QueuedFollowupItem {
  id: string;
  text: string;
  attachments?: ChatImageAttachment[];
  fileAttachments?: ChatFileAttachment[];
  referencedPeerAgentIds?: string[];
  createdAt: number;
}

export interface TurnVersionSnapshot {
  id: string;
  text: string;
  thinking?: string;
  toolSteps?: PersistedToolStep[];
  modelId?: string;
  originEngineType?: MessageOriginEngineType;
  createdAt: number;
}

export interface TurnVersionGroup {
  versions: TurnVersionSnapshot[];
  activeIndex: number;
}

export interface WorkbenchDataset {
  projects: ProjectWorkspace[];
  agents: AgentInstanceSummary[];
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  tasks: BlackboardTask[];
  boardMessages: BoardMessage[];
  messages: ChatTurnMessage[];
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
  models: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  providerCredentials: ProviderCredentialStatus[];
  bridgeStatuses: BridgeStatusSummary[];
  permissionPolicy: ExecutionPermissionPolicy;
  kbCollections: KnowledgeCollection[];
  kbDocuments: KnowledgeDocumentMeta[];
  kbExcerpts: Record<string, KnowledgeDocumentExcerpt>;
  inspectorTurns: InspectorTurnTelemetry[];
  compactions: InspectorCompactionRecord[];
}
