import type { AcpAgentInstallProgress } from './acp-lifecycle.js';
import type {
  AgentEngineType,
  BlackboardTask,
  BoardMessage,
  PeerHandoffMetadata,
  PeerOriginMetadata,
  ReferencedPeerSnapshot
} from './collaboration.js';
import type { AnchoredStateCard } from './context.js';
import type { ChatFileAttachment, ChatImageAttachment, TokenUsage } from './messages.js';
import type { SwarmSessionSnapshot } from './swarm.js';
import type { AgentPlanSnapshot, UserChoiceOption } from './tools.js';

export interface RedactedRequestSnapshot {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface ContextProjectionTelemetry {
  canonicalMessageCount: number;
  projectedMessageCount: number;
  isCompactedProjection: boolean;
  coveredThroughTurn?: number;
}

export type AgentEventPayload =
  | { type: 'run.started'; modelId: string; workspaceRoot: string }
  | { type: 'run.paused'; reason: 'doom_loop' | 'approval_pending' | 'user_requested'; detail: string }
  | { type: 'run.finished'; status: 'completed' | 'aborted' | 'failed'; totalUsage: TokenUsage; error?: string; hasPendingSteer?: boolean }
  | {
      type: 'message.user';
      turn: number;
      messageId: string;
      text: string;
      source?: 'user' | 'wakeup';
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      /** True when emitted for local failed-run display after SQLite session rollback (never sync to Cloud). */
      localFailedRollback?: boolean;
      /** Optional structured peer origin metadata when this message arrived from another agent. */
      peerOrigin?: PeerOriginMetadata;
      /** Optional structured peer references explicitly attached or mentioned on this user turn. */
      referencedPeers?: ReferencedPeerSnapshot[];
    }
  | {
      type: 'turn.llm_request';
      turn: number;
      estimatedInputTokens: number;
      calibrationFactor: number;
      cacheBreakpoints: number[];
      /** Optional telemetry fields consumed by Layer 1 Harness Runtime Inspector. */
      modelId?: string;
      effectiveContextLimit?: number;
      triggerThreshold?: number;
      requestSnapshot?: RedactedRequestSnapshot;
      projection?: ContextProjectionTelemetry;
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
  | {
      type: 'tool.approval_resolved';
      callId: string;
      toolName: string;
      approved: boolean;
      feedback?: string;
    }
  | {
      type: 'tool.started';
      callId: string;
      toolName: string;
      args: Record<string, unknown>;
      peerHandoff?: PeerHandoffMetadata;
    }
  | {
      type: 'tool.finished';
      callId: string;
      toolName: string;
      ok: boolean;
      outputPreview: string;
      archivedArtifactPath?: string;
      durationMs: number;
      /** Optional unified diff & target path metadata for Layer 1 multi-agent Diff Review. */
      filePath?: string;
      diffPreview?: string;
      /** Optional structured peer-agent collaboration handoff metadata. */
      peerHandoff?: PeerHandoffMetadata;
      /** Optional untruncated tool output for bridge transcript archival (stripped before event_log/SSE persistence). */
      fullOutput?: string;
      /** Optional multi-file diff list aggregated from ACP tool updates (stripped before event_log/SSE persistence). */
      fileDiffs?: Array<{ path: string; diff: string }>;
    }
  | { type: 'context.archived'; archivedCallIds: string[]; reclaimedChars: number }
  | {
      type: 'context.compacted';
      beforeTokens: number;
      afterTokens: number;
      stateCard: AnchoredStateCard;
      /** Optional prior 7-slot state card enabling exact before/after diffing in Harness Inspector. */
      previousStateCard?: AnchoredStateCard;
    }
  | { type: 'context.healed'; turn: number; recoveryDetail: string }
  | { type: 'acp.lifecycle.progress'; progress: AcpAgentInstallProgress }
  | { type: 'collab.board_posted'; groupId: string; message: BoardMessage }
  | { type: 'collab.task_updated'; groupId: string; task: BlackboardTask }
  | {
      type: 'bridge.fallback';
      fromEngine: Exclude<AgentEngineType, 'native'>;
      toModelId: string;
      reason: 'quota_exhausted' | 'rate_limited' | 'unavailable' | 'error';
      detail: string;
    }
  | {
      type: 'interaction.choice_requested';
      callId: string;
      question: string;
      options: UserChoiceOption[];
      allowMultiple?: boolean;
      allowCustomInput?: boolean;
    }
  | {
      type: 'interaction.choice_resolved';
      callId: string;
      selectedOptionIds: string[];
      customText?: string;
      cancelled?: boolean;
    }
  | {
      type: 'ui.open_url';
      url: string;
      target: 'external_browser' | 'preview_panel';
      title?: string;
    }
  | {
      type: 'swarm.updated';
      swarm: SwarmSessionSnapshot;
    }
  | {
      type: 'session.rewound';
      targetMessageId: string;
      removedCount: number;
      remainingCount: number;
    }
  | {
      type: 'plan.updated';
      plan: AgentPlanSnapshot;
    };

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
