import type {
  AgentEngineType,
  BridgeRuntimeCapabilities,
  CrossEngineContextHandoff,
  EventEnvelope,
  ExecutionPermissionMode,
  ReasoningEffortLevel
} from '@fugue/protocol';

export type ExternalBridgeEngineType = Exclude<AgentEngineType, 'native'>;

export type BridgeFailureReason = 'quota_exhausted' | 'rate_limited' | 'unavailable' | 'error';

export interface BridgeFetchRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type BridgeFetchLike = (
  url: string,
  init?: BridgeFetchRequestInit
) => Promise<Response>;

export interface BridgePermissionDecision {
  approved: boolean;
  rememberForSession?: boolean;
  feedback?: string;
}

export type BridgeApprovalHandler = (req: {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
}) => Promise<BridgePermissionDecision>;

export interface BridgeDispatchParams {
  projectId: string;
  agentId: string;
  /** Optional collaboration group scope when this bridged agent participates in a CollabGroup. */
  groupId?: string;
  runId: string;
  /** Optional starting event sequence offset for monotonic EventEnvelope alignment (default: 0). */
  initialSeq?: number;
  workspaceRoot: string;
  prompt: string;
  /** Optional per-turn model override (takes precedence over bridge default model). */
  model?: string;
  /** Optional per-turn reasoning effort override (`auto` dynamically selects effort by prompt complexity). */
  reasoningEffort?: ReasoningEffortLevel;
  /** Optional per-turn execution permission mode mapped honestly to bridge sandbox/approval flags (`P1-17`). */
  permissionMode?: ExecutionPermissionMode;
  /** Optional interactive permission callback for ACP `session/request_permission` requests. */
  approvalHandler?: BridgeApprovalHandler;
  /** Optional cross-engine context handoff prepended when switching engines mid-conversation. */
  contextHandoff?: CrossEngineContextHandoff;
  signal?: AbortSignal;
}

/**
 * Wraps sanctioned public protocols of external agent runtimes (e.g., OpenCode Server/ACP, Codex CLI)
 * into the unified Fugue EventEnvelope stream without reading private credential files.
 */
export interface ExternalRuntimeBridge {
  readonly engineType: ExternalBridgeEngineType;
  /** Honest runtime capability matrix surfaced to Layer 2 and Layer 1 UI (`P1-17`). */
  readonly capabilities: BridgeRuntimeCapabilities;
  isAvailable(): Promise<boolean>;
  dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope>;
}
