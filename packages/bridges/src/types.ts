import type { AgentEngineType, EventEnvelope } from '@consumagent/protocol';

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
  signal?: AbortSignal;
}

/**
 * Wraps sanctioned public protocols of external agent runtimes (e.g., OpenCode Server/ACP, Codex CLI)
 * into the unified ConsumAgent EventEnvelope stream without reading private credential files.
 */
export interface ExternalRuntimeBridge {
  readonly engineType: ExternalBridgeEngineType;
  isAvailable(): Promise<boolean>;
  dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope>;
}
