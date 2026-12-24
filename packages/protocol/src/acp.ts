import type {
  AcpAgentInstallProgress,
  AcpAgentInstallState,
  AcpRegistryMirrorId
} from './acp-lifecycle.js';
import type { AcpPresetId, AgentEngineType, PeerCollabCapability } from './collaboration.js';
import type { CrossEngineHandoffMode } from './messages.js';
import type { ExplicitReasoningEffort } from './models.js';
import type { BridgeRuntimeCapabilities } from './rpc.js';

export type { CrossEngineHandoffMode };

export interface AcpClientCapabilities {
  fs?: {
    readTextFile?: boolean;
    writeTextFile?: boolean;
  };
  terminal?: boolean;
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  mcpCapabilities?: {
    http?: boolean;
    sse?: boolean;
  };
}

export interface AcpInitializeParams {
  protocolVersion: number;
  clientInfo?: {
    name: string;
    version: string;
  };
  clientCapabilities?: AcpClientCapabilities;
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo?: {
    name: string;
    version?: string;
    title?: string;
  };
  agentCapabilities?: AcpAgentCapabilities;
  authMethods?: Array<{
    id: string;
    name: string;
    description?: string;
  }>;
}

export interface AcpHttpHeader {
  name: string;
  value: string;
}

export interface AcpMcpServerStdioSpec {
  type?: 'stdio';
  name: string;
  command: string;
  args: string[];
  env?: Array<{ name: string; value: string }>;
}

export interface AcpMcpServerHttpSpec {
  type: 'http';
  name: string;
  url: string;
  headers?: AcpHttpHeader[] | Record<string, string>;
}

export interface AcpMcpServerSseSpec {
  type: 'sse';
  name: string;
  url: string;
  headers?: AcpHttpHeader[] | Record<string, string>;
}

export type AcpMcpServerSpec =
  | AcpMcpServerStdioSpec
  | AcpMcpServerHttpSpec
  | AcpMcpServerSseSpec;

export interface AcpSessionModelInfo {
  modelId: string;
  name?: string;
  description?: string;
  supportedReasoningEfforts?: ExplicitReasoningEffort[];
  defaultReasoningEffort?: ExplicitReasoningEffort;
}

export interface AcpSessionConfigSelectOption {
  value: string;
  name: string;
  description?: string;
}

export interface AcpSessionConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: 'mode' | 'model' | 'thought_level' | string;
  type?: 'select' | string;
  currentValue: string;
  options: AcpSessionConfigSelectOption[];
}

export interface AcpSessionNewParams {
  cwd: string;
  mcpServers?: AcpMcpServerSpec[];
}

export interface AcpSessionNewResult {
  sessionId: string;
  modes?: {
    currentModeId: string;
    availableModes: Array<{ id: string; name: string; description?: string }>;
  };
  models?: {
    currentModelId?: string;
    availableModels?: AcpSessionModelInfo[];
  };
  configOptions?: AcpSessionConfigOption[];
}

export interface AcpSessionLoadParams {
  sessionId: string;
  cwd: string;
  mcpServers?: AcpMcpServerSpec[];
}

export interface AcpSessionLoadResult {
  sessionId?: string;
  modes?: AcpSessionNewResult['modes'];
  models?: AcpSessionNewResult['models'];
  configOptions?: AcpSessionConfigOption[];
}

export interface AcpSessionSetModeParams {
  sessionId: string;
  modeId: string;
}

export interface AcpSessionSetModelParams {
  sessionId: string;
  modelId: string;
}

export interface AcpSessionSetConfigOptionParams {
  sessionId: string;
  configId: string;
  value: string;
}

export type AcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string; uri?: string }
  | {
      type: 'resource';
      resource: {
        uri: string;
        mimeType?: string;
        text?: string;
        blob?: string;
      };
    }
  | {
      type: 'resource_link';
      uri: string;
      name?: string;
      mimeType?: string;
      description?: string;
    };

