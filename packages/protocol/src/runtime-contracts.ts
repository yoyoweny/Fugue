import type { PeerHandoffMetadata } from './collaboration.js';
import type { AnchoredStateCard, SessionGoalAnchor } from './context.js';
import type { EventEnvelope } from './events.js';
import type {
  CanonicalMessage,
  ThinkingContentBlock,
  TokenUsage,
  ToolDefinition
} from './messages.js';
import type { ModelProfile, ReasoningEffortLevel } from './models.js';
import type { UiOpenUrlAction, UserChoiceAnswer, UserChoiceRequest } from './tools.js';

export type ProviderStopReason =
  | 'end_turn'
  | 'tool_calls'
  | 'max_tokens'
  | 'stop_sequence'
  | 'interrupted'
  | 'protocol_error'
  | 'error';

export type ProviderStreamChunk =
  | {
      type: 'request_snapshot';
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }
  | { type: 'text_delta'; delta: string }
  | {
      type: 'thinking_delta';
      delta: string;
      providerOpaqueMeta?: ThinkingContentBlock['providerOpaqueMeta'];
    }
  | { type: 'tool_call_start'; index: number; callId: string; toolName: string }
  | { type: 'tool_call_args_delta'; index: number; argsDelta: string }
  | { type: 'tool_call_end'; index: number }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'done'; stopReason: ProviderStopReason; error?: string };

export class ContextOverflowError extends Error {
  readonly statusCode: number;
  readonly providerBody: string;

  constructor(message: string, statusCode: number, providerBody: string) {
    super(message);
    this.name = 'ContextOverflowError';
    this.statusCode = statusCode;
    this.providerBody = providerBody;
  }
}

export interface AuthStrategy {
  readonly kind: 'api_key' | 'official_oauth';
  resolveHeaders(): Promise<Record<string, string>>;
}

export interface SystemPromptSegment {
  id: 'global_static' | 'tier0_anchors' | 'tier2_state_card' | 'dynamic_tail';
  content: string;
  /** Signals prompt-caching adapters (e.g., Anthropic cache_control) to place a cache breakpoint. */
  cacheable: boolean;
}

export interface InferenceRequest {
  model: ModelProfile;
  systemPrompt?: string;
  /** Optional byte-aligned prefix-cache segments; takes precedence over flat systemPrompt when provided. */
  systemSegments?: SystemPromptSegment[];
  messages: CanonicalMessage[];
  tools: ToolDefinition[];
  temperature?: number;
  maxOutputTokens?: number;
  /** Optional explicit reasoning effort override forwarded to supporting native providers. */
  reasoningEffort?: ReasoningEffortLevel;
  signal?: AbortSignal;
}

export interface ModelProviderAdapter {
  readonly family: ModelProfile['provider'];
  streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk>;
}

export interface FileLeaseAcquireParams {
  projectId: string;
  agentId: string;
  canonicalPath: string;
  signal?: AbortSignal;
}

export interface FileLeaseHandle {
  readonly projectId: string;
  readonly agentId: string;
  readonly canonicalPath: string;
  readonly acquiredAt: number;
  release(): void;
}

/**
 * Layer-2 shared-tree file write lease coordinator injected into Layer-3 tools
 * via ToolExecutionContext to serialize concurrent mutations to the same file.
 */
export interface FileLeaseCoordinator {
  acquire(params: FileLeaseAcquireParams): Promise<FileLeaseHandle>;
  withLease<T>(params: FileLeaseAcquireParams, fn: () => Promise<T>): Promise<T>;
}

/**
 * Zero-polling callback invoked by the Layer-3 Runtime Kernel before each turn's
 * context preparation to drain newly delivered peer/mailbox messages.
 */
export type InboxMessageDrainer = () => Promise<CanonicalMessage[]>;

export interface ToolExecutionContext {
  projectId: string;
  agentId: string;
  runId: string;
  workspaceRoot: string;
  artifactDir: string;
  snapshotDir: string;
  /** Optional read-hash tracker (canonicalPath -> sha256) for optimistic concurrency checks */
  fileHashTracker?: Map<string, string>;
  /** Optional Layer-2 shared-tree write lease coordinator */
  fileLease?: FileLeaseCoordinator;
  /** Optional interactive user-choice callback for `ask_user_choice`. */
  askUserChoice?: (
    req: Omit<UserChoiceRequest, 'projectId' | 'agentId' | 'runId' | 'callId'>
  ) => Promise<UserChoiceAnswer>;
  /** Optional UI action emitter for tools such as `open_url`. */
  emitUiAction?: (action: UiOpenUrlAction) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
  archivedArtifactPath?: string;
  snapshotPath?: string;
  fileSha256?: string;
  /** Optional structured peer-agent collaboration handoff metadata attached before preview truncation. */
  peerHandoff?: PeerHandoffMetadata;
}

export interface SandboxedTool {
  readonly definition: ToolDefinition;
  execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult>;
}

export interface VerificationHookResult {
  hookName: string;
  ok: boolean;
  diagnostics: string;
  durationMs: number;
}

export interface PostToolVerificationHook {
  readonly name: string;
  shouldRun(
    toolName: string,
    args: Record<string, unknown>,
    result: ToolExecutionResult
  ): boolean;
  run(
    ctx: ToolExecutionContext,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<VerificationHookResult>;
}

export interface TraceRecorder {
  appendEvent(envelope: EventEnvelope): Promise<void>;
  appendRawRecord?(record: Record<string, unknown>): Promise<void>;
  flush?(): Promise<void>;
}

export interface Tier0AnchorStore {
  loadGoalAnchor(projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined>;
  saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void>;
  loadProjectRules?(workspaceRoot: string): Promise<string | undefined>;
  loadHierarchicalProjectRules?(workspaceRoot: string, activeSubPath?: string): Promise<string[]>;
  loadStateCard?(projectId: string, sessionId: string): Promise<AnchoredStateCard | undefined>;
  saveStateCard?(projectId: string, sessionId: string, card: AnchoredStateCard): Promise<void>;
  /**
   * On-demand Tier-0 third anchor (`collab-group-snapshot.md`).
   * Mounted ONLY for agents participating in an active CollabGroup; returns undefined for standalone peers.
   */
  loadCollabGroupSnapshot?(projectId: string, agentId: string): Promise<string | undefined>;
  saveCollabGroupSnapshot?(projectId: string, agentId: string, markdown: string): Promise<void>;
  clearCollabGroupSnapshot?(projectId: string, agentId: string): Promise<void>;
}
