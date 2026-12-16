import type { AcpPresetId, AgentEngineType } from './collaboration.js';
import type { BridgeRuntimeCapabilities } from './rpc.js';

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

export interface AcpMcpServerStdioSpec {
  name: string;
  command: string;
  args: string[];
  env?: Array<{ name: string; value: string }>;
}

export interface AcpSessionNewParams {
  cwd: string;
  mcpServers?: AcpMcpServerStdioSpec[];
}

export interface AcpSessionNewResult {
  sessionId: string;
  modes?: {
    currentModeId: string;
    availableModes: Array<{ id: string; name: string; description?: string }>;
  };
  models?: {
    currentModelId?: string;
    availableModels?: Array<{ modelId: string; name?: string }>;
  };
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

export interface AcpAgentDescriptor {
  engineType: Exclude<AgentEngineType, 'native'>;
  presetId: AcpPresetId | 'custom';
  id: string;
  displayName: string;
  description?: string;
  enabled: boolean;
  available: boolean;
  command: string;
  args: string[];
  env?: Record<string, string>;
  defaultModel?: string;
  fallbackModelId?: string;
  quotaExhausted?: boolean;
  detail?: string;
  capabilities: BridgeRuntimeCapabilities;
}

export interface CrossEngineContextHandoff {
  fromEngine?: AgentEngineType;
  toEngine: AgentEngineType;
  summaryMarkdown: string;
  recentTurnCount: number;
}

export interface AcpListAgentsRpcResult {
  agents: AcpAgentDescriptor[];
}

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

export interface AcpConfigureAgentRpcResult {
  agent: AcpAgentDescriptor;
}

export interface AcpRemoveCustomAgentRpcParams {
  id: string;
}

export interface AcpRemoveCustomAgentRpcResult {
  ok: boolean;
  id: string;
}