export interface AcpSessionPromptParams {
  sessionId: string;
  prompt: AcpContentBlock[];
}

export type AcpStopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'max_turn_requests'
  | 'refusal'
  | 'cancelled';

export interface AcpSessionPromptResult {
  stopReason: AcpStopReason;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedReadTokens?: number;
    cachedWriteTokens?: number;
    reasoningTokens?: number;
  };
}

export interface AcpSessionCancelParams {
  sessionId: string;
}

export interface AcpPlanEntry {
  content: string;
  priority?: 'high' | 'medium' | 'low';
  status: 'pending' | 'in_progress' | 'completed';
}

export type AcpToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface AcpToolCallLocation {
  path: string;
  line?: number;
}

export type AcpSessionUpdate =
  | {
      sessionUpdate: 'agent_message_chunk';
      content: AcpContentBlock;
    }
  | {
      sessionUpdate: 'agent_thought_chunk';
      content: AcpContentBlock;
    }
  | {
      sessionUpdate: 'tool_call';
      toolCallId: string;
      title: string;
      kind?: string;
      status?: AcpToolCallStatus;
      rawInput?: Record<string, unknown>;
      rawOutput?: unknown;
      locations?: AcpToolCallLocation[];
    }
  | {
      sessionUpdate: 'tool_call_update';
      toolCallId: string;
      title?: string;
      kind?: string;
      status?: AcpToolCallStatus;
      rawInput?: Record<string, unknown>;
      rawOutput?: unknown;
      content?: Array<{ type: string; content?: AcpContentBlock; path?: string; oldText?: string; newText?: string }>;
      locations?: AcpToolCallLocation[];
    }
  | {
      sessionUpdate: 'plan';
      entries: AcpPlanEntry[];
    }
  | {
      sessionUpdate: 'current_mode_update';
      currentModeId: string;
    }
  | {
      sessionUpdate: 'config_option_update';
      configOptions: AcpSessionConfigOption[];
    }
  | {
      sessionUpdate: string;
      [key: string]: unknown;
    };

