import type {
  AcpAgentCapabilities,
  AcpMcpServerSpec,
  AcpSessionConfigOption,
  AcpSessionModelInfo,
  AgentEngineType,
  BridgeRuntimeCapabilities,
  ChatImageAttachment,
  CrossEngineContextHandoff,
  CrossEngineHandoffMode,
  EngineHandleTransportKind,
  EventEnvelope,
  ExecutionMode,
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

export interface AcpBridgeSessionStateUpdate {
  transportKind?: EngineHandleTransportKind;
  acpSessionId?: string | null;
  cwd?: string;
  currentModelId?: string;
  currentModeId?: string;
  availableModels?: AcpSessionModelInfo[];
  configOptions?: AcpSessionConfigOption[];
  capabilities?: AcpAgentCapabilities;
  effectiveHandoffMode?: CrossEngineHandoffMode;
  effectiveHandoff?: CrossEngineContextHandoff;
  promptDispatched?: boolean;
  warm?: boolean;
  memoryMcpMounted?: boolean;
}

export interface AcpBridgeSessionDispatchHint {
  /** Persisted ACP session ID candidate for `session/load` recovery when warm process is evicted. */
  persistedSessionId?: string;
  /** Persisted transport kind (non-`'acp'` forces `full_projection`). */
  transportKind?: EngineHandleTransportKind;
  /** Planned 3-mode handoff selected by Layer-2 scheduler (`reuse_warm` | `delta_catchup` | `full_projection`). */
  preferredHandoffMode?: CrossEngineHandoffMode;
  /** Persisted capabilities from prior `initialize` (e.g. `loadSession`). */
  capabilities?: AcpAgentCapabilities;
  /** Desired user-selected ACP config option overrides (e.g. `{ thought_level: 'high' }`). */
  desiredConfigOptions?: Record<string, string>;
  /** Prefix prepended to prompt ONLY when `executionMode === 'plan'` and native `session/set_mode` is unavailable. */
  planModeFallbackPrefix?: string;
  /** Lazy fallback builder producing a `full_projection` handoff if `session/load`, warm reuse, or ACP falls back. */
  buildFullProjectionFallback?: (
    memoryMcpMounted?: boolean
  ) => Promise<CrossEngineContextHandoff | undefined>;
  /** Optional Phase U3 lazy resolver minting & building `mcpServers` for `session/new` and `session/load`. */
  resolveMcpServers?: (
    capabilities?: AcpAgentCapabilities
  ) => AcpMcpServerSpec[] | Promise<AcpMcpServerSpec[]>;
  /** Optional Phase U3 rollback hook revoking any newly minted memory token if session creation fails. */
  onMcpMountFailed?: () => void;
  /** Callback notified whenever session ID, capabilities, models, modes, configOptions, or handoffMode change. */
  onSessionStateChanged?: (update: AcpBridgeSessionStateUpdate) => void;
}

export interface AcpBridgeDiscoveredMetadata {
  models?: AcpSessionModelInfo[];
  configOptions?: AcpSessionConfigOption[];
  defaultModel?: string;
  capabilities?: AcpAgentCapabilities;
}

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
  /** Optional multimodal image attachments forwarded natively when ACP advertises `promptCapabilities.image`. */
  attachments?: readonly ChatImageAttachment[];
  /** Optional per-turn model override (takes precedence over bridge default model). */
  model?: string;
  /** Optional per-turn reasoning effort override (`auto` dynamically selects effort by prompt complexity). */
  reasoningEffort?: ReasoningEffortLevel;
  /** Optional per-turn execution permission mode mapped honestly to bridge sandbox/approval flags (`P1-17`). */
  permissionMode?: ExecutionPermissionMode;
  /** Optional Plan -> Build execution mode (`plan` attempts native ACP `session/set_mode` first). */
  executionMode?: ExecutionMode;
  /** Optional interactive permission callback for ACP `session/request_permission` requests. */
  approvalHandler?: BridgeApprovalHandler;
  /** Optional cross-engine context handoff prepended when switching engines mid-conversation. */
  contextHandoff?: CrossEngineContextHandoff;
  /** Optional Phase U2 ACP persistent session pool & incremental handoff coordination hint. */
  acpSession?: AcpBridgeSessionDispatchHint;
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
  /** Optional Phase U2 query returning true when a warm pooled process exists for `(agentId, cwd)`. */
  hasWarmSession?(agentId: string, cwd?: string): boolean;
  /** Optional Phase U2 hook to evict & terminate any warm pooled process for `agentId`. */
  evictSession?(agentId: string): Promise<void>;
  /** Optional Phase U2 hook to return cached models/configOptions/capabilities discovered from live sessions. */
  getDiscoveredMetadata?(): AcpBridgeDiscoveredMetadata | undefined;
  /** Optional read-only probe to discover models/configOptions when user explicitly probes an ACP CLI. */
  probeMetadata?(options?: { cwd?: string; timeoutMs?: number }): Promise<AcpBridgeDiscoveredMetadata | undefined>;
  /** Optional Phase U2 shutdown teardown killing all pooled child processes cleanly. */
  dispose?(): Promise<void>;
}
