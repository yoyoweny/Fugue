import type { AcpSessionHandleState } from '../acp.js';
import type {
  AgentEngineType,
  AgentLifecycleState,
  PeerHandoffMetadata,
  PeerOriginMetadata,
  ReferencedPeerSnapshot
} from '../collaboration.js';
import type { ContextProjectionTelemetry, RedactedRequestSnapshot } from '../events.js';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  CrossEngineHandoffMode,
  MessageOriginEngineType,
  PersistedHandoffSummary,
  TokenUsage
} from '../messages.js';

export type { PersistedHandoffSummary };
import type { ReasoningEffortLevel } from '../models.js';
import type { ExecutionMode } from '../parts.js';
import type {
  AgentPlanSnapshot,
  ExecutionPermissionMode,
  UserChoiceRequest
} from '../tools.js';

export interface SessionSendRpcParams {
  projectId: string;
  agentId: string;
  prompt: string;
  runId?: string;
  /** Optional client-generated message ID for deterministic optimistic UI deduplication against `message.user`. */
  clientMessageId?: string;
  hardConstraints?: string[];
  activeSubPath?: string;
  compactFocus?: string;
  /** Optional per-turn reasoning effort override (used by native reasoning models and external bridges). */
  reasoningEffort?: ReasoningEffortLevel;
  /** Optional per-turn execution permission mode override. */
  permissionMode?: ExecutionPermissionMode;
  /** Optional explicit Plan -> Build execution mode ('plan' enforces read-only planning; 'build' allows writes). */
  executionMode?: ExecutionMode;
  /** When true, activates autonomous multi-agent Swarm tools for this turn/session. */
  swarmMode?: boolean;
  /** Optional multimodal image attachments submitted with this user turn. */
  attachments?: readonly ChatImageAttachment[];
  /** Optional extracted text/code/document attachments submitted with this user turn. */
  fileAttachments?: readonly ChatFileAttachment[];
  /** Optional explicit peer agent IDs referenced by the user for read-only fallback injection or handoff hints. */
  referencedPeerAgentIds?: string[];
}

export interface PersistedToolStep {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'completed' | 'failed';
  ok?: boolean;
  outputPreview?: string;
  diffPreview?: string;
  filePath?: string;
  /** Optional structured metadata when this tool step represents a peer-agent handoff. */
  peerHandoff?: PeerHandoffMetadata;
  durationMs?: number;
  startedAt: number;
  finishedAt?: number;
}

export interface PersistedChatItem {
  id: string;
  projectId: string;
  agentId: string;
  runId: string;
  role: 'user' | 'assistant' | 'system';
  kind?: 'chat' | 'bridge_fallback' | 'error' | 'aborted';
  turn: number;
  thinking?: string;
  text: string;
  /** Optional multimodal image attachments persisted on user turns. */
  attachments?: ChatImageAttachment[];
  /** Optional extracted text/code/document attachments persisted on user turns. */
  fileAttachments?: readonly ChatFileAttachment[];
  /** True when a pre-turn shadow Git workspace checkpoint exists for file restoration on rewind. */
  hasCheckpoint?: boolean;
  toolSteps?: PersistedToolStep[];
  modelId?: string;
  /** Optional engine that produced this message (`native`, `direct`, `acp:*`, `bridge:*`). */
  originEngineType?: MessageOriginEngineType;
  /** Optional concise summary when cross-engine handoff projected context into this turn. */
  handoffSummary?: PersistedHandoffSummary;
  /** Optional structured peer-agent collaboration handoff metadata (outgoing or incoming). */
  peerHandoff?: PeerHandoffMetadata;
  /** Optional structured peer origin header metadata when this user message arrived from another agent. */
  peerOrigin?: PeerOriginMetadata;
  /** Optional structured peer references explicitly attached or mentioned on this user turn. */
  referencedPeers?: ReferencedPeerSnapshot[];
  errorDetail?: string;
  fallbackNotice?: {
    fromEngine: Exclude<AgentEngineType, 'native'>;
    toModelId: string;
    reason: 'quota_exhausted' | 'rate_limited' | 'unavailable' | 'error';
    detail: string;
  };
  createdAt: number;
}