export interface AcpSessionUpdateNotification {
  sessionId: string;
  update: AcpSessionUpdate;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export interface AcpPermissionRequestParams {
  sessionId: string;
  toolCall: {
    toolCallId: string;
    title?: string;
    kind?: string;
    status?: AcpToolCallStatus;
    rawInput?: Record<string, unknown>;
    locations?: AcpToolCallLocation[];
  };
  options: AcpPermissionOption[];
}

export type AcpPermissionOutcome =
  | { outcome: 'cancelled' }
  | { outcome: 'selected'; optionId: string };

export interface AcpPermissionRequestResult {
  outcome: AcpPermissionOutcome;
}

export interface AcpFsReadTextFileParams {
  sessionId: string;
  path: string;
  line?: number;
  limit?: number;
}

export interface AcpFsReadTextFileResult {
  content: string;
}

export interface AcpFsWriteTextFileParams {
  sessionId: string;
  path: string;
  content: string;
}

export type AcpFsWriteTextFileResult = Record<string, never>;

export type EngineHandleTransportKind = 'acp' | 'codex_exec_fallback' | 'legacy_bridge';

export interface AcpSessionHandleState {
  engineType: Exclude<AgentEngineType, 'native'>;
  transportKind?: EngineHandleTransportKind;
  acpSessionId?: string;
  cwd?: string;
  currentModelId?: string;
  currentModeId?: string;
  availableModels?: AcpSessionModelInfo[];
  configOptions?: AcpSessionConfigOption[];
  promptCapabilities?: AcpAgentCapabilities['promptCapabilities'];
  warm: boolean;
  lastHandoffMode?: CrossEngineHandoffMode;
  lastSyncedTurn?: number;
  updatedAt?: number;
}

export type AcpAgentHealthStatus = 'ready' | 'auth_required' | 'missing_binary' | 'disabled' | 'error';

export interface AcpAgentDescriptor {
  engineType: Exclude<AgentEngineType, 'native'>;
  presetId: AcpPresetId | 'custom';
  id: string;
  displayName: string;
  description?: string;
  enabled: boolean;
  available: boolean;
  healthStatus?: AcpAgentHealthStatus;
  command: string;
  args: string[];
  env?: Record<string, string>;
  defaultModel?: string;
  fallbackModelId?: string;
  quotaExhausted?: boolean;
  detail?: string;
  discoveredModels?: AcpSessionModelInfo[];
  discoveredConfigOptions?: AcpSessionConfigOption[];
  /** Optional prompt input capabilities discovered from ACP initialize handshake (e.g. image support). */
  promptCapabilities?: AcpAgentCapabilities['promptCapabilities'];
  /** Declares whether this ACP engine supports bidirectional peer collaboration MCP or context-only fallback. */
  peerCollabCapability?: PeerCollabCapability;
  /** v0.10.0 managed ACP installation & lifecycle state (always populated by daemon). */
  installState?: AcpAgentInstallState;
  /** True when Fugue can one-click install/manage this agent from a verified registry source. */
  installable?: boolean;
  /** Installed SemVer string detected from managed receipt/package.json or external CLI. */
  installedVersion?: string;
  /** Latest upstream SemVer string returned by registry update check. */
  latestVersion?: string;
  /** True when `latestVersion` is strictly newer than `installedVersion`. */
  updateAvailable?: boolean;
  /** Absolute path to `<dataDir>/managed-agents/<id>` when managed by Fugue. */
  managedDir?: string;
  /** Disk footprint of `<dataDir>/managed-agents/<id>` in bytes when managed. */
  managedSizeBytes?: number;
  /** Resolved executable path (managed binary first, then external PATH/well-known binary). */
  resolvedBinaryPath?: string;
  /** Detected external system binary coexisting alongside a Fugue-managed installation. */
  externalBinaryPath?: string;
  /** Validated existing official CLI config/auth paths that uninstall can optionally purge. */
  removableConfigPaths?: string[];
  /** Live installation/update/uninstall progress snapshot when an operation is active or recently ended. */
  installProgress?: AcpAgentInstallProgress;
  /** Active npm registry mirror preference used for managed installs/updates. */
  registryMirror?: AcpRegistryMirrorId;
  capabilities: BridgeRuntimeCapabilities;
}

export interface CrossEngineContextHandoff {
  fromEngine?: AgentEngineType;
  toEngine: AgentEngineType;
  handoffMode: CrossEngineHandoffMode;
  summaryMarkdown: string;
  recentTurnCount: number;
  fromTurn?: number;
  toTurn?: number;
  estimatedTokens?: number;
  memoryMcpMounted?: boolean;
  stateCardRevision?: number;
}

export interface AcpListAgentsRpcParams { probeNow?: boolean; }
export interface AcpListAgentsRpcResult { agents: AcpAgentDescriptor[]; }
export interface AcpProbeAgentsRpcParams {
  presetIds?: AcpPresetId[];
  enableReady?: boolean;
  persistAutoProbe?: boolean;
}
export interface AcpProbeAgentsRpcResult { agents: AcpAgentDescriptor[]; probedAt: number; }

export interface AcpConfigureAgentRpcParams {
  id: string;
  presetId?: AcpPresetId | 'custom';
  displayName?: string;
  description?: string;
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  defaultModel?: string | null;
  fallbackModelId?: string | null;
  probeNow?: boolean;
}

export interface AcpConfigureAgentRpcResult { agent: AcpAgentDescriptor; }
export interface AcpRemoveCustomAgentRpcParams { id: string; }
export interface AcpRemoveCustomAgentRpcResult { ok: boolean; id: string; }

export type {
  AcpCancelAgentTaskRpcParams,
  AcpCancelAgentTaskRpcResult,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpSetRegistryMirrorRpcParams,
  AcpSetRegistryMirrorRpcResult,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult
} from './acp-lifecycle.js';
