import type {
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import { ForkRewindService } from '../fork-rewind-service.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { GitWorktreeManager } from '../worktree-manager.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import type { AgentSessionState } from './types.js';

export interface ForkRewindWiringOptions {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly nowFn: () => number;
  readonly getWorktreeManager: () => GitWorktreeManager | undefined;
  readonly getCheckpointManager: () => WorkspaceCheckpointManager | undefined;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly abortAgent: (params: SessionAbortRpcParams) => Promise<SessionAbortRpcResult>;
  readonly waitForAgentIdle: (agentId: string) => Promise<void>;
  readonly evictBridgeSessions?: (agentId: string) => Promise<void>;
}

/**
 * Wires `ForkRewindService` cleanly into the `AgentSessionHost` lifecycle callbacks.
 */
export function createWiredForkRewindService(options: ForkRewindWiringOptions): ForkRewindService {
  return new ForkRewindService({
    orchestrator: options.orchestrator,
    anchors: options.anchors,
    trace: options.trace,
    now: options.nowFn,
    getWorktreeManager: options.getWorktreeManager,
    getCheckpointManager: options.getCheckpointManager,
    getOrCreateSession: options.getOrCreateSession,
    abortAgent: options.abortAgent,
    waitForAgentIdle: options.waitForAgentIdle,
    ...(options.evictBridgeSessions !== undefined
      ? { evictBridgeSessions: options.evictBridgeSessions }
      : {}),
    cloneMessages: (msgs) => cloneCanonicalMessages(msgs)
  });
}
