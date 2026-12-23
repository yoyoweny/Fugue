import type {
  AgentEventPayload,
  EventEnvelope,
  ExecutionMode,
  ExecutionPermissionPolicy,
  PeerHandoffMetadata,
  PostToolVerificationHook,
  SandboxedTool,
  ToolDefinition,
  ToolExecutionContext,
  ToolResultContentBlock,
  UserChoiceAnswer,
  UserChoiceRequest
} from '@fugue/protocol';
import type { DoomLoopDetector } from '../doom-loop.js';

export const DEFAULT_OUTPUT_PREVIEW_CHARS = 400;
export const DEFAULT_DIFF_PREVIEW_CHARS = 1_500;

export interface ApprovalRequest {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface ApprovalDecision {
  approved: boolean;
  feedback?: string;
  /** When true, remembers the approved permission rule for the rest of this session. */
  rememberForSession?: boolean;
  /** Optional normalized directory path to grant session-wide scoped approval for safe operations inside that subtree. */
  allowDirectoryScope?: string;
}

export type ApprovalHandler = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export type UserChoiceHandler = (req: UserChoiceRequest) => Promise<UserChoiceAnswer>;

export interface PendingToolCallAccumulator {
  index: number;
  callId: string;
  toolName: string;
  rawArgsChunks: string[];
  ended: boolean;
}

export interface ParsedToolCall {
  index: number;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  rawArgumentsJson: string;
  schemaError?: string;
}

export interface ToolCallExecutionOutcome {
  call: ParsedToolCall;
  toolResult: ToolResultContentBlock;
  durationMs: number;
  doomArgs: Record<string, unknown>;
  peerHandoff?: PeerHandoffMetadata;
}

export interface ScheduleToolCallsParams {
  projectId: string;
  agentId: string;
  runId: string;
  parsedToolCalls: readonly ParsedToolCall[];
  toolMap: ReadonlyMap<string, SandboxedTool>;
  sortedToolDefinitions: readonly ToolDefinition[];
  baseToolCtx: ToolExecutionContext;
  verificationHooks?: readonly PostToolVerificationHook[];
  /** Explicit execution mode: `'plan'` blocks mutating writes & non-read-only shell; `'build'` (default) allows normal execution. */
  executionMode?: ExecutionMode;
  permissionPolicy?: ExecutionPermissionPolicy;
  sessionAllowRules: Set<string>;
  /** Optional persistence hook invoked whenever `rememberForSession: true` or `allowDirectoryScope` adds new rules. */
  onSessionAllowRulesChanged?: (rules: readonly string[]) => void | Promise<void>;
  approvalHandler?: ApprovalHandler;
  userChoiceHandler?: UserChoiceHandler;
  doomLoop: DoomLoopDetector;
  previewChars: number;
  diffPreviewChars: number;
  signal?: AbortSignal;
  emit: <T extends AgentEventPayload>(payload: T) => Promise<EventEnvelope<T>>;
}

export interface ScheduleToolCallsResult {
  toolResultBlocks: ToolResultContentBlock[];
  pauseDetail?: string;
  aborted: boolean;
}

export class InlineEventQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<() => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    this.items.push(item);
    const waiter = this.waiters.shift();
    waiter?.();
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.();
    }
  }

  async *drain(): AsyncGenerator<T> {
    while (true) {
      while (this.items.length > 0) {
        const next = this.items.shift()!;
        yield next;
      }
      if (this.closed) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }
}
