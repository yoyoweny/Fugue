import type { EventEnvelope } from '@fugue/protocol';
import {
  repairOrphanToolCalls,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type RepairOrphanToolCallsResult
} from './context-projector.js';
import {
  buildToolDiffMetadata,
  DEFAULT_DIFF_PREVIEW_CHARS,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type UserChoiceHandler
} from './tool-scheduler.js';
import { compactSessionCore } from './kernel/manual-compactor.js';
import { runKernelTurnLoop } from './kernel/turn-loop.js';
import {
  DEFAULT_SYSTEM_PROMPT,
  GENERAL_CHAT_SYSTEM_PROMPT,
  type AgentRunInput,
  type AgentRuntime,
  type CompactSessionInput,
  type CompactSessionResult,
  type RunDirResolver,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions
} from './kernel/types.js';

export {
  buildToolDiffMetadata,
  DEFAULT_DIFF_PREVIEW_CHARS,
  DEFAULT_SYSTEM_PROMPT,
  GENERAL_CHAT_SYSTEM_PROMPT,
  repairOrphanToolCalls,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type AgentRunInput,
  type AgentRuntime,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type CompactSessionInput,
  type CompactSessionResult,
  type RepairOrphanToolCallsResult,
  type RunDirResolver,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions,
  type UserChoiceHandler
};

/**
 * Layer 3 Native Agent Runtime Kernel.
 *
 * Implements an unbounded streaming turn loop strictly against `@fugue/protocol`
 * contracts, delegating context projection (`context-projector.ts`), Tier-2
 * compaction (`kernel/compaction-driver.ts`), stream healing (`kernel/stream-executor.ts`),
 * and tool execution scheduling (`tool-scheduler.ts`) cleanly while preserving lossless
 * multi-vendor reasoning, multimodal image blocks, verified Tier-1 cold archival,
 * Plan -> Build execution mode discipline, and abnormal stream termination safety.
 */
export class NativeRuntimeKernel implements AgentRuntime {
  private readonly deps: RuntimeKernelDependencies;
  private readonly options: RuntimeKernelOptions;

  constructor(deps: RuntimeKernelDependencies, options: RuntimeKernelOptions = {}) {
    this.deps = deps;
    this.options = options;
  }

  /**
   * Manually triggers Tier-2 incremental state-card compaction (for `/compact [focus]`),
   * persisting the resulting card via `anchors.saveStateCard` and recording `context.compacted`.
   */
  async compactSession(input: CompactSessionInput): Promise<CompactSessionResult> {
    return compactSessionCore(this.deps, this.options, input);
  }

  /**
   * Explicit manual on-demand compaction helper (`session.compact` / `/compact [focus]`).
   * Summarizes and refreshes the session's `AnchoredStateCard` without mutating canonical history.
   */
  async compactSessionNow(input: CompactSessionInput): Promise<CompactSessionResult> {
    return this.compactSession(input);
  }

  runTurnLoop(input: AgentRunInput): AsyncIterable<EventEnvelope> {
    return runKernelTurnLoop(this.deps, this.options, input);
  }
}
