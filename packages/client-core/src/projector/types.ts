import type {
  AcpPermissionRequestParams,
  AcpSessionUpdate,
  AgentPlanStep,
  ApprovalResolutionStatus,
  ApprovalRiskLevel,
  ChatFileAttachment,
  ChatImageAttachment,
  ExecutionMode,
  MessageSourceEngine,
  PlanExecutionStatus,
  RecoverableErrorAction,
  UiMessageStatus,
  UserChoiceOption
} from '@fugue/protocol';

export interface ToolGroupingOptions {
  /** Minimum consecutive non-failed tool items required to auto-collapse (default: 2). */
  collapseThreshold?: number;
  /** Locale for generated summary strings (default: 'zh'). */
  locale?: 'zh' | 'en';
}

export interface MessagePartProjectorOptions {
  sourceEngine?: MessageSourceEngine;
  initialMode?: ExecutionMode;
  toolGrouping?: ToolGroupingOptions;
}

export type AcpProjectionInput =
  | {
      kind: 'user_message';
      messageId?: string;
      text: string;
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      timestamp?: number;
    }
  | {
      kind: 'run_start';
      runId?: string;
      modelId?: string;
      mode?: ExecutionMode;
      timestamp?: number;
    }
  | {
      kind: 'session_update';
      update: AcpSessionUpdate;
      timestamp?: number;
    }
  | {
      kind: 'permission_request';
      request: AcpPermissionRequestParams;
      timestamp?: number;
    }
  | {
      kind: 'permission_resolved';
      toolCallId: string;
      status: Exclude<ApprovalResolutionStatus, 'pending'>;
      timestamp?: number;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
      recoveryAction?: RecoverableErrorAction;
      retryable?: boolean;
      timestamp?: number;
    }
  | {
      kind: 'run_end';
      status?: Exclude<UiMessageStatus, 'streaming'>;
      error?: string;
      timestamp?: number;
    };

export type DirectProjectionInput =
  | {
      kind: 'user_message';
      messageId?: string;
      text: string;
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      timestamp?: number;
    }
  | {
      kind: 'run_start';
      runId?: string;
      modelId?: string;
      mode?: ExecutionMode;
      timestamp?: number;
    }
  | {
      kind: 'reasoning_delta';
      delta: string;
      timestamp?: number;
    }
  | {
      kind: 'text_delta';
      delta: string;
      timestamp?: number;
    }
  | {
      kind: 'plan_updated';
      title?: string;
      mode?: ExecutionMode;
      status?: PlanExecutionStatus;
      steps: AgentPlanStep[];
      timestamp?: number;
    }
  | {
      kind: 'tool_started';
      callId: string;
      toolName: string;
      summary?: string;
      filePath?: string;
      timestamp?: number;
    }
  | {
      kind: 'tool_finished';
      callId: string;
      toolName: string;
      ok: boolean;
      outputPreview?: string;
      filePath?: string;
      diffPreview?: string;
      durationMs?: number;
      timestamp?: number;
    }
  | {
      kind: 'approval_required';
      approvalId: string;
      toolName: string;
      summary: string;
      commandPreview?: string;
      riskLevel?: ApprovalRiskLevel;
      directoryScope?: string;
      timestamp?: number;
    }
  | {
      kind: 'approval_resolved';
      approvalId: string;
      status: Exclude<ApprovalResolutionStatus, 'pending'>;
      timestamp?: number;
    }
  | {
      kind: 'choice_requested';
      choiceId: string;
      question: string;
      options: UserChoiceOption[];
      allowMultiSelect?: boolean;
      allowCustomInput?: boolean;
      timestamp?: number;
    }
  | {
      kind: 'choice_resolved';
      choiceId: string;
      selectedIds: string[];
      customReply?: string;
      cancelled?: boolean;
      timestamp?: number;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
      recoveryAction?: RecoverableErrorAction;
      providerId?: string;
      retryable?: boolean;
      timestamp?: number;
    }
  | {
      kind: 'run_end';
      status?: Exclude<UiMessageStatus, 'streaming'>;
      error?: string;
      timestamp?: number;
    };

export type NormalizedProjectorEvent =
  | {
      type: 'user_message';
      sourceEngine: MessageSourceEngine;
      messageId?: string;
      text: string;
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      timestamp: number;
    }
  | {
      type: 'run_start';
      sourceEngine: MessageSourceEngine;
      runId?: string;
      modelId?: string;
      mode?: ExecutionMode;
      timestamp: number;
    }
  | {
      type: 'mode_changed';
      sourceEngine: MessageSourceEngine;
      mode: ExecutionMode;
      timestamp: number;
    }
  | {
      type: 'reasoning_delta';
      sourceEngine: MessageSourceEngine;
      delta: string;
      timestamp: number;
    }
  | {
      type: 'text_delta';
      sourceEngine: MessageSourceEngine;
      delta: string;
      timestamp: number;
    }
  | {
      type: 'plan_updated';
      sourceEngine: MessageSourceEngine;
      title?: string;
      mode?: ExecutionMode;
      status: PlanExecutionStatus;
      steps: AgentPlanStep[];
      timestamp: number;
    }
  | {
      type: 'tool_started';
      sourceEngine: MessageSourceEngine;
      callId: string;
      toolName: string;
      summary?: string;
      filePath?: string;
      timestamp: number;
    }
  | {
      type: 'tool_finished';
      sourceEngine: MessageSourceEngine;
      callId: string;
      toolName: string;
      ok: boolean;
      outputPreview?: string;
      filePath?: string;
      diffPreview?: string;
      durationMs?: number;
      timestamp: number;
    }
  | {
      type: 'approval_required';
      sourceEngine: MessageSourceEngine;
      approvalId: string;
      toolName: string;
      summary: string;
      commandPreview?: string;
      riskLevel: ApprovalRiskLevel;
      directoryScope?: string;
      timestamp: number;
    }
  | {
      type: 'approval_resolved';
      sourceEngine: MessageSourceEngine;
      approvalId: string;
      status: Exclude<ApprovalResolutionStatus, 'pending'>;
      timestamp: number;
    }
  | {
      type: 'choice_requested';
      sourceEngine: MessageSourceEngine;
      choiceId: string;
      question: string;
      options: UserChoiceOption[];
      allowMultiSelect: boolean;
      allowCustomInput: boolean;
      timestamp: number;
    }
  | {
      type: 'choice_resolved';
      sourceEngine: MessageSourceEngine;
      choiceId: string;
      selectedIds: string[];
      customReply?: string;
      cancelled: boolean;
      timestamp: number;
    }
  | {
      type: 'error';
      sourceEngine: MessageSourceEngine;
      code: string;
      message: string;
      recoveryAction?: RecoverableErrorAction;
      providerId?: string;
      retryable: boolean;
      timestamp: number;
    }
  | {
      type: 'run_end';
      sourceEngine: MessageSourceEngine;
      status: Exclude<UiMessageStatus, 'streaming'>;
      error?: string;
      timestamp: number;
    }
  | {
      type: 'session_rewound';
      sourceEngine: MessageSourceEngine;
      targetMessageId: string;
      timestamp: number;
    };
