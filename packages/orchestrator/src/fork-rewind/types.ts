import type { SessionProjectionCache } from '@fugue/core';
import type {
  AgentEngineType,
  CanonicalMessage,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { GitWorktreeManager } from '../worktree-manager.js';

export interface RewindableSessionView {
  messages: CanonicalMessage[];
  lastEngineType?: AgentEngineType;
  readonly inbox: CanonicalMessage[];
  readonly projectionCache: SessionProjectionCache;
  readonly isolatedProjectionCache?: SessionProjectionCache;
  pendingSteeringFollowup?: boolean;
  pendingSteeringOptions?: unknown;
  readonly activeRun?: unknown;
}

export interface ForkRewindServiceDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly now: () => number;
  readonly getWorktreeManager: () => GitWorktreeManager | undefined;
  readonly getCheckpointManager?: () => WorkspaceCheckpointManager | undefined;
  readonly getOrCreateSession: (agentId: string) => RewindableSessionView;
  readonly abortAgent: (params: SessionAbortRpcParams) => Promise<SessionAbortRpcResult>;
  readonly waitForAgentIdle: (agentId: string) => Promise<void>;
  readonly evictBridgeSessions?: (agentId: string) => Promise<void>;
  readonly cloneMessages: (messages: readonly CanonicalMessage[]) => CanonicalMessage[];
}
