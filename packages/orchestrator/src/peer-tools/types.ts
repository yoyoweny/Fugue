import type {
  AccessClearanceTier,
  AgentEngineType,
  AnchoredStateCard,
  CanonicalMessage
} from '@fugue/protocol';

export const DEFAULT_PEER_MAX_DEPTH = 3;
export const DEFAULT_PEER_REPLY_TIMEOUT_MS = 600_000;
export const MAX_PEER_PREVIEW_CHARS = 160;
export const MAX_PEER_HANDOFF_SUMMARY_CHARS = 4_000;
export const MAX_PEER_TURN_CHARS = 12_000;
export const MAX_PEER_TOTAL_CHARS = 24_000;
export const MAX_PEER_MCP_OUTPUT_CHARS = 32_000;

export interface PeerMessageDeliveryParams {
  senderAgentId: string;
  senderName: string;
  senderEngineType?: AgentEngineType;
  senderProjectId?: string;
  targetAgentId: string;
  message: string;
  waitForReply: boolean;
  nextDepth: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface PeerMessageDeliveryResult {
  delivered: boolean;
  async?: boolean;
  targetAgentId: string;
  targetName: string;
  runId?: string;
  queued?: boolean;
  reply?: string;
  note?: string;
  status?: 'completed' | 'aborted' | 'failed' | 'timeout' | 'still_running';
}

export interface CrossProjectPeerAccessRequest {
  callerProjectId: string;
  callerAgentId: string;
  runId: string;
  toolName: 'list_peer_agents' | 'read_peer_context' | 'send_peer_message';
  targetProjectId: string;
  targetProjectName: string;
  targetAgentId?: string;
  targetAgentName?: string;
  /** Optional message body being delegated when `toolName === 'send_peer_message'`. */
  message?: string;
  signal?: AbortSignal;
}

export interface PeerToolsHostBridge {
  getAgentMessages(agentId: string): CanonicalMessage[];
  getActivePeerDepth(agentId: string): number;
  sendPeerMessage(params: PeerMessageDeliveryParams): Promise<PeerMessageDeliveryResult>;
  ensureCrossProjectPeerAccess?(
    req: CrossProjectPeerAccessRequest
  ): Promise<{ allowed: boolean; reason?: string }>;
}

export interface PeerToolScope {
  projectId: string;
  agentId: string;
  displayName: string;
  engineType?: AgentEngineType;
  workspaceRoot?: string;
  allowedClearanceTiers?: readonly AccessClearanceTier[];
  getObservedClearances?: () => {
    docClearances: ReadonlyMap<string, AccessClearanceTier>;
    lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
  };
  loadStateCard?: (projectId: string, agentId: string) => Promise<AnchoredStateCard | undefined>;
  allowSendPeerMessage?: () => boolean;
  /** Optional run-scoped peer IDs explicitly dragged/attached by the user (auto-grants read_peer_context only). */
  explicitReadPeerIds?: ReadonlySet<string>;
  /** Optional dynamic lookup for the active run's explicitly dragged peer IDs (auto-grants read_peer_context only). */
  getExplicitReadPeerIds?: (runId: string) => ReadonlySet<string> | undefined;
  maxDepth?: number;
  defaultTimeoutMs?: number;
}
