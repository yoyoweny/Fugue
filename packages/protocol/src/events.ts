import type { BlackboardTask, BoardMessage } from './collaboration.js';
import type { AnchoredStateCard } from './context.js';
import type { TokenUsage } from './messages.js';

export type AgentEventPayload =
  | { type: 'run.started'; modelId: string; workspaceRoot: string }
  | { type: 'run.paused'; reason: 'doom_loop' | 'approval_pending' | 'user_requested'; detail: string }
  | { type: 'run.finished'; status: 'completed' | 'aborted' | 'failed'; totalUsage: TokenUsage; error?: string }
  | {
      type: 'turn.llm_request';
      turn: number;
      estimatedInputTokens: number;
      calibrationFactor: number;
      cacheBreakpoints: number[];
    }
  | { type: 'message.delta'; turn: number; channel: 'text' | 'thinking'; delta: string }
  | {
      type: 'turn.llm_response';
      turn: number;
      usage: TokenUsage;
      stopReason: string;
      ttftMs: number;
      totalLatencyMs: number;
    }
  | {
      type: 'tool.approval_required';
      callId: string;
      toolName: string;
      args: Record<string, unknown>;
    }
  | { type: 'tool.started'; callId: string; toolName: string; args: Record<string, unknown> }
  | {
      type: 'tool.finished';
      callId: string;
      toolName: string;
      ok: boolean;
      outputPreview: string;
      archivedArtifactPath?: string;
      durationMs: number;
    }
  | { type: 'context.archived'; archivedCallIds: string[]; reclaimedChars: number }
  | {
      type: 'context.compacted';
      beforeTokens: number;
      afterTokens: number;
      stateCard: AnchoredStateCard;
    }
  | { type: 'context.healed'; turn: number; recoveryDetail: string }
  | { type: 'collab.board_posted'; groupId: string; message: BoardMessage }
  | { type: 'collab.task_updated'; groupId: string; task: BlackboardTask };

export interface EventEnvelope<T extends AgentEventPayload = AgentEventPayload> {
  projectId: string;
  agentId: string;
  groupId?: string;
  runId: string;
  seq: number;
  timestamp: number;
  payload: T;
}

export function createEventEnvelope<T extends AgentEventPayload>(params: {
  projectId: string;
  agentId: string;
  groupId?: string;
  runId: string;
  seq: number;
  payload: T;
  timestamp?: number;
}): EventEnvelope<T> {
  return {
    projectId: params.projectId,
    agentId: params.agentId,
    groupId: params.groupId,
    runId: params.runId,
    seq: params.seq,
    timestamp: params.timestamp ?? Date.now(),
    payload: params.payload
  };
}