export interface PersistedInspectorTurn {
  id: string;
  projectId: string;
  agentId: string;
  runId: string;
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

export interface PersistedPendingApproval {
  callId: string;
  projectId: string;
  agentId: string;
  runId: string;
  toolName: string;
  args: Record<string, unknown>;
  requestedAt: number;
}

export type PersistedChatMessage = PersistedChatItem;

export interface SessionGetHistoryRpcParams {
  projectId: string;
  agentId: string;
  limit?: number;
  /** Optional message ID cursor: returns up to `limit` messages strictly preceding this message. */
  beforeMessageId?: string;
}

export interface SessionGetHistoryRpcResult {
  projectId: string;
  agentId: string;
  latestSeq: number;
  messages: PersistedChatItem[];
  /** True when earlier messages exist before the returned window (`limit` / `beforeMessageId`). */
  hasMore?: boolean;
  /** Total persisted chat items available for this agent before pagination slicing. */
  totalMessageCount?: number;
  /** Oldest message ID in the returned window for cursor-based backward pagination. */
  oldestMessageId?: string;
  inspectorTurns: PersistedInspectorTurn[];
  pendingApprovals: PersistedPendingApproval[];
  pendingChoices?: UserChoiceRequest[];
  /** Optional latest persisted execution plan snapshot for this agent session. */
  activePlan?: AgentPlanSnapshot;
  /** Optional live/persisted ACP handle state for the agent's active external engine. */
  acpHandleState?: AcpSessionHandleState;
  /** Optional current agent lifecycle state for live remote polling accuracy. */
  agentLifecycleState?: AgentLifecycleState;
  /** True when the daemon currently has an active in-flight run for this agent. */
  isRunning?: boolean;
}

export interface SessionSendRpcResult {
  projectId: string;
  agentId: string;
  runId: string;
  accepted: boolean;
  /** True when the prompt was enqueued into an active run for live mid-run steering / follow-up. */
  queued?: boolean;
}

export interface SessionApproveToolRpcParams {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  approved: boolean;
  feedback?: string;
  /** When true, remembers the approved rule for the rest of this agent session. */
  rememberForSession?: boolean;
  /** Optional normalized directory path to grant session-wide scoped approval for safe operations inside that subtree. */
  allowDirectoryScope?: string;
}

export interface SessionApproveToolRpcResult {
  ok: boolean;
  callId: string;
  approved: boolean;
}

export interface SessionAbortRpcParams {
  projectId: string;
  agentId: string;
  runId?: string;
}

export interface SessionAbortRpcResult {
  ok: boolean;
  aborted: boolean;
}

export interface SessionRewindToMessageRpcParams {
  agentId: string;
  messageId: string;
  /** Optional projectId for explicit cross-project validation (inferred from agentId when omitted). */
  projectId?: string;
  /** When true and a pre-turn workspace checkpoint exists, restores tracked workspace files to that checkpoint. */
  restoreFiles?: boolean;
}

export interface SessionRewindToMessageRpcResult {
  agentId: string;
  projectId: string;
  removedCount: number;
  rewoundText: string;
  remainingMessages: PersistedChatItem[];
  filesRestored?: boolean;
  restoredFileCount?: number;
}

export interface SessionCompactRpcParams {
  projectId: string;
  agentId: string;
  focus?: string;
}

export interface SessionCompactRpcResult {
  ok: boolean;
  compacted: boolean;
  beforeTokens: number;
  afterTokens: number;
  detail?: string;
}

export interface SessionSearchMessagesRpcParams {
  query: string;
  projectId?: string;
  includeArchived?: boolean;
  limit?: number;
}

export interface SessionSearchHit {
  messageId: string;
  projectId: string;
  projectName: string;
  agentId: string;
  agentName: string;
  role: 'user' | 'assistant' | 'system';
  snippet: string;
  createdAt: number;
}

export interface SessionSearchMessagesRpcResult {
  hits: SessionSearchHit[];
}

export interface SessionExtractFileAttachmentRpcParams {
  fileName: string;
  mimeType?: string;
  /** Optional local file path read directly by daemon (up to 20 MiB). */
  filePath?: string;
  /** Optional base64-encoded file bytes when transferring file contents over RPC. */
  contentBase64?: string;
  /** Optional UTF-8 text shortcut for plain-text/code/Markdown files. */
  contentText?: string;
}

export interface SessionExtractFileAttachmentRpcResult {
  attachment: ChatFileAttachment;
  pageCount?: number;
  warning?: string;
}

export interface SideChatMessageItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface SessionSideChatRpcParams {
  projectId: string;
  parentAgentId: string;
  prompt: string;
  history?: SideChatMessageItem[];
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
}

export interface SessionSideChatRpcResult {
  text: string;
  thinking?: string;
  modelId: string;
  usage?: TokenUsage;
}

export interface SessionAnswerChoiceRpcParams {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  selectedOptionIds: string[];
  customText?: string;
  cancelled?: boolean;
}

export interface SessionAnswerChoiceRpcResult {
  ok: boolean;
  callId: string;
  cancelled?: boolean;
}
