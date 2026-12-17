import type {
  AgentForkRpcParams,
  AgentInstanceSummary,
  SessionRewindToMessageRpcParams,
  SessionRewindToMessageRpcResult
} from '@fugue/protocol';
import { executeForkAgent } from './fork-service.js';
import { executeRewindToMessage } from './rewind-service.js';
import type { ForkRewindServiceDeps } from './types.js';

export type { ForkRewindServiceDeps, RewindableSessionView } from './types.js';

/**
 * Encapsulates conversation rewind (`P1-09`) and canonical multi-turn/worktree fork (`P1-08`)
 * extracted cleanly from `AgentSessionHost` (`QUAL-01`).
 */
export class ForkRewindService {
  private readonly deps: ForkRewindServiceDeps;

  constructor(deps: ForkRewindServiceDeps) {
    this.deps = deps;
  }

  async rewindToMessage(
    params: SessionRewindToMessageRpcParams
  ): Promise<SessionRewindToMessageRpcResult> {
    return executeRewindToMessage(this.deps, params);
  }

  async forkAgent(params: AgentForkRpcParams): Promise<AgentInstanceSummary> {
    return executeForkAgent(this.deps, params);
  }
}
